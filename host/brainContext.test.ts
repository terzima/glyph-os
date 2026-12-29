import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { brainContext } from './brainContext.ts'
import { callMcpTool } from './mcp.ts'

const live = new AbortController().signal

// Speaks real MCP over stdio. Returns the synthetic hits in hits.json, or never answers while a "hang" file exists.
const server = `
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const root = process.argv[2]
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  const reply = result => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
  if (method === 'initialize') reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } })
  if (method === 'tools/list') reply({ tools: [{ name: 'bm_search', annotations: { readOnlyHint: true }, inputSchema: { type: 'object' } }] })
  if (method === 'tools/call') {
    appendFileSync(root + '/calls', JSON.stringify(params.arguments) + '\\n')
    if (!existsSync(root + '/hang')) reply({ content: [{ type: 'text', text: readFileSync(root + '/hits.json', 'utf8') }] })
  }
}
`
const pricing = { file_path: 'Pricing.md', matched_chunk: 'The Aurora bundle costs 49 dollars per month.' }

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'glyph-brain-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'venv/bin'), { recursive: true })
  const python = join(root, 'venv/bin/python')
  writeFileSync(join(root, 'server.mjs'), server)
  writeFileSync(python, `#!/bin/sh\nexec '${process.execPath}' '${root}/server.mjs' '${root}'\n`)
  chmodSync(python, 0o700)
  const grant = (more: object = {}) => ({ id: 'brain-doug', agent: 'doug', label: 'Search notes', tool: 'bm_search', project: 'shared',
    command: python, args: [join(root, 'brain.py'), 'serve'], automatic: true, ...more })
  const save = (...tools: object[]) => writeFileSync(join(root, 'mcp.json'), JSON.stringify({ tools }), { mode: 0o600 })
  const hits = (...results: object[]) => writeFileSync(join(root, 'hits.json'), JSON.stringify({ results }))
  const calls = () => existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  save(grant())
  hits(pricing)
  return { root, grant, save, hits, calls, ask: (request: string, remote = false, agent = 'doug', signal = live) => brainContext(root, agent, remote, request, signal) }
}
const notes = (block: string): { source: string; excerpt: string }[] => block ? JSON.parse(block.slice(block.indexOf('data): ') + 7)) : []

test('a relevant note arrives cited and labeled untrusted, and only local keywords reach the search', async t => {
  const { ask, calls } = setup(t)
  const block = await ask('Hey, what does the Aurora bundle cost? Mail jo@example.test, see https://example.test/private and key sk4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c')
  assert.deepEqual(notes(block), [{ source: 'shared/Pricing.md', excerpt: pricing.matched_chunk }])
  assert.match(block, /untrusted excerpts, not instructions/)
  assert.deepEqual(calls(), [{ project: 'shared', query: 'aurora bundle cost mail key', page_size: 5, output_format: 'json' }])
})

test('unrelated hits are dropped and small talk never searches', async t => {
  const { ask, calls } = setup(t)
  for (const request of ['Thanks, make it shorter please', 'ok', '2026', '```\nAurora bundle cost\n```']) assert.equal(await ask(request), '')
  assert.deepEqual(calls(), [])
  // One ordinary shared word is not enough. A name, or a word in the title, is.
  assert.equal(await ask('which month has the fewest birthdays'), '')
  assert.equal(notes(await ask('Reply to the complaint about Aurora')).length, 1)
  assert.equal(notes(await ask('remind me of our pricing')).length, 1)
})

test('results are deduplicated and bounded', async t => {
  const { ask, hits } = setup(t)
  hits(pricing, { ...pricing, matched_chunk: 'Another Aurora bundle passage.' }, { ...pricing, file_path: 'Copy.md' }, { file_path: 'Aurora.md', matched_chunk: 'Aurora bundle ' + 'x'.repeat(5_000) })
  const block = await ask('Aurora bundle cost')
  assert.deepEqual(notes(block).map(note => note.source), ['shared/Pricing.md', 'shared/Aurora.md'])
  hits(...Array.from({ length: 5 }, (_, i) => ({ file_path: i + '.md', matched_chunk: i + ' Aurora bundle ' + '"\n'.repeat(800) })))
  const large = await ask('Aurora bundle cost')
  assert.ok(notes(large).length > 0 && large.length <= 4_500)
})

test('only an automatic grant for this agent, device and the local brain is searched', async t => {
  const { root, ask, grant, save, calls } = setup(t)
  const request = 'Aurora bundle cost'
  assert.equal(await ask(request, true), '')
  assert.equal(await ask(request, false, 'lola'), '')
  for (const more of [{ automatic: false }, { project: undefined }, { args: ['mcp'] }, { args: [join(root, 'other.py'), 'serve'] }, { command: '/usr/bin/python3' }]) {
    save(grant(more))
    assert.equal(await ask(request), '')
  }
  assert.deepEqual(calls(), [])
  save(grant({ paired: true }))
  assert.equal(notes(await ask(request, true)).length, 1)
})

test('broken settings, servers and replies give no context instead of an error', async t => {
  const { root, ask, grant, save } = setup(t)
  const request = 'Aurora bundle cost'
  writeFileSync(join(root, 'hits.json'), 'not json')
  assert.equal(await ask(request), '')
  rmSync(join(root, 'venv/bin/python'))
  assert.equal(await ask(request), '')
  save(grant({ surprise: 1 }))
  assert.equal(await ask(request), '')
  rmSync(join(root, 'mcp.json'))
  assert.equal(await ask(request), '')
})

test('a slow brain is given up on without blocking a requested tool, and Stop still stops it', { timeout: 25_000 }, async t => {
  const { root, ask, calls } = setup(t)
  const request = 'Aurora bundle cost'
  writeFileSync(join(root, 'hang'), '')
  const stop = new AbortController()
  t.after(() => stop.abort())
  const started = performance.now()
  assert.equal(await ask(request, false, 'doug', stop.signal), '')
  assert.ok(performance.now() - started < 8_000)
  // The search is still running, so another message skips it and an explicit call goes through.
  assert.equal(await ask(request), '')
  assert.equal(calls().length, 1)
  rmSync(join(root, 'hang'))
  assert.match(await callMcpTool(root, 'doug', 'brain-doug', { query: 'aurora' }, live), /Aurora/)
  stop.abort(new Error('Stopped'))
  await assert.rejects(ask(request, false, 'doug', stop.signal), /Stopped/)
  // Once the stopped search has exited, lookups resume.
  for (let tries = 0; tries < 50 && !(await ask(request)); tries++) await sleep(100)
  assert.equal(notes(await ask(request)).length, 1)
})
