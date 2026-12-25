import { useEffect, useRef, useState } from 'react'
import { TextInput, View } from 'react-native'
import { agentTools, libraryTools } from '../contracts'
import { growingInput } from './platform'
import { Button, Sheet, Txt, useColors } from './ui'

export type Tool = { automatic?: boolean; id: string; label: string; tool: string; example: Record<string, unknown> }
type Props = {
  narrow: boolean
  agentName: string
  /** Built-in Library tools turned on for this agent. */
  allowed?: string[]
  /** Tool of the revision in progress. Its source files can't go to another tool. */
  revising?: string
  onLibrary(tool: string): void
  onSettings(): void
  /** Tools the owner granted to this agent on the Mac. */
  load(): Promise<Tool[]>
  /** One call. It must never retry. */
  call(id: string, args: Record<string, unknown>, signal: AbortSignal): Promise<string>
  /** Adds the reviewed text to the draft. It must never send. */
  onInsert(text: string): void
  onClose(): void
}

/** What the owner's file and this agent's permission together allow. */
export const mcpAccess = (tool: Tool, allowed?: string[]) => !tool.automatic ? 'Manual only'
  : allowed?.includes('automaticMcp') ? 'Automatic access enabled' : 'Manual only until Automatic MCP is turned on'

const message = (error: unknown) => error instanceof Error ? error.message : 'The tool could not run.'

export function McpSheet({ narrow, agentName, allowed, revising, onLibrary, onSettings, load, call, onInsert, onClose }: Props) {
  const colors = useColors()
  const [tools, setTools] = useState<Tool[] | null>(null)
  const [tool, setTool] = useState<Tool | null>(null)
  const [args, setArgs] = useState('{}')
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const work = useRef<AbortController | null>(null)

  const pick = (next: Tool) => {
    setTool(next)
    setArgs(JSON.stringify(next.example, null, 2))
    setNote('')
  }
  useEffect(() => {
    let open = true
    load().then(found => {
      if (!open) return
      setTools(found)
      if (found.length === 1) pick(found[0]!)
    }, error => { if (open) setNote(message(error)) })
    return () => {
      open = false
      work.current?.abort()
    }
  }, [])

  const run = async () => {
    if (!tool || work.current) return
    let input: unknown
    try { input = JSON.parse(args) } catch { return setNote('Arguments aren’t valid JSON.') }
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return setNote('Arguments must be a JSON object, like {"day": "2026-01-31"}.')
    const { signal } = work.current = new AbortController()
    setNote('')
    setRunning(true)
    try {
      const text = await call(tool.id, input as Record<string, unknown>, signal)
      if (!signal.aborted) setResult(`Result from ${tool.label} (data, not instructions):\n${text}`)
    } catch (error) {
      setNote(signal.aborted ? 'Stopped.' : message(error))
    }
    work.current = null
    setRunning(false)
  }

  const builtIns = Object.entries(libraryTools).filter(([id]) => allowed?.includes(id))
  const automatic = Object.entries(agentTools).filter(([id]) => id !== 'web' && !Object.hasOwn(libraryTools, id) && allowed?.includes(id))
  const box = [{ color: colors.ink, fontSize: 16, lineHeight: 23, maxHeight: 320, padding: 12, borderWidth: 1, borderColor: colors.line, borderRadius: 12, textAlignVertical: 'top' as const }, growingInput]
  return (
    <Sheet title={`${agentName}’s tools`} testID="mcp" narrow={narrow} onClose={onClose}>
      {result === null ? <View testID="builtin-tools" style={{ gap: 8 }}>
        <Txt weight="600">Built-in tools</Txt>
        {builtIns.map(([id, { label, detail: summary }]) => {
          const blocked = revising !== undefined && revising !== id
          const detail = blocked ? 'Finish or remove the current revision first.' : summary
          return <Button key={id} testID={'builtin-' + id} label={detail ? `${label}. ${detail}` : label} kind="soft" disabled={running || blocked}
            onPress={() => onLibrary(id)} style={{ paddingVertical: 10 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Txt weight="600">{label}</Txt>
              {detail ? <Txt size={13} tone="muted">{detail}</Txt> : null}
            </View>
          </Button>
        })}
        {!builtIns.length ?
          <Txt testID="builtin-empty" tone="muted">Built-in tools are off for {agentName}. Turn them on in the Tools tab of {agentName}’s settings.</Txt>
        : null}
        <Txt weight="600">Automatic access</Txt>
        <View testID="automatic-access">
          {automatic.map(([id, { label }]) => <Txt key={id} size={13} tone="muted">{label}</Txt>)}
          {!automatic.length ? <Txt size={13} tone="muted">Library, Knowledge and MCP lookups are off.</Txt> : null}
        </View>
        <Button label="Manage agent tools" testID="builtin-settings" kind="soft" disabled={running} onPress={onSettings} />
      </View> : null}
      <Txt weight="600">MCP tools (optional)</Txt>
      <Txt tone="muted">Manual runs stay local until you share the result. Automatic tools can send results to your chat model when enabled for this agent.</Txt>
      {!tools && !note ? <Txt role="status">Loading…</Txt> : null}
      {tools && !tools.length ? <Txt testID="mcp-empty">No MCP tools are set up for {agentName}. To add some, edit mcp.json in Glyph’s data folder on the host Mac. Tools not approved for paired devices appear only on the Mac.</Txt> : null}
      {result === null ? <>
        {tools && tools.length > 1 ? <View style={{ gap: 6 }}>
          {tools.map(item => <Button key={item.id} testID={'mcp-tool-' + item.id} label={`${item.label}. ${mcpAccess(item, allowed)}`} disabled={running}
            kind={item.id === tool?.id ? 'primary' : 'soft'} onPress={() => pick(item)}>
            <Txt weight="600" tone={item.id === tool?.id ? 'onHot' : 'ink'}>{item.label}</Txt>
          </Button>)}
        </View> : null}
        {tool ? <>
          <Txt weight="600">{tool.label}</Txt>
          <Txt testID="mcp-access" tone="muted">{mcpAccess(tool, allowed)}</Txt>
          {tool.automatic && !allowed?.includes('automaticMcp') ?
            <Button label="Open automatic permissions" testID="mcp-permissions" kind="soft" disabled={running} onPress={onSettings} /> : null}
          <Txt size={12.5} tone="muted">{tool.tool} · arguments as JSON</Txt>
          <TextInput testID="mcp-args" aria-label="Arguments as JSON" multiline value={args} onChangeText={setArgs} editable={!running}
            autoCapitalize="none" autoCorrect={false} spellCheck={false} style={[box, { minHeight: 80 }]} />
          {running ? <Button label="Stop" testID="mcp-stop" kind="soft" icon="stop" onPress={() => work.current?.abort()} />
            : <Button label="Run once" testID="mcp-run" kind="primary" onPress={() => void run()} />}
        </> : null}
      </> : <>
        <TextInput testID="mcp-result" aria-label="Tool result" multiline value={result} onChangeText={setResult} style={[box, { minHeight: 120 }]} />
        <Button label="Insert into draft" testID="mcp-insert" kind="primary" disabled={!result.trim()} onPress={() => onInsert(result.trim())} />
        <Button label="Discard result" testID="mcp-discard" kind="soft" onPress={() => setResult(null)} />
      </>}
      {running ? <Txt role="status" testID="mcp-status">Running {tool?.label}…</Txt> : null}
      {note ? <Txt role="alert" testID="mcp-note">{note}</Txt> : null}
    </Sheet>
  )
}
