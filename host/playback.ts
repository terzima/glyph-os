// Temporary links that let a video element, which cannot send the API token, stream one exact library file.
import { randomBytes } from 'node:crypto'
import { constants, open } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'

import { FileError } from './files.ts'
import type { Library } from './library.ts'

type Grant = { id: string; name: string; revision: string; expires: number; active?: () => boolean }

const GRANT_MS = 2 * 60 * 60_000
const MAX_GRANTS = 100
const CHUNK = 256 * 1024
const videoTypes: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
}

export class Playback {
  private library: Library
  private grants = new Map<string, Grant>()

  constructor(library: Library) {
    this.library = library
  }

  /** The path is a credential for this file revision only. The oldest link gives way when too many are open. */
  async issue(id: string, name: string, revision: string, active?: () => boolean): Promise<string> {
    if (!Object.hasOwn(videoTypes, extname(name).toLowerCase())) {
      throw new FileError(415, 'Only MP4, MOV, M4V and WebM videos can be played')
    }
    const { files } = await this.library.resolve(id)
    // Only listed names are accepted, which rules out paths, links and special files.
    const file = (await files.list('')).find(file => file.name === name)
    if (!file) throw missing()
    if (file.revision !== revision) throw changed()

    const now = Date.now()
    for (const [key, grant] of this.grants) {
      if (grant.expires <= now || this.grants.size >= MAX_GRANTS) this.grants.delete(key)
    }
    const key = randomBytes(32).toString('base64url')
    this.grants.set(key, { id, name, revision, active, expires: now + GRANT_MS })
    return `/play/${key}`
  }

  async serve(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    res.setHeader('Cache-Control', 'no-store')
    let file: FileHandle | undefined
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD')
        throw new FileError(405, 'Method not allowed')
      }
      const key = path.startsWith('/play/') ? path.slice('/play/'.length) : ''
      const grant = this.grants.get(key)
      if (!grant || grant.expires <= Date.now()) {
        this.grants.delete(key)
        throw new FileError(404, 'This playback link has expired. Open the video again.')
      }
      const { folder } = await this.library.resolve(grant.id)
      file = await openVideo(join(folder, grant.name))
      const size = await this.verify(file, key, grant)

      if (req.url === path + '?download=1') {
        const filename = encodeURIComponent(grant.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))
        res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + filename)
      }
      res.setHeader('Accept-Ranges', 'bytes')
      // No validator is ever sent, so an If-Range cannot match and asks for the whole file.
      const range = req.headers['if-range'] === undefined ? parseRange(req.headers.range, size) : undefined
      if (range === 'unsatisfiable') {
        res.setHeader('Content-Range', `bytes */${size}`)
        throw new FileError(416, 'The requested range is outside this file')
      }
      const { start, end } = range ?? { start: 0, end: size }
      if (range) res.setHeader('Content-Range', `bytes ${start}-${end - 1}/${size}`)
      res.writeHead(range ? 206 : 200, {
        'Content-Type': videoTypes[extname(grant.name).toLowerCase()], 'Content-Length': end - start,
      })
      if (req.method === 'HEAD') res.end()
      else await pipeline(this.read(file, key, grant, start, end), res)
    } catch (error) {
      // Once streaming, pipeline has already cut the connection so a partial file cannot look complete.
      if (res.headersSent || res.destroyed) return
      const { status, message } = error instanceof FileError ? error : new FileError(500, 'This video could not be read')
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ error: message }))
    } finally {
      await file?.close().catch(() => {})
    }
  }

  private async *read(file: FileHandle, key: string, grant: Grant, start: number, end: number) {
    for (let position = start; position < end;) {
      const buffer = Buffer.allocUnsafe(Math.min(CHUNK, end - position))
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position)
      // Checked after each read, so bytes from an edit made during playback are not sent.
      await this.verify(file, key, grant)
      if (!bytesRead) throw changed()
      position += bytesRead
      yield buffer.subarray(0, bytesRead)
    }
  }

  private async verify(file: FileHandle, key: string, grant: Grant): Promise<number> {
    if (grant.active && !grant.active()) {
      this.grants.delete(key)
      throw new FileError(404, 'This pairing ended.')
    }
    const stat = await file.stat({ bigint: true })
    // Must match the revision ProjectFiles lists.
    if (!stat.isFile() || `${stat.ino}-${stat.size}-${stat.mtimeNs}` !== grant.revision) {
      this.grants.delete(key)
      throw changed()
    }
    return Number(stat.size)
  }
}

const missing = () => new FileError(404, 'This file does not exist')
const changed = () => new FileError(409, 'This file has changed. Refresh and try again.')

// NONBLOCK keeps a named pipe from hanging the host.
const openVideo = (path: string) =>
  open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (error.code === 'ENOENT') throw missing()
    if (error.code === 'ELOOP') throw changed()
    throw error
  })

/** `end` is exclusive. Malformed and multiple ranges are ignored, which HTTP allows. */
function parseRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | undefined {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header?.trim() ?? '')
  if (!match || (!match[1] && !match[2])) return undefined
  const [first, last] = [Number(match[1]), Number(match[2])]
  if (match[1] && match[2] && last < first) return undefined
  const start = match[1] ? first : Math.max(0, size - last)
  if (start >= size) return 'unsatisfiable'
  return { start, end: match[1] && match[2] ? Math.min(last + 1, size) : size }
}
