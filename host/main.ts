import { knowledge } from './knowledge.ts'
import { mcpTools, callMcpTool } from './mcp.ts'
import { dictate } from './dictation.ts'
import { speechAvailable, SpeechError } from './transcribe.ts'
import { listSnapshots, readSnapshot, saveSnapshot } from './memory-snapshot.ts'
import { exportMemory } from './memory-export.ts'
import type { Memory, Snapshot } from '../contracts/index.ts'
import { Phones, PhoneError } from './phones.ts'
import { startServe } from './serve.ts'
import { Playback } from './playback.ts'
import { fork } from 'node:child_process'
import { paseoStatus } from './paseo.ts'
import { Library } from './library.ts'
import { tools } from './tools.ts'
import { homedir } from 'node:os'
import { FileError, ProjectFiles } from './files.ts'
import { accounts, catalog, startLogin } from './accounts.ts'
import { personal } from './runtime.ts'
import { providers, type ProviderId } from '../contracts/index.ts'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { renameSync, rmSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, isAbsolute, join, sep } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { Reply, Request } from './writer.ts'

const [dataDirectory, webDist] = process.argv.slice(2)
if (process.argv.length !== 4 || !isAbsolute(dataDirectory) || !isAbsolute(webDist)) {
  console.error('usage: node host/main.ts <absolute-data-directory> <absolute-web-dist>')
  process.exit(2)
}
const readyFile = process.env.GLYPH_READY_FILE
if (readyFile !== undefined && !isAbsolute(readyFile)) process.exit(2)
process.umask(0o077)
mkdirSync(dataDirectory, { recursive: true })
const webRoot = realpathSync(webDist)

const projectsRoot = personal(dataDirectory) ? join(homedir(), 'Glyph OS', 'Projects') : join(dataDirectory, 'projects')
const library = new Library(dataDirectory, personal(dataDirectory))
const playback = new Playback(library)
const remotePlayback = new Playback(library)
const phones = new Phones(dataDirectory)
const phoneHandler = (request: IncomingMessage, response: ServerResponse) => handle(request, response, true)
const files = new ProjectFiles(projectsRoot)
const MAX_BODY = 1024 * 1024
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.map': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',
}

const token = randomBytes(32).toString('base64url')
const digest = (value: string) => createHash('sha256').update(value).digest()
const expected = digest(`Bearer ${token}`)
// WebKit scopes the pending outbox and settings to the origin. Rotate credentials, keep the port.
const portPath = join(dataDirectory, 'loopback.port')
const savedPort = existsSync(portPath) ? Number(readFileSync(portPath, 'utf8')) : 0
if (savedPort !== 0 && (!Number.isInteger(savedPort) || savedPort < 1024 || savedPort > 65535)) {
  throw new Error('Invalid saved local port')
}
let origin = ''
let stopping = false
let service: ReturnType<typeof fork> | undefined
const managed = () => personal(dataDirectory) && existsSync(join(homedir(), '.local/share/glyph-os/paseo/managed'))

function startPaseo() {
  if (stopping || service || !managed()) return
  const launcher = fork(new URL('../scripts/paseo.mjs', import.meta.url), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  service = launcher
  launcher.on('error', () => console.error('Paseo could not start.'))
  launcher.on('close', () => {
    service = undefined
    if (!stopping) console.error('Paseo stopped. Open Model & usage to retry.')
  })
}

const pending = new Map<number, (reply: Reply) => void>()
let seq = 0
let worker = startWriter(true)

function startWriter(first: boolean) {
  const writer = new Worker(new URL('./writer.ts', import.meta.url), { workerData: dataDirectory })
  let ready = false
  writer.on('message', (message: 'ready' | Reply) => {
    if (message === 'ready') {
      ready = true
      if (first) server.listen(savedPort || 0, '127.0.0.1')
      return
    }
    pending.get(message.seq)?.(message)
  })
  writer.on('error', error => console.error(error))
  writer.on('exit', () => {
    // The outcome is uncertain, so the client retries with the same command ID.
    for (const [id, resolve] of pending) {
      resolve({ seq: id, status: 503, body: { error: 'The host is restarting. Try again.' } })
    }
    if (stopping) {
      if (!service) process.exit(0)
      service.once('close', () => process.exit(0))
      setTimeout(() => process.exit(0), 2300)
      return
    }
    if (!ready) process.exit(1)
    worker = startWriter(false)
  })
  return writer
}

function ask(request: { type:'memory-import'; revisions:Memory[]; plan?:string } | { type:'memory'; query?:string; memoryId?:string } | { type: 'project'; id: string } | { type: 'state' } | { type: 'command'; body: unknown; remote: boolean }) {
  const id = ++seq
  return new Promise<Reply>(resolve => {
    pending.set(id, reply => {
      pending.delete(id)
      resolve(reply)
    })
    worker.postMessage({ ...request, seq: id } satisfies Request)
  })
}

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
}

async function api(request: IncomingMessage, response: ServerResponse, path: string, remote: boolean) {
  const auth = request.headers.authorization ?? ''
  if (remote && path === '/api/pair' && request.method === 'POST') {
    let body = ''
    for await (const chunk of request) {
      body += chunk
      if (body.length > 256) return json(response, 413, {})
    }
    let pair
    try { pair = JSON.parse(body) } catch { return json(response, 400, {}) }
    const token = phones.exchange(pair?.code, request.headers.origin === undefined ? pair?.device : undefined)
    return token ? json(response, 200, { token }) : json(response, 401, { error: 'Invalid or expired link' })
  }
  if (remote ? !phones.authorized(auth) : !timingSafeEqual(digest(auth), expected)) {
    return json(response, 401, { error: 'Not authorized' })
  }
  if (remote && path === '/api/disconnect' && request.method === 'POST') {
    phones.forget(auth)
    return json(response, 200, {})
  }
  if (remote && ['/api/login', '/api/library/choose', '/api/library/reveal'].includes(path)) {
    return json(response, 403, { error: 'Do this on the Mac.' })
  }
  if (!remote && path === '/api/phones') {
    let text = ''
    for await (const chunk of request) {
      text += chunk
      if (text.length > 1024) return json(response, 413, {})
    }
    try { return json(response, 200, await phones.manage(request.method, text, startServe, phoneHandler)) }
    catch (error) {
      if (error instanceof PhoneError) throw error
      return json(response, 503, { error: 'Could not start private access. Check Tailscale, HTTPS and port 9443 on the Mac.' })
    }
  }
  if (remote) phones.track(auth, response)
  const method = {
    '/api/mcp/list': 'POST', '/api/mcp/call': 'POST',
    '/api/speech': 'GET', '/api/dictate': 'POST', '/api/accounts': 'GET', '/api/models': 'GET', '/api/login': 'POST', '/api/state': 'GET', '/api/command': 'POST',
    '/api/memory/snapshot': 'POST', '/api/memory/snapshots': 'GET', '/api/memory/preview': 'GET', '/api/memory/restore': 'POST',
    '/api/memory/knowledge': 'GET', '/api/memory/history': 'GET', '/api/memory/search': 'GET', '/api/memory/export': 'POST',
    '/api/paseo': 'GET', '/api/library/play': 'POST',
    '/api/library': 'GET', '/api/library/choose': 'POST', '/api/library/reveal': 'POST', '/api/library/import': 'POST',
    '/api/files': 'GET', '/api/import': 'POST', '/api/inspect': 'POST',
  }[path]
  if (!method) return json(response, 404, { error: 'Not found' })
  if (request.method !== method) {
    response.setHeader('Allow', method)
    return json(response, 405, { error: 'Method not allowed' })
  }
  if (path === '/api/speech') return json(response, 200, {available:speechAvailable()})
  if (path === '/api/dictate') {
    const controller = new AbortController()
    response.once('close', () => controller.abort())
    try {
      const text = await dictate(request, controller.signal)
      return json(response, 200, {text})
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof SpeechError) return json(response, error.status, {error:error.message})
      throw error
    }
  }
  if (path === '/api/memory/knowledge') {
    const query = new URL(request.url!, origin).searchParams.get('q') ?? ''
    try { return json(response, 200, await knowledge(library, query)) }
    catch { return json(response, 409, { error: 'Cannot read Knowledge. Check the Library folder on the Mac.' }) }
  }
  if (path === '/api/memory/history') {
    const memoryId = new URL(request.url!, origin).searchParams.get('id')
    if (!memoryId) return json(response,400,{error:'Choose a memory.'})
    const reply = await ask({type:'memory',memoryId})
    return json(response,reply.status,reply.body)
  }
  if (path === '/api/memory/search') {
    const query = new URL(request.url!, origin).searchParams.get('q') ?? ''
    const reply = await ask({type:'memory', query:query.slice(0,500)})
    return json(response,reply.status,reply.body)
  }
  if (['/api/memory/snapshot', '/api/memory/snapshots', '/api/memory/preview', '/api/memory/restore'].includes(path)) {
    const params = new URL(request.url!, origin).searchParams
    try {
      if (path === '/api/memory/snapshots') return json(response, 200, await listSnapshots(library))
      if (path === '/api/memory/snapshot') {
        const reply = await ask({ type: 'memory' })
        if (reply.status !== 200) return json(response, reply.status, reply.body)
        return json(response, 200, { path: await saveSnapshot(library, reply.body as Memory[]) })
      }
      const plan = params.get('plan') ?? ''
      if (path === '/api/memory/restore' && !plan) return json(response, 400, { error: 'Preview the snapshot first.' })
      const revisions = await readSnapshot(library, params.get('name') ?? '')
      if (remote && !phones.authorized(auth)) return json(response, 401, {})
      const reply = await ask({ type: 'memory-import', revisions, ...(path === '/api/memory/restore' ? { plan } : {}) })
      return json(response, reply.status, reply.body)
    } catch (error) {
      if (error instanceof FileError) return json(response, error.status, { error: error.message })
      throw error
    }
  }
  if (path === '/api/memory/export') {
    const reply = await ask({type:'memory'})
    if (reply.status !== 200) return json(response,reply.status,reply.body)
    try { return json(response,200,{path:await exportMemory(library,reply.body as Memory[])}) }
    catch (error) {
      if (error instanceof FileError) return json(response,error.status,{error:error.message})
      throw error
    }
  }
  if (path === '/api/paseo') {
    startPaseo()
    return json(response, 200, { ...(personal(dataDirectory) ? await paseoStatus(new URL(request.url!, origin).searchParams.get('models') === '1') : { ready: false }), managed: managed() })
  }
  if (path.startsWith('/api/library')) {
    const params = new URL(request.url!, origin).searchParams
    const id = params.get('id') ?? ''
    const name = params.get('name') ?? ''
    try {
      if (path === '/api/library/play') {
        const active = remote ? () => phones.authorized(auth) : undefined
        const url = await (remote ? remotePlayback : playback).issue(id, name, params.get('revision') ?? '', active)
        return json(response, 200, { url })
      }
      if (path === '/api/library') return json(response, 200, { ...await library.info(), tools: tools() })
      if (path === '/api/library/import') {
        request.setTimeout(600000)
        return json(response, 200, await library.put(id, name, request))
      }
      if (path === '/api/library/choose') await library.choose()
      else await library.reveal(id, name || undefined)
      return json(response, 200, {})
    } catch (error) {
      if (error instanceof FileError) return json(response, error.status, { error: error.message })
      throw error
    }
  }
  if (path === '/api/models') return json(response, 200, await catalog(personal(dataDirectory)))
  if (path === '/api/files' || path === '/api/import' || path === '/api/inspect') {
    const params = new URL(request.url!, origin).searchParams
    const id = params.get('project') ?? ''
    const name = params.get('name') ?? ''
    const folder = (await ask({ type: 'project', id })).body
    if (typeof folder !== 'string') {
      return json(response, 404, { error: 'Project not found.' })
    }
    try {
      if (path === '/api/import') {
        if (Number(request.headers['content-length']) > 512 * 1024 * 1024) {
          return json(response, 413, { error: 'Files can be at most 512 MiB.' })
        }
        request.setTimeout(120000)
        return json(response, 200, await files.put(folder, name, request))
      }
      const items = await files.list(folder)
      if (path === '/api/files') return json(response, 200, { files: items, probe: files.available(), folder: join(projectsRoot, folder) })
      const file = items.find(item => item.name === name)
      if (!file) return json(response, 404, { error: 'File not found.' })
      const stop = new AbortController()
      response.on('close', () => stop.abort())
      const text = file.kind === 'text' ? (await files.read(folder, name)).toString('utf8')
        : await files.probe(folder, name, AbortSignal.any([stop.signal, AbortSignal.timeout(25000)]))
      return json(response, 200, { text })
    } catch (error) {
      if (error instanceof FileError) return json(response, error.status, { error: error.message })
      return json(response, 500, { error: 'Could not complete this file operation. Check the project folder.' })
    }
  }
  if (path === '/api/accounts') return json(response, 200, await accounts(personal(dataDirectory)))
  if (method === 'GET') {
    const reply = await ask({ type: 'state' })
    if (reply.status !== 200) return json(response, reply.status, reply.body)
    // File edits outside Glyph do not increment the database revision.
    const body = JSON.stringify(reply.body)
    const tag = '"' + createHash('sha256').update(body).digest('base64url') + '"'
    response.setHeader('ETag', tag)
    if (request.headers['if-none-match'] === tag) return response.writeHead(304).end()
    return response.writeHead(200, { 'Content-Type': 'application/json' }).end(body)
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) {
      response.setHeader('Connection', 'close')
      return json(response, 413, { error: 'This message is too long' })
    }
    chunks.push(chunk)
  }
  let body: unknown
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return json(response, 400, { error: 'Invalid JSON' })
  }
  if (path === '/api/login') {
    const id = body as ProviderId
    if (!personal(dataDirectory) || !providers.includes(id)) return json(response, 403, { error: 'Sign-in unavailable' })
    return await startLogin(id) ? json(response, 200, {}) : json(response, 409, { error: 'Could not open the provider in Terminal.' })
  }
  if (remote && !phones.authorized(auth)) return json(response, 401, {})
  if (path === '/api/mcp/list' || path === '/api/mcp/call') {
    const input = body as {threadId?:unknown; id?:unknown; args?:unknown} | null
    const state = await ask({type:'state'})
    if (state.status !== 200) return json(response,state.status,state.body)
    const thread = (state.body as Snapshot).threads.find(t => t.id === input?.threadId)
    if (!thread?.agentId || thread.work?.archived) return json(response,403,{error:'Choose an active agent conversation.'})
    if (response.destroyed || (remote && !phones.authorized(auth))) return json(response,401,{})
    const controller = new AbortController()
    response.once('close', () => controller.abort())
    try {
      if (path === '/api/mcp/list') return json(response,200,await mcpTools(dataDirectory,thread.agentId,remote))
      const text = await callMcpTool(dataDirectory,thread.agentId,input?.id,input?.args,controller.signal,remote)
      return json(response,200,{text})
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof FileError) return json(response,error.status,{error:error.message})
      return json(response,500,{error:'The tool could not complete the request.'})
    }
  }
  const reply = await ask({ type: 'command', body, remote })
  json(response, reply.status, reply.body)
}

async function readAsset(path: string) {
  // Resolve symlinks before the containment check.
  const file = await realpath(join(webRoot, path))
  if (!file.startsWith(webRoot + sep)) throw new Error('Outside the web directory')
  return { data: await readFile(file), type: mime[extname(file).toLowerCase()] ?? 'application/octet-stream' }
}

async function asset(request: IncomingMessage, response: ServerResponse, path: string) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return json(response, 405, { error: 'Method not allowed' })
  let found
  try {
    const decoded = decodeURIComponent(path)
    found = await readAsset(decoded === '/' ? 'index.html' : decoded)
  } catch {
    // Extensionless paths are client routes.
    if (extname(path) || /%|\\/.test(path)) return json(response, 404, { error: 'Not found' })
    try {
      found = await readAsset('index.html')
    } catch {
      return json(response, 404, { error: 'The web app has not been built' })
    }
  }
  response.writeHead(200, { 'Content-Type': found.type, 'Content-Length': found.data.length })
  response.end(request.method === 'HEAD' ? undefined : found.data)
}

async function handle(request: IncomingMessage, response: ServerResponse, remote: boolean) {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('Content-Security-Policy', "frame-ancestors 'none'")
  try {
    if (remote && !phones.ready) return json(response, 503, { error: 'Private access is starting.' })
    if (!['/api/import', '/api/library/import'].includes((request.url ?? '').split('?')[0])) {
      const deadline = setTimeout(() => request.destroy(), 60000).unref()
      const done = () => clearTimeout(deadline)
      request.once('end', done)
      request.once('close', done)
      response.once('finish', done)
    }
    // The Host check blocks DNS rebinding. Browsers omit Origin on same-origin GET.
    const from = request.headers.origin
    if (remote ? !phones.accepts(request.headers.host, from) : `http://${request.headers.host}` !== origin || (from !== undefined && from !== origin)) {
      return json(response, 403, { error: 'Forbidden' })
    }
    const path = (request.url ?? '/').split('?')[0]
    if (path.startsWith('/play/')) return await (remote ? remotePlayback : playback).serve(request, response, path)
    if (path.startsWith('/api/')) await api(request, response, path, remote)
    else await asset(request, response, path)
  } catch (error) {
    if (error instanceof PhoneError) return json(response, error.status, { error: error.message })
    if (request.destroyed && !request.complete) return
    console.error(error)
    if (!response.headersSent) json(response, 500, { error: 'The host could not complete this request' })
  }
}

const server = createServer({ requestTimeout: 0, headersTimeout: 60000 }, (request, response) => handle(request, response, false))
let remainingAttempts = 10
server.on('error', (error: NodeJS.ErrnoException) => {
  if (stopping) return
  if (error.code === 'EADDRINUSE' && savedPort) {
    if (remainingAttempts-- > 0) {
      if (remainingAttempts === 9) console.error(`Waiting for local port ${savedPort} to become available.`)
      setTimeout(() => { if (!stopping) server.listen(savedPort, '127.0.0.1') }, 500)
      return
    }
    console.error('Another program is using the local address for your pending messages. Close that program, then quit and reopen Glyph OS.')
  } else {
    console.error('Cannot start the local host:', error.message)
  }
  process.exit(1)
})
server.on('listening', () => {
  const { port } = server.address() as AddressInfo
  if (!savedPort) writeFileSync(portPath, String(port))
  origin = `http://127.0.0.1:${port}`
  const address = `${origin}/#token=${token}`
  if (readyFile) {
    const temp = readyFile + '.' + randomBytes(12).toString('hex')
    try {
      writeFileSync(temp, address + '\n', { flag: 'wx', mode: 0o600 })
      renameSync(temp, readyFile)
    } catch {
      rmSync(temp, { force: true })
      console.error('Could not publish the local host address.')
      process.exit(1)
    }
  }
  startPaseo()
  console.log(address)
  void phones.resume(startServe, phoneHandler).catch(() => console.error('Private access unavailable. Check Phone access on the Mac.'))
})

function stop() {
  if (stopping) return
  stopping = true
  if (service?.connected) service.disconnect()
  phones.stop()
  server.close()
  worker.postMessage({ type: 'close' } satisfies Request)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
