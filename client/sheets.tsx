import { useMemo, useState, useEffect, useRef } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import { canConsult, viaPaseo, models, validModelId, modelId, type Message, type Catalog, liveModels, providers, providerFor, type Accounts, type Agent, type ProviderId, type Model } from '../contracts'
import type { GlyphClient } from './connection'
import { host } from './platform'
import { PhoneAccess } from './PhoneAccess'
import { ImportAgent } from './ImportAgent'
import { Avatar, Button, Sheet, Txt, useColors, type ThemeName } from './ui'
import { LinkRow, PermissionRows, Section, SectionTabs } from './SettingsParts'
import { UsageTotals } from './UsagePanel'
import { reportUsage } from './usageTotals'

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
      {onPick ? <Txt weight="600">Connections</Txt> : <Txt size={13} tone="muted">Accounts on your Mac</Txt>}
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

type PaseoProviders = Awaited<ReturnType<GlyphClient['paseoStatus']>>['providers']
type PaseoStatus = 'checking' | 'ready' | 'starting' | 'unavailable' | 'unknown'

function EngineOption({ label, detail, selected, current, testID, onPress }: { label: string; detail: string; selected: boolean; current: boolean; testID: string; onPress(): void }) {
  const colors = useColors()
  return (
    <Pressable role="radio" aria-checked={selected} aria-label={`${label}. ${detail}${current ? '. In use' : ''}`} testID={testID} onPress={onPress}
      style={{ flex: 1, minWidth: 0, minHeight: 64, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 12, borderWidth: 1.5, borderColor: selected ? colors.accent : colors.line, backgroundColor: selected ? colors.soft : 'transparent' }}>
      <Txt weight="600">{label}{current ? <Txt size={12.5} tone="accent"> · In use</Txt> : null}</Txt>
      <Txt size={12.5} tone="muted">{detail}</Txt>
    </Pressable>
  )
}

function PaseoModels({ client, model, status, providers, onRetry, onPick }: { client: GlyphClient; model?: Model; status: PaseoStatus; providers: PaseoProviders; onRetry(): void; onPick(model: Model): void }) {
  const colors = useColors()
  const saved = model && providerFor(model)
  const start = saved === 'claude' ? 'claude' : 'codex'
  const [provider, setProvider] = useState<'claude' | 'codex'>(start)
  // Kept per provider so looking at the other one does not lose a typed ID.
  const [slugs, setSlugs] = useState({ codex: '', claude: '', ...(model && saved === start ? { [start]: modelId(model) ?? '' } : {}) })
  const [catalog, setCatalog] = useState<Catalog>()
  const [failed, setFailed] = useState(false)
  const load = () => {
    setFailed(false)
    void client.catalog().then(setCatalog, () => setFailed(true))
  }
  useEffect(load, [client])
  const slug = slugs[provider].trim()
  const listed = providers?.[provider]
  const discovered = Boolean(listed?.models.length)
  const suggestions = listed?.models.length ? listed.models : catalog?.[provider] ?? []
  const name = provider === 'codex' ? 'Codex' : 'Claude'
  const problem = status !== 'ready' || discovered ? '' : {
    ready: `Paseo listed no usable ${name} models. `, loading: `Paseo is still looking up ${name} models. Check again in a moment. `,
    error: `Paseo couldn’t list ${name} models. `, unavailable: `Paseo can’t find ${name} on your Mac. `,
    disabled: `${name} is turned off in Paseo. `, unknown: 'Couldn’t get models from Paseo. ',
  }[listed?.state ?? 'unknown']
  const choose = (value: string) => setSlugs(now => ({ ...now, [provider]: value }))
  const routed = model !== undefined && viaPaseo(model)
  return <View style={{ gap: 10 }}>
    <View testID="paseo-status" style={{ gap: 6, padding: 12, borderRadius: 12, backgroundColor: colors.soft }}>
      <View role="status" aria-live="polite" style={{ gap: 6 }}>
        <Txt weight="600">{{ checking: 'Checking Paseo…', ready: 'Paseo is running', starting: 'Paseo is installed but hasn’t connected', unavailable: 'Paseo is unavailable', unknown: 'Couldn’t check Paseo' }[status]}</Txt>
        {status === 'ready' ? <Txt size={13} tone="muted">Glyph can reach the service on your Mac. This does not confirm that Codex or Claude is signed in there.</Txt> : null}
        {status === 'unknown' ? <Txt size={13} tone="muted">Glyph’s host didn’t answer. Check the connection to your Mac, then try again.</Txt> : null}
        {status === 'starting' ? <Txt size={13} tone="muted">Glyph starts the service on your Mac. Wait a few seconds and try again. If it still won’t connect, restart the Glyph host on that Mac.</Txt> : null}
        {status === 'unavailable' ? <>
          <Txt size={13} tone="muted">It may not be set up or running, or this workspace may not allow it. On the Mac that runs Glyph, run this once in the Glyph OS folder, then restart the host.</Txt>
          <Txt selectable testID="paseo-setup" size={13} weight="600">npm run paseo:setup</Txt>
        </> : null}
        {routed && (status === 'starting' || status === 'unavailable' || status === 'unknown') ? <Txt size={13} tone="accent">This choice stays on Paseo. Messages may fail until it is back. Glyph won’t switch to Direct for you.</Txt> : null}
      </View>
      <Button label={status === 'checking' ? 'Checking…' : status === 'ready' ? 'Check again' : 'Try again'} testID="paseo-retry" kind="soft" disabled={status === 'checking'}
        onPress={() => { onRetry(); load() }} style={{ alignSelf: 'flex-start', minHeight: 44 }} />
    </View>
    <View role="radiogroup" aria-label="Paseo provider" style={{ gap: 2 }}>
      {(['codex', 'claude'] as const).map(id => <Choice key={id} label={id === 'codex' ? 'Codex' : 'Claude'} testID={'paseo-' + id}
        selected={provider === id} onPress={() => setProvider(id)} />)}
    </View>
    <View style={{ gap: 2 }}>
      <Txt weight="600">{discovered ? 'Models from Paseo' : 'Suggested models'}</Txt>
      <Txt size={13} tone="muted" role="status" testID="paseo-models-source">{discovered ? 'Listed by Paseo on your Mac.' : problem + 'From Glyph’s Direct model list.'} Your Paseo account may not offer all of them.</Txt>
    </View>
    {suggestions.length ? <View role="radiogroup" aria-label={discovered ? 'Models from Paseo' : 'Suggested models'} style={{ gap: 2 }}>
      {suggestions.map(id => <Choice key={id} label={id} selected={id === slug} detail={id.includes('fable') ? 'May cost extra' : undefined}
        testID={'paseo-choose-' + id} onPress={() => choose(id)} />)}
    </View> : <Txt role="status" size={13} tone="muted">{failed ? 'Couldn’t load suggestions. Enter a model ID below.' : catalog ? 'No suggestions for this provider. Enter a model ID below.' : 'Loading suggestions…'}</Txt>}
    <View style={{ gap: 6 }}>
      <Txt weight="600">Exact model ID</Txt>
      <TextInput testID="paseo-model" aria-label="Paseo model ID" placeholder="Pick above or enter an ID" placeholderTextColor={colors.muted}
        autoCapitalize="none" autoCorrect={false} value={slugs[provider]} onChangeText={choose}
        style={{ padding: 12, minHeight: 44, fontSize: 16, color: colors.ink, backgroundColor: colors.base, borderRadius: 10 }} />
      <Txt size={13} tone="muted">Paseo needs a specific model. Provider default is available with Direct.</Txt>
    </View>
    <Button label="Use through Paseo" testID="apply-paseo" kind="primary" disabled={status !== 'ready' || !validModelId(slug)} style={{ minHeight: 48 }}
      onPress={() => onPick(`paseo/${provider}/${slug}`)} />
  </View>
}

const NO_MESSAGES: Message[] = []

/** With preference set, this picks an agent’s saved model. Saved consultation overrides apply to Direct chats. */
export function ModelSheet({ client, model, onPick, messages = NO_MESSAGES, title = 'Model & usage', preference, paseoOnly, ...sheet }: SheetProps & {
  client: GlyphClient; model?: Model; onPick(model: Model): void; messages?: Message[]; title?: string; preference?: 'default' | 'consult'; paseoOnly?: boolean
}) {
  const consult = preference === 'consult'
  const fixture = client.getState().snapshot?.fixture
  const routed = !consult && model !== undefined && viaPaseo(model)
  const [paseo, setPaseo] = useState(paseoOnly || routed)
  const [status, setStatus] = useState<PaseoStatus>('checking')
  const [providers, setProviders] = useState<PaseoProviders>()
  const request = useRef(0)
  const check = () => {
    const id = ++request.current
    setStatus('checking')
    void client.paseoStatus(paseo).then(({ready, managed, providers}) => {
      if (id !== request.current) return
      setStatus(ready ? 'ready' : managed ? 'starting' : 'unavailable')
      setProviders(providers)
    }, () => { if (id !== request.current) return; setStatus('unknown'); setProviders(undefined) })
  }
  useEffect(() => { if (!consult) check() }, [client, consult, paseo])
  const { total: usage } = useMemo(() => reportUsage(messages), [messages])
  return (
    <Sheet title={title} tall testID="model-sheet" {...sheet}>
      {preference ? <Txt size={13} tone="muted">Choosing a model sends nothing. Save the profile to keep it.</Txt> : null}
      {usage.runs ? <View testID="usage" style={{ gap: 5 }}>
        <Txt weight="600">This conversation · {usage.runs} live {usage.runs === 1 ? 'reply' : 'replies'}</Txt>
        <UsageTotals usage={usage} />
        <Txt size={12} tone="muted">Estimates use reported costs or standard API rates for the requested Codex model when the serving model is unknown. They aren’t charges. Subscription costs may differ.</Txt>
      </View> : null}
      {paseoOnly ? <Txt tone="muted">This choice applies to the specialist for one consultation through Paseo.</Txt> : consult ? <Txt size={13} tone="muted">This preference applies to Direct consultations. Paseo chats use the specialist’s last Paseo chat model or the lead’s model.</Txt> : <View style={{ gap: 8 }}>
        <Txt weight="600">{preference ? 'Run through' : 'Run this conversation through'}</Txt>
        <View role="radiogroup" aria-label="Engine" style={{ flexDirection: 'row', gap: 8 }}>
          <EngineOption testID="engine-direct" label="Direct" detail="Your Mac’s CLI accounts" selected={!paseo}
            current={model !== undefined && !routed && Boolean(providerFor(model))} onPress={() => setPaseo(false)} />
          <EngineOption testID="engine-paseo" label="Paseo" selected={paseo} current={routed} onPress={() => setPaseo(true)}
            detail={{ checking: 'Checking…', ready: 'Running', starting: 'Connecting…', unavailable: 'Unavailable', unknown: 'Couldn’t check' }[status]} />
        </View>
        <Txt size={13} tone="muted">Nothing changes until you choose a model below. Glyph never switches engines for you.</Txt>
        <Txt size={13} tone="muted"><Txt size={13} weight="600">Billing. </Txt>{paseo
          ? 'Paseo uses its own account settings and may incur charges. Check them before sending.'
          : 'Direct uses the CLI accounts signed in on your Mac. Plan limits and paid extras can apply.'}</Txt>
        <Txt size={13} tone="muted"><Txt size={13} weight="600">History. </Txt>{paseo ? 'Paseo keeps its own copy of each request and reply. ' : ''}Your Glyph conversation stays when you switch. By default, only recent replies from the same engine and provider are used as context.{preference ? '' : ' Use Context beside the composer to change that for a message.'}</Txt>
      </View>}
      {paseo ? <PaseoModels client={client} model={model} status={status} providers={providers} onRetry={check} onPick={onPick} />
        : <Connections client={client} model={routed ? undefined : model} onPick={onPick} consult={consult} />}
      {paseoOnly || consult || !fixture ? null : <>
      <Txt weight="600">Offline demo</Txt>
      <View role="radiogroup" aria-label="Model" style={{ gap: 2 }}>
        {models.filter(name => !providerFor(name)).map((name, index) => <Choice key={name} label={name} detail="simulated" selected={name === model} testID={`model-${index}`} onPress={() => onPick(name)} />)}
      </View>
      <Txt size={13} tone="muted">Demo replies stay on this Mac.</Txt>
      </>}
    </Sheet>
  )
}

const SETTINGS = [['all', 'All'], ['device', 'Device'], ['agents', 'Agents'], ['permissions', 'Permissions'], ['connections', 'Connections'], ['storage', 'Storage'], ['usage', 'Usage']] as const
type SettingsSection = (typeof SETTINGS)[number][0]
const USAGE_DAYS = 30

export function SettingsSheet({ disconnect, brand, onBrand, onCreated, client, theme, agents, onTheme, onAvatar, onNavigate, hasThread, ...sheet }: SheetProps & {
  disconnect?: () => void; brand: string; onBrand(name: string): void; onCreated(threadId: string): void
  client: GlyphClient; theme: ThemeName; agents: Agent[]; onTheme(theme: ThemeName): void
  onAvatar(agentId: string, section?: 'tools'): void
  onNavigate?(target: 'model' | 'library' | 'memory'): void; hasThread?: boolean
}) {
  const colors = useColors()
  const [section, setSection] = useState<SettingsSection>('all')
  const messages = client.getState().snapshot?.messages
  const { total: usage } = useMemo(() => reportUsage(messages ?? NO_MESSAGES, Date.now() - USAGE_DAYS * 24 * 60 * 60 * 1000), [messages])
  const [importing, setImporting] = useState(false)
  const [title, setTitle] = useState(brand)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [role, setRole] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const field = { padding: 12, minHeight: 44, fontSize: 16, borderRadius: 10, color: colors.ink, backgroundColor: colors.base }
  const add = async () => {
    setBusy(true)
    setError('')
    try {
      const result = await client.submit({ type: 'addAgent', name: name.trim(), role: role.trim() })
      if (result.threadId) onCreated(result.threadId)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add this agent.') }
    finally { setBusy(false) }
  }
  const shows = (id: SettingsSection) => section === 'all' || section === id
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
    <Sheet title="Settings" testID="settings-sheet" tall {...sheet} page={section}
      header={<SectionTabs<SettingsSection> items={SETTINGS.filter(([id]) => id !== 'storage' || onNavigate)} value={section} onChange={setSection} />}>
      {shows('device') ? <Section title="This device">
        <View style={{ gap: 6 }}>
          <Txt size={13} tone="muted">Workspace name on this device</Txt>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <TextInput style={[field, { flex: 1, minWidth: 0 }]} aria-label="Workspace name" testID="brand" value={title} maxLength={40} onChangeText={setTitle} />
            <Button label="Apply" testID="apply-brand" kind="soft" disabled={!title.trim() || title.trim() === brand} onPress={() => onBrand(title.trim())} style={{ minHeight: 44 }} />
          </View>
        </View>
        <View role="radiogroup" aria-label="Appearance" style={{ flexDirection: 'row', gap: 8 }}>
          {(['dark', 'light'] as const).map(name => <View key={name} style={{ flex: 1 }}>
            <Choice label={name === 'dark' ? 'Dark' : 'Light'} selected={theme === name} testID={'theme-' + name} onPress={() => onTheme(name)} />
          </View>)}
        </View>
        {disconnect ? <Button label="Disconnect this device" testID="phone-disconnect" kind="soft" onPress={disconnect} style={{ alignSelf: 'flex-start', minHeight: 44 }} /> : <PhoneAccess client={client} />}
      </Section> : null}

      {shows('agents') ? <Section title="Agents" detail="Profiles, instructions and skills.">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button label={adding ? 'Cancel new agent' : 'Add agent'} testID="add-agent" kind="soft" disabled={busy} onPress={() => setAdding(!adding)} style={{ minHeight: 44 }} />
          {!adding && <Button label="Import agent folder" testID="import-open" disabled={busy} onPress={() => setImporting(true)} style={{ minHeight: 44 }} />}
        </View>
        {adding ? <View style={{ gap: 8 }}>
          <TextInput testID="new-agent-name" aria-label="Agent name" placeholder="Name" placeholderTextColor={colors.muted} style={field} value={name} onChangeText={setName} maxLength={60} />
          <TextInput testID="new-agent-role" aria-label="Agent role" placeholder="Role" placeholderTextColor={colors.muted} style={field} value={role} onChangeText={setRole} maxLength={100} />
          <Txt size={13} tone="muted">Creates a local profile and conversation. Customize instructions and enable Library tools next.</Txt>
          {error ? <Txt role="alert" tone="accent">{error}</Txt> : null}
          <Button label="Create agent" testID="create-agent" kind="primary" disabled={busy || !name.trim() || !role.trim()} onPress={add} style={{ minHeight: 44 }} />
        </View> : null}
        <View>{agents.map((agent, index) => <LinkRow key={agent.id} testID={`edit-avatar-${agent.id}`} title={agent.name} label={`Edit ${agent.name}`} detail={agent.role}
          leading={<Avatar emoji={agent.avatar} index={index} size={34} />} onPress={() => onAvatar(agent.id)} />)}</View>
      </Section> : null}

      {shows('permissions') ? <Section title="Permissions" detail="What each agent can use. Open an agent to change access.">
        <PermissionRows agents={agents} onOpen={id => onAvatar(id, 'tools')} />
      </Section> : null}

      {shows('connections') ? <Section title="Model connections"><Connections client={client} /></Section> : null}

      {onNavigate && shows('storage') ? <Section title="Storage and knowledge">
        <View>
          <LinkRow testID="settings-library" title="Library" detail="Shared files and the folder they live in." onPress={() => onNavigate('library')} />
          {hasThread ? <LinkRow testID="settings-memory" title="Memory and Knowledge" detail="Saved facts and preferences for the open chat, and your Markdown notes." onPress={() => onNavigate('memory')} /> : null}
        </View>
        {hasThread ? null : <Txt size={13} tone="muted">Open a chat to manage its memory and search Knowledge.</Txt>}
      </Section> : null}

      {shows('usage') ? <Section title="Usage" detail={`Last ${USAGE_DAYS} days, all conversations.`}>
        {usage.runs ? <View testID="settings-usage" style={{ gap: 8 }}>
          <UsageTotals usage={usage} />
          <Txt size={12.5} tone="muted">Estimates at API prices, not charges. Open Activity for usage by task and model.</Txt>
        </View> : <Txt tone="muted">No live replies in this period. Simulated replies aren’t counted.</Txt>}
        {onNavigate ? <LinkRow testID="settings-model" title="Model & usage" detail="Choose the model for the open chat and see its usage." onPress={() => onNavigate('model')} /> : null}
      </Section> : null}
    </Sheet>
  )
}
