// Pairs draft frames with the original frames they were cut from. Files are only ever read.
import { extname } from 'node:path'

import type { Artifact } from '../contracts/index.ts'
import { reviewFrame, trackTypes } from './cut.ts'
import { FileError } from './files.ts'
import type { Library } from './library.ts'

const PAIRS = 3

export async function reviewDraft(
  library: Library, artifact: Artifact, times: number[] | undefined, signal: AbortSignal, detail?: 'title' | 'captions',
): Promise<{ text: string; images: Buffer[] }> {
  const { name, revision, edits, sources } = artifact
  if (!name.endsWith('.mp4') || !revision || !edits || !sources?.length) {
    throw new FileError(400, 'This draft has no saved edit list to review.')
  }
  const sidecar = name.replace(/\.mp4$/, '.json')
  const expected = [{ name, revision }, { name: sidecar, revision: edits }, ...sources]
  async function check() {
    signal.throwIfAborted()
    const location = await library.resolve(artifact.library)
    const items = await location.files.list('')
    if (!expected.every(f => f.revision && items.some(item => item.name === f.name && item.revision === f.revision))) {
      throw new FileError(409, 'The draft, its edit list or an original changed. Open the current version in Library.')
    }
    return location
  }

  const { folder, files } = await check()
  // Numbered as in the edit plan, where sounds are counted apart.
  const videos = sources.map(f => f.name).filter(file => !Object.hasOwn(trackTypes, extname(file).toLowerCase()))
  const { fps, clips, total } = timeline((await files.read('', sidecar)).toString('utf8'), name, videos)
  const images: Buffer[] = []
  const lines = [detail ? `Left: native 720×384 center crop of the draft ${detail} area, lossless PNG. Right: scaled source overview. Judge edges only on the left.` : 'Each image shows the draft on the left and its original on the right, at the same moment. Originals have no added text or graphics.']
  for (const frame of chosen(times, clips, total, fps)) {
    const index = clips.findIndex(clip => frame < clip.first + clip.frames)
    const clip = clips[index]
    const at = Number((frame / fps).toFixed(3))
    const from = Number((clip.start + (frame - clip.first) / fps).toFixed(3))
    const draft = await reviewFrame(folder, name, at, signal, detail)
    const original = await reviewFrame(folder, videos[clip.source - 1], from, signal)
    const labels = [`Draft ${at.toFixed(2)} s`, `Source ${clip.source} ${from.toFixed(2)} s`]
    images.push(await pair([draft.image, original.image], labels, Boolean(detail)))
    lines.push(`Image ${images.length}: ${labels[0]} = ${labels[1]} (clip ${index + 1} of ${clips.length})`,
      `Draft: ${draft.info}`, `Source ${clip.source}: ${original.info}`)
  }
  await check()
  return { text: lines.join('\n'), images }
}

/** Counts whole frames, as the render does, and accepts only the originals the draft was authorized to use. */
function timeline(text: string, name: string, videos: string[]) {
  const damaged = () => new FileError(409, 'The edit list does not match this draft and its originals.')
  let saved: any
  try { saved = JSON.parse(text) }
  catch { throw damaged() }
  if (saved?.version !== 1 || saved.output !== name || saved.fps !== 30 || !Array.isArray(saved.clips) || !saved.clips.length) throw damaged()
  const fps: number = saved.fps
  let total = 0
  const clips = saved.clips.map((clip: any) => {
    const source = videos.indexOf(clip?.file) + 1
    const frames = Math.round((clip?.end - clip?.start) * fps)
    if (!source || !Number.isFinite(clip.start) || !Number.isFinite(clip.end) || clip.start < 0 || !(frames > 0)) throw damaged()
    const first = total
    total += frames
    return { source, start: clip.start as number, first, frames }
  }) as { source: number; start: number; first: number; frames: number }[]
  if (!(Math.abs(total / fps - saved.duration) < 0.5 / fps)) throw damaged()
  return { fps, clips, total }
}

function chosen(times: number[] | undefined, clips: { first: number; frames: number }[], total: number, fps: number) {
  if (times === undefined) {
    // The first, middle and last clip, or an even spread when there are fewer than three.
    return [...new Set(clips.length < PAIRS
      ? [1, 3, 5].map(part => Math.floor(total * part / 6))
      : [0, clips.length >> 1, clips.length - 1].map(index => clips[index].first + (clips[index].frames >> 1)))]
  }
  if (!Array.isArray(times) || !times.length || times.length > PAIRS
    || times.some(at => typeof at !== 'number' || !(at >= 0) || at >= total / fps)) {
    throw new FileError(400, `Choose 1 to ${PAIRS} times from 0 to just under ${(total / fps).toFixed(2)} s in the draft.`)
  }
  // The margin keeps a rounded time such as 0.033 on its own frame.
  return times.map(at => Math.min(total - 1, Math.floor(at * fps + 0.02)))
}

async function pair(frames: Buffer[], labels: string[], lossless: boolean) {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas')
  const stills = await Promise.all(frames.map(frame => loadImage(frame)))
  const side = Math.max(320, ...stills.map(still => still.width))
  const bar = 40
  const canvas = createCanvas(side * 2 + 8, Math.max(...stills.map(still => still.height)) + bar)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = 'black'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = 'white'
  ctx.font = 'bold 24px Arial'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  stills.forEach((still, index) => {
    const left = index * (side + 8)
    ctx.fillText(labels[index], left + side / 2, bar / 2, side)
    ctx.drawImage(still, left + (side - still.width) / 2, bar)
  })
  return lossless ? canvas.encode('png') : canvas.encode('jpeg', 90)
}
