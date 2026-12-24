import { useRef, useState } from 'react'
import { Platform } from 'react-native'
import type { Host } from './connection'

/** Pair codes and access tokens are both 32 random bytes in base64url. */
export const isSecret = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)

export const isTailnetOrigin = (origin: string) =>
  /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?\.[a-z0-9]([a-z0-9-]*[a-z0-9])?\.ts\.net:9443$/.test(origin)

export type PairLink = { origin: string; code: string }

/** Callers must still check that the origin is one they trust. */
export function parsePairLink(text: string): PairLink | null {
  const match = /^(https:\/\/[^/\s?#@\\]+)\/#pair=([^&\s]+)$/i.exec(text.trim())
  return match && isSecret(match[2]) ? { origin: match[1]!.toLowerCase(), code: match[2] } : null
}

/** Shown in the owner's device list. Browsers send no name, so the host never remembers them. */
const deviceName = () => Platform.OS === 'ios' ? (Platform.isPad ? 'iPad' : 'iPhone')
  : Platform.OS === 'android' ? (Platform.constants.Model || 'Android device').slice(0, 40) : undefined

/** The host refused the code, so trying it again cannot work. */
class Refused extends Error {}

async function exchange({ origin, code }: PairLink): Promise<Host> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 10_000)
  try {
    const response = await fetch(origin + '/api/pair', {
      method: 'POST',
      body: JSON.stringify({ code, device: deviceName() }),
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: abort.signal,
    })
    if (response.status === 429) throw new Error('Too many attempts. Wait a minute, then try again.')
    if (response.status >= 400 && response.status < 500 && ![408, 425].includes(response.status)) {
      throw new Refused('That link has expired or was already used. Create a new one on your Mac.')
    }
    const body = response.ok ? await response.json().catch(() => null) as { token?: unknown } | null : null
    if (!isSecret(body?.token)) throw new Error('Glyph didn’t finish connecting. Try again, or create a new link on your Mac.')
    return { baseUrl: origin, token: body.token }
  } catch (error) {
    // Aborts and network failures have platform-specific text that would not help here.
    if (abort.signal.aborted || error instanceof TypeError) {
      throw new Error('Can’t reach Glyph. Check that your Mac is awake and Tailscale is connected on both devices, then try again.')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export function usePairing(save: (host: Host) => Promise<void>, onConnect: (host: Host) => void) {
  const pairing = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** False means the code is spent. True means it worked or can be tried again. */
  async function connect(link: PairLink): Promise<boolean> {
    if (pairing.current) return true
    pairing.current = true
    setBusy(true)
    setError(null)
    try {
      const host = await exchange(link)
      // The code is already spent. If storage fails, this access lasts until the app closes.
      await save(host).catch(() => {})
      onConnect(host)
      return true
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Glyph couldn’t connect. Try again.')
      return !(failure instanceof Refused)
    } finally {
      pairing.current = false
      setBusy(false)
    }
  }

  return { busy, error, setError, connect }
}
