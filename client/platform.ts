// Native build. The web build uses platform.web.ts; both export the same names.
import { AppState, Linking } from 'react-native'
import type { Host, KeyValueStore } from './connection'

export const host: Host | null = null

// Drafts and pending actions never move between paired hosts.
const memory = new Map<string, string>()
export const store: KeyValueStore = {
  keys: () => [...memory.keys()],
  get: (key) => memory.get(key) ?? null,
  set: (key, value) => void memory.set(key, value),
  remove: (key) => void memory.delete(key),
}

export const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`

export function onForeground(callback: () => void) {
  const subscription = AppState.addEventListener('change', (state) => {
    if (state === 'active') callback()
  })
  return () => subscription.remove()
}

export function applyTheme(_background: string, _dark: boolean) {}

export const growingInput: object = {}

export async function downloadVideo(url: string, _name: string) {
  await Linking.openURL(url)
}
