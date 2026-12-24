import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { dictate } from './dictation.ts'
import { speechAvailable } from './transcribe.ts'

const signal = new AbortController().signal
const real = speechAvailable()
const mac = { skip: process.platform !== 'darwin' && 'Transcription runs on macOS only' }
const mp4 = Buffer.from('\0\0\0\x18ftypM4A synthetic', 'latin1')
const webm = Buffer.from('1a45dfa3', 'hex')

async function* body(...chunks: Uint8Array[]) { yield* chunks }

// A stand-in recognizer behind the real sandbox and pipes. Temporary files land where the test can count them.
function setup(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'glyph-dictation-test-'))
  const temporary = join(base, 'tmp')
  const model = join(base, 'model')
  const python = join(base, 'python')
  const values = { GLYPH_WHISPER_PYTHON: python, GLYPH_WHISPER_MODEL: model, TMPDIR: temporary }
  const before = Object.keys(values).map(key => [key, process.env[key]] as const)
  t.after(() => {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(base, { recursive: true })
  })
  mkdirSync(temporary)
  mkdirSync(model)
  for (const file of ['model.bin', 'config.json', 'tokenizer.json']) writeFileSync(join(model, file), '')
  Object.assign(process.env, values)
  const engine = (script: string) => {
    writeFileSync(python, `#!/bin/sh\n${script}\n`)
    chmodSync(python, 0o700)
  }
  const hears = (segments: unknown[]) => {
    writeFileSync(join(base, 'report.json'), JSON.stringify({ segments, truncated: false }))
    engine(`cat '${base}/report.json'`)
  }
  return { engine, hears, left: () => readdirSync(temporary) }
}

test('returns every dictated word without timestamps and keeps no recording', mac, async t => {
  const { hears, left } = setup(t)
  hears([[0, 2, ' Open with the wide shot.'], [2, 4, ' [Then] cut.']])
  assert.equal(await dictate(body(mp4.subarray(0, 3), mp4.subarray(3)), signal), 'Open with the wide shot. [Then] cut.')
  assert.equal(await dictate(body(webm), signal), 'Open with the wide shot. [Then] cut.')
  // Longer than the shortened transcript that prompts receive.
  hears(Array.from({ length: 600 }, (_, i) => [i, i + 1, `sentence number ${i} of a long dictation`]))
  const long = await dictate(body(mp4), signal)
  assert.ok(long.length > 16_000)
  assert.match(long, /^sentence number 0 .* sentence number 599 of a long dictation$/)
  hears([])
  assert.equal(await dictate(body(mp4), signal), '')
  assert.deepEqual(left(), [])
})

test('refuses other content and oversized recordings', mac, async t => {
  const { hears, left } = setup(t)
  hears([[0, 1, 'x']])
  await assert.rejects(dictate(body(), signal), { status: 415 })
  await assert.rejects(dictate(body(Buffer.from('#EXTM3U\nclip.mp4')), signal), { status: 415 })
  await assert.rejects(dictate(body(mp4, Buffer.alloc(32 * 1024 * 1024)), signal), { status: 413 })
  assert.deepEqual(left(), [])
})

test('deletes the recording after a failure or cancellation', { ...mac, timeout: 20_000 }, async t => {
  const { engine, left } = setup(t)
  engine('exit 3')
  await assert.rejects(dictate(body(mp4), signal), { status: 422, message: 'This recording could not be read' })
  engine('echo nonsense')
  await assert.rejects(dictate(body(mp4), signal), { status: 500, message: 'This recording could not be transcribed' })
  engine('exec sleep 60')
  const cancel = new AbortController()
  const running = assert.rejects(dictate(body(mp4), cancel.signal), { name: 'AbortError' })
  while (!left().length) await new Promise(resolve => setTimeout(resolve, 20))
  cancel.abort()
  await running
  assert.deepEqual(left(), [])
})

test('hears a synthetic phone recording with the installed model', { skip: !real && 'faster-whisper is not set up', timeout: 60_000 }, async t => {
  const folder = mkdtempSync(join(tmpdir(), 'glyph-dictation-test-'))
  t.after(() => rmSync(folder, { recursive: true }))
  const file = join(folder, 'say.m4a')
  execFileSync('/usr/bin/say', ['-o', file, '--file-format=m4af', '--data-format=aac', 'Please deliver the finished video on Friday morning.'])
  assert.match(await dictate(body(readFileSync(file)), signal), /^[^[]*finished video on Friday morning/i)
})
