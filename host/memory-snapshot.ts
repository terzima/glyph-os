// A readable Markdown copy of every memory revision that Glyph OS can restore without loss.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'

import type { Memory } from '../contracts/index.ts'
import { FileError, identify, ProjectFiles } from './files.ts'
import type { Library } from './library.ts'
import { block, code, saveToBrain } from './memory-export.ts'

const PREFIX = 'Memory-snapshot'
const MAX_BYTES = 32 * 1024 * 1024
const header = /^# Glyph OS memory snapshot\n\nSaved (\d{4}-\d\d-\d\dT[\d:.]+Z)\. /
const record = /^```json\n([^\n]+)\n```\n\n(`{3,})text\n([\s\S]*?)\n\2$/gm

export async function saveSnapshot(library: Library, revisions: Memory[]): Promise<string> {
  const now = new Date().toISOString()
  const document = render(revisions, now)
  if (Buffer.byteLength(document) > MAX_BYTES) throw new FileError(413, 'Memory is too large for one snapshot')
  return saveToBrain(library, PREFIX, now, document)
}

/** Names only, newest first. */
export async function listSnapshots(library: Library): Promise<string[]> {
  const brain = await brainFolder(library)
  if (!brain) return []
  return (await new ProjectFiles(brain, await identify(brain)).list(''))
    .map(file => file.name).filter(name => name.startsWith(PREFIX) && name.endsWith('.md')).reverse()
}

export async function readSnapshot(library: Library, name: string): Promise<Memory[]> {
  // Only a listed name reaches the file system.
  if (!(await listSnapshots(library)).includes(name)) throw new FileError(404, 'This snapshot is no longer in the Brain folder')
  let content: Buffer
  try {
    const file = await open(join((await brainFolder(library))!, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > MAX_BYTES) throw new FileError(413, 'This snapshot is too large')
      content = await file.readFile()
    } finally {
      await file.close()
    }
  } catch (error) {
    throw error instanceof FileError ? error : new FileError(500, 'The snapshot could not be read')
  }
  return parseSnapshot(content.toString('utf8'))
}

async function brainFolder(library: Library) {
  const { folder } = await library.resolve((await library.info()).id)
  const brain = join(folder, 'Brain')
  const stat = await lstat(brain).catch(error => {
    if (error.code === 'ENOENT') return undefined
    throw new FileError(500, 'The Brain folder could not be read')
  })
  if (stat && !stat.isDirectory()) throw new FileError(409, 'A link or file is where the Brain folder belongs')
  return stat && brain
}

function render(revisions: Memory[], now: string) {
  const body = [...Map.groupBy(revisions, memory => memory.id)].map(([id, all]) => [
    `## Memory ${code(id)}`,
    ...all.toSorted((a, b) => a.version - b.version).map(({ text, id, version, kind, scope, target, status, sourceId, updatedAt }) => [
      `### Version ${version} (${status}, ${new Date(updatedAt).toISOString()})`,
      '```json\n' + JSON.stringify({ id, version, kind, scope, target, status, sourceId, updatedAt }) + '\n```',
      block(text),
    ].join('\n\n')),
  ].join('\n\n')).join('\n\n')
  return [
    '# Glyph OS memory snapshot',
    `Saved ${now}. Format 1. Every version is included, oldest first. The last version of each memory is its state when saved.`,
    'Glyph OS can restore this file only while it is unedited.',
    `SHA-256 of the records: ${createHash('sha256').update(body).digest('hex')}`,
    body,
  ].join('\n\n') + '\n'
}

export function parseSnapshot(document: string): Memory[] {
  try {
    const saved = header.exec(document)![1]
    const revisions = [...document.matchAll(record)].map(([, fields, , text]) => ({ ...JSON.parse(fields), text }) as Memory)
    // Writing the records again must give the same file, so an edit, a cut or a misread line cannot pass.
    if (render(revisions, saved) === document) return revisions
  } catch {
    // Falls through: whatever failed, the file is not one Glyph OS wrote.
  }
  throw new FileError(422, 'This is not a complete, unedited memory snapshot')
}
