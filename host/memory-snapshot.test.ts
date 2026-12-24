import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { Memory } from '../contracts/index.ts'
import { Library } from './library.ts'
import { exportMemory } from './memory-export.ts'
import { listSnapshots, readSnapshot, saveSnapshot } from './memory-snapshot.ts'
import { FakeProvider } from './provider.ts'
import { Store } from './store.ts'

const memory = (id: string, version: number, status: Memory['status'], more: Partial<Memory> = {}): Memory =>
  ({ id, version, status, kind: 'fact', scope: 'workspace', target: null, text: `${id} ${version}`, updatedAt: version, ...more })

function host(t: TestContext) {
  const store = new Store(':memory:', new FakeProvider(':memory:'))
  t.after(() => store.close())
  const restore = (revisions: Memory[]) => store.restoreMemory(revisions, store.previewMemory(revisions).plan)
  return { store, restore }
}

async function setup(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'glyph-snapshot-')))
  t.after(() => rmSync(base, { recursive: true }))
  mkdirSync(join(base, 'data'))
  mkdirSync(join(base, 'drive'))
  const library = new Library(join(base, 'data'), false)
  await library['bind'](join(base, 'drive'))
  return { base, library }
}

test('a snapshot returns every revision exactly and refuses edited, cut or foreign files', async t => {
  const { base, library } = await setup(t)
  assert.deepEqual(await listSnapshots(library), [])
  const revisions = [
    memory('odd`id', 1, 'proposed', { text: 'Line\r\nnext\u2028é 🎨\n```\n## Memory `x`\n````', sourceId: 'reply-1' }),
    memory('odd`id', 2, 'revoked', { kind: 'decision', scope: 'project', target: 'project-1', sourceId: 'reply-1', updatedAt: 1_767_225_600_123 }),
    // A saved note that looks like a record must stay text.
    memory('fake', 1, 'active', { text: '```json\n{"id":"evil","version":1}\n```\n\n```text\nhello\n```' }),
  ]
  const path = await saveSnapshot(library, revisions)
  const old = await exportMemory(library, revisions)
  assert.deepEqual(await listSnapshots(library), [basename(path)])
  assert.deepEqual(await readSnapshot(library, basename(path)), revisions)

  const text = readFileSync(path, 'utf8')
  for (const [name, changed] of [
    ['edited', text.replace('hello', 'other')], ['status', text.replace('"revoked"', '"active"')],
    ['cut', text.slice(0, -40)], ['added', text + 'more\n'], ['old', readFileSync(old, 'utf8')],
  ]) {
    writeFileSync(join(dirname(path), `Memory-snapshot-${name}.md`), changed)
    await assert.rejects(readSnapshot(library, `Memory-snapshot-${name}.md`), { status: 422 }, name)
  }
  writeFileSync(join(base, 'outside.md'), text)
  symlinkSync(join(base, 'outside.md'), join(dirname(path), 'Memory-snapshot-link.md'))
  for (const name of ['Memory-snapshot-link.md', '../../outside.md', basename(old)]) {
    await assert.rejects(readSnapshot(library, name), { status: 404 })
  }
})

test('restore adds missing revisions exactly, once, and makes current text searchable', t => {
  const { store, restore } = host(t)
  const revisions = [
    memory('gone', 1, 'active', { text: 'maple' }), memory('gone', 2, 'revoked', { text: 'maple' }),
    memory('tone', 1, 'active', { text: 'cedar' }),
    memory('tone', 2, 'proposed', { kind: 'preference', scope: 'project', target: 'elsewhere', text: 'saffron' }),
  ]
  const preview = store.previewMemory(revisions)
  assert.deepEqual(store.memory(true), [])
  assert.deepEqual(preview.items.map(item => [item.memory, item.added]), [[revisions[1], 2], [revisions[3], 2]])
  const before = store.snapshot().revision
  store.restoreMemory(revisions, preview.plan)
  assert.deepEqual(store.memory(true), revisions)
  assert.ok(store.snapshot().revision > before)
  assert.deepEqual([store.searchMemory('saffron'), store.searchMemory('cedar')], [['tone'], []])

  assert.throws(() => store.restoreMemory(revisions, preview.plan), { status: 409 })
  assert.deepEqual([store.previewMemory(revisions).items, store.previewMemory(revisions).unchanged], [[], 2])
  // An older snapshot cannot move a memory back, and a newer one continues its history.
  assert.deepEqual(restore(revisions.slice(0, 1)).items, [])
  restore([...revisions, memory('tone', 3, 'revoked')])
  assert.deepEqual(store.memoryHistory('tone').map(row => row.version), [3, 2, 1])
})

test('restore refuses conflicts, revoked memory coming back and missing sources without blocking the rest', t => {
  const { store, restore } = host(t)
  const local = [memory('stop', 1, 'active'), memory('stop', 2, 'revoked'), memory('split', 1, 'active')]
  restore(local)
  const incoming = [
    ...local.slice(0, 2), memory('stop', 3, 'active'),
    memory('split', 1, 'active', { text: 'Different' }), memory('split', 2, 'active'),
    memory('reply', 1, 'proposed', { sourceId: 'not-here' }),
    memory('fine', 1, 'active'),
  ]
  const { items } = restore(incoming)
  assert.deepEqual(items.map(({ memory, added, blocked }) => [memory.id, added, Boolean(blocked)]),
    [['stop', 0, true], ['split', 0, true], ['reply', 0, true], ['fine', 1, false]])
  assert.deepEqual(store.memory(true), [...local, incoming.at(-1)])

  for (const bad of [
    [memory('gap', 2, 'active')], [memory('twice', 1, 'active'), memory('twice', 1, 'active')],
    [memory('scope', 1, 'active', { target: 'project-1' })], [memory('blank', 1, 'active', { text: ' ' })],
  ]) assert.throws(() => store.previewMemory(bad), { status: 400 })
})

test('a plan goes stale when memory changes after the preview', t => {
  const { store } = host(t)
  const incoming = [memory('a', 1, 'active'), memory('a', 2, 'active')]
  const { plan } = store.previewMemory(incoming)
  const first = incoming.slice(0, 1)
  store.restoreMemory(first, store.previewMemory(first).plan)
  assert.throws(() => store.restoreMemory(incoming, plan), { status: 409 })
  assert.equal(store.memory(true).length, 1)
})

test('search is rebuilt from saved memory after its index is damaged or lost', t => {
  const { store, restore } = host(t)
  restore([memory('a', 1, 'active', { text: 'cedar' })])
  store.db.exec("DELETE FROM memory_search; INSERT INTO memory_search(id, text) VALUES ('ghost', 'maple')")
  store.rebuildMemorySearch()
  assert.deepEqual([store.searchMemory('cedar'), store.searchMemory('maple')], [['a'], []])
  store.db.exec('DROP TABLE memory_search')
  store.rebuildMemorySearch()
  assert.deepEqual(store.searchMemory('cedar'), ['a'])
})
