// Renders a first cut from project videos and samples still frames with the local FFmpeg. Originals are only ever read.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants } from 'node:fs'
import { lstat, mkdir, open, rm, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'

import { wordOverlays } from './captions.ts'
import { FileError, publish } from './files.ts'

const MAX = { clips: 100, seconds: 600, name: 200, report: 64 * 1024 }
const SAMPLE = { frames: 24, perClip: 12, perSecond: 2, side: 768, bytes: 512 * 1024 }
const MIN_CLIP = 0.1
const RENDER_MS = 30 * 60_000
const SAMPLE_MS = 2 * 60_000
const FPS = 30
const RATE = 48_000
const sizes = { vertical: [1080, 1920], landscape: [1920, 1080], square: [1080, 1080] } as const
// Each extension maps to the only demuxer it may use, which keeps playlists and concat scripts out.
const videoTypes: Record<string, string> = {
  '.mp4': 'mov', '.m4v': 'mov', '.mov': 'mov', '.webm': 'matroska', '.mkv': 'matroska',
}

export const trackTypes: Record<string, string> = { '.mp3': 'mp3', '.wav': 'wav', '.m4a': 'mov' }

type Clip = { file: string; start: number; end: number }
type Cue = { kind: 'caption' | 'title'; start: number; end: number; text: string }
type Plan = { captionStyle?: 'yellow-word'; aspect: keyof typeof sizes; clips: Clip[]; overlays: Cue[]; music?: { file: string; volume: number } }
/** Numbered as a source or as a reference, never both. */
export type Frame = { source?: number; reference?: number; at: number; image: Buffer }
type Tools = { ffmpeg: string; ffprobe: string }

export async function renderCut(
  folder: string, sources: string[], plan: unknown, signal: AbortSignal, track?: string,
): Promise<{ name: string; duration: number }> {
  signal.throwIfAborted()
  const validated = checked(plan, sources, track)
  const tools = { ffmpeg: tool('ffmpeg'), ffprobe: tool('ffprobe') }
  const expired = AbortSignal.timeout(RENDER_MS)
  const stop = AbortSignal.any([signal, expired])
  // Same volume as the result, so publishing is a link. File lists skip dot names.
  const work = join(folder, `.glyph-${randomUUID()}.tmp`)
  try {
    if (!(await lstat(folder)).isDirectory()) throw new FileError(409, 'A link or file is where the project folder belongs')
    await mkdir(work, { mode: 0o700 })
    return await render(tools, folder, work, validated, stop)
  } catch (error) {
    signal.throwIfAborted()
    if (expired.aborted) throw new FileError(504, 'The draft took too long to render')
    // System errors can carry paths, so only our own messages pass through.
    throw error instanceof FileError ? error : new FileError(500, 'The draft could not be rendered or saved')
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {})
  }
}

/** Small JPEG stills spread evenly over each video, sources first, then references. They stay in memory. */
export async function sampleFrames(folder: string, sources: string[], signal: AbortSignal, references: string[] = []): Promise<Frame[]> {
  signal.throwIfAborted()
  const videos = [
    ...sources.map((name, index) => ({ name, label: `Clip ${index + 1}`, place: { source: index + 1 } })),
    ...references.map((name, index) => ({ name, label: `Reference ${index + 1}`, place: { reference: index + 1 } })),
  ]
  if (!sources.length || videos.length > SAMPLE.frames) throw new FileError(400, `Frames can be sampled from 1 to ${SAMPLE.frames} videos`)
  for (const { name, label } of videos) checkName(name, label)
  const tools = { ffmpeg: tool('ffmpeg'), ffprobe: tool('ffprobe') }
  const expired = AbortSignal.timeout(SAMPLE_MS)
  const stop = AbortSignal.any([signal, expired])
  const limit = Math.min(SAMPLE.perClip, Math.floor(SAMPLE.frames / videos.length))
  const frames: Frame[] = []
  try {
    if (!(await lstat(folder)).isDirectory()) throw new FileError(409, 'A link or file is where the project folder belongs')
    for (const { name, label, place } of videos) {
      const path = join(folder, name)
      const { video, duration } = await probe(tools, path, label, stop)
      if (!video || !duration) throw new FileError(422, `${label}: this file has no readable video`)
      const count = Math.min(limit, Math.ceil(duration * SAMPLE.perSecond))
      for (let shot = 0; shot < count; shot++) {
        const at = Number(((shot + 0.5) * duration / count).toFixed(3))
        const failed = `${label}: the picture at ${at.toFixed(2)} s could not be read`
        const file = await source(path, label)
        try {
          const image = await run(tools.ffmpeg, frameArgs(name, at, video), stop, file.fd, failed, SAMPLE.bytes)
          // FFmpeg also succeeds when it finds no picture.
          if (!image.length) throw new FileError(422, failed)
          frames.push({ ...place, at, image })
        } finally {
          await file.close()
        }
      }
    }
    return frames
  } catch (error) {
    signal.throwIfAborted()
    if (expired.aborted) throw new FileError(504, 'Sampling frames took too long')
    throw error instanceof FileError ? error : new FileError(500, 'Frames could not be sampled')
  }
}

async function render(tools: Tools, folder: string, work: string, { aspect, clips, overlays, music, captionStyle }: Plan, signal: AbortSignal) {
  const [width, height] = sizes[aspect]
  const media = new Map<string, Media>()
  // Check every clip before the first slow encode.
  const ready = []
  for (const [index, clip] of clips.entries()) {
    const label = `Clip ${index + 1}`
    let info = media.get(clip.file)
    if (!info) media.set(clip.file, info = await probe(tools, join(folder, clip.file), label, signal))
    if (!info.video || !info.duration) throw new FileError(422, `${label}: this file has no readable video`)
    // Plans often carry a rounded duration.
    if (clip.end > info.duration + 0.1) throw new FileError(400, `${label} ends after its video, which is ${info.duration.toFixed(2)} s long`)
    const end = Math.min(clip.end, info.duration)
    if (end - clip.start < MIN_CLIP) throw new FileError(400, `${label} is too short`)
    ready.push({ ...clip, end, label, info, frames: Math.round((end - clip.start) * FPS) })
  }

  const text = captionStyle ? await wordOverlays(folder, work, ready, overlays, width, height, FPS, signal)
    : overlays.length ? await overlayList(work, overlays, width, height, signal) : undefined
  for (const [index, clip] of ready.entries()) {
    const part = join(work, `${index}.mov`)
    const args = clipArgs(clip.file, clip.start, clip.frames, clip.info, width, height, part)
    const file = await source(join(folder, clip.file), clip.label)
    try {
      await run(tools.ffmpeg, args, signal, file.fd, `${clip.label} could not be rendered`)
    } finally {
      await file.close()
    }
    if ((await probe(tools, part, clip.label, signal)).video?.frames !== clip.frames) {
      throw new FileError(422, `${clip.label}: the video is damaged or incomplete in this range`)
    }
  }

  const list = join(work, 'parts.txt')
  const draft = join(work, 'draft.mp4')
  const failed = 'The finished draft did not pass its checks'
  await writeFile(list, ready.map((_, index) => `file ${index}.mov\n`).join(''))
  const bed = music ? await source(join(folder, music.file), 'Music') : undefined
  try {
    // Parts keep PCM audio, so AAC is encoded once and leaves no gap at the joins.
    await run(tools.ffmpeg, [
      ...quiet, '-protocol_whitelist', 'file', '-f', 'concat', '-i', list,
      ...(text ? ['-protocol_whitelist', 'file', '-f', 'concat', '-safe', '0', '-i', text] : []),
      ...(music ? ['-protocol_whitelist', 'fd', '-format_whitelist', trackTypes[extname(music.file).toLowerCase()], '-i', 'fd:'] : []),
      ...(text ? ['-filter_complex', '[0:v][1:v]overlay=eof_action=repeat[v]', '-map', '[v]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18']
        : ['-map', '0:v:0', '-c:v', 'copy']),
      ...(music ? ['-filter_complex', `[${text ? 2 : 1}:a:0]volume=${music.volume}[bed];[0:a:0][bed]amix=inputs=2:duration=first:normalize=0[a]`, '-map', '[a]']
        : ['-map', '0:a:0']),
      '-c:a', 'aac', '-b:a', '192k', '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', draft,
    ], signal, bed?.fd ?? 'ignore', music ? 'Could not mix the selected audio with this draft' : 'The clips could not be joined')
  } finally {
    await bed?.close()
  }

  const frames = ready.reduce((sum, clip) => sum + clip.frames, 0)
  const duration = Number((frames / FPS).toFixed(3))
  const result = await probe(tools, draft, 'Draft', signal)
  if (result.video?.codec !== 'h264' || result.video.width !== width || result.video.height !== height
    || result.video.frames !== frames || result.audio?.codec !== 'aac' || Math.abs(result.duration - duration) > 0.1) {
    throw new FileError(500, failed)
  }
  await run(tools.ffmpeg, [
    ...quiet, '-xerror', '-protocol_whitelist', 'file', '-i', draft, '-map', '0', '-f', 'null', '-',
  ], signal, 'ignore', failed)

  const stem = `Draft-${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`
  const name = `${stem}.mp4`
  let at = 0
  const edits = join(work, 'edits.json')
  await writeFile(edits, `${JSON.stringify({
    version: 1, output: name, aspect, captionStyle, width, height, fps: FPS, duration,
    ...(overlays.length ? { overlays } : {}),
    music,
    clips: ready.map(({ file, start, end, frames }) => {
      const clip = { file, start, end, at: Number((at / FPS).toFixed(3)) }
      at += frames
      return clip
    }),
  }, null, 2)}\n`)
  for (const path of [draft, edits]) {
    const file = await open(path, 'r')
    try {
      await file.chmod(0o600)
      await file.sync()
    } finally {
      await file.close()
    }
  }
  signal.throwIfAborted()
  // Publish the video last so a visible draft always has its edit list.
  await publish(edits, join(folder, `${stem}.json`))
  try {
    await publish(draft, join(folder, name))
  } catch (error) {
    await rm(join(folder, `${stem}.json`), { force: true })
    throw error
  }
  return { name, duration }
}

const quiet = ['-nostdin', '-v', 'error']

// Every value below is a checked number or a constant. Nothing from the plan reaches FFmpeg as text.
function clipArgs(file: string, start: number, frames: number, { video, audio }: Media, width: number, height: number, part: string) {
  const picture = [
    ...fit(video!, width, height, 'out_color_matrix=bt709:out_range=tv'),
    'format=yuv420p',
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
    'setsar=1',
    'setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709',
    // Covers rounding at the end of the file. A larger gap fails the frame count.
    'tpad=stop_mode=clone:stop_duration=0.2',
  ]
  const sound = [
    'atrim=start=0', `aresample=${RATE}:async=1:first_pts=0`, 'aformat=sample_fmts=s16:channel_layouts=stereo',
    'apad', `atrim=end_sample=${frames * (RATE / FPS)}`,
  ]
  return [
    ...quiet, ...inputAt(file, start),
    ...(audio ? [] : ['-f', 'lavfi', '-i', `anullsrc=r=${RATE}:cl=stereo`]),
    '-map', `0:${video!.index}`, '-map', audio ? `0:${audio.index}` : '1:a',
    '-vf', picture.join(','), '-af', sound.join(','), '-frames:v', String(frames),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-maxrate', '8M', '-bufsize', '16M', '-c:a', 'pcm_s16le',
    // Phone footage carries its location in metadata.
    '-map_metadata', '-1', '-map_chapters', '-1', '-video_track_timescale', '30000', '-f', 'mov', part,
  ]
}

// The same seek and filters as a render, so a still shows what a cut at that time starts on.
function frameArgs(file: string, at: number, video: Video) {
  // JPEG readers assume BT.601 at full range.
  const picture = [...fit(video, SAMPLE.side, SAMPLE.side, 'out_color_matrix=bt601:out_range=pc'), 'format=yuvj420p', 'setsar=1']
  return [
    ...quiet, ...inputAt(file, at), '-map', `0:${video.index}`, '-vf', picture.join(','), '-frames:v', '1',
    '-c:v', 'mjpeg', '-q:v', '4', '-map_metadata', '-1', '-f', 'image2pipe', 'pipe:1',
  ]
}

const inputAt = (file: string, at: number) => [
  // The open file is stdin and `fd` the only protocol, so a crafted file cannot open paths or URLs.
  '-protocol_whitelist', 'fd', '-format_whitelist', videoTypes[extname(file).toLowerCase()],
  '-noaccurate_seek', '-ss', at.toFixed(3), '-i', 'fd:',
]

function fit({ space, transfer, tall }: Video, width: number, height: number, output: string) {
  const hdr = transfer === 'arib-std-b67' || transfer === 'smpte2084'
  return [
    // Holds the frame on screen at the cut, even in screen recordings that skip unchanged frames.
    `fps=${FPS}:start_time=0`,
    // `dar` covers rotation and non-square pixels.
    `scale=w='max(2,trunc(min(${width},${height}*dar)/2)*2)':h='max(2,trunc(min(${height},${width}/dar)/2)*2)'`
      + `${!space && tall ? ':in_color_matrix=bt709' : ''}:${output}${hdr ? ':out_primaries=bt709:out_transfer=bt709' : ''}`,
  ]
}

function checked(value: unknown, sources: string[], track?: string): Plan {
  const plan = fields(value, ['aspect', 'clips', 'overlays', 'musicVolume', 'captionStyle'], 'The plan')
  const aspect = plan.aspect as Plan['aspect']
  if (typeof aspect !== 'string' || !Object.hasOwn(sizes, aspect)) throw new FileError(400, 'The aspect must be vertical, landscape or square')
  if (!Array.isArray(plan.clips) || !plan.clips.length || plan.clips.length > MAX.clips) {
    throw new FileError(400, `A cut needs 1 to ${MAX.clips} clips`)
  }
  let total = 0
  const clips = plan.clips.map((value: unknown, index) => {
    const label = `Clip ${index + 1}`
    const { source, start, end } = fields(value, ['source', 'start', 'end'], label)
    if (!Number.isInteger(source) || (source as number) < 1 || (source as number) > sources.length) {
      throw new FileError(400, `${label} must name a source from 1 to ${sources.length}`)
    }
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)
      || start < 0 || end - start < MIN_CLIP) {
      throw new FileError(400, `${label} needs a start and an end at least ${MIN_CLIP} s later`)
    }
    total += end - start
    const file = sources[(source as number) - 1]
    checkName(file, label)
    return { file, start, end }
  })
  if (total > MAX.seconds) throw new FileError(400, `A cut can be at most ${MAX.seconds / 60} minutes long`)
  const cues = plan.overlays === undefined ? [] : plan.overlays
  if (!Array.isArray(cues) || cues.length > 300) throw new FileError(400, 'Use at most 300 titles and captions')
  const overlays: Cue[] = []
  for (const cue of cues) {
    const { kind, text, start, end } = fields(cue, ['kind', 'text', 'start', 'end'], 'Timed text')
    if ((kind !== 'caption' && kind !== 'title') || typeof text !== 'string' || !text.trim() || text.length > 90
      || typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start + end)
      || start < 0 || end > total + 0.001 || end - start < MIN_CLIP
      || overlays.some(c => c.kind === kind && start < c.end && end > c.start)) {
      throw new FileError(400, 'Use short titles and captions within the draft, without overlapping the same kind of text')
    }
    overlays.push({ kind, text, start, end })
  }
  const captionStyle = plan.captionStyle
  if (captionStyle !== undefined && captionStyle !== 'yellow-word') throw new FileError(400,'Unknown caption style.')
  if (captionStyle && overlays.some(c=>c.kind==='caption')) throw new FileError(400,'Use highlighted speech or plain captions, not both.')
  const volume = plan.musicVolume
  if (volume === undefined || volume === 0) return { aspect, clips, overlays, captionStyle }
  if (!track || typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0 || volume > 1) {
    throw new FileError(400, 'Attach one music file and use a volume from 0 to 1')
  }
  checkName(track, 'Music', trackTypes)
  return { aspect, clips, overlays, captionStyle, music: { file: track, volume } }
}

function checkName(file: unknown, label: string, types = videoTypes) {
  if (typeof file !== 'string' || !file || Buffer.byteLength(file) > MAX.name || /^\.|[/\\:\p{Cc}]/u.test(file)) {
    throw new FileError(400, `${label}: this filename is not supported`)
  }
  if (!Object.hasOwn(types, extname(file).toLowerCase())) throw new FileError(415, `${label}: this is not a supported media type`)
}

// Unknown fields are refused: ignoring a requested effect would look like success.
function fields(value: unknown, allowed: string[], label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new FileError(400, `${label} is not valid`)
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new FileError(400, `${label} can only have: ${allowed.join(', ')}`)
  return value as Record<string, unknown>
}

export function draftAvailable() {
  try { return Boolean(tool('ffmpeg') && tool('ffprobe')) }
  catch { return false }
}

function tool(name: string) {
  for (const path of [`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`]) {
    try {
      accessSync(path, constants.X_OK)
      return path
    } catch {
      // Try the next location.
    }
  }
  throw new FileError(503, `Rendering needs ${name}, which is not installed`)
}

// Opened afresh for each process, because a shared descriptor would also share its read position.
async function source(path: string, label: string) {
  // NONBLOCK keeps a named pipe from hanging the host.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (error.code === 'ENOENT') throw new FileError(404, `${label}: this file does not exist`)
    if (error.code === 'ELOOP') throw new FileError(409, `${label}: this is not a regular file`)
    throw error
  })
  if ((await file.stat()).isFile()) return file
  await file.close()
  throw new FileError(409, `${label}: this is not a regular file`)
}

type Media = Awaited<ReturnType<typeof probe>>
type Video = NonNullable<Media['video']>

async function probe(tools: Tools, path: string, label: string, signal: AbortSignal) {
  const file = await source(path, label)
  const unreadable = `${label}: this file could not be read as video`
  let data: any
  try {
    data = JSON.parse((await run(tools.ffprobe, [
      '-v', 'error', '-protocol_whitelist', 'fd', '-format_whitelist', videoTypes[extname(path).toLowerCase()], '-max_streams', '32',
      '-show_entries', 'format=duration:stream=index,codec_type,codec_name,width,height,duration,nb_frames,channels,color_space,color_transfer'
        + ':stream_disposition=attached_pic',
      '-of', 'json', 'fd:',
    ], signal, file.fd, unreadable)).toString('utf8'))
  } finally {
    await file.close()
  }
  const streams: any[] = data.streams ?? []
  const video = streams.find(stream => stream.codec_type === 'video' && stream.codec_name && stream.width > 0 && !stream.disposition?.attached_pic)
  // Phones can add a second, spatial track that FFmpeg cannot decode.
  const audio = streams.find(stream => stream.codec_type === 'audio' && stream.codec_name && stream.channels > 0)
  return {
    duration: Number(video?.duration ?? data.format?.duration) || 0,
    video: video && {
      index: Number(video.index), codec: video.codec_name, width: video.width, height: video.height, frames: Number(video.nb_frames),
      space: video.color_space as string | undefined, transfer: video.color_transfer as string | undefined,
      tall: Math.min(video.width, video.height) >= 720,
    },
    audio: audio && { index: Number(audio.index), codec: audio.codec_name },
  }
}

// Settles only after the process has exited, so cleanup never races a writer.
function run(program: string, args: string[], signal: AbortSignal, input: number | 'ignore', failed: string, limit = MAX.report) {
  return new Promise<Buffer>((resolve, reject) => {
    signal.throwIfAborted()
    const child = spawn(program, args, { cwd: '/', env: {}, stdio: [input, 'pipe', 'ignore'], killSignal: 'SIGKILL', signal })
    const output: Buffer[] = []
    let size = 0
    let failure: Error | undefined
    child.stdout!.on('data', (chunk: Buffer) => {
      output.push(chunk)
      size += chunk.length
      if (size > limit) child.kill('SIGKILL')
    })
    child.on('error', error => { failure = error })
    child.on('close', code => {
      if (failure) reject(failure)
      else if (code !== 0) reject(new FileError(422, failed))
      else resolve(Buffer.concat(output))
    })
  })
}

// Only generated filenames enter the concat script. User text is rasterized as data.
async function overlayList(work: string, cues: Cue[], width: number, height: number, signal: AbortSignal) {
  const { createCanvas } = await import('@napi-rs/canvas')
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = 'white'
  ctx.strokeStyle = 'black'
  ctx.lineJoin = 'round'
  const times = [...new Set([0, ...cues.flatMap(c => [c.start, c.end])])].sort((a, b) => a - b)
  let list = ''
  for (const [index, time] of times.entries()) {
    signal.throwIfAborted()
    ctx.clearRect(0, 0, width, height)
    for (const cue of cues) {
      if (time < cue.start || time >= cue.end) continue
      const title = cue.kind === 'title'
      const y = height * (title ? 0.19 : 0.77)
      let size = title ? 84 : 64
      let lines: string[]
      do {
        ctx.font = 'bold ' + size + 'px Arial'
        lines = ['']
        for (const word of cue.text.trim().split(/\s+/)) {
          const next = (lines.at(-1) + ' ' + word).trim()
          if (lines.at(-1) && ctx.measureText(next).width > width * 0.84) lines.push(word)
          else lines[lines.length - 1] = next
        }
        if (lines.length <= 3 || size <= 32) break
        size -= 4
      } while (true)
      ctx.lineWidth = size / 8
      lines.forEach((line, i) => {
        const baseline = y + (i - (lines.length - 1) / 2) * size * 1.15
        ctx.strokeText(line, width / 2, baseline, width * 0.84)
        ctx.fillText(line, width / 2, baseline, width * 0.84)
      })
    }
    const name = 'text-' + index + '.png'
    await writeFile(join(work, name), await canvas.encode('png'))
    list += 'file ' + name + '\noption framerate ' + FPS + '\n'
    if (index + 1 < times.length) list += 'duration ' + (times[index + 1] - time).toFixed(6) + '\n'
  }
  const path = join(work, 'text.txt')
  await writeFile(path, list)
  return path
}
