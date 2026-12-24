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

const when = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function PhoneAccess({ client }: { client: GlyphClient }) {
  const [status, set] = useState<Awaited<ReturnType<GlyphClient['phones']>>>()
  const [busy, working] = useState(false)
  const [error, report] = useState('')
  const change = async (...request: Parameters<GlyphClient['phones']>) => {
    working(true)
    report('')
    try { set(await client.phones(...request)) }
    catch {
      report(request[0] === 'DELETE' ? 'Glyph couldn’t confirm this was saved. Check the list and revoke again before quitting Glyph.'
        : 'Check that Tailscale is running, HTTPS is enabled and port 9443 is free. Refresh to check access.')
      if (request[0] === 'DELETE') await client.phones('GET').then(set, () => {})
    }
    finally { working(false) }
  }
  const devices = status?.devices ?? []
  const remembered = devices.some(device => device.remembered && !device.blocked)
  useEffect(() => { void change('GET') }, [client])
  useEffect(() => {
    if (!status?.expires) return
    const timer = setTimeout(() => void change('GET'), Math.max(0, status.expires - Date.now()))
    return () => clearTimeout(timer)
  }, [status])
  return <View style={{gap: 10}}>
    <Txt weight="600">Phone access · {status ? status.enabled ? 'On' : remembered ? 'Retrying' : 'Off' : 'Checking…'}</Txt>
    <Txt size={13} tone="muted">Connect both devices to your private Tailscale network. A paired device has owner access to conversations, files and paid model requests. Keep the Mac awake and Glyph open.</Txt>
    {status?.link && <>
      <Image accessibilityLabel="Private pairing QR code" source={{uri:qr(status.link)}} style={{width:220,height:220,alignSelf:'center'}} />
      <Txt size={13}>Scan with your phone camera or paste this link into the app. One use within two minutes. Keep it private.</Txt>
      {status.remember && <Txt size={13} testID="phone-remember-note">Paste this link into the installed Glyph app to remember that device. A browser gets temporary access only.</Txt>}
      <Txt selectable size={12} testID="phone-link">{status.link}</Txt>
    </>}
    {status?.unreadable && <Txt tone="accent" testID="phone-unreadable">Saved devices can’t be read, so none of them can connect. Turn off and revoke all to start again.</Txt>}
    {error ? <Txt tone="accent">{error}</Txt> : null}
    <View style={{flexDirection:'row', flexWrap:'wrap', gap:6}}>
      <Button testID="phone-start" disabled={busy} kind="soft" label={status?.enabled ? 'New pairing link' : 'Enable and pair'} onPress={() => change('POST')} />
      {status && !status.unreadable && <Button testID="phone-remember" disabled={busy} label="Pair and remember" onPress={() => change('POST', { remember: true })} />}
      {status && !status.enabled && remembered && <Button testID="phone-resume" disabled={busy} label="Turn on" onPress={() => change('POST', { resume: true })} />}
      <Button disabled={busy} label="Refresh" onPress={() => change('GET')} />
      {status?.enabled || status?.unreadable || devices.length || error ? <Button testID="phone-stop" disabled={busy} label="Turn off and revoke all" onPress={() => change('DELETE')} /> : null}
    </View>
    <Txt size={13} tone="muted">Pair and remember keeps owner access for an installed app after Glyph restarts, until you revoke it. While any device is remembered, Glyph turns phone access on each time it opens.</Txt>
    {devices.map(device => <View key={device.id} testID={'phone-device-' + device.id} style={{flexDirection:'row', alignItems:'center', gap:10}}>
      <View style={{flex:1}}>
        <Txt weight="500">{device.name}</Txt>
        <Txt size={13} tone={device.blocked ? 'accent' : 'muted'}>{device.blocked ? 'Blocked, but not saved yet. Revoke again before quitting Glyph.'
          : `${device.remembered ? 'Remembered' : 'Temporary'} · Paired ${when(device.paired)} · ${device.seen ? 'Last active ' + when(device.seen) : 'Not active since Glyph opened'}`}</Txt>
      </View>
      <Button testID={'phone-revoke-' + device.id} disabled={busy} label={`Revoke ${device.name}, paired ${when(device.paired)}`} onPress={() => change('DELETE', { id: device.id })}><Txt>Revoke</Txt></Button>
    </View>)}
    {status?.enabled && <Txt size={13} tone="muted">{status.paired} paired sessions at last check. Quitting Glyph {remembered ? 'ends temporary sessions. Remembered devices can reconnect when it opens again.' : 'revokes access.'}</Txt>}
  </View>
}
