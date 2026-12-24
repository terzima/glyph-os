import { useEffect, useState } from 'react'
import { Image, View } from 'react-native'
import qrcode from 'qrcode-generator'
import type { GlyphClient } from './connection'
import { Button, Txt } from './ui'

function qr(link: string) {
  const code = qrcode(0, 'M')
  code.addData(link)
  code.make()
  return code.createDataURL(5)
}

export function PhoneAccess({ client }: { client: GlyphClient }) {
  const [status, set] = useState<Awaited<ReturnType<GlyphClient['phones']>>>()
  const [busy, working] = useState(false)
  const [error, report] = useState('')
  const change = async (method: 'GET' | 'POST' | 'DELETE') => {
    working(true)
    report('')
    try { set(await client.phones(method)) }
    catch { report('Check that Tailscale is running, HTTPS is enabled and port 9443 is free. Refresh to check access.') }
    finally { working(false) }
  }
  useEffect(() => { void change('GET') }, [client])
  useEffect(() => {
    if (!status?.expires) return
    const timer = setTimeout(() => void change('GET'), Math.max(0, status.expires - Date.now()))
    return () => clearTimeout(timer)
  }, [status])
  return <View style={{gap: 10}}>
    <Txt weight="600">Phone access · {status ? status.enabled ? 'On' : 'Off' : 'Checking…'}</Txt>
    <Txt size={13} tone="muted">Connect both devices to your private Tailscale network. A paired device has owner access to conversations, files and paid model requests. Keep the Mac awake and Glyph open.</Txt>
    {status?.link && <>
      <Image accessibilityLabel="Private pairing QR code" source={{uri:qr(status.link)}} style={{width:220,height:220,alignSelf:'center'}} />
      <Txt size={13}>Scan with your phone camera or paste this link into the app. One use within two minutes. Keep it private.</Txt>
      <Txt selectable size={12} testID="phone-link">{status.link}</Txt>
    </>}
    {error ? <Txt tone="accent">{error}</Txt> : null}
    <View style={{flexDirection:'row', flexWrap:'wrap', gap:6}}>
      <Button testID="phone-start" disabled={busy} kind="soft" label={status?.enabled ? 'New pairing link' : 'Enable and pair'} onPress={() => change('POST')} />
      <Button disabled={busy} label="Refresh" onPress={() => change('GET')} />
      {status?.enabled || error ? <Button testID="phone-stop" disabled={busy} label="Turn off and revoke all" onPress={() => change('DELETE')} /> : null}
    </View>
    {status?.enabled && <Txt size={13} tone="muted">{status.paired} paired sessions at last check. Quitting Glyph revokes access.</Txt>}
  </View>
}
