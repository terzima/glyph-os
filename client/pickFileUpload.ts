import type { ProjectFile } from '../contracts'
import { Interrupted, type DeviceFile, type Transfer } from './connection'

// Every entry must also be accepted by host/files.ts.
export const TEXT = ['.md', '.txt', '.csv', '.tsv', '.json', '.srt', '.vtt']
export const MEDIA = ['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.mp3', '.m4a', '.wav', '.aac', '.flac', '.ogg', '.opus', '.aif', '.aiff']
const MAX_LIBRARY = { text: 512 * 1024 ** 2, media: 8 * 1024 ** 3 }

export const sizeOf = (bytes: number) => bytes < 1024 ? `${bytes} B`
  : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB`
    : bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`

export const progressOf = (name: string, sent: number, total: number) => total > 0 && sent < total
  ? `Sending ${name}… ${Math.floor(sent / total * 100)}%. Keep Glyph open.` : `Finishing ${name}…`

export function libraryIssue(name: string, size: number) {
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase()
  const kind = TEXT.includes(ext) ? 'text' : MEDIA.includes(ext) ? 'media' : undefined
  return !kind ? 'Choose a Markdown, plain text, video or audio file.'
    : size > MAX_LIBRARY[kind] ? `${name} is ${sizeOf(size)}. ${kind === 'text' ? 'Text files can be up to 512 MB.' : 'Recordings can be up to 8 GB.'}` : ''
}

const key = (name: string) => name.normalize().toLowerCase()

type Upload = {
  name: string
  file: DeviceFile
  transfer: Transfer
  put(transfer: Transfer): Promise<ProjectFile>
  /** What the host holds now. Null if the destination itself changed. */
  list(): Promise<ProjectFile[] | null>
}

/**
 * Sends one phone file and settles what happened if the answer is lost. Rejects with a message for people.
 * Interrupted means the same file can be tried again.
 */
export async function sendFile({ name, file, transfer, put, list }: Upload): Promise<ProjectFile> {
  const moved = () => new Error('The library folder changed on the Mac. Refresh, then choose the file again.')
  // Checked first because a host that refuses a large upload early can look like a dropped connection.
  const before = await list().catch(() => { throw new Interrupted('Can’t reach Glyph, so nothing was sent. Check your Mac and connection, then try again.') })
  if (!before) throw moved()
  if (before.some((item) => key(item.name) === key(name))) throw new Error(`${name} already exists there. Nothing was sent.`)
  if (transfer.signal?.aborted) throw new Interrupted(`Cancelled. ${name} was not added.`)
  try {
    return await put(transfer)
  } catch (failure) {
    if (!(failure instanceof Interrupted)) throw failure
    const cancelled = transfer.signal?.aborted
    const after = await list().catch(() => undefined)
    if (after === null) throw moved()
    if (!after) {
      throw new Interrupted(`${cancelled ? 'Cancelled, but' : `The upload of ${name} was interrupted and`} Glyph can’t be reached to check whether it was added. Refresh before trying again.`)
    }
    // The name was free, and the host publishes a file only once all of it has arrived.
    const found = after.find((item) => key(item.name) === key(name))
    if (found?.size === file.size) return found
    if (found) throw new Error(`The upload of ${name} was interrupted, and a different file now has that name. Check it before trying again.`)
    throw new Interrupted(cancelled ? `Cancelled. ${name} was not added.`
      : failure.message || `The upload of ${name} was interrupted, so it was not added. Keep Glyph open and try again. It starts from the beginning.`)
  }
}
