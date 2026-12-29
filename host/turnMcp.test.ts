import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { openSessionEndpoint, withTurnMcp } from './turnMcp.ts'

const signal = new AbortController().signal
const entry = (id: string) => ({ id, label: id, example: {} })

test('one connected client reaches only the tools of the turn in progress', async t => {
  const endpoint = await openSessionEndpoint()
  t.after(() => endpoint.close())
  const probe = async () => (await fetch(endpoint.url, { method: 'POST', body: '{}' })).status
  assert.equal(await probe(), 404)
  const client = new Client({ name: 'fixture', version: '1.0.0' })
  t.after(() => client.close())
  const call = async (name: string) => JSON.stringify(await client.callTool({ name, arguments: { query: 'x' } }))
  let earlier: string | undefined
  for (const turn of ['first', 'second']) {
    await withTurnMcp([entry('library')], signal, 1, async () => turn, async ({ url, tools }) => {
      const release = endpoint.bind(tools!.serve)
      assert.throws(() => endpoint.bind(tools!.serve))
      if (turn === 'first') await client.connect(new StreamableHTTPClientTransport(new URL(endpoint.url)))
      assert.notEqual(url, earlier)
      earlier = url
      assert.match(await call('library'), new RegExp(turn))
      // The limit belongs to the turn, not to the address.
      assert.match(await call('library'), /Tool limit reached/)
      assert.equal((await fetch(endpoint.url, { headers: { Origin: 'https://example.org' } })).status, 404)
      assert.equal((await fetch(endpoint.url + '0')).status, 404)
      release()
      await assert.rejects(call('library'))
    })
    assert.equal(await probe(), 404)
  }
  endpoint.close()
  await assert.rejects(probe())
  assert.throws(() => endpoint.bind(() => {}))
})

test('a stopped turn is refused even while it is bound', async t => {
  const endpoint = await openSessionEndpoint()
  t.after(() => endpoint.close())
  const stop = new AbortController()
  await withTurnMcp([entry('library')], stop.signal, 1, async () => 'late', async ({ tools }) => {
    endpoint.bind(tools!.serve)
    stop.abort()
    assert.equal((await fetch(endpoint.url, { method: 'POST', body: '{}' })).status, 404)
  })
})

test('content a specialist must not receive seals the turn only when delegation is offered', async () => {
  for (const [ids, called, expected] of [
    [['delegate', 'chat/recall'], 'chat_recall', true],
    [['delegate', 'project/read'], 'project_read', true],
    [['delegate', 'project/save'], 'project_save', false],
    [['delegate', 'library'], 'library', false],
    [['chat/recall'], 'chat_recall', false],
  ] as const) {
    await withTurnMcp(ids.map(entry), signal, 1, async () => 'ok', async ({ url, tools }) => {
      const client = new Client({ name: 'fixture', version: '1.0.0' })
      await client.connect(new StreamableHTTPClientTransport(new URL(url)))
      try {
        assert.equal(tools!.sealed(), false)
        await client.callTool({ name: called, arguments: {} })
        assert.equal(tools!.sealed(), expected, ids.join())
      } finally { await client.close() }
    })
  }
})
