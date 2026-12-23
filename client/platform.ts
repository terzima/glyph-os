// Native build. The web build uses platform.web.ts; both export the same names.
import { AppState } from 'react-native'
import type { Host, KeyValueStore } from './connection'

/** Phones have no authenticated route to a host yet, so the app says so instead of guessing an address. */
export const host: Host | null = null

// Memory only. Add device storage together with a real phone connection.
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
