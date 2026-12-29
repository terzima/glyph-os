import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cachedSpeech } from './transcribe.ts'

type Clip = { file: string; start: number; end: number; frames: number }
type Timing = { start: number; end: number }

export function checkJoins(clips: Clip[], fps: number, words: Map<string, Timing[] | undefined>) {
  let frames = 0, missing = 0
  const flags = new Set<string>()
  for (const [index, clip] of clips.entries()) {
    const timing = words.get(clip.file)
    const inside = (at: number) => timing?.some(w => w.start + 0.025 < at && at < w.end - 0.025)
    const prev = clips[index - 1], next = clips[index + 1]
    const contiguous = (a: Clip, b: Clip) => a?.file === b?.file && Math.abs(a.end - b.start) < 0.001
    if (!timing?.length) missing++
    if (!contiguous(prev, clip) && inside(clip.start)) flags.add((frames / fps).toFixed(2))
    frames += clip.frames
    if (!contiguous(clip, next) && inside(clip.end)) flags.add((frames / fps).toFixed(2))
  }
  return [
    flags.size ? 'Possible cut words at ' + [...flags].slice(0, 10).join(', ') + ' s.' + (flags.size > 10 ? ' More joins need review.' : '')
      : missing === clips.length ? '' : 'No cuts inside available word timings.',
    missing ? 'Word timing unavailable for ' + missing + ' of ' + clips.length + ' clips.' : '',
  ].filter(Boolean).join(' ')
}

export async function audioCheck(ffmpeg: string, draft: string, folder: string, clips: Clip[], fps: number, signal: AbortSignal) {
  let levels = 'Loudness unavailable.'
  try {
    const { stderr } = await promisify(execFile)(ffmpeg, [
      '-nostdin', '-hide_banner', '-nostats', '-protocol_whitelist', 'file', '-i', draft,
      '-map', '0:a:0', '-af', 'loudnorm=print_format=json', '-f', 'null', '-',
    ], { signal, timeout: 60000, maxBuffer: 128 * 1024 })
    const report = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1))
    const peak = Number(report.input_tp), loudness = Number(report.input_i)
    if (report.input_tp === '-inf') levels = 'Silent mix.'
    else if (Number.isFinite(peak)) {
      levels = (Number.isFinite(loudness) ? loudness.toFixed(1) + ' LUFS integrated' : 'Below loudness gate') +
        ', true peak ' + peak.toFixed(1) + ' dBTP.' + (peak >= 0 ? ' Possible clipping. Lower the mix.' : '')
    }
  } catch { signal.throwIfAborted() }
  const words = new Map<string, Timing[] | undefined>()
  for (const file of new Set(clips.map(c => c.file))) {
    words.set(file, await cachedSpeech(folder, file, signal).catch(() => undefined))
    signal.throwIfAborted()
  }
  return 'Audio check: ' + levels + ' ' + checkJoins(clips, fps, words)
}
