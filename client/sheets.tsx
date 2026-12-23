import { useState, useEffect } from 'react'
import { Pressable, View } from 'react-native'
import { models, liveModels, providers, providerFor, type Accounts, type Agent, type ProviderId, type Model } from '../contracts'
import type { GlyphClient } from './connection'
import { Avatar, Button, Sheet, Txt, useColors, type ThemeName } from './ui'

type SheetProps = { narrow: boolean; onClose(): void }

function Choice({ label, detail, selected, testID, onPress }: { label: string; detail?: string; selected: boolean; testID: string; onPress(): void }) {
  const colors = useColors()
  return (
    <Pressable role="radio" aria-checked={selected} aria-label={label} testID={testID} onPress={onPress}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 12, borderRadius: 12, backgroundColor: selected ? colors.soft : 'transparent' }}>
      <View style={{ width: 18, height: 18, borderRadius: 9, borderWidth: selected ? 5 : 1.5, borderColor: selected ? colors.accent : colors.muted }} />
      <Txt weight="500" style={{ flex: 1 }}>{label}</Txt>
      {detail ? <Txt size={12.5} tone="muted">{detail}</Txt> : null}
    </Pressable>
  )
}

function Connections({ client, onPick, model }: { client: GlyphClient; onPick?(model: Model): void; model?: Model }) {
  const [accounts, setAccounts] = useState<Accounts>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  async function refresh() {
    setBusy(true)
    setNotice('')
    try { setAccounts(await client.accounts()) }
    catch { setNotice('Unable to check accounts. Try refreshing.') }
    finally { setBusy(false) }
  }
  useEffect(() => { void refresh() }, [client])
  async function login(id: ProviderId) {
    setBusy(true)
    try {
      await client.login(id)
      setNotice('Finish signing in with the provider in Terminal, then refresh here.')
    } catch { setNotice('Could not start sign-in. Check the CLI installation.') }
    finally { setBusy(false) }
  }
  return <View style={{ gap: 6 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <Txt weight="600">Connections</Txt>
      <Button label={busy ? 'Checking…' : 'Refresh'} disabled={busy} onPress={refresh} testID="refresh-accounts" />
    </View>
    {providers.map(id => {
      const status = accounts?.[id]
      const name = liveModels[id]
      const detail = status === 'missing' ? 'Install ' + (id === 'google' ? 'agy' : id) + ' on the Mac'
        : status === 'unsupported' ? (id === 'google' ? 'Check account quota and hooks' : 'Subscription unavailable')
        : status === 'disabled' ? 'Mac app only' : status === 'signed-out' ? 'Signed out'
        : status === 'connected' ? 'Connected' : 'Checking…'
      if (status === 'connected' && onPick) return <Choice key={id} label={name} detail="Live" selected={model === name}
        testID={'choose-' + id} onPress={() => onPick(name)} />
      return <View key={id} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingLeft: 12 }}>
        <View style={{ flex: 1 }}><Txt weight="500">{name}</Txt><Txt size={13} tone="muted">{detail}</Txt></View>
        {status === 'signed-out' || status === 'unsupported'
          ? <Button label="Sign in" kind="soft" testID={'login-' + id} disabled={busy} onPress={() => login(id)} /> : null}
      </View>
    })}
    {notice ? <Txt role="status">{notice}</Txt> : null}
    <Txt size={13} tone="muted">Uses the provider’s own Mac CLI and default model. Live requests use your account limits. Google is optional. Use a personal account with Antigravity CLI.</Txt>
  </View>
}

export function ModelSheet({ client, model, onPick, ...sheet }: SheetProps & { client: GlyphClient; model: Model; onPick(model: Model): void }) {
  return (
    <Sheet title="Model" testID="model-sheet" {...sheet}>
      <Connections client={client} model={model} onPick={onPick} />
      <Txt weight="600">Offline demo</Txt>
      <View role="radiogroup" aria-label="Model" style={{ gap: 2 }}>
        {models.filter(name => !providerFor(name)).map((name, index) => <Choice key={name} label={name} detail="simulated" selected={name === model} testID={`model-${index}`} onPress={() => onPick(name)} />)}
      </View>
      <Txt size={13} tone="muted">Demo replies stay on this Mac.</Txt>
    </Sheet>
  )
}

export function SettingsSheet({ client, theme, agents, onTheme, onAvatar, ...sheet }: SheetProps & {
  client: GlyphClient; theme: ThemeName; agents: Agent[]; onTheme(theme: ThemeName): void; onAvatar(agentId: string): void
}) {
  return (
    <Sheet title="Settings" testID="settings-sheet" {...sheet}>
      <View role="radiogroup" aria-label="Appearance" style={{ gap: 2 }}>
        <Choice label="Dark" selected={theme === 'dark'} testID="theme-dark" onPress={() => onTheme('dark')} />
        <Choice label="Light" selected={theme === 'light'} testID="theme-light" onPress={() => onTheme('light')} />
      </View>
      <View style={{ gap: 2 }}>
        <Txt role="heading" size={12} weight="600" tone="muted" style={{ paddingHorizontal: 12, marginBottom: 4 }}>Agents</Txt>
        {agents.map((agent, index) => (
          <Button key={agent.id} label={`Edit ${agent.name}`} testID={`edit-avatar-${agent.id}`} onPress={() => onAvatar(agent.id)} style={{ justifyContent: 'flex-start', gap: 12, minHeight: 54 }}>
            <Avatar emoji={agent.avatar} index={index} size={34} />
            <Txt weight="500" style={{ flex: 1 }}>{agent.name}</Txt>
            <Txt size={13} tone="muted">Edit</Txt>
          </Button>
        ))}
      </View>
      <Connections client={client} />
    </Sheet>
  )
}
