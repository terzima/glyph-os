import assert from 'node:assert/strict'
import { once } from 'node:events'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, get } from 'node:http'
import type { IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { Library } from './library.ts'
import { Playback } from './playback.ts'

const status = (status: number) => ({ name: 'Error', status })

async function setup(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'glyph-playback-')))
  const library = new Library(base, false)
  const playback = new Playback(library)
  const server = createServer((req, res) => playback.serve(req, res, req.url!))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
    rmSync(base, { recursive: true })
  })
  const { id, folder } = await library.info()
  const issue = async (name: string) =>
    playback.issue(id, name, (await library.info()).files.find(file => file.name === name)!.revision!)
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const load = (path: string, headers: Record<string, string> = {}, method = 'GET') => fetch(origin + path, { headers, method })
  return { base, library, playback, id, folder, issue, load, origin }
}

test('issues links only for a listed video at its exact revision', async t => {
  const { base, library, playback, id, folder, issue } = await setup(t)
  for (const name of ['a.mp4', 'b.MOV', 'c.m4v', 'd.webm', 'e.mkv', 'f.txt']) writeFileSync(join(folder, name), 'video')
  const { files } = await library.info()
  const revision = files[0].revision!
  const paths = await Promise.all(['a.mp4', 'a.mp4', 'b.MOV', 'c.m4v', 'd.webm'].map(issue))
  assert.equal(new Set(paths).size, 5)
  for (const path of paths) assert.match(path, /^\/play\/[\w-]{43}$/)

  for (const name of ['e.mkv', 'f.txt']) await assert.rejects(issue(name), status(415), name)
  await assert.rejects(playback.issue('0'.repeat(32), 'a.mp4', revision), status(409))
  await assert.rejects(playback.issue(id, 'a.mp4', `${revision}0`), status(409))
  writeFileSync(join(base, 'outside.mp4'), 'secret')
  symlinkSync(join(base, 'outside.mp4'), join(folder, 'link.mp4'))
  mkdirSync(join(folder, 'folder.mp4'))
  for (const name of ['../outside.mp4', join(base, 'outside.mp4'), 'link.mp4', 'folder.mp4', 'absent.mp4']) {
    await assert.rejects(playback.issue(id, name, revision), status(404), name)
  }
})

test('serves whole files and byte ranges', async t => {
  const { folder, issue, load } = await setup(t)
  writeFileSync(join(folder, 'a.mp4'), '0123456789')
  const path = await issue('a.mp4')

  const whole = await load(path)
  assert.deepEqual([whole.status, await whole.text()], [200, '0123456789'])
  assert.deepEqual(['content-type', 'content-length', 'accept-ranges', 'cache-control'].map(name => whole.headers.get(name)),
    ['video/mp4', '10', 'bytes', 'no-store'])

  for (const [range, expected, content] of [
    ['bytes=0-1', '0-1', '01'], ['bytes=4-', '4-9', '456789'], ['bytes=8-99', '8-9', '89'],
    ['bytes=-3', '7-9', '789'], ['bytes=-99', '0-9', '0123456789'],
  ]) {
    const part = await load(path, { Range: range })
    assert.deepEqual([part.status, part.headers.get('content-range'), part.headers.get('content-length'), await part.text()],
      [206, `bytes ${expected}/10`, String(content.length), content], range)
  }
  for (const range of ['bytes=10-', 'bytes=-0']) {
    const refused = await load(path, { Range: range })
    assert.deepEqual([refused.status, refused.headers.get('content-range')], [416, 'bytes */10'], range)
  }
  for (const range of ['bytes=5-2', 'bytes=-', 'bytes=0-1,4-5', 'items=0-1']) {
    assert.equal((await load(path, { Range: range })).status, 200, range)
  }
  assert.equal((await load(path, { Range: 'bytes=0-1', 'If-Range': '"other"' })).status, 200)

  const head = await load(path, { Range: 'bytes=2-4' }, 'HEAD')
  assert.deepEqual([head.status, head.headers.get('content-length'), await head.text()], [206, '3', ''])
  const post = await load(path, {}, 'POST')
  assert.deepEqual([post.status, post.headers.get('allow')], [405, 'GET, HEAD'])

  writeFileSync(join(folder, 'empty.webm'), '')
  const empty = await issue('empty.webm')
  assert.deepEqual([(await load(empty)).status, (await load(empty, { Range: 'bytes=0-' })).status], [200, 416])
})

test('refuses unknown, altered and expired links', async t => {
  const { folder, issue, load, playback } = await setup(t)
  writeFileSync(join(folder, 'a.mp4'), 'video')
  const path = await issue('a.mp4')
  for (const other of ['/play/', '/play/a.mp4', `${path}/`, `${path}/../a.mp4`, `/play/${'A'.repeat(43)}`, path.slice('/play'.length)]) {
    assert.equal((await load(other)).status, 404, other)
  }
  const issued = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now: issued })
  const timed = await issue('a.mp4')
  t.mock.timers.setTime(issued + 2 * 60 * 60_000 - 1)
  assert.equal((await load(timed)).status, 200)
  t.mock.timers.setTime(issued + 2 * 60 * 60_000)
  const expired = await load(timed)
  assert.deepEqual([expired.status, expired.headers.get('cache-control')], [404, 'no-store'])

  const paths: string[] = []
  for (let n = 0; n < 101; n++) paths.push(await issue('a.mp4'))
  assert.equal(playback['grants'].size, 100)
  assert.deepEqual(await Promise.all([paths[0], paths[1], paths[100]].map(async path => (await load(path)).status)), [404, 200, 200])
})

test('stops serving a file or library that changed', async t => {
  const { base, library, folder, issue, load } = await setup(t)
  const target = join(folder, 'a.mp4')
  const changes: Record<string, [() => void, number]> = {
    // Same length, later time.
    edited: [() => { writeFileSync(target, 'VIDEO'); utimesSync(target, new Date(), new Date(Date.now() + 5000)) }, 409],
    replaced: [() => { writeFileSync(join(folder, 'new.mp4'), 'other'); renameSync(join(folder, 'new.mp4'), target) }, 409],
    linked: [() => { renameSync(target, join(base, 'moved.mp4')); symlinkSync(join(base, 'moved.mp4'), target) }, 409],
    removed: [() => rmSync(target), 404],
  }
  for (const [label, [change, expected]] of Object.entries(changes)) {
    rmSync(target, { force: true })
    writeFileSync(target, 'video')
    const path = await issue('a.mp4')
    assert.equal((await load(path)).status, 200, label)
    change()
    const response = await load(path, { Range: 'bytes=0-1' })
    assert.equal(response.status, expected, label)
    assert.doesNotMatch(await response.text(), new RegExp(base), label)
  }

  writeFileSync(target, 'video')
  const path = await issue('a.mp4')
  mkdirSync(join(base, 'drive'))
  await library['bind'](join(base, 'drive'))
  assert.equal((await load(path)).status, 409)
})

test('cuts off a stream when its file changes', { timeout: 10_000 }, async t => {
  const { folder, issue, load, origin } = await setup(t)
  const target = join(folder, 'long.mp4')
  writeFileSync(target, '')
  // Far more than the socket buffers hold, so the host is still reading when the file changes.
  const size = 256 * 1024 * 1024
  truncateSync(target, size)
  const path = await issue('long.mp4')
  const [response] = await once(get(origin + path), 'response') as [IncomingMessage]
  assert.equal(response.statusCode, 200)
  appendFileSync(target, 'more')
  let received = 0
  await assert.rejects(async () => { for await (const chunk of response) received += chunk.length }, { code: 'ECONNRESET' })
  assert.ok(received < size)
  assert.equal((await load(path)).status, 404)
})
