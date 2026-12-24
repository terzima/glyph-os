import { useEffect, useState } from 'react'
import { ScrollView, TextInput } from 'react-native'
import type { Host } from './connection'
import { isSecret, parsePairLink, usePairing } from './pairing'
import { Button, Logo, Txt, useColors } from './ui'

const KEY = 'glyph.pair.token'
const INCOMPLETE = 'That pairing link is incomplete. Copy the full link from Glyph on your Mac.'

// Taken on load, before anything renders, so the code does not stay in the address bar or history.
let linked: string | null = null
function takeCodeFromUrl() {
  const code = new URLSearchParams(window.location.hash.slice(1)).get('pair')
  if (code === null) return
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
  linked = code
}
takeCodeFromUrl()
// Pasting a fresh link into an open tab only changes the hash.
window.addEventListener('hashchange', takeCodeFromUrl)

export async function restore(): Promise<Host | null> {
  try {
    const token = window.sessionStorage.getItem(KEY)
    return window.location.protocol === 'https:' && isSecret(token) ? { baseUrl: window.location.origin, token } : null
  } catch {
    return null
  }
}

export async function forget(): Promise<void> {
  // Glyph Remote on Mac holds the saved access. It clears that and replaces this window.
  if ('__GLYPH_REMOTE__' in window) window.location.assign('glyph-remote:forget')
  try {
    window.sessionStorage.removeItem(KEY)
  } catch {
    // Storage is blocked, so nothing was saved.
  }
}

const save = async (host: Host) => window.sessionStorage.setItem(KEY, host.token)

export function Pair({ onConnect }: { onConnect(host: Host): void }) {
  const colors = useColors()
  const { busy, error, setError, connect } = usePairing(save, onConnect)
  const [code, setCode] = useState<string | null>(null)
  const [text, setText] = useState('')

  useEffect(() => {
    const showLinked = () => {
      if (linked === null) return
      const valid = isSecret(linked)
      setCode(valid ? linked : null)
      setError(valid ? null : INCOMPLETE)
      linked = null
    }
    showLinked()
    // The module's listener was added first, so it has already taken the code.
    window.addEventListener('hashchange', showLinked)
    return () => window.removeEventListener('hashchange', showLinked)
  }, [])

  async function submit() {
    if (busy) return
    const { origin } = window.location
    const link = code ? { origin, code } : parsePairLink(text)
    if (!link) return setError(INCOMPLETE)
    if (link.origin !== origin) return setError('That link is for a different address. Open it directly in your browser.')
    if (!await connect(link)) {
      setCode((now) => (now === link.code ? null : now))
      setText('')
    }
  }

  return (
    <ScrollView testID="pair" contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', width: '100%', maxWidth: 440, alignSelf: 'center', padding: 28, gap: 14 }}>
      <Logo size={56} />
      <Txt role="heading" size={20} weight="600">Connect to your Mac</Txt>
      <Txt tone="muted">{code ? `Your pairing link for ${window.location.host} is ready.` : 'Create a pairing link in Glyph on your Mac, then paste it here.'}</Txt>
      {code ? null : (
        <TextInput testID="pair-link" aria-label="Pairing link" placeholder="https://…/#pair=…" placeholderTextColor={colors.muted}
          autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false}
          value={text} onChangeText={(value) => { setText(value); setError(null) }} onSubmitEditing={submit} blurOnSubmit={false}
          style={{ padding: 12, color: colors.ink, backgroundColor: colors.panel, borderRadius: 10 }} />
      )}
      <Txt size={13} tone="muted">This gives this browser tab full owner access to Glyph on your Mac.</Txt>
      {error ? <Txt role="alert" testID="pair-error" tone="accent">{error}</Txt> : null}
      <Button label={busy ? 'Connecting…' : 'Connect'} testID="pair-connect" kind="primary" disabled={!code && !text.trim()} onPress={submit} />
    </ScrollView>
  )
}
