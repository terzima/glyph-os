import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { agentWorkspace, ProjectFiles } from './files.ts'

const project = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const signal = new AbortController().signal
const status = (status: number) => ({ name: 'Error', status })

async function* body(...chunks: (string | Uint8Array)[]) {
  for (const chunk of chunks) yield Buffer.from(chunk)
}

function setup(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'glyph-files-'))
  t.after(() => rmSync(base, { recursive: true }))
  const root = join(base, 'projects')
  return { base, root, folder: join(root, project), files: new ProjectFiles(root) }
}

// One second of 8 kHz mono silence.
function wav() {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + 16_000, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(8_000, 24)
  header.writeUInt32LE(16_000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(16_000, 40)
  return Buffer.concat([header, Buffer.alloc(16_000)])
}

test('stores readable files per project without overwriting', async t => {
  const { files, folder } = setup(t)
  assert.deepEqual(await files.list(project), [])
  assert.deepEqual(await files.put(project, 'Launch notes.md', body('Hel', 'lo')), { name: 'Launch notes.md', size: 5, kind: 'text' })
  assert.equal(readFileSync(join(folder, 'Launch notes.md'), 'utf8'), 'Hello')
  assert.equal((await files.read(project, 'Launch notes.md')).toString(), 'Hello')
  await assert.rejects(files.put(project, 'Launch notes.md', body('changed')), status(409))
  await assert.rejects(files.read(other, 'Launch notes.md'), status(404))

  const race = await Promise.allSettled(['one', 'two'].map(text => files.put(project, 'race.txt', body(text))))
  assert.deepEqual(race.map(result => result.status).sort(), ['fulfilled', 'rejected'])
  assert.deepEqual((await files.list(project)).map(file => file.name), ['Launch notes.md', 'race.txt'])
  assert.deepEqual(readdirSync(folder).sort(), ['Launch notes.md', 'race.txt'])
})

test('refuses unsafe names, projects and types', async t => {
  const { files } = setup(t)
  for (const name of ['', '..', '../a.txt', '/a.txt', 'a/b.txt', 'a\\b.txt', '.a.txt', 'a:b.txt', 'a\0.txt', 'a\u202etxt.md', `${'a'.repeat(200)}.txt`]) {
    await assert.rejects(files.put(project, name, body('x')), status(400), JSON.stringify(name))
    await assert.rejects(files.read(project, name), status(400), JSON.stringify(name))
  }
  for (const name of ['list.m3u8', 'run.sh', 'plain']) await assert.rejects(files.put(project, name, body('x')), status(415))
  await assert.rejects(files.put('../escape', 'a.txt', body('x')), status(400))
})

test('refuses links and non-files', async t => {
  const { files, base, root, folder } = setup(t)
  await files.put(project, 'real.txt', body('x'))
  writeFileSync(join(base, 'secret.txt'), 'secret')
  symlinkSync(join(base, 'secret.txt'), join(folder, 'link.txt'))
  symlinkSync(join(base, 'absent.txt'), join(folder, 'dangling.txt'))
  mkdirSync(join(folder, 'folder.txt'))
  execFileSync('/usr/bin/mkfifo', [join(folder, 'pipe.txt')])
  symlinkSync(base, join(root, other))

  assert.deepEqual((await files.list(project)).map(file => file.name), ['real.txt'])
  for (const name of ['link.txt', 'folder.txt', 'pipe.txt']) await assert.rejects(files.read(project, name), status(409), name)
  await assert.rejects(files.put(project, 'dangling.txt', body('x')), status(409))
  await assert.rejects(files.read(other, 'secret.txt'), status(409))
  await assert.rejects(files.put(other, 'new.txt', body('x')), status(409))
  assert.deepEqual(readdirSync(base).sort(), ['projects', 'secret.txt'])
})

test('bounds sizes and removes failed uploads', async t => {
  const { files, folder } = setup(t)
  await files.put(project, 'full.txt', body('a'.repeat(64 * 1024)))
  assert.equal((await files.read(project, 'full.txt')).length, 64 * 1024)
  await files.put(project, 'long.txt', body('a'.repeat(64 * 1024 + 1)))
  await assert.rejects(files.read(project, 'long.txt'), status(413))
  await files.put(project, 'binary.txt', body(Uint8Array.of(0xff, 0xfe)))
  await assert.rejects(files.read(project, 'binary.txt'), status(415))

  // Claims a large size so the limit is reached without writing 512 MiB.
  const oversized = (async function* () { yield { byteLength: 512 * 1024 * 1024 + 1 } as Uint8Array })()
  await assert.rejects(files.put(project, 'huge.mp4', oversized), status(413))
  const interrupted = (async function* () { yield Buffer.from('part'); throw new Error('disconnected') })()
  await assert.rejects(files.put(project, 'partial.mp4', interrupted), status(500))
  assert.deepEqual(readdirSync(folder).sort(), ['binary.txt', 'full.txt', 'long.txt'])
})

test('summarizes ordinary media and refuses playlists', async t => {
  const { files } = setup(t)
  if (!files.available()) return t.skip('ffprobe is not installed')
  await files.put(project, 'tone.wav', body(wav()))
  assert.equal(await files.probe(project, 'tone.wav', signal), 'Duration: 1.0 s\nAudio: pcm_s16le, 8000 Hz, 1 ch')
  await files.put(project, 'fake.mp4', body('#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\ntone.wav\n#EXT-X-ENDLIST\n'))
  await assert.rejects(files.probe(project, 'fake.mp4', signal), status(422))
  await files.put(project, 'mislabeled.mp4', body(wav()))
  await assert.rejects(files.probe(project, 'mislabeled.mp4', signal), status(422))
  await files.put(project, 'notes.txt', body('x'))
  await assert.rejects(files.probe(project, 'notes.txt', signal), status(415))
  await assert.rejects(files.probe(project, 'tone.wav', AbortSignal.abort()), { name: 'AbortError' })
})

test('agent workspace follows a mounted data root and refuses missing drives or redirected agent folders', async t => {
  const base = mkdtempSync(join(tmpdir(),'glyph-drive-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const root = join(base,'home'), drive = join(base,'drive')
  symlinkSync(drive, root)
  await assert.rejects(agentWorkspace(root,'lola'),status(409))
  mkdirSync(drive)
  const folder = await agentWorkspace(root,'lola')
  writeFileSync(join(folder,'brief.md'),'keep')
  assert.equal(readFileSync(join(await agentWorkspace(root,'lola'),'brief.md'),'utf8'),'keep')
  await assert.rejects(agentWorkspace(root,'../lola'),status(400))
  symlinkSync(folder,join(drive,'Workspaces','other'))
  await assert.rejects(agentWorkspace(root,'other'),status(409))
})
