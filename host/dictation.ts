// Turns one short microphone recording into text with the speech engine that is already on this Mac.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SpeechError, transcribe } from './transcribe.ts'

const MAX_BYTES = 32 * 1024 * 1024

/** Plain words, or '' when nothing was said. The recording is deleted before this settles. */
export async function dictate(audio: AsyncIterable<Uint8Array>, signal: AbortSignal): Promise<string> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of audio) {
    size += chunk.length
    if (size > MAX_BYTES) throw new SpeechError(413, 'This recording is too long')
    chunks.push(chunk)
  }
  const recording = Buffer.concat(chunks)
  const name = 'dictation' + container(recording)
  signal.throwIfAborted()
  const folder = await mkdtemp(join(tmpdir(), 'glyph-dictation-'))
  try {
    await writeFile(join(folder, name), recording, { mode: 0o600, signal })
    const timed = await transcribe(folder, name, signal)
    // The reply is shortened for prompts. The saved captions hold every word.
    const captions = await readFile(join(folder, name + '.srt'), 'utf8').catch(() => '')
    return captions
      ? captions.trim().split(/\n\n+/).map(cue => cue.split('\n').slice(2).join(' ')).join(' ')
      : timed.split('\n').map(line => line.replace(/^\[[\d:.]+-[\d:.]+\] /, '')).join(' ')
  } catch (error) {
    signal.throwIfAborted()
    // The shared recognizer words its errors for videos.
    if (error instanceof SpeechError && [503, 504].includes(error.status)) throw error
    if (error instanceof SpeechError && error.status === 422) throw new SpeechError(422, 'This recording could not be read')
    throw new SpeechError(500, 'This recording could not be transcribed')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

// Browsers and phones label the same formats differently, so only the bytes count.
function container(recording: Buffer) {
  if (recording.toString('latin1', 4, 8) === 'ftyp') return '.mp4'
  if (recording.toString('hex', 0, 4) === '1a45dfa3') return '.webm'
  throw new SpeechError(415, 'This recording format is not supported')
}
