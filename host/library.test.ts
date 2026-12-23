import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { Library } from './library.ts'

const status = (status: number) => ({ name: 'Error', status })
const GiB = 1024 ** 3

async function* body(...chunks: string[]) {
  for (const chunk of chunks) yield Buffer.from(chunk)
}

function setup(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'glyph-library-')))
  t.after(() => rmSync(base, { recursive: true }))
  const data = join(base, 'data')
  const drive = join(base, 'drive')
  mkdirSync(data)
  mkdirSync(drive)
  return { base, data, drive, library: new Library(data, false) }
}

test('binds the default folder once and serves its top level', async t => {
  const { data, library } = setup(t)
  const [first, second] = await Promise.all([library.info(), library.info()])
  assert.deepEqual(first, second)
  assert.deepEqual({ ...first, id: '' }, { folder: join(data, 'Library'), available: true, id: '', files: [] })
  assert.deepEqual(readdirSync(data).sort(), ['Library', 'library.json'])

  const saved = await library.put(first.id, 'notes.md', body('Hel', 'lo'))
  mkdirSync(join(first.folder, 'nested.md'))
  symlinkSync(join(data, 'library.json'), join(first.folder, 'link.json'))
  const reopened = new Library(data, false)
  const { id, files } = await reopened.info()
  assert.equal(id, first.id)
  assert.deepEqual(files, [saved])
  const resolved = await reopened.resolve(id)
  assert.equal(resolved.folder, first.folder)
  assert.equal((await resolved.files.read('', 'notes.md')).toString(), 'Hello')
  await assert.rejects(resolved.files.list('11111111-1111-4111-8111-111111111111'), status(400))
  await assert.rejects(library.put(id, 'notes.md', body('changed')), status(409))

  // Same length, later time.
  writeFileSync(join(first.folder, 'notes.md'), 'HELLO')
  utimesSync(join(first.folder, 'notes.md'), new Date(), new Date(Date.now() + 5000))
  assert.notEqual((await library.info()).files[0].revision, saved.revision)
})

test('uses a chosen folder and refuses the previous id', async t => {
  const { base, data, drive, library } = setup(t)
  const before = await library.info()
  symlinkSync(drive, join(base, 'alias'))
  await library['bind'](join(base, 'alias') + '/')
  const after = await new Library(data, false).info()
  assert.equal(after.folder, drive)
  await assert.rejects(library.put(before.id, 'a.txt', body('x')), status(409))
  await library.put(after.id, 'a.txt', body('x'))
  assert.deepEqual([readdirSync(drive), readdirSync(before.folder)], [['a.txt'], []])
  await assert.rejects(library['bind'](join(base, 'absent')), status(409))
  assert.equal((await library.info()).id, after.id)
})

test('never writes to a missing, replaced or linked folder', async t => {
  const { base, data, drive, library } = setup(t)
  await library['bind'](drive)
  const { id } = await library.info()
  const { files } = await library.resolve(id)
  const away = join(base, 'away')
  renameSync(drive, away)
  const refused = async () => {
    assert.deepEqual(await library.info(), { folder: drive, available: false, id, files: [] })
    await assert.rejects(library.resolve(id), status(409))
    await assert.rejects(library.put(id, 'a.txt', body('x')), status(409))
    await assert.rejects(files.put('', 'a.txt', body('x')), status(409))
  }
  await refused()
  assert.deepEqual(readdirSync(base).sort(), ['away', 'data'])
  mkdirSync(drive)
  await refused()
  assert.deepEqual(readdirSync(drive), [])
  rmSync(drive, { recursive: true })
  symlinkSync(away, drive)
  await refused()
  rmSync(drive)
  renameSync(away, drive)
  assert.equal((await library.info()).available, true)
  assert.deepEqual(readdirSync(data), ['library.json'])
})

test('keeps a damaged record from falling back to the default', async t => {
  const { data, drive, library } = setup(t)
  writeFileSync(join(data, 'library.json'), '{')
  assert.deepEqual(await library.info(), { folder: '', available: false, id: '', files: [] })
  await assert.rejects(library.resolve(''), status(409))
  assert.deepEqual(readdirSync(data), ['library.json'])
  await library['bind'](drive)
  assert.equal((await library.info()).folder, drive)
})

test('accepts media up to 8 GiB and removes refused uploads', async t => {
  const { library } = setup(t)
  const { id, folder } = await library.info()
  // Claims a size on the first look, so the limits are reached without writing them.
  const claims = (size: number) => (async function* () {
    const sizes = [size]
    yield Object.defineProperty(Buffer.from('x'), 'byteLength', { get: () => sizes.pop() ?? 1 }) as Uint8Array
  })()
  await library.put(id, 'long.mp4', claims(8 * GiB))
  await assert.rejects(library.put(id, 'huge.mp4', claims(8 * GiB + 1)), status(413))
  await assert.rejects(library.put(id, 'huge.txt', claims(GiB)), status(413))
  assert.deepEqual(readdirSync(folder), ['long.mp4'])
})

test('opens nothing on the Mac for synthetic data', async t => {
  const { library } = setup(t)
  const { id } = await library.info()
  await assert.rejects(library.choose(), status(403))
  await assert.rejects(library.reveal(id), status(403))
  await assert.rejects(library.reveal(id, '../library.json'), status(404))
  await assert.rejects(library.reveal('stale'), status(409))
})

test('the installed app defaults to the owner’s Glyph OS folder', async t => {
  const { base, data } = setup(t)
  const home = process.env.HOME
  t.after(() => { process.env.HOME = home })
  process.env.HOME = base
  assert.equal(homedir(), base)
  assert.equal((await new Library(data, true).info()).folder, join(base, 'Glyph OS', 'Library'))
  assert.equal(JSON.parse(readFileSync(join(data, 'library.json'), 'utf8')).folder, join(base, 'Glyph OS', 'Library'))
})
