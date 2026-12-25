import assert from 'node:assert/strict'
import {
  chmodSync, linkSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { knowledge } from './knowledge.ts'
import { Library } from './library.ts'

async function setup(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'glyph-knowledge-')))
  t.after(() => rmSync(base, { recursive: true }))
  const drive = join(base, 'drive')
  const folder = join(drive, 'Knowledge')
  mkdirSync(join(base, 'data'))
  mkdirSync(drive)
  const library = new Library(join(base, 'data'), false)
  await library['bind'](drive)
  const write = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), text)
  }
  const paths = async (query: string) => (await knowledge(library, query)).notes.map(note => note.path)
  return { base, drive, folder, library, write, paths }
}

test('reports an absent folder without creating it', async t => {
  const { drive, folder, library } = await setup(t)
  assert.deepEqual(await knowledge(library, ''), { folder, exists: false, truncated: false, notes: [] })
  assert.deepEqual(readdirSync(drive), [])
  mkdirSync(folder)
  assert.deepEqual(await knowledge(library, ''), { folder, exists: true, truncated: false, notes: [] })
})

test('finds nested notes by filename or body and removes simple frontmatter', async t => {
  const { drive, folder, library, write, paths } = await setup(t)
  write('Pricing.md', '---\ntitle: Pricing\ntags:\n- secret-tag\n---\n\n# Offer\n\nCosts (a+b) today.\n')
  write('clients/deep/cafe\u0301.md', 'Bonjour')
  write('rules.md', '---\nProse between rules\n---\nEnd')
  mkdirSync(join(drive, 'Brain'))
  writeFileSync(join(drive, 'Brain', 'memory.md'), 'Bonjour')

  assert.deepEqual(await knowledge(library, ' (A+B) '), {
    folder, exists: true, truncated: false, notes: [{ path: 'Pricing.md', text: '# Offer\n\nCosts (a+b) today.' }],
  })
  assert.deepEqual(await paths('pricing'), ['Pricing.md'])
  assert.deepEqual((await paths('CAFÉ')).map(path => path.normalize('NFC')), ['clients/deep/café.md'])
  assert.equal((await paths('bonjour')).length, 1)
  assert.deepEqual(await paths('secret-tag'), [])
  assert.deepEqual(await paths('../Brain/memory.md'), [])
  assert.equal((await knowledge(library, 'between')).notes[0].text, '---\nProse between rules\n---\nEnd')
  assert.equal((await paths('')).length, 3)
  await assert.rejects(knowledge(library, 'x'.repeat(201)), { status: 400 })
})

test('skips hidden, linked and binary files', async t => {
  const { base, folder, library, write } = await setup(t)
  const outside = join(base, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'private.md'), 'private')
  write('shown.md', 'shown')
  write('.hidden.md', 'hidden')
  write('.obsidian/hidden.md', 'hidden')
  write('image.png', 'not a note')
  write('nul.md', 'a\0b')
  write('latin.md', Buffer.from([0x63, 0xe9]))
  symlinkSync(join(outside, 'private.md'), join(folder, 'link.md'))
  symlinkSync(outside, join(folder, 'linked'))
  linkSync(join(outside, 'private.md'), join(folder, 'hard.md'))
  assert.deepEqual(await knowledge(library, ''), {
    folder, exists: true, truncated: false, notes: [{ path: 'shown.md', text: 'shown' }],
  })
})

test('marks shortened notes and keeps the match in view', async t => {
  const { library, write } = await setup(t)
  write('long.md', `start ${'🙂'.repeat(4000)} needle ${'🙂'.repeat(4000)} finish`)
  const text = async (query: string) => (await knowledge(library, query)).notes[0].text
  const cut = '[… shortened …]'
  for (const [query, before, after] of [['start', false, true], ['needle', true, true], ['finish', true, false]] as const) {
    const found = await text(query)
    assert.ok(found.length <= 3400 && found.isWellFormed() && found.includes(query), query)
    assert.deepEqual([found.startsWith(cut), found.endsWith(cut)], [before, after], query)
  }
  write('long.md', 'x'.repeat(3400))
  assert.equal(await text(''), 'x'.repeat(3400))
})

test('says when notes are missing from the result', async t => {
  const { folder, library, write } = await setup(t)
  const summary = async (query: string) => {
    const { truncated, notes } = await knowledge(library, query)
    return [notes.length, truncated]
  }
  for (let index = 0; index < 20; index++) write(`note-${index}.md`, 'same')
  assert.deepEqual(await summary('same'), [20, false])
  write('sub/one-more.md', 'same')
  assert.deepEqual(await summary('same'), [20, true])
  assert.deepEqual(await summary('one-more'), [1, false])

  write('large.md', '')
  truncateSync(join(folder, 'large.md'), 256 * 1024 + 1)
  assert.deepEqual(await summary('one-more'), [1, true])
  rmSync(join(folder, 'large.md'))

  write('locked.md', 'same')
  chmodSync(join(folder, 'locked.md'), 0)
  assert.deepEqual(await summary('one-more'), [1, true])
  rmSync(join(folder, 'locked.md'))

  write('1/2/3/4/5/6/7/8/kept.md', 'edge')
  assert.deepEqual(await summary('edge'), [1, false])
  write('1/2/3/4/5/6/7/8/9/beyond.md', 'edge')
  assert.deepEqual(await summary('edge'), [1, true])
})

test('stops after a fixed number of entries', async t => {
  const { folder, library } = await setup(t)
  mkdirSync(folder)
  for (let index = 0; index < 5001; index++) writeFileSync(join(folder, `${index}.txt`), '')
  assert.equal((await knowledge(library, '')).truncated, true)
  rmSync(join(folder, '0.txt'))
  assert.equal((await knowledge(library, '')).truncated, false)
})

test('refuses a linked or occupied folder, a missing drive and a swap during the search', async t => {
  const { base, drive, folder, library, write } = await setup(t)
  const refused = () => assert.rejects(knowledge(library, ''), { status: 409 })
  const outside = join(base, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'private.md'), 'private')
  symlinkSync(outside, folder)
  await refused()
  rmSync(folder)
  writeFileSync(folder, 'mine')
  await refused()
  rmSync(folder)
  write('note.md', 'mine')

  // The second check of the binding comes after the search.
  const resolve = library.resolve.bind(library)
  let calls = 0
  library.resolve = async id => {
    if (++calls === 2) {
      renameSync(folder, join(base, 'moved'))
      mkdirSync(folder)
    }
    return resolve(id)
  }
  await refused()
  assert.equal(calls, 2)

  renameSync(drive, join(base, 'away'))
  await refused()
  assert.deepEqual(readdirSync(base).sort(), ['away', 'data', 'moved', 'outside'])
})
