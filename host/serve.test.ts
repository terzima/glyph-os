import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setImmediate as turn, setTimeout as sleep } from 'node:timers/promises'
import { startServe } from './serve.ts'

const dns = 'mac.tail1234.ts.net'
const origin = `https://${dns}:9443`
const running = { BackendState: 'Running', CertDomains: [dns], Self: { DNSName: `${dns}.`, TailscaleIPs: ['127.0.0.1'] } }
const other = { TCP: { 443: { HTTPS: true } }, Web: { [`${dns}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3100' } } } }, AllowFunnel: { [`${dns}:443`]: true } }
const mapping = (port: number) => ({ TCP: { 9443: { HTTPS: true } }, Web: { [`${dns}:9443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } } })

type Fake = { status?: object; config?: object | null; session?: object; serve?: 'exit' | 'silent'; hang?: boolean }

// A stand-in CLI under a temporary HOME, found before any real one. Like Tailscale, it lists a session only while its process lives.
function fake(t: TestContext, { status = running, config = other, session = mapping(4100), serve, hang }: Fake = {}) {
  const home = mkdtempSync(join(tmpdir(), 'glyph-fake-serve-'))
  const bin = join(home, '.local/bin')
  const log = join(home, 'calls.jsonl')
  const pidFile = join(home, 'serve.pid')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'tailscale'), `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
const pidFile = ${JSON.stringify(pidFile)}
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n')
const alive = () => { try { process.kill(Number(readFileSync(pidFile, 'utf8')), 0); return true } catch { return false } }
if (${!!hang}) setInterval(() => {}, 1000)
else if (args[0] === 'status') console.log(${JSON.stringify(JSON.stringify(status))})
else if (args[1] === 'status') {
  const config = ${JSON.stringify(config)}
  console.log(JSON.stringify(${serve !== 'silent'} && alive() ? { ...config, Foreground: { session: ${JSON.stringify(session)} } } : config))
} else if (${serve === 'exit'}) process.exit(1)
else {
  writeFileSync(pidFile, String(process.pid))
  setInterval(() => {}, 1000)
}
`, { mode: 0o755 })
  const saved = process.env.HOME
  process.env.HOME = home
  const pid = () => existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0
  t.after(() => {
    process.env.HOME = saved
    if (alive(pid())) process.kill(pid(), 'SIGKILL')
    rmSync(home, { recursive: true, force: true })
  })
  return {
    home, pid,
    calls: () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line) as string[]) : [],
  }
}

function alive(pid: number) {
  try {
    if (!pid) return false
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function until(done: () => boolean) {
  for (let left = 200; !done(); left--) {
    assert.ok(left, 'Timed out')
    await sleep(25)
  }
}

const started = (calls: string[][]) => calls.filter(args => !args.includes('status'))
const unexpected = () => assert.fail('onExit was called')

test('returns the private origin once the mapping exists, and stop ends only that session', async t => {
  for (const config of [other, null]) {
    await t.test(config ? 'beside other mappings' : 'with nothing served before', async t => {
      const cli = fake(t, { config })
      const serve = await startServe(4100, unexpected)
      assert.equal(serve.origin, origin)
      assert.ok(alive(cli.pid()))
      serve.stop()
      serve.stop()
      await until(() => !alive(cli.pid()))
      await sleep(50)
      assert.deepEqual(started(cli.calls()), [['serve', '--https=9443', 'http://127.0.0.1:4100']])
    })
  }
})

test('refuses before starting anything', async t => {
  const cases: [string, Fake, RegExp][] = [
    ['signed out', { status: { ...running, BackendState: 'NeedsLogin' } }, /not running/],
    ['no HTTPS certificate', { status: { ...running, CertDomains: null } }, /trusted HTTPS name/],
    ['untrusted name', { status: { ...running, CertDomains: ['mac.example.com'], Self: { ...running.Self, DNSName: 'mac.example.com.' } } }, /trusted HTTPS name/],
    ['saved mapping', { config: mapping(4100) }, /already in use/],
    ['another foreground session', { config: { Foreground: { theirs: mapping(3000) } } }, /already in use/],
    ['TCP forward', { config: { TCP: { 9443: { TCPForward: '127.0.0.1:22' } } } }, /already in use/],
    ['Funnel', { config: { AllowFunnel: { [`${dns}:9443`]: true } } }, /already in use/],
  ]
  for (const [name, options, expected] of cases) {
    await t.test(name, async t => {
      const cli = fake(t, options)
      await assert.rejects(startServe(4100, unexpected), expected)
      assert.deepEqual(started(cli.calls()), [])
    })
  }
  await t.test('another local listener', async t => {
    const cli = fake(t)
    const server = createServer().listen(9443, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    await assert.rejects(startServe(4100, unexpected), /already in use/)
    assert.deepEqual(started(cli.calls()), [])
  })
})

test('stops its own process when the mapping is not exactly the private one', async t => {
  const cases: [string, object][] = [
    ['another target', mapping(3000)],
    ['Funnel', { ...mapping(4100), AllowFunnel: { [`${dns}:9443`]: true } }],
  ]
  for (const [name, session] of cases) {
    await t.test(name, async t => {
      const cli = fake(t, { session })
      await assert.rejects(startServe(4100, unexpected), /expected private mapping/)
      await until(() => !alive(cli.pid()))
    })
  }
})

test('rejects when serve exits during startup', async t => {
  fake(t, { serve: 'exit' })
  await assert.rejects(startServe(4100, unexpected), /stopped before it was ready/)
})

test('gives up on a CLI that never answers or never maps', async t => {
  for (const options of [{ hang: true }, { serve: 'silent' }] satisfies Fake[]) {
    await t.test(JSON.stringify(options), async t => {
      const cli = fake(t, options)
      t.mock.timers.enable({ apis: ['setTimeout'] })
      const result = assert.rejects(startServe(4100, unexpected), /did not respond in time/)
      const deadline = Date.now() + 5_000
      while (options.hang ? !cli.calls().length : !cli.pid()) {
        assert.ok(Date.now() < deadline)
        await turn()
      }
      t.mock.timers.tick(15_000)
      await result
      t.mock.timers.reset()
      await until(() => !alive(cli.pid()))
    })
  }
})

test('reports a later exit once', async t => {
  const cli = fake(t)
  let exits = 0
  const serve = await startServe(4100, () => { exits++ })
  process.kill(cli.pid(), 'SIGKILL')
  await until(() => exits > 0)
  serve.stop()
  await sleep(50)
  assert.equal(exits, 1)
})

test('ends the mapping when the host is killed', async t => {
  const cli = fake(t)
  const host = spawn(process.execPath, ['--input-type=module', '-e', `
    const { startServe } = await import(${JSON.stringify(new URL('./serve.ts', import.meta.url).href)})
    console.log((await startServe(4100, () => {})).origin)
    setInterval(() => {}, 1000)`], { env: { ...process.env, HOME: cli.home }, stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => host.kill('SIGKILL'))
  const [line] = await once(host.stdout, 'data')
  assert.equal(String(line).trim(), origin)
  assert.ok(alive(cli.pid()))
  host.kill('SIGKILL')
  await until(() => !alive(cli.pid()))
})
