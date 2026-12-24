import { NEW_CHAT, type Entry, type KeyValueStore } from './connection'

/** Text an earlier run never saw the host confirm. `sent` means the host may already have the message. */
export type Recovered = { key: string; text: string; sent: boolean }
export type Slot = { read(): string | null; write(text: string): void; remove(): void }
type Saved = { pairing: string; version: number; items: Recovered[]; scripts?: Record<string, string> }

function parse(text: string | null): Saved | null {
  try {
    const saved = JSON.parse(text ?? 'null') as Saved | null
    return saved && typeof saved.version === 'number' && Array.isArray(saved.items) ? saved : null
  } catch {
    return null
  }
}

function unsynced(key: string, value: string): Recovered | null {
  if (key.startsWith('glyph.draft.')) return { key: key.slice('glyph.draft.'.length), text: value, sent: false }
  if (!key.startsWith('glyph.outbox.')) return null
  const { command, followUp } = JSON.parse(value) as Entry
  if (command.type === 'send') return { key: command.threadId, text: command.text, sent: true }
  return followUp ? { key: NEW_CHAT, text: followUp.text, sent: true } : null
}

/**
 * Saves unsynced text for one pairing. Recovered text is listed apart from `store`, because GlyphClient
 * delivers whatever its store holds at launch, which could resend a message or replace a newer host draft.
 */
export class Drafts {
  private data = new Map<string, string>()
  private recovered: Recovered[] = []
  private listeners = new Set<() => void>()
  private pairing: string
  // Writing a file is not atomic, so each save goes to the older slot and leaves the latest good copy alone.
  private slots: Slot[]
  private next = 0
  private version = 0
  private written = '[[],{}]'

  /** Without slots, text lasts until the app closes. Throws if a slot exists but cannot be read. */
  constructor(pairing = '', slots: Slot[] = []) {
    this.pairing = pairing
    this.slots = slots
    const saved = slots.map((slot) => parse(slot.read()))
    if (saved.some((copy) => copy && copy.pairing !== pairing)) {
      slots.forEach((slot) => slot.remove())
      return
    }
    saved.forEach((copy, index) => {
      if (!copy || copy.version <= this.version) return
      this.version = copy.version
      this.next = 1 - index
      this.recovered = copy.items
      for (const [key, text] of Object.entries(copy.scripts ?? {})) {
        if (key.startsWith('glyph.script.') && typeof text === 'string') this.data.set(key, text)
      }
      this.written = JSON.stringify([copy.items, copy.scripts ?? {}])
    })
  }

  store: KeyValueStore = {
    keys: () => [...this.data.keys()],
    get: (key) => this.data.get(key) ?? null,
    set: (key, value) => { this.data.set(key, value); this.save() },
    remove: (key) => { this.data.delete(key); this.save() },
  }

  list = () => this.recovered

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /** Call once the text is back in a composer or the owner discarded it. */
  resolve(item: Recovered) {
    this.recovered = this.recovered.filter((other) => other !== item)
    this.save()
    this.listeners.forEach((listener) => listener())
  }

  /** A client that is still finishing a request must not write again after its pairing is forgotten. */
  close() {
    this.slots = []
  }

  private save() {
    const slot = this.slots[this.next]
    if (!slot) return
    const current = [...this.data].flatMap(([key, value]) => unsynced(key, value) ?? [])
    const items = [...this.recovered, ...current].filter(({ text }) => text.trim())
    const scripts = Object.fromEntries([...this.data].filter(([key]) => key.startsWith('glyph.script.')))
    const text = JSON.stringify([items, scripts])
    if (text === this.written) return
    try {
      slot.write(JSON.stringify({ pairing: this.pairing, version: this.version + 1, items, scripts } satisfies Saved))
      this.version++
      this.next = 1 - this.next
      this.written = text
    } catch {
      // Storage can be full. Typing continues, and the next change tries this slot again.
    }
  }
}

/** Adds recovered text to a draft without replacing anything already there. */
export const joinDraft = (draft: string, text: string) =>
  draft.includes(text) ? draft : draft.trim() ? `${draft}\n\n${text}` : text
