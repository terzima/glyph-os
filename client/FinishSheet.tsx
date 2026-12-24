import { useState } from 'react'
import { TextInput, View } from 'react-native'
import { MAX_OUTCOME, type Message, type Thread } from '../contracts'
import type { Action } from './connection'
import { growingInput, store } from './platform'
import { Button, Sheet, Txt, useColors } from './ui'

/** Unsaved outcomes survive closing the sheet. They stay on this device. */
const DRAFT = 'glyph.outcome.'

const undoNote = 'Undo the last finish or fresh start, so requests can include the messages before it again. Written outcomes stay listed.'

type Props = {
  narrow: boolean
  onClose: () => void
  thread: Thread
  /** Every message of the project, oldest first. */
  messages: Message[]
  /** A reply is running, or this device has a send the host has not confirmed. */
  busy: boolean
  onSubmit(action: Action): Promise<unknown>
}

export function FinishSheet({ narrow, onClose, thread, messages, busy, onSubmit }: Props) {
  const colors = useColors()
  const work = thread.work
  const now = { version: work?.version ?? 0, throughId: messages.at(-1)?.id ?? '' }
  // Actions apply to what was on screen when the sheet opened, so later changes need another look.
  const [seen, setSeen] = useState(now)
  const [outcome, setOutcome] = useState(() => store.get(DRAFT + thread.id) ?? '')
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')

  const changed = seen.version !== now.version || seen.throughId !== now.throughId
  const active = busy || messages.some(({ status }) => status === 'queued' || status === 'running' || status === 'unknown')
  const over = outcome.trim().length - MAX_OUTCOME
  const blocked = waiting || active || changed || !now.throughId

  const write = (text: string) => {
    setOutcome(text)
    if (text) store.set(DRAFT + thread.id, text)
    else store.remove(DRAFT + thread.id)
  }
  const submit = async (action: Action) => {
    if (blocked) return
    setWaiting(true)
    setError('')
    try {
      await onSubmit(action)
      if (action.type === 'finish') store.remove(DRAFT + thread.id)
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The project could not be updated.')
      setWaiting(false)
    }
  }
  const change = (action: 'archive' | 'unarchive' | 'fresh' | 'restore') =>
    void submit({ type: 'project', action, threadId: thread.id, ...seen })

  const option = (label: string, note: string, action: Parameters<typeof change>[0], primary = false) => (
    <View style={{ gap: 4 }}>
      <Button label={label} testID={'finish-' + action} kind={primary ? 'primary' : 'soft'} disabled={blocked} onPress={() => change(action)} />
      <Txt size={12.5} tone="muted">{note}</Txt>
    </View>
  )

  return (
    <Sheet title={work?.archived ? 'Reopen project' : 'Finish project'} testID="finish-sheet" narrow={narrow} onClose={onClose}>
      {work?.archived ? <>
        <Txt tone="muted">Reopening never sends a message. Files, approvals, memory and the full history are kept.</Txt>
        {option('Start fresh', 'Same project, new context. Earlier messages stay readable here but are left out of new requests.', 'fresh', true)}
        {/* Right after a finish nothing newer exists, so unarchiving would equal a fresh start. */}
        {work.contextAfter !== now.throughId ? option('Unarchive', 'Continue with the same conversation context.', 'unarchive') : null}
        {work.contextAfter ? option('Bring back earlier context', undoNote, 'restore') : null}
      </> : <>
        <Txt tone="muted">Archives the project. Files, approvals, memory and the full history are kept, and you can reopen it.</Txt>
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
            <Txt size={12.5} weight="600" tone="muted">Outcome</Txt>
            <Txt size={12.5} tone={over > 0 ? 'accent' : 'muted'}>{outcome.trim().length} / {MAX_OUTCOME}</Txt>
          </View>
          {/* No maxLength: it would silently cut a long paste. */}
          <TextInput
            aria-label="Project outcome" testID="finish-outcome" multiline value={outcome} onChangeText={write} editable={!waiting}
            placeholder="What was decided or delivered, and what is still open?" placeholderTextColor={colors.muted}
            style={[{ color: colors.ink, fontSize: 16, lineHeight: 23, minHeight: 120, maxHeight: 300, paddingHorizontal: 13, paddingVertical: 11, borderRadius: 12,
              borderWidth: 1, borderColor: colors.line, backgroundColor: colors.base, textAlignVertical: 'top' }, growingInput]}
          />
          <Txt size={12.5} tone="muted">If you reopen the project, new requests include this text instead of the earlier conversation.</Txt>
        </View>
        <Button label={waiting ? 'Saving…' : 'Finish and archive'} testID="finish-accept" kind="primary" disabled={blocked || !outcome.trim() || over > 0}
          onPress={() => void submit({ type: 'finish', threadId: thread.id, ...seen, outcome })} />
        {option('Archive without finishing', 'Put it away for now. Its conversation context stays as it is.', 'archive')}
        {work?.contextAfter
          ? option('Bring back earlier context', undoNote, 'restore') : null}
      </>}

      {active ? <Txt role="status" testID="finish-active" size={13} tone="accent">Wait for the current response or stop it first.</Txt> : null}
      {changed && !waiting ? (
        <View testID="finish-changed" style={{ padding: 12, borderRadius: 12, backgroundColor: colors.soft, gap: 6 }}>
          <Txt size={13}>This project changed while the sheet was open. Your text is kept. Close this to check the changes first.</Txt>
          <Button label="Continue with the latest" testID="finish-latest" onPress={() => { setSeen(now); setError('') }} />
        </View>
      ) : null}
      {error ? <Txt role="alert" testID="sheet-error" tone="accent">{error}</Txt> : null}

      {work?.finished.length ? (
        <View style={{ gap: 8 }}>
          <Txt role="heading" size={12.5} weight="600" tone="muted">Outcomes</Txt>
          {[...work.finished].reverse().map(item => (
            <View key={item.version} testID={`outcome-${item.version}`} style={{ gap: 2 }}>
              <Txt size={12} tone="muted">{new Date(item.at).toLocaleDateString()}</Txt>
              <Txt selectable>{item.outcome}</Txt>
            </View>
          ))}
        </View>
      ) : null}
    </Sheet>
  )
}
