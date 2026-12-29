import type { Host, KeyValueStore } from './connection'

const TOKEN = 'glyph.token'

function takeTokenFromUrl() {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token')
  if (!token) return null
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
  try {
    window.sessionStorage.setItem(TOKEN, token)
  } catch {
    // Private storage can be blocked. The token then lasts until reload.
  }
  return token
}

function savedToken() {
  try {
    return window.sessionStorage.getItem(TOKEN)
  } catch {
    return null
  }
}

export const host: Host | null = window.location.protocol === 'https:' ? null : { baseUrl: '', token: takeTokenFromUrl() ?? savedToken() ?? '' }

// Pasting a fresh link into an open tab only changes the hash, which does not reload by itself.
window.addEventListener('hashchange', () => {
  if (takeTokenFromUrl()) window.location.reload()
})

const memory = new Map<string, string>()
export const store: KeyValueStore = {
  keys() {
    try {
      return [...new Set([...Object.keys(window.localStorage), ...memory.keys()])]
    } catch {
      return [...memory.keys()]
    }
  },
  get(key) {
    try {
      return memory.get(key) ?? window.localStorage.getItem(key)
    } catch {
      return memory.get(key) ?? null
    }
  },
  set(key, value) {
    try {
      window.localStorage.setItem(key, value)
      memory.delete(key)
    } catch {
      memory.set(key, value)
    }
  },
  remove(key) {
    memory.delete(key)
    try {
      window.localStorage.removeItem(key)
    } catch {
      // Nothing was stored.
    }
  },
}

export const newId = () => window.crypto.randomUUID()

export function onForeground(callback: () => void) {
  const visible = () => {
    if (document.visibilityState === 'visible') callback()
  }
  document.addEventListener('visibilitychange', visible)
  window.addEventListener('online', callback)
  return () => {
    document.removeEventListener('visibilitychange', visible)
    window.removeEventListener('online', callback)
  }
}

export function applyTheme(background: string, dark: boolean) {
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  document.body.style.backgroundColor = background
  const style = document.getElementById('glyph-focus') ?? document.head.appendChild(document.createElement('style'))
  style.id = 'glyph-focus'
  style.textContent = `::selection {background: rgba(94,161,255,.38)} :focus-visible {outline-color: ${dark ? '#ffda64' : '#0b47e5'}}`
}

/** Lets the text box grow with its content. The composer frame shows focus instead of an outline. */
export const growingInput: object = { fieldSizing: 'content', outlineStyle: 'none' }

export async function downloadVideo(url: string, name: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
}
