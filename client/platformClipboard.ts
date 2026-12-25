// Separate from platform.ts so pairing and drafts load without the native clipboard module.
import { setStringAsync } from 'expo-clipboard'

/** Rejects when the device did not accept the text. */
export async function copyText(text: string) {
  if (!await setStringAsync(text)) throw Error('Copy failed')
}
