import { providerFor } from '../contracts'
import type { Execution, MemoryImport, Consultation, Memory, MemoryRef, Catalog, ToolRequest, LibraryInfo, HistoryMode, ProjectFile, Accounts, ProviderId, Command, Model, Receipt, Snapshot } from '../contracts'

export type Host = { baseUrl: string; token: string }
export type KeyValueStore = {
  keys(): string[]
  get(key: string): string | null
  set(key: string, value: string): void
  remove(key: string): void
}

type WithoutId<C> = C extends unknown ? Omit<C, 'id'> : never
export type Action = WithoutId<Command>

export type Entry = {
  command: Command
  createdAt: number
  /** First message of a new chat, sent once the chat exists. Its ID is fixed up front so a replay cannot send twice. */
  followUp?: { execution?: Execution; action?: ToolRequest; consult?: Consultation; confirmedPrompt?: string; id: string; text: string }
  /** User messages already in the thread when this was sent. Lets a landed message be recognised before its receipt. */
  seen?: number
  receipt?: Receipt
}
/** An edit the host has not confirmed. commandId is set once that exact text is queued. */
type LocalDraft = { text: string; commandId?: string }

export type ClientState = {
  snapshot: Snapshot | null
  status: 'connecting' | 'live' | 'offline' | 'unauthorized'
  outbox: Entry[]
  drafts: Record<string, LocalDraft>
  notice: string | null
}

/** Draft key for the chat that does not exist yet. Kept on this device only. */
export const NEW_CHAT = 'new'

const OUTBOX = 'glyph.outbox.'
const DRAFT = 'glyph.draft.'
const REQUEST_TIMEOUT = 10_000

/** A file on this device. Sending streams it from disk. */
export type DeviceFile = {
  size: number
  /** Rejects with Interrupted when no answer arrived. */
  send(url: string, headers: Record<string, string>, transfer: Transfer): Promise<{ status: number; body: string }>
}
export type Transfer = { signal?: AbortSignal; onProgress?(sent: number, total: number): void }

/** An upload ended without a definite answer, so the host may or may not have the file. */
export class Interrupted extends Error {}
class Rejected extends Error {}
class Unauthorized extends Error {}

export function titleFrom(text: string) {
  const line = Array.from(text.trim().split('\n')[0] ?? '')
  return line.length > 56 ? `${line.slice(0, 55).join('').trimEnd()}…` : line.join('')
}

export function draftText(state: ClientState, key: string) {
  const local = state.drafts[key]
  if (local) return local.text
  // The host still holds the old draft until it accepts the send.
  const sending = state.outbox.some(({ command }) => command.type === 'send' && command.threadId === key)
  return sending ? '' : state.snapshot?.drafts[key] ?? ''
}

export function pendingSends(state: ClientState, threadId: string) {
  return state.outbox.filter(({ command }) => command.type === 'send' && command.threadId === threadId)
}

const live = (entry: Entry) => (entry.command.type === 'send' || entry.command.type === 'create') &&
  Boolean(providerFor(entry.command.model))

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// Commands in one lane are delivered in order. A stuck lane never blocks another.
const laneOf = (command: Command) =>
  command.type === 'send' || command.type === 'draft' ? command.threadId
  : command.type === 'avatar' || command.type === 'profile' || command.type === 'setTool' ? command.agentId
  : command.id

export class GlyphClient {
  private state: ClientState = { snapshot: null, status: 'connecting', outbox: [], drafts: {}, notice: null }
  private listeners = new Set<() => void>()
  private waiters = new Map<string, { resolve(receipt: Receipt): void; reject(error: Error): void }>()
  private fresh = new Set<string>()
  private inFlight = new Set<string>()
  private draftTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private pollTimer: ReturnType<typeof setTimeout> | undefined
  private started = false
  private stateTag: string | null = null
  private fetching = false
  private fetchAgain = false

  private host: Host
  readonly store: KeyValueStore
  private newId: () => string

  constructor(host: Host, store: KeyValueStore, newId: () => string) {
    this.host = host
    this.store = store
    this.newId = newId
    for (const key of store.keys()) {
      const value = store.get(key)
      if (value === null) continue
      if (key.startsWith(DRAFT)) this.state.drafts[key.slice(DRAFT.length)] = { text: value }
      if (key.startsWith(OUTBOX)) {
        try {
          this.state.outbox.push(JSON.parse(value) as Entry)
        } catch {
          store.remove(key)
        }
      }
    }
    // A crash can leave both halves of a new chat in storage. Only the send owns recovery then.
    const ids = new Set(this.state.outbox.map(entry => entry.command.id))
    this.state.outbox = this.state.outbox.filter(entry => {
      if (!entry.followUp || !ids.has(entry.followUp.id)) return true
      store.remove(OUTBOX + entry.command.id)
      return false
    })
    this.state.outbox.sort((a, b) => a.createdAt - b.createdAt)
  }

  getState = () => this.state

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  start() {
    this.started = true
    for (const threadId of Object.keys(this.state.drafts)) this.syncDraftSoon(threadId)
    this.pump()
    void this.refresh()
    return () => {
      this.started = false
      clearTimeout(this.pollTimer)
      this.draftTimers.forEach((timer) => clearTimeout(timer))
      this.draftTimers.clear()
    }
  }

  dismissNotice() {
    this.update({ notice: null })
  }

  /** Resolves when the host has accepted the command and the current snapshot includes it. */
  submit(action: Action): Promise<Receipt> {
    return this.track(this.enqueue(action))
  }

  setDraft(key: string, text: string) {
    this.store.set(DRAFT + key, text)
    this.update({ drafts: { ...this.state.drafts, [key]: { text } } })
    this.syncDraftSoon(key)
  }

  send(threadId: string, model: Model, confirmedPrompt?: string, history?: HistoryMode, action?: ToolRequest, fact?: MemoryRef, consult?: Consultation, execution?: Execution) {
    const text = draftText(this.state, threadId).trim()
    if (!text) return
    this.dropQueuedDrafts(threadId)
    const seen = this.state.snapshot?.messages.filter((m) => m.threadId === threadId && m.role === 'user').length ?? 0
    const id = this.enqueue({ type: 'send', threadId, text, model, confirmedPrompt, history, action, fact, consult, execution }, { seen })
    this.releaseDraft(threadId)
    return this.track(id)
  }

  startChat(model: Model, confirmedPrompt?: string, action?: ToolRequest, agentId?: string, consult?: Consultation, execution?: Execution): Promise<Receipt> | null {
    const text = draftText(this.state, NEW_CHAT).trim()
    if (!text) return null
    const id = this.enqueue({ type: 'create', title: titleFrom(text), model, agentId }, { followUp: { action, consult, execution, id: this.newId(), text, confirmedPrompt } })
    this.releaseDraft(NEW_CHAT)
    return this.track(id)
  }

  refresh = async (): Promise<void> => {
    if (this.fetching) {
      this.fetchAgain = true
      return
    }
    this.fetching = true
    clearTimeout(this.pollTimer)
    // Only a read that began after the receipt is guaranteed to include its effect.
    const accepted = this.state.outbox.filter((entry) => entry.receipt)
    try {
      const snapshot = (await this.request('/api/state')) as Snapshot
      this.settle(accepted, snapshot)
    } catch (error) {
      this.update({ status: error instanceof Unauthorized ? 'unauthorized' : 'offline' })
    }
    this.fetching = false
    if (!this.started || this.state.status === 'unauthorized') return
    if (this.fetchAgain) {
      this.fetchAgain = false
      return this.refresh()
    }
    const active = this.state.outbox.length > 0
      || this.state.snapshot?.messages.some((m) => m.status === 'queued' || m.status === 'running')
    const delay = this.state.status === 'offline' ? 1500 : active ? 250 : 1200
    this.pollTimer = setTimeout(() => void this.refresh(), delay)
  }

  private update(patch: Partial<ClientState>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((listener) => listener())
  }

  private track(id: string) {
    return new Promise<Receipt>((resolve, reject) => this.waiters.set(id, { resolve, reject }))
  }

  private enqueue(action: Action, extra: Pick<Entry, 'followUp' | 'seen'> = {}, id = this.newId()) {
    const entry: Entry = { command: { ...action, id } as Command, createdAt: Date.now(), ...extra }
    // A review is valid for one immediate attempt. Persist only enough to recover a draft.
    if (live(entry)) this.fresh.add(id)
    this.store.set(OUTBOX + id, JSON.stringify(entry, (key, value) => key === 'confirmedPrompt' ? undefined : value))
    this.update({ outbox: [...this.state.outbox, entry] })
    this.pump()
    return id
  }

  private pump() {
    if (!this.started) return
    const busy = new Set<string>()
    for (const entry of this.state.outbox) {
      if (entry.receipt) continue
      const lane = laneOf(entry.command)
      if (!busy.has(lane) && !this.inFlight.has(entry.command.id)) void this.deliver(entry)
      busy.add(lane)
    }
  }

  private async deliver(entry: Entry) {
    const { id } = entry.command
    this.inFlight.add(id)
    for (let attempt = 0; this.started; attempt++) {
      try {
        const recover = live(entry) && (!this.fresh.delete(id) || Date.now() - entry.createdAt > REQUEST_TIMEOUT)
        const body = JSON.stringify(recover ? { type: 'recover', id } : entry.command)
        const receipt = await this.request('/api/command', { method: 'POST', body }) as Receipt
        if (recover && !receipt.threadId) {
          this.reject(entry, new Rejected('Live request wasn’t sent. Review the restored draft before sending.'))
        } else this.accept(entry, receipt, recover)
        break
      } catch (error) {
        if (error instanceof Unauthorized) {
          this.update({ status: 'unauthorized' })
          return
        }
        if (error instanceof Rejected) {
          this.reject(entry, error)
          break
        }
        // No definite answer. The host may have acted, so repeat this ID and never mint another.
        await wait(Math.min(400 * 2 ** attempt, 4000))
      }
    }
    this.inFlight.delete(id)
    this.pump()
    if (this.started) void this.refresh()
  }

  private accept(entry: Entry, receipt: Receipt, recover: boolean) {
    const { id } = entry.command
    this.update({ outbox: this.state.outbox.map((e) => (e.command.id === id ? { ...e, receipt } : e)) })
    if (entry.command.type === 'create' && entry.followUp && receipt.threadId) {
      const { text, id: sendId } = entry.followUp
      if (recover || (live(entry) && Date.now() - entry.createdAt > REQUEST_TIMEOUT)) {
        if (!this.state.outbox.some(other => other.command.id === sendId)) {
          this.restoreText(receipt.threadId, text)
          this.update({ notice: 'Chat created. Review the restored draft before sending.' })
        }
      } else {
        this.enqueue({ type: 'send', threadId: receipt.threadId, text, model: entry.command.model, action: entry.followUp.action, consult: entry.followUp.consult, execution: entry.followUp.execution, confirmedPrompt: entry.followUp.confirmedPrompt }, { seen: 0 }, sendId)
      }
    }
    this.store.remove(OUTBOX + id)
  }

  private reject(entry: Entry, error: Error) {
    const { command } = entry
    if (command.type === 'send') this.restoreText(command.threadId, command.text)
    if (command.type === 'create' && entry.followUp) this.restoreText(NEW_CHAT, entry.followUp.text)
    this.store.remove(OUTBOX + command.id)
    this.update({ outbox: this.state.outbox.filter((e) => e.command.id !== command.id) })
    const waiter = this.waiters.get(command.id)
    this.waiters.delete(command.id)
    if (waiter) waiter.reject(error)
    else this.update({ notice: error.message })
  }

  private restoreText(key: string, text: string) {
    const newer = this.state.drafts[key]?.text
    this.setDraft(key, newer ? `${text}\n\n${newer}` : text)
  }

  private settle(accepted: Entry[], snapshot: Snapshot) {
    const done = new Set(accepted.map((entry) => entry.command.id))
    const drafts = { ...this.state.drafts }
    for (const { command } of accepted) {
      if (command.type === 'draft' && drafts[command.threadId]?.commandId === command.id) {
        delete drafts[command.threadId]
        this.store.remove(DRAFT + command.threadId)
      }
    }
    const previous = this.state.snapshot
    const unchanged = previous?.revision === snapshot.revision && snapshot.agents.every((a, i) => {
      const old = previous.agents[i]?.profile
      return a.profile?.version === old?.version && a.profile?.error === old?.error &&
        JSON.stringify(a.profile?.automations) === JSON.stringify(old?.automations)
    })
    if (done.size || !unchanged || this.state.status !== 'live') {
      this.update({
        status: 'live',
        snapshot: unchanged ? this.state.snapshot : snapshot,
        drafts,
        outbox: this.state.outbox.filter((entry) => !done.has(entry.command.id)),
      })
    }
    for (const { command, receipt } of accepted) {
      this.waiters.get(command.id)?.resolve(receipt!)
      this.waiters.delete(command.id)
    }
  }

  private syncDraftSoon(key: string) {
    if (key === NEW_CHAT) return
    clearTimeout(this.draftTimers.get(key))
    this.draftTimers.set(key, setTimeout(() => {
      this.draftTimers.delete(key)
      const local = this.state.drafts[key]
      if (!local) return
      this.dropQueuedDrafts(key)
      const commandId = this.newId()
      this.update({ drafts: { ...this.state.drafts, [key]: { text: local.text, commandId } } })
      this.enqueue({ type: 'draft', threadId: key, text: local.text }, {}, commandId)
    }, 350))
  }

  /** Superseded drafts that are not on the wire must not land after a newer edit or a send. */
  private dropQueuedDrafts(threadId: string) {
    clearTimeout(this.draftTimers.get(threadId))
    this.draftTimers.delete(threadId)
    const stale = this.state.outbox.filter(({ command, receipt }) =>
      command.type === 'draft' && command.threadId === threadId && !receipt && !this.inFlight.has(command.id))
    stale.forEach(({ command }) => this.store.remove(OUTBOX + command.id))
    if (stale.length) this.update({ outbox: this.state.outbox.filter((entry) => !stale.includes(entry)) })
  }

  private releaseDraft(key: string) {
    const drafts = { ...this.state.drafts }
    delete drafts[key]
    this.store.remove(DRAFT + key)
    this.update({ drafts })
  }

  paseoStatus(listModels = false) {
    return this.request(listModels ? '/api/paseo?models=1' : '/api/paseo') as Promise<{
      ready: boolean; managed?: boolean
      providers?: Record<'codex' | 'claude', { state: 'ready' | 'loading' | 'error' | 'unavailable' | 'disabled'; models: string[] }>
    }>
  }

  async playback(id: string, name: string, revision: string) {
    const result = await this.request('/api/library/play?' + new URLSearchParams({ id, name, revision }),
      { method: 'POST' }) as { url: string }
    return this.host.baseUrl + result.url
  }

  library() {
    return this.request('/api/library') as Promise<LibraryInfo>
  }

  async chooseFolder() {
    await this.request('/api/library/choose', { method: 'POST' })
  }

  async reveal(id: string, name?: string) {
    await this.request('/api/library/reveal?' + new URLSearchParams({ id, name: name ?? '' }), { method: 'POST' })
  }

  importFile(id: string, name: string, body: Blob | DeviceFile, transfer?: Transfer) {
    return this.upload('/api/library/import?id=' + encodeURIComponent(id) + '&name=' + encodeURIComponent(name), body, transfer)
  }

  catalog() {
    return this.request('/api/models') as Promise<Catalog>
  }

  projectFiles(project: string) {
    return this.request('/api/files?project=' + encodeURIComponent(project)) as
      Promise<{ files: ProjectFile[]; probe: boolean; folder: string }>
  }

  putFile(project: string, name: string, body: Blob | DeviceFile, transfer?: Transfer) {
    return this.upload('/api/import?project=' + encodeURIComponent(project) + '&name=' + encodeURIComponent(name), body, transfer)
  }

  /** Device files have no total time limit, because a phone link can be slow. The system ends a stalled one. */
  private async upload(path: string, body: Blob | DeviceFile, transfer: Transfer = {}): Promise<ProjectFile> {
    if (!('send' in body)) return await this.request(path, { method: 'POST', body }) as ProjectFile
    const { status, body: text } = await body.send(this.host.baseUrl + path,
      { Authorization: `Bearer ${this.host.token}`, 'Content-Type': 'application/octet-stream' }, transfer)
    let reply: (Partial<ProjectFile> & { error?: string }) | null = null
    try { reply = JSON.parse(text) } catch { /* A proxy can answer without JSON. */ }
    if (status === 401) throw new Unauthorized('Access expired')
    if (status >= 400 && status < 500 && ![408, 425, 429].includes(status)) throw new Rejected(reply?.error ?? 'Glyph could not do that.')
    if (status !== 200 || !reply?.name) throw new Interrupted(reply?.error)
    return reply as ProjectFile
  }

  inspectFile(project: string, name: string) {
    return this.request('/api/inspect?project=' + encodeURIComponent(project) + '&name=' + encodeURIComponent(name),
      { method: 'POST' }) as Promise<{ text: string }>
  }

  accounts() {
    return this.request('/api/accounts') as Promise<Accounts>
  }

  login(provider: ProviderId) {
    return this.request('/api/login', { method: 'POST', body: JSON.stringify(provider) })
  }

  knowledge(query: string) {
    return this.request('/api/memory/knowledge?q=' + encodeURIComponent(query)) as Promise<{
      folder: string; exists: boolean; truncated: boolean; notes: { path: string; text: string }[]
    }>
  }

  memoryHistory(id: string) {
    return this.request('/api/memory/history?id=' + encodeURIComponent(id)) as Promise<Memory[]>
  }

  searchMemory(query: string) {
    return this.request('/api/memory/search?q=' + encodeURIComponent(query)) as Promise<string[]>
  }

  async exportMemory() {
    const result = await this.request('/api/memory/export', {method:'POST'}) as {path:string}
    return result.path
  }

  async saveMemorySnapshot() {
    return (await this.request('/api/memory/snapshot', { method: 'POST' }) as { path: string }).path
  }
  /** File names, newest first. */
  memorySnapshots() {
    return this.request('/api/memory/snapshots') as Promise<string[]>
  }
  previewMemory(name: string) {
    return this.request('/api/memory/preview?name=' + encodeURIComponent(name)) as Promise<MemoryImport>
  }
  /** Fails with 409 if memory or the file changed since the preview. */
  restoreMemory(name: string, plan: string) {
    return this.request('/api/memory/restore?name=' + encodeURIComponent(name) + '&plan=' + encodeURIComponent(plan), { method: 'POST' }) as Promise<MemoryImport>
  }

  /** POST pairs, or turns access back on with `resume`. DELETE revokes one `id`, or everything without a body. */
  phones(method: 'GET' | 'POST' | 'DELETE', body?: { remember: true } | { resume: true } | { id: string }) {
    return this.request('/api/phones', { method, body: body && JSON.stringify(body) }) as Promise<{
      enabled: boolean; paired: number; unreadable: boolean; link?: string; expires?: number; remember?: boolean
      devices: { id: string; name: string; paired: number; seen?: number; remembered: boolean; blocked: boolean }[]
    }>
  }

  disconnect() {
    return this.request('/api/disconnect', { method: 'POST' })
  }

  mcpTools(threadId: string) {
    return this.request('/api/mcp/list', {method:'POST',body:JSON.stringify({threadId})}) as Promise<
      {id:string;label:string;tool:string;project?:string;example:Record<string,unknown>}[]>
  }

  async callMcp(threadId: string, id: string, args: Record<string,unknown>, signal: AbortSignal) {
    const result = await this.request('/api/mcp/call', {method:'POST',body:JSON.stringify({threadId,id,args})}, signal) as {text:string}
    return result.text
  }

  async speechAvailable() {
    const status = await this.request('/api/speech') as {available:boolean}
    return status.available
  }

  async dictate(body: Blob, signal: AbortSignal) {
    const result = await this.request('/api/dictate', {method:'POST',body}, signal) as {text:string}
    return result.text
  }

  private async request(path: string, init: { method?: string; body?: string | Blob } = {}, signal?: AbortSignal): Promise<unknown> {
    const abort = new AbortController()
    const cancel = () => abort.abort()
    if (signal?.aborted) cancel()
    signal?.addEventListener('abort', cancel, {once:true})
    const timeout = path === '/api/dictate' ? 660000 : (path === '/api/phones' || path === '/api/mcp/call') ? 35000 : path.startsWith('/api/library/import?') || path.startsWith('/api/import?') ? 86400000 : path.startsWith('/api/library/') ? 600000
      : path.startsWith('/api/inspect?') || path === '/api/accounts' ? 32000 : REQUEST_TIMEOUT
    const timer = setTimeout(() => abort.abort(), timeout)
    try {
      const response = await fetch(this.host.baseUrl + path, {
        ...init,
        cache: 'no-store',
        signal: abort.signal,
        headers: { ...(path === '/api/state' && this.stateTag ? { 'If-None-Match': this.stateTag } : {}),
          Authorization: `Bearer ${this.host.token}`, 'Content-Type': typeof init.body === 'object' ? 'application/octet-stream' : 'application/json' },
      })
      if (path === '/api/state' && response.status === 304 && this.state.snapshot) return this.state.snapshot
      const body = (await response.json().catch(() => null)) as { error?: string } | null
      if (response.status === 401) throw new Unauthorized('Access expired')
      const definite = response.status >= 400 && response.status < 500 && ![408, 425, 429].includes(response.status)
      if (definite) throw new Rejected(body?.error ?? 'Glyph could not do that.')
      if (!response.ok || body === null) throw new Error('No definite answer from the host')
      if (path === '/api/state') this.stateTag = response.headers?.get?.('etag') ?? null
      return body
    } finally {
      signal?.removeEventListener('abort', cancel)
      clearTimeout(timer)
    }
  }
}
