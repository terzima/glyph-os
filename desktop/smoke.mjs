// Starts the packaged host through its supervisor, without opening a window, and checks that it
// serves the web export and leaves no process behind. usage: node smoke.mjs <path-to-app>
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const app = resolve(process.argv[2])
const data = mkdtempSync(join(tmpdir(), 'glyph smoke '))
const child = spawn(join(app, 'Contents/MacOS/glyph-os'), ['--supervise', data], {
  detached: true,
  stdio: ['pipe', 'pipe', 'inherit'],
})
const exited = once(child, 'exit')
const guard = setTimeout(() => {
  console.error('smoke: timed out')
  process.exitCode = 1
  try { process.kill(-child.pid, 'SIGKILL') } catch {}
}, 30_000)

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
  console.log('smoke: ok')
} finally {
  clearTimeout(guard)
  try { process.kill(-child.pid, 'SIGKILL') } catch {}
  rmSync(data, { recursive: true, force: true })
}
