// Native build. The web build uses drafts.web.ts; both export pairingDrafts.
import { File, Paths } from 'expo-file-system'
import { Drafts, type Slot } from './draftStore'

let current: Drafts | null = null

const slots = () => ['a', 'b'].map((name): Slot => {
  const file = new File(Paths.document, `glyph-drafts-${name}.json`)
  return {
    read: () => file.exists ? file.textSync() : null,
    write: (text) => file.writeSync(text),
    remove: () => { if (file.exists) file.delete() },
  }
})

/** Text saved under any other pairing is deleted. */
export function openDrafts(pairing: string) {
  current?.close()
  current = null
  try {
    current = new Drafts(pairing, slots())
  } catch {
    // Leave unreadable files alone. They may open next time.
  }
}

/** Throws if the device could not delete the text. */
export function clearDrafts() {
  current?.close()
  current = null
  const [a, b] = slots()
  try { a!.remove() } finally { b!.remove() }
}

/** Drafts for the connected host. In memory only if this device could not save the pairing. */
export const pairingDrafts = () => current ?? new Drafts()
