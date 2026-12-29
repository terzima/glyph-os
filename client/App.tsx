import { pairingDrafts } from './drafts'
import type { Drafts } from './draftStore'
import { DraftRecovery } from './DraftRecovery'
import { McpSheet } from './McpSheet'
import { Pair, forget, restore } from './Pair'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { KeyboardAvoidingView, Platform, TextInput } from 'react-native'
import type { Host } from './connection'
import { FinishSheet } from './FinishSheet'
import { MemorySheet } from './MemorySheet'
import { cutUsage, ReviewSheet } from './ReviewSheet'
import { LibrarySheet } from './LibrarySheet'
import type { Artifact, ToolRequest } from '../contracts'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Pressable, ScrollView, useWindowDimensions, View } from 'react-native'
import { canShareFrames, frameRoutes, framesAllowed, teamFor, libraryTools, canSearch, contextMessages, canCoordinate, type Execution, type Consultation, currentApprovals, matchesMemory, contextMemory, viaPaseo, type MemoryRef, livePrompt, providerFor, models, type HistoryMode, type Agent, type Message, type Model, type Thread } from '../contracts'
import { draftText, GlyphClient, NEW_CHAT, pendingSends, type ClientState } from './connection'
import { applyTheme, host, newId, onForeground, store } from './platform'
import { FilesSheet } from './FilesSheet'
import { AgentSheet } from './AgentSheet'
import { ProjectSheet } from './ProjectSheet'
import { ModelSheet, SettingsSheet } from './sheets'
import { Marketing } from './Marketing'
import { VideoProject } from './VideoProject'
import { Sidebar } from './Sidebar'
import { Composer, Messages } from './ThreadView'
import { Avatar, Button, Logo, Sheet, ThemeContext, themes, Txt, useColors, type ThemeName } from './ui'

const NARROW = 760
const LAYOUT = 'glyph.layout'
const THEME = 'glyph.theme'

type WorkspaceClient = GlyphClient & { recovery?: Drafts }

function paired(remote: Host): WorkspaceClient {
  const recovery = pairingDrafts()
  return Object.assign(new GlyphClient(remote, recovery.store, newId), { recovery })
}

export default function App() {
  const [client, connect] = useState<WorkspaceClient | null | undefined>(() => host ? new GlyphClient(host, store, newId) : undefined)
  useEffect(() => { if (!host) void restore().then(saved => connect(saved && paired(saved))) }, [])
  const disconnect = async () => {
    if (host) return
    void client?.disconnect().catch(() => {})
    await forget().catch(() => {})
    connect(null)
  }
  const [theme, setTheme] = useState<ThemeName>(() => (store.get(THEME) === 'light' ? 'light' : 'dark'))
  const colors = themes[theme]
  useEffect(() => applyTheme(colors.base, theme === 'dark'), [colors, theme])
  const changeTheme = (next: ThemeName) => {
    store.set(THEME, next)
    setTheme(next)
  }
  return (
    <ThemeContext.Provider value={colors}>
      <SafeAreaProvider style={{ backgroundColor: colors.base }}>
        <SafeAreaView style={{ flex: 1 }}>
          <KeyboardAvoidingView style={{flex:1}} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            {client ? <Connected client={client} theme={theme} onTheme={changeTheme} disconnect={host ? undefined : disconnect} />
              : client === null ? <Pair onConnect={remote => connect(paired(remote))} /> : <Splash title="Opening Glyph…" />}
          </KeyboardAvoidingView>
        </SafeAreaView>
      </SafeAreaProvider>
    </ThemeContext.Provider>
  )
}

function Splash({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <View testID="splash" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 10 }}>
      <Logo size={56} />
      <Txt role="heading" size={20} weight="600" style={{ marginTop: 8 }}>{title}</Txt>
      {children ? <Txt tone="muted" style={{ textAlign: 'center', maxWidth: 340 }}>{children}</Txt> : null}
    </View>
  )
}

type WorkspaceProps = { disconnect?: () => void; client: WorkspaceClient; theme: ThemeName; onTheme(theme: ThemeName): void }

function Connected(props: WorkspaceProps) {
  const { client } = props
  const state = useSyncExternalStore(client.subscribe, client.getState, client.getState)
  useEffect(() => {
    const stop = client.start()
    const unsubscribe = onForeground(() => void client.refresh())
    return () => {
      unsubscribe()
      stop()
    }
  }, [client])

  if (props.disconnect && (state.status === 'unauthorized' || (!state.snapshot && state.status === 'offline'))) {
    return <View style={{flex:1,alignItems:'center',justifyContent:'center',gap:12}}>
      <Txt>{state.status === 'unauthorized' ? 'Pairing ended.' : 'Can’t reach the Mac. Retrying…'}</Txt>
      <Txt>Forgetting removes recovered drafts on this device.</Txt>
      <Button label="Forget this connection" testID="forget" onPress={props.disconnect} />
    </View>
  }
  if (state.snapshot) return <Workspace {...props} state={state} />
  if (state.status === 'unauthorized') return <Splash title="Open Glyph from its link">This page needs the private link from your Glyph host. Open it again from there.</Splash>
  if (state.status === 'offline') return <Splash title="Can’t reach Glyph">The host isn’t answering. Trying again…</Splash>
  return <Splash title="Opening Glyph…" />
}

/** Which views are open on this device. Closing one never changes the work itself. */
type Layout = { collapsed?: boolean; tabs: string[]; active: string | null; dm: string | null; /** Agent chosen for the unsent new chat. */ agent: string | null }
type OpenSheet =
  | { kind: 'mcp' }
  | { kind: 'finish' }
  | { kind: 'consult'; brief?: string; shared?: MemoryRef[]; picking?: boolean; model?: Model }
  | { kind: 'memory' }
  | { kind: 'settings' }
  | { kind: 'model' }
  | { kind: 'play'; artifact: Artifact; url: string; fromLibrary: boolean; tool?: string }
  | { kind: 'files' }
  | { kind: 'library'; tool?: string }
  | { kind: 'avatar'; agentId: string; fromSettings: boolean; section?: 'tools' }
  | { kind: 'promote' }
  | { kind: 'review'; preview?: boolean; execution?: Execution; history: HistoryMode; prompt: string; model: Model; key: string }

function readLayout(): Layout {
  try {
    const saved = JSON.parse(store.get(LAYOUT) ?? '') as Partial<Layout>
    const tabs = Array.isArray(saved.tabs) ? saved.tabs.filter((id) => typeof id === 'string') : []
    return { tabs, collapsed:saved.collapsed === true, active: saved.active ?? null, dm: saved.dm ?? null, agent: saved.agent ?? null }
  } catch {
    return { tabs: [], active: null, dm: null, agent: null }
  }
}

function Workspace({ disconnect, client, theme, onTheme, state }: WorkspaceProps & { state: ClientState }) {
  const colors = useColors()
  const { width } = useWindowDimensions()
  const narrow = width < NARROW
  const { agents, threads, messages, fixture } = state.snapshot!
  const [brand, setBrand] = useState(() => store.get('glyph.brand') || 'Glyph')
  const [layout, setLayout] = useState(readLayout)
  // Phones open to the list. A desktop window that becomes narrow stays in its conversation.
  const [showList, setShowList] = useState(narrow)
  const marketing = layout.active === 'marketing'
  const [stage, setStage] = useState<string | null>(null)
  const [sheet, setSheet] = useState<OpenSheet | null>(null)
  const [facts, setFacts] = useState<Record<string, MemoryRef | undefined>>({})
  const [consults, setConsults] = useState<Record<string, Consultation | undefined>>({})
  const [actions, setActions] = useState<Record<string, ToolRequest | undefined>>({})
  const [pinned, setPinned] = useState<Record<string, string | undefined>>({})
  const [chosenModels, setChosenModels] = useState<Record<string, Model>>({})
  /** Last model picked in a new chat. Offered in the next one. */
  const [lastModel, setLastModel] = useState<Model>()
  const activeRef = useRef(layout.active)
  activeRef.current = layout.active

  useEffect(() => store.set(LAYOUT, JSON.stringify(layout)), [layout])

  const dms = threads.filter((thread) => thread.kind === 'dm')
  const doug = agents.find((agent) => agent.name === 'Doug')
  const home = dms.find((thread) => thread.id === layout.dm) ?? dms.find((thread) => thread.agentId === doug?.id) ?? dms[0]
  const isNew = layout.active === NEW_CHAT || !home
  const thread = isNew || marketing ? undefined : threads.find(({ id }) => id === layout.active) ?? home
  const key = thread?.id ?? NEW_CHAT
  const video = thread?.workspaceId === 'marketing' && thread.kind === 'project'
  const split = !narrow && width - (layout.collapsed ? 0 : 288) >= 840
  const fullVideo = stage === 'full-' + key
  const showStage = video && (fullVideo || stage === key || (split && stage !== 'chat-' + key))
  const hideChat = showStage && (fullVideo || !split)
  const tabs = layout.tabs.flatMap((id) => threads.find((candidate) => candidate.id === id) ?? [])

  const agentIndex = agents.findIndex((agent) => agent.id === (isNew ? layout.agent : thread?.agentId))
  const agent = agents[agentIndex]
  const title = thread?.kind === 'dm' ? agent?.name ?? thread.title : thread?.title ?? 'New chat'
  const threadMessages = messages.filter((message) => message.threadId === key)
  const running = threadMessages.filter(({ status }) => status === 'queued' || status === 'running').at(-1)
  const stopping = state.outbox.some(({ command }) => command.type === 'cancel' && command.messageId === running?.id)
  // Simulated models run only in a test workspace. Elsewhere an old simulated chat has no model until the owner picks one.
  const usable = (value?: Model) => value && (fixture || providerFor(value)) ? value : undefined
  const model = usable(chosenModels[key]) ?? (!threadMessages.length ? usable(agent?.profile?.defaultModel) : undefined)
    ?? usable(thread ? thread.model : lastModel) ?? (fixture && isNew ? models[0] : undefined)
  const provider = model && providerFor(model)
  const paseo = Boolean(model && viaPaseo(model))
  const coordinates = Boolean(model && canCoordinate(model))
  const legacy = !model && threadMessages.some(m => m.role === 'assistant' && !providerFor(m.model))
  // The host builds the prompt from the created chat, so a new chat needs its agent's memory and tools here too.
  const context: Thread | undefined = thread ?? (agent && model ? { id: NEW_CHAT, title, kind: 'chat', agentId: agent.id, model } : undefined)

  const consult = consults[key]
  const choosePeer = (value?: Consultation) => setConsults(now => ({...now, [key]: value}))
  const peer = agents.find(a => a.id === consult?.agentId)
  const approvals = currentApprovals(state.snapshot!.approvals, thread?.id)
  const approvedCut = approvals.find(a => a.kind === 'cut')
  const approvedDocument = approvals.find(a => a.kind === 'document')
  const madeHere = (a: Artifact) => thread?.kind === 'project' && threadMessages.some(m => {
    const b = m.status === 'completed' ? m.result?.artifact : undefined
    return b?.edits && b.library === a.library && b.name === a.name && b.revision === a.revision
  })
  const fact = facts[key]
  const attach = (value?: MemoryRef) => setFacts(now => ({...now,[key]:value && {id:value.id,version:value.version}}))
  const memories = state.snapshot!.memories
  const pendingMemory = memories.filter(m => m.status === 'proposed' && matchesMemory(m, context)).length
  const included = contextMemory(memories, context, fact)
  const shareable = included.filter(m => m.scope !== 'agent' && m.kind !== 'fact')
  const scope = JSON.stringify([model, thread?.work?.version, agent?.toolVersion])
  const keep = pinned[key] === scope
  const action = pinned[key] && !keep ? undefined : actions[key]
  const saved = thread?.assets
  const frameSelection: ToolRequest | undefined = action ?? (saved?.files.length && !consult && agent?.tools?.includes('projectMedia')
    && saved.files.some(file => /\.(mp4|mov|m4v|webm)$/i.test(file.name))
    ? { tool: 'auto', library: saved.library, files: saved.files, references: saved.references } : undefined)
  const route = frameSelection && model && (!agent || agent.tools?.includes('cut')) ? canShareFrames(frameSelection, model) : undefined
  const pin = (value?: string) => setPinned(now => ({ ...now, [key]: value }))
  const team = teamFor(agent, agents, model)
  const dm = thread?.kind !== 'project' && !disconnect
  const nativeModes = (dm || thread?.kind === 'project') && agent && paseo && !action && !consult
    ? (['workspace','full'] as const).filter(mode => agent.tools?.includes(dm ? 'dm-' + mode : mode) && (!disconnect || mode !== 'full')) : []
  const [overrides, setOverrides] = useState<Record<string, boolean>>({})
  const accessKey = (id: string) => 'glyph.toolsOnly.' + agent?.id + '.' + id
  const toolsOnly = overrides[accessKey(key)] ?? (!isNew && store.get(accessKey(key)) === '1')
  const setToolsOnly = (id: string, off: boolean) => {
    const name = accessKey(id)
    if (id !== NEW_CHAT) store.set(name, off ? '1' : '0')
    setOverrides(now => ({...now, [name]: off}))
  }
  const granted = nativeModes.includes('full') ? 'full' : dm ? nativeModes[0] : undefined
  const defaultMode = toolsOnly ? undefined : granted
  const media = Boolean((thread?.assets?.files.length || thread?.assets?.references.length) && agent?.tools?.includes('projectMedia'))
  const notes = thread?.kind === 'project' && agent?.tools?.includes('projectNotes')
  const webSearch = Boolean(!notes && !media && model && !action && !consult && canSearch(agent, model))
  const promptFor = (history: HistoryMode = 'provider', execution?: Execution, text = draftText(state, key)) =>
    !model ? '' : livePrompt(model, text, agent, context, threadMessages, history, included, state.snapshot!.approvals, webSearch, execution)
  const select = (value?: ToolRequest) => {
    pin()
    setActions(now => ({ ...now, [key]: value }))
  }
  useEffect(() => {
    if (pinned[key] && !keep) select()
  }, [key, scope])
  const sends = pendingSends(state, key)
  const creating = isNew ? state.outbox.filter(({ command }) => command.type === 'create') : []
  const sent = threadMessages.filter(({ role }) => role === 'user')
  const pending = [...creating, ...sends].flatMap((entry) => {
    const text = entry.command.type === 'send' ? entry.command.text : entry.followUp?.text ?? ''
    // The message can arrive in a snapshot before its receipt does. Show it once.
    const landed = entry.command.type === 'send' && sent.slice(entry.seen ?? 0).some((message) => message.text === text)
    return landed ? [] : [{ id: entry.command.id, text }]
  })

  const openMarketing = () => {
    setLayout(now => ({...now,active:'marketing'}))
    setShowList(false)
  }
  const open = (threadId: string) => {
    const target = client.getState().snapshot?.threads.find(({ id }) => id === threadId)
    if (!target) return
    setLayout((now) => target.kind === 'dm'
      ? { ...now, active: threadId, dm: threadId }
      : { ...now, active: threadId, tabs: now.tabs.includes(threadId) ? now.tabs : [...now.tabs, threadId] })
    setShowList(false)
  }
  const resetNew = () => {
    setOverrides(now => Object.fromEntries(Object.entries(now).filter(([id]) => !id.endsWith('.' + NEW_CHAT))))
    setLastModel(now => chosenModels[NEW_CHAT] ?? now)
    setChosenModels(({ [NEW_CHAT]: _, ...rest }) => rest)
    setConsults(now => ({ ...now, [NEW_CHAT]: undefined }))
    setLayout(now => ({ ...now, agent: null }))
  }
  const openNew = () => {
    // An unsent draft keeps the agent it was written for.
    const unsent = draftText(client.getState(), NEW_CHAT).trim() || state.outbox.some(({ command }) => command.type === 'create')
    if (layout.active !== NEW_CHAT && !unsent) resetNew()
    setLayout((now) => ({ ...now, active: NEW_CHAT }))
    setShowList(false)
  }
  const closeTab = (id: string) => setLayout((now) => ({
    ...now, tabs: now.tabs.filter((tab) => tab !== id), active: now.active === id ? (threads.find(t=>t.id===id)?.workspaceId ?? null) : now.active,
  }))

  const pickAgent = (next?: Agent) => {
    setLayout(now => ({ ...now, agent: next?.id ?? null }))
    if (consult && (!next || next.id === consult.agentId)) choosePeer()
    const library = Object.keys(libraryTools)
    const allowed = next ? next.tools ?? [] : library
    if (action && !(action.tool === 'auto' ? library.some(id => allowed.includes(id)) : allowed.includes(action.tool))) {
      select()
      setFailure(`${next?.name} can’t use the attached files, so they were removed.`)
    }
  }

  const send = async (confirmedPrompt?: string, history: HistoryMode = 'provider', execution?: Execution) => {
    if (!model) return setSheet({ kind: 'model' })
    if (provider && !confirmedPrompt) {
      if (agent?.profile?.error) return setFailure(agent.profile.error)
      execution = defaultMode
      confirmedPrompt = promptFor(history, execution)
    }
    if (fact && !provider) return setFailure('Select a live model to use a fact.')
    if (fact && !included.some(m => m.kind === 'fact')) return setFailure('That fact changed. Remove it and choose again.')
    if (consult && (!coordinates || viaPaseo(consult.model) !== paseo || action || !peer || (peer.profile?.version ?? '') !== consult.version)) {
      return setFailure('Consult a specialist in a Claude or Codex chat without files. Check the selected engine and specialist.')
    }
    if (action?.visuals && !framesAllowed(action, model)) return setFailure('The destination changed. Turn frame sharing off and select the intended provider again.')
    if (action && !provider) return setFailure('Select a live model to use Library files.')
    if (consult) choosePeer()
    if (fact) attach()
    if (action && !keep) select()
    try {
      if (thread) return await client.send(thread.id, model, confirmedPrompt, history, action, fact, consult, execution)
      const receipt = await client.startChat(model, confirmedPrompt, action, agent?.id, consult, execution)
      if (receipt?.threadId) {
        if (toolsOnly) setToolsOnly(receipt.threadId, true)
        resetNew()
      }
      // Stay put if the person has moved on. The chat is in the list either way.
      if (receipt?.threadId && activeRef.current === NEW_CHAT) open(receipt.threadId)
    } catch (error) {
      if (action) setActions(now => ({...now, [key]: now[key] ?? action}))
      if (fact) setFacts(now => ({...now, [key]: now[key] ?? fact}))
      if (consult) setConsults(now => ({...now, [key]: now[key] ?? consult}))
      setFailure(error instanceof Error ? error.message : 'The message could not be sent.')
    }
  }
  const [failure, setFailure] = useState<string | null>(null)
  const notice = failure ?? state.notice
  const dismiss = () => {
    setFailure(null)
    client.dismissNotice()
  }

  const cancel = (message: Message) => {
    if (state.outbox.some(({ command }) => command.type === 'cancel' && command.messageId === message.id)) return
    client.submit({ type: 'cancel', messageId: message.id }).catch((error: Error) => setFailure(error.message))
  }

  const promote = async (title: string, brief: string, sourceIds: string[]) => {
    const from = activeRef.current
    const receipt = await client.submit({ type: 'promote', sourceMessageId: sourceIds.at(-1)!, title, brief, sourceIds })
    setSheet((now) => (now?.kind === 'promote' ? null : now))
    if (receipt.threadId && activeRef.current === from) open(receipt.threadId)
  }

  const projectFor = (message: Message) =>
    thread?.kind === 'project' ? undefined : threads.find((candidate) => candidate.sourceMessageId === message.id)?.id

  const subtitle = thread?.kind === 'dm' ? agent?.role : thread?.kind === 'project' ? `Project${agent ? ` with ${agent.name}` : ''}` : agent ? `Chat with ${agent.name}, separate from direct messages` : 'No agent'
  const replier = agent?.name ?? 'Glyph'
  const status = stopping ? 'Stopping…' : running ? `${replier} is replying…` : pending.length ? 'Sending…' : ''
  const reviewIssue = sheet?.kind !== 'review' ? null
    : state.status !== 'live' ? 'Reconnect before sending.'
    : key !== sheet.key || model !== sheet.model || (sheet.execution && !nativeModes.includes(sheet.execution)) || sheet.prompt !== promptFor(sheet.history, sheet.execution)
      ? 'Context changed. Close this preview and review again.' : null
  const closeSheet = () => setSheet(null)
  const play = async (artifact: Artifact, fromLibrary = false, tool?: string) => {
    try {
      const url = await client.playback(artifact.library, artifact.name, artifact.revision!)
      if (activeRef.current === layout.active) setSheet({ kind: 'play', artifact, url, fromLibrary, tool })
    } catch {
      closeSheet()
      setFailure('Can’t open this revision. Check the library folder and refresh the file list.')
    }
  }
  const reveal = (library: string, name: string) => void client.reveal(library, name).catch(() => setFailure('Check the selected Library folder and reconnect its drive.'))
  const insert = (text: string) => {
    const draft = draftText(client.getState(), key)
    client.setDraft(key, draft ? draft + '\n\n' + text : text)
    closeSheet()
  }
  const editing = sheet?.kind === 'avatar' ? agents.find(({ id }) => id === sheet.agentId) : undefined

  const sidebarToggle = !narrow && <Button label={layout.collapsed ? 'Show sidebar' : 'Hide sidebar'} testID="toggle-sidebar" icon="sidebar" iconOnly tone="muted"
    onPress={() => setLayout(now => ({...now,collapsed:!now.collapsed}))} />
  // Both panes stay mounted at every width so a resize keeps the text box, its caret and its focus.
  return (
    <View style={{ flex: 1, flexDirection: 'row' }}>
      <View testID="sidebar" style={{ display: (narrow ? !showList : layout.collapsed) ? 'none' : 'flex', width: narrow ? '100%' : 288, backgroundColor: narrow ? colors.base : colors.panel }}>
        {client.recovery && <DraftRecovery drafts={client.recovery} client={client} state={state}
          onOpen={id => id === NEW_CHAT ? openNew() : open(id)} />}
        <Sidebar narrow={narrow} onMarketing={openMarketing} onCancel={cancel} brand={brand} state={state} currentId={narrow ? null : marketing ? 'marketing' : thread?.id ?? null} onOpen={open} onNewChat={openNew} onSettings={() => setSheet({ kind: 'settings' })} />
      </View>

      <View testID="conversation" role="main" style={{ display: narrow && showList ? 'none' : 'flex', flex: 1, minWidth: 0 }}>
        {!narrow && (tabs.length > 0 || isNew) ? (
          <View style={{ borderBottomWidth: 1, borderColor: colors.line }}>
            <ScrollView horizontal role="tablist" aria-label="Open work" showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 10 }}>
              {home ? <Tab id="home" title={agents.find(({ id }) => id === home.agentId)?.name ?? home.title} selected={thread?.id === home.id} onPress={() => open(home.id)} /> : null}
              {marketing && <Tab id="marketing" title="Marketing" selected onPress={openMarketing} />}
              {tabs.map((tab) => <Tab key={tab.id} id={tab.id} title={tab.title} selected={thread?.id === tab.id} onPress={() => open(tab.id)} onClose={() => closeTab(tab.id)} />)}
              {isNew ? <Tab id={NEW_CHAT} title="New chat" selected onPress={openNew} onClose={home ? () => closeTab(NEW_CHAT) : undefined} /> : null}
            </ScrollView>
          </View>
        ) : null}

        {marketing ? <>
          <View style={{flexDirection:'row',alignItems:'center',paddingHorizontal:14,minHeight:62,gap:10,borderBottomWidth:1,borderColor:colors.line}}>
            {sidebarToggle}
            {narrow && <Button label="Back to chats" icon="back" iconOnly testID="back" onPress={()=>setShowList(true)} />}
            <Txt weight="600" size={17}>Marketing</Txt>
            <Txt tone="muted" size={13}>Workspace</Txt>
          </View>
          <Marketing state={state} client={client} narrow={narrow} onOpen={(id, review) => {
            if (activeRef.current !== 'marketing') return
            setStage(review ? id : null)
            open(id)
          }} />
          {narrow && <View style={{padding:8,flexDirection:'row',alignItems:'center',borderTopWidth:1,borderColor:colors.line}}>
            <Button label="Chats" testID="mobile-chats" onPress={()=>setShowList(true)} style={{flex:1}}/>
            <Txt weight="600" tone="accent" style={{flex:1,textAlign:'center'}}>Workspaces</Txt>
          </View>}
        </> : <>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 62, paddingHorizontal: narrow ? 8 : 18, borderBottomWidth: 1, borderColor: colors.line }}>
          {sidebarToggle}
          {video ? <Button label="Marketing" icon="back" iconOnly={narrow} testID="back-marketing" onPress={openMarketing}/> : narrow ? <Button label="Back to chats" icon="back" iconOnly testID="back" onPress={() => setShowList(true)} /> : null}
          {agent && !(narrow && video) ? (
            <Button label={`Edit ${agent.name}`} iconOnly testID="header-avatar" onPress={() => setSheet({ kind: 'avatar', agentId: agent.id, fromSettings: false })} style={{ borderRadius: 22, minWidth: 44, minHeight: 44 }}>
              <Avatar emoji={agent.avatar} index={agentIndex} size={36} />
            </Button>
          ) : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Txt role="heading" testID="thread-title" numberOfLines={1} size={15} weight="600">{title}</Txt>
            <Txt numberOfLines={1} size={12.5} tone="muted">{subtitle}</Txt>
          </View>
          {thread?.kind === 'project' && !thread.work?.archived && <Button label="Handover / finish" testID="finish-project" onPress={() => setSheet({kind:'finish'})} />}
          {thread?.kind === 'project' && !video ? <Button label="Files" testID="project-files" kind="soft" onPress={() => setSheet({ kind: 'files' })} /> : null}
          {thread && thread.kind !== 'project' && sent.length ? (
            <Button label={narrow ? '+ Project' : 'Start project'} testID="start-project" onPress={() => setSheet({ kind: 'promote' })} />
          ) : null}
          <Button label={!model ? 'Choose model' : provider ? 'Live' : 'Simulated'} testID={!model ? 'choose-model' : provider ? 'live-label' : 'simulated-label'}
            onPress={() => setSheet({ kind: 'model' })} kind="soft" tone="accent" style={{ minHeight: 34, borderRadius: 18 }} />
        </View>

        {state.status === 'offline' || state.status === 'unauthorized' ? (
          <Txt role="status" testID="connection-banner" size={13} tone="accent" style={{ paddingHorizontal: 18, paddingVertical: 8, backgroundColor: colors.soft }}>
            {state.status === 'offline' ? (disconnect ? 'Reconnecting. Keep this screen open until unsent messages are confirmed.' : 'Reconnecting. Drafts and unsent messages are kept on this device.') : 'Access ended. Open Glyph again from its host link. Your drafts are kept.'}
          </Txt>
        ) : null}

        {video && <View style={{flexDirection:'row',alignItems:'center',gap:4,paddingHorizontal:10,borderBottomWidth:1,borderColor:colors.line}}>
          <Button label={showStage && split ? 'Chat only' : 'Chat'} testID="video-chat" kind={showStage?'plain':'soft'} onPress={()=>setStage('chat-'+key)} />
          <Button label="Video review" testID="video-stage" kind={showStage?'soft':'plain'} onPress={()=>setStage(key)} />
          <Button label="Files" testID="project-files" onPress={()=>setSheet({kind:'files'})} />
          {showStage && split && <Button label={fullVideo ? 'Show chat' : 'Hide chat'} testID="toggle-video-chat"
            style={{ marginLeft: 'auto' }} onPress={() => setStage(fullVideo ? key : 'full-' + key)} />}
        </View>}
        {video && running && <View testID="video-activity" style={{ flexDirection: 'row', alignItems: 'center', gap: 10,
          paddingHorizontal: 14, minHeight: 46, backgroundColor: colors.soft }}>
          <Txt size={13} weight="600" tone="accent">{replier}</Txt>
          <Txt role="status" size={13} numberOfLines={2} style={{ flex: 1 }}>
            {stopping ? 'Stopping…' : running.result?.steps?.findLast(step => step.state === 'running')?.label
              || running.result?.plan?.find(task => task.state === 'active')?.text
              || running.text.trim().slice(-200) || (running.status === 'queued' ? 'Queued' : 'Working…')}
          </Txt>
          {hideChat && <Button label="Stop" disabled={stopping} onPress={() => cancel(running)} />}
        </View>}
        <View style={{flex:1,flexDirection:'row'}}>
        {showStage && !(narrow && showList) && <VideoProject key={key} thread={thread!} messages={threadMessages} client={client}
          onAssets={()=>setSheet({kind:'library'})} onReview={a=>void play(a)}
          onComment={text => { insert(text); setStage(split ? key : 'chat-' + key) }} />}
        <View style={{flex:1,minWidth:0,display:hideChat ? 'none' : 'flex'}}>
        <Messages client={client}
          key={`messages-${key}`} messages={threadMessages} pending={pending} agent={agent} offline={state.status !== 'live'}
          empty={thread ? <Empty title={`Message ${agent?.name ?? 'Glyph'}`} />
            : <Empty title="What’s on your mind?" picker={<AgentPicker agents={agents} selected={agent} onPick={pickAgent} />}>
              {agent ? `Starts a new chat with ${agent.name}. Your direct messages stay separate.` : 'Pick a model below and start typing. An agent is optional.'}
            </Empty>}
          onReveal={reveal} onReview={artifact => void play(artifact)}
          projectFor={projectFor} onOpenProject={open} onCancel={cancel}
        />

        {notice ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', marginHorizontal: 14, marginBottom: 6, paddingLeft: 14, borderRadius: 12, backgroundColor: colors.soft }}>
            <Txt role="alert" testID="notice" style={{ flex: 1, paddingVertical: 8 }}>{notice}</Txt>
            <Button label="Dismiss" icon="close" iconOnly tone="muted" onPress={dismiss} />
          </View>
        ) : null}

        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', paddingHorizontal: 14 }}>
          {approvedCut?.artifact && <Button testID="approved-cut" label={'Approved cut · v' + approvedCut.version} onPress={() => void play(approvedCut.artifact!)} />}
          {approvedDocument && <Txt size={13} tone="muted" testID="approved-document">Approved · {approvedDocument.name} · v{approvedDocument.version}</Txt>}
          {agent && thread && !thread.work?.archived && <Button testID="open-mcp" label="Tools" onPress={() => setSheet({kind:'mcp'})} />}
          {granted && <Button tone={defaultMode ? 'accent' : 'muted'} testID="dm-mode"
            label={defaultMode === 'full' ? 'Full Mac access · On' : defaultMode ? 'Agent workspace · On' : granted === 'full' ? 'Full Mac access · Off' : 'Agent workspace · Off'}
            onPress={() => setToolsOnly(key, !toolsOnly)} />}
          {webSearch && <Txt testID="web-available" size={12} tone="muted">Web enabled</Txt>}
          {consult ? <Button testID="remove-consult"  label={peer?.name + (consult.shared?.length ? ' · ' + consult.shared.length + ' shared' : '') + (consult.brief ? ' · Separate question' : ' · Full message') + ' · Remove'} onPress={() => choosePeer()} /> :
            agent && coordinates && !action && <Button testID="consult" label="Consult" onPress={() => setSheet({kind:'consult'})} />}
          {thread && <Button testID="open-memory" label={['Memory', included.length || '', pendingMemory ? pendingMemory + ' to review' : ''].filter(Boolean).join(' · ')} onPress={() => setSheet({kind:'memory'})} />}
          {fact && <Button label="Remove fact" testID="remove-fact" onPress={() => attach()} />}
          <Button testID="open-library"  label={action?.baseline ? 'Revise · ' + action.baseline.name : action ? 'Library · ' + action.files.length + ' selected' + (action.references?.length ? ' · ' + action.references.length + ' ref' : '') : 'Library'}
            kind={action ? 'soft' : 'plain'} onPress={() => setSheet({ kind: 'library' })} />
          {action?.visuals ? <Button testID="share-frames" kind="soft"
            label={'Frames to ' + frameRoutes[action.visualsTo ?? 'codex'] + (action.visualsTo?.startsWith('paseo/') ? ' · Copies kept on Mac' : '') + ' · Turn off'}
            onPress={() => select(action.files === saved?.files ? undefined : { ...action, visuals: undefined, visualsTo: undefined })} />
            : null}
          {thread && action?.tool === 'auto' && !action.visuals && <Button testID="keep-files" label={keep ? 'Attached each turn · Unpin' : 'Keep in this chat'}
            kind={keep ? 'soft' : 'plain'} onPress={() => pin(keep ? undefined : scope)} />}
          {action ? <Button label="Remove" onPress={() => select()} /> : null}
          {model && provider ? <Button testID="context" label="More" tone="muted"
            onPress={() => setSheet({ kind: 'review', model, key, history: 'provider',
              execution: defaultMode, prompt: promptFor('provider', defaultMode) })} /> : null}
        </View>
        {legacy && !thread?.work?.archived ? <Txt role="status" testID="legacy-chat" size={13} tone="muted" style={{ paddingHorizontal: 18, paddingVertical: 6 }}>
          Earlier replies here were simulated. Choose a model to continue. Those replies stay in this chat but are not sent to it.
        </Txt> : null}
        {thread?.work?.archived ? (
          <View testID="archived-bar" style={{flexDirection:'row',alignItems:'center',gap:8,paddingHorizontal:18,paddingBottom:14}}>
            <Txt tone="muted" style={{flex:1}}>Archived. History, files and approvals are kept.</Txt>
            <Button label="Reopen" testID="reopen-project" kind="primary" onPress={() => setSheet({kind:'finish'})} />
          </View>
        ) : <Composer
          onAttach={() => setSheet({kind:'library'})}
          key={`composer-${key}`} speech={client} onDictated={words => {
            const draft = draftText(client.getState(), key)
            client.setDraft(key, draft + (draft && !/\s$/.test(draft) ? ' ' : '') + words)
          }} text={draftText(state, key)} model={model} status={status}
          placeholder={thread ? `Message ${agent?.name ?? 'Glyph'}` : agent ? `Start a new chat with ${agent.name}` : 'Start a new chat'}
          busy={Boolean(running) || sends.length > 0 || creating.length > 0}
          enterSends={!narrow} autoFocus={isNew && !showList}
          onChange={(text) => client.setDraft(key, text)} onSend={() => void send()} onStop={running ? () => cancel(running) : undefined}
          onPickModel={() => setSheet({ kind: 'model' })} onFocus={() => setShowList(false)}
        />}
        </View>
        </View>
        </>}
      </View>

      {sheet?.kind === 'mcp' && agent && thread && <McpSheet key={key} narrow={narrow} agentName={agent.name} onClose={closeSheet}
        allowed={agent.tools} revising={action?.baseline ? action.tool : undefined}
        onLibrary={tool => setSheet({ kind: 'library', tool })} onSettings={() => setSheet({ kind: 'avatar', agentId: agent.id, fromSettings: false, section: 'tools' })}
        load={() => client.mcpTools(key)} call={(id,args,signal) => client.callMcp(key,id,args,signal)} onInsert={insert} />}
      {sheet?.kind === 'finish' && thread?.kind === 'project' && (
        <FinishSheet key={key} narrow={narrow} onClose={closeSheet} thread={thread} messages={threadMessages}
          onExport={(name, text) => client.putFile(key, name, new Blob([text], { type: 'text/markdown' }))}
          busy={Boolean(running) || sends.length > 0} onSubmit={action => client.submit(action)} />
      )}
      {sheet?.kind === 'consult' && model && sheet.picking && <ModelSheet client={client} narrow={narrow} paseoOnly
        model={sheet.model ?? model} title="Specialist model" onClose={() => setSheet({...sheet, picking:false})}
        onPick={picked => setSheet({...sheet, picking:false, model:picked})} />}
      {sheet?.kind === 'consult' && model && !sheet.picking && <Sheet testID="consult-sheet" title="Consult a specialist" narrow={narrow} onClose={closeSheet}>
        <Txt>Two calls. The specialist gets their profile and the question below. Leave it blank to share your entire next message. {agent?.name} reviews their answer. No files or additional delegation.</Txt>
        {paseo && <>
          <Txt tone="muted">Both calls use Paseo and its account and history settings.</Txt>
          {agent && !sheet.brief && !sheet.shared?.length && !sheet.model && <Button label="Manage automatic delegation" testID="manage-delegation"
            onPress={() => setSheet({kind:'avatar', agentId:agent.id, fromSettings:false, section:'tools'})} />}
          <Button kind="soft" label={sheet.model ? 'Specialist · ' + sheet.model : 'Choose a different specialist model'}
            onPress={() => setSheet({...sheet, picking:true})} />
        </>}
        {shareable.length > 0 && <>
          <Txt weight="600">Optional shared instructions</Txt>
          {shareable.map(({id, version, text, scope}) => {
            const active = sheet.shared?.some(ref => ref.id === id && ref.version === version)
            return <View key={id}>
              <Txt>{text}</Txt>
              <Button testID={'consult-share-' + id} kind={active ? 'soft' : 'plain'} label={(active ? 'Remove' : 'Share') + ' · ' + scope}
                onPress={() => setSheet({...sheet, shared: [...(sheet.shared ?? []).filter(ref => ref.id !== id), ...(active ? [] : [{id,version}])]})} />
            </View>
          })}
        </>}
        <TextInput testID="consult-question" aria-label="Specialist question" multiline value={sheet.brief ?? ''}
          placeholder="Optional separate question" placeholderTextColor={colors.muted}
          onChangeText={brief => setSheet({...sheet,brief})}
          style={{padding:12,minHeight:76,maxHeight:160,fontSize:16,color:colors.ink,borderRadius:12,backgroundColor:colors.soft}} />
        {(sheet.brief?.length ?? 0) > 16000 && <Txt role="alert">Keep the question under 16,001 characters.</Txt>}
        {agents.filter(a => a.id !== agent?.id && !a.profile?.error).map(a => {
          const dm = threads.find(t => t.kind === 'dm' && t.agentId === a.id)
          const preferred = paseo ? sheet.model : a.profile?.consultModel
          const selected = preferred ?? (dm && canCoordinate(dm.model) && viaPaseo(dm.model) === paseo ? dm.model : model)
          return <Button key={a.id} disabled={(sheet.brief?.length ?? 0) > 16000} testID={'consult-' + a.id} label={a.name + ' · ' + selected}
            onPress={() => { choosePeer({shared:sheet.shared, brief:sheet.brief?.trim() || undefined, agentId:a.id, version:a.profile?.version ?? '', model:selected}); closeSheet() }} />
        })}
      </Sheet>}
      {sheet?.kind === 'memory' && thread ? <MemorySheet key={key} client={client} thread={thread} agents={agents}
        messages={threadMessages} memories={memories} narrow={narrow} onClose={closeSheet}
        onAttach={memory => { attach(memory); closeSheet() }} /> : null}
      {sheet?.kind === 'play' ? <ReviewSheet usage={cutUsage(threadMessages, sheet.artifact)} approval={thread && madeHere(sheet.artifact) ? {
          revision: sheet.artifact.revision!, current: approvedCut,
          onApprove: () => client.submit({ type:'approve', kind:'cut', threadId:thread.id, version:approvedCut?.version ?? 0,
            library:sheet.artifact.library, name:sheet.artifact.name, revision:sheet.artifact.revision! }),
        } : undefined} narrow={narrow} name={sheet.artifact.name} url={sheet.url}
        onClose={() => sheet.fromLibrary ? setSheet({ kind: 'library', tool: sheet.tool }) : closeSheet()}
        onReveal={() => reveal(sheet.artifact.library, sheet.artifact.name)} onInsert={insert}
        onRevise={(!agent || agent.tools?.includes('cut')) && sheet.artifact.sources && sheet.artifact.edits && !action ? text => {
          const { library, name, revision, edits, sources } = sheet.artifact
          select({ library, references: sheet.artifact.references, files: sources!, tool: 'cut', baseline: { name, revision: revision!, edits: edits! } })
          insert(text)
        } : undefined} /> : null}
      {sheet?.kind === 'library' ? <LibrarySheet project={thread?.kind === 'project' ? thread.id : undefined} allowed={agent?.tools} key={key} client={client} narrow={narrow} selection={action} initialTool={sheet.tool}
        onPlay={(library, file) => void play({ library, name: file.name, revision: file.revision }, true, sheet.tool)}
        onClose={closeSheet} onUse={value => { select(value); closeSheet() }} /> : null}
      {sheet?.kind === 'files' && thread?.kind === 'project' ? (
        <FilesSheet onLibrary={() => setSheet({kind:'library'})} approved={approvedDocument} onApprove={({file,text}) => client.submit({
          type:'approve', kind:'document', threadId:key, version:approvedDocument?.version ?? 0, name:file.name, text
        })} key={key} client={client} project={key} narrow={narrow} onClose={closeSheet} messages={threadMessages}
          onInsert={insert} />
      ) : null}
      {sheet?.kind === 'settings' ? (
        <SettingsSheet hasThread={Boolean(thread)} onNavigate={target => setSheet({ kind:target })} disconnect={disconnect} brand={brand} onBrand={name => { store.set('glyph.brand', name); setBrand(name) }}
          onCreated={id => {
            open(id)
            const agentId = client.getState().snapshot?.threads.find(t => t.id === id)?.agentId
            setSheet(agentId ? { kind: 'avatar', agentId, fromSettings: false } : null)
          }} client={client} narrow={narrow} onClose={closeSheet} theme={theme} onTheme={onTheme} agents={agents} onAvatar={(agentId, section) => setSheet({ kind: 'avatar', agentId, fromSettings: true, section })} />
      ) : null}
      {sheet?.kind === 'model' ? (
        <ModelSheet messages={threadMessages} client={client} narrow={narrow} onClose={closeSheet} model={model} onPick={(picked) => { setChosenModels((now) => ({ ...now, [key]: picked })); closeSheet() }} />
      ) : null}
      {sheet?.kind === 'avatar' && editing ? (
        <AgentSheet localHost={!disconnect} initialSection={sheet.section} client={client} key={editing.id}
          narrow={narrow} onClose={closeSheet} agent={editing} index={agents.indexOf(editing)}
          onTool={(tool, enabled) => client.submit({ type: 'setTool', agentId: editing.id, tool, enabled, version: editing.toolVersion! })}
          onSave={async (action) => {
            await client.submit(action)
            setSheet((now) => (now === sheet ? (sheet.fromSettings ? { kind: 'settings' } : null) : now))
          }}
        />
      ) : null}
      {sheet?.kind === 'promote' ? (
        <ProjectSheet key={key} narrow={narrow} onClose={closeSheet} messages={threadMessages} agent={agent}
          alreadyStarting={state.outbox.some(({ command }) => command.type === 'promote')}
          onAccept={promote} />
      ) : null}
      {sheet?.kind === 'review' ? (
        <Sheet title="Message options" testID="review-send" narrow={narrow} onClose={closeSheet}
          footer={<View style={{ padding: 12, gap: 8 }}>
            {reviewIssue ? <Txt role="alert">{reviewIssue}</Txt> : null}
            <Button label={sheet.execution === 'full' ? 'Send with full access' : sheet.execution ? 'Send in workspace' : 'Send live'} kind="primary" testID="send-live" disabled={Boolean(reviewIssue || running || pending.length || !draftText(state, key).trim())}
              onPress={() => { closeSheet(); void send(sheet.prompt, sheet.history, sheet.execution) }} />
          </View>}>
          {consult && <Txt>{peer?.name} · {consult.model} receives their profile and {consult.brief ? 'only this question' : 'your new message'}{consult.shared?.length ? ' and ' + consult.shared.length + ' shared instructions' : ''}. Their answer is added to this request.{consult.brief ? '\n' + consult.brief : ''}</Txt>}
          {!consult && !action && team.length > 0 && <Txt>Up to two specialist briefs can be sent through Paseo. {team.map(({peer,model}) => peer.name + ' · ' + model).join(', ')}</Txt>}
          {action?.visuals && <Txt>Includes sampled frames from the selected clips{action.references?.length ? ' and references' : ''}.</Txt>}
          {!action?.visuals && route && frameSelection && <View style={{gap:4}}>
            <Txt weight="600">Video stills</Txt>
            <Txt tone="muted" size={13}>Send up to 24 stills from {action ? 'attached' : 'saved'} clips and references for this message. The video stays local.{paseo ? ' Paseo can keep local copies.' : ''}</Txt>
            <Button testID="share-frames" label={'Share sample frames with ' + frameRoutes[route]} onPress={() => {
              select({ ...frameSelection, visuals:true, visualsTo:route })
              closeSheet()
            }} />
          </View>}
          {agent && !disconnect && <Button testID="project-permissions" label={'Manage ' + agent.name + '’s tools'}
            onPress={() => setSheet({kind:'avatar', agentId:agent.id, fromSettings:false, section:'tools'})} />}
          {nativeModes.length > 0 && <View style={{gap:8}}>
            <Txt weight="600">Access for this message</Txt>
            <View style={{flexDirection:'row', flexWrap:'wrap', gap:5}}>
              {[undefined, ...nativeModes].map(mode => <Button key={mode ?? 'chat'} testID={'execution-' + (mode ?? 'chat')}
                label={mode === 'full' ? 'Full access' : mode ? 'Workspace' : 'Chat'}
                kind={sheet.execution === mode ? 'primary' : 'soft'}
                onPress={() => setSheet({...sheet,execution:mode,prompt:promptFor(sheet.history,mode)})} />)}
            </View>
            <Txt size={13} tone="muted">{sheet.execution === 'full' ? 'Adds commands and file access anywhere on this Mac to enabled Glyph tools.'
              : sheet.execution ? 'Adds workspace commands to enabled Glyph tools.' : 'Uses Glyph tools without shell access.'}</Txt>
          </View>}
          <TextInput testID="review-message" aria-label="Message" placeholder="Write your message" placeholderTextColor={colors.muted}
            multiline editable={!reviewIssue} value={draftText(state, key)}
            onChangeText={text => {
              client.setDraft(key, text)
              setSheet({...sheet, prompt:promptFor(sheet.history, sheet.execution, text)})
            }}
            style={{padding:12,minHeight:76,maxHeight:180,fontSize:16,color:colors.ink,borderRadius:12,backgroundColor:colors.soft}} />
          {running || pending.length ? <Txt tone="muted">Wait for the current message to finish before sending.</Txt> : null}
          {sheet.model.toLowerCase().includes('fable') ? <Txt tone="accent">Fable may use additional paid credits. Check your plan before sending.</Txt> : null}
          {providerFor(sheet.model) === 'google' ? <Txt tone="accent">Only proceed with your personal Google plan. Glyph checks for account quota, but can’t verify the plan. Antigravity can retain conversations and load local customizations.</Txt> : null}
          {(thread && (agent?.tools?.includes('recall') || agent?.tools?.includes('automaticMcp')) && !action && !consult) || contextMessages(threadMessages, thread).some(m => m.role === 'assistant' && m.status === 'completed' && providerFor(m.model)) ? (
            <View style={{ gap: 6 }}>
              <Txt weight="600">Conversation history</Txt>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                {(['fresh', 'provider', 'all'] as const).map(history =>
                  <Button key={history} testID={'history-' + history} kind={sheet.history === history ? 'primary' : 'soft'}
                    label={{ fresh: 'None', provider: 'This connection', all: 'All connections' }[history]}
                    onPress={() => setSheet({ ...sheet, history, prompt: promptFor(history, sheet.execution) })} />)}
              </View>
              {sheet.history === 'all' && <Txt tone="muted">Includes messages from other providers.</Txt>}
              {sheet.history === 'fresh' && <Txt tone="muted">Skips chat recall and automatic shared notes. Keeps active memory and project instructions.</Txt>}
            </View>
          ) : null}
          <Button label={sheet.preview ? 'Hide prompt' : 'Preview prompt'} testID="preview-prompt" onPress={() => setSheet({...sheet, preview:!sheet.preview})} />
          {sheet.preview && <Txt selectable testID="review-prompt">{sheet.prompt}</Txt>}
        </Sheet>
      ) : null}
    </View>
  )
}

function Tab({ id, title, selected, onPress, onClose }: { id: string; title: string; selected: boolean; onPress(): void; onClose?: () => void }) {
  const colors = useColors()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', borderBottomWidth: 2, borderColor: selected ? colors.accent : 'transparent' }}>
      <Pressable role="tab" aria-selected={selected} aria-label={title} testID={`tab-${id}`} onPress={onPress} style={{ minHeight: 44, justifyContent: 'center', paddingLeft: 12, paddingRight: onClose ? 4 : 12 }}>
        <Txt numberOfLines={1} size={13.5} weight={selected ? '600' : '400'} tone={selected ? 'ink' : 'muted'} style={{ maxWidth: 190 }}>{title}</Txt>
      </Pressable>
      {onClose ? <Button label={`Close ${title}`} icon="close" iconOnly tone="muted" testID={`close-tab-${id}`} onPress={onClose} style={{ minWidth: 30, minHeight: 30 }} /> : null}
    </View>
  )
}

function Empty({ title, picker, children }: { title: string; picker?: ReactNode; children?: ReactNode }) {
  return (
    <View style={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 8 }}>
      <Txt role="heading" size={28} style={{ fontFamily: 'Georgia', textAlign: 'center' }}>{title}</Txt>
      {children ? <Txt tone="muted" style={{ textAlign: 'center' }}>{children}</Txt> : null}
      {picker}
    </View>
  )
}

/** Choosing an agent only sets up the chat. Nothing is created until the first message. */
function AgentPicker({ agents, selected, onPick }: { agents: Agent[]; selected?: Agent; onPick(agent?: Agent): void }) {
  const colors = useColors()
  const option = (id: string, label: string, checked: boolean, press: () => void, avatar?: ReactNode) => (
    <Pressable key={id} role="radio" aria-checked={checked} aria-label={label} testID={`new-chat-agent-${id}`} onPress={press}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, maxWidth: '100%', paddingHorizontal: 13, borderRadius: 22, borderWidth: 1, borderColor: checked ? colors.accent : colors.line, backgroundColor: checked ? colors.soft : 'transparent', outlineColor: colors.accent }}>
      {avatar}
      <Txt numberOfLines={1} weight="500" style={{ flexShrink: 1 }}>{label}</Txt>
    </Pressable>
  )
  return (
    <View role="radiogroup" aria-label="Agent for this chat" testID="new-chat-agents" style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 12 }}>
      {option('none', 'No agent', !selected, () => onPick())}
      {agents.map((agent, index) => option(agent.id, agent.name, agent.id === selected?.id, () => onPick(agent), <Avatar emoji={agent.avatar} index={index} size={26} />))}
    </View>
  )
}
