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
import { canSearch, contextMessages, canCoordinate, type Consultation, currentApprovals, contextMemory, viaPaseo, type MemoryRef, livePrompt, providerFor, models, type HistoryMode, type Message, type Model } from '../contracts'
import { draftText, GlyphClient, NEW_CHAT, pendingSends, type ClientState } from './connection'
import { applyTheme, host, newId, onForeground, store } from './platform'
import { FilesSheet } from './FilesSheet'
import { AgentSheet } from './AgentSheet'
import { ProjectSheet } from './ProjectSheet'
import { ModelSheet, SettingsSheet } from './sheets'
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
type Layout = { tabs: string[]; active: string | null; dm: string | null }
type OpenSheet =
  | { kind: 'mcp' }
  | { kind: 'finish' }
  | { kind: 'consult'; brief?: string }
  | { kind: 'memory' }
  | { kind: 'settings' }
  | { kind: 'model' }
  | { kind: 'play'; artifact: Artifact; url: string; fromLibrary: boolean; tool?: string }
  | { kind: 'files' }
  | { kind: 'library'; tool?: string }
  | { kind: 'avatar'; agentId: string; fromSettings: boolean; section?: 'tools' }
  | { kind: 'promote' }
  | { kind: 'review'; history: HistoryMode; prompt: string; model: Model; key: string }

function readLayout(): Layout {
  try {
    const saved = JSON.parse(store.get(LAYOUT) ?? '') as Partial<Layout>
    const tabs = Array.isArray(saved.tabs) ? saved.tabs.filter((id) => typeof id === 'string') : []
    return { tabs, active: saved.active ?? null, dm: saved.dm ?? null }
  } catch {
    return { tabs: [], active: null, dm: null }
  }
}

function Workspace({ disconnect, client, theme, onTheme, state }: WorkspaceProps & { state: ClientState }) {
  const colors = useColors()
  const narrow = useWindowDimensions().width < NARROW
  const { agents, threads, messages } = state.snapshot!
  const [brand, setBrand] = useState(() => store.get('glyph.brand') || 'Glyph')
  const [layout, setLayout] = useState(readLayout)
  // Phones open to the list. A desktop window that becomes narrow stays in its conversation.
  const [showList, setShowList] = useState(narrow)
  const [sheet, setSheet] = useState<OpenSheet | null>(null)
  const [facts, setFacts] = useState<Record<string, MemoryRef | undefined>>({})
  const [consults, setConsults] = useState<Record<string, Consultation | undefined>>({})
  const [actions, setActions] = useState<Record<string, ToolRequest | undefined>>({})
  const [pinned, setPinned] = useState<Record<string, string | undefined>>({})
  const [chosenModels, setChosenModels] = useState<Record<string, Model>>({})
  const activeRef = useRef(layout.active)
  activeRef.current = layout.active

  useEffect(() => store.set(LAYOUT, JSON.stringify(layout)), [layout])

  const dms = threads.filter((thread) => thread.kind === 'dm')
  const doug = agents.find((agent) => agent.name === 'Doug')
  const home = dms.find((thread) => thread.id === layout.dm) ?? dms.find((thread) => thread.agentId === doug?.id) ?? dms[0]
  const isNew = layout.active === NEW_CHAT || !home
  const thread = isNew ? undefined : threads.find(({ id }) => id === layout.active) ?? home
  const key = thread?.id ?? NEW_CHAT
  const tabs = layout.tabs.flatMap((id) => threads.find((candidate) => candidate.id === id) ?? [])

  const agentIndex = agents.findIndex((agent) => agent.id === thread?.agentId)
  const agent = agents[agentIndex]
  const threadMessages = messages.filter((message) => message.threadId === key)
  const running = threadMessages.filter(({ status }) => status === 'queued' || status === 'running').at(-1)
  const stopping = state.outbox.some(({ command }) => command.type === 'cancel' && command.messageId === running?.id)
  const model = chosenModels[key] ?? (!threadMessages.length ? agent?.profile?.defaultModel : undefined) ?? thread?.model ?? models[0]!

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
  const included = contextMemory(memories, thread, fact)
  const scope = JSON.stringify([model, thread?.work?.version, agent?.toolVersion])
  const keep = pinned[key] === scope
  const action = pinned[key] && !keep ? undefined : actions[key]
  const pin = (value?: string) => setPinned(now => ({ ...now, [key]: value }))
  const webSearch = !action && !consult && canSearch(agent, model)
  const promptFor = (history: HistoryMode = 'provider') =>
    livePrompt(model, draftText(state, key), agent, thread, threadMessages, history, included, state.snapshot!.approvals, webSearch)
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

  const open = (threadId: string) => {
    const target = client.getState().snapshot?.threads.find(({ id }) => id === threadId)
    if (!target) return
    setLayout((now) => target.kind === 'dm'
      ? { ...now, active: threadId, dm: threadId }
      : { ...now, active: threadId, tabs: now.tabs.includes(threadId) ? now.tabs : [...now.tabs, threadId] })
    setShowList(false)
  }
  const openNew = () => {
    setLayout((now) => ({ ...now, active: NEW_CHAT }))
    setShowList(false)
  }
  const closeTab = (id: string) => setLayout((now) => ({
    ...now, tabs: now.tabs.filter((tab) => tab !== id), active: now.active === id ? null : now.active,
  }))

  const send = async (confirmedPrompt?: string, history: HistoryMode = 'provider') => {
    if (providerFor(model) && !confirmedPrompt) {
      if (agent?.profile?.error) return setFailure(agent.profile.error)
      confirmedPrompt = promptFor(history)
    }
    if (fact && !providerFor(model)) return setFailure('Select a live model to use a fact.')
    if (fact && !included.some(m => m.kind === 'fact')) return setFailure('That fact changed. Remove it and choose again.')
    if (consult && (!canCoordinate(model) || viaPaseo(consult.model) !== viaPaseo(model) || action || !peer || (peer.profile?.version ?? '') !== consult.version)) {
      return setFailure('Consult a specialist in a Claude or Codex chat without files. Check the selected engine and specialist.')
    }
    if (action?.visuals && (viaPaseo(model) || providerFor(model) !== 'codex')) return setFailure('Turn off frame sharing or choose direct Codex.')
    if (action && !providerFor(model)) return setFailure('Select a live model to use Library files.')
    if (consult) choosePeer()
    if (fact) attach()
    if (action && !keep) select()
    try {
      if (thread) return await client.send(thread.id, model, confirmedPrompt, history, action, fact, consult)
      const receipt = await client.startChat(model, confirmedPrompt, action)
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

  const title = thread?.kind === 'dm' ? agent?.name ?? thread.title : thread?.title ?? 'New chat'
  const subtitle = thread?.kind === 'dm' ? agent?.role : thread?.kind === 'project' ? `Project${agent ? ` with ${agent.name}` : ''}` : 'No agent'
  const replier = agent?.name ?? 'Glyph'
  const status = stopping ? 'Stopping…' : running ? `${replier} is replying…` : pending.length ? 'Sending…' : ''
  const reviewIssue = sheet?.kind !== 'review' ? null
    : state.status !== 'live' ? 'Reconnect before sending.'
    : key !== sheet.key || model !== sheet.model || sheet.prompt !== promptFor(sheet.history)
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

  // Both panes stay mounted at every width so a resize keeps the text box, its caret and its focus.
  return (
    <View style={{ flex: 1, flexDirection: 'row' }}>
      <View testID="sidebar" style={{ display: narrow && !showList ? 'none' : 'flex', width: narrow ? '100%' : 288, backgroundColor: narrow ? colors.base : colors.panel }}>
        {client.recovery && <DraftRecovery drafts={client.recovery} client={client} state={state}
          onOpen={id => id === NEW_CHAT ? openNew() : open(id)} />}
        <Sidebar brand={brand} state={state} currentId={narrow ? null : thread?.id ?? null} onOpen={open} onNewChat={openNew} onSettings={() => setSheet({ kind: 'settings' })} />
      </View>

      <View testID="conversation" role="main" style={{ display: narrow && showList ? 'none' : 'flex', flex: 1, minWidth: 0 }}>
        {!narrow && (tabs.length > 0 || isNew) ? (
          <View style={{ borderBottomWidth: 1, borderColor: colors.line }}>
            <ScrollView horizontal role="tablist" aria-label="Open work" showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 10 }}>
              {home ? <Tab id="home" title={agents.find(({ id }) => id === home.agentId)?.name ?? home.title} selected={thread?.id === home.id} onPress={() => open(home.id)} /> : null}
              {tabs.map((tab) => <Tab key={tab.id} id={tab.id} title={tab.title} selected={thread?.id === tab.id} onPress={() => open(tab.id)} onClose={() => closeTab(tab.id)} />)}
              {isNew ? <Tab id={NEW_CHAT} title="New chat" selected onPress={openNew} onClose={home ? () => closeTab(NEW_CHAT) : undefined} /> : null}
            </ScrollView>
          </View>
        ) : null}

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 62, paddingHorizontal: narrow ? 8 : 18, borderBottomWidth: 1, borderColor: colors.line }}>
          {narrow ? <Button label="Back to chats" icon="back" iconOnly testID="back" onPress={() => setShowList(true)} /> : null}
          {agent ? (
            <Button label={`Edit ${agent.name}`} iconOnly testID="header-avatar" onPress={() => setSheet({ kind: 'avatar', agentId: agent.id, fromSettings: false })} style={{ borderRadius: 22, minWidth: 44, minHeight: 44 }}>
              <Avatar emoji={agent.avatar} index={agentIndex} size={36} />
            </Button>
          ) : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Txt role="heading" testID="thread-title" numberOfLines={1} size={15} weight="600">{title}</Txt>
            <Txt numberOfLines={1} size={12.5} tone="muted">{subtitle}</Txt>
          </View>
          {thread?.kind === 'project' && !thread.work?.archived && <Button label="Finish" testID="finish-project" onPress={() => setSheet({kind:'finish'})} />}
          {thread?.kind === 'project' ? <Button label="Files" testID="project-files" kind="soft" onPress={() => setSheet({ kind: 'files' })} /> : null}
          {thread && thread.kind !== 'project' && sent.length ? (
            <Button label={narrow ? '+ Project' : 'Start project'} testID="start-project" onPress={() => setSheet({ kind: 'promote' })} />
          ) : null}
          <Button label={providerFor(model) ? 'Live' : 'Simulated'} testID={providerFor(model) ? 'live-label' : 'simulated-label'}
            onPress={() => setSheet({ kind: 'model' })} kind="soft" tone="accent" style={{ minHeight: 34, borderRadius: 18 }} />
        </View>

        {state.status === 'offline' || state.status === 'unauthorized' ? (
          <Txt role="status" testID="connection-banner" size={13} tone="accent" style={{ paddingHorizontal: 18, paddingVertical: 8, backgroundColor: colors.soft }}>
            {state.status === 'offline' ? (disconnect ? 'Reconnecting. Keep this screen open until unsent messages are confirmed.' : 'Reconnecting. Drafts and unsent messages are kept on this device.') : 'Access ended. Open Glyph again from its host link. Your drafts are kept.'}
          </Txt>
        ) : null}

        <Messages
          key={`messages-${key}`} messages={threadMessages} pending={pending} agent={agent} offline={state.status !== 'live'}
          empty={<Empty title={thread ? `Message ${agent?.name ?? 'Glyph'}` : 'What’s on your mind?'}>{thread ? null : 'Pick a model below and start typing. No agent or project needed.'}</Empty>}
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
          {agent && !thread?.work?.archived && <Button testID="open-mcp" label="Tools" onPress={() => setSheet({kind:'mcp'})} />}
          {webSearch && <Txt testID="web-available" size={12} tone="muted">Web enabled</Txt>}
          {consult ? <Button testID="remove-consult"  label={peer?.name + (consult.brief ? ' · Separate question' : ' · Full message') + ' · Remove'} onPress={() => choosePeer()} /> :
            agent && canCoordinate(model) && !action && <Button testID="consult" label="Consult" onPress={() => setSheet({kind:'consult'})} />}
          {thread && <Button testID="open-memory" label={included.length ? 'Memory · ' + included.length : 'Memory'} onPress={() => setSheet({kind:'memory'})} />}
          {fact && <Button label="Remove fact" testID="remove-fact" onPress={() => attach()} />}
          <Button testID="open-library"  label={action?.baseline ? 'Revise · ' + action.baseline.name : action ? 'Library · ' + action.files.length + ' selected' + (action.references?.length ? ' · ' + action.references.length + ' ref' : '') : 'Library'}
            kind={action ? 'soft' : 'plain'} onPress={() => setSheet({ kind: 'library' })} />
          {action?.tool === 'cut' && (action.visuals || (providerFor(model) === 'codex' && !viaPaseo(model))) ?
            <Button testID="share-frames" label={action.visuals ? 'Sharing frames · Turn off' : 'Share sample frames with Codex'}
              kind={action.visuals ? 'soft' : 'plain'} onPress={() => select({...action, visuals: action.visuals ? undefined : true})} /> : null}
          {thread && action?.tool === 'auto' && <Button testID="keep-files" label={keep ? 'Attached each turn · Unpin' : 'Keep in this chat'}
            kind={keep ? 'soft' : 'plain'} onPress={() => pin(keep ? undefined : scope)} />}
          {action ? <Button label="Remove" onPress={() => select()} /> : null}
          {providerFor(model) ? <Button testID="context" label="Context" tone="muted" disabled={!draftText(state, key).trim() || Boolean(running)}
            onPress={() => setSheet({ kind: 'review', model, key, history: 'provider',
              prompt: promptFor() })} /> : null}
        </View>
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
          placeholder={thread ? `Message ${agent?.name ?? 'Glyph'}` : 'Start a new chat'}
          busy={Boolean(running) || sends.length > 0 || creating.length > 0}
          enterSends={!narrow} autoFocus={isNew && !showList}
          onChange={(text) => client.setDraft(key, text)} onSend={() => void send()} onStop={running ? () => cancel(running) : undefined}
          onPickModel={() => setSheet({ kind: 'model' })} onFocus={() => setShowList(false)}
        />}
      </View>

      {sheet?.kind === 'mcp' && agent && <McpSheet key={key} narrow={narrow} agentName={agent.name} onClose={closeSheet}
        allowed={agent.tools} revising={action?.baseline ? action.tool : undefined}
        onLibrary={tool => setSheet({ kind: 'library', tool })} onSettings={() => setSheet({ kind: 'avatar', agentId: agent.id, fromSettings: false, section: 'tools' })}
        load={() => client.mcpTools(key)} call={(id,args,signal) => client.callMcp(key,id,args,signal)} onInsert={insert} />}
      {sheet?.kind === 'finish' && thread?.kind === 'project' && (
        <FinishSheet key={key} narrow={narrow} onClose={closeSheet} thread={thread} messages={threadMessages}
          busy={Boolean(running) || sends.length > 0} onSubmit={action => client.submit(action)} />
      )}
      {sheet?.kind === 'consult' && <Sheet testID="consult-sheet" title="Consult a specialist" narrow={narrow} onClose={closeSheet}>
        <Txt>Two calls. The specialist gets their profile and the question below. Leave it blank to share your entire next message. {agent?.name} reviews their answer. No files or additional delegation.</Txt>
        {viaPaseo(model) && <Txt tone="muted">Both calls use Paseo and its account and history settings. Choose a specialist below. Direct model preferences apply only in Direct chats.</Txt>}
        <TextInput testID="consult-question" aria-label="Specialist question" multiline value={sheet.brief ?? ''}
          placeholder="Optional separate question" placeholderTextColor={colors.muted}
          onChangeText={brief => setSheet({...sheet,brief})}
          style={{padding:12,minHeight:76,maxHeight:160,fontSize:16,color:colors.ink,borderRadius:12,backgroundColor:colors.soft}} />
        {(sheet.brief?.length ?? 0) > 16000 && <Txt role="alert">Keep the question under 16,001 characters.</Txt>}
        {agents.filter(a => a.id !== agent?.id && !a.profile?.error).map(a => {
          const dm = threads.find(t => t.kind === 'dm' && t.agentId === a.id)
          const preferred = viaPaseo(model) ? undefined : a.profile?.consultModel
          const selected = preferred ?? (dm && canCoordinate(dm.model) && viaPaseo(dm.model) === viaPaseo(model) ? dm.model : model)
          return <Button key={a.id} disabled={(sheet.brief?.length ?? 0) > 16000} testID={'consult-' + a.id} label={a.name + ' · ' + selected}
            onPress={() => { choosePeer({brief:sheet.brief?.trim() || undefined, agentId:a.id, version:a.profile?.version ?? '', model:selected}); closeSheet() }} />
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
      {sheet?.kind === 'library' ? <LibrarySheet allowed={agent?.tools} key={key} client={client} narrow={narrow} selection={action} initialTool={sheet.tool}
        onPlay={(library, file) => void play({ library, name: file.name, revision: file.revision }, true, sheet.tool)}
        onClose={closeSheet} onUse={value => { select(value); closeSheet() }} /> : null}
      {sheet?.kind === 'files' && thread?.kind === 'project' ? (
        <FilesSheet approved={approvedDocument} onApprove={({file,text}) => client.submit({
          type:'approve', kind:'document', threadId:key, version:approvedDocument?.version ?? 0, name:file.name, text
        })} key={key} client={client} project={key} narrow={narrow} onClose={closeSheet} messages={threadMessages}
          onInsert={insert} />
      ) : null}
      {sheet?.kind === 'settings' ? (
        <SettingsSheet disconnect={disconnect} brand={brand} onBrand={name => { store.set('glyph.brand', name); setBrand(name) }}
          onCreated={id => {
            open(id)
            const agentId = client.getState().snapshot?.threads.find(t => t.id === id)?.agentId
            setSheet(agentId ? { kind: 'avatar', agentId, fromSettings: false } : null)
          }} client={client} narrow={narrow} onClose={closeSheet} theme={theme} onTheme={onTheme} agents={agents} onAvatar={(agentId) => setSheet({ kind: 'avatar', agentId, fromSettings: true })} />
      ) : null}
      {sheet?.kind === 'model' ? (
        <ModelSheet messages={threadMessages} client={client} narrow={narrow} onClose={closeSheet} model={model} onPick={(picked) => { setChosenModels((now) => ({ ...now, [key]: picked })); closeSheet() }} />
      ) : null}
      {sheet?.kind === 'avatar' && editing ? (
        <AgentSheet initialSection={sheet.section} client={client} key={editing.id}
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
        <Sheet title={'Send to ' + sheet.model + '?'} testID="review-send" narrow={narrow} tall onClose={closeSheet}
          footer={<View style={{ padding: 12, gap: 8 }}>
            {reviewIssue ? <Txt role="alert">{reviewIssue}</Txt> : null}
            <Button label="Send live" kind="primary" testID="send-live" disabled={Boolean(reviewIssue)}
              onPress={() => { closeSheet(); void send(sheet.prompt, sheet.history) }} />
          </View>}>
          {consult && <Txt>{peer?.name} · {consult.model} receives their profile and {consult.brief ? 'only this question' : 'your new message'}. Their answer is added to this request.{consult.brief ? '\n' + consult.brief : ''}</Txt>}
          {action?.visuals && <Txt>Includes sampled frames from the selected clips{action.references?.length ? ' and references' : ''}.</Txt>}
          <Txt tone="muted">Chat context for the selected connection. {action ? 'The tool also sends the selected file context described in Library. ' : ''} Your account’s usage limits and any extra usage settings apply.</Txt>
          {sheet.model.toLowerCase().includes('fable') ? <Txt tone="accent">Fable may use additional paid credits. Check your plan before sending.</Txt> : null}
          {providerFor(sheet.model) === 'google' ? <Txt tone="accent">Only proceed with your personal Google plan. Glyph checks for account quota, but can’t verify the plan. Antigravity can retain conversations and load local customizations.</Txt> : null}
          {contextMessages(threadMessages, thread).some(m => m.role === 'assistant' && m.status === 'completed' && providerFor(m.model)) ? (
            <View style={{ gap: 6 }}>
              <Txt weight="600">Conversation history</Txt>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                {(['fresh', 'provider', 'all'] as const).map(history =>
                  <Button key={history} testID={'history-' + history} kind={sheet.history === history ? 'primary' : 'soft'}
                    label={{ fresh: 'None', provider: 'This connection', all: 'All connections' }[history]}
                    onPress={() => setSheet({ ...sheet, history, prompt: promptFor(history) })} />)}
              </View>
              <Txt size={13} tone="muted">{sheet.history === 'all' ? 'Shares recent live turns from other connections with this one. ' : ''}Up to six exchanges. Agent instructions, active decisions, preferences and the project brief stay included.</Txt>
              {viaPaseo(sheet.model) && <Txt size={13} tone="muted" testID="paseo-context">{sheet.history !== 'provider' || action || consult || fact
                ? 'This request starts a separate Paseo session.'
                : 'If this context still matches, Glyph continues the same Paseo session and sends only your new message. Otherwise, or after the host restarts, it sends everything below to a new session. None always starts separately.'}</Txt>}
            </View>
          ) : null}
          <Txt selectable testID="review-prompt">{sheet.prompt}</Txt>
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

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 8 }}>
      <Txt role="heading" size={28} style={{ fontFamily: 'Georgia', textAlign: 'center' }}>{title}</Txt>
      {children ? <Txt tone="muted" style={{ textAlign: 'center' }}>{children}</Txt> : null}
    </View>
  )
}
