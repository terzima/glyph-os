// Optional offline speech recognition with a locally installed faster-whisper. Nothing is ever downloaded.
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { accessSync, constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { publish } from './files.ts'

export class SpeechError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export class NoSpeech extends SpeechError {}

type Segment = [start: number, end: number, text: string]
type Word = { start: number; end: number; text: string }
// Words are undefined when the recognizer did not time every one of them.
type Report = { segments: Segment[]; truncated: boolean; words?: Word[] }
type Tools = { python: string; model: string }

const MAX = { audioSeconds: 15 * 60, runSeconds: 10 * 60, report: 2 * 1024 * 1024, srt: 512 * 1024, text: 16_000, name: 200, recent: 32, kept: 200 }
const demuxers: Record<string, string> = { '.mp4': 'mov', '.m4v': 'mov', '.mov': 'mov', '.webm': 'matroska', '.mkv': 'matroska' }
// The recognizer reads the video from stdin and answers on stdout. It needs neither network nor disk writes.
const sandbox = '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (literal "/dev/null"))'
const script = fileURLToPath(new URL('./transcribe.py', import.meta.url))

export function speechAvailable(): boolean {
  return installed() !== undefined
}

/** Timestamped speech in a video, or '' when there is none. The words are untrusted file content. */
export function transcribe(folder: string, name: string, signal: AbortSignal): Promise<string> {
  return withVideo(folder, name, signal, async (video, demuxer) => {
    const { mtimeMs } = await video.stat()
    const srt = join(folder, `${name}.srt`)
    const saved = await reuse(srt, mtimeMs)
    if (saved) return compact(saved)
    const tools = needed()
    return await exclusive(signal, async () => {
      // An earlier request for the same video may have finished while this one waited.
      const saved = await reuse(srt, mtimeMs)
      if (saved) return compact(saved)
      const { segments, truncated } = await listen(tools, demuxer, video, folder, name, signal)
      const note = truncated ? `[Only the first ${MAX.audioSeconds / 60} minutes were transcribed]` : ''
      return [compact(segments), note].filter(Boolean).join('\n')
    })
  })
}

/**
 * Every spoken word in order, timed in seconds by the recognizer and never interpolated. Never empty: it throws a
 * SpeechError instead. Text follows a corrected .srt where each word still has a recognized counterpart; times always
 * come from the sound. The words are untrusted file content.
 */
export function timedWords(folder: string, name: string, signal: AbortSignal): Promise<Word[]> {
  return withVideo(folder, name, signal, async (video, demuxer) => {
    const key = await revision(video)
    const report = await recall(key) ?? await exclusive(signal, async () =>
      await recall(key) ?? await listen(needed(), demuxer, video, folder, name, signal))
    if (await revision(video) !== key) throw new SpeechError(409, 'This video changed while it was being read. Try again.')
    if (!report.words) throw new SpeechError(503, 'The local speech recognizer returned no word timing. Update faster-whisper, then try again.')
    await keep(key, report)
    if (report.truncated) throw new SpeechError(413, `Word timing covers videos up to ${MAX.audioSeconds / 60} minutes. Trim this video, then try again.`)
    if (!report.words.length) throw new NoSpeech(422, 'No speech was found in this video, so there are no words to time')
    const captions = await reuse(join(folder, `${name}.srt`), (await video.stat()).mtimeMs)
    return captions ? corrected(report.words, report.segments, captions) : report.words
  })
}

async function withVideo<T>(folder: string, name: string, signal: AbortSignal, work: (video: FileHandle, demuxer: string) => Promise<T>) {
  signal.throwIfAborted()
  const demuxer = checked(name)
  try {
    if (!(await lstat(folder)).isDirectory()) throw irregular()
    const video = await regular(join(folder, name))
    try {
      const result = await work(video, demuxer)
      signal.throwIfAborted()
      return result
    } finally {
      await video.close()
    }
  } catch (error) {
    signal.throwIfAborted()
    // System errors can carry paths, so only our own messages pass through.
    throw error instanceof SpeechError ? error : new SpeechError(500, 'This video could not be transcribed')
  }
}

async function listen(tools: Tools, demuxer: string, video: FileHandle, folder: string, name: string, signal: AbortSignal) {
  const key = await revision(video)
  const { mtimeMs } = await video.stat()
  const report = await recognize(tools, demuxer, video.fd, signal)
  if (report.words && await revision(video) === key) {
    recent.set(key, report)
    if (recent.size > MAX.recent) recent.delete(recent.keys().next().value!)
  }
  const srt = `${name}.srt`
  // A partial or empty .srt would look like the whole transcript.
  if (report.segments.length && !report.truncated && Buffer.byteLength(srt) <= MAX.name) await save(folder, srt, report.segments, mtimeMs)
  return report
}

// Reports by video revision. transcribe() only remembers them in memory, because dictation uses it too and must leave
// nothing on disk. timedWords() keeps them across restarts, outside every folder the Library lists.
const recent = new Map<string, Report>()
const shelf = () => process.env.GLYPH_WHISPER_WORDS || join(homedir(), '.local/share/glyph-os/speech/words')
const entry = (key: string) => join(shelf(), `${createHash('sha256').update(key).digest('hex')}.json`)

async function revision(video: FileHandle) {
  const { ino, size, mtimeNs, birthtimeNs } = await video.stat({ bigint: true })
  return `${ino}-${size}-${mtimeNs}-${birthtimeNs}`
}

async function recall(key: string): Promise<Report | undefined> {
  const known = recent.get(key)
  if (known) return known
  const file = await regular(entry(key)).catch(() => undefined)
  if (!file) return undefined
  try {
    if ((await file.stat()).size > MAX.report) return undefined
    const report = JSON.parse(await file.readFile('utf8')) as Report
    return Array.isArray(report.segments) && Array.isArray(report.words) ? report : undefined
  } catch {
    return undefined
  } finally {
    await file.close()
  }
}

async function keep(key: string, report: Report) {
  const target = entry(key)
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    if (await lstat(target).catch(() => undefined)) return
    await mkdir(shelf(), { recursive: true, mode: 0o700 })
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(JSON.stringify(report))
    } finally {
      await file.close()
    }
    await rename(temporary, target)
    const names = (await readdir(shelf())).filter(name => /^[0-9a-f]{64}\.json$/.test(name))
    if (names.length <= MAX.kept) return
    const aged = await Promise.all(names.map(async name => ({ name, time: (await lstat(join(shelf(), name))).mtimeMs })))
    for (const { name } of aged.sort((a, b) => b.time - a.time).slice(MAX.kept)) await rm(join(shelf(), name), { force: true })
  } catch {
    // The kept copy only avoids repeating the work.
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}

// Gives recognized times to the owner's words only where the pairing is certain.
function corrected(words: Word[], segments: Segment[], captions: Segment[]): Word[] {
  const joined = (cues: Segment[]) => cues.map(([, , text]) => text).join(' ')
  const text = joined(captions)
  if (text === joined(segments)) return words
  const plain = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '')
  const texts = text.split(' ')
  const changed = texts.map((word, index) => plain(word) !== plain(words[index]?.text ?? ''))
  // Two changed words in a row could divide the sound differently than the recognizer did.
  if (texts.length !== words.length || changed.some((value, index) => value && changed[index + 1])) {
    throw new SpeechError(409, 'The corrected .srt beside this video no longer matches the recognized speech word for word, so its words cannot be timed. '
      + 'Limit corrections to single words, or move the .srt away to use the recognized words.')
  }
  return words.map((word, index) => ({ ...word, text: texts[index] }))
}

const irregular = () => new SpeechError(409, 'This is not a regular file')

function needed(): Tools {
  const tools = installed()
  if (!tools) throw new SpeechError(503, 'Transcription needs faster-whisper and a local model, which are not installed')
  return tools
}

function installed(): Tools | undefined {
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

function recognize(tools: Tools, demuxer: string, fd: number, signal: AbortSignal) {
  return new Promise<Report>((resolve, reject) => {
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
        resolve({ segments, truncated: report.truncated === true, words: timings(report.segments, segments) })
      } catch (error) {
        reject(error)
      }
    })
  })
}

// A partial list would silently lose speech, so every recognized character must belong to a timed word.
function timings(found: unknown[][], segments: Segment[]): Word[] | undefined {
  const words: Word[] = []
  for (const [, , , timed] of found) {
    for (const word of Array.isArray(timed) ? timed : []) {
      const [start, end, spoken] = Array.isArray(word) ? word : []
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || typeof spoken !== 'string') return undefined
      const text = clean(spoken)
      if (text) words.push({ start, end, text })
    }
  }
  const letters = (parts: string[]) => parts.join('').replace(/\s/g, '')
  return letters(words.map(word => word.text)) === letters(segments.map(([, , text]) => text)) ? words : undefined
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
    await publish(temporary, join(folder, name))
  } catch {
    // The saved copy only avoids repeating the work.
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}

/** Reuse timings for this exact source without starting another transcription during export. */
export function cachedSpeech(folder: string, name: string, signal: AbortSignal) {
  return withVideo(folder, name, signal, async video => {
    const report = await recall(await revision(video))
    return report?.truncated ? undefined : report?.words
  })
}
