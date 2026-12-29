// Optional: chat through a Paseo 0.22.4 daemon on this Mac, using only the root export of @getpaseo/client.
//
// Limits
// - Paseo owns the account, billing, environment and system prompt. A reply here is no evidence of a subscription.
// - Paseo and the CLI keep the archived prompt and reply in their own history. The SDK root cannot delete them.
// - Codex cannot start without tools here. It runs read-only and any tool use fails the turn, but a read may already have run.
//   The same holds for a turn with Glyph tools: Paseo's Codex options cannot remove the shell or the owner's own MCP servers.
// - Paseo stores an agent's MCP address with its record and gives it to the provider again on resume. A continued chat
//   therefore keeps one address, which serves only the turn in progress and refuses everything else.
// - Paseo keeps a copy of every picture it is sent, and archiving does not remove it.
// - The SDK root has no cancel call. Stopping archives the agent, which ends its process.
// - If the connection or this host dies, the daemon may still finish the turn. It denies every permission request by
//   itself. A disconnected agent or workspace can remain in Paseo.
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { validModelId, type Step, type Task } from '../contracts/index.ts'
import type { RunInput, PaseoCheckpoint } from './provider.ts'
import type { ChatResult } from './cli.ts'
import { openSessionEndpoint, type Connection, type SessionEndpoint } from './turnMcp.ts'
import { access, AccessError, checkAccess, type Access } from './paseo-access.ts'

const VERSION = '0.22.4'
const CONNECT_MS = 3_000
const DISCOVERY_MS = 2_000 // With connecting and closing, stays under the client’s ten-second request limit.
const CLEANUP_MS = 10_000
const CHAT_MS = 10 * 60_000
const WORK_MS = 60 * 60_000
const IDLE_MS = 8 * 60 * 60_000

export class PaseoError extends Error {}

// The part of the SDK root used here. The package is installed separately, so its own types are not available.
type Usage = { inputTokens?: number; cachedInputTokens?: number; outputTokens?: number; totalCostUsd?: number; contextWindowUsedTokens?: number; contextWindowMaxTokens?: number }
type Detail = { type?: string; command?: string; exitCode?: number | null; filePath?: string; query?: string; toolName?: string; url?: string; description?: string; subAgentType?: string; label?: string }
type StreamEvent = { type: string; item?: { type: string; text?: string; messageId?: string; name?: string; status?: string; callId?: string; detail?: Detail; items?: { text?: string; completed?: boolean; status?: string }[] }; usage?: Usage; nextTurnPending?: boolean }
type Snapshot = { updatedAt: string; status: string; archivedAt?: string | null; workspaceId: string }
type Finish = { final?: Snapshot; status: 'idle' | 'error' | 'permission' | 'timeout'; lastMessage: string | null }
type Agent = {
  timeline: {
    refetch(options: object): Promise<{
      agent: Snapshot & { id: string; provider: string; model: string }
      hasNewer: boolean; error?: unknown; gap?: unknown; staleCursor?: boolean
      entries: { item: { type: string; clientMessageId?: string; text?: string }; collapsed?: unknown[] }[]
    }>
    subscribe(handler: (event: { event: StreamEvent }) => void): { ready: Promise<unknown> } }
  refresh(): Promise<unknown>
  current(): Snapshot | null
  send(text: string, options: { messageId: string; images?: { data: string; mimeType: string }[] }): Promise<void>
  waitForFinish(timeoutMs: number): Promise<Finish>
  archive(): Promise<unknown>
}
type Workspace = { agents: { create(options: object): Promise<Agent> } }
type Entry = { provider: string; status: 'ready' | 'loading' | 'error' | 'unavailable'; enabled: boolean; models?: { id: string; isSelectable?: boolean }[] }
type Listed = { state: Entry['status'] | 'disabled'; models: string[] }
type Client = {
  connect(): Promise<void>
  close(): Promise<void>
  getConnectionState(): { status: string }
  config: { get(): Promise<{ config: { tools?: { enabled?: boolean } } }> }
  providers: { snapshot(): Promise<{ entries: Entry[] }> }
  agents: { ref(id: string): Agent }
  workspaces: {
    create(options: object): Promise<Workspace>
    archive(id: string, options: { force: boolean }): Promise<{ archivedAt: string | null }>
  }
}

const quiet = { debug() {}, info() {}, warn() {}, error() {} }

async function open(): Promise<Client> {
  const root = join(homedir(), '.local/share/glyph-os/paseo')
  let create: (config: object) => Client
  let binding: { port?: unknown; password?: unknown } | null
  try {
    const { version } = JSON.parse(await readFile(join(root, 'node_modules/@getpaseo/client/package.json'), 'utf8'))
    if (version !== VERSION) throw new Error('Unexpected version')
    binding = JSON.parse(await readFile(join(root, 'connection.json'), 'utf8'))
    // Resolving by name honors the package's export map. The package is ESM, so it is loaded with import().
    const entry = createRequire(join(root, 'package.json')).resolve('@getpaseo/client')
    create = (await import(pathToFileURL(entry).href)).createPaseoClient
  } catch {
    throw new PaseoError('Paseo is not set up on this Mac.')
  }
  const { port, password } = binding ?? {}
  if (!Number.isInteger(port) || Number(port) < 1 || Number(port) > 65535 || typeof password !== 'string' || !password) {
    throw new PaseoError('The saved Paseo connection is not valid.')
  }
  const client = create({
    url: `ws://127.0.0.1:${port}/ws`, password, connectTimeoutMs: CONNECT_MS, reconnect: { enabled: false }, logger: quiet,
    capabilities: { projectless_workspaces: true }, // Required for a directory that belongs to no project.
  })
  try {
    await within(client.connect(), CONNECT_MS + 500)
    // These tools let a model start further agents with their own permissions.
    const { config } = await within(client.config.get(), CONNECT_MS)
    if (config.tools?.enabled !== false) throw new PaseoError('Turn off Paseo’s agent tools before using it with Glyph OS.')
    return client
  } catch (error) {
    await close(client)
    throw error instanceof PaseoError ? error : new PaseoError('Paseo is not reachable on this Mac.')
  }
}

const close = (client: Client) => within(client.close(), 1_000).catch(() => {})

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  const timer = new AbortController()
  try {
    return await Promise.race([work, sleep(ms, undefined, { signal: timer.signal }).then(() => { throw new Error('Timed out') })])
  } finally {
    timer.abort()
  }
}

// Ready proves the daemon, password and tool setting. Neither it nor a model list proves that a provider is signed in.
export async function paseoStatus(listModels = true): Promise<{ ready: boolean; providers?: Record<'codex' | 'claude', Listed> }> {
  const client = await open().catch(() => null)
  if (!client) return { ready: false }
  try {
    if (!listModels) return { ready: true }
    return { ready: true, providers: await discover(client) }
  } catch {
    return { ready: true } // Chat still works with an exact model ID.
  } finally {
    await close(client)
  }
}

// A snapshot returns at once and starts Paseo's own lookup, which sends no prompt. A slow lookup continues in
// the daemon, so a later check finds it. Provider errors can hold private details and stay here.
async function discover(client: Client) {
  const deadline = Date.now() + DISCOVERY_MS
  for (;;) {
    const { entries } = await within(client.providers.snapshot(), Math.max(1, deadline - Date.now()))
    const listed = (id: string): Listed => {
      const entry = entries.find(({ provider }) => provider === id)
      if (!entry) return { state: 'unavailable', models: [] }
      if (!entry.enabled) return { state: 'disabled', models: [] }
      const models = entry.status === 'ready' ? entry.models ?? [] : []
      return { state: entry.status, models: [...new Set(models.filter(model => model.isSelectable !== false).map(({ id }) => id).filter(validModelId))] }
    }
    const found = { codex: listed('codex'), claude: listed('claude') }
    if (Object.values(found).every(({ state }) => state !== 'loading') || Date.now() + 250 >= deadline) return found
    await sleep(250)
  }
}

const permissions = {
  codex: { modeId: 'auto', options: { approval_policy: 'on-request', sandbox_mode: 'read-only', web_search: 'disabled' } },
  // Saved allow rules, hooks and CLAUDE.md files must not apply. --restricted conflicts with a flag Paseo always passes.
  claude: { modeId: 'default', options: { extraArgs: {
    tools: '', 'safe-mode': null, 'strict-mcp-config': null, 'disable-slash-commands': null, 'no-chrome': null,
  } } },
}
// Safe mode also drops the MCP server Paseo passes in, so saved settings are left out by source instead.
const nativeClaude = { modeId: 'default', options: { extraArgs: {
  tools: '', 'setting-sources': '', 'strict-mcp-config': null, 'disable-slash-commands': null, 'no-chrome': null,
} } }
const nativeClaudeEnv = { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
const claudeEnv = {
  CLAUDE_CODE_MAX_RETRIES: '0',
  CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: '1',
  CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1',
  CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP: '1',
}

// The URL carries a secret. It goes only into the agent's configuration, never into progress, results or errors.
type Native = Connection

function checkNative({ url, names }: Native) {
  const { protocol, hostname } = URL.parse(url) ?? {}
  if (protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(hostname ?? '') ||
      !names.length || names.some(name => !/^[A-Za-z0-9_-]{1,52}$/.test(name))) { // Providers cap the prefixed name at 64.
    throw new PaseoError('The tools for this turn are not valid.')
  }
}

type Tools = { endpoint: SessionEndpoint; key: string; descriptions: Record<string, string> }
type Handle = { workspaceId: string; agentId: string; updatedAt: string; tools?: Tools; claudeTotal?: number }
/** drop retires a prior agent that no turn took over. */
type Session = { prior?: Handle; request: string; keep(handle: Handle, replyId: string): void; drop(): void }

// Only the daemon holds the transcript. Match the whole segment even when the fallback prompt is shorter.
export class PaseoSessions {
  private idle = new Map<string, { handle: Handle; context: string; ids: string[]; until: number; timer: NodeJS.Timeout }>()

  take(thread: string, next?: RunInput['continuation']): Session | undefined {
    const entry = this.idle.get(thread)
    let prior: Handle | undefined
    if (entry) {
      clearTimeout(entry.timer)
      this.idle.delete(thread)
      // The timer stops while the Mac sleeps, so the clock is checked too.
      if (next && Date.now() < entry.until && entry.context === next.context && entry.ids.length === next.previous.length &&
          entry.ids.every((id, i) => id === next.previous[i])) prior = entry.handle
      else void discard(entry.handle)
    }
    if (!next) return
    const session: Session = {
      prior, request: next.request,
      keep: (handle, replyId) => {
        this.take(thread)
        const timer = setTimeout(() => this.take(thread), IDLE_MS).unref()
        this.idle.set(thread, { handle, context: next.context, ids: [...next.previous, replyId], until: Date.now() + IDLE_MS, timer })
      },
      drop() {
        if (session.prior) void discard(session.prior)
        session.prior = undefined
      },
    }
    return session
  }

  close() {
    for (const thread of this.idle.keys()) this.take(thread)
  }
}

function discard(handle: Handle) {
  handle.tools?.endpoint.close()
  return retire(handle)
}

async function retire(handle: Handle) {
  const client = await open().catch(() => null)
  if (!client) return
  await cleanup(client, handle.workspaceId, handle.agentId, Promise.resolve())
  await close(client)
}

type Reply = ChatResult & { toolCalls?: string[]; steps?: Step[]; plan?: Task[]; session?: 'new' | 'continued' } & Context
/** Tokens in the model's context after the turn, its size, and how often the provider compacted it during the turn. */
type Context = { contextTokens?: number; contextWindow?: number; compactions?: number }

const STEPS = 120
const brief = (text: string, length: number) => text.length > length ? text.slice(0, length - 1) + '…' : text
// Steps are stored and reach paired devices. Pattern-based, so a secret in an unusual form can still pass.
const masked = (text: string) => text
  .replace(/((?:password|passwd|secret|token|api[_-]?key|authorization|bearer)["']?\s*[=: ]\s*["']?)[^\s"']+/gi, '$1•••')
  .replace(/[A-Za-z0-9+/_-]{40,}/g, '•••')
const PARTS = 16
const box = /^[ \t]*[-*][ \t]*\[([ xX~>])\][ \t]+(\S.*)$/

// The agent states its plan as checklist lines in what it writes between actions. Returns the text without them.
function check(plan: Task[], text: string) {
  const prose: string[] = []
  for (const line of text.split('\n')) {
    const [, mark, words] = box.exec(line) ?? []
    if (!words) { prose.push(line); continue }
    const part = brief(masked(words.trim()), 140)
    const key = part.toLowerCase().replace(/\s+/g, ' ')
    const state = mark === ' ' ? 'pending' : mark === '~' || mark === '>' ? 'active' : 'done'
    const normalized = (task: Task) => task.text.toLowerCase().replace(/\s+/g, ' ')
    let known = plan.find(task => normalized(task) === key)
    if (!known && state === 'done' && key.length >= 5) {
      const matches = plan.filter(task => normalized(task).startsWith(key + ' '))
      if (matches.length === 1) known = matches[0]
    }
    if (known) known.state = state
    else if (plan.length < PARTS) plan.push({ text: part, state })
    // Parts are worked in order and a tick can go missing on the way here, so a tick closes the parts before it.
    if (known && state === 'done') for (const task of plan) {
      if (task === known) break
      task.state = 'done'
    }
  }
  advance(plan)
  return prose.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

// Without a part marked as current, work is on the first one still open.
function advance(plan: Task[]) {
  if (plan.some(task => task.state === 'active')) return
  const next = plan.find(task => task.state === 'pending')
  if (next) next.state = 'active'
}

const file = (path = '') => path.split('/').filter(Boolean).at(-1) ?? 'a file'

// Paseo drops a command's description. A leading shell comment is the one plain-language label that survives.
function describe(name: string, detail: Detail = {}): Pick<Step, 'label' | 'detail'> {
  const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
  switch (detail.type) {
    case 'shell': {
      const command = text(detail.command)
      const comment = /^#+[ \t]*(\S[^\n]*)\n?/.exec(command)
      const rest = masked((comment ? command.slice(comment[0].length) : command).replace(/\s+/g, ' ').trim())
      return { label: comment ? brief(masked(comment[1].trim()), 120) : 'Run a command', ...(rest ? { detail: brief(rest, 240) } : {}) }
    }
    case 'read': return { label: 'Read ' + brief(file(text(detail.filePath)), 80), detail: brief(text(detail.filePath), 240) }
    case 'edit': return { label: 'Edit ' + brief(file(text(detail.filePath)), 80), detail: brief(text(detail.filePath), 240) }
    case 'write': return { label: 'Write ' + brief(file(text(detail.filePath)), 80), detail: brief(text(detail.filePath), 240) }
    case 'search': return { label: (detail.toolName === 'web_search' ? 'Search the web for ' : 'Search for ') + brief(masked(text(detail.query)) || 'something', 80) }
    case 'fetch': return { label: 'Open ' + (URL.parse(text(detail.url))?.hostname || 'a page') }
    case 'sub_agent': return { label: 'Hand off: ' + brief(masked(text(detail.description) || text(detail.subAgentType) || 'a task'), 100) }
    case 'plan': return { label: 'Make a plan' }
    default: return { label: brief(text(detail.label) || name, 80) }
  }
}

type Progress = (text: string, steps?: Step[], plan?: Task[]) => void

export async function runPaseo(
  id: string, provider: 'codex' | 'claude', model: string, prompt: string, signal: AbortSignal, progress?: Progress,
  session?: Session, stream = false, checkpoint?: RunInput['checkpoint'], images: Buffer[] = [],
  native?: Native,
): Promise<Reply> {
  if (native) {
    checkNative(native)
    // An agent keeps the address it was created with. Tools that end with their turn cannot join a chat.
    if (!native.tools) {
      session?.drop()
      session = undefined
    }
  }
  return runTurn(id, provider, model, prompt, signal, progress, session, stream, checkpoint, undefined, images, native)
}

// Runs one isolated agent in the owner's directory. Nothing is reused, so full access ends with this send.
export async function runWorkspacePaseo(
  id: string, provider: 'codex' | 'claude', model: string, prompt: string, signal: AbortSignal, progress: Progress,
  directory: string, mode: Access, native?: Native,
): Promise<Reply> {
  if (native) checkNative(native)
  const path = await checkAccess(provider, directory, mode).catch(error => {
    throw new PaseoError(error instanceof AccessError ? error.message : 'Glyph OS could not check this folder.')
  })
  return runTurn(id, provider, model, prompt, signal, progress, undefined, true, undefined, { path, mode }, [], native)
}

async function runTurn(
  id: string, provider: 'codex' | 'claude', model: string, prompt: string, signal: AbortSignal, progress?: Progress,
  session?: Session, stream = false, checkpoint?: RunInput['checkpoint'], work?: { path: string; mode: Access },
  images: Buffer[] = [], native?: Native,
): Promise<Reply> {
  if (!Object.hasOwn(permissions, provider) || !validModelId(model)) throw new PaseoError('Choose a specific Codex or Claude model.')
  if (!id || !prompt.trim()) throw new PaseoError('There is nothing to send.')
  signal.throwIfAborted()
  const client = await open()
  // Chosen here so cleanup can name them even when a creation response is lost.
  let workspaceId = `wks_${randomBytes(8).toString('hex')}`
  let agentId: string = randomUUID()
  let retained = false
  // Taken over here. From now on this turn either continues, keeps or retires it.
  let prior = session?.prior
  if (session) session.prior = undefined
  let tools = prior?.tools
  let release: (() => void) | undefined
  const turn = Promise.withResolvers<Usage | undefined>()
  const halt = Promise.withResolvers<never>()
  for (const { promise } of [turn, halt]) promise.catch(() => {})

  const abort = () => halt.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  const limit = setTimeout(() => halt.reject(new PaseoError(`Paseo did not finish within ${work ? 'one hour' : 'ten minutes'}.`)), work ? WORK_MS : CHAT_MS)
  // A creation call never settles after a lost connection, and the SDK root has no connection event.
  const watch = setInterval(() => {
    if (client.getConnectionState().status !== 'connected') halt.reject(new PaseoError('The connection to Paseo was lost before the reply finished.'))
  }, 200)
  const step = <T>(work: Promise<T>) => Promise.race([halt.promise, work])

  let creating: Promise<unknown> = Promise.resolve()
  const steps: Step[] = []
  const plan: Task[] = []
  let sent = false
  let result: Reply | undefined
  let failure: unknown
  try {
    signal.throwIfAborted()
    let agent: Agent | undefined
    let priorCost: number | undefined = 0
    if (prior && prior.tools?.key === native?.tools?.key) {
      const ref = client.agents.ref(prior.agentId)
      await step(within(ref.refresh(), CONNECT_MS))
      const snapshot = ref.current()
      // Paseo closes the process of a chat idle for an hour and resumes it on the next message.
      const resting = snapshot?.status === 'idle' || snapshot?.status === 'closed'
      if (resting && !snapshot.archivedAt && snapshot.updatedAt === prior.updatedAt &&
          snapshot.workspaceId === prior.workspaceId) {
        agent = ref
        priorCost = snapshot.status === 'idle' ? prior.claudeTotal : undefined
        workspaceId = prior.workspaceId
        agentId = prior.agentId
        progress?.('Continuing in Paseo…')
      } else if (resting) void retire(prior)
      prior = undefined
    }
    if (prior) void retire(prior)
    prior = undefined
    const continuing = Boolean(agent)
    let request = session?.request ?? prompt
    if (!continuing) {
      // Another agent may still hold the old address.
      tools?.endpoint.close()
      tools = undefined
    }
    if (session && native?.tools) {
      const { key, descriptions, serve } = native.tools
      const changed = Object.entries(descriptions).filter(([name, text]) => tools?.descriptions[name] !== text)
      // The provider may list tools only once per session.
      if (continuing && changed.length) request += '\n\nCurrent tool details. They replace the earlier descriptions of these tools.\n' + JSON.stringify(Object.fromEntries(changed))
      tools = { key, descriptions, endpoint: tools?.endpoint ?? await openSessionEndpoint() }
      release = tools.endpoint.bind(serve)
      native = { ...native, url: tools.endpoint.url }
    }
    if (!agent) {
      // Creating the workspace separately matters: an agent created with a prompt and no workspace
      // makes Paseo send that prompt to a second model for a title.
      const placed = client.workspaces.create({
        workspaceId, idempotencyKey: `glyph-${id}`, background: true,
        source: work ? { kind: 'directory', path: work.path } : { kind: 'managed_directory' }, title: work ? 'Glyph OS work' : 'Glyph OS chat',
      })
      creating = placed
      const workspace = await step(placed)
      progress?.('Starting ' + (provider === 'codex' ? 'Codex' : 'Claude') + ' in Paseo…')
      const settings = work ? access[work.mode][provider]
        : native && provider === 'claude' ? nativeClaude : permissions[provider]
      // Claude safe mode drops explicitly supplied MCP servers too. Keep the workspace
      // sandbox, tool allowlist, isolated settings and strict MCP configuration.
      let options = settings.options
      if (native && work?.mode === 'workspace' && provider === 'claude') {
        const workspaceOptions = access.workspace.claude.options
        const { 'safe-mode': _, ...extraArgs } = workspaceOptions.extraArgs
        options = { ...workspaceOptions, extraArgs }
      }
      const policy = work ? access[work.mode].toolPolicy : { unmatched: 'deny' }
      const created = workspace.agents.create({
        agentId, idempotencyKey: `glyph-${id}`, title: work ? 'Glyph OS work' : 'Glyph OS chat', background: true, autoArchive: !session,
        ...(provider === 'claude' ? { env: native && work?.mode !== 'full' ? { ...claudeEnv, ...nativeClaudeEnv } : claudeEnv } : {}),
        config: {
          provider: `${provider}/${model}`, modeId: settings.modeId, options,
          ...(work ? { systemPrompt: access[work.mode].systemPrompt } : {}),
          ...(native ? { mcpServers: { glyph: { type: 'http', url: native.url } } } : {}),
          toolPolicy: { ...policy, preapproved: native?.names.map(tool => ({ kind: 'mcp', server: 'glyph', tool })) ?? [] },
        },
      })
      creating = created
      agent = await step(created)
    }
    const names = new Set<string>()
    const calls = new Map<string, Step>()
    const allowed = new Map(native?.names.map(name => [(provider === 'claude' ? 'mcp__glyph__' : 'glyph.') + name, name]))
    let partial = ''
    let update = 'Getting started'
    let message: string | undefined
    const context = watchContext()
    await step(agent.timeline.subscribe(({ event }) => {
      const item = event.item
      if (sent) context.see(event)
      if (!sent && event.type === 'timeline') return
      const tool = event.type === 'timeline' && item?.type === 'tool_call' ? allowed.get(item.name ?? '') : undefined
      if ((work || tool) && event.type === 'timeline' && item?.type === 'tool_call') {
        const name = tool ?? (item.name?.slice(0,80) || 'a tool')
        // Glyph records confirmed MCP calls with their display labels.
        if ((!tool || !native?.tools) && names.size < 32) names.add(name)
        const known = item.callId ? calls.get(item.callId) : undefined
        if (!known && item.status !== 'running') return
        // What the agent said before acting is the reason for the action.
        const said = known ? '' : check(plan, partial)
        if (said) {
          update = brief(masked(said), 600)
          steps.push({ label: update, state: 'note' })
        }
        if (!known) partial = ''
        const entry = known ?? { label: name, state: 'running' as const }
        // Arguments can arrive after the call starts.
        // MCP arguments and results can contain private file contents. Expose only the granted name.
        Object.assign(entry, tool ? { label: name.replaceAll('_', ' ') } : describe(name, item.detail), { state: item.status === 'completed'
          ? typeof item.detail?.exitCode === 'number' && item.detail.exitCode !== 0 ? 'failed' : 'done'
          : item.status === 'failed' || item.status === 'canceled' ? item.status : 'running' })
        if (!known) {
          steps.push(entry)
          if (item.callId) calls.set(item.callId, entry)
          if (steps.length > STEPS) steps.shift()
        }
        // The bubble carries the agent's own words. Actions stay behind the details button.
        progress?.(tool && !said && update === 'Getting started' ? 'Using ' + tool + '…' : update,
          steps.map(entry => ({ ...entry })), plan.map(task => ({ ...task })))
        return
      }
      // Agents with a to-do tool report the whole list each time it changes.
      if (event.type === 'timeline' && item?.type === 'todo' && Array.isArray(item.items)) {
        plan.length = 0
        for (const { text, completed, status } of item.items.slice(0, PARTS)) {
          if (typeof text === 'string' && text.trim()) plan.push({ text: brief(masked(text.trim()), 140), state: completed || status === 'completed' ? 'done' : status === 'in_progress' ? 'active' : 'pending' })
        }
        advance(plan)
        progress?.(update, steps.map(entry => ({ ...entry })), plan.map(task => ({ ...task })))
        return
      }
      observe(event, turn)
      if (stream && sent && event.type === 'timeline' && item?.type === 'assistant_message' && item.text) {
        if (item.messageId !== message) partial = ''
        message = item.messageId
        partial = (partial + item.text).slice(-64000)
        if (!work && !native && !plan.length) return void progress?.(partial)
        // Ticks count as soon as their line is complete. A bullet still being written stays out of view.
        const cut = partial.lastIndexOf('\n') + 1
        const said = check(plan, partial.slice(0, cut) + (/^[ \t]*[-*]/.test(partial.slice(cut)) ? '' : partial.slice(cut)))
        progress?.(said || update, steps.map(entry => ({ ...entry })), plan.map(task => ({ ...task })))
      }
    }).ready)
    signal.throwIfAborted()
    checkpoint?.({ agentId, workspaceId })
    sent = true
    progress?.('Waiting for ' + model + ' through Paseo…')
    await step(agent.send(continuing ? request : prompt, { messageId: id,
      ...(images.length ? { images: images.map(image => ({ data: image.toString('base64'), mimeType: 'image/jpeg' })) } : {}) }))
    const usage = await step(turn.promise)
    const { status, lastMessage, final } = await step(agent.waitForFinish(CLEANUP_MS))
    if (status !== 'idle' || !lastMessage?.trim()) throw new PaseoError('Paseo did not return a completed reply.')
    // Ticks owed after the last action open the reply. They belong to the plan, so the reply is shown without them.
    const lines = lastMessage.split('\n')
    let owed = 0
    if (plan.length && (work || steps.length)) {
      while (owed < lines.length && (!lines[owed].trim() || /^[-*]\s*\[[xX]\]\s+\S/.test(lines[owed].trim()))) owed++
      if (owed) check(plan, lines.slice(0, owed).join('\n'))
    } else if (native && !steps.length) plan.length = 0
    result = { text: owed ? lines.slice(owed).join('\n').trim() || 'The agent returned only progress updates.' : lastMessage, ...reported(provider, usage, priorCost), ...context.read() }
    if (work) result.toolCalls = ['Paseo · ' + work.mode, ...names]
    else if (names.size) result.toolCalls = [...names]
    if (steps.length) result.steps = steps
    // The closing part is usually the reply itself, which nothing can tick afterwards.
    const open = plan.filter(task => task.state !== 'done')
    if (open.length === 1 && open[0] === plan.at(-1) && /^(report|summari[sz]e|reply|respond)\b/i.test(open[0].text)) open[0].state = 'done'
    if (plan.length) result.plan = plan
    if (session) result.session = continuing ? 'continued' : 'new'
    if (session && !native?.tools?.sealed() && final?.updatedAt && !signal.aborted && !final.archivedAt && final.workspaceId === workspaceId) {
      session.keep({ workspaceId, agentId, updatedAt: final.updatedAt, tools, claudeTotal: provider === 'claude' ? usage?.totalCostUsd : undefined }, id)
      retained = true
    }
  } catch (error) {
    failure = error === signal.reason || error instanceof PaseoError ? error : new PaseoError('Paseo could not complete this request.')
  } finally {
    clearTimeout(limit)
    clearInterval(watch)
    signal.removeEventListener('abort', abort)
    release?.()
    if (!retained) tools?.endpoint.close()
    if (prior) void retire(prior)
  }

  const cleaned = retained || await cleanup(client, workspaceId, agentId, creating)
  await close(client)
  if (work && sent && failure instanceof PaseoError) {
    failure = new PaseoError(failure.message + ' Files may already have changed. Review them before you send again.')
  }
  if (result) return result // The turn is over. Leftover cleanup does not make its reply untrue.
  if (sent && !cleaned) {
    const reason = failure instanceof PaseoError ? failure.message : 'Glyph OS stopped waiting.'
    throw new PaseoError(`${reason} Paseo did not confirm that the run stopped. It may still be using your account.`)
  }
  throw failure
}

function observe(event: StreamEvent, turn: PromiseWithResolvers<Usage | undefined>) {
  switch (event.type) {
    case 'timeline':
      if (event.item?.type === 'tool_call') turn.reject(new PaseoError('The model tried to use a tool in a chat-only turn.'))
      break
    case 'permission_requested':
    case 'permission_resolved':
      turn.reject(new PaseoError('The model asked for a permission. Glyph OS did not grant it.'))
      break
    case 'turn_completed':
      if (event.nextTurnPending) turn.reject(new PaseoError('Paseo did not return a completed reply.'))
      else turn.resolve(event.usage)
      break
    case 'turn_failed':
      turn.reject(new PaseoError('The provider did not complete the reply. Check the selected model, account and usage limits in Paseo.'))
      break
    case 'turn_canceled':
      turn.reject(new PaseoError('The run was canceled in Paseo.'))
      break
    case 'error':
    case 'replacement':
    case 'rewind':
      turn.reject(new PaseoError('Paseo lost track of the reply.'))
  }
}

// Only what the provider reported. After a compaction the earlier size no longer holds.
function watchContext() {
  const context: Context = {}
  const count = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0
  return {
    see({ type, item, usage }: StreamEvent) {
      if (type === 'timeline' && item?.type === 'compaction' && item.status === 'completed') {
        context.compactions = (context.compactions ?? 0) + 1
        delete context.contextTokens
      }
      if (type !== 'usage_updated' && type !== 'turn_completed') return
      if (count(usage?.contextWindowUsedTokens)) context.contextTokens = usage.contextWindowUsedTokens
      if (count(usage?.contextWindowMaxTokens)) context.contextWindow = usage.contextWindowMaxTokens
    },
    read: () => context,
  }
}

// Paseo's model field echoes the request, so no observed model is reported.
function reported(provider: 'codex' | 'claude', usage: Usage = {}, priorCost?: number): Omit<ChatResult, 'text'> {
  const values = {
    // Paseo drops Claude's cache-write count, so its total input is unknown.
    inputTokens: provider === 'codex' ? usage.inputTokens : undefined,
    cachedInputTokens: usage.cachedInputTokens,
    outputTokens: usage.outputTokens,
    // Claude's cost accumulates across turns in one CLI process. A recovery may lack the baseline.
    apiUsd: provider === 'codex' ? usage.totalCostUsd :
      priorCost != null && usage.totalCostUsd != null && usage.totalCostUsd >= priorCost ? usage.totalCostUsd - priorCost : undefined,
  }
  return Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === 'number'))
}

// True only when Paseo confirms that nothing from this run is active. Never sends the prompt again.
async function cleanup(client: Client, workspaceId: string, agentId: string, creating: Promise<unknown>): Promise<boolean> {
  const lost = client.getConnectionState().status !== 'connected'
  try {
    return await within((async () => {
      // Archiving ahead of a creation still in progress would leave its result behind.
      if (!lost) await creating.catch(() => {})
      const active = lost ? await open() : client
      try {
        // Fails when the agent was never created. The workspace archive below also stops any agent inside it.
        await active.agents.ref(agentId).archive().catch(() => {})
        return Boolean((await active.workspaces.archive(workspaceId, { force: true })).archivedAt)
      } finally {
        if (lost) await close(active)
      }
    })(), CLEANUP_MS)
  } catch {
    return false
  }
}

// Rejoin only the exact live turn. An idle timeline alone cannot prove successful completion.
export async function recoverPaseo(id: string, provider: 'codex' | 'claude', model: string,
  { agentId, workspaceId }: PaseoCheckpoint, signal: AbortSignal) {
  const client = await open()
  const agent = client.agents.ref(agentId)
  const turn = Promise.withResolvers<Usage | undefined>()
  void turn.promise.catch(() => {})
  const abort = () => turn.reject(signal.reason)
  signal.addEventListener('abort', abort)
  let matched = false
  const context = watchContext()
  const inspect = async () => {
    const page = await within(agent.timeline.refetch({ direction:'tail', limit:1, wholeTurns:true }), CONNECT_MS)
    const a = page.agent
    const [first, ...rest] = page.entries
    if (page.gap || page.error || page.hasNewer || page.staleCursor || a.id !== agentId ||
        a.workspaceId !== workspaceId || a.provider !== provider || a.model !== model || a.archivedAt ||
        first?.item.type !== 'user_message' || first.item.clientMessageId !== id ||
        page.entries.some(e => e.collapsed?.length) || rest.some(e => !['notification','assistant_message','reasoning','compaction'].includes(e.item.type))) {
      throw new Error('Unverified turn')
    }
    return { status:a.status, text:rest.findLast(e => e.item.type === 'assistant_message')?.item.text }
  }
  try {
    await within(agent.timeline.subscribe(({event}) => {
      context.see(event)
      observe(event, turn)
    }).ready, CONNECT_MS)
    const start = await inspect()
    if (start.status !== 'running') return
    matched = true
    signal.throwIfAborted()
    const usage = await within(turn.promise, CHAT_MS)
    const finish = await within(agent.waitForFinish(CLEANUP_MS), CLEANUP_MS)
    const end = await inspect()
    if (finish.status === 'idle' && end.status === 'idle' && end.text?.trim() && end.text === finish.lastMessage) {
      return { text:end.text, ...reported(provider, usage), ...context.read() }
    }
  } finally {
    signal.removeEventListener('abort', abort)
    if (matched && await inspect().then(p => p.status === 'idle' || signal.aborted, () => false)) {
      await within(agent.archive(), CLEANUP_MS).catch(() => {})
    }
    await close(client)
  }
}
