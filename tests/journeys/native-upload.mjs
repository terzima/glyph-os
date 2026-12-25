// The phone upload path against the real host. Only the Expo modules are simulated.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, existsSync, rmSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const device = globalThis.device = { awake: 0, sessions: [], picked: null, video: null, cache: '', path: uri => device.documents?.[uri] ?? fileURLToPath(uri) }
device.File = class {
  constructor(uri) { this.uri = uri }
  get exists() { return existsSync(device.path(this.uri)) }
  get size() { return this.exists ? statSync(device.path(this.uri)).size : 0 }
  delete() { rmSync(device.path(this.uri)) }
  bytes() { throw Error('The whole file was read into memory') }
  arrayBuffer() { return this.bytes() }
  text() { return this.bytes() }
  upload(url, { headers, httpMethod, signal, onProgress, sessionType }) {
    device.sessions.push(sessionType)
    const totalBytes = this.size
    return new Promise((resolve, reject) => {
      const outgoing = request(url, { method: httpMethod, headers: { ...headers, 'Content-Length': totalBytes }, signal }, async response => {
        let body = ''
        try { for await (const chunk of response) body += chunk } catch (error) { return reject(error) }
        resolve({ status: response.statusCode, body, headers: {} })
      })
      outgoing.on('error', reject)
      let bytesSent = 0
      createReadStream(device.path(this.uri)).on('data', chunk => {
        bytesSent += chunk.length
        onProgress({ bytesSent, totalBytes })
      }).on('error', reject).pipe(outgoing)
    })
  }
}
const stubs = {
  'expo-document-picker': 'export const getDocumentAsync = async options => { device.options = options; if (device.failure) throw device.failure; return { assets: device.picked && [device.picked] } }',
  'expo-image-picker': 'export const launchImageLibraryAsync = async () => ({ assets: device.video && [await device.video()] })',
  'expo-keep-awake': 'export const activateKeepAwakeAsync = async () => { device.awake++ }; export const deactivateKeepAwake = async () => { device.awake-- }',
  'expo-file-system': `import { existsSync, rmSync } from 'node:fs'; import { extname, join } from 'node:path'
    export const File = device.File, UploadType = { BINARY_CONTENT: 0 }, Paths = { get cache() { return { uri: 'file://' + device.cache + '/' } }, extname }
    export class Directory { constructor(root, name) { this.path = join(device.path(root.uri), name) } get exists() { return existsSync(this.path) } delete() { rmSync(this.path, { recursive: true }) } }`,
}
registerHooks({
  resolve(specifier, context, next) {
    if (stubs[specifier]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]), shortCircuit: true }
    if (specifier === '../contracts') return next('../contracts/index.ts', context)
    if (/^\.\/\w+$/.test(specifier) && context.parentURL?.includes('/client/')) return next(specifier + '.ts', context)
    return next(specifier, context)
  },
})
const { GlyphClient, Interrupted } = await import('../../client/connection.ts')
const { pickFile, pickVideo } = await import('../../client/pickFile.ts')
const { sendFile } = await import('../../client/pickFileUpload.ts')

async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), 'glyph-native-'))
  const web = join(home, 'web')
  device.cache = join(home, 'cache')
  device.documents = {}
  device.failure = device.picked = device.video = null
  await mkdir(web)
  await mkdir(join(device.cache, 'ImagePicker'), { recursive: true })
  const child = spawn(process.execPath, ['host/main.ts', join(home, 'data'), web], { env: { ...process.env, HOME: home, GLYPH_TEST_FIXTURE: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
  const closed = once(child, 'close')
  t.after(async () => {
    child.kill()
    await closed
    await rm(home, { recursive: true, force: true })
  })
  const [line] = await Promise.race([once(createInterface(child.stdout), 'line'), closed.then(() => { throw Error('The host did not start') })])
  const { origin, hash } = new URL(line)
  const token = new URLSearchParams(hash.slice(1)).get('token')

  /** Sits between phone and host like Serve does, and breaks the link on request. */
  const link = { fault: null }
  const proxy = createServer((incoming, response) => {
    if (link.offline) return incoming.socket.destroy()
    const fault = incoming.url.includes('import') ? link.fault : null
    const upstream = request(origin + incoming.url, { method: incoming.method, headers: { ...incoming.headers, host: new URL(origin).host } }, async answer => {
      const chunks = await answer.toArray()
      if (fault === 'reply') return incoming.socket.destroy()
      response.writeHead(answer.statusCode, answer.headers).end(Buffer.concat(chunks))
    })
    upstream.on('error', () => incoming.socket.destroy())
    incoming.on('close', () => { if (!incoming.complete) upstream.destroy() })
    let seen = 0
    incoming.on('data', chunk => {
      seen += chunk.length
      if (fault !== 'upload' || seen < 1024 * 1024) return
      link.offline = link.stayOffline
      upstream.destroy()
      incoming.socket.destroy()
    })
    incoming.pipe(upstream)
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  t.after(() => { proxy.closeAllConnections(); proxy.close() })

  const client = new GlyphClient({ baseUrl: `http://127.0.0.1:${proxy.address().port}`, token }, { keys: () => [], get: () => null, set() {}, remove() {} }, () => crypto.randomUUID())
  const { id, folder } = await client.library()
  const bytes = randomBytes(5 * 1024 * 1024 + 7)
  const copy = async name => {
    const path = join(device.cache, 'ImagePicker', name)
    await writeFile(path, bytes)
    return path
  }
  const send = (picked, transfer = {}, list = async () => (await client.library()).files) => sendFile({
    name: picked.name, file: picked.body, transfer, list, put: moving => client.importFile(id, picked.name, picked.body, moving),
  })
  return { home, client, id, folder, link, bytes, copy, send }
}

test('a Photos video reaches the library from disk, and only its temporary copy is deleted', async t => {
  const { folder, bytes, copy, send } = await setup(t)
  await copy('left-by-a-crash.mov')
  device.video = async () => {
    await mkdir(join(device.cache, 'ImagePicker'), { recursive: true })
    return { uri: 'file://' + await copy('a.mov'), fileName: 'Été 100%.mov' }
  }
  const picked = await pickVideo('')
  const path = join(device.cache, 'ImagePicker', 'a.mov')
  assert.deepEqual(await readdir(join(device.cache, 'ImagePicker')), ['a.mov'])
  const progress = []
  device.sessions = []
  const saved = await send(picked, { onProgress: (sent, total) => progress.push(sent / total) })
  assert.equal(saved.size, bytes.length)
  assert.deepEqual(await readFile(join(folder, 'Été 100%.mov')), bytes)
  assert.equal(progress.at(-1), 1)
  assert.deepEqual([device.sessions, device.awake], [['foreground'], 0])
  picked.release()
  assert.equal(existsSync(path), false)
})

test('a file from Files reaches a project, and an Android original is never deleted', async t => {
  const { home, client } = await setup(t)
  const original = join(home, 'original.md')
  await writeFile(original, 'Saffron')
  const uri = 'content://com.android.providers.downloads.documents/document/msf%3A33'
  device.documents[uri] = original
  device.picked = { uri, name: 'Brief.md' }
  const picked = await pickFile('')
  assert.equal(device.options.copyToCacheDirectory, false)
  const thread = await createProject(client)
  const list = async () => (await client.projectFiles(thread)).files
  await sendFile({ name: picked.name, file: picked.body, transfer: {}, list, put: moving => client.putFile(thread, picked.name, picked.body, moving) })
  assert.equal((await client.inspectFile(thread, 'Brief.md')).text, 'Saffron')
  picked.release()
  assert.equal(await readFile(original, 'utf8'), 'Saffron')
  // iOS hands over a copy in the app's inbox. Any other file is left alone.
  const inbox = join(home, 'tmp', 'local.glyph.os.mobile-Inbox')
  await mkdir(inbox, { recursive: true })
  for (const [path, kept] of [[join(inbox, 'Brief.md'), false], [join(home, 'Brief.md'), true]]) {
    await writeFile(path, 'Saffron')
    device.picked = { uri: 'file://' + path, name: 'Brief.md' }
    ;(await pickFile('')).release()
    assert.equal(existsSync(path), kept)
  }
})

test('a broken upload leaves nothing behind and the same file can be sent again', async t => {
  const { folder, link, bytes, copy, send } = await setup(t)
  device.picked = { uri: 'file://' + await copy('b.mov'), name: 'Cut.mov' }
  const picked = await pickFile('')
  link.fault = 'upload'
  await assert.rejects(send(picked), error => error instanceof Interrupted && /interrupted, so it was not added/.test(error.message))
  link.stayOffline = true
  await assert.rejects(send(picked), error => error instanceof Interrupted && /can’t be reached to check/.test(error.message))
  await assert.rejects(send(picked), /nothing was sent/)
  assert.equal(device.awake, 0)
  Object.assign(link, { fault: null, offline: false })
  await t.waitFor(async () => assert.deepEqual(await readdir(folder), []))
  assert.equal((await send(picked)).size, bytes.length)
  assert.deepEqual(await readdir(folder), ['Cut.mov'])
  picked.release()
})

test('a lost reply is recognised as added, and an existing name is never sent over', async t => {
  const { folder, link, bytes, copy, send } = await setup(t)
  device.picked = { uri: 'file://' + await copy('c.mov'), name: 'Cut.mov' }
  const picked = await pickFile('')
  link.fault = 'reply'
  assert.equal((await send(picked)).size, bytes.length)
  link.fault = null
  device.sessions = []
  await assert.rejects(send({ ...picked, name: 'cut.MOV' }), error => !(error instanceof Interrupted) && /already exists/.test(error.message))
  assert.deepEqual(device.sessions, [])
  // A name taken after the check still gets the host's refusal.
  await assert.rejects(send(picked, {}, async () => []), error => !(error instanceof Interrupted))
  assert.deepEqual(await readFile(join(folder, 'Cut.mov')), bytes)
  picked.release()
})

test('cancelling stops the upload, and picker outcomes stay distinct', async t => {
  const { folder, copy, send } = await setup(t)
  device.picked = { uri: 'file://' + await copy('d.mov'), name: 'Cut.mov' }
  const picked = await pickFile('')
  const abort = new AbortController()
  await assert.rejects(send(picked, { signal: abort.signal, onProgress: () => abort.abort() }), /^Error: Cancelled\. Cut\.mov was not added\.$/)
  await t.waitFor(async () => assert.deepEqual(await readdir(folder), []))
  picked.release()
  await assert.rejects(send(picked), /no longer available/)
  await writeFile(join(device.cache, 'empty.mov'), '')
  device.picked = { uri: 'file://' + join(device.cache, 'empty.mov'), name: 'Cloud.mov' }
  await assert.rejects(pickFile(''), /isn’t stored on this device/)
  device.picked = null
  assert.equal(await pickFile(''), null)
  device.failure = Error('native detail')
  await assert.rejects(pickFile(''), /Could not open that file/)
})

async function createProject(client) {
  const stop = client.start()
  try {
    const { threadId } = await client.submit({ type: 'create', title: 'Synthetic', model: 'Claude · Opus' })
    client.setDraft(threadId, 'Synthetic message')
    client.send(threadId, 'Claude · Opus')
    const found = () => client.getState().snapshot?.messages.find(message => message.threadId === threadId && message.role === 'user')
    while (!found()) await new Promise(resolve => { const off = client.subscribe(() => { off(); resolve() }) })
    return (await client.submit({ type: 'promote', sourceMessageId: found().id, title: 'Synthetic' })).threadId
  } finally { stop() }
}
