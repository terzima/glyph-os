import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AccessibilityInfo, Platform, ScrollView, TextInput, View, type ScrollViewInstance } from 'react-native'
import { useDictation, type Speech } from './useDictation'
import { modelId, providerFor, viaPaseo, type Agent, type Artifact, type Message, type Model, type Step, type Task } from '../contracts'
import { host, growingInput } from './platform'
import { Download } from './Download'
import type { GlyphClient } from './connection'
import { Markdown } from './Markdown'
import { copyText } from './platformClipboard'
import { Button, Icon, Txt, useColors } from './ui'

export const COLUMN = { width: '100%', maxWidth: 780, alignSelf: 'center' } as const

const statusText: Record<Message['status'], string> = {
  queued: 'Queued',
  running: 'Writing…',
  completed: '',
  canceled: 'Stopped',
  unknown: 'Outcome unknown. Checking without running it again',
}

type MessagesProps = {
  client: GlyphClient
  messages: Message[]
  /** Text accepted on this device that the host has not confirmed. */
  pending: { id: string; text: string }[]
  agent: Agent | undefined
  offline: boolean
  empty: ReactNode
  projectFor(message: Message): string | undefined
  onOpenProject(threadId: string): void
  /** An unknown outcome holds up the thread until it resolves or the person gives up on it. */
  onReview(artifact: Artifact): void
  onReveal(library: string, name: string): void
  onCancel(message: Message): void
}

export function Messages({ client, messages, pending, agent, offline, empty, projectFor, onOpenProject, onCancel, onReveal, onReview }: MessagesProps) {
  const scroll = useRef<ScrollViewInstance>(null)
  const [evidence, showEvidence] = useState<string>()
  const pinned = useRef(true)

  const action = (message: Message) => {
    if (message.status === 'unknown') return <Button label="Stop waiting" tone="accent" testID={`cancel-${message.id}`} onPress={() => onCancel(message)} style={compact} />
    const project = projectFor(message)
    if (project) return <Button label="Open project" tone="accent" icon="forward" testID={`open-project-${message.id}`} onPress={() => onOpenProject(project)} style={compact} />
    return null
  }

  return (
    <ScrollView
      ref={scroll} testID="messages" style={{ flex: 1 }} keyboardShouldPersistTaps="handled" scrollEventThrottle={50}
      contentContainerStyle={{ flexGrow: 1, padding: 18 }}
      onContentSizeChange={() => pinned.current && scroll.current?.scrollToEnd({ animated: false })}
      onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
        pinned.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 80
      }}
    >
      <View style={[COLUMN, { flexGrow: 1, gap: 14 }]}>
        {!messages.length && !pending.length ? empty : null}
        {messages.map((message) => {
          const mine = message.role === 'user'
          const result = message.result
          const live = !mine && message.status === 'running' && viaPaseo(message.model) && Boolean(message.text)
          const partial = !mine && message.status === 'canceled' && viaPaseo(message.model) && Boolean(message.text)
          const status = live ? 'Live · not final'
            : message.status === 'unknown' && providerFor(message.model)
            ? 'Reply lost. This request may have used your allowance. Stop waiting to continue.'
            : result?.error ?? (message.status === 'canceled' && viaPaseo(message.model) ? 'Stopped waiting. Check Paseo before retrying.'
            : message.status === 'running' && message.text && providerFor(message.model) ? '' : statusText[message.status])
          const usage = [
            result?.inputTokens != null && result.inputTokens + ' in',
            result?.outputTokens != null && result.outputTokens + ' out',
            result?.contextTokens != null && 'Context ' + result.contextTokens.toLocaleString() +
              (result.contextWindow ? ' / ' + result.contextWindow.toLocaleString() : '') + ' tokens',
            result?.compactions && 'Context compacted' + (result.compactions > 1 ? ' ×' + result.compactions : ''),
          ].filter(Boolean).join(' · ')
          const observed = providerFor(message.model) ? result?.model ? 'Answered by ' + result.model : message.status === 'completed' ? 'Model unreported' : '' : 'simulated'
          const price = result?.apiUsd != null ? '~$' + result.apiUsd.toFixed(4) + ' API equivalent' : ''
          const meta = mine ? (message.status === 'unknown' ? status : '') : [message.model, result?.session === 'continued' ? 'Session continued' : result?.session === 'new' ? 'New session' : '', observed, usage, price, partial && 'Not a final answer', status].filter(Boolean).join(' · ')
          // Each update the agent wrote stays on screen as its own short message while the run goes on.
          const updates = message.status === 'running' ? result?.steps?.filter(({ state }) => state === 'note').map(({ label }) => label) ?? [] : []
          if (updates.at(-1) === message.text) updates.pop()
          return (
            <Bubble key={message.id} testID={`message-${message.id}`} mine={mine} earlier={updates} author={mine ? 'You' : agent?.name ?? (providerFor(message.model) ? 'Assistant' : 'Simulated assistant')} text={message.text || (result?.error ? 'Request failed' : status ? '…' : '')}>
              {message.text ? <CopyButton label="Copy message" text={message.text} testID={`copy-${message.id}`} /> : null}
              {meta ? <Txt size={12} tone={live ? 'accent' : 'muted'} testID={`status-${message.id}`} style={{ paddingHorizontal: 4 }}>{meta}</Txt> : null}
              {result?.steps?.length || result?.plan?.length ? <Steps id={message.id} steps={result.steps ?? []} plan={result.plan} running={message.status === 'running'} /> : null}
              {result?.toolCalls?.length ? <Txt size={12} tone="muted" testID="tool-receipt">Used {result.toolCalls.join(' · ')}</Txt> : null}
              {result?.delegations?.map((job, index) => {
                const key = message.id + '-' + index
                const visible = evidence === key
                const stage = job.error ? 'Failed' : job.text ? 'Returned' : message.status === 'running' ? 'Working' : 'Unconfirmed'
                return <View key={key} style={{ gap: 6 }}>
                  <Button label={job.name + ' · ' + stage + ' · ' + (visible ? 'Hide' : 'Details')} kind="soft"
                    testID={'delegation-' + index} onPress={() => showEvidence(visible ? undefined : key)} />
                  {visible && <>
                    <Txt size={12} tone="muted">{[job.model, job.inputTokens != null && job.inputTokens + ' in',
                      job.outputTokens != null && job.outputTokens + ' out', job.apiUsd != null && '~$' + job.apiUsd.toFixed(4),
                      ...job.toolCalls ?? []].filter(Boolean).join(' · ')}</Txt>
                    <Txt weight="600">Assignment</Txt>
                    <Txt selectable>{job.brief}</Txt>
                    {job.error && <Txt>{job.error}</Txt>}
                    {job.text && <>
                      <Markdown text={job.text} />
                      <CopyButton label={'Copy answer from ' + job.name} text={job.text} testID={'copy-delegation-' + key} />
                    </>}
                  </>}
                </View>
              })}
              {result?.advice && <>
                <Button label={(evidence === message.id ? 'Hide' : 'View') + ' advice · ' + result.advice.name + ' · ' + result.advice.model}
                  testID="consult-evidence" onPress={() => showEvidence(evidence === message.id ? undefined : message.id)} />
                {evidence === message.id && <>
                  <Markdown text={result.advice.text} />
                  <CopyButton label={`Copy advice from ${result.advice.name}`} text={result.advice.text} testID={`copy-advice-${message.id}`} />
                </>}
              </>}
              {result?.artifact?.revision ? <Button kind="soft" label="Review draft" testID="review-artifact"
                onPress={() => onReview(result.artifact!)} /> : null}
              {result?.artifact?.revision ? <Download client={client} library={result.artifact.library} name={result.artifact.name} revision={result.artifact.revision} /> : null}
              {host && result?.artifact ? <Button label="Show in Finder" tone="accent" testID="show-artifact"
                onPress={() => onReveal(result.artifact!.library, result.artifact!.name)} /> : null}
              {action(message)}
            </Bubble>
          )
        })}
        {pending.map(({ id, text }) => (
          <Bubble key={id} testID={`pending-${id}`} mine author="You" text={text}>
            <CopyButton label="Copy message" text={text} testID={`copy-${id}`} />
            <Txt size={12} tone="muted">{offline ? 'Waiting to reconnect. Saved on this device.' : 'Sending…'}</Txt>
          </Bubble>
        ))}
      </View>
    </ScrollView>
  )
}

const compact = { minHeight: 32, minWidth: 32, paddingHorizontal: 6 }
const MONO = Platform.select({ web: 'ui-monospace, Menlo, monospace', ios: 'Menlo', default: 'monospace' })

/** Follows a run under the agent's own updates: its plan with ticks, and the exact actions behind a button. */
function Steps({ id, steps, plan = [], running }: { id: string; steps: Step[]; plan?: Task[]; running: boolean }) {
  const colors = useColors()
  const [open, setOpen] = useState(false)
  const actions = steps.filter(({ state }) => state !== 'note')
  const done = plan.filter(({ state }) => state === 'done').length
  const count = actions.length + (actions.length === 1 ? ' action' : ' actions')
  const stage = (state: Step['state']) => state === 'running' ? running ? 'Now' : 'Unconfirmed'
    : state === 'failed' ? 'Failed' : state === 'canceled' ? 'Stopped' : ''
  const summary = running || open
  return (
    <View testID={'steps-' + id} style={{ width: '100%', maxWidth: '88%', gap: 8, paddingHorizontal: 4 }}>
      {summary && plan.length ? <View testID={'plan-' + id} style={{ gap: 4 }}>
        <Txt size={12} weight="600" tone="muted" testID={'plan-title-' + id}>Plan · {done} of {plan.length} done</Txt>
        {plan.map((task, index) => {
          const now = running && task.state === 'active'
          return (
            <View key={index} testID={'task-' + index} accessibilityLabel={(task.state === 'done' ? 'Done: ' : now ? 'In progress: ' : 'To do: ') + task.text} style={{ flexDirection: 'row', gap: 8 }}>
              {/* An open ring to do, half filled while in progress, filled with a tick when done. */}
              <View style={{ width: 14, height: 14, marginTop: 2, borderRadius: 7, borderWidth: 1.5, overflow: 'hidden', alignItems: 'center', justifyContent: 'center',
                borderColor: task.state === 'done' || now ? colors.accent : colors.muted, backgroundColor: task.state === 'done' ? colors.accent : 'transparent' }}>
                {task.state === 'done' ? <Icon name="check" color={colors.base} size={9} />
                  : now ? <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '50%', backgroundColor: colors.accent }} /> : null}
              </View>
              <Txt size={13} weight={now ? '600' : undefined} tone={task.state === 'done' ? 'muted' : undefined} style={{ flex: 1 }}>{task.text}</Txt>
            </View>
          )
        })}
      </View> : null}
      <Button kind="soft" testID={'steps-toggle-' + id} onPress={() => setOpen(!open)} style={[compact, { alignSelf: 'flex-start', paddingHorizontal: 10 }]}
        label={(running ? [open ? 'Hide details' : 'Show details', count]
          : [plan.length ? done + ' of ' + plan.length + ' parts done' : '', count, open ? 'Hide' : 'Show']).filter(Boolean).join(' · ')} />
      {open ? steps.map((step, index) => {
        const word = stage(step.state)
        return (
          <View key={index} testID={'step-' + index} style={{ paddingLeft: 10, borderLeftWidth: 1.5, borderColor: word === 'Now' ? colors.accent : colors.line }}>
            {step.state === 'note' ? <Txt size={12.5} tone="muted">{step.label}</Txt> : <>
              <Txt size={12.5} weight="500">{step.label}{word ? <Txt size={12} tone={word === 'Now' || word === 'Failed' ? 'accent' : 'muted'}>{' · ' + word}</Txt> : null}</Txt>
              {step.detail ? <Txt selectable size={11.5} tone="muted" numberOfLines={6} style={{ fontFamily: MONO }}>{step.detail}</Txt> : null}
            </>}
          </View>
        )
      }) : null}
    </View>
  )
}

function CopyButton({ label, text, testID }: { label: string; text: string; testID: string }) {
  const [outcome, setOutcome] = useState<{ copied: boolean }>()
  useEffect(() => {
    if (!outcome) return
    const timer = setTimeout(() => setOutcome(undefined), outcome.copied ? 2000 : 6000)
    return () => clearTimeout(timer)
  }, [outcome])
  const words = !outcome ? '' : outcome.copied ? 'Copied' : 'Couldn’t copy. Try again or select the text.'
  // iOS has no live regions.
  useEffect(() => {
    if (words && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(words)
  }, [words])
  const copy = () => copyText(text).then(() => setOutcome({ copied: true }), () => setOutcome({ copied: false }))
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 1 }}>
      <Button label={label} icon={outcome?.copied ? 'check' : 'copy'} iconOnly tone="muted" testID={testID} hitSlop={6} onPress={copy} style={compact} />
      <Txt role="status" aria-live="polite" size={12} tone="muted" testID={`${testID}-status`} style={{ flexShrink: 1 }}>{words}</Txt>
    </View>
  )
}

function Bubble({ mine, author, text, testID, earlier = [], children }: { mine: boolean; author: string; text: string; testID: string; earlier?: string[]; children?: ReactNode }) {
  const colors = useColors()
  return (
    <View testID={testID} aria-label={`${author} said`} role="group" style={{ alignItems: mine ? 'flex-end' : 'flex-start', gap: 3 }}>
      {earlier.map((update, index) => (
        <View key={index} testID={testID + '-update-' + index} style={{ maxWidth: '88%', paddingHorizontal: 13, paddingVertical: 8, borderRadius: 15, backgroundColor: colors.soft, marginBottom: 3 }}>
          <Txt size={13.5} tone="muted">{update}</Txt>
        </View>
      ))}
      <View style={{
        maxWidth: '88%', paddingHorizontal: 15, paddingVertical: 11, borderRadius: 18, backgroundColor: mine ? colors.mine : colors.soft,
        borderBottomRightRadius: mine ? 5 : 18, borderBottomLeftRadius: mine ? 18 : 5,
      }}>
        {mine ? <Txt selectable size={15} tone="onMine">{text}</Txt> : <Markdown text={text} />}
      </View>
      <View style={{ flexDirection: mine ? 'row-reverse' : 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4 }}>{children}</View>
    </View>
  )
}

type ComposerProps = {
  speech: Speech
  onDictated(words: string): void
  text: string
  /** Without one, Send asks for a model instead of sending. */
  model?: Model
  placeholder: string
  /** A reply is running or a send is unconfirmed. Typing stays available. */
  busy: boolean
  status: string
  enterSends: boolean
  autoFocus: boolean
  onChange(text: string): void
  onSend(): void
  onStop?: () => void
  onPickModel(): void
  onAttach(): void
  onFocus(): void
}

export function Composer({ speech, onDictated, text, model, placeholder, busy, status, enterSends, autoFocus, onChange, onSend, onStop, onPickModel, onAttach, onFocus }: ComposerProps) {
  const colors = useColors()
  const [focused, setFocused] = useState(false)
  const dictation = useDictation(speech, onDictated)
  const engine = !model ? 'Choose a model' : viaPaseo(model) ? 'Paseo' : providerFor(model) ? 'Direct' : 'Demo'
  const name = model && (modelId(model) ?? model)
  const send = () => {
    if (!busy && !dictation.active) onSend()
  }
  return (
    <View style={{ paddingHorizontal: 14, paddingBottom: 14, paddingTop: 4 }}>
      <View style={[COLUMN, { borderWidth: 1, borderColor: focused ? colors.accent : colors.line, borderRadius: 19, backgroundColor: colors.panel, padding: 7 }]}>
        {dictation.feedback}
        <TextInput
          testID="composer" aria-label={placeholder} placeholder={placeholder} placeholderTextColor={colors.muted}
          multiline value={text} onChangeText={onChange} autoFocus={autoFocus}
          onFocus={() => { setFocused(true); onFocus() }} onBlur={() => setFocused(false)}
          onKeyPress={(event) => {
            const key = event.nativeEvent as { key: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number }
            if (!enterSends || key.key !== 'Enter' || key.shiftKey || key.isComposing || key.keyCode === 229) return
            event.preventDefault()
            send()
          }}
          // 16px keeps iOS Safari from zooming the page on focus.
          style={[{ color: colors.ink, fontSize: 16, lineHeight: 23, minHeight: 42, maxHeight: 220, paddingHorizontal: 9, paddingVertical: 9, textAlignVertical: 'top' }, growingInput]}
        />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Button label={name ? `Engine: ${engine}. Model: ${name}. Change` : engine} testID="model-picker" onPress={onPickModel} style={{ paddingHorizontal: 9, maxWidth: '60%', flexShrink: 1 }}>
            <Txt testID="composer-engine" size={13} weight="600" tone={engine === 'Paseo' ? 'accent' : 'ink'}>{engine}</Txt>
            <Txt numberOfLines={1} size={13} tone="muted" style={{ flexShrink: 1 }}>{name ? name + ' ' : ''}▾</Txt>
          </Button>
          <Txt role="status" testID="composer-status" numberOfLines={1} size={12.5} tone="muted" style={{ flex: 1, textAlign: 'right', paddingRight: 4 }}>{status}</Txt>
          <Button label="Attach files" icon="plus" iconOnly testID="attach-files" onPress={onAttach} />
          {dictation.button}
          {onStop
            ? <Button label="Stop reply" icon="stop" iconOnly kind="soft" testID="stop-reply" onPress={onStop} />
            : <Button label="Send" icon="up" iconOnly kind="primary" testID="send" disabled={busy || dictation.active || !text.trim()} onPress={send} />}
        </View>
      </View>
    </View>
  )
}
