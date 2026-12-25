import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Pressable, useWindowDimensions, View } from 'react-native'
import { modelLabel, providerFor, viaPaseo, type Delegation, type Message } from '../contracts'
import type { ClientState } from './connection'
import { Avatar, Button, Icon, Sheet, Txt, useColors } from './ui'
import { Segments, UsagePanel } from './UsagePanel'
import { costText, reportUsage, tokenText } from './usageTotals'

const RECENT_FOR = 24 * 60 * 60 * 1000
const RECENT_LIMIT = 8

const delegationsOf = (message: Message) => message.result?.delegations ?? []
/** Pending while it has neither text nor error. */
const isPending = (item: Delegation) => item.text == null && item.error == null
const isActive = ({ status }: Message) => status === 'queued' || status === 'running'

/** Every unsettled reply stays listed so it can be stopped. Settled work is the latest reply per thread. */
function collect(messages: Message[], now: number) {
  const active: Message[] = []
  const unknown: Message[] = []
  const latest = new Map<string, Message>()
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    if (isActive(message)) active.push(message)
    else if (message.status === 'unknown') unknown.push(message)
    else latest.set(message.threadId, message)
  }
  for (const { threadId } of [...active, ...unknown]) latest.delete(threadId)
  const settled = [...latest.values()].filter(({ createdAt }) => now - createdAt < RECENT_FOR).sort((a, b) => b.createdAt - a.createdAt)
  return {
    active,
    attention: [...unknown, ...settled.filter(({ result }) => result?.error).slice(0, RECENT_LIMIT)],
    recent: settled.filter(({ result }) => !result?.error).slice(0, RECENT_LIMIT),
  }
}

function stageOf(message: Message) {
  if (message.status === 'unknown') return 'Outcome unknown'
  if (message.result?.error) return 'Failed'
  if (message.status === 'completed') return 'Finished'
  if (message.status === 'canceled') return viaPaseo(message.model) ? 'Stopped waiting' : 'Stopped'
  if (message.status === 'queued') return 'Queued'
  const delegations = delegationsOf(message)
  if (delegations.some(isPending)) return `Consulting specialists, ${delegations.filter((item) => !isPending(item)).length} of ${delegations.length} back`
  return message.text ? 'Writing' : 'Working'
}

function detailOf(message: Message) {
  if (message.status === 'unknown') {
    return providerFor(message.model) ? 'Reply lost. This request may have used your allowance.' : 'Checking without running it again.'
  }
  if (message.result?.error) return message.result.error
  if (message.status === 'canceled' && viaPaseo(message.model)) return 'Check Paseo before retrying.'
  return isActive(message) ? '' : message.text.trim()
}

/** Only reported figures. A reply with none adds nothing to its row. */
function usageOf(message: Message) {
  const { total } = reportUsage([message])
  return [total.tokens.some && tokenText(total, true), total.api.some && `${costText(total)} API equivalent`].filter(Boolean).join(' · ')
}

function elapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  if (!minutes) return `${seconds}s`
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function clock(at: number, now: number) {
  const date = new Date(at)
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return date.toDateString() === new Date(now).toDateString() ? time
    : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`
}

type Props = {
  state: ClientState
  onOpen(threadId: string): void
  onCancel(message: Message): void
}

export function Activity({ state, onOpen, onCancel }: Props) {
  const colors = useColors()
  // Matches the breakpoint in App.
  const narrow = useWindowDimensions().width < 760
  const { agents, threads, messages } = state.snapshot!
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'work' | 'usage'>('work')
  const [now, setNow] = useState(Date.now)
  const { active, attention, recent } = useMemo(() => collect(messages, Date.now()), [messages, open])
  const live = state.status === 'live'
  const ticking = open && live && active.length > 0
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])

  const describe = (threadId: string) => {
    const thread = threads.find(({ id }) => id === threadId)
    const index = agents.findIndex(({ id }) => id === thread?.agentId)
    const agent = agents[index]
    const title = thread?.kind === 'dm' ? agent?.name ?? thread.title : thread?.title ?? 'Conversation'
    return { title, agent, index, owner: thread?.kind === 'dm' ? undefined : agent?.name }
  }

  const only = active.length === 1 ? active[0] : undefined
  const summary = [
    attention.length ? `${attention.length} ${attention.length === 1 ? 'needs' : 'need'} attention` : '',
    only ? `${describe(only.threadId).title}: ${stageOf(only)}` : active.length ? `${active.length} active` : '',
    !attention.length && !active.length && recent[0] ? `${describe(recent[0].threadId).title}: ${stageOf(recent[0])}` : '',
  ].filter(Boolean).join(' · ')

  const hasLive = useMemo(() => messages.some(({ role, model }) => role === 'assistant' && providerFor(model)), [messages])

  const row = (message: Message) => {
    const { title, agent, index, owner } = describe(message.threadId)
    const running = isActive(message)
    const stoppable = running || message.status === 'unknown'
    const stopping = state.outbox.some(({ command }) => command.type === 'cancel' && command.messageId === message.id)
    const stage = stopping ? live ? 'Stopping…' : 'Will stop when reconnected' : stageOf(message)
    const detail = detailOf(message)
    const usage = usageOf(message)
    const alert = message.status === 'unknown' || Boolean(message.result?.error)
    // createdAt is when the request was made. The host does not report a finish time.
    const time = running && live ? elapsed(now - message.createdAt) : `Started ${clock(message.createdAt, now)}`
    const model = modelLabel(message.model) + (providerFor(message.model) ? '' : ' · simulated')
    return (
      <View key={message.id} testID={`activity-${message.id}`} style={{ borderRadius: 14, backgroundColor: colors.soft, padding: 4 }}>
        <View style={running ? { flexDirection: 'row', alignItems: 'center' } : undefined}>
          <Pressable
            role="button" aria-label={`Open ${title}, ${stage}`} testID={`activity-open-${message.id}`}
            onPress={() => { setOpen(false); onOpen(message.threadId) }}
            style={(press) => ({
              flex: running ? 1 : undefined, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, padding: 8, borderRadius: 11, outlineColor: colors.accent,
              backgroundColor: press.pressed || (press as { hovered?: boolean }).hovered ? colors.soft : 'transparent',
            })}
          >
            {agent ? <Avatar emoji={agent.avatar} index={index} size={32} /> : null}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Txt numberOfLines={1} weight="600">{title}</Txt>
              <Txt size={12.5} tone={alert || running ? 'accent' : 'muted'} testID={`activity-stage-${message.id}`}>{stage}</Txt>
              <Txt size={12} tone="muted">{[owner && `With ${owner}`, model, time].filter(Boolean).join(' · ')}</Txt>
              {usage ? <Txt size={12} tone="muted">{usage}</Txt> : null}
              {message.result?.recovered ? <Txt size={12.5} weight="500" testID={`activity-recovered-${message.id}`}>Recovered after the Glyph host was interrupted.</Txt> : null}
              {detail ? <Txt numberOfLines={alert ? 4 : 1} size={12.5} tone={alert ? 'ink' : 'muted'}>{detail}</Txt> : null}
            </View>
            {stoppable ? null : <Icon name="forward" size={14} color={colors.muted} />}
          </Pressable>
          {stoppable ? (
            <Button label={`${running ? 'Stop' : 'Stop waiting for'} ${title}`} icon="stop" kind="soft" disabled={stopping}
              testID={`activity-stop-${message.id}`} hitSlop={4} onPress={() => onCancel(message)} style={running ? { marginHorizontal: 6 } : { margin: 8, marginTop: 4 }}>
              <Txt weight="500">{running ? 'Stop' : 'Stop waiting'}</Txt>
            </Button>
          ) : null}
        </View>
        {delegationsOf(message).map((item, position) => {
          const outcome = item.error != null ? 'Failed' : item.text != null ? 'Returned' : running ? 'Working' : 'No result'
          return (
            <View key={position} testID={`activity-delegation-${message.id}-${position}`}
              style={{ marginLeft: 22, marginRight: 8, marginBottom: 8, paddingLeft: 12, borderLeftWidth: 1.5, borderColor: colors.line }}>
              <Txt size={12.5} weight="600">{item.name} <Txt size={12.5} tone={outcome === 'Returned' ? 'muted' : 'accent'}>{outcome}</Txt></Txt>
              <Txt size={12} tone="muted">{modelLabel(item.model)}</Txt>
              <Txt numberOfLines={2} size={12.5} tone="muted">{item.brief}</Txt>
              {item.error ? <Txt numberOfLines={3} size={12.5}>{item.error}</Txt> : null}
            </View>
          )
        })}
      </View>
    )
  }

  const section = (title: string, items: Message[]): ReactNode => items.length > 0 && (
    <View style={{ gap: 8 }}>
      <Txt role="heading" size={12} weight="600" tone="muted">{title}</Txt>
      {items.map(row)}
    </View>
  )

  return (
    <>
      {summary || hasLive ? (
        <View style={{ borderTopWidth: 1, borderColor: colors.line, padding: 8 }}>
          <Pressable
            role="button" aria-label={`Activity, ${summary || 'View usage'}`} testID="open-activity"
            onPress={() => { setNow(Date.now()); setView(summary ? 'work' : 'usage'); setOpen(true) }}
            style={(press) => ({
              flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 13, outlineColor: colors.accent,
              backgroundColor: press.pressed || (press as { hovered?: boolean }).hovered ? colors.soft : 'transparent',
            })}
          >
            <View aria-hidden style={{ width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: attention.length ? colors.hot : colors.soft }}>
              {attention.length ? <Txt size={12.5} weight="700" tone="onHot">!</Txt>
                : active.length ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent }} />
                : <Icon name="check" size={13} color={colors.muted} />}
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Txt size={13} weight="600">Activity</Txt>
              <Txt numberOfLines={1} size={12.5} tone="muted" testID="activity-summary">{summary || 'View usage'}</Txt>
            </View>
            <Icon name="up" size={14} color={colors.muted} />
          </Pressable>
        </View>
      ) : null}
      {open ? (
        <Sheet title="Activity" testID="activity-sheet" tall narrow={narrow} page={view} onClose={() => setOpen(false)}
          header={<View style={{ paddingHorizontal: 22, paddingVertical: 8 }}>
            <Segments label="Activity view" testID="activity-view" items={[{ id: 'work', label: 'Work' }, { id: 'usage', label: 'Usage' }]} value={view} onChange={(next) => setView(next)} />
          </View>}>
          {live ? null : <Txt size={12.5} tone="muted" testID="activity-offline">Not connected. Showing the last known state.</Txt>}
          {view === 'usage' ? (
            <UsagePanel messages={messages} titleOf={(threadId) => describe(threadId).title} onOpen={(threadId) => { setOpen(false); onOpen(threadId) }} />
          ) : <>
            {section('Needs attention', attention)}
            {section('Active', active)}
            {section('Recent', recent)}
            {summary ? null : <Txt tone="muted">No recent activity.</Txt>}
          </>}
        </Sheet>
      ) : null}
    </>
  )
}
