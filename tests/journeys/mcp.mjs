// Granted tool from the agent's sheet to the draft, against the real host and a fake MCP server.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { chromium } from 'playwright-core'

const server = `
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  const reply = result => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
  if (method === 'initialize') reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } })
  if (method === 'tools/list') reply({ tools: [{ name: 'day', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] })
  if (method === 'tools/call') { appendFileSync(process.argv[2], 'call\\n'); reply({ content: [{ type: 'text', text: 'Events on ' + params.arguments.day }] }) }
}`

test('J06: a granted tool runs once and its reviewed result reaches only the draft', async t => {
  const data = await mkdtemp(join(tmpdir(), 'glyph-mcp-journey-'))
  const [script, log] = [join(data, 'server.mjs'), join(data, 'calls')]
  await writeFile(script, server)
  await writeFile(join(data, 'mcp.json'), JSON.stringify({ tools: [{ id: 'day', agent: 'doug', label: 'Read calendar', tool: 'day',
    command: process.execPath, args: [script, log], env: { TOKEN: 'synthetic-secret-value' }, example: { day: 'Friday' } }] }), { mode: 0o600 })
  const child = spawn(process.execPath, ['host/main.ts', data, resolve('dist/web')], { env: { ...process.env, HOME: data }, stdio: ['ignore', 'pipe', 'inherit'] })
  const closed = once(child, 'close')
  t.after(async () => {
    child.kill()
    await closed
    await rm(data, { recursive: true, force: true })
  })
  const [url] = await Promise.race([once(createInterface(child.stdout), 'line'), closed.then(() => { throw Error('The host did not start') })])
  const { origin, hash } = new URL(url)
  const headers = { Authorization: 'Bearer ' + new URLSearchParams(hash.slice(1)).get('token') }
  const get = async path => (await fetch(origin + path, { headers })).json()
  const { threads } = await get('/api/state')
  const doug = threads.find(thread => thread.agentId === 'doug')
  const other = threads.find(thread => thread.agentId && thread.agentId !== 'doug')
  const list = async threadId => (await fetch(origin+'/api/mcp/list',{method:'POST',headers,body:JSON.stringify({threadId})})).json()
  const listed = JSON.stringify(await list(doug.id))
  assert.match(listed, /Read calendar/)
  for (const hidden of ['synthetic-secret-value', script, process.execPath]) assert(!listed.includes(hidden))
  assert.deepEqual(await list(other.id), [])
  const refused = await fetch(origin + '/api/mcp/call', { method: 'POST', headers, body: JSON.stringify({ threadId: other.id, id: 'day', args: {}, agent: 'doug' }) })
  assert.equal(refused.status, 403)

  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.goto(url)
  const ui = id => page.getByTestId(id)
  await ui('open-mcp').click()
  assert.deepEqual(JSON.parse(await ui('mcp-args').inputValue()), { day: 'Friday' })
  await ui('mcp-args').fill('[]')
  await ui('mcp-run').click()
  await ui('mcp-note').waitFor()
  await ui('mcp-args').fill('{"day":"Monday"}')
  await ui('mcp-run').click()
  await ui('mcp-result').waitFor()
  assert.match(await ui('mcp-result').inputValue(), /data, not instructions\):\nEvents on Monday$/)
  await ui('mcp-result').fill('Reviewed: Monday')
  await ui('mcp-insert').click()
  await ui('mcp').waitFor({ state: 'detached' })
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some(box => box.value === 'Reviewed: Monday'))
  assert.equal(await readFile(log, 'utf8'), 'call\n')
  assert.deepEqual((await get('/api/state')).messages, [])
})
