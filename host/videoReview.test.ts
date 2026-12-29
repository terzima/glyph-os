import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import type { Artifact } from '../contracts/index.ts'
import { renderCut } from './cut.ts'
import { Library } from './library.ts'
import { reviewDraft } from './videoReview.ts'

const bin = ['/opt/homebrew/bin', '/usr/local/bin'].find(path => existsSync(`${path}/ffmpeg`) && existsSync(`${path}/ffprobe`))
const skip = bin ? false : 'ffmpeg is not installed'
const signal = new AbortController().signal

// Each source turns from its first colour to its second at one second.
async function setup(t: TestContext) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'glyph-review-')))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const library = new Library(directory, false)
  const { id, folder } = await library.info()
  for (const [name, first, second] of [['One.mp4', 'red', 'lime'], ['Two.mp4', 'blue', 'white'], ['Private.mp4', 'gray', 'gray']]) {
    execFileSync(`${bin}/ffmpeg`, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=${first}:s=160x120:r=30:d=1`,
      '-f', 'lavfi', '-i', `color=${second}:s=160x120:r=30:d=1`, '-filter_complex', '[0][1]concat=n=2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(folder, name)])
  }
  const sources = ['One.mp4', 'Two.mp4']
  const { name } = await renderCut(folder, sources, { aspect: 'square', clips: [
    { source: 2, start: 0.8, end: 1.4 }, { source: 1, start: 0.5, end: 1.5 }, { source: 2, start: 0, end: 0.4 },
  ] }, signal)
  const sidecar = name.replace('.mp4', '.json')
  const artifact = async (): Promise<Artifact> => {
    const { files } = await library.info()
    const revision = (name: string) => files.find(f => f.name === name)!.revision!
    return { library: id, name, revision: revision(name), edits: revision(sidecar), sources: sources.map(name => ({ name, revision: revision(name) })) }
  }
  return { library, folder, sidecar, artifact }
}

// The centre colour of the draft and original halves.
async function halves(image: Buffer) {
  assert.deepEqual([...image.subarray(0, 2)], [0xff, 0xd8])
  const still = await loadImage(image)
  const ctx = createCanvas(still.width, still.height).getContext('2d')
  ctx.drawImage(still, 0, 0)
  return [0.25, 0.75].map(part => {
    const [red, green, blue] = ctx.getImageData(Math.round(still.width * part), 40 + (still.height - 40) / 2, 1, 1).data
    return [red, green, blue].map(value => value > 128 ? 1 : 0).join('')
  })
}

test('pairs each draft moment with the original frame it was cut from', { skip, timeout: 60_000 }, async t => {
  const { library, artifact } = await setup(t)
  // Either side of the colour change in clip 2, then the first frame of clip 3.
  const chosen = await reviewDraft(library, await artifact(), [1, 1.2, 1.6], signal)
  assert.match(chosen.text, /Image 1: Draft 1\.00 s = Source 1 0\.90 s \(clip 2 of 3\)\nDraft: .+\nSource 1: /)
  assert.match(chosen.text, /Image 2: Draft 1\.20 s = Source 1 1\.10 s/)
  assert.match(chosen.text, /Image 3: Draft 1\.60 s = Source 2 0\.00 s \(clip 3 of 3\)/)
  assert.deepEqual(await Promise.all(chosen.images.map(halves)), [['100', '100'], ['010', '010'], ['001', '001']])

  const detail = await reviewDraft(library, await artifact(), [1], signal, 'title')
  assert.match(detail.text, /native 720×384/)
  assert.equal(detail.images[0][0], 0x89)
  const image = await loadImage(detail.images[0])
  const pixels = createCanvas(image.width, image.height).getContext('2d')
  pixels.drawImage(image, 0, 0)
  const red = (x: number) => pixels.getImageData(x, 230, 1, 1).data[0]
  const left = (image.width - 8) / 4 - 360
  assert.ok(red(left - 1) === 0 && red(left) > 200 && red(left + 719) > 200 && red(left + 720) === 0)

  const usual = await reviewDraft(library, await artifact(), undefined, signal)
  assert.deepEqual([...usual.text.matchAll(/clip (\d) of 3/g)].map(match => match[1]), ['1', '2', '3'])
  assert.equal(usual.images.length, 3)

  for (const times of [[], [0, 0.1, 0.2, 0.3], [-1], [2], [NaN]]) {
    await assert.rejects(reviewDraft(library, await artifact(), times, signal), { status: 400 })
  }
  await assert.rejects(reviewDraft(library, await artifact(), [0], AbortSignal.abort()), { name: 'AbortError' })
})

test('refuses changed files and originals outside the authorized sources', { skip, timeout: 60_000 }, async t => {
  const { library, folder, sidecar, artifact } = await setup(t)
  const before = await artifact()
  for (const name of [before.name, sidecar, 'One.mp4']) {
    const current = await artifact()
    utimesSync(join(folder, name), 1, 1)
    await assert.rejects(reviewDraft(library, current, [0], signal), { status: 409 }, name)
    utimesSync(join(folder, name), new Date(), new Date())
  }

  const current = await artifact()
  const resolve = library.resolve.bind(library)
  let calls = 0
  library.resolve = async id => {
    if (++calls === 2) utimesSync(join(folder, 'Two.mp4'), 1, 1)
    return resolve(id)
  }
  await assert.rejects(reviewDraft(library, current, [0], signal), { status: 409 }, 'changed during the review')
  assert.equal(calls, 2)
  library.resolve = resolve

  const saved = readFileSync(join(folder, sidecar), 'utf8')
  for (const file of ['Private.mp4', '../One.mp4']) {
    writeFileSync(join(folder, sidecar), saved.replaceAll('One.mp4', file))
    await assert.rejects(reviewDraft(library, await artifact(), [0], signal), { status: 409, message: /edit list does not match/ })
  }
})
