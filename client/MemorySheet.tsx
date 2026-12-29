import { completedReplies } from './replies'
import { Knowledge } from './Knowledge'
import { useEffect, useState } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import { matchesMemory, providerFor, type Agent, type Memory, type MemoryImport, type Message, type Thread } from '../contracts'
import { titleFrom, type GlyphClient } from './connection'
import { growingInput } from './platform'
import { Button, Sheet, Txt, useColors } from './ui'

const PAGE = 12
const MAX_TEXT = 4_000
const KINDS = [['fact', 'Fact'], ['decision', 'Decision'], ['preference', 'Preference']] as const
const GROUPS = [['proposed', 'To review'], ['active', 'Active'], ['revoked', 'Revoked']] as const
const STATUS = { proposed: 'Proposed', active: 'Active', revoked: 'Revoked' }

type Place = Pick<Memory, 'scope' | 'target'>
type Fields = Place & Pick<Memory, 'kind' | 'text'>
/** `base` is the version these edits started from, so the host can refuse a stale write. */
type Draft = { proposal?: boolean; base?: Memory; sourceId?: string; initial: Fields; fields: Fields }
type Screen = 'notes' | 'list' | 'pick' | 'restore' | Draft

type Props = {
  client: GlyphClient
  narrow: boolean
  thread: Thread
  agents: Agent[]
  /** Messages of this thread, oldest first. */
  messages: Message[]
  memories: Memory[]
  /** Adds one active fact to the next message. The parent closes the sheet. */
  onAttach(memory: Memory): void
  onClose(): void
}

function failedProposal(text: string): string | undefined {
  if (!/^GLYPH_TOOL\s/.test(text)) return
  try {
    const call = JSON.parse(text.slice('GLYPH_TOOL'.length))
    if (call?.id === 'memory/propose' && typeof call.args?.text === 'string') return call.args.text.trim()
  } catch { return }
}

const fieldsOf = ({ kind, scope, target, text }: Memory): Fields => ({ kind, scope, target, text })
const samePlace = (a: Place, b: Place) => a.scope === b.scope && a.target === b.target
const reason = (failure: unknown, fallback: string) => failure instanceof Error && failure.message ? failure.message : fallback

/** Simulated replies end with a notice about the prototype, which is not worth remembering. */
const contentOf = (message: Message) =>
  (providerFor(message.model) ? message.text : message.text.replace(/\s*\(Simulated reply\.[^()]*\)\s*$/, '')).trim()

function Choices<T>({ label, options, isSelected, disabled, onPick }: {
  label: string; options: { id: string; label: string; value: T }[]; isSelected(value: T): boolean; disabled: boolean; onPick(value: T): void
}) {
  const colors = useColors()
  return (
    <View role="radiogroup" aria-label={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {options.map((option) => {
        const selected = isSelected(option.value)
        return (
          <Pressable key={option.id} role="radio" aria-checked={selected} aria-label={option.label} testID={option.id} disabled={disabled} onPress={() => onPick(option.value)}
            style={{ maxWidth: '100%', minHeight: 44, justifyContent: 'center', paddingHorizontal: 13, borderRadius: 11, borderWidth: 1, borderColor: selected ? colors.accent : colors.line, backgroundColor: selected ? colors.soft : 'transparent', outlineColor: colors.accent }}>
            <Txt numberOfLines={1} weight="500">{option.label}</Txt>
          </Pressable>
        )
      })}
    </View>
  )
}

export function MemorySheet({ client, narrow, thread, agents, messages, memories, onAttach, onClose }: Props) {
  const colors = useColors()
  const [view, setView] = useState<Screen>('list')
  const [messageQuery, setMessageQuery] = useState('')
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ query: string; ids: string[]; failed?: boolean }>()
  const [shown, setShown] = useState(PAGE)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [focused, setFocused] = useState(false)
  const [leaving, setLeaving] = useState<'close' | 'list' | null>(null)

  const snapshot = client.getState().snapshot
  const offline = client.getState().status !== 'live'
  const nameOf = (id: string | null) => agents.find((agent) => agent.id === id)?.name
  const replier = nameOf(thread.agentId) ?? 'Assistant'
  const placeLabel = ({ scope, target }: Place) =>
    scope === 'workspace' ? 'Everywhere'
      : scope === 'agent' ? `Agent · ${nameOf(target) ?? 'no longer available'}`
        : `Project · ${(target === thread.id ? thread : snapshot?.threads.find(({ id }) => id === target))?.title ?? 'no longer available'}`

  /** Narrowest first, so the first is the default. */
  const places: Place[] = [
    ...(thread.kind === 'project' ? [{ scope: 'project', target: thread.id } as const] : []),
    ...(thread.agentId ? [{ scope: 'agent', target: thread.agentId } as const] : []),
    { scope: 'workspace', target: null },
  ]

  const search = query.trim()
  // Results are ranked against saved text, so a saved change ranks them again.
  const saved = memories.map(({ id, version }) => `${id}:${version}`).join()
  useEffect(() => {
    if (!search) return setFound(undefined)
    let stale = false
    const timer = setTimeout(() => {
      client.searchMemory(search).then(
        (ids) => { if (!stale) setFound({ query: search, ids }) },
        () => { if (!stale) setFound({ query: search, ids: [], failed: true }) },
      )
    }, 200)
    return () => { stale = true; clearTimeout(timer) }
  }, [client, search, saved])

  const draft = typeof view === 'object' ? view : undefined
  const [history,setHistory] = useState<Memory[]>([])
  const [snapshots, setSnapshots] = useState<string[]>()
  const [preview, setPreview] = useState<{ name: string; plan: MemoryImport }>()
  const dirty = Boolean(draft && JSON.stringify(draft.fields) !== JSON.stringify(draft.initial))
  const latest = draft?.base && memories.find(({ id }) => id === draft.base!.id)
  const moved = Boolean(!busy && latest && latest.version !== draft?.base?.version)
  const conflict = moved && dirty

  const go = (next: Screen) => {
    setHistory([])
    setPreview(undefined)
    setView(next)
    setError('')
    setNotice('')
    setLeaving(null)
  }
  const edit = (base: Memory) => go({ base, sourceId: base.sourceId, initial: fieldsOf(base), fields: fieldsOf(base) })
  const add = (text = '', sourceId?: string, proposal = false) => {
    // A fact is the only kind that is never included by itself.
    const initial: Fields = { kind: 'fact', ...places[0], text }
    go({ sourceId, proposal, initial, fields: initial })
  }
  // Nothing typed here yet, so follow the newer version.
  if (moved && !dirty && latest) setView({ base: latest, sourceId: latest.sourceId, initial: fieldsOf(latest), fields: fieldsOf(latest) })

  const change = (patch: Partial<Fields>) => {
    if (!draft) return
    setView({ ...draft, fields: { ...draft.fields, ...patch } })
    setError('')
    setLeaving(null)
  }
  const run = async (label: string, fallback: string, work: () => Promise<string>) => {
    if (busy) return
    setBusy(label)
    setError('')
    setNotice('')
    setLeaving(null)
    try { setNotice(await work()) }
    catch (failure) { setError(reason(failure, fallback)) }
    finally { setBusy(''); setLeaving(null) }
  }
  const submit = (fields: Fields, status: Memory['status'], base?: Memory, sourceId = base?.sourceId) =>
    client.submit({
      type: 'memory', ...(base ? { memoryId: base.id } : {}), version: base?.version ?? 0,
      ...fields, text: fields.text.trim(), status, ...(sourceId ? { sourceId } : {}),
    })

  const setStatus = (memory: Memory, status: Memory['status'], done: string) =>
    void run('Saving…', 'That did not save.', async () => {
      await submit(fieldsOf(memory), status, memory)
      return done
    })
  const save = () => {
    if (!draft) return
    const { base, sourceId, fields } = draft
    // Promoting a message or note requires review before activation.
    const status = base?.status ?? (sourceId || draft.proposal ? 'proposed' : 'active')
    void run('Saving…', 'That did not save.', async () => {
      await submit(fields, status, base, sourceId)
      go('list')
      if (!base) setQuery('')
      return base ? 'Changes saved.' : status === 'proposed' ? 'Proposal saved. Activate it when you’re ready.' : 'Memory added.'
    })
  }
  const exportAll = () => void run('Exporting…', 'Could not export memory. Try again.', async () => `Saved on the Mac: ${await client.exportMemory()}`)

  const saveSnapshot = () => void run('Saving…', 'Could not save a snapshot. Try again.', async () => `Saved on the Mac: ${await client.saveMemorySnapshot()}`)
  const openRestore = () => {
    go('restore')
    setSnapshots(undefined)
    void run('Looking for snapshots…', 'Could not look for snapshots. Try again.', async () => {
      setSnapshots(await client.memorySnapshots())
      return ''
    })
  }
  const check = (name: string) => void run('Checking…', 'Could not check that snapshot.', async () => {
    setPreview(undefined)
    setPreview({ name, plan: await client.previewMemory(name) })
    return ''
  })
  const restorable = preview?.plan.items.filter(({ blocked }) => !blocked) ?? []
  const restore = () => {
    if (!preview) return
    void run('Restoring…', 'Could not confirm the restore. Check the snapshot again.', async () => {
      // A second try needs a fresh check, because the first may have worked.
      setPreview(undefined)
      const { items } = await client.restoreMemory(preview.name, preview.plan.plan)
      go('list')
      setQuery('')
      const count = items.filter(({ blocked }) => !blocked).length
      return `Restored ${count} ${count === 1 ? 'memory' : 'memories'}.`
    })
  }

  const leave = (to: 'close' | 'list') => {
    if (dirty || busy) setLeaving(to)
    else if (to === 'close') onClose()
    else go('list')
  }

  const sourceOf = ({ sourceId }: { sourceId?: string }) => {
    if (!sourceId) return 'Added by you'
    const message = messages.find(({ id }) => id === sourceId) ?? snapshot?.messages.find(({ id }) => id === sourceId)
    if (!message) return 'From a message that is no longer available'
    const from = message.threadId === thread.id ? thread : snapshot?.threads.find(({ id }) => id === message.threadId)
    return `From ${message.role === 'user' ? 'you' : nameOf(from?.agentId ?? null) ?? 'Assistant'}${from ? ` in ${from.title}` : ''}: “${titleFrom(contentOf(message))}”`
  }

  const action = (label: string, id: string, memory: Memory, onPress: () => void, kind: 'plain' | 'soft' = 'plain') => (
    <Button label={`${label}: ${titleFrom(memory.text)}`} kind={kind} testID={`memory-${id}-${memory.id}`} disabled={Boolean(busy)} onPress={onPress}>
      <Txt size={13} weight="500" tone={kind === 'soft' ? 'ink' : 'muted'}>{label}</Txt>
    </Button>
  )
  const row = (memory: Memory) => {
    const here = memory.status === 'active' && matchesMemory(memory, thread)
    const attachable = here && memory.kind === 'fact'
    const convertible = attachable && thread.agentId && !failedProposal(memory.text)
    const duplicate = convertible ? memories.find(other => other.status === 'active' && other.kind === 'fact'
      && samePlace(memory, other) && failedProposal(other.text) === memory.text) : undefined
    return (
      <View key={memory.id} role="listitem" testID={`memory-item-${memory.id}`} style={{ paddingTop: 12, paddingBottom: 4, gap: 5, borderTopWidth: 1, borderColor: colors.line }}>
        <Txt size={12.5} tone="muted" testID={`memory-meta-${memory.id}`}>
          <Txt size={12.5} weight="600" tone={memory.status === 'proposed' ? 'accent' : 'muted'}>{STATUS[memory.status]}</Txt>
          {` · ${KINDS.find(([kind]) => kind === memory.kind)![1]} · ${placeLabel(memory)}`}
        </Txt>
        <Txt selectable tone={memory.status === 'revoked' ? 'muted' : 'ink'}>{memory.text}</Txt>
        <Txt size={12.5} tone="muted" numberOfLines={2} testID={`memory-source-${memory.id}`}>{sourceOf(memory)} · {new Date(memory.updatedAt).toLocaleDateString()}</Txt>
        {here && !attachable ? <Txt size={12.5} tone="muted">Included automatically here.</Txt> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginLeft: memory.status === 'active' && !attachable ? -13 : 0 }}>
          {attachable
            ? action('Use in next message', 'attach', memory, () => onAttach(memory), 'soft') : null}
          {convertible ? action(`Use as ${replier} preference${duplicate ? ' and revoke duplicate' : ''}`, 'convert', memory, () =>
            void run('Saving…', 'Could not save the preference.', async () => {
              if (duplicate) await submit(fieldsOf(duplicate), 'revoked', duplicate)
              await submit({ kind: 'preference', scope: 'agent', target: thread.agentId, text: memory.text }, 'active', memory)
              return `Applies to ${replier} from the next message.`
            })) : null}
          {memory.status === 'proposed' ? action('Activate', 'activate', memory, () => setStatus(memory, 'active', 'Memory activated.'), 'soft') : null}
          {memory.status === 'revoked' ? action('Restore', 'restore', memory, () => setStatus(memory, 'active', 'Memory restored and active.'), 'soft') : null}
          {action('Edit', 'edit', memory, () => edit(memory))}
          {memory.status !== 'revoked' ? action('Revoke', 'revoke', memory, () => setStatus(memory, 'revoked', 'Memory revoked. You can restore it.')) : null}
        </View>
      </View>
    )
  }

  const list = () => {
    if (search) {
      if (!found) return <Txt role="status" tone="muted" testID="memory-searching">Searching…</Txt>
      if (found.failed) return <Txt role="alert" tone="accent" testID="memory-search-error">Could not search memory. Check the connection and try again.</Txt>
      const results = found.ids.flatMap((id) => memories.find((memory) => memory.id === id) ?? [])
      return <>
        <Txt role="status" size={12.5} tone="muted" testID="memory-result-count">
          {found.query !== search ? 'Searching…' : results.length ? `${results.length} found, best match first` : 'Nothing matches that search.'}
        </Txt>
        {results.length ? <View role="list" aria-label="Search results" testID="memory-results">{results.map(row)}</View> : null}
      </>
    }
    if (!memories.length) return <Txt tone="muted" testID="memory-empty">Nothing saved yet. Add something worth remembering, or start from a message.</Txt>
    return GROUPS.map(([status, label]) => {
      const group = memories.filter((memory) => memory.status === status).sort((a, b) => b.updatedAt - a.updatedAt)
      return group.length ? (
        <View key={status} testID={`memory-group-${status}`} style={{ gap: 8 }}>
          <Txt role="heading" aria-level={2} weight="600">{label} · {group.length}</Txt>
          <View role="list" aria-label={label}>{group.map(row)}</View>
        </View>
      ) : null
    })
  }

  const picker = () => {
    const term = messageQuery.trim().toLowerCase()
    const sources = new Map(snapshot?.threads.map(item => [item.id, item]))
    const candidates = term && snapshot ? snapshot.messages.filter(m => m.status === 'completed' &&
      (m.text.toLowerCase().includes(term) || sources.get(m.threadId)?.title.toLowerCase().includes(term))) : messages
    const replies = candidates.flatMap(message => message.role === 'user' && message.status === 'completed'
      ? [{ message, key:message.id, text:message.text, name:'' }] : completedReplies([message]))
    return <>
      <TextInput aria-label="Search messages across chats" testID="memory-chat-search" placeholder="Search all chats and projects"
        placeholderTextColor={colors.muted} value={messageQuery} autoCorrect={false}
        onChangeText={value => { setMessageQuery(value); setShown(PAGE) }} style={[input, { minHeight: 46 }]} />
      {!replies.length && <Txt tone="muted" testID="memory-no-replies">{term ? 'No completed messages match.' : 'There are no completed messages in this chat yet.'}</Txt>}
      <Txt tone="muted">Pick one, then trim it to what’s worth remembering. Nothing is saved until you review it.</Txt>
      <View role="group" aria-label="Messages, newest first" testID="memory-replies" style={{ gap: 2 }}>
        {replies.slice(-shown).reverse().map(({ message, key, text, name }) => {
          const source = sources.get(message.threadId)
          const speaker = source ? nameOf(source.agentId) ?? 'Assistant' : replier
          const excerpt = name ? text + '\n\nSource · ' + name + ' via ' + speaker : contentOf(message)
          const used = memories.some(({ sourceId }) => sourceId === message.id)
          return (
            <Pressable key={key} role="button" aria-label={`Use message: ${titleFrom(excerpt)}${used ? ', already in memory' : ''}`} testID={`memory-reply-${key}`} onPress={() => add(excerpt, message.id)}
              style={(press) => ({ minHeight: 48, padding: 10, borderRadius: 12, outlineColor: colors.accent, backgroundColor: press.pressed || (press as { hovered?: boolean }).hovered ? colors.soft : 'transparent' })}>
              <Txt size={12} tone="muted">{message.role === 'user' ? 'You' : name || speaker}{term && source ? ' · ' + source.title : ''}{used ? ' · message linked to memory' : ''}</Txt>
              <Txt numberOfLines={3}>{excerpt}</Txt>
            </Pressable>
          )
        })}
        {replies.length > shown ? <Button label="Show earlier messages" tone="muted" testID="memory-show-earlier" onPress={() => setShown(shown + PAGE)} /> : null}
      </View>
    </>
  }

  const planRow = ({ memory, added, blocked }: MemoryImport['items'][number]) => (
    <View key={memory.id} role="listitem" testID={`memory-plan-${memory.id}`} style={{ paddingVertical: 12, gap: 5, borderTopWidth: 1, borderColor: colors.line }}>
      <Txt size={12.5} tone="muted">
        <Txt size={12.5} weight="600" tone={blocked ? 'muted' : 'accent'}>{blocked ? 'Not restored' : STATUS[memory.status]}</Txt>
        {` · ${KINDS.find(([kind]) => kind === memory.kind)![1]} · ${placeLabel(memory)} · v${memory.version}`}
      </Txt>
      <Txt selectable tone={blocked ? 'muted' : 'ink'}>{memory.text}</Txt>
      <Txt size={12.5} tone="muted">{blocked ?? `Adds ${added} ${added === 1 ? 'version' : 'versions'}${memories.some(({ id }) => id === memory.id) ? ' to a memory already here' : ''}.`}</Txt>
    </View>
  )
  const restorer = () => <>
    <Txt tone="muted">Snapshots come from the Brain folder in your Library. Restoring adds what is missing and keeps each status. Memory already here is never overwritten.</Txt>
    {preview ? <>
      <Txt role="heading" aria-level={2} weight="600">{preview.name}</Txt>
      <Txt role="status" size={13} tone="muted" testID="memory-plan">
        {`${restorable.length} to restore · ${preview.plan.items.length - restorable.length} not restored · ${preview.plan.unchanged} already here`}
      </Txt>
      {restorable.some(({ memory }) => memory.status === 'active' && memory.kind !== 'fact')
        ? <Txt size={13} tone="accent">Active preferences and decisions below will be included automatically in new messages where they apply.</Txt> : null}
      <View role="list" aria-label="Snapshot contents">{[...preview.plan.items].sort((a, b) => Number(Boolean(a.blocked)) - Number(Boolean(b.blocked))).map(planRow)}</View>
    </> : snapshots?.length ? (
      <View role="group" aria-label="Snapshots, newest first" testID="memory-snapshots" style={{ gap: 6, alignItems: 'flex-start' }}>
        {snapshots.map((name) => <Button key={name} label={name} testID={`memory-snapshot-${name}`} disabled={Boolean(busy)} onPress={() => check(name)} />)}
      </View>
    ) : snapshots ? <Txt tone="muted" testID="memory-no-snapshots">No snapshots yet. Save one here, or copy a Memory-snapshot file into Brain.</Txt> : null}
  </>

  const input = { color: colors.ink, fontSize: 16, paddingHorizontal: 13, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.base, outlineColor: colors.accent }
  const over = draft ? draft.fields.text.trim().length - MAX_TEXT : 0
  const editor = ({ base, sourceId, fields }: Draft) => {
    // A record from another project or agent can stay where it is.
    const options = !places.some(p => samePlace(fields,p)) ? [fields, ...places] : places
    return <>
      <View style={{ gap: 6 }}>
        {base && base.version > 1 && <Button label={history.length ? 'Hide versions' : 'Earlier versions'} testID="memory-versions"
          disabled={Boolean(busy)} onPress={() => {
            if (history.length) return setHistory([])
            void run('Loading…', 'Could not load earlier versions.', async () => {
              setHistory((await client.memoryHistory(base.id)).filter(m => m.version < base.version))
              return ''
            })
          }} />}
        {history.map(m => <View key={m.version} style={{gap:4}}>
          <Txt size={13} tone="muted">v{m.version} · {placeLabel(m)} · {m.kind} · {m.status}</Txt>
          <Txt selectable>{m.text}</Txt>
          <Button label="Use this text" testID={'memory-use-' + m.version} disabled={Boolean(busy)}
            onPress={() => { change({text:m.text}); setHistory([]) }} />
        </View>)}
        <Txt size={12.5} weight="600" tone="muted">Remember</Txt>
        <TextInput aria-label="Memory text" testID="memory-text" multiline value={fields.text} editable={!busy} autoFocus={!narrow && !base && !sourceId}
          onChangeText={(text) => change({ text })} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          style={[input, { lineHeight: 23, minHeight: 110, maxHeight: narrow ? 220 : 280, paddingVertical: 11, textAlignVertical: 'top' }, growingInput, { borderColor: focused ? colors.accent : colors.line }]} />
        {over > 0 ? <Txt role="status" size={12.5} tone="accent" testID="memory-too-long">Shorten this by {over.toLocaleString('en-US')} characters to save.</Txt> : null}
        <Txt size={12.5} tone="muted" numberOfLines={2} testID="memory-form-source">{draft?.proposal ? 'Copied from a note · verify the source and scope' : sourceOf({ sourceId })}</Txt>
      </View>
      <View style={{ gap: 6 }}>
        <Txt size={12.5} weight="600" tone="muted">Kind</Txt>
        <Choices label="Kind" disabled={Boolean(busy)} isSelected={(kind) => kind === fields.kind} onPick={(kind) => change({ kind })}
          options={KINDS.map(([value, label]) => ({ id: `memory-kind-${value}`, label, value }))} />
        <Txt size={12.5} tone="muted" testID="memory-kind-hint">
          {fields.kind === 'fact' ? 'Sent only when you add it to a message.' : 'When active, included automatically in new messages where it applies.'}
        </Txt>
      </View>
      <View style={{ gap: 6 }}>
        <Txt size={12.5} weight="600" tone="muted">Applies to</Txt>
        <Choices label="Applies to" disabled={Boolean(busy)} isSelected={(place) => samePlace(place, fields)} onPick={({ scope, target }) => change({ scope, target })}
          options={options.map((value) => ({ id: places.includes(value) ? `memory-scope-${value.scope}` : 'memory-scope-original', label: placeLabel(value), value }))} />
      </View>
    </>
  }

  const messageStyle = { paddingHorizontal: 22, paddingTop: 8 }
  const header = <>
    {view === 'list' ? (
      <View style={{ paddingHorizontal: 22, paddingTop: 8, gap: 6 }}>
        <TextInput aria-label="Search memory" testID="memory-search" placeholder="Search all memory" placeholderTextColor={colors.muted} autoCapitalize="none" autoCorrect={false}
          value={query} onChangeText={setQuery} style={[input, { minHeight: 46 }]} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          <Button kind="soft" label="Add" icon="plus" testID="memory-add" disabled={Boolean(busy)} onPress={() => add()} />
          <Button kind="soft" label="From a message" testID="memory-propose" disabled={Boolean(busy)} onPress={() => { setShown(PAGE); setMessageQuery(''); go('pick') }} />
          <Button kind="soft" label="From notes" testID="memory-notes" disabled={Boolean(busy)} onPress={() => go('notes')} />
          <Button label="Export all versions" tone="muted" testID="memory-export" disabled={Boolean(busy) || !memories.length} onPress={exportAll} />
          <Button label="Save snapshot" tone="muted" testID="memory-snapshot" disabled={Boolean(busy) || !memories.length} onPress={saveSnapshot} />
          <Button label="Restore snapshot" tone="muted" testID="memory-restore-open" disabled={Boolean(busy)} onPress={openRestore} />
        </View>
      </View>
    ) : null}
    {conflict && latest && draft ? (
      <View testID="memory-conflict" style={{ marginHorizontal: 22, marginTop: 8, padding: 12, borderRadius: 12, backgroundColor: colors.soft, gap: 6 }}>
        <Txt role="alert" size={13}>This memory changed somewhere else. The latest version says: “{latest.text}”</Txt>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button kind="soft" label="Keep my edits" testID="memory-conflict-keep" onPress={() => { setView({ ...draft, base: latest, initial: fieldsOf(latest) }); setError('') }} />
          <Button label="Load latest" testID="memory-conflict-reload" onPress={() => edit(latest)} />
        </View>
      </View>
    ) : null}
    {error && !conflict ? <Txt role="alert" testID="memory-error" tone="accent" style={messageStyle}>{error}</Txt> : null}
    {busy || notice ? <Txt role="status" selectable testID="memory-status" size={13} tone="muted" style={messageStyle}>{busy && offline ? 'Waiting to reconnect…' : busy || notice}</Txt> : null}
  </>

  const blocked = Boolean(busy) || over > 0 || conflict || !draft?.fields.text.trim() || Boolean(draft.base && !dirty)
  const footer = leaving || view !== 'list' ? (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 8, paddingHorizontal: 22, paddingVertical: 12, borderTopWidth: 1, borderColor: colors.line }}>
      {leaving ? <>
        <Txt role="alert" testID="memory-leave" size={13} style={{ flexGrow: 1, flexShrink: 1, flexBasis: 180 }}>
          {busy ? 'Still working. If you close now, you won’t see whether it worked.' : 'Leave without saving your edits?'}
        </Txt>
        <Button label={busy ? 'Close anyway' : 'Discard'} testID="memory-discard" onPress={() => (busy || leaving === 'close' ? onClose() : go('list'))} />
        <Button kind="primary" label={busy ? 'Wait' : 'Keep editing'} testID="memory-keep-editing" onPress={() => setLeaving(null)} />
      </> : <>
        <Button label="Cancel" tone="muted" testID="memory-cancel" disabled={Boolean(busy)} onPress={() => leave('list')} />
        {draft ? <Button kind="primary" label={draft.base ? 'Save changes' : draft.sourceId || draft.proposal ? 'Save proposal' : 'Add memory'} testID="memory-save" disabled={blocked} onPress={save} /> : null}
        {preview ? <Button label="Choose another" testID="memory-restore-back" disabled={Boolean(busy)} onPress={() => { setPreview(undefined); setError('') }} /> : null}
        {restorable.length ? <Button kind="primary" label={`Restore ${restorable.length}`} testID="memory-restore-run" disabled={Boolean(busy)} onPress={restore} /> : null}
      </>}
    </View>
  ) : null

  return (
    <Sheet title={view === 'notes' ? 'Knowledge' : view === 'list' ? 'Memory' : view === 'pick' ? 'Choose a message' : view === 'restore' ? 'Restore memory' : view.base ? 'Edit memory' : view.sourceId || view.proposal ? 'Review proposal' : 'Add memory'}
      testID="memory-sheet" narrow={narrow} tall page={typeof view === 'string' ? view : 'edit'} header={header} footer={footer} onClose={() => leave('close')}>
      {view === 'notes' ? <Knowledge client={client} threadId={thread.agentId && !thread.work?.archived ? thread.id : undefined}
        review={text => add(text, undefined, true)} /> : view === 'list' ? <>
          {thread.agentId ? <Txt size={13} tone="muted">Agent preferences follow {replier}. Project decisions stay here. Active Everywhere decisions and preferences also go to the configured shared brain. Facts require manual attachment.</Txt> : null}
          {list()}
        </> : view === 'pick' ? picker() : view === 'restore' ? restorer() : editor(view)}
    </Sheet>
  )
}
