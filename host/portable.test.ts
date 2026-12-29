import assert from 'node:assert/strict'
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'

import type { Memory, Message, Snapshot } from '../contracts/index.ts'
import { Portable, syncPortable } from './portable.ts'

const id = '11111111-1111-4111-8111-111111111111'
const memory = (text: string, more: Partial<Memory>): Memory =>
  ({ id: text, version: 1, status: 'active', kind: 'decision', scope: 'workspace', target: null, text, updatedAt: 0, ...more })
const message = (key: string, more: Partial<Message>): Message =>
  ({ id: key, threadId: id, role: 'assistant', text: 'TRANSCRIPT ' + key, createdAt: 0, model: 'Codex · GPT', status: 'completed', ...more })

function setup(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'glyph-portable-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const places = { directory: join(base, 'data'), projects: join(base, 'projects'), agents: join(base, 'agents') }
  const notes = join(base, 'notes')
  const runtime = join(base, 'runtime')
  for (const folder of [places.directory, notes, runtime, join(places.agents, 'lola')]) mkdirSync(folder, { recursive: true })
  const bind = (target: string) => {
    writeFileSync(join(runtime, 'notes.path'), target)
    writeFileSync(join(places.directory, 'mcp.json'), JSON.stringify({ tools: [{ id: 'brain-lola', agent: 'lola', label: 'Search', tool: 'bm_search',
      project: 'shared', command: '/usr/bin/true', args: [join(runtime, 'brain.py'), 'serve'] }] }), { mode: 0o600 })
  }
  bind(notes)
  const state: Snapshot = {
    revision: 1, drafts: {}, approvals: [], memories: [],
    agents: [{ id: 'lola', name: 'Lola', role: 'Editor', avatar: '🎬' }],
    threads: [{ id, title: 'Launch', kind: 'project', agentId: 'lola', model: 'Codex · GPT' }],
    messages: [],
  }
  const current = { state, folders: new Map([[id, 'Launch — ' + id]]) }
  return { base, places, notes, state, current, bind,
    sync: (written = new Map<string, string>()) => syncPortable(current, places, written),
    status: join(places.projects, 'Launch — ' + id, 'Project status.md'),
    learned: join(places.agents, 'lola', 'Learned preferences.md'),
    shared: join(notes, 'Glyph OS decisions and preferences.md') }
}

test('copies recorded state to its own place without transcripts or private memory in the shared brain', async t => {
  const { state, sync, status, learned, shared, notes } = setup(t)
  Object.assign(state.threads[0], { brief: 'BRIEF\n```\n## Not a heading',
    assets: { version: 2, library: 'lib', files: [{ name: 'talk.mp4', revision: 'r1' }], references: [{ name: 'style.mp4', revision: 'r2' }] },
    work: { version: 2, archived: false, contextAfter: 'old', outcome: 'HANDOVER', finished: [{ version: 1, outcome: 'EARLIER', at: 0 }, { version: 2, outcome: 'HANDOVER', at: 5 }] } })
  state.approvals = [1, 2].map(version => ({ threadId: id, kind: 'document' as const, version, name: `script-${version}.md`, revision: 'hash', approvedAt: 0, text: 'APPROVED TEXT' }))
  state.messages = [
    message('old', { result: { plan: [{ text: 'STALE TASK', state: 'pending' }] } }),
    message('new', { result: { plan: [{ text: 'Trim intro', state: 'pending' }, { text: 'DONE TASK', state: 'done' }] } }),
    message('live', { status: 'running', result: { plan: [{ text: 'LIVE TASK', state: 'active' }] } }),
  ]
  state.memories = [
    memory('WORKSPACE DECISION', {}), memory('WORKSPACE PREFERENCE', { kind: 'preference' }), memory('WORKSPACE FACT', { kind: 'fact' }),
    memory('PROPOSED', { status: 'proposed' }), memory('PROJECT DECISION', { scope: 'project', target: id }),
    memory('OTHER PROJECT', { scope: 'project', target: 'other' }), memory('LEARNED', { kind: 'preference', scope: 'agent', target: 'lola' }),
  ]
  assert.deepEqual(await sync(), [])
  const has = (path: string, present: string[], absent: string[]) => {
    const text = readFileSync(path, 'utf8')
    for (const part of present) assert.ok(text.includes(part), part)
    for (const part of absent) assert.ok(!text.includes(part), part)
  }
  has(status, ['````text\nBRIEF', 'talk.mp4', 'style.mp4', 'script-2.md', 'PROJECT DECISION', 'HANDOVER', 'Trim intro'],
    ['TRANSCRIPT', 'script-1.md', 'APPROVED TEXT', 'EARLIER', 'STALE TASK', 'DONE TASK', 'LIVE TASK', 'OTHER PROJECT', 'WORKSPACE', 'LEARNED'])
  has(learned, ['LEARNED'], ['WORKSPACE', 'PROJECT', 'PROPOSED'])
  has(shared, ['WORKSPACE DECISION', 'WORKSPACE PREFERENCE'], ['FACT', 'PROPOSED', 'PROJECT', 'LEARNED', 'Lola'])
  assert.equal(readdirSync(notes).length, 1)
})

test('revocation updates existing copies, unchanged copies stay untouched and empty ones are not created', async t => {
  const { state, sync, learned, shared, status } = setup(t)
  await sync()
  assert.equal(existsSync(learned) || existsSync(shared), false)
  state.memories = [memory('SHARED RULE', {}), memory('OWN RULE', { kind: 'preference', scope: 'agent', target: 'lola' })]
  await sync()
  const before = [status, learned, shared].map(path => statSync(path, { bigint: true }))
  // An empty map is what a restarted host has.
  await sync()
  assert.deepEqual([status, learned, shared].map(path => statSync(path, { bigint: true }).ino), before.map(stat => stat.ino))
  state.memories.forEach(item => { item.status = 'revoked' })
  assert.deepEqual(await sync(), [])
  assert.doesNotMatch(readFileSync(shared, 'utf8') + readFileSync(learned, 'utf8'), /RULE/)
})

test('edited copies, existing files and links are left alone', async t => {
  const { base, state, sync, status, learned, shared } = setup(t)
  const outside = join(base, 'outside.md')
  writeFileSync(outside, 'OUTSIDE')
  symlinkSync(outside, shared)
  writeFileSync(learned, 'MINE')
  state.memories = [memory('A', {}), memory('B', { kind: 'preference', scope: 'agent', target: 'lola' })]
  assert.equal((await sync()).length, 2)
  const edited = readFileSync(status, 'utf8').replace('Launch', 'Launch, my note')
  writeFileSync(status, edited)
  state.threads[0].brief = 'NEW BRIEF'
  assert.equal((await sync()).length, 3)
  assert.equal(readFileSync(status, 'utf8'), edited)
  assert.equal(readFileSync(learned, 'utf8'), 'MINE')
  assert.equal(readFileSync(outside, 'utf8'), 'OUTSIDE')
})

test('an edit saved between the check and the replacement is kept beside the new copy', async t => {
  const { state, sync, status } = setup(t)
  await sync()
  state.threads[0].brief = 'NEW BRIEF'
  const rename = fs.promises.rename
  const { syncBuiltinESMExports } = await import('node:module')
  t.mock.method(fs.promises, 'rename', async (from: string, to: string) => {
    if (from === status) writeFileSync(status, 'LATE EDIT')
    return rename(from, to)
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  assert.deepEqual(await sync(), [])
  const folder = join(status, '..')
  const kept = readdirSync(folder).filter(name => name.includes('your edit'))
  assert.equal(kept.length, 1)
  assert.equal(readFileSync(join(folder, kept[0]), 'utf8'), 'LATE EDIT')
  assert.match(readFileSync(status, 'utf8'), /NEW BRIEF/)
  assert.equal(readdirSync(folder).length, 2)
})

test('private copies are refused when shared notes contain their folders', async t => {
  const { base, bind, state, sync, status, learned } = setup(t)
  bind(base)
  state.memories = [memory('B', { kind: 'preference', scope: 'agent', target: 'lola' })]
  assert.equal((await sync()).length, 2)
  assert.equal(existsSync(status) || existsSync(learned), false)
})

test('requests during a sync end with the newest state', async t => {
  const { places, current, state, status } = setup(t)
  let captures = 0
  const portable = new Portable(places, () => {
    captures++
    const copy = structuredClone(current)
    // Arrives while this sync is still writing the older state.
    if (captures === 1) queueMicrotask(() => { state.threads[0].brief = 'NEWEST'; portable.request() })
    return copy
  })
  t.after(() => portable.close())
  portable.request()
  portable.request()
  await until(() => !!read(status)?.includes('NEWEST'))
  assert.equal(captures, 2)
})

test('the writer backfills at startup and follows commits and pump changes', async t => {
  const { base } = setup(t)
  const directory = join(base, 'host')
  mkdirSync(directory)
  process.env.GLYPH_TEST_FIXTURE = '1'
  t.after(() => { delete process.env.GLYPH_TEST_FIXTURE })
  let seq = 0
  const start = async () => {
    const worker = new Worker(new URL('./writer.ts', import.meta.url), { workerData: directory })
    await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject) })
    const ask = (request: object) => new Promise<any>(resolve => {
      const mine = ++seq
      const listen = (reply: { seq: number }) => { if (reply.seq === mine) { worker.off('message', listen); resolve(reply) } }
      worker.on('message', listen)
      worker.postMessage({ seq: mine, ...request })
    })
    const command = async (body: object) => {
      const reply = await ask({ type: 'command', remote: false, body: { id: 'command-' + seq, ...body } })
      assert.equal(reply.status, 200, JSON.stringify(reply.body))
      return reply.body
    }
    const stop = () => new Promise(resolve => { worker.once('exit', resolve); worker.postMessage({ type: 'close' }) })
    return { ask, command, stop }
  }
  let host = await start()
  try {
    const { threadId } = await host.command({ type: 'createProject', workspaceId: 'marketing', title: 'Synthetic', agentId: 'lola' })
    const status = join(directory, 'projects', 'Synthetic — ' + threadId, 'Project status.md')
    await until(() => existsSync(status))

    const decision = { type: 'memory', kind: 'decision', scope: 'project', target: threadId, text: 'SYNTHETIC RULE' }
    await host.command({ ...decision, version: 0, status: 'active' })
    await until(() => !!read(status)?.includes('SYNTHETIC RULE'))
    const saved = (await host.ask({ type: 'state' })).body.memories[0]
    await host.command({ ...decision, memoryId: saved.id, version: 1, status: 'revoked' })
    await until(() => read(status)?.includes('SYNTHETIC RULE') === false)

    // The provider loses a running reply, so only the pump changes its state.
    const { messageId } = await host.command({ type: 'send', threadId, text: 'Synthetic request', model: 'Codex · GPT' })
    await until(async () => (await host.ask({ type: 'state' })).body.messages.find((m: Message) => m.id === messageId).status === 'running')
    const provider = new DatabaseSync(join(directory, 'fake-provider.sqlite'))
    provider.prepare('DELETE FROM launches WHERE runId = ?').run(messageId)
    provider.close()
    await until(() => !!read(status)?.includes('without a confirmed result: 1'))

    await host.stop()
    rmSync(status)
    host = await start()
    await until(() => existsSync(status))
  } finally {
    await host.stop()
  }
})

// The file is briefly absent while a new copy replaces it, so undefined means look again.
function read(path: string) {
  try { return readFileSync(path, 'utf8') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
}

async function until(check: () => boolean | Promise<boolean>) {
  for (const end = Date.now() + 10_000; !await check(); await sleep(20)) assert.ok(Date.now() < end, 'Timed out')
}
