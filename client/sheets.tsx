import { useState, useEffect } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import { canConsult, viaPaseo, models, validModelId, modelId, type Message, type Catalog, liveModels, providers, providerFor, type Accounts, type Agent, type ProviderId, type Model } from '../contracts'
import type { GlyphClient } from './connection'
import { host } from './platform'
import { PhoneAccess } from './PhoneAccess'
import { ImportAgent } from './ImportAgent'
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

function Connections({ client, onPick, model, consult }: { client: GlyphClient; onPick?(model: Model): void; model?: Model; consult?: boolean }) {
  const colors = useColors()
  const [catalog, setCatalog] = useState<Catalog>()
  const [expanded, setExpanded] = useState<ProviderId | undefined>(model && providerFor(model))
  const [custom, setCustom] = useState('')
  const [accounts, setAccounts] = useState<Accounts>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  async function refresh() {
    setBusy(true)
    setNotice('')
    if (onPick) void client.catalog().then(setCatalog, () => setCatalog(undefined))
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
    {providers.filter(id => !consult || canConsult(liveModels[id])).map(id => {
      const status = accounts?.[id]
      const name = liveModels[id]
      const detail = status === 'missing' ? 'Install ' + (id === 'google' ? 'agy' : id) + ' on the Mac'
        : status === 'unsupported' ? (id === 'google' ? 'Check account quota and hooks' : 'Subscription unavailable')
        : status === 'disabled' ? 'Mac app only' : status === 'signed-out' ? 'Signed out'
        : status === 'connected' ? 'Connected' : 'Checking…'
      if (status === 'connected' && onPick) {
        const current = model && providerFor(model) === id ? modelId(model) : undefined
        return <View key={id} style={{ gap: 4 }}>
          <Button label={name} kind="soft" testID={'models-' + id} onPress={() => {
            setExpanded(expanded === id ? undefined : id)
            setCustom('')
          }}>
            <Txt weight="600" style={{ flex: 1 }}>{name}</Txt>
            <Txt tone="muted" size={13}>{current ?? 'Models'} {expanded === id ? '▴' : '▾'}</Txt>
          </Button>
          {expanded === id ? <View role="radiogroup" aria-label={name}>
            <Choice label="Provider default" selected={model === name} testID={'choose-' + id} onPress={() => onPick(name)} />
            {catalog?.[id].map(slug => <Choice key={slug} label={slug} selected={slug === current}
              detail={slug.includes('fable') ? 'May cost extra' : undefined}
              testID={'choose-' + slug} onPress={() => onPick(`${id}/${slug}`)} />)}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <TextInput testID="custom-model" aria-label="Model ID" placeholder="Other model ID" placeholderTextColor={colors.muted}
                autoCapitalize="none" autoCorrect={false} value={custom} onChangeText={setCustom}
                style={{ flex: 1, padding: 12, color: colors.ink, backgroundColor: colors.base, borderRadius: 10 }} />
              <Button label="Use ID" testID="use-custom" disabled={!validModelId(custom.trim())} onPress={() => onPick(`${id}/${custom.trim()}`)} />
            </View>
            {id === 'google' ? <Txt tone="muted" size={13}>Use a model ID from agy models.</Txt> : null}
          </View> : null}
        </View>
      }
      return <View key={id} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingLeft: 12 }}>
        <View style={{ flex: 1 }}><Txt weight="500">{name}</Txt><Txt size={13} tone="muted">{detail}</Txt></View>
        {!host && status === 'signed-out' ? <Txt size={12}>Sign in on the Mac</Txt> : host && (status === 'signed-out' || status === 'unsupported')
          ? <Button label="Sign in" kind="soft" testID={'login-' + id} disabled={busy} onPress={() => login(id)} /> : null}
      </View>
    })}
    {notice ? <Txt role="status">{notice}</Txt> : null}
    <Txt size={13} tone="muted">Live requests use your Mac CLI account. Available models depend on your plan.</Txt>
  </View>
}

/** With preference set, this picks an agent’s saved model. Consultations only support direct Claude and Codex. */
export function ModelSheet({ client, model, onPick, messages = [], title = 'Model & usage', preference, ...sheet }: SheetProps & {
  client: GlyphClient; model?: Model; onPick(model: Model): void; messages?: Message[]; title?: string; preference?: 'default' | 'consult'
}) {
  const consult = preference === 'consult'
  const routed = !consult && model !== undefined && viaPaseo(model)
  const [paseo, setPaseo] = useState(routed)
  const [available, setAvailable] = useState<boolean>()
  const [provider, setProvider] = useState<'claude' | 'codex'>(model && providerFor(model) === 'claude' ? 'claude' : 'codex')
  const [slug, setSlug] = useState((model && modelId(model)) ?? '')
  const colors = useColors()
  useEffect(() => { void client.paseoReady().then(setAvailable, () => setAvailable(false)) }, [client])
  const turns = messages.filter(m => m.role === 'assistant' && providerFor(m.model) && m.status === 'completed')
  const measured = turns.filter(m => m.result?.inputTokens != null && m.result.outputTokens != null)
  const tokens = measured.reduce((n, m) => n + m.result!.inputTokens! + m.result!.outputTokens!, 0)
  const priced = turns.filter(m => m.result?.apiUsd != null)
  const estimate = priced.reduce((n, m) => n + m.result!.apiUsd!, 0)
  return (
    <Sheet title={title} tall testID="model-sheet" {...sheet}>
      {preference ? <Txt size={13} tone="muted">Choosing a model sends nothing. Save the profile to keep it.</Txt> : null}
      {turns.length ? <View testID="usage" style={{ gap: 5 }}>
        <Txt weight="600">This conversation · {turns.length} live replies</Txt>
        <Txt>{measured.length ? tokens.toLocaleString() + ' tokens' : 'Tokens unknown'} · {priced.length ? '$' + estimate.toFixed(4) : 'Unknown'} API equivalent</Txt>
        <Txt size={12} tone="muted">Token counts for {measured.length}/{turns.length} replies. Estimated API prices for {priced.length}/{turns.length}. Estimates use reported costs or standard rates for the requested Codex model when the serving model is unknown. Subscription charges may differ.</Txt>
      </View> : null}
      {!consult && (available || paseo || routed) ? <View style={{ gap: 8 }}>
        <Txt weight="600">{preference ? 'Run through' : 'Run this conversation through'}</Txt>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <Button testID="engine-direct" label="Direct" kind={paseo ? 'soft' : 'primary'} onPress={() => setPaseo(false)} />
          <Button testID="engine-paseo" label="Paseo" disabled={!available} kind={paseo ? 'primary' : 'soft'} onPress={() => setPaseo(true)} />
        </View>
        <Txt size={13} tone="muted">Choose a model below to apply. History stays within the selected connection by default.</Txt>
      </View> : null}
      {paseo ? <View style={{ gap: 9 }}>
        <Txt tone="accent">{available ? 'Paseo uses its own account settings, may incur charges and keeps a copy of each request. Use a trusted local server.' : 'Paseo unavailable. Check the local service or choose a Direct model.'}</Txt>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {(['codex','claude'] as const).map(id => <Button key={id} label={liveModels[id]} testID={'paseo-' + id}
            kind={provider === id ? 'primary' : 'soft'} onPress={() => { if (provider !== id) setSlug(''); setProvider(id) }} />)}
        </View>
        <TextInput testID="paseo-model" aria-label="Paseo model ID" placeholder="Exact model ID" placeholderTextColor={colors.muted}
          autoCapitalize="none" autoCorrect={false} value={slug} onChangeText={setSlug}
          style={{ padding: 12, color: colors.ink, backgroundColor: colors.base, borderRadius: 10 }} />
        <Button label="Use through Paseo" testID="apply-paseo" kind="primary" disabled={!available || !validModelId(slug.trim())}
          onPress={() => onPick(`paseo/${provider}/${slug.trim()}`)} />
      </View> : <Connections client={client} model={model} onPick={onPick} consult={consult} />}
      {consult ? null : <>
      <Txt weight="600">Offline demo</Txt>
      <View role="radiogroup" aria-label="Model" style={{ gap: 2 }}>
        {models.filter(name => !providerFor(name)).map((name, index) => <Choice key={name} label={name} detail="simulated" selected={name === model} testID={`model-${index}`} onPress={() => onPick(name)} />)}
      </View>
      <Txt size={13} tone="muted">Demo replies stay on this Mac.</Txt>
      </>}
    </Sheet>
  )
}

export function SettingsSheet({ disconnect, brand, onBrand, onCreated, client, theme, agents, onTheme, onAvatar, ...sheet }: SheetProps & {
  disconnect?: () => void; brand: string; onBrand(name: string): void; onCreated(threadId: string): void
  client: GlyphClient; theme: ThemeName; agents: Agent[]; onTheme(theme: ThemeName): void; onAvatar(agentId: string): void
}) {
  const colors = useColors()
  const [importing, setImporting] = useState(false)
  const [title, setTitle] = useState(brand)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [role, setRole] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const field = { padding: 12, borderRadius: 10, color: colors.ink, backgroundColor: colors.base }
  const add = async () => {
    setBusy(true)
    setError('')
    try {
      const result = await client.submit({ type: 'addAgent', name: name.trim(), role: role.trim() })
      if (result.threadId) onCreated(result.threadId)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add this agent.') }
    finally { setBusy(false) }
  }
  if (importing) return <Sheet title="Import agent" testID="import-sheet" tall {...sheet} onClose={() => { if (!busy) setImporting(false) }}>
    <Txt size={13} tone="muted">Creates a local copy. Library tools start off. Only import trusted instructions. Provider software may have its own file access.</Txt>
    <ImportAgent onCancel={() => setImporting(false)} onImport={async data => {
      setBusy(true)
      try {
        const result = await client.submit({ ...data, type: 'importAgent' })
        if (result.threadId) onCreated(result.threadId)
      } finally { setBusy(false) }
    }} />
  </Sheet>
  return (
    <Sheet title="Settings" testID="settings-sheet" tall {...sheet}>
      {disconnect ? <Button label="Disconnect this device" testID="phone-disconnect" onPress={disconnect} /> : <PhoneAccess client={client} />}
      <Txt weight="600">Workspace name on this device</Txt>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <TextInput style={[field,{flex:1}]} aria-label="Workspace name" testID="brand" value={title} maxLength={40} onChangeText={setTitle} />
        <Button label="Apply" testID="apply-brand" disabled={!title.trim() || title.trim() === brand} onPress={() => onBrand(title.trim())} />
      </View>
      <View role="radiogroup" aria-label="Appearance" style={{ gap: 2 }}>
        <Choice label="Dark" selected={theme === 'dark'} testID="theme-dark" onPress={() => onTheme('dark')} />
        <Choice label="Light" selected={theme === 'light'} testID="theme-light" onPress={() => onTheme('light')} />
      </View>
      <View style={{ gap: 2 }}>
        <Txt role="heading" size={12} weight="600" tone="muted" style={{ paddingHorizontal: 12, marginBottom: 4 }}>Agents</Txt>
        <Button label={adding ? 'Cancel new agent' : 'Add agent'} testID="add-agent" kind="soft" disabled={busy} onPress={() => setAdding(!adding)} />
        {!adding && <Button label="Import agent folder" testID="import-open" disabled={busy} onPress={() => setImporting(true)} />}
        {adding ? <View style={{ gap: 8 }}>
          <TextInput testID="new-agent-name" aria-label="Agent name" placeholder="Name" placeholderTextColor={colors.muted} style={field} value={name} onChangeText={setName} maxLength={60} />
          <TextInput testID="new-agent-role" aria-label="Agent role" placeholder="Role" placeholderTextColor={colors.muted} style={field} value={role} onChangeText={setRole} maxLength={100} />
          <Txt size={13} tone="muted">Creates a local profile and conversation. Customize instructions and enable Library tools next.</Txt>
          {error ? <Txt role="alert" tone="accent">{error}</Txt> : null}
          <Button label="Create agent" testID="create-agent" kind="primary" disabled={busy || !name.trim() || !role.trim()} onPress={add} />
        </View> : null}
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
