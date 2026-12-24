// Native build. The web build uses Pair.web.tsx; both export the same names.
import * as SecureStore from 'expo-secure-store'
import { useState } from 'react'
import { ScrollView, TextInput } from 'react-native'
import type { Host } from './connection'
import { isSecret, isTailnetOrigin, parsePairLink, usePairing } from './pairing'
import { Button, Logo, Txt, useColors } from './ui'

const KEY = 'glyph.host'

export async function restore(): Promise<Host | null> {
  try {
    const saved = JSON.parse(await SecureStore.getItemAsync(KEY) ?? 'null') as Partial<Host> | null
    return saved && typeof saved.baseUrl === 'string' && isTailnetOrigin(saved.baseUrl) && isSecret(saved.token)
      ? { baseUrl: saved.baseUrl, token: saved.token } : null
  } catch {
    return null
  }
}

/** Rejects if the device could not remove the saved access. */
export async function forget(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY)
}

const save = (host: Host) => SecureStore.setItemAsync(KEY, JSON.stringify(host), {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
})

export function Pair({ onConnect }: { onConnect(host: Host): void }) {
  const colors = useColors()
  const { busy, error, setError, connect } = usePairing(save, onConnect)
  const [text, setText] = useState('')

  async function submit() {
    if (busy) return
    const link = parsePairLink(text)
    if (!link || !isTailnetOrigin(link.origin)) {
      return setError('Paste the full pairing link from Glyph on your Mac. It starts with https:// and includes .ts.net:9443.')
    }
    if (!await connect(link)) setText('')
  }

  return (
    <ScrollView testID="pair" keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
      contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', width: '100%', maxWidth: 440, alignSelf: 'center', padding: 28, gap: 14 }}>
      <Logo size={56} />
      <Txt role="heading" size={20} weight="600">Connect to your Mac</Txt>
      <Txt tone="muted">Create a pairing link in Glyph on your Mac, then paste it here. Tailscale must be connected on both devices.</Txt>
      <TextInput testID="pair-link" aria-label="Pairing link" placeholder="https://…ts.net:9443/#pair=…" placeholderTextColor={colors.muted}
        autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} keyboardType="url" returnKeyType="go"
        value={text} onChangeText={(value) => { setText(value); setError(null) }} onSubmitEditing={submit}
        style={{ padding: 12, color: colors.ink, backgroundColor: colors.panel, borderRadius: 10 }} />
      <Txt size={13} tone="muted">This gives this device full owner access to Glyph on your Mac.</Txt>
      {error ? <Txt role="alert" aria-live="assertive" testID="pair-error" tone="accent">{error}</Txt> : null}
      <Button label={busy ? 'Connecting…' : 'Connect'} testID="pair-connect" kind="primary" disabled={!text.trim()} onPress={submit} />
    </ScrollView>
  )
}
