import { useEffect, useRef, useState } from 'react'
import { TextInput, View } from 'react-native'
import type { GlyphClient } from './connection'
import { Button, Txt, useColors } from './ui'

type Note = { path: string; text: string }
type Source = Awaited<ReturnType<GlyphClient['mcpTools']>>[number]

function rankedNotes(raw: string, project: string): Note[] {
  const { results } = JSON.parse(raw)
  if (!Array.isArray(results)) throw Error('Unexpected Basic Memory response.')
  return results.slice(0, 5).flatMap(hit => {
    const body = hit?.matched_chunk || hit?.content
    if (typeof body !== 'string' || !body.trim() || typeof hit.file_path !== 'string') return []
    return [{ path: project + '/' + hit.file_path, text: body.slice(0, 3400) }]
  })
}

export function Knowledge({ client, threadId, review }: {
  client: GlyphClient; threadId?: string; review(text: string): void
}) {
  const colors = useColors()
  const [query, setQuery] = useState('')
  const [sources, setSources] = useState<Source[]>([])
  const [problem, setProblem] = useState('')
  const [result, setResult] = useState<{ label: string; notes: Note[] }>()
  const pending = useRef<AbortController | null>(null)
  async function search(source?: Source) {
    pending.current?.abort()
    const call = new AbortController()
    pending.current = call
    setResult(undefined)
    setProblem('')
    try {
      const term = query.trim()
      if (threadId && source?.project) {
        const raw = await client.callMcp(threadId, source.id, { query: term }, call.signal)
        if (!call.signal.aborted) setResult({ label: 'Basic Memory · ranked excerpts for “' + term + '”',
          notes: rankedNotes(raw, source.project) })
      } else {
        const { folder, exists, truncated, notes } = await client.knowledge(term)
        if (!call.signal.aborted) setResult({
          label: (exists ? 'Markdown · ' : 'Add Markdown files on the Mac in a new folder at ') + folder +
            (term ? ' · “' + term + '”' : '') + (truncated ? ' · Some notes may be missing. Narrow the search or check file sizes.' : ''),
          notes: notes.map(note => ({ ...note, path: 'Knowledge/' + note.path })),
        })
      }
    } catch (e) {
      if (!call.signal.aborted) setProblem(e instanceof Error ? e.message : 'Search unavailable.')
    }
  }
  useEffect(() => {
    let stale = false
    void search()
    if (threadId) client.mcpTools(threadId).then(tools => {
      if (!stale) setSources(tools.filter(t => t.tool === 'bm_search' && t.project))
    }, () => { if (!stale) setProblem('Could not check Basic Memory connections.') })
    return () => { stale = true; pending.current?.abort() }
  }, [client, threadId])
  return <View style={{ gap: 12 }}>
    <Txt tone="muted">Review a copy before adding it to memory. Later file changes won’t change saved instructions.</Txt>
    <TextInput testID="knowledge-query" aria-label="Search notes" placeholder="Search notes" placeholderTextColor={colors.muted}
      style={{ backgroundColor: colors.soft, color: colors.ink, borderRadius: 10, padding: 12, fontSize: 16 }}
      maxLength={200} value={query} onChangeText={setQuery} onSubmitEditing={() => void search()} />
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      <Button kind="soft" label="Search folder" onPress={() => void search()} />
      {sources.map(s => <Button key={s.id} kind="soft" label={'Basic Memory · ' + s.project}
        disabled={!query.trim()} onPress={() => void search(s)} />)}
    </View>
    {!sources.length && <Txt size={13} tone="muted">For ranked search, connect a Basic Memory project to this agent on the Mac.</Txt>}
    {problem ? <Txt role="alert">{problem}</Txt> : null}
    {result ? <Txt selectable size={13} tone="muted">{result.label}</Txt> : !problem && <Txt role="status">Searching…</Txt>}
    {result && !result.notes.length && <Txt>No matching notes.</Txt>}
    {result?.notes.map(({ path, text }, i) => <View key={i} style={{ gap: 6 }}>
      <Txt weight="600" selectable>{path}</Txt>
      <Txt numberOfLines={4} selectable>{text}</Txt>
      <Button label="Review excerpt" testID={'review-note-' + i}
        onPress={() => review(text + '\n\nSource · ' + path.slice(0, 560))} />
    </View>)}
  </View>
}
