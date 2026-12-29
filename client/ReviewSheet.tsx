import { useRef, useState } from 'react'
import { TextInput, View } from 'react-native'
import type { Approval, Message, Artifact } from '../contracts'
import { downloadVideo, growingInput, host } from './platform'
import { ReviewPlayer, type ReviewPlayerHandle } from './ReviewPlayer'
import { Button, Sheet, Txt, useColors } from './ui'

export function cutUsage(messages: Message[], artifact: Artifact) {
  let target: Artifact['previous'] = artifact.revision ? {name: artifact.name, revision: artifact.revision} : undefined
  let cuts = 0, measured = 0, priced = 0, tokens = 0, cost = 0
  for (let i = messages.length - 1; target && i >= 0; i--) {
    const result = messages[i].result
    const cut = result?.artifact
    if (!cut || !result || cut.library !== artifact.library || cut.name !== target.name || cut.revision !== target.revision) continue
    cuts++
    if (result.inputTokens != null && result.outputTokens != null) {
      measured++
      tokens += result.inputTokens + result.outputTokens
    }
    if (result.apiUsd != null) {
      priced++
      cost += result.apiUsd
    }
    target = cut.previous
  }
  if (!cuts) return
  return [
    cuts === 1 ? 'This cut' : cuts + ' linked cuts',
    measured === cuts ? tokens.toLocaleString() + ' tokens' : 'Tokens incomplete',
    priced === cuts ? '~$' + cost.toFixed(4) + ' API equivalent' : 'Cost unknown',
  ].join(' · ')
}

export type ReviewSheetProps = {
  usage?: string
  narrow: boolean
  /** The draft's file name. It heads the inserted notes. */
  name: string
  /** Short-lived and already authorized. Never shown or inserted. */
  url: string
  onClose(): void
  /** Adds text to the composer and closes the sheet. Must not send. */
  onInsert(text: string): void
  onRevise?(text: string): void
  onReveal(): void
  /** Set only for a draft made in this project. */
  approval?: { revision: string; current?: Approval; onApprove(): Promise<unknown> }
}

type Note = { at: number; text: string }

/** 75.5 becomes 1:15.50. Hundredths separate neighboring frames up to 60 fps. */
export function timestamp(seconds: number) {
  const total = Math.round(seconds * 100)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${Math.floor(total / 6000)}:${pad(Math.floor(total / 100) % 60)}.${pad(total % 100)}`
}

export function ReviewSheet({ usage, narrow, name, url, onClose, onInsert, onRevise, onReveal, approval }: ReviewSheetProps) {
  const colors = useColors()
  const player = useRef<ReviewPlayerHandle>(null)
  const [media, setMedia] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [notes, setNotes] = useState<Note[]>([])
  const [draft, setDraft] = useState<Note | null>(null)
  const [focused, setFocused] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [approving, setApproving] = useState(false)
  const [approvalError, setApprovalError] = useState('')

  const written = draft?.text.trim() ? { ...draft, text: draft.text.trim() } : null
  // A note still being written counts, so neither inserting nor closing can lose it.
  const all = (written ? [...notes, written] : notes).toSorted((a, b) => a.at - b.at)
  const count = `${all.length} ${all.length === 1 ? 'note' : 'notes'}`

  const comment = () => {
    if (player.current) setDraft({ at: player.current.pause(), text: '' })
  }
  const finish = (next: Note[]) => {
    setNotes(next)
    setDraft(null)
    player.current?.focus()
  }
  const retry = () => {
    setMedia('loading')
    player.current?.retry()
  }
  const insert = (apply: (text: string) => void) => {
    const lines = all.map(({ at, text }) => `- ${timestamp(at)}: ${text.replace(/\n/g, '\n  ')}`)
    apply(`Review notes for ${name}\n\n${lines.join('\n')}`)
  }

  const current = approval?.current
  const approved = Boolean(current && current.name === name && current.revision === approval?.revision)
  const approve = async () => {
    setApproving(true)
    setApprovalError('')
    try { await approval!.onApprove() }
    catch (failure) { setApprovalError(failure instanceof Error ? failure.message : 'Could not approve this cut.') }
    finally { setApproving(false) }
  }

  const row = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 } as const

  return (
    <Sheet title="Review draft" testID="review-sheet" narrow={narrow} tall onClose={() => { if (all.length) setLeaving(true); else onClose() }}
      footer={<View style={[row, { justifyContent: 'flex-end', paddingHorizontal: 22, paddingVertical: 14, borderTopWidth: 1, borderColor: colors.line }]}>
        {leaving && all.length ? <>
          <Txt role="alert" testID="review-leaving" size={13} style={{ flex: 1, minWidth: 120 }}>Discard {count}?</Txt>
          <Button label="Discard" testID="review-discard" onPress={onClose} />
          <Button kind="soft" label="Keep reviewing" testID="review-keep" onPress={() => setLeaving(false)} />
        </> : <>
          <Txt role="status" testID="review-count" size={13} tone="muted" style={{ flex: 1, minWidth: 120 }}>{all.length ? `${count}. Nothing is sent yet.` : 'No notes yet'}</Txt>
          <Button label="Insert in message" testID="review-insert" disabled={!all.length} onPress={() => insert(onInsert)} />
          {onRevise ? <Button kind="primary" label="Prepare revision" testID="review-revise" disabled={!all.length} onPress={() => insert(onRevise)} /> : null}
        </>}
      </View>}>
      {usage && <Txt testID="cut-usage" size={12} tone="muted">{usage}</Txt>}
      <Txt size={13} tone="muted" numberOfLines={1} testID="review-name" >{name}</Txt>
      {onRevise ? <Txt size={12} tone="muted">Prepare revision attaches the original clips’ timing, transcripts and edit list for your next message. Send when ready.</Txt> : null}
      <ReviewPlayer ref={player} name={name} url={url} hidden={media === 'failed'} onMedia={setMedia} />
      {media === 'failed' ? <View role="alert" testID="review-failed" style={{ gap: 4, padding: 16, borderRadius: 14, backgroundColor: colors.soft }}>
        <Txt weight="600">This draft can’t be played here</Txt>
        <Txt size={13} tone="muted">The link may have expired, or the file may have moved. Try again{host ? ', or watch it from Finder' : ''}.{all.length ? ' Your notes are still here. Insert them before reopening this draft.' : ''}</Txt>
      </View> : null}

      <View style={row}>
        {media === 'failed' ? <Button kind="soft" label="Try again" testID="review-retry" onPress={retry} />
          : draft ? null : <Button kind="soft" icon="plus" label="Comment here" testID="review-comment" disabled={media !== 'ready'} onPress={comment} />}
        {media === 'failed' ? null : <Button label="Download MP4" testID="review-download" onPress={() => void downloadVideo(url + '?download=1', name)} />}
        {host ? <Button label="Show in Finder" tone="muted" testID="review-reveal" onPress={onReveal} /> : null}
      </View>

      {approval ? <View style={{ gap: 4 }}>
        <View style={row}>
          <Txt role="status" testID="review-approval" size={13} tone="muted" style={{ flex: 1, minWidth: 160 }}>
            {approved ? `Approved as cut v${current!.version}.` : current ? `Approved cut: ${current.name} (v${current.version}). Approving this one replaces it and keeps the record.` : 'No approved cut yet.'}
            {!approved && all.length ? ' Clear your notes to approve this cut.' : ''}
          </Txt>
          {approved ? null : <Button kind="soft" label={approving ? 'Approving…' : 'Approve this cut'} testID="review-approve"
            disabled={approving || media !== 'ready' || Boolean(draft) || all.length > 0} onPress={() => void approve()} />}
        </View>
        {approvalError ? <Txt role="alert" testID="review-approval-error" size={13} tone="accent">{approvalError}</Txt> : null}
      </View> : null}

      {draft ? <View testID="review-editor" style={{ gap: 8 }}>
        <Txt size={13} weight="600" tone="accent" testID="review-time">Note at {timestamp(draft.at)}</Txt>
        <TextInput multiline autoFocus aria-label={`Note at ${timestamp(draft.at)}`} testID="review-text" placeholder="What should change here?" placeholderTextColor={colors.muted}
          value={draft.text} onChangeText={(text) => setDraft({ ...draft, text })} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          style={[{ minHeight: 84, maxHeight: 220, paddingHorizontal: 13, paddingVertical: 11, borderRadius: 12, borderWidth: 1, borderColor: focused ? colors.accent : colors.line, backgroundColor: colors.base, color: colors.ink, fontSize: 16, lineHeight: 23, textAlignVertical: 'top' }, growingInput]} />
        <View style={[row, { justifyContent: 'flex-end' }]}>
          <Button label="Cancel" tone="muted" testID="review-cancel" onPress={() => finish(notes)} />
          <Button kind="soft" label="Save note" testID="review-save" disabled={!written} onPress={() => finish(all)} />
        </View>
      </View> : null}

      {notes.length ? <View role="list" aria-label="Notes" testID="review-notes" style={{ gap: 2 }}>
        {notes.map((note, index) => (
          <View key={index} role="listitem" testID={`review-note-${index}`} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 4, paddingVertical: 4, borderTopWidth: index ? 1 : 0, borderColor: colors.line }}>
            <Button label={`Go to ${timestamp(note.at)}`} testID={`review-seek-${index}`} disabled={media !== 'ready'} onPress={() => player.current?.seek(note.at)} style={{ paddingHorizontal: 8 }}>
              <Txt size={13} weight="600" tone="accent">{timestamp(note.at)}</Txt>
            </Button>
            <Txt selectable style={{ flex: 1, minWidth: 0, paddingVertical: 9 }}>{note.text}</Txt>
            <Button label={`Remove note at ${timestamp(note.at)}`} icon="close" iconOnly tone="muted" testID={`review-remove-${index}`} onPress={() => setNotes(notes.filter((other) => other !== note))} />
          </View>
        ))}
      </View> : null}
    </Sheet>
  )
}
