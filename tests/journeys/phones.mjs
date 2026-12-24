import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

test('J06: a remembered app reconnects after a host restart until the owner revokes it', {timeout: 60000}, async t => {
  const home = await mkdtemp(join(tmpdir(), 'glyph-phones-'))
  const data = join(home, 'data')
  const target = join(home, 'target')
  const dns = 'glyph.testnet.ts.net'
  await mkdir(join(home, '.local/bin'), {recursive: true})
  // Never reaches a real Tailscale: this path is searched first. The mapping ends with its process.
  await writeFile(join(home, '.local/bin/tailscale'), `#!${process.execPath}
const fs = require('node:fs')
const file = ${JSON.stringify(target)}, dns = ${JSON.stringify(dns)}
const live = () => { try { const s = JSON.parse(fs.readFileSync(file)); process.kill(s.pid, 0); return s.url } catch { return null } }
if (process.argv[2] === 'status') console.log(JSON.stringify({BackendState:'Running',CertDomains:[dns],Self:{DNSName:dns,TailscaleIPs:['127.0.0.1']}}))
else if (process.argv[3] === 'status') console.log(JSON.stringify(live() ? {Foreground:{session:{TCP:{9443:{HTTPS:true}}, Web:{[dns+':9443']:{Handlers:{'/':{Proxy:live()}}}}}}} : {}))
else { fs.writeFileSync(file, JSON.stringify({pid:process.pid,url:process.argv.at(-1)})); setInterval(()=>{},1000) }
`, {mode: 0o700})
  let child, closed
  const start = async () => {
    child = spawn(process.execPath, ['host/main.ts', data, resolve('dist/web')], {env: {...process.env, HOME: home}, stdio: ['ignore', 'pipe', 'inherit']})
    closed = once(child, 'close')
    const [url] = await once(createInterface({input: child.stdout}), 'line', {signal: AbortSignal.timeout(10000)})
    return url
  }
  const stop = async () => { child.kill('SIGTERM'); await closed }
  t.after(async () => { await stop(); await rm(home, {recursive: true, force: true}) })
  const proxy = async (path, method = 'GET', headers = {}, body) => {
    const {url} = JSON.parse(await readFile(target, 'utf8'))
    return new Promise((resolve, reject) => {
      const req = request(url + path, {method, headers: {host: dns + ':9443', ...headers}}, res => {
        let text = ''
        res.on('data', chunk => text += chunk).on('end', () => resolve({status: res.statusCode, text}))
      })
      req.on('error', reject).end(body)
    })
  }
  const status = async auth => (await proxy('/api/state', 'GET', {authorization: auth}).catch(() => ({status: 0}))).status
  const until = async (auth, expected) => {
    for (let i = 0; i < 100 && await status(auth) !== expected; i++) await sleep(100)
    assert.equal(await status(auth), expected)
  }
  const browser = await chromium.launch({channel: 'chrome'})
  t.after(() => browser.close())
  const settings = async url => {
    const page = await browser.newPage({viewport: {width: 1280, height: 900}})
    page.setDefaultTimeout(8000)
    await page.goto(url)
    await page.getByTestId('open-settings').click()
    return page
  }
  const pair = async (page, headers) => {
    const before = await page.getByTestId('phone-link').innerText().catch(() => '')
    await page.getByTestId('phone-remember').click()
    await page.waitForFunction(old => {
      const text = document.querySelector('[data-testid="phone-link"]')?.textContent
      return text && text !== old
    }, before)
    const code = (await page.getByTestId('phone-link').innerText()).split('#pair=')[1]
    const reply = await proxy('/api/pair', 'POST', headers, JSON.stringify({code, device: 'iPhone'}))
    return 'Bearer ' + JSON.parse(reply.text).token
  }

  let page = await settings(await start())
  await page.getByTestId('phone-remember').waitFor()
  const app = await pair(page, {})
  const tab = await pair(page, {origin: 'https://' + dns + ':9443'})
  assert.deepEqual([await status(app), await status(tab)], [200, 200])
  assert.ok(!(await readFile(join(data, 'phones.json'), 'utf8')).includes(app.slice(7)))
  await stop()
  assert.equal(await status(app), 0)

  page = await settings(await start())
  await until(app, 200)
  assert.equal(await status(tab), 401)
  assert.equal((await proxy('/api/phones', 'GET', {authorization: app})).status, 404)
  await page.getByText('Refresh', {exact: true}).first().click()
  await page.getByText(/^Remembered · Paired .* · Last active/).waitFor()
  if (process.env.SHOT) { await page.locator('[data-testid^="phone-revoke-"]').scrollIntoViewIfNeeded(); await page.screenshot({path: process.env.SHOT}) }
  await page.locator('[data-testid^="phone-revoke-"]').click()
  await page.locator('[data-testid^="phone-device-"]').waitFor({state: 'detached'})
  assert.equal(await status(app), 401)
  await stop()
  await rm(target)

  page = await settings(await start())
  await page.getByText('Phone access · Off').waitFor()
  await assert.rejects(access(target))
})
