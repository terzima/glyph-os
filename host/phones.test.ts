import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Phones } from './phones.ts'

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
