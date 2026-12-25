import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Command, Message, Receipt, Snapshot } from '../contracts/index.ts'

const entry = fileURLToPath(new URL('./main.ts', import.meta.url))

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'glyph-host-'))
  const data = join(root, 'data')
  const web = join(root, 'web')
  mkdirSync(web)
  writeFileSync(join(web, 'index.html'), '<title>Glyph</title>')
  writeFileSync(join(web, 'app.js'), 'void 0')
  writeFileSync(join(root, 'secret.txt'), 'secret')
  symlinkSync(join(root, 'secret.txt'), join(web, 'link.txt'))
  const children: ChildProcess[] = []
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
        await once(child, 'exit')
      }
    }
    rmSync(root, { recursive: true })
  })
  const run = (stderr: 'inherit' | 'ignore' | 'pipe' = 'inherit') => {
    const child = spawn(process.execPath, [entry, data, web], { env: { ...process.env, GLYPH_TEST_FIXTURE: '1' }, stdio: ['ignore', 'pipe', stderr] })
    children.push(child)
    return child
  }
  const start = async () => {
    const child = run()
    const [line] = await once(createInterface(child.stdout!), 'line') as [string]
    const [, origin, token] = /^(http:\/\/127\.0\.0\.1:\d+)\/#token=([\w-]{43,})$/.exec(line)!
    const headers = { Authorization: `Bearer ${token}` }
    const post = (command: Command) =>
      fetch(`${origin}/api/command`, { method: 'POST', headers, body: JSON.stringify(command) })
    return {
      child, origin, headers, post,
      state: async () => await (await fetch(`${origin}/api/state`, { headers })).json() as Snapshot,
    }
  }
  return { run, start }
}

type Host = Awaited<ReturnType<ReturnType<typeof setup>['start']>>

async function until(host: Host, messageId: string, done: (message: Message) => boolean) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const message = (await host.state()).messages.find(message => message.id === messageId)
    if (message && done(message)) return message
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('Timed out waiting for the reply')
}

function raw(origin: string, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const { hostname, port } = new URL(origin)
    request({ hostname, port, path, headers }, response => {
      let body = ''
      response.on('data', chunk => body += chunk).on('end', () => resolve({ status: response.statusCode!, body }))
    }).on('error', reject).end()
  })
}

test('J02: a dropped response, no client and a killed host still give one finished reply', async t => {
  const { run, start } = setup(t)
  let host = await start()
  const send: Command = { id: crypto.randomUUID(), type: 'send', threadId: 'dm-doug', text: 'Plan the week', model: 'Claude · Opus' }

  // Send the request and hang up without reading the response.
  await new Promise<void>(resolve => {
    const dropped = request(`${host.origin}/api/command`, { method: 'POST', headers: host.headers })
    dropped.on('error', () => {}).on('response', () => {
      dropped.destroy()
      resolve()
    }).end(JSON.stringify(send))
  })
  const receipt = await (await host.post(send)).json() as Receipt
  await until(host, receipt.messageId!, message => message.status === 'running' && message.text !== '')

  const [code] = await once(run('ignore'), 'exit')
  assert.equal(code, 1, 'a second host must not open the same data directory')

  host.child.kill('SIGKILL')
  await once(host.child, 'exit')
  const previous = host
  host = await start()
  assert.equal(host.origin, previous.origin)
  assert.notEqual(host.headers.Authorization, previous.headers.Authorization)
  assert.equal((await fetch(host.origin + '/api/state', { headers: previous.headers })).status, 401)
  assert.deepEqual(await (await host.post(send)).json(), receipt)
  const finished = await until(host, receipt.messageId!, message => message.status === 'completed')
  assert.match(finished.text, /Plan the week/)
  assert.equal((await host.state()).messages.length, 2)

  host.child.kill('SIGTERM')
  assert.deepEqual(await once(host.child, 'exit'), [0, null])
})

test('the API and static files are limited to this origin, token and directory', async t => {
  const host = await setup(t).start()
  const authorized = host.headers
  assert.equal((await raw(host.origin, '/api/state', authorized)).status, 200)
  assert.equal((await raw(host.origin, '/api/state')).status, 401)
  assert.equal((await raw(host.origin, '/api/state', { ...authorized, Origin: 'http://evil.test' })).status, 403)
  assert.equal((await raw(host.origin, '/api/state', { ...authorized, Host: 'evil.test' })).status, 403)
  assert.equal((await raw(host.origin, '/api/command', authorized)).status, 405)

  const invalid = await fetch(`${host.origin}/api/command`, { method: 'POST', headers: authorized, body: '{' })
  assert.equal(invalid.status, 400)
  assert.deepEqual(await invalid.json(), { error: 'Invalid JSON' })
  const large = await fetch(`${host.origin}/api/command`, { method: 'POST', headers: authorized, body: 'x'.repeat(2 ** 20 + 1) })
  assert.equal(large.status, 413)

  const page = await fetch(`${host.origin}/`)
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8')
  assert.equal(page.headers.get('cache-control'), 'no-store')
  assert.equal(page.headers.get('access-control-allow-origin'), null)
  assert.equal((await fetch(`${host.origin}/app.js`)).headers.get('content-type'), 'text/javascript; charset=utf-8')
  assert.match((await raw(host.origin, '/project/123')).body, /Glyph/)
  for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/link.txt', '/missing.js', '/%zz']) {
    const response = await raw(host.origin, path)
    assert.equal(response.status, 404, path)
    assert.equal(response.body.includes('secret'), false)
  }
})

test('the same local origin recovers after a temporary port conflict', async t => {
  const { start, run } = setup(t)
  const first = await start()
  first.child.kill()
  await once(first.child, 'exit')
  const blocker = createServer()
  t.after(() => blocker.close())
  blocker.listen(Number(new URL(first.origin).port), '127.0.0.1')
  await once(blocker, 'listening')
  const retry = run('pipe')
  const signal = AbortSignal.timeout(8000)
  const ready = once(createInterface(retry.stdout!), 'line', {signal})
  const [warning] = await once(retry.stderr!, 'data', {signal})
  blocker.close()
  assert.match(String(warning), /Waiting for local port/)
  assert.equal(new URL((await ready)[0]).origin, first.origin)
})
