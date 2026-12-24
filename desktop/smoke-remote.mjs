// Drives the smoke build of glyph-remote against a disposable host behind a fake Tailscale.
// Opens windows and uses its own Keychain item, which it removes. No tailnet, no saved access touched.
// usage: node smoke-remote.mjs <smoke-binary> <web-export>
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'

const [binary, web] = process.argv.slice(2).map(path => resolve(path))
const root = resolve(import.meta.dirname, '..')
const home = mkdtempSync(join(tmpdir(), 'glyph-remote-'))
const target = join(home, 'target')
const dns = 'glyph.testnet.ts.net'
const SERVICE = 'local.glyph.remote.smoke'
const keychain = verb => spawnSync('/usr/bin/security', [verb, '-s', SERVICE], { stdio: 'ignore' }).status === 0
const until = async (what, check) => {
  for (let i = 0; i < 150; i++) {
    const value = await check()
    if (value) return value
    await sleep(100)
  }
  assert.fail('timed out: ' + what)
}

mkdirSync(join(home, '.local/bin'), { recursive: true })
writeFileSync(join(home, '.local/bin/tailscale'), `#!${process.execPath}
const fs = require('node:fs')
const file = ${JSON.stringify(target)}, dns = ${JSON.stringify(dns)}
const live = () => { try { const s = JSON.parse(fs.readFileSync(file)); process.kill(s.pid, 0); return s.url } catch { return null } }
if (process.argv[2] === 'status') console.log(JSON.stringify({BackendState:'Running',CertDomains:[dns],Self:{DNSName:dns,TailscaleIPs:['127.0.0.1']}}))
else if (process.argv[3] === 'status') console.log(JSON.stringify(live() ? {Foreground:{session:{TCP:{9443:{HTTPS:true}}, Web:{[dns+':9443']:{Handlers:{'/':{Proxy:live()}}}}}}} : {}))
else { fs.writeFileSync(file, JSON.stringify({pid:process.pid,url:process.argv.at(-1)})); setInterval(()=>{},1000) }
`, { mode: 0o700 })

let host, local
const startHost = async () => {
  host = spawn(process.execPath, ['host/main.ts', join(home, 'data'), web], { cwd: root, env: { HOME: home, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR }, stdio: ['ignore', 'pipe', 'inherit'] })
  const [line] = await once(createInterface({ input: host.stdout }), 'line', { signal: AbortSignal.timeout(10_000) })
  local = line.split('/#token=')
}
const stopHost = async () => { const closed = once(host, 'close'); host.kill('SIGTERM'); await closed }
const phones = async (method, body) => {
  const reply = await fetch(local[0] + '/api/phones', { method, body: body && JSON.stringify(body), headers: { Authorization: 'Bearer ' + local[1] } })
  assert.equal(reply.status, 200)
  return reply.json()
}

// Stands in for Tailscale HTTPS, and adds a probe to the page.
let onProbe, offsite = 0, secrets = [], seen = []
const probe = `<script>(async () => {
  const token = sessionStorage.getItem('glyph.pair.token') ?? ''
  sessionStorage.setItem('glyph.token', token) // The page only pairs over https, so use its local mode here.
  const report = data => fetch('/__probe', { method: 'POST', body: JSON.stringify(data) }).then(r => r.text())
  const ipc = await window.__TAURI_INTERNALS__?.invoke('connect', { link: null }).then(() => 'allowed', e => 'denied: ' + e)
  const popup = window.open('OFFSITE/popup') === null ? 'blocked' : 'opened'
  const frame = document.createElement('iframe'); frame.src = 'OFFSITE/frame'; document.documentElement.append(frame)
  location.assign('OFFSITE/page')
  await new Promise(r => setTimeout(r, 1500))
  frame.remove()
  const next = await report({ token, ipc, popup, flag: window.__GLYPH_REMOTE__, href: location.href, text: document.body.innerText })
  if (next) location.assign(next)
})()</script>`
const other = createServer((_, response) => { offsite++; response.end('offsite') }).listen(0, '127.0.0.1')
await once(other, 'listening')
const proxy = createServer(async (incoming, response) => {
  let body = ''
  if (incoming.method === 'POST') for await (const chunk of incoming) body += chunk
  if (incoming.url === '/__probe') return onProbe(JSON.parse(body), response)
  if (incoming.url === '/api/pair') {
    secrets.push(JSON.parse(body).code)
    const args = execFileSync('/bin/ps', ['-axww', '-o', 'args='], { encoding: 'utf8', maxBuffer: 1e8 })
    assert(args.includes('/usr/bin/curl'), 'the pairing request was not observed')
    assert(!args.includes(secrets.at(-1)), 'the code is visible in process arguments')
  }
  const headers = { ...incoming.headers, host: dns + ':9443' }
  if (headers.origin) headers.origin = `https://${dns}:9443`
  delete headers['accept-encoding']
  let url
  try { url = JSON.parse(readFileSync(target, 'utf8')).url } catch { return response.writeHead(502).end() }
  request(url + incoming.url, { method: incoming.method, headers }, reply => {
    seen.push(`${incoming.method} ${incoming.url} ${reply.statusCode}`)
    let page = Buffer.alloc(0)
    reply.on('data', chunk => { page = Buffer.concat([page, chunk]) }).on('end', () => {
      const html = incoming.url === '/'
      if (html) page = Buffer.from(page.toString().replace('<head>', () => '<head>' + probe.replaceAll('OFFSITE', `http://127.0.0.1:${other.address().port}`)))
      const { 'content-length': _, 'transfer-encoding': __, ...rest } = reply.headers
      response.writeHead(reply.statusCode, { ...rest, 'content-length': page.length }).end(page)
    })
  }).on('error', () => response.writeHead(502).end()).end(body)
}).listen(0, '127.0.0.1')
await once(proxy, 'listening')

let app, output = ''
const launch = link => {
  seen = []
  app = spawn(binary, [], { env: { HOME: homedir(), PATH: '/usr/bin:/bin', TMPDIR: process.env.TMPDIR, ...link && { GLYPH_SMOKE_LINK: link } }, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const stream of [app.stdout, app.stderr]) stream.on('data', chunk => { output += chunk })
}
const quit = async () => { const closed = once(app, 'close'); app.kill('SIGKILL'); await closed }
const opened = (next = '') => new Promise((done, fail) => {
  const timer = setTimeout(() => fail(Error('the remote page did not open\n' + seen.join('\n') + output)), 15_000)
  onProbe = (data, response) => { clearTimeout(timer); response.end(next); done(data) }
})
const link = async () => (await phones('POST', { remember: true })).link.replace(`https://${dns}:9443`, `http://127.0.0.1:${proxy.address().port}`)

const guard = setTimeout(() => { console.error('smoke: timed out'); app?.kill('SIGKILL'); host?.kill('SIGKILL'); process.exit(1) }, 90_000)
try {
  assert(!keychain('find-generic-password'), 'a previous smoke run left a Keychain item')
  await startHost()

  let page = opened()
  launch(await link())
  const first = await page
  secrets.push(first.token)
  assert.match(first.token, /^[\w-]{43}$/)
  assert.equal(first.flag, true)
  assert.match(first.ipc, /^denied: .*not allowed/i)
  assert.equal(first.popup, 'blocked')
  assert.equal(offsite, 0, 'a page outside the host was loaded')
  assert(!first.href.includes('#'), 'a secret is in the address')
  assert.match(first.text, /Message Doug/, 'the workspace did not render')
  let { devices } = await phones('GET')
  assert.deepEqual(devices.map(d => [d.name, d.remembered]), [['MacBook', true]])
  assert.equal(spawnSync('/usr/bin/pgrep', ['-P', String(app.pid)]).status, 1, 'the app started a child process')
  await quit()
  console.log('ok: pairs, renders the remote workspace, blocks navigation, popups and IPC')

  await stopHost()
  launch()
  await sleep(2000)
  assert(!seen.some(line => line.startsWith('GET / ')), 'opened a page while the host was down')
  await quit()
  assert(keychain('find-generic-password'), 'an outage dropped the saved access')
  await startHost()
  await until('private access resumes', () => existsSync(target) && phones('GET').then(s => s.enabled))
  page = opened('glyph-remote:forget')
  launch()
  assert.equal((await page).token, first.token)
  console.log('ok: keeps access through an outage and reconnects after host and app restarts')

  await until('the host forgets this Mac', async () => (await phones('GET')).devices.length === 0)
  await until('the Keychain item is removed', () => !keychain('find-generic-password'))
  await quit()
  console.log('ok: forgetting ends access on both sides')

  page = opened()
  launch(await link())
  secrets.push((await page).token)
  await quit()
  ;({ devices } = await phones('GET'))
  await phones('DELETE', { id: devices[0].id })
  launch()
  await until('the revoked access is refused', () => seen.includes('GET /api/state 401'))
  await sleep(500)
  assert(!seen.some(line => line.startsWith('GET / ')), 'opened a page with revoked access')
  await quit()
  console.log('ok: revoked access returns to pairing')

  assert(!existsSync(join(homedir(), 'Library/Application Support', SERVICE)), 'the app created local data')
  for (const secret of secrets) assert(!output.includes(secret), 'a secret was printed')
  console.log('smoke: ok')
} finally {
  clearTimeout(guard)
  app?.kill('SIGKILL')
  if (host?.exitCode === null) await stopHost()
  proxy.close()
  proxy.closeAllConnections()
  other.close()
  keychain('delete-generic-password')
  rmSync(home, { recursive: true, force: true })
}
