import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { ToolRequest } from '../contracts/index.ts'
import type { Frame } from './cut.ts'
import { Library } from './library.ts'
import { runTool } from './tools.ts'

const bin = ['/opt/homebrew/bin', '/usr/local/bin'].find(path => existsSync(`${path}/ffmpeg`) && existsSync(`${path}/ffprobe`))
const skip = bin ? false : 'ffmpeg is not installed'
const signal = new AbortController().signal
const plan = (source: number) => JSON.stringify({ aspect: 'square', clips: [{ source, start: 0, end: 0.5 }] })

async function setup(t: TestContext) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'glyph-tools-')))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const library = new Library(directory, false)
  const { id, folder } = await library.info()
  for (const [name, color] of [['Footage.mp4', 'red'], ['Inspiration.mp4', 'blue']]) {
    execFileSync(`${bin}/ffmpeg`, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=${color}:s=160x120:r=30:d=1`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(folder, name)])
  }
  writeFileSync(join(folder, 'Notes.md'), 'Synthetic notes')
  const { files } = await library.info()
  const pick = (name: string) => [{ name, revision: files.find(f => f.name === name)!.revision! }]
  const asked: { extra: string; frames: Frame[] }[] = []
  return {
    folder, asked, library, pick,
    action: { tool: 'cut', library: id, files: pick('Footage.mp4'), references: pick('Inspiration.mp4') } as ToolRequest,
    run: (request: ToolRequest, text = plan(1), during = () => {}, grants?: string[]) => runTool(library, request, signal, () => {}, async (extra, frames) => {
      asked.push({ extra, frames })
      during()
      return { text }
    }, grants),
  }
}

test('automatic attachments cannot escalate analysis into an edit', { skip }, async t => {
  const { action, asked, folder, run } = await setup(t)
  const before = readdirSync(folder)
  const request = { ...action, tool: 'auto', references: undefined }
  const response = 'GLYPH_CUT\n' + plan(1)
  await assert.rejects(run(request, response, undefined, ['read']), { status: 403 })
  assert.equal(asked.length, 0)
  const reply = await run(request, response, undefined, ['analyze'])
  assert.equal(reply.artifact, undefined)
  assert.deepEqual(readdirSync(folder), before)
})

test('analysis gives the model clip timing without frames or a render', { skip }, async t => {
  const { action, asked, folder, run } = await setup(t)
  const before = readdirSync(folder)
  const reply = await run({ ...action, tool: 'analyze', references: undefined }, 'Review the opening.')
  assert.match(asked[0].extra, /Video:/)
  assert.deepEqual(asked[0].frames, [])
  assert.equal(reply.text, 'Review the opening.')
  assert.deepEqual(readdirSync(folder), before)
})

test('a reference guides a cut and its revision but is never edit footage', { skip, timeout: 60_000 }, async t => {
  const { action, asked, folder, pick, run } = await setup(t)
  const first = await run(action)
  assert.deepEqual(asked[0].frames, [], 'no stills without opting in')
  assert.match(asked[0].extra, /Reference videos .*"reference":1/)
  assert.doesNotMatch(asked[0].extra, /"source":2|Inspiration/)
  assert.deepEqual(first.artifact!.sources, action.files)
  assert.deepEqual(first.artifact!.references, action.references)

  const { name, revision, edits } = first.artifact!
  const baseline = { name, revision: revision!, edits: edits! }
  const original = readFileSync(join(folder, name))
  const second = await run({ ...action, baseline, visuals: true })
  assert.deepEqual(asked[1].frames.map(({ source, reference, at }) => [source, reference, at]),
    [[1, undefined, 0.25], [1, undefined, 0.75], [undefined, 1, 0.25], [undefined, 1, 0.75]])
  assert.ok(asked[1].extra.includes(JSON.stringify([{ image: 3, reference: 1, at: 0.25 }, { image: 4, reference: 1, at: 0.75 }])))
  assert.deepEqual(second.artifact!.previous, { name, revision })
  assert.deepEqual(second.artifact!.references, action.references)
  assert.deepEqual(readFileSync(join(folder, name)), original, 'the reviewed draft is untouched')

  const before = readdirSync(folder)
  const stolen = await run(action, plan(2))
  assert.match(stolen.error!, /source from 1 to 1/)
  assert.equal(stolen.artifact, undefined)
  assert.deepEqual(readdirSync(folder), before)

  const calls = asked.length
  await assert.rejects(run({ ...action, references: action.files }), { status: 400 })
  await assert.rejects(run({ ...action, references: [{ ...action.files[0], name: 'FOOTAGE.mp4' }] }), { status: 400 })
  await assert.rejects(run({ ...action, references: pick('Notes.md') }), { status: 400 })
  await assert.rejects(run({ ...action, tool: 'read', files: pick('Notes.md') }), { status: 400 })
  assert.equal(asked.length, calls)
})

test('a reference changed while the model works stops the render', { skip, timeout: 60_000 }, async t => {
  const { action, asked, folder, run } = await setup(t)
  const before = readdirSync(folder)
  const reply = await run(action, plan(1), () => utimesSync(join(folder, 'Inspiration.mp4'), 1, 1))
  assert.match(reply.error!, /files changed/)
  assert.deepEqual(readdirSync(folder), before)
  await assert.rejects(run(action), { status: 409 })
  assert.equal(asked.length, 1)
})

test('graphics and layered sounds survive a revision, and a missing sound is reported', { skip, timeout: 60_000 }, async t => {
  const { action, asked, folder, library, run } = await setup(t)
  for (const [name, tone] of [['whoosh.wav', 300], ['thud.wav', 90], ['bed.wav', 500]] as const) {
    execFileSync(`${bin}/ffmpeg`, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `sine=${tone}:d=0.3`, join(folder, name)])
  }
  const { files } = await library.info()
  const pick = (...names: string[]) => names.map(name => ({ name, revision: files.find(f => f.name === name)!.revision! }))
  const edit = { ...JSON.parse(plan(1)), quality: 'high', graphics: [{ kind: 'card', text: 'Hello', start: 0, end: 0.5 }],
    sounds: [{ sound: 1, at: 0.1 }, { sound: 2, at: 0.2, volume: 0.3 }], musicSound: 3, musicVolume: 0.1 }
  const first = await run({ ...action, references: undefined, files: pick('whoosh.wav', 'Footage.mp4', 'thud.wav', 'bed.wav') }, JSON.stringify(edit))
  assert.equal(first.error, undefined)
  assert.match(first.text, /Audio check: /)
  assert.ok(asked[0].extra.includes('{"sound":2,"name":"thud.wav","seconds":0.3}'))

  // Selected in another order and without one file, so numbers must follow the saved names.
  const { name, revision, edits } = first.artifact!
  await run({ ...action, references: undefined, baseline: { name, revision: revision!, edits: edits! }, files: pick('Footage.mp4', 'bed.wav', 'thud.wav') })
  const prior = JSON.parse(asked[1].extra.split('\n').find(line => line.startsWith('{"aspect"'))!)
  assert.deepEqual(prior.sounds.map((cue: any) => [cue.sound, cue.at, cue.volume]), [[2, 0.2, 0.3]])
  assert.deepEqual([prior.musicSound, prior.musicVolume, prior.graphics[0].text], [1, 0.1, 'Hello'])
  assert.equal(prior.quality, 'high')
  assert.match(asked[1].extra, /1 earlier sound or music entries were removed/)
})

test('automatic requests share frames only when making a draft', { skip }, async t => {
  const { action, asked, run } = await setup(t)
  const request: ToolRequest = { ...action, tool: 'auto', visuals: true, references: undefined }
  await assert.rejects(run(request, '', undefined, ['analyze']), { status: 403 })
  assert.equal(asked.length, 0)
  await run(request, 'A question first.', undefined, ['cut'])
  assert.equal(asked[0].frames.length, 2)
})
