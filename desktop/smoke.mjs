// Starts the packaged host through its supervisor, without opening a window, and checks that it
// serves the web export and leaves no process behind. Then runs the same host as the launch agent
// would, without launchd, and checks that apps attach to it and leave it running. usage: node smoke.mjs <path-to-app>
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout } from 'node:timers/promises'

const app = resolve(process.argv[2])
const binary = join(app, 'Contents/MacOS/glyph-os')
const data = mkdtempSync(join(tmpdir(), 'glyph smoke '))
const children = []
const run = (mode, stdio) => {
  const child = spawn(binary, [mode, data], { detached: true, stdio })
  children.push(child)
  return child
}
const supervise = () => run('--supervise', ['pipe', 'pipe', 'inherit'])
const killAll = () => {
  for (const child of children) try { process.kill(-child.pid, 'SIGKILL') } catch {}
}
const child = supervise()
const exited = once(child, 'exit')
const guard = globalThis.setTimeout(() => {
  console.error('smoke: timed out')
  process.exitCode = 1
  killAll()
}, 60_000)

try {
  const lines = createInterface({ input: child.stdout })
  const line = await Promise.race([once(lines, 'line').then(([text]) => text), exited.then(() => '')])
  if (!/^http:\/\/127\.0\.0\.1:\d+\/#token=[\w.~-]+$/.test(line)) {
    let log = ''
    try { log = readFileSync(join(data, 'desktop-host.log'), 'utf8') } catch {}
    assert.fail(`host did not report its address\n${line.startsWith('error: ') ? line : log}`)
  }
  const page = await fetch(line.split('#')[0], { signal: AbortSignal.timeout(5000) })
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type') ?? '', /text\/html/)
  await page.text()

  child.stdin.end()
  await exited
  assert.throws(() => process.kill(-child.pid, 0), { code: 'ESRCH' }, 'a host process survived')

  const ready = join(data, 'desktop-host.ready')
  const attach = async () => {
    const child = supervise()
    const exited = once(child, 'exit')
    const [line] = await Promise.race([once(createInterface({ input: child.stdout }), 'line'), exited.then(() => [''])])
    return { child, exited, line }
  }
  const status = async line => {
    const [origin, token] = line.split('/#token=')
    const headers = { Authorization: `Bearer ${token}` }
    return (await fetch(`${origin}/api/state`, { headers, signal: AbortSignal.timeout(5000) })).status
  }

  // The agent waits while an app runs its own host, then takes over when that app quits.
  const standalone = await attach()
  assert.equal(await status(standalone.line), 200)
  assert(!existsSync(ready), 'the standalone host published its token')
  const agent = run('--agent', ['ignore', 'pipe', 'inherit'])
  const agentExited = once(agent, 'exit')
  let printed = ''
  agent.stdout.on('data', chunk => { printed += chunk })
  await setTimeout(500)
  assert(!existsSync(ready), 'two hosts share one database')
  standalone.child.stdin.end()
  await standalone.exited

  const first = await attach()
  assert.equal(await status(first.line), 200)
  assert.notEqual(first.line, standalone.line)
  assert.equal(statSync(ready).mode & 0o777, 0o600)
  first.child.stdin.end()
  await first.exited
  assert.equal(await status(first.line), 200, 'quitting the app stopped the background host')
  const second = await attach()
  assert.equal(second.line, first.line)

  // A crash ends the attached app's wait. Its leftover address is never reused.
  agent.kill('SIGKILL')
  await Promise.all([agentExited, second.exited])
  assert(existsSync(ready))
  const recovered = await attach()
  assert.equal(await status(recovered.line), 200)
  assert.notEqual(recovered.line, first.line)
  assert(!existsSync(ready), 'a stale address survived')
  recovered.child.stdin.end()
  await recovered.exited

  const last = run('--agent', ['ignore', 'ignore', 'inherit'])
  const lastExited = once(last, 'exit')
  // Otherwise the standalone supervisor can win the lock before the agent starts.
  while (!existsSync(ready) && last.exitCode === null && last.signalCode === null) await setTimeout(20)
  assert(existsSync(ready), 'the final background host did not start')
  const final = await attach()
  assert(final.line === readFileSync(ready, 'utf8').trim(), 'the supervisor did not attach to the final host')
  assert.equal(await status(final.line), 200)
  last.kill('SIGTERM')
  assert.deepEqual(await lastExited, [0, null], 'launchd would restart a host it stopped')
  await final.exited
  assert.equal(printed, '', 'the background host printed its token')
  assert.doesNotMatch(readFileSync(join(data, 'desktop-host.log'), 'utf8'), /token=/)
  console.log('smoke: ok')
} finally {
  clearTimeout(guard)
  killAll()
  rmSync(data, { recursive: true, force: true })
}
