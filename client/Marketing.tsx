import { useMemo, useState, type ReactNode } from 'react'
import { Pressable, ScrollView, TextInput, View } from 'react-native'
import type { Approval, Message, Thread } from '../contracts'
import type { ClientState, GlyphClient } from './connection'
import { Avatar, Button, Icon, Txt, useColors } from './ui'

const WORKSPACE = 'marketing'
const MAX_TITLE = 120
const PREFERRED_AGENT = 'lola'

type Progress = { last?: Message; cut?: Message; approved?: Approval }

/** Latest reply and latest reviewable cut per project. A cut without saved edits cannot be approved, so it is not a draft. */
function progressOf(messages: Message[], approvals: Approval[]) {
  const all = new Map<string, Progress>()
  for (const message of messages) {
    const entry = all.get(message.threadId) ?? {}
    entry.last = message
    const artifact = message.role === 'assistant' && message.status === 'completed' ? message.result?.artifact : undefined
    if (artifact?.edits && artifact.revision) entry.cut = message
    all.set(message.threadId, entry)
  }
  for (const [threadId, entry] of all) {
    const cut = entry.cut?.result?.artifact
    // Any approval of this exact cut counts, even if the owner later went back to another one.
    entry.approved = cut && approvals.findLast((item) => item.threadId === threadId && item.kind === 'cut' &&
      item.name === cut.name && item.revision === cut.revision && (!item.artifact || item.artifact.library === cut.library))
  }
  return all
}

const dateOf = (at: number) => new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' })
const reason = (failure: unknown, fallback: string) => failure instanceof Error ? failure.message : fallback

type Props = {
  state: ClientState
  client: GlyphClient
  onOpen: (id: string, review?: boolean) => void
  narrow: boolean
}

export function Marketing({ state, client, onOpen, narrow }: Props) {
  const colors = useColors()
  const { agents, threads, messages, approvals } = state.snapshot!
  const [panel, setPanel] = useState<'new' | 'add' | null>(null)
  const [title, setTitle] = useState('')
  const [pickedAgent, setPickedAgent] = useState<string | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const [error, setError] = useState('')

  const progress = useMemo(() => progressOf(messages, approvals), [messages, approvals])
  const activity = (thread: Thread) => progress.get(thread.id)?.last?.createdAt ?? Infinity
  const byActivity = (a: Thread, b: Thread) => {
    const [left, right] = [activity(a), activity(b)]
    return left === right ? 0 : right > left ? 1 : -1
  }
  const projects = threads.filter((thread) => thread.kind === 'project')
  const videos = projects.filter((thread) => thread.workspaceId === WORKSPACE).sort(byActivity)
  const active = videos.filter((thread) => !thread.work?.archived)
  const archived = videos.filter((thread) => thread.work?.archived)
  const available = projects.filter((thread) => !thread.workspaceId).sort(byActivity)
  const review = active.filter((thread) => {
    const entry = progress.get(thread.id)
    return entry?.cut && !entry.approved
  })

  // The outbox outlives this pane, so returning here cannot hide or repeat a waiting request.
  const waiting = state.status === 'live' ? 'Saving…' : 'Waiting to reconnect'
  const creating = state.outbox.some(({ command }) => command.type === 'createProject' && command.workspaceId === WORKSPACE)
  const moving = (id: string) => state.outbox.some(({ command }) => command.type === 'moveProject' && command.threadId === id)

  const agent = agents.find(({ id }) => id === pickedAgent)
    ?? agents.find(({ name }) => name.trim().toLowerCase() === PREFERRED_AGENT) ?? agents[0]
  const name = title.trim()
  const tooLong = name.length > MAX_TITLE

  const create = async () => {
    if (!agent || !name || tooLong || creating) return
    setError('')
    try {
      const { threadId } = await client.submit({ type: 'createProject', workspaceId: WORKSPACE, title: name, agentId: agent.id })
      setTitle('')
      setPanel(null)
      if (threadId) onOpen(threadId)
    } catch (failure) {
      setError(reason(failure, 'The project could not be created.'))
    }
  }
  const move = async (thread: Thread, workspaceId: typeof WORKSPACE | null) => {
    if (moving(thread.id)) return
    setError('')
    try {
      await client.submit({ type: 'moveProject', threadId: thread.id, workspaceId })
    } catch (failure) {
      setError(reason(failure, 'The project could not be moved.'))
    }
  }
  const toggle = (next: 'new' | 'add') => {
    setError('')
    setPanel(panel === next ? null : next)
  }

  const describe = (thread: Thread) => {
    const { last, cut, approved } = progress.get(thread.id) ?? {}
    const status = last?.status === 'queued' || last?.status === 'running' ? 'Working'
      : last?.status === 'unknown' ? 'Outcome unknown'
        : last?.result?.error ? 'Last reply failed'
          : approved ? `Cut v${approved.version} approved`
            : cut ? 'Draft ready' : last ? 'In progress' : 'Not started'
    return [agents.find(({ id }) => id === thread.agentId)?.name, status, last && dateOf(last.createdAt)].filter(Boolean).join(' · ')
  }

  const row = (thread: Thread, testID: string, detail: string, options: { onPress?: () => void; trailing?: ReactNode } = {}) => {
    const index = agents.findIndex(({ id }) => id === thread.agentId)
    const content = <>
      {agents[index] ? <Avatar emoji={agents[index].avatar} index={index} size={32} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Txt numberOfLines={1} weight="600">{thread.title}</Txt>
        <Txt numberOfLines={1} size={12.5} tone="muted">{detail}</Txt>
      </View>
    </>
    const layout = { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 13 } as const
    return (
      <View key={thread.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        {options.onPress ? (
          <Pressable role="button" aria-label={`Open ${thread.title}, ${detail}`} testID={testID} onPress={options.onPress}
            style={(press) => [layout, { outlineColor: colors.accent, backgroundColor: press.pressed || (press as { hovered?: boolean }).hovered ? colors.soft : 'transparent' }]}>
            {content}
          </Pressable>
        ) : <View testID={testID} style={layout}>{content}</View>}
        {options.trailing}
      </View>
    )
  }

  const project = (thread: Thread) => row(thread, `marketing-project-${thread.id}`, describe(thread), {
    onPress: () => onOpen(thread.id),
    trailing: (
      <Button label={`Remove ${thread.title} from Marketing. The project is kept.`} testID={`marketing-remove-${thread.id}`}
        disabled={moving(thread.id)} onPress={() => void move(thread, null)}>
        <Txt size={12.5} tone="muted">{moving(thread.id) ? waiting : 'Remove'}</Txt>
      </Button>
    ),
  })

  const heading = (text: string) => <Txt role="heading" size={12} weight="600" tone="muted" style={{ paddingHorizontal: 10, marginBottom: 4 }}>{text}</Txt>
  const panelStyle = { gap: 12, padding: narrow ? 14 : 18, borderRadius: 16, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line } as const

  return (
    <ScrollView testID="marketing-pane" style={{ flex: 1 }} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: narrow ? 12 : 28, paddingTop: narrow ? 12 : 24, paddingBottom: 40, gap: 24 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingLeft: 10 }}>
        <Txt role="heading" size={17} weight="600" style={{ flex: 1, minWidth: 120 }}>Video projects</Txt>
        {available.length || panel === 'add' ? <Button label={panel === 'add' ? 'Done' : 'Add existing'} tone="muted" testID="marketing-add" onPress={() => toggle('add')} /> : null}
        <Button label="New video" icon="plus" kind={panel === 'new' ? 'soft' : 'primary'} testID="marketing-new" onPress={() => toggle('new')} />
      </View>

      {error ? <Txt role="alert" testID="marketing-error" tone="accent" style={{ paddingHorizontal: 10 }}>{error}</Txt> : null}

      {panel === 'new' ? (
        <View role="group" aria-label="New video project" style={panelStyle}>
          <TextInput autoFocus aria-label="Video project name" testID="marketing-title" placeholder="What’s the video?" placeholderTextColor={colors.muted}
            value={title} onChangeText={setTitle} editable={!creating} onSubmitEditing={() => void create()} returnKeyType="done"
            style={{ minHeight: 46, paddingHorizontal: 13, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.base, color: colors.ink, fontSize: 16 }} />
          {agents.length ? (
            <View role="radiogroup" aria-label="Agent" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {agents.map((item, index) => {
                const checked = item.id === agent?.id
                return (
                  <Pressable key={item.id} role="radio" aria-checked={checked} aria-label={`${item.name}, ${item.role}`} testID={`marketing-agent-${item.id}`}
                    disabled={creating} onPress={() => setPickedAgent(item.id)}
                    style={{ minHeight: 40, paddingLeft: 7, paddingRight: 13, borderRadius: 20, borderWidth: 1, borderColor: checked ? colors.accent : colors.line, backgroundColor: checked ? colors.soft : 'transparent', flexDirection: 'row', alignItems: 'center', gap: 8, outlineColor: colors.accent }}>
                    <Avatar emoji={item.avatar} index={index} size={26} />
                    <Txt size={13} weight={checked ? '600' : '400'}>{item.name}</Txt>
                  </Pressable>
                )
              })}
            </View>
          ) : <Txt size={13} tone="muted">Add an agent before creating a video project.</Txt>}
          {tooLong ? <Txt role="alert" size={13} tone="accent">Use a name of {MAX_TITLE} characters or fewer.</Txt> : null}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
            <Button label="Cancel" tone="muted" testID="marketing-cancel" onPress={() => toggle('new')} />
            <Button kind="primary" label={creating ? waiting : 'Create project'} testID="marketing-create" disabled={creating || !agent || !name || tooLong} onPress={() => void create()} />
          </View>
        </View>
      ) : null}

      {panel === 'add' ? (
        <View role="group" aria-label="Add an existing project" style={[panelStyle, { gap: 2 }]}>
          {available.length ? available.map((thread) => row(thread, `marketing-available-${thread.id}`,
            `${describe(thread)}${thread.work?.archived ? ' · Archived' : ''}`, {
              trailing: <Button kind="soft" label={`Add ${thread.title} to Marketing`} testID={`marketing-add-${thread.id}`} disabled={moving(thread.id)} onPress={() => void move(thread, WORKSPACE)}>
                <Txt size={13} weight="500">{moving(thread.id) ? waiting : 'Add'}</Txt>
              </Button>,
            })) : <Txt tone="muted">Every project already has a place.</Txt>}
        </View>
      ) : null}

      {review.length ? (
        <View testID="marketing-review" style={{ gap: 2 }}>
          {heading(`Ready for review · ${review.length}`)}
          {review.map((thread) => {
            const cut = progress.get(thread.id)!.cut!
            return row(thread, `marketing-review-${thread.id}`, `${cut.result!.artifact!.name} · ${dateOf(cut.createdAt)}`, {
              onPress: () => onOpen(thread.id, true),
              trailing: <View style={{ paddingHorizontal: 12 }}><Icon name="forward" size={14} color={colors.accent} /></View>,
            })
          })}
        </View>
      ) : null}

      {active.length ? <View style={{ gap: 2 }}>{heading('Active')}{active.map(project)}</View> : (
        <View testID="marketing-empty" style={{ paddingHorizontal: 10, paddingVertical: 20, gap: 4 }}>
          <Txt weight="600">{archived.length ? 'No active videos' : 'No videos yet'}</Txt>
          <Txt tone="muted">Start a new video{available.length ? ' or add a project you already have' : ''}. Drafts that need your review will show up here.</Txt>
        </View>
      )}

      {archived.length ? (
        <View style={{ gap: 2 }}>
          <Pressable role="button" aria-expanded={showArchived} testID="marketing-archived" onPress={() => setShowArchived(!showArchived)}
            style={{ minHeight: 40, justifyContent: 'center', paddingHorizontal: 10, borderRadius: 11, outlineColor: colors.accent }}>
            <Txt size={12} weight="600" tone="muted">Archived · {archived.length} {showArchived ? '▾' : '▸'}</Txt>
          </Pressable>
          {showArchived ? archived.map(project) : null}
        </View>
      ) : null}
    </ScrollView>
  )
}
