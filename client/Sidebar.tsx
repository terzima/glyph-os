import { useState, type ReactNode } from 'react'
import { Pressable, ScrollView, View } from 'react-native'
import { modelLabel, providerFor, type Message, type Thread } from '../contracts'
import { Activity } from './Activity'
import { draftText, type ClientState } from './connection'
import { Avatar, Button, currentPage, Logo, Txt, useColors } from './ui'

type Props = {
  brand: string
  state: ClientState
  currentId: string | null
  onOpen(threadId: string): void
  onMarketing(): void
  narrow: boolean
  onNewChat(): void
  onSettings(): void
  onCancel(message: Message): void
}

export function Sidebar({ brand, state, currentId, onOpen, onMarketing, narrow, onNewChat, onSettings, onCancel }: Props) {
  const colors = useColors()
  const { agents, threads, messages } = state.snapshot!
  const [showArchived, setShowArchived] = useState(false)
  const projects = threads.filter((thread) => thread.kind === 'project' && !thread.work?.archived)
  const videos = projects.filter(thread => thread.workspaceId === 'marketing')
  const other = projects.filter(thread => !thread.workspaceId)
  const archived = threads.filter((thread) => thread.work?.archived)
  const chats = threads.filter((thread) => thread.kind === 'chat')

  const preview = (thread: Thread) => {
    const draft = draftText(state, thread.id).trim()
    if (draft) return `Draft: ${draft}`
    const last = messages.filter((message) => message.threadId === thread.id).at(-1)
    if (last?.status === 'queued' || last?.status === 'running') return 'Replying…'
    return last?.role === 'assistant' ? last.text.slice(0, 300).replace(/^#{1,6} +/gm, '').replace(/(\*\*|~~|`)/g, '') : last?.text
  }

  const row = (thread: Thread, name: string, testID: string, fallback: string, lead: ReactNode) => {
    const selected = thread.id === currentId
    return (
      <Pressable
        key={thread.id} role="button" aria-label={`${name}, ${fallback}`} testID={testID} onPress={() => onOpen(thread.id)} {...currentPage(selected)}
        style={(press) => ({
          flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 13,
          backgroundColor: selected || press.pressed || (press as { hovered?: boolean }).hovered ? colors.soft : 'transparent',
        })}
      >
        {lead}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Txt numberOfLines={1} weight="600" tone={selected ? 'accent' : 'ink'}>{name}</Txt>
          <Txt numberOfLines={1} size={12.5} tone="muted">{preview(thread) || fallback}</Txt>
        </View>
      </Pressable>
    )
  }

  const project = (thread: Thread) => {
    const index = agents.findIndex(({ id }) => id === thread.agentId)
    const agent = agents[index]
    return row(thread, thread.title, `project-${thread.id}`, `${agent ? `With ${agent.name}` : 'Project'}${thread.work?.archived ? ', archived' : ''}`,
      <Lead>{agent ? <Avatar emoji={agent.avatar} index={index} size={28} /> : null}</Lead>)
  }

  const chat = (thread: Thread) => {
    const index = agents.findIndex(({ id }) => id === thread.agentId)
    const agent = agents[index]
    const model = modelLabel(thread.model) + (providerFor(thread.model) ? '' : ' · simulated')
    return row(thread, thread.title, `chat-${thread.id}`, agent ? `Chat with ${agent.name}` : model, <Lead>{agent ? <Avatar emoji={agent.avatar} index={index} size={28} />
      : <View style={{ width: 20, height: 17, borderWidth: 1.7, borderColor: colors.muted, borderRadius: 7, borderBottomLeftRadius: 1 }} />}</Lead>)
  }

  const section = (title: string, rows: ReactNode[]) => rows.length > 0 && (
    <View style={{ marginTop: 20, gap: 2 }}>
      <Txt role="heading" size={12} weight="600" tone="muted" style={{ paddingHorizontal: 10, marginBottom: 4 }}>{title}</Txt>
      {rows}
    </View>
  )

  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 10, paddingTop: 14, paddingBottom: 6 }}>
        <Logo />
        <Txt numberOfLines={1} testID="workspace-name" size={17} weight="700" style={{ flex: 1, letterSpacing: -0.5 }}>{brand}</Txt>
        <Button label="Settings" icon="settings" iconOnly tone="muted" testID="open-settings" onPress={onSettings} />
        <Button label="New chat" icon="plus" iconOnly tone="accent" kind="soft" testID="new-chat" onPress={onNewChat} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 10, paddingTop: 8, paddingBottom: 24 }}>
        <Txt role="heading" size={12} weight="600" tone="muted" style={{paddingHorizontal:10,marginBottom:4}}>{narrow ? 'Chats' : 'Agents'}</Txt>
        <View style={{ gap: 2 }} testID="agent-list">
          {agents.map((agent, index) => {
            const dm = threads.find((thread) => thread.kind === 'dm' && thread.agentId === agent.id)
            return dm && row(dm, agent.name, `agent-${agent.id}`, agent.role, <Avatar emoji={agent.avatar} index={index} />)
          })}
        </View>
        {!narrow && section('Workspaces', [
          <Button key="marketing" label="Marketing" icon="folder" testID="workspace-marketing" onPress={onMarketing}
            kind={currentId === 'marketing' || videos.some(t=>t.id===currentId) ? 'soft' : 'plain'}
            style={{justifyContent:'flex-start',paddingHorizontal:12,gap:12}}>
            <Txt weight="600" style={{flex:1}}>Marketing</Txt><Txt tone="muted" size={13}>{videos.length}</Txt>
          </Button>,
        ])}
        {section('Projects', other.map(project))}
        {section('Chats', chats.map(chat))}
        {archived.length ? (
          <View style={{ marginTop: 20, gap: 2 }}>
            <Pressable role="button" aria-expanded={showArchived} testID="toggle-archived" onPress={() => setShowArchived(!showArchived)}
              style={{ minHeight: 40, justifyContent: 'center', paddingHorizontal: 10 }}>
              <Txt size={12} weight="600" tone="muted">Archived · {archived.length} {showArchived ? '▾' : '▸'}</Txt>
            </Pressable>
            {showArchived ? archived.map(project) : null}
          </View>
        ) : null}
      </ScrollView>
      <Activity state={state} onOpen={onOpen} onCancel={onCancel} />
      {narrow && <View style={{padding:8,flexDirection:'row',alignItems:'center',borderTopWidth:1,borderColor:colors.line}}>
        <Txt weight="600" tone="accent" style={{flex:1,textAlign:'center'}}>Chats</Txt>
        <Button label="Workspaces" icon="folder" testID="workspace-marketing" onPress={onMarketing} style={{flex:1}} />
      </View>}
    </>
  )
}

const Lead = ({ children }: { children: ReactNode }) => <View style={{ width: 38, alignItems: 'center' }}>{children}</View>
