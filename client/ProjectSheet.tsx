import { providerFor } from '../contracts'
import { useState } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import type { Agent, Message } from '../contracts'
import { titleFrom } from './connection'
import { growingInput } from './platform'
import { Button, Sheet, Txt, useColors } from './ui'

const MAX_SOURCES = 32
const MAX_BRIEF = 16_000
const MAX_TITLE = 120
const RECENT = 6
const PAGE = 12

const count = (value: number) => value.toLocaleString('en-US')
const plural = (value: number) => `${value} message${value === 1 ? '' : 's'}`

/** Simulated replies end with a notice about the prototype, which is not part of the discussion. */
const contentOf = (message: Message) =>
  message.role === 'user' || providerFor(message.model) ? message.text : message.text.replace(/\s*\(Simulated reply\.[^()]*\)\s*$/, '')

/** The owner's words stay verbatim. Speakers are named only once a reply is included. */
function compose(turns: Message[], agentName: string) {
  if (turns.every(({ role }) => role === 'user')) return turns.map(contentOf).join('\n\n')
  return turns.map((turn) => `${turn.role === 'user' ? 'Owner' : agentName}:\n${contentOf(turn)}`).join('\n\n')
}

type Props = {
  narrow: boolean
  onClose: () => void
  /** Every message of the thread, oldest first. */
  messages: Message[]
  agent?: Agent
  alreadyStarting: boolean
  /** Receives exactly the brief on screen. `sourceIds` are oldest first and never empty. */
  onAccept: (title: string, brief: string, sourceIds: string[]) => Promise<unknown>
}

export function ProjectSheet({ narrow, onClose, messages, agent, alreadyStarting, onAccept }: Props) {
  const colors = useColors()
  const name = agent?.name ?? 'Assistant'
  const turns = messages.filter((message) => message.status === 'completed' && contentOf(message).trim())
  const mine = turns.filter(({ role }) => role === 'user').map(({ id }) => id)

  const [selected, setSelected] = useState(() => mine.slice(-1))
  // Edited text keeps the sources it was written from, so a later selection change cannot misstate them.
  const [draft, setDraft] = useState<{ text: string; sourceIds: string[] } | null>(null)
  const [ownTitle, setOwnTitle] = useState<string | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const [focused, setFocused] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const pick = (ids: string[]) => turns.filter(({ id }) => ids.includes(id))
  const sourceIds = draft?.sourceIds ?? selected
  const brief = draft?.text ?? compose(pick(selected), name)
  const sources = pick(sourceIds)
  const lead = sources.findLast(({ role }) => role === 'user') ?? sources.at(-1)
  const title = ownTitle ?? (lead ? titleFrom(contentOf(lead)) : '')

  const added = selected.filter((id) => !sourceIds.includes(id))
  const outOfStep = added.length > 0 || sourceIds.some((id) => !selected.includes(id))
  const waiting = busy || alreadyStarting

  const problem = !turns.length ? 'Send a message first. A project starts from something in this chat.'
    : !sourceIds.length ? (draft && added.length ? 'Add the selected messages to your brief, or replace it.' : 'Choose at least one message to start from.')
      : !brief.trim() ? 'Write a brief before starting.'
        : brief.length > MAX_BRIEF ? `The brief is ${count(brief.length - MAX_BRIEF)} characters too long. Shorten it or choose fewer messages.`
          : !title.trim() ? 'Name the project before starting.'
            : title.trim().length > MAX_TITLE ? `Use a name of ${MAX_TITLE} characters or fewer.`
              : ''

  const select = (ids: string[]) => {
    setSelected(turns.filter(({ id }) => ids.includes(id)).map(({ id }) => id))
    // A cleared brief holds nothing to protect.
    if (draft && !draft.text.trim()) setDraft(null)
  }
  const addToBrief = () => {
    if (!draft) return
    const union = pick([...draft.sourceIds, ...added]).map(({ id }) => id)
    setDraft({ text: `${draft.text}\n\n${compose(pick(added), name)}`, sourceIds: union })
    setSelected(union)
  }
  const accept = async () => {
    if (waiting || problem) return
    setBusy(true)
    setError('')
    try {
      await onAccept(title.trim(), brief, sourceIds)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The project could not start.')
    }
    setBusy(false)
  }

  const input = { color: colors.ink, fontSize: 16, paddingHorizontal: 13, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.base }
  const recent = mine.slice(-RECENT)
  const same = (ids: string[]) => ids.length === selected.length && ids.every((id) => selected.includes(id))
  const quick = (label: string, testID: string, ids: string[]) => (
    <Button label={label} testID={testID} kind={same(ids) ? 'soft' : 'plain'} tone={same(ids) ? 'accent' : 'ink'} disabled={waiting} onPress={() => select(ids)}
      style={{ borderWidth: 1, borderColor: same(ids) ? colors.accent : colors.line }} />
  )

  return (
    <Sheet title="Start a project" testID="promote-sheet" narrow={narrow} onClose={onClose}>
      <Txt tone="muted">Opens a fresh thread{agent ? ` with ${agent.name}` : ''}. This chat stays as it is.</Txt>

      <View style={{ gap: 6 }}>
        <Txt size={12.5} weight="600" tone="muted">Name</Txt>
        <TextInput aria-label="Project name" testID="project-title" value={title} onChangeText={setOwnTitle} editable={!waiting} style={[input, { minHeight: 46 }]} />
      </View>

      {turns.length ? (
        <View style={{ gap: 8 }}>
          <Txt size={12.5} weight="600" tone="muted">Start from</Txt>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {mine.length ? quick('Latest message', 'promote-select-latest', mine.slice(-1)) : null}
            {recent.length > 1 ? quick(`Your last ${recent.length}`, 'promote-select-recent', recent) : null}
            <Pressable role="button" aria-label="Choose messages" aria-expanded={choosing} testID="promote-choose" onPress={() => setChoosing(!choosing)}
              style={{ minHeight: 40, paddingHorizontal: 13, borderRadius: 11, borderWidth: 1, borderColor: colors.line, justifyContent: 'center' }}>
              <Txt weight="500">{choosing ? 'Hide messages' : 'Choose…'}</Txt>
            </Pressable>
          </View>
          <Txt role="status" size={12.5} tone="muted" testID="promote-selection-count">
            {plural(selected.length)} selected{selected.length >= MAX_SOURCES ? '. That is the most a project can start from.' : ''}
          </Txt>
          {choosing ? (
            <View role="group" aria-label="Messages, newest first" testID="promote-sources" style={{ gap: 2 }}>
              {turns.slice(-shown).reverse().map((turn) => {
                const checked = selected.includes(turn.id)
                const disabled = waiting || (!checked && selected.length >= MAX_SOURCES)
                const author = turn.role === 'user' ? 'You' : providerFor(turn.model) ? name : `${name} · simulated`
                return (
                  <Pressable key={turn.id} role="checkbox" aria-checked={checked} aria-label={`${author}: ${titleFrom(contentOf(turn))}`} testID={`promote-source-${turn.id}`} disabled={disabled}
                    onPress={() => select(checked ? selected.filter((id) => id !== turn.id) : [...selected, turn.id])}
                    style={{ flexDirection: 'row', gap: 12, minHeight: 48, padding: 10, borderRadius: 12, opacity: disabled ? 0.45 : 1, backgroundColor: checked ? colors.soft : 'transparent' }}>
                    <View style={{ width: 18, height: 18, marginTop: 1, borderRadius: 5, borderWidth: checked ? 5 : 1.5, borderColor: checked ? colors.accent : colors.muted }} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Txt size={12} tone="muted">{author}</Txt>
                      <Txt numberOfLines={2}>{contentOf(turn).trim()}</Txt>
                    </View>
                  </Pressable>
                )
              })}
              {turns.length > shown ? <Button label="Show earlier messages" tone="muted" testID="promote-show-earlier" onPress={() => setShown(shown + PAGE)} /> : null}
            </View>
          ) : null}
        </View>
      ) : null}

      <View testID="promote-context" style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
          <Txt size={12.5} weight="600" tone="muted">Brief</Txt>
          <Txt size={12.5} tone={brief.length > MAX_BRIEF ? 'accent' : 'muted'} testID="project-brief-count">{count(brief.length)} / {count(MAX_BRIEF)}</Txt>
        </View>
        {/* No maxLength here or on the name: it would silently cut a long paste. */}
        <TextInput
          aria-label="Project brief" testID="project-brief" multiline value={brief} editable={!waiting && turns.length > 0}
          onChangeText={(text) => setDraft({ text, sourceIds })} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          style={[input, { lineHeight: 23, minHeight: 120, maxHeight: narrow ? 240 : 300, paddingVertical: 11, textAlignVertical: 'top' }, growingInput, { borderColor: focused ? colors.accent : colors.line }]}
        />
        {draft && outOfStep ? (
          <View testID="project-brief-kept" style={{ padding: 12, borderRadius: 12, backgroundColor: colors.soft, gap: 6 }}>
            <Txt size={13}>Your edited brief was kept. It doesn’t match the new selection.</Txt>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {added.length && sourceIds.length + added.length <= MAX_SOURCES
                ? <Button label={`Add ${plural(added.length)}`} kind="soft" testID="project-brief-add" disabled={waiting} onPress={addToBrief} /> : null}
              <Button label="Replace my edits" tone="muted" testID="project-brief-replace" disabled={waiting} onPress={() => setDraft(null)} />
            </View>
          </View>
        ) : null}
        <Txt size={12.5} tone="muted">Only this text goes to the project, exactly as shown. {sourceIds.length ? `It links back to ${plural(sourceIds.length)} here.` : ''}</Txt>
      </View>

      {error ? <Txt role="alert" testID="sheet-error" tone="accent">{error}</Txt> : null}
      {problem && !waiting ? <Txt role="status" testID="promote-problem" size={13} tone="accent">{problem}</Txt> : null}
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8 }}>
        <Button label="Stay in chat" tone="muted" testID="promote-decline" onPress={onClose} />
        <Button kind="primary" label={waiting ? 'Starting…' : 'Start project'} testID="promote-accept" disabled={waiting || Boolean(problem)} onPress={() => void accept()} />
      </View>
    </Sheet>
  )
}
