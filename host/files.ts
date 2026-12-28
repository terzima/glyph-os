// Files the owner can open in Finder: <root>/<project>/<filename>, or <root>/<filename> in the bound library folder
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants } from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { link, lstat, mkdir, open, readdir, realpath, rename, rm } from 'node:fs/promises'
import { extname, join } from 'node:path'

import type { ProjectFile } from '../contracts/index.ts'

export class FileError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const MAX = { file: 512 * 1024 * 1024, libraryMedia: 8 * 1024 ** 3, text: 64 * 1024, files: 200, name: 200, report: 64 * 1024 }
const PROBE_MS = 10_000
const uuid = /^(?:[\p{L}\p{N} _-]{1,45} — )?[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu
const textTypes = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.srt', '.vtt'])
// Each extension maps to the only demuxer it may use, which keeps playlists and concat scripts out.
const mediaTypes: Record<string, string> = {
  '.mp4': 'mov', '.m4v': 'mov', '.mov': 'mov', '.m4a': 'mov', '.webm': 'matroska', '.mkv': 'matroska',
  '.mp3': 'mp3', '.wav': 'wav', '.flac': 'flac', '.ogg': 'ogg', '.opus': 'ogg', '.aac': 'aac', '.aif': 'aiff', '.aiff': 'aiff',
}

export async function agentWorkspace(parent: string, agent: string) {
  if (!/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(agent)) throw new FileError(400, 'Invalid agent folder')
  const root = await realpath(parent).catch(() => { throw new FileError(409, 'Reconnect the workspace drive and retry.') })
  const base = join(root,'Workspaces')
  const folder = join(base,agent)
  for (const path of [base, folder]) {
    await mkdir(path,{mode:0o700}).catch(error => { if (error.code !== 'EEXIST') throw error })
    if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) throw new FileError(409, 'Check the agent workspace folder.')
  }
  return folder
}

export class ProjectFiles {
  private root: string
  private identity?: string
  /** With an identity from identify(), root is itself the only folder, addressed as '' and never created. */
  constructor(root: string, identity?: string) {
    this.root = root
    this.identity = identity
  }

  available() {
    return ffprobe() !== undefined
  }

  async workspace(project: string) {
    const path = await this.folder(project, true)
    if (!path) throw new FileError(409, 'The project folder is unavailable.')
    return path
  }

  async list(project: string): Promise<ProjectFile[]> {
    try {
      const folder = await this.folder(project)
      if (!folder) return []
      const files: ProjectFile[] = []
      for (const name of (await readdir(folder)).sort()) {
        const kind = usable(name) && kindOf(name)
        const stat = kind && await inspect(join(folder, name))
        if (kind && stat && stat.isFile()) files.push({ name, size: Number(stat.size), kind, ...this.revision(stat) })
      }
      return files
    } catch (error) {
      throw explain(error)
    }
  }

  async put(project: string, name: string, body: AsyncIterable<Uint8Array>): Promise<ProjectFile> {
    const { kind } = checked(name)
    const limit = this.identity !== undefined && kind === 'media' ? MAX.libraryMedia : MAX.file
    let temporary: string | undefined
    try {
      const folder = await this.folder(project, true) as string
      const target = join(folder, name)
      if (await inspect(target)) throw taken()
      if (this.identity === undefined && (await this.list(project)).length >= MAX.files) throw new FileError(409, `A project can have at most ${MAX.files} files`)
      temporary = join(folder, `.glyph-${randomUUID()}.tmp`)
      let size = 0
      let revision: { revision?: string }
      const file = await open(temporary, 'wx', 0o600)
      try {
        await file.writeFile((async function* () {
          for await (const chunk of body) {
            size += chunk.byteLength
            if (size > limit) throw new FileError(413, `Files can be at most ${limit === MAX.file ? '512 MiB' : '8 GiB'}`)
            yield chunk
          }
        })())
        await file.sync()
        revision = this.revision(await file.stat({ bigint: true }))
      } finally {
        await file.close()
      }
      await publish(temporary, target)
      return { name, size, kind, ...revision }
    } catch (error) {
      throw (error as NodeJS.ErrnoException)?.code === 'EEXIST' ? taken() : explain(error)
    } finally {
      if (temporary) await rm(temporary, { force: true }).catch(() => {})
    }
  }

  async read(project: string, name: string): Promise<Buffer> {
    if (checked(name).kind !== 'text') throw new FileError(415, 'Only text files can be read')
    try {
      const file = await this.open(project, name)
      try {
        // One extra byte reveals a file that is too long, even if it grows during the read.
        const buffer = Buffer.alloc(MAX.text + 1)
        let size = 0
        while (size < buffer.length) {
          const { bytesRead } = await file.read(buffer, size, buffer.length - size)
          if (!bytesRead) break
          size += bytesRead
        }
        if (size > MAX.text) throw new FileError(413, 'Text files can be read up to 64 KiB')
        const content = buffer.subarray(0, size)
        try {
          new TextDecoder('utf-8', { fatal: true }).decode(content)
        } catch {
          throw new FileError(415, 'This file is not valid UTF-8 text')
        }
        if (content.includes(0)) throw new FileError(415, 'This file is not plain text')
        return content
      } finally {
        await file.close()
      }
    } catch (error) {
      throw explain(error)
    }
  }

  async probe(project: string, name: string, signal: AbortSignal): Promise<string> {
    const { kind, extension } = checked(name)
    if (kind !== 'media') throw new FileError(415, 'Only video and audio files can be inspected')
    const program = ffprobe()
    if (!program) throw new FileError(503, 'Media inspection needs ffprobe, which is not installed')
    signal.throwIfAborted()
    try {
      const file = await this.open(project, name)
      try {
        return summary(await inspectMedia(program, mediaTypes[extension], file.fd, signal))
      } finally {
        await file.close()
      }
    } catch (error) {
      signal.throwIfAborted()
      throw explain(error)
    }
  }

  // Tells the owner's later edits apart. Projects keep their existing entries.
  private revision(stat: BigIntStats): { revision?: string } {
    return this.identity === undefined ? {} : { revision: `${stat.ino}-${stat.size}-${stat.mtimeNs}` }
  }

  private async folder(project: string, create = false) {
    if (this.identity !== undefined) {
      if (project !== '') throw new FileError(400, 'Invalid folder')
      if (await identify(this.root) !== this.identity) throw offline()
      return this.root
    }
    if (!uuid.test(project)) throw new FileError(400, 'Invalid project')
    const folder = join(this.root, project)
    for (const path of [this.root, folder]) {
      if (create) {
        await mkdir(path, { recursive: path === this.root, mode: 0o700 })
          .catch(error => { if (error.code !== 'EEXIST') throw error })
      }
      const stat = await inspect(path)
      if (!stat) return undefined
      if (!stat.isDirectory()) throw new FileError(409, 'A link or file is where the project folder belongs')
    }
    return folder
  }

  private async open(project: string, name: string) {
    const folder = await this.folder(project)
    if (!folder) throw missing()
    // NONBLOCK keeps a named pipe from hanging the host.
    const file = await open(join(folder, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      .catch(error => {
        if (error.code === 'ENOENT') throw missing()
        if (error.code === 'ELOOP') throw irregular()
        throw error
      })
    try {
      if (!(await file.stat()).isFile()) throw irregular()
      return file
    } catch (error) {
      await file.close()
      throw error
    }
  }
}

/** Recognizes a folder across restarts and remounts. Device numbers are left out because drives reuse them. */
export async function identify(folder: string): Promise<string> {
  try {
    const stat = await lstat(folder, { bigint: true })
    if (!stat.isDirectory() || await realpath(folder) !== folder) throw offline()
    // The top level of an exFAT or FAT drive has no creation date and looks the same on every drive.
    if (stat.birthtimeNs <= 0n) throw new FileError(409, 'Choose a folder inside this drive, not the drive itself')
    return `${stat.ino}-${stat.birthtimeNs}`
  } catch (error) {
    throw error instanceof FileError ? error : offline()
  }
}

// exFAT and FAT drives have no links. Creating the name first still refuses an existing file.
export async function publish(temporary: string, target: string) {
  try {
    return await link(temporary, target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOTSUP') throw error
  }
  await (await open(target, 'wx', 0o600)).close()
  try {
    await rename(temporary, target)
  } catch (error) {
    await rm(target, { force: true }).catch(() => {})
    throw error
  }
}

const offline = () => new FileError(409, 'The library folder is not available. Reconnect its drive or choose the folder again.')
const taken = () => new FileError(409, 'A file with this name already exists')
const missing = () => new FileError(404, 'This file does not exist')
const irregular = () => new FileError(409, 'This is not a regular file')
const unreadable = () => new FileError(422, 'This file could not be read as video or audio')

// System errors can carry paths, so only our own messages pass through.
const explain = (error: unknown) =>
  error instanceof FileError ? error
    : (error as NodeJS.ErrnoException)?.code === 'ENOSPC' ? new FileError(507, 'There is not enough free space for this file')
    : new FileError(500, 'The files could not be read or saved')

const inspect = (path: string) => lstat(path, { bigint: true }).catch(error => {
  if (error.code === 'ENOENT') return undefined
  throw error
})

function usable(name: string) {
  return name !== '' && Buffer.byteLength(name) <= MAX.name && !/^[.\s]|[.\s]$/u.test(name)
    // Separators, control characters and the bidi overrides that can disguise an extension.
    && !/[/\\:\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(name)
}

function kindOf(name: string): ProjectFile['kind'] | undefined {
  const extension = extname(name).toLowerCase()
  return textTypes.has(extension) ? 'text' : Object.hasOwn(mediaTypes, extension) ? 'media' : undefined
}

function checked(name: string) {
  if (!usable(name)) throw new FileError(400, 'This filename is not supported')
  const kind = kindOf(name)
  if (!kind) throw new FileError(415, 'This file type is not supported')
  return { kind, extension: extname(name).toLowerCase() }
}

function ffprobe() {
  return ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe'].find(path => {
    try {
      accessSync(path, constants.X_OK)
      return true
    } catch {
      return false
    }
  })
}

function inspectMedia(program: string, format: string, fd: number, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    // The open file is stdin and `fd` the only protocol, so a crafted file cannot make ffprobe open paths or URLs.
    const child = spawn(program, [
      '-v', 'error', '-protocol_whitelist', 'fd', '-format_whitelist', format, '-max_streams', '32',
      '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,sample_rate,channels'
        + ':stream_disposition=attached_pic',
      '-of', 'json', 'fd:',
    ], { cwd: '/', env: {}, stdio: [fd, 'pipe', 'ignore'], timeout: PROBE_MS, killSignal: 'SIGKILL', signal })
    let output = ''
    let failure: Error | undefined
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk
      if (output.length > MAX.report) child.kill('SIGKILL')
    })
    child.on('error', error => { failure = error })
    child.on('close', code => {
      if (failure) reject(failure)
      else if (code !== 0) reject(unreadable())
      else resolve(output)
    })
  })
}

// Numbers and codec names only. Titles, comments and other tags are the file author's words, not facts.
function summary(report: string) {
  let data: any
  try {
    data = JSON.parse(report)
  } catch {
    throw unreadable()
  }
  const number = (value: unknown) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : undefined
  const lines: string[] = []
  for (const stream of data.streams ?? []) {
    const codec = /^\w{1,32}$/.test(stream.codec_name) ? stream.codec_name : 'unknown codec'
    if (stream.codec_type === 'video' && !stream.disposition?.attached_pic) {
      const [frames, seconds] = String(stream.avg_frame_rate).split('/').map(number)
      const size = number(stream.width) && number(stream.height) ? `${number(stream.width)}x${number(stream.height)}` : undefined
      const rate = frames && seconds ? `${Number((frames / seconds).toFixed(2))} fps` : undefined
      lines.push(`Video: ${[codec, size, rate].filter(Boolean).join(', ')}`)
    } else if (stream.codec_type === 'audio') {
      const rate = number(stream.sample_rate) ? `${number(stream.sample_rate)} Hz` : undefined
      const channels = number(stream.channels) ? `${number(stream.channels)} ch` : undefined
      lines.push(`Audio: ${[codec, rate, channels].filter(Boolean).join(', ')}`)
    }
  }
  if (!lines.length) throw unreadable()
  const duration = number(data.format?.duration)
  return [`Duration: ${duration ? `${duration.toFixed(1)} s` : 'unknown'}`, ...lines].join('\n')
}
