import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { speechAvailable, transcribe } from './transcribe.ts'

const signal = new AbortController().signal
const status = (status: number) => ({ name: 'Error', status })
const real = speechAvailable()
const mac = { skip: process.platform !== 'darwin' && 'Transcription runs on macOS only' }

// A stand-in recognizer. It runs through the same sandbox and pipes as the real one.
function setup(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'glyph-speech-'))
  const before = { python: process.env.GLYPH_WHISPER_PYTHON, model: process.env.GLYPH_WHISPER_MODEL }
  t.after(() => {
    for (const [key, value] of [['GLYPH_WHISPER_PYTHON', before.python], ['GLYPH_WHISPER_MODEL', before.model]] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(base, { recursive: true })
  })
  const folder = join(base, 'project')
  const model = join(base, 'model')
  mkdirSync(folder)
  mkdirSync(model)
  for (const file of ['model.bin', 'config.json', 'tokenizer.json']) writeFileSync(join(model, file), '')
  const python = join(base, 'python')
  process.env.GLYPH_WHISPER_PYTHON = python
  process.env.GLYPH_WHISPER_MODEL = model
  const engine = (body: string) => {
    writeFileSync(python, `#!/bin/sh\n${body}\n`)
    chmodSync(python, 0o700)
  }
  const hears = (segments: unknown[], truncated = false) => {
    writeFileSync(join(base, 'report.json'), JSON.stringify({ segments, truncated }))
    engine(`cat '${base}/report.json'`)
  }
  writeFileSync(join(folder, 'clip.mp4'), 'video')
  return { base, folder, python, engine, hears }
}

test('saves a transcript and reuses it until the video changes', mac, async t => {
  const { folder, hears, engine } = setup(t)
  hears([[0, 2.36, ' Hello\n\nthere.\u202e '], [59.96, 3661.5, 'Bye.']])
  const video = join(folder, 'clip.mp4')
  const srt = `${video}.srt`
  utimesSync(video, 1_000_000, 1_000_000)
  const text = '[0:00.0-0:02.4] Hello there.\n[1:00.0-61:01.5] Bye.'
  assert.equal(await transcribe(folder, 'clip.mp4', signal), text)
  assert.equal(readFileSync(srt, 'utf8'),
    '1\n00:00:00,000 --> 00:00:02,360\nHello there.\n\n2\n00:00:59,960 --> 01:01:01,500\nBye.\n')
  assert.deepEqual(readdirSync(folder).sort(), ['clip.mp4', 'clip.mp4.srt'])

  engine('exit 1')
  assert.equal(await transcribe(folder, 'clip.mp4', signal), text)
  writeFileSync(srt, '\ufeff1\r\n00:00:00,000 --> 00:00:02,000\r\nCorrected by hand\r\n')
  assert.equal(await transcribe(folder, 'clip.mp4', signal), '[0:00.0-0:02.0] Corrected by hand')

  // A newer video makes the saved words stale, but the owner's file still stays.
  utimesSync(video, new Date(), new Date(Date.now() + 60_000))
  hears([[0, 1, 'New take']])
  assert.equal(await transcribe(folder, 'clip.mp4', signal), '[0:00.0-0:01.0] New take')
  assert.match(readFileSync(srt, 'utf8'), /Corrected by hand/)
})

test('detects a replacement exported before the first transcription', mac, async t => {
  const { folder, hears } = setup(t)
  const video = join(folder, 'clip.mp4')
  utimesSync(video, 1_000_000, 1_000_000)
  hears([[0, 1, 'First take']])
  await transcribe(folder, 'clip.mp4', signal)
  assert.equal(statSync(`${video}.srt`).mtimeMs, 1_000_000_000)
  utimesSync(video, 2_000_000, 2_000_000)
  hears([[0, 1, 'Second take']])
  assert.equal(await transcribe(folder, 'clip.mp4', signal), '[0:00.0-0:01.0] Second take')
})

test('never saves silent or partial results and bounds the reply', mac, async t => {
  const { folder, hears } = setup(t)
  hears([])
  assert.equal(await transcribe(folder, 'clip.mp4', signal), '')
  hears([[0, 1, 'Start']], true)
  assert.equal(await transcribe(folder, 'clip.mp4', signal), '[0:00.0-0:01.0] Start\n[Only the first 15 minutes were transcribed]')
  assert.deepEqual(readdirSync(folder), ['clip.mp4'])
  hears(Array.from({ length: 1000 }, (_, index) => [index, index + 1, 'word '.repeat(10)]))
  const long = await transcribe(folder, 'clip.mp4', signal)
  assert.ok(long.length < 16_100)
  assert.match(long, /\[Shortened here: speech continues until 16:40\.0\]$/)
})

test('refuses unsafe names, links and other files', mac, async t => {
  const { base, folder, hears } = setup(t)
  hears([[0, 1, 'x']])
  for (const name of ['', '..', '../clip.mp4', '/clip.mp4', 'a\\b.mp4', '.clip.mp4', 'http://x/a.mp4', 'a\0.mp4', `${'a'.repeat(200)}.mp4`]) {
    await assert.rejects(transcribe(folder, name, signal), status(400), JSON.stringify(name))
  }
  for (const name of ['list.m3u8', 'notes.txt', 'plain']) await assert.rejects(transcribe(folder, name, signal), status(415), name)
  symlinkSync(join(folder, 'clip.mp4'), join(folder, 'link.mp4'))
  mkdirSync(join(folder, 'folder.mp4'))
  execFileSync('/usr/bin/mkfifo', [join(folder, 'pipe.mp4')])
  for (const name of ['link.mp4', 'folder.mp4', 'pipe.mp4']) await assert.rejects(transcribe(folder, name, signal), status(409), name)
  await assert.rejects(transcribe(folder, 'absent.mp4', signal), status(404))
  symlinkSync(folder, join(base, 'linked'))
  await assert.rejects(transcribe(join(base, 'linked'), 'clip.mp4', signal), status(409))

  // A linked transcript is neither followed nor replaced.
  writeFileSync(join(base, 'secret.srt'), '1\n00:00:00,000 --> 00:00:01,000\nsecret\n')
  symlinkSync(join(base, 'secret.srt'), join(folder, 'clip.mp4.srt'))
  assert.equal(await transcribe(folder, 'clip.mp4', signal), '[0:00.0-0:01.0] x')
  assert.match(readFileSync(join(base, 'secret.srt'), 'utf8'), /secret/)
})

test('reports a missing, broken or unreadable setup without system details', mac, async t => {
  const { base, folder, engine } = setup(t)
  assert.equal(speechAvailable(), false)
  await assert.rejects(transcribe(folder, 'clip.mp4', signal), status(503))
  engine('exit 3')
  assert.equal(speechAvailable(), true)
  await assert.rejects(transcribe(folder, 'clip.mp4', signal), status(422))
  engine('exit 1')
  await assert.rejects(transcribe(folder, 'clip.mp4', signal), status(503))
  engine('echo nonsense')
  await assert.rejects(transcribe(folder, 'clip.mp4', signal), { status: 500, message: 'This video could not be transcribed' })
  engine(`echo x > '${base}/escaped' && echo '{"segments":[]}'`)
  await assert.rejects(transcribe(folder, 'clip.mp4', signal), status(503))
  assert.equal(existsSync(join(base, 'escaped')), false)
  process.env.GLYPH_WHISPER_MODEL = 'small'
  assert.equal(speechAvailable(), false)
})

test('cancels a running or waiting request and frees the recognizer', { ...mac, timeout: 20_000 }, async t => {
  const { folder, engine, hears } = setup(t)
  await assert.rejects(transcribe(folder, 'clip.mp4', AbortSignal.abort()), { name: 'AbortError' })
  engine('exec sleep 60')
  const running = new AbortController()
  const waiting = new AbortController()
  const first = assert.rejects(transcribe(folder, 'clip.mp4', running.signal), { name: 'AbortError' })
  await new Promise(resolve => setTimeout(resolve, 200))
  const second = assert.rejects(transcribe(folder, 'clip.mp4', waiting.signal), { name: 'AbortError' })
  waiting.abort()
  await second
  running.abort()
  await first
  hears([[0, 1, 'Free again']])
  assert.equal(await transcribe(folder, 'clip.mp4', signal), '[0:00.0-0:01.0] Free again')
})

test('hears synthetic speech with the installed model', { skip: !real && 'faster-whisper is not set up', timeout: 60_000 }, async t => {
  const folder = mkdtempSync(join(tmpdir(), 'glyph-speech-'))
  t.after(() => rmSync(folder, { recursive: true }))
  execFileSync('/usr/bin/say', ['-o', join(folder, 'clip.mp4'), '--file-format=mp4f', '--data-format=aac',
    'Please deliver the finished video on Friday morning.'])
  assert.match(await transcribe(folder, 'clip.mp4', signal), /^\[0:0\d\.\d-0:0\d\.\d\] .*finished video on Friday morning/i)
  writeFileSync(join(folder, 'fake.mp4'), '#EXTM3U\n#EXTINF:1,\nclip.mp4\n#EXT-X-ENDLIST\n')
  await assert.rejects(transcribe(folder, 'fake.mp4', signal), status(422))
})
