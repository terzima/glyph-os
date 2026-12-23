// Optional offline speech recognition with a locally installed faster-whisper. Nothing is ever downloaded.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants } from 'node:fs'
import { link, lstat, open, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Kept apart from FileError so files.ts can import this module without a cycle.
export class SpeechError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type Segment = [start: number, end: number, text: string]

const MAX = { audioSeconds: 15 * 60, runSeconds: 10 * 60, report: 2 * 1024 * 1024, srt: 512 * 1024, text: 16_000, name: 200 }
const demuxers: Record<string, string> = { '.mp4': 'mov', '.m4v': 'mov', '.mov': 'mov', '.webm': 'matroska', '.mkv': 'matroska' }
// The recognizer reads the video from stdin and answers on stdout. It needs neither network nor disk writes.
const sandbox = '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (literal "/dev/null"))'
const script = fileURLToPath(new URL('./transcribe.py', import.meta.url))

export function speechAvailable(): boolean {
  return installed() !== undefined
}

/** Timestamped speech in a video, or '' when there is none. The words are untrusted file content. */
export async function transcribe(folder: string, name: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const demuxer = checked(name)
  try {
    if (!(await lstat(folder)).isDirectory()) throw irregular()
    const video = await regular(join(folder, name))
    try {
      const { mtimeMs } = await video.stat()
      const srt = `${name}.srt`
      const saved = await reuse(join(folder, srt), mtimeMs)
      if (saved) return compact(saved)
      const tools = installed()
      if (!tools) throw new SpeechError(503, 'Transcription needs faster-whisper and a local model, which are not installed')
      return await exclusive(signal, async () => {
        // An earlier request for the same video may have finished while this one waited.
        const saved = await reuse(join(folder, srt), mtimeMs)
        if (saved) return compact(saved)
        const { segments, truncated } = await recognize(tools, demuxer, video.fd, signal)
        // A partial or empty .srt would look like the whole transcript.
        if (segments.length && !truncated && Buffer.byteLength(srt) <= MAX.name) await save(folder, srt, segments, mtimeMs)
        signal.throwIfAborted()
        const note = truncated ? `[Only the first ${MAX.audioSeconds / 60} minutes were transcribed]` : ''
        return [compact(segments), note].filter(Boolean).join('\n')
      })
    } finally {
      await video.close()
    }
  } catch (error) {
    signal.throwIfAborted()
    // System errors can carry paths, so only our own messages pass through.
    throw error instanceof SpeechError ? error : new SpeechError(500, 'This video could not be transcribed')
  }
}

const irregular = () => new SpeechError(409, 'This is not a regular file')

function installed() {
  const base = join(homedir(), '.local/share/glyph-os/speech')
  const python = process.env.GLYPH_WHISPER_PYTHON || join(base, 'env/bin/python')
  const model = process.env.GLYPH_WHISPER_MODEL || join(base, 'model')
  // A relative model name would make faster-whisper look for a download.
  if (process.platform !== 'darwin' || !isAbsolute(python) || !isAbsolute(model)) return undefined
  try {
    accessSync(python, constants.X_OK)
    for (const file of ['model.bin', 'config.json', 'tokenizer.json']) accessSync(join(model, file), constants.R_OK)
    return { python, model }
  } catch {
    return undefined
  }
}

function checked(name: string) {
  // The same names files.ts accepts.
  if (!name || Buffer.byteLength(name) > MAX.name || /^[.\s]|[.\s]$/u.test(name)
    || /[/\\:\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(name)) {
    throw new SpeechError(400, 'This filename is not supported')
  }
  const extension = extname(name).toLowerCase()
  if (!Object.hasOwn(demuxers, extension)) throw new SpeechError(415, 'Only video files can be transcribed')
  return demuxers[extension]
}

async function regular(path: string) {
  // NONBLOCK keeps a named pipe from hanging the host.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (error.code === 'ENOENT') throw new SpeechError(404, 'This file does not exist')
    if (error.code === 'ELOOP') throw irregular()
    throw error
  })
  if ((await file.stat()).isFile()) return file
  await file.close()
  throw irregular()
}

// One recognizer at a time: each run holds a model in memory and several cores.
let tail: Promise<unknown> = Promise.resolve()
async function exclusive<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  const previous = tail
  const turn = Promise.withResolvers<void>()
  tail = previous.then(() => turn.promise)
  const aborted = Promise.withResolvers<never>()
  const abort = () => aborted.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  try {
    await Promise.race([previous, aborted.promise])
    signal.removeEventListener('abort', abort)
    return await work()
  } finally {
    signal.removeEventListener('abort', abort)
    turn.resolve()
  }
}

function recognize(tools: { python: string; model: string }, demuxer: string, fd: number, signal: AbortSignal) {
  return new Promise<{ segments: Segment[]; truncated: boolean }>((resolve, reject) => {
    const child = spawn('/usr/bin/sandbox-exec', ['-p', sandbox, tools.python, '-I', '-B', script,
      tools.model, demuxer, String(MAX.runSeconds), String(MAX.audioSeconds)],
    { cwd: '/', env: {}, stdio: [fd, 'pipe', 'ignore'], timeout: MAX.runSeconds * 1000, killSignal: 'SIGKILL', signal })
    let output = ''
    let failure: Error | undefined
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk
      if (output.length > MAX.report) child.kill('SIGKILL')
    })
    child.on('error', error => { failure = error })
    child.on('close', (code, killed) => {
      if (failure) return reject(failure)
      if (code === 3) return reject(new SpeechError(422, 'The sound in this video could not be read'))
      if (killed) return reject(new SpeechError(504, 'Transcription took too long and was stopped'))
      if (code !== 0) return reject(new SpeechError(503, 'The local speech recognizer could not run'))
      try {
        const report = JSON.parse(output)
        const segments = (report.segments as Segment[])
          .map(([start, end, text]): Segment => [Number(start), Number(end), clean(text)])
          .filter(([, , text]) => text)
        resolve({ segments, truncated: report.truncated === true })
      } catch (error) {
        reject(error)
      }
    })
  })
}

const clean = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069\s]+/gu, ' ').trim()

function compact(segments: Segment[]) {
  const clock = (seconds: number) => {
    const tenths = Math.round(seconds * 10)
    return `${Math.floor(tenths / 600)}:${(tenths % 600 / 10).toFixed(1).padStart(4, '0')}`
  }
  const lines: string[] = []
  let size = 0
  for (const [start, end, text] of segments) {
    const line = `[${clock(start)}-${clock(end)}] ${text}`
    size += line.length + 1
    if (size > MAX.text) {
      lines.push(`[Shortened here: speech continues until ${clock(segments.at(-1)![1])}]`)
      break
    }
    lines.push(line)
  }
  return lines.join('\n')
}

// Returns the saved transcript, which the owner may have corrected, unless the video is newer.
async function reuse(path: string, videoTime: number): Promise<Segment[] | undefined> {
  const file = await regular(path).catch(() => undefined)
  if (!file) return undefined
  try {
    const { size, mtimeMs } = await file.stat()
    // Some external drives store times in steps of two seconds.
    if (size > MAX.srt || mtimeMs + 2000 < videoTime) return undefined
    const segments: Segment[] = []
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.readFile())
    for (const block of text.replace(/\r\n?/g, '\n').split(/\n\s*\n/)) {
      const cue = /(?:^|\n)(\d+):(\d\d):(\d\d)[,.](\d{3}) --> (\d+):(\d\d):(\d\d)[,.](\d{3})[^\n]*\n([\s\S]+)/.exec(block)
      if (!cue) continue
      const [h, m, s, ms, h2, m2, s2, ms2] = cue.slice(1, 9).map(Number)
      const words = clean(cue[9])
      if (words) segments.push([h * 3600 + m * 60 + s + ms / 1000, h2 * 3600 + m2 * 60 + s2 + ms2 / 1000, words])
    }
    return segments.length ? segments : undefined
  } catch {
    return undefined
  } finally {
    await file.close()
  }
}

async function save(folder: string, name: string, segments: Segment[], videoTime: number) {
  const clock = (seconds: number) => new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23).replace('.', ',')
  const temporary = join(folder, `.glyph-${randomUUID()}.tmp`)
  try {
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(segments.map(([start, end, text], index) =>
        `${index + 1}\n${clock(start)} --> ${clock(end)}\n${text}\n`).join('\n'))
      // Carrying the video's own time reveals a replacement even if it was exported before this run.
      await file.utimes(videoTime / 1000, videoTime / 1000)
    } finally {
      await file.close()
    }
    // Unlike rename, link refuses an existing name, so an owner's file is never overwritten.
    await link(temporary, join(folder, name))
  } catch {
    // The saved copy only avoids repeating the work.
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}
