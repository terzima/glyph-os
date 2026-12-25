// Read-only view of the Markdown notes the owner keeps in the Library's Knowledge folder.
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'

import { FileError, identify } from './files.ts'
import type { Library } from './library.ts'

const MAX = { entries: 5_000, depth: 8, file: 256 * 1024, total: 32 * 1024 * 1024, notes: 20, text: 3_400, query: 200 }
// macOS O_NOFOLLOW_ANY, which Node does not name, refuses a link anywhere in the path. O_NOFOLLOW checks only the last part.
const NOFOLLOW = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW
const CUT = '[… shortened …]'

/** `truncated` means some notes are missing here: a limit was reached, or a note was too large or unreadable. */
export async function knowledge(library: Library, query: string): Promise<{
  folder: string; exists: boolean; truncated: boolean; notes: { path: string; text: string }[]
}> {
  const wanted = query.normalize('NFC').trim()
  if (wanted.length > MAX.query) throw new FileError(400, `Search for at most ${MAX.query} characters`)
  const pattern = new RegExp(wanted.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'), 'iu')

  const { id } = await library.info()
  const parent = (await library.resolve(id)).folder
  const folder = await locate(parent)
  const notes: { path: string; text: string }[] = []
  if (!folder) return { folder: join(parent, 'Knowledge'), exists: false, truncated: false, notes }
  const identity = await identify(folder)
  const truncated = await search(folder, pattern, notes)
  // Nothing is returned from a folder that was swapped during the search.
  await library.resolve(id)
  if (await identify(folder) !== identity) throw new FileError(409, 'The Knowledge folder has changed. Try again.')
  return { folder, exists: true, truncated, notes }
}

async function locate(parent: string): Promise<string | undefined> {
  const path = join(parent, 'Knowledge')
  try {
    if ((await lstat(path)).isDirectory()) {
      // Uses the name as saved on disk, which can differ in case.
      const folder = await realpath(path)
      if (dirname(folder) === parent) return folder
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new FileError(500, 'The Knowledge folder could not be read')
  }
  throw new FileError(409, 'A link or file is where the Knowledge folder belongs')
}

/** Adds matches to `notes`, folders nearest the top first. Returns whether anything was left out. */
async function search(root: string, pattern: RegExp, notes: { path: string; text: string }[]): Promise<boolean> {
  const folders = [{ path: root, depth: 0 }]
  let truncated = false
  let entries = 0
  let total = 0
  for (const { path: folder, depth } of folders) {
    const files: string[] = []
    const nested: string[] = []
    try {
      for await (const entry of await opendir(folder)) {
        if (++entries > MAX.entries) break
        if (entry.name.startsWith('.')) continue
        if (entry.isDirectory()) nested.push(entry.name)
        else if (entry.isFile() && /\.(md|markdown)$/i.test(entry.name)) files.push(entry.name)
      }
    } catch {
      if (folder === root) throw new FileError(500, 'The Knowledge folder could not be read')
      truncated = true
    }
    for (const name of files.sort()) {
      if (total >= MAX.total) return true
      const path = join(folder, name)
      let content: Buffer | undefined
      try {
        content = await read(path)
      } catch {
        truncated = true
      }
      if (!content) continue
      total += content.length
      const text = decode(content)
      if (text === undefined) continue
      const at = text.search(pattern)
      if (at < 0 && !pattern.test(name.normalize('NFC'))) continue
      if (notes.length === MAX.notes) return true
      notes.push({ path: relative(root, path), text: excerpt(text, Math.max(at, 0)) })
    }
    if (entries > MAX.entries) return true
    if (depth < MAX.depth) folders.push(...nested.sort().map(name => ({ path: join(folder, name), depth: depth + 1 })))
    else if (nested.length) truncated = true
  }
  return truncated
}

/** Undefined for a hard link, which is never shown. Throws when a note that belongs here cannot be read whole. */
async function read(path: string): Promise<Buffer | undefined> {
  // NONBLOCK keeps a named pipe from hanging the host.
  const file = await open(path, constants.O_RDONLY | NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat({ bigint: true })
    // Other systems get this later check, which a folder swapped back and forth could still slip past.
    const real = await realpath(path)
    const listed = await lstat(path, { bigint: true })
    if (!stat.isFile() || real !== path || listed.ino !== stat.ino || listed.dev !== stat.dev) {
      throw new Error('This note moved')
    }
    if (stat.nlink > 1n) return undefined
    if (stat.size > MAX.file) throw new Error('This note is too large')
    // One extra byte reveals a file that grows during the read.
    const buffer = Buffer.alloc(Number(stat.size) + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size === buffer.length) throw new Error('This note is changing')
    return buffer.subarray(0, size)
  } finally {
    await file.close()
  }
}

/** The note without its frontmatter, or undefined if it is not plain text. */
function decode(content: Buffer): string | undefined {
  if (content.includes(0)) return undefined
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(content).normalize('NFC')
  } catch {
    return undefined
  }
  const lines = text.split(/\r?\n/)
  const end = lines[0].trimEnd() === '---' ? lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---') : -1
  // Only plain "key: value" blocks go. Prose between two horizontal rules stays.
  const simple = end > 1 && /^[\w-]+:(\s|$)/.test(lines[1])
    && lines.slice(1, end).every(line => /^([\w-]+:(\s|$)|\s|- |#|$)/.test(line))
  return (simple ? lines.slice(end + 1).join('\n') : text).trim()
}

/** At most MAX.text characters around `at`, with a mark wherever text was left out. */
function excerpt(text: string, at: number): string {
  if (text.length <= MAX.text) return text
  const room = MAX.text - 2 * (CUT.length + 1)
  const start = at < room / 2 ? 0 : Math.min(at - 300, text.length - room)
  // An emoji cut in half would show as a broken character.
  const part = text.slice(start, start + room).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, '')
  return [start > 0 && CUT, part, start + room < text.length && CUT].filter(Boolean).join('\n')
}
