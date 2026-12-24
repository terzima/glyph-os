import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Phones } from './phones.ts'

const origin = 'https://mac.example.ts.net:9443'
const serve = async () => ({ origin, stop() {} })
const handler = () => {}
const bearer = (token: string | null) => { assert.ok(token); return 'Bearer ' + token }

function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'glyph-phones-'))
  const path = join(directory, 'phones.json')
  const opened: Phones[] = []
  t.after(() => {
    for (const phones of opened) phones.stop()
    chmodSync(directory, 0o700)
    rmSync(directory, { recursive: true, force: true })
  })
  const open = () => { const phones = new Phones(directory); opened.push(phones); return phones }
  const pair = async (phones: Phones, remember: boolean, device?: unknown) => {
    const { link } = await phones.invite(serve, handler, remember)
    return bearer(phones.exchange(link.split('#pair=')[1], device))
  }
  return { directory, path, open, pair }
}

test('J06: only the latest invitation is valid for two minutes and stopping invalidates sessions', async t => {
  const phones = new Phones()
  t.after(() => phones.stop())
  t.mock.timers.enable({ apis: ['Date'], now: 1234 })
  const invite = async () => {
    const {link} = await phones.invite(async () => ({origin:'https://mac.example.ts.net:9443',stop() {}}), () => {})
    return link.split('#pair=')[1]
  }
  const previous = await invite()
  const next = await invite()
  assert.equal(phones.exchange(previous), null)
  t.mock.timers.tick(120000)
  assert.equal(phones.exchange(next), null)
  const auth = 'Bearer ' + phones.exchange(await invite())
  assert.ok(phones.authorized(auth))
  const pending = await invite()
  phones.stop()
  assert.equal(phones.exchange(pending), null)
  assert.equal(phones.authorized(auth), false)
})

test('J06: only a remembered native device survives a restart, and its token is never written', async t => {
  const { directory, path, open, pair } = setup(t)
  let phones = open()
  const usual = await pair(phones, false, 'iPhone')
  assert.deepEqual(readdirSync(directory), [])
  const browser = await pair(phones, true)
  assert.deepEqual(readdirSync(directory), [])
  const native = await pair(phones, true, ' iPhone\u202e\n ' + 'x'.repeat(100))
  assert.ok([usual, browser, native].every(auth => phones.authorized(auth)))
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(directory), ['phones.json'])
  assert.ok(!readFileSync(path, 'utf8').includes(native.slice(7)))
  assert.ok(!JSON.stringify(phones.status()).includes(JSON.parse(readFileSync(path, 'utf8')).devices[0].hash))

  phones.stop()
  assert.equal(phones.authorized(native), false)
  phones = open()
  assert.equal(phones.authorized(native), false, 'access stays off until private Serve is ready')
  await phones.resume(serve, handler)
  assert.deepEqual([usual, browser, native].map(auth => phones.authorized(auth)), [false, false, true])
  const [device] = phones.status().devices
  assert.equal(device.name, 'iPhone ' + 'x'.repeat(33))
})

test('J06: revoking one device cuts off its open request, spares the others and survives a restart', async t => {
  const { open, pair } = setup(t)
  let phones = open()
  const first = await pair(phones, true, 'iPhone')
  const second = await pair(phones, true, 'iPad')
  let port = 0
  phones.stop()
  phones = open()
  await phones.resume(async value => { port = value; return { origin, stop() {} } }, (req, res) => {
    phones.track(req.headers.authorization!, res)
    res.flushHeaders()
  })
  const hold = (authorization: string) => new Promise<import('node:http').IncomingMessage>((resolve, reject) =>
    request({ port, host: '127.0.0.1', headers: { authorization } }, resolve).on('error', reject).end())
  const [cut, kept] = await Promise.all([hold(first), hold(second)])
  const ended = new Promise(resolve => cut.on('error', resolve))
  kept.on('error', () => {})
  const { id } = phones.status().devices.find(device => device.name === 'iPhone')!
  await phones.manage('DELETE', JSON.stringify({ id }), serve, handler)
  await ended
  assert.equal(kept.destroyed, false)
  assert.deepEqual([first, second].map(auth => phones.authorized(auth)), [false, true])

  phones.stop()
  phones = open()
  await phones.resume(serve, handler)
  assert.deepEqual([first, second].map(auth => phones.authorized(auth)), [false, true])
  phones.forget(second)
  phones.stop()
  phones = open()
  await phones.resume(async () => assert.fail('Nothing is remembered, so access must stay off'), handler)
  assert.equal(phones.status().enabled, false)
})

test('J06: revoke all clears saved devices and ambiguous owner requests change nothing', async t => {
  const { directory, open, pair } = setup(t)
  const phones = open()
  const auth = await pair(phones, true, 'iPhone')
  for (const body of ['{}', 'null', '{', '{"id":1}']) {
    await assert.rejects(phones.manage('DELETE', body, serve, handler), { status: 400 })
  }
  assert.ok(phones.authorized(auth))
  const status = await phones.manage('DELETE', '', serve, handler)
  assert.equal(status.enabled, false)
  assert.deepEqual(status.devices, [])
  assert.deepEqual(readdirSync(directory), [])
})

test('J06: a revocation that cannot be saved is blocked at once, reported and can be retried', async t => {
  const { directory, open, pair } = setup(t)
  const phones = open()
  const auth = await pair(phones, true, 'iPhone')
  const { id } = phones.status().devices[0]
  chmodSync(directory, 0o500)
  assert.throws(() => phones.revoke(id), { status: 500 })
  assert.equal(phones.authorized(auth), false)
  assert.equal(phones.status().devices[0].blocked, true)
  const { link } = await phones.invite(serve, handler, true)
  assert.throws(() => phones.exchange(link.split('#pair=')[1], 'iPad'))
  assert.equal(phones.status().paired, 0)
  chmodSync(directory, 0o700)
  phones.revoke(id)
  assert.deepEqual(phones.status().devices, [])
  assert.deepEqual(open().status().devices, [])
})

test('J06: damaged records grant nothing and stay until the owner clears them', async t => {
  const { path, open, pair } = setup(t)
  const auth = await pair(open(), true, 'iPhone')
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  for (const text of ['', '{', 'null', JSON.stringify({ ...saved, version: 2 }),
    JSON.stringify({ version: 1, devices: [...saved.devices, { id: 'x' }] })]) {
    writeFileSync(path, text)
    const phones = open()
    assert.equal(phones.status().unreadable, true)
    await phones.resume(async () => assert.fail('Access must stay off'), handler)
    await assert.rejects(phones.invite(serve, handler, true), { status: 409 })
    const usual = await pair(phones, false)
    assert.deepEqual([auth, usual].map(value => phones.authorized(value)), [false, true])
    phones.forget(usual)
    assert.equal(readFileSync(path, 'utf8'), text)
    phones.revokeAll()
    assert.equal(phones.status().unreadable, false)
    assert.deepEqual(open().status().devices, [])
  }
})

test('J06: losing private Serve keeps remembered devices off until it returns, and stopping cancels retries', async t => {
  const { open, pair } = setup(t)
  let phones = open()
  const auth = await pair(phones, true, 'iPhone')
  phones.stop()
  phones = open()
  let attempts = 0
  let lose = () => {}
  await phones.resume(async (_port, onExit) => {
    if (++attempts < 3) throw Error('Tailscale is not running')
    lose = onExit
    return { origin, stop() {} }
  }, handler, [0, 0])
  assert.equal(attempts, 3)
  const temporary = await pair(phones, false)
  lose()
  assert.deepEqual([auth, temporary].map(value => phones.authorized(value)), [false, false])
  await phones.manage('POST', '{"resume":true}', serve, handler)
  assert.deepEqual([auth, temporary].map(value => phones.authorized(value)), [true, false])

  phones.stop()
  phones = open()
  attempts = 0
  let stopped = 0
  await phones.resume(async () => {
    attempts++
    phones.revokeAll()
    return { origin, stop() { stopped++ } }
  }, handler, [0, 0])
  assert.deepEqual([attempts, stopped, phones.status().enabled], [1, 1, false])
})
