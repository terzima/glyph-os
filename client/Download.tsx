import { useState } from 'react'
import { View } from 'react-native'
import type { GlyphClient } from './connection'
import { downloadVideo } from './platform'
import { Button, Txt } from './ui'

type Props = { client: GlyphClient; library: string; name: string; revision: string; compact?: boolean }

export function Download({ client, library, name, revision, compact }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const start = async () => {
    setBusy(true)
    setError('')
    try {
      const url = await client.playback(library, name, revision)
      await downloadVideo(url + '?download=1', name)
    } catch {
      setError('Could not start download. Check the file in Library and reconnect.')
    } finally { setBusy(false) }
  }
  return <View style={{ maxWidth: '100%' }}>
    <Button label={'Download ' + name} testID={(compact ? 'library-download-' : 'download-') + name} disabled={busy} onPress={start}>
      <Txt tone="accent" size={compact ? 16 : 14}>{busy ? '…' : compact ? '↓' : 'Download MP4'}</Txt>
    </Button>
    {error ? <Txt role="alert" size={13}>{error}</Txt> : null}
  </View>
}
