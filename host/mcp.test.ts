import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { callMcpTool, mcpTools } from './mcp.ts'

const signal = new AbortController().signal
const SECRET = 'synthetic-secret-value'

// A stand-in MCP server that speaks the real stdio protocol and logs what reached it.
const server = `
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const log = line => appendFileSync(process.argv[2], JSON.stringify(line) + '\\n')
log({ pid: process.pid })
const read = { annotations: { readOnlyHint: true }, inputSchema: { type: 'object' } }
const text = text => ({ content: [{ type: 'text', text }] })
const answers = {
  bm_search: args => text(JSON.stringify(args.query === 'bounded' ? { results: Array(8).fill({
    file_path:'Campaign.md', matched_chunk:'approved opening', content:'unneeded whole file', score:0.9
  }) } : args)),
  day: ({ day }) => text('Events on ' + day),
  leak: () => text('https://example.test/?key=' + process.env.TOKEN),
  problem: () => ({ ...text('Unknown day for ' + process.env.TOKEN), isError: true }),
  huge: () => text('x'.repeat(64001)),
  picture: () => ({ content: [{ type: 'image', data: 'AA==', mimeType: 'image/png' }] }),
  environment: () => text(Object.keys(process.env).join()),
  crash: () => process.exit(3),
  hang: () => undefined,
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  const reply = result => result && console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
  if (method === 'initialize') reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } })
  if (method === 'tools/list') reply({ tools: [...Object.keys(answers).map(name => ({ name, ...read })), { ...read, name: 'write', annotations: {} }] })
  if (method === 'tools/call') { log({ call: params }); reply(answers[params.name]?.(params.arguments) ?? (params.name === 'write' ? text('written') : undefined)) }
}
`

function setup(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'glyph-mcp-test-'))
  t.after(() => rmSync(folder, { recursive: true }))
  const script = join(folder, 'server.mjs')
  const log = join(folder, 'calls')
  const file = join(folder, 'mcp.json')
  writeFileSync(script, server)
  const grant = (tool: string, more: object = {}) =>
    ({ id: tool, agent: 'doug', label: 'Read ' + tool, tool, command: process.execPath, args: [script, log], env: { TOKEN: SECRET }, ...more })
  const save = (...tools: object[]) => writeFileSync(file, JSON.stringify({ tools }), { mode: 0o600 })
  // The child can create the log before its first append finishes.
  const lines = () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0,-1).map(line => JSON.parse(line)) : []
  const alive = () => lines().filter(({ pid }) => {
    try { return pid && process.kill(pid, 0) } catch { return false }
  })
  return { folder, file, grant, save, lines, alive, call: (id: unknown, args: unknown = {}, agent = 'doug', stop = signal) => callMcpTool(folder, agent, id, args, stop) }
}

test('J06: only the granted agent sees or runs a tool, once, with the reviewed arguments', async t => {
  const { folder, grant, save, lines, alive, call } = setup(t)
  assert.deepEqual(await mcpTools(folder, 'doug'), [])
  save(grant('day', { example: { day: '2026-12-23' } }), grant('leak', { agent: 'lola' }))

  assert.deepEqual(await mcpTools(folder, 'doug', true), [])
  const shown = await mcpTools(folder, 'doug')
  assert.deepEqual(shown, [{ id: 'day', label: 'Read day', tool: 'day', example: { day: '2026-12-23' } }])
  assert.deepEqual(await mcpTools(folder, ''), [])
  for (const [id, agent] of [['day', 'lola'], ['leak', 'doug'], ['hang', 'doug'], [undefined, 'doug']]) await assert.rejects(call(id, {}, agent), { status: 403 })
  for (const args of [null, [], 'day']) await assert.rejects(call('day', args), { status: 400 })
  await assert.rejects(call('day', { day: 'x'.repeat(16 * 1024) }), { status: 413 })
  assert.deepEqual(lines(), [], 'a refused call started the server')

  assert.equal(await call('day', { day: 'Friday' }), 'Events on Friday')
  assert.deepEqual(lines().slice(1), [{ call: { name: 'day', arguments: { day: 'Friday' } } }])
  assert.deepEqual(alive(), [])

  save(grant('day', { agent: 'lola' }))
  await assert.rejects(call('day'), { status: 403 }, 'a removed grant still worked')
})

test('J06: a paired device gets only tools the owner also allowed there', async t => {
  const { folder, grant, save, lines } = setup(t)
  save(grant('day'), grant('leak', { paired: true }))
  assert.deepEqual((await mcpTools(folder, 'doug', true)).map(({ id }) => id), ['leak'])
  assert.deepEqual(await mcpTools(folder, 'lola', true), [])
  await assert.rejects(callMcpTool(folder, 'doug', 'day', {}, signal, true), { status: 403 })
  assert.deepEqual(lines(), [])
  assert.match(await callMcpTool(folder, 'doug', 'leak', {}, signal, true), /•••/)
})

test('a tool that is missing or not marked read-only is never called', async t => {
  const { grant, save, lines, call } = setup(t)
  save(grant('write'), grant('absent'))
  await assert.rejects(call('write'), { status: 403 })
  await assert.rejects(call('absent'), { status: 422 })
  assert.equal(lines().some(line => line.call), false)
})

test('settings and secrets stay on the host', async t => {
  const { grant, save, call } = setup(t)
  process.env.GLYPH_SYNTHETIC = SECRET
  t.after(() => { delete process.env.GLYPH_SYNTHETIC })
  save(grant('leak'), grant('problem'), grant('environment'), grant('crash'), grant('broken', { command: '/nonexistent/' + SECRET }))
  assert.equal(await call('leak'), 'https://example.test/?key=•••')
  await assert.rejects(call('problem'), { status: 422, message: 'The tool reported a problem. Unknown day for •••' })
  const names = await call('environment')
  assert.match(names, /TOKEN/)
  assert.doesNotMatch(names, /GLYPH_SYNTHETIC/)
  for (const id of ['crash', 'broken']) await assert.rejects(call(id), { status: 422, message: /^The tool could not complete this request/ })
})

test('results without usable text are refused', async t => {
  const { grant, save, call } = setup(t)
  save(grant('huge'), grant('picture'))
  await assert.rejects(call('huge'), { status: 422, message: /too long/ })
  await assert.rejects(call('picture'), { status: 422, message: /no text/ })
})

test('one call runs at a time and stopping it ends the server', { timeout: 20_000 }, async t => {
  const { grant, save, lines, alive, call } = setup(t)
  save(grant('hang'), grant('day'))
  const stop = new AbortController()
  const running = assert.rejects(call('hang', {}, 'doug', stop.signal), { name: 'AbortError' })
  while (!lines().some(line => line.call)) await sleep(20)
  await assert.rejects(call('day'), { status: 409 })
  stop.abort()
  await running
  assert.deepEqual(alive(), [])
  assert.equal(await call('day', { day: 'Monday' }), 'Events on Monday')
})

test('an unsafe or mistyped settings file grants nothing', async t => {
  const { folder, file, grant, save } = setup(t)
  const refused = () => assert.rejects(mcpTools(folder, 'doug'), { status: 409 })
  for (const bad of [{ agent: undefined }, { command: 'node' }, { agents: ['doug'] }, { args: 'x' }, { env: { TOKEN: 1 } }, { paired: 'yes' }]) {
    save(grant('day', bad))
    await refused()
  }
  save(grant('day'), grant('day', { agent: 'lola' }))
  await refused()
  writeFileSync(file, '{')
  await refused()
  save(grant('day'))
  chmodSync(file, 0o644)
  await refused()
  chmodSync(file, 0o600)
  assert.equal((await mcpTools(folder, 'doug')).length, 1)
  renameSync(file, file + '.real')
  symlinkSync(file + '.real', file)
  await refused()
})

test('automatic lookups require both grants, honor revocation and sum usage', async t => {
  const { folder, grant, save, lines } = setup(t)
  const { runAutomatic } = await import('./automatic.ts')
  const { Library } = await import('./library.ts')
  const library = new Library(folder, false)
  const lookup = 'GLYPH_TOOL\n' + JSON.stringify({ id: 'mcp/day', args: { day: 'Friday' } })
  const run = (remote: boolean, grants: string[], revoke = false) =>
    runAutomatic(folder, library, { agent: 'doug', remote }, grants, signal, () => {}, async (prompt, round) => {
      assert.ok(!prompt.includes(SECRET))
      if (round) assert.match(prompt, /Events on Friday/)
      if (revoke) save(grant('day'))
      return { text: !prompt.includes('mcp/day') ? 'No access' : round ? 'Found Friday' : lookup, inputTokens: 7, apiUsd: 0.01 }
    })
  const allow = ['automaticMcp']
  save(grant('day'))
  assert.equal((await run(false, allow)).text, 'No access')
  save(grant('day', { automatic: true }))
  assert.equal((await run(false, [])).text, 'No access')
  assert.equal((await run(true, allow)).text, 'No access')
  await assert.rejects(run(false, allow, true), { status: 403 })
  assert.equal(lines().length, 0)
  save(grant('day', { automatic: true, paired: true }))
  const answer = await run(true, allow)
  assert.deepEqual(answer.toolCalls, ['Read day'])
  assert.equal(answer.inputTokens, 14)
  assert.equal(answer.apiUsd, 0.02)
  assert.equal(lines().filter(entry => entry.call).length, 1)
})

test('Basic Memory grants pin one project for manual and automatic searches', async t => {
  const { folder, grant, save, lines, call } = setup(t)
  save(grant('bm_search', { project: 'brand', automatic: true }))
  for (const extra of [{ project: 'private' }, { all_projects: true }, { projects: ['other'] }]) {
    await assert.rejects(call('bm_search', { query: 'launch', ...extra }), { status: 400 })
  }
  assert.deepEqual(lines(), [])
  const result = await callMcpTool(folder, 'doug', 'bm_search', { query: 'launch' }, signal, false, true)
  assert.deepEqual(JSON.parse(result), { project: 'brand', query: 'launch', page_size: 5, output_format: 'json' })
})

test('delegated reads require an independent grant and respect paired access', async t => {
  const {folder, grant, save, lines} = setup(t)
  const lookup = (remote = false) => callMcpTool(folder,'doug','day',{day:'Friday'},signal,remote,true,true)
  for (const flags of [{automatic:true}, {delegated:true}]) {
    save(grant('day',flags))
    await assert.rejects(lookup(), {status:403})
  }
  save(grant('day',{automatic:true,delegated:true}))
  await assert.rejects(lookup(true), {status:403})
  assert.deepEqual(lines(),[])
  assert.equal(await lookup(),'Events on Friday')
})

test('automatic shared notes supply bounded source excerpts without whole documents', async t => {
  const {folder, grant, save} = setup(t)
  save(grant('bm_search', {project:'shared', automatic:true}))
  const {runAutomatic} = await import('./automatic.ts')
  const {Library} = await import('./library.ts')
  const answer = await runAutomatic(folder, new Library(folder,false), {agent:'doug',remote:false},
    ['automaticMcp'],signal,()=>{}, async (prompt, round) => {
      if (!round) return {text:'GLYPH_TOOL\n{"id":"mcp/bm_search","args":{"query":"bounded"}}'}
      assert.equal(prompt.split('shared/Campaign.md').length - 1, 5)
      assert.match(prompt,/approved opening/)
      assert.doesNotMatch(prompt,/unneeded whole file/)
      return {text:'ok'}
    })
  assert.equal(answer.text,'ok')
})
