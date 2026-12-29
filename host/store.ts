import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { Profiles } from './profiles.ts'
import { contextMessages, framesAllowed, teamFor, canCoordinate, canConsult, contextMemory, agentTools, libraryTools, canSearch, MAX_OUTCOME, models, workspaces, livePrompt, promptHistory, viaPaseo, providerFor } from '../contracts/index.ts'
import type { Approval, HistoryMode, Memory, MemoryImport, MemoryRef, Agent, Command, Message, Model, Receipt, ProjectWork, Recalled, Snapshot, Thread } from '../contracts/index.ts'
import type { Evidence, Provider, RunInput } from './provider.ts'

export class CommandError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const migrations = ['001.sql', '002.sql', '003.sql', '004.sql', '005.sql', '006.sql', '007.sql', '008.sql']
const CONTEXT_MESSAGES = 20
const MAX_DOCUMENT = 64 * 1024
// Three full recalls stay under the 32,000 character limit on lookup results.
const RECALL = { exchanges: 2_000, scan: 4_000_000, matches: 5, owner: 500, reply: 1_000, size: 9_000 }
const emoji = new RegExp('^(?:\\p{RGI_Emoji}|\\p{Emoji_Presentation}|\\p{Extended_Pictographic})$', 'v')

type WorkState = { version: number; archived: number; contextAfter: string | null; outcome: string | null; undo: number }
type Run = Omit<Message, 'result'> & { result?: string } & { phase: 'queued' | 'launching' | 'attached' | 'reconcile' | 'canceling' | 'done' }

export class Store {
  db: DatabaseSync
  provider: Provider
  now: () => number

  profiles?: Profiles
  private prompts = new Map<string, Pick<RunInput, 'execution' | 'prompt' | 'action' | 'specialist' | 'grants' | 'webSearch' | 'continuation' | 'threadId' | 'automatic'>>()

  private fixture: boolean
  constructor(path: string, provider: Provider, now: () => number = Date.now, profiles?: Profiles, fixture = true) {
    this.fixture = fixture
    this.profiles = profiles
    this.provider = provider
    this.now = now
    // A disconnected external database must never be replaced by a new, empty one.
    if (path !== ':memory:' && lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) path = realpathSync(path)
    this.db = new DatabaseSync(path)
    // The exclusive lock makes a second host on the same data directory fail at startup.
    this.db.exec(`PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL; PRAGMA fullfsync = ON; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON`)
    const { user_version: version } = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (version > 0 && version < migrations.length && path !== ':memory:') {
      this.db.prepare('VACUUM INTO ?').run(path + '.v' + version + '-' + randomUUID() + '.backup')
    }
    this.transaction(() => {
      if (version > migrations.length) throw new Error(`Database version ${version} is newer than this host`)
      for (const file of migrations.slice(version)) {
        this.db.exec(readFileSync(new URL(`./migrations/${file}`, import.meta.url), 'utf8'))
      }
      this.db.exec(`PRAGMA user_version = ${migrations.length}`)
      // A launch interrupted by a crash may or may not have been accepted.
      for (const run of this.runs('launching')) this.toUnknown(run)
      for (const run of this.runs('queued')) {
        if (providerFor(run.model)) this.settle(run, 'done', 'canceled', '')
      }
    })
    if (provider.resume) {
      for (const run of this.runs('attached')) {
        const saved = this.db.prepare('SELECT checkpoint FROM runs WHERE messageId=?').get(run.id)?.checkpoint
        if (saved && viaPaseo(run.model)) provider.resume(run.id, run.model, JSON.parse(String(saved)), run.text)
      }
    }
  }

  close() {
    this.db.close()
    this.provider.close()
  }

  projectFolder(id: string) {
    const row = this.db.prepare("SELECT title FROM threads WHERE id = ? AND kind = 'project'").get(id)
    if (!row) return null
    const title = Array.from(String(row.title).replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim()).slice(0, 45).join('')
    return title ? title + ' — ' + id : id
  }

  memoryHistory(id: string) {
    return this.db.prepare('SELECT * FROM memories WHERE id=? ORDER BY version DESC').all(id)
  }

  memory(all = false): Memory[] {
    const rows = this.db.prepare(all ? 'SELECT * FROM memories ORDER BY rowid' :
      'SELECT * FROM current_memory ORDER BY updatedAt DESC, id').all()
    return rows.map(({sourceId, ...fields}) => sourceId ? {...fields, sourceId} : fields) as unknown as Memory[]
  }

  searchMemory(query: string) {
    const words = query.match(/[\p{L}\p{N}]+/gu)?.slice(0,16)
    if (!words) return []
    return this.db.prepare('SELECT id FROM memory_search WHERE memory_search MATCH ? ORDER BY rank,id LIMIT 50')
      .all(words.map(word => '"' + word + '"').join(' AND ')).map(row => String(row.id))
  }

  /** The index holds only a copy of current text, so it can be thrown away at any time. */
  rebuildMemorySearch() {
    const rebuild = () => this.db.exec(`DROP TABLE IF EXISTS memory_search;
      CREATE VIRTUAL TABLE memory_search USING fts5(id UNINDEXED, text, tokenize='porter unicode61');
      INSERT INTO memory_search(id, text) SELECT id, text FROM current_memory`)
    if (this.db.isTransaction) rebuild()
    else this.transaction(rebuild)
  }

  previewMemory(revisions: Memory[]): MemoryImport {
    const held = Map.groupBy(this.memory(true), memory => memory.id)
    const items = [...Map.groupBy(revisions, memory => memory.id)].flatMap(([id, all]) => {
      all.forEach((memory, index) => {
        const fields = parse({ ...memory, type: 'memory', id: 'import', memoryId: id }) as Extract<Command, { type: 'memory' }>
        if (memory.version !== index + 1 || fields.text !== memory.text || memory.sourceId !== all[0].sourceId ||
            !Number.isSafeInteger(memory.updatedAt) || memory.updatedAt < 0) {
          throw new CommandError(400, 'This snapshot has an invalid memory record.')
        }
      })
      const here = held.get(id) ?? []
      const missing = all.filter(memory => !here.some(other => other.version === memory.version))
      const memory = all.at(-1)!
      const blocked = this.importProblem(all, here, missing)
      return blocked || missing.length ? [{ memory, added: blocked ? 0 : missing.length, ...(blocked ? { blocked } : {}) }] : []
    })
    return {
      plan: createHash('sha256').update(JSON.stringify([revisions, items])).digest('hex'),
      unchanged: new Set(revisions.map(memory => memory.id)).size - items.length,
      items,
    }
  }

  private importProblem(all: Memory[], here: Memory[], missing: Memory[]) {
    const fields = ['kind', 'scope', 'target', 'status', 'text', 'sourceId', 'updatedAt'] as const
    if (all.some(memory => here.some(other => other.version === memory.version && fields.some(key => memory[key] !== other[key])))) {
      return 'This Mac has a different history for this memory.'
    }
    const current = here.toSorted((a, b) => b.version - a.version)[0]
    const next = all.at(-1)!
    if (current?.status === 'revoked' && next.version > current.version && next.status !== 'revoked') {
      return 'Revoked on this Mac. Restoring a snapshot does not bring it back.'
    }
    // Sources are foreign keys, and dropping one would misstate where the memory came from.
    if (missing.some(({ sourceId }) => sourceId && !this.db.prepare(
      "SELECT 1 FROM messages WHERE id=? AND status='completed'").get(sourceId))) {
      return 'The reply it came from is not on this Mac.'
    }
  }

  /** Adds missing versions exactly as saved. Existing rows are never changed. */
  restoreMemory(revisions: Memory[], plan: string): MemoryImport {
    return this.transaction(() => {
      const preview = this.previewMemory(revisions)
      if (preview.plan !== plan) throw new CommandError(409, 'Memory or the snapshot changed. Preview it again.')
      const wanted = new Set(preview.items.filter(item => !item.blocked).map(item => item.memory.id))
      if (!wanted.size) return preview
      const insert = this.db.prepare(`INSERT INTO memories(id,version,kind,scope,target,text,status,sourceId,updatedAt)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id,version) DO NOTHING`)
      for (const m of revisions) {
        if (wanted.has(m.id)) insert.run(m.id, m.version, m.kind, m.scope, m.target, m.text, m.status, m.sourceId ?? null, m.updatedAt)
      }
      this.rebuildMemorySearch()
      this.bump()
      return preview
    })
  }

  private approvals(): Approval[] {
    // Superseded text stays in the database without growing every snapshot.
    return this.db.prepare(`SELECT threadId, kind, version, name, revision, approvedAt, artifact, sourceId,
      CASE WHEN version = max(version) OVER (PARTITION BY threadId, kind) THEN text END AS text
      FROM approvals ORDER BY threadId, kind, version`).all().map(({ artifact, sourceId, text, ...row }) => ({ ...row,
        ...(artifact ? { artifact: JSON.parse(String(artifact)), sourceId } : {}),
        ...(text === null ? {} : { text }),
      })) as unknown as Approval[]
  }

  private projectWork() {
    const work = new Map<string, ProjectWork>()
    for (const row of this.db.prepare('SELECT * FROM project_states ORDER BY threadId, version').all()) {
      const { threadId, version, action, archived, contextAfter, outcome, at } = row as unknown as WorkState &
        { threadId: string; action: string; at: number }
      const finished = work.get(threadId)?.finished ?? []
      if (action === 'finish' || (action === 'fresh' && outcome && outcome !== work.get(threadId)?.outcome)) finished.push({ version, outcome: outcome!, at })
      work.set(threadId, { version, archived: archived === 1, ...(contextAfter ? { contextAfter } : {}),
        ...(outcome ? { outcome } : {}), finished })
    }
    return work
  }

  private workState(threadId: string, version?: number): WorkState {
    return this.db.prepare(`SELECT version, archived, contextAfter, outcome, undo FROM project_states
      WHERE threadId = ? AND version = coalesce(?, version) ORDER BY version DESC LIMIT 1`)
      .get(threadId, version ?? null) as WorkState | undefined ??
      { version: 0, archived: 0, contextAfter: null, outcome: null, undo: 0 }
  }

  snapshot(): Snapshot {
    const { revision } = this.db.prepare('SELECT revision FROM meta').get() as { revision: number }
    const agents = this.db.prepare('SELECT id, name, role, avatar, tools, toolVersion FROM agents ORDER BY seq').all()
      .map(({ tools, toolVersion, ...row }) => {
        const seed = row as unknown as Agent
        return { ...(this.profiles?.read(seed) ?? seed), tools: JSON.parse(String(tools)) as string[], toolVersion: Number(toolVersion) }
      })
    const work = this.projectWork()
    const threads = this.db.prepare('SELECT id, title, kind, agentId, model, sourceMessageId, brief, sourceIds, assets, workspaceId FROM threads ORDER BY seq')
      .all().map(({ sourceMessageId, brief, sourceIds, assets, workspaceId, ...thread }) => ({ ...thread,
        ...(workspaceId ? { workspaceId } : {}),
        ...(assets ? { assets: JSON.parse(String(assets)) } : {}),
        ...(sourceMessageId ? { sourceMessageId } : {}),
        ...(brief ? { brief, sourceIds: JSON.parse(String(sourceIds)) } : {}),
        ...(work.has(String(thread.id)) ? { work: work.get(String(thread.id)) } : {}),
      })) as unknown as Thread[]
    const messages = this.db.prepare('SELECT id, threadId, role, text, createdAt, model, status, result, memoryRefs FROM messages ORDER BY seq')
      .all().map(({ result, memoryRefs, ...m }) => ({ ...m,
        ...(result ? { result: JSON.parse(String(result)) } : {}),
        ...(memoryRefs ? { memoryRefs: JSON.parse(String(memoryRefs)) } : {}),
      })) as unknown as Message[]
    const drafts = this.db.prepare('SELECT threadId, text FROM drafts').all() as { threadId: string; text: string }[]
    return { ...(this.fixture ? { fixture: true as const } : {}), revision, agents, threads, messages, memories: this.memory(), approvals: this.approvals(), drafts: Object.fromEntries(drafts.map(d => [d.threadId, d.text])) }
  }

  execute(input: unknown, remote = false): Receipt {
    const command = parse(input)
    const hash = createHash('sha256').update(JSON.stringify(command)).digest('hex')
    return this.transaction(() => {
      const prior = this.db.prepare('SELECT hash, receipt FROM receipts WHERE commandId = ?').get(command.id) as
        { hash: string; receipt: string } | undefined
      if (prior) {
        if (command.type !== 'recover' && prior.hash !== hash) throw new CommandError(409, 'This command ID was already used for a different action')
        return JSON.parse(prior.receipt) as Receipt
      }
      const receipt = this.apply(command, remote)
      this.db.prepare('INSERT INTO receipts VALUES (?, ?, ?)').run(command.id, hash, JSON.stringify(receipt))
      this.bump()
      return receipt
    })
  }

  // Advances every unfinished run. Returns the delay before the next call, or null when idle.
  pump(): number | null {
    for (const run of this.runs('canceling')) {
      try {
        this.provider.cancel(run.id)
      } catch {
        continue
      }
      this.setPhase(run.id, 'done')
    }
    for (const run of this.runs('attached', 'reconcile')) {
      if (run.phase !== 'reconcile' || !providerFor(run.model)) this.observe(run.id, this.lookup(run.id))
    }
    for (const run of this.runs('queued')) this.launch(run)

    if (this.runs('attached').length) return 75
    return this.runs('queued', 'reconcile', 'canceling').some(run =>
      run.phase !== 'reconcile' || !providerFor(run.model)) ? 1000 : null
  }

  // The only path by which provider evidence changes a message. Late evidence for a settled run is dropped.
  observe(messageId: string, evidence: Evidence | null) {
    this.transaction(() => {
      const run = this.db.prepare('SELECT m.*, r.phase FROM runs r JOIN messages m ON m.id = r.messageId WHERE m.id = ?')
        .get(messageId) as unknown as Run | undefined
      if (!run || !['launching', 'attached', 'reconcile'].includes(run.phase)) return
      if (!evidence || (evidence.state === 'created' && evidence.closed)) return this.toUnknown(run)
      if (evidence.state === 'created') {
        // Text already received outranks a stale report that nothing has started.
        return this.settle(run, 'attached', run.text ? 'running' : 'queued', run.text)
      }
      if (evidence.state === 'failed' || evidence.result) {
        const result = evidence.state === 'failed' ? { error: evidence.error } : evidence.result
        const encoded = JSON.stringify(result)
        if (encoded !== run.result) {
          this.db.prepare('UPDATE messages SET result = ? WHERE id = ?').run(encoded, run.id)
          if (evidence.state === 'running' && run.text === evidence.text) this.bump()
        }
        if (evidence.state === 'failed' || result?.error) return this.settle(run, 'done', 'canceled', '')
      }
      if (evidence.state === 'completed') return this.settle(run, 'done', 'completed', evidence.text)
      this.settle(run, 'attached', 'running', providerFor(run.model) || evidence.text.length > run.text.length ? evidence.text : run.text)
    })
  }

  private launch(run: Run) {
    const input = this.transaction(() => {
      // One reply at a time per thread, so each run sees the answer before it.
      const blocked = this.db.prepare(`SELECT 1 FROM runs r JOIN messages m ON m.id = r.messageId
        WHERE m.threadId = ? AND r.phase IN ('launching', 'attached', 'reconcile', 'canceling')`).get(run.threadId)
      if (blocked) return null
      // An owner can revoke a memory while this turn is still queued.
      const refs = this.db.prepare('SELECT memoryRefs FROM messages WHERE id=?').get(run.id)?.memoryRefs
      if (refs && JSON.parse(String(refs)).some((ref: Memory) =>
          !this.db.prepare("SELECT 1 FROM current_memory WHERE id=? AND version=? AND status='active'").get(ref.id,ref.version))) {
        this.prompts.delete(run.id)
        this.settle(run, 'done', 'canceled', 'Memory changed before sending. Review the latest context.')
        return null
      }
      const built = this.input(run)
      this.setPhase(run.id, 'launching')
      return built
    })
    if (!input) return
    this.prompts.delete(run.id)
    try {
      this.provider.launch(run.id, input)
    } catch {
      // Acceptance is uncertain. The lookup below decides, and nothing launches again.
    }
    this.observe(run.id, this.lookup(run.id))
  }

  private lookup(messageId: string) {
    try {
      return this.provider.lookup(messageId)
    } catch {
      return null
    }
  }

  private input(run: Run): RunInput {
    if (providerFor(run.model)) {
      const prepared = this.prompts.get(run.id)
      if (prepared?.automatic?.team) {
        const team = prepared.automatic.team
        prepared.automatic.stillAllowed = id => {
          const member = team.find(t => t.peer.id === id)
          return !!member && this.db.prepare('SELECT toolVersion FROM agents WHERE id=?').get(id)?.toolVersion === member.peer.toolVersion
        }
      }
      const input: RunInput = { model: run.model, agent: null, messages: [], ...prepared }
      if (viaPaseo(run.model) && !input.execution && !input.action && !input.automatic && !input.specialist) {
        input.checkpoint = handle => {
          const saved = this.db.prepare("UPDATE runs SET checkpoint=? WHERE messageId=? AND phase='attached'")
            .run(JSON.stringify(handle), run.id)
          if (!saved.changes) throw new Error('Run no longer active')
        }
      }
      return input
    }
    const agent = this.db.prepare('SELECT a.name, a.role FROM threads t JOIN agents a ON a.id = t.agentId WHERE t.id = ?')
      .get(run.threadId) as { name: string; role: string } | undefined
    const messages = this.db.prepare(`SELECT role, text FROM messages
      WHERE threadId = ? AND text <> '' AND seq < (SELECT seq FROM messages WHERE id = ?)
        AND seq > coalesce((SELECT seq FROM messages WHERE id = ?), 0)
      ORDER BY seq DESC LIMIT ?`).all(run.threadId, run.id, this.workState(run.threadId).contextAfter, CONTEXT_MESSAGES) as unknown as RunInput['messages']
    return { model: run.model, agent: agent ?? null, messages: messages.reverse() }
  }

  private runs(...phases: Run['phase'][]) {
    return this.db.prepare(`SELECT m.*, r.phase FROM runs r JOIN messages m ON m.id = r.messageId
      WHERE r.phase <> 'done' AND r.phase IN (${phases.map(() => '?').join()}) ORDER BY m.seq`)
      .all(...phases) as unknown as Run[]
  }

  private toUnknown(run: Run) {
    this.settle(run, 'reconcile', 'unknown', run.text)
  }

  private settle(run: Run, phase: Run['phase'], status: Message['status'], text: string) {
    if (run.phase !== phase) this.setPhase(run.id, phase)
    if (run.status === status && run.text === text) return
    this.db.prepare('UPDATE messages SET status = ?, text = ? WHERE id = ?').run(status, text, run.id)
    if (run.status !== status) this.record(run.id, status)
    this.bump()
  }

  private setPhase(messageId: string, phase: Run['phase']) {
    this.db.prepare('UPDATE runs SET phase = ?, checkpoint = NULL WHERE messageId = ?').run(phase, messageId)
    if (phase === 'launching') this.record(messageId, phase)
  }

  private record(messageId: string, kind: string) {
    this.db.prepare('INSERT INTO events (messageId, at, kind) VALUES (?, ?, ?)').run(messageId, this.now(), kind)
  }

  private writeMemory({id,version,kind,scope,target,text,status,sourceId,updatedAt}: Memory) {
    this.db.prepare('INSERT INTO memories(id,version,kind,scope,target,text,status,sourceId,updatedAt) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id,version,kind,scope,target,text,status,sourceId ?? null,updatedAt)
    this.db.prepare('DELETE FROM memory_search WHERE id=?').run(id)
    this.db.prepare('INSERT INTO memory_search(id,text) VALUES(?,?)').run(id,text)
  }

  private bump() {
    this.db.exec('UPDATE meta SET revision = revision + 1')
  }

  private apply(command: Command, remote: boolean): Receipt {
    switch (command.type) {
      // Fence late delivery in the same transaction as the receipt lookup.
      case 'recover':
        return {}
      case 'assets': {
        const { threadId, library, files, references, version } = command
        const row = this.db.prepare("SELECT assets FROM threads WHERE kind='project' AND id=?").get(threadId)
        if (!row || this.workState(threadId).archived) throw new CommandError(409, 'Open an active project to save assets.')
        const prior = row.assets ? JSON.parse(String(row.assets)) : undefined
        if ((prior?.version ?? 0) !== version) throw new CommandError(409, 'Project assets changed. Reopen the Library before saving.')
        this.db.prepare('UPDATE threads SET assets=? WHERE id=?').run(JSON.stringify({ version:version+1, library, files, references }),threadId)
        return { threadId }
      }
      case 'approve': {
        const { threadId, kind, version, name } = command
        if (this.thread(threadId).kind !== 'project') throw new CommandError(400, 'Start a project before approving a version.')
        const source = command.kind === 'cut' ? this.madeCut(command) : undefined
        const revision = command.kind === 'cut' ? command.revision : createHash('sha256').update(command.text).digest('hex')
        const prior = this.db.prepare(`SELECT version, name, revision, artifact FROM approvals
          WHERE threadId = ? AND kind = ? ORDER BY version DESC LIMIT 1`).get(threadId, kind)
        // Two devices may approve the same version under different command IDs.
        if (prior && prior.name === name && prior.revision === revision && prior.artifact === (source?.artifact ?? null)) return { threadId }
        if (Number(prior?.version ?? 0) !== version) throw new CommandError(409, 'The approved version changed. Check it before replacing it.')
        this.db.prepare(`INSERT INTO approvals (threadId, kind, version, name, revision, artifact, sourceId, text, approvedAt)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(threadId, kind, version + 1, name, revision,
          source?.artifact ?? null, source?.id ?? null, command.kind === 'document' ? command.text : null, this.now())
        return { threadId }
      }
      case 'memory': {
        const {memoryId, version, kind, scope, target, text, status, sourceId} = command
        const id = memoryId ?? randomUUID()
        const prior = this.db.prepare('SELECT * FROM current_memory WHERE id=?').get(id)
        if (memoryId && (!prior || prior.version !== version)) throw new CommandError(409, 'Memory changed. Reopen the latest version.')
        if (prior && (prior.sourceId ?? undefined) !== sourceId) throw new CommandError(409, 'Keep the original source.')
        if (sourceId) {
          const source = this.message(sourceId)
          if (source.status !== 'completed' || (!prior && status !== 'proposed')) {
            throw new CommandError(400, 'Save a completed message as a proposal before activating it.')
          }
        }
        if (scope === 'agent' && !this.db.prepare('SELECT id FROM agents WHERE id=?').get(target)) throw new CommandError(404, 'Agent unavailable.')
        if (scope === 'project' && this.thread(target!).kind !== 'project') throw new CommandError(400, 'Choose a project.')
        this.writeMemory({ id, version:version+1, kind, scope, target, text, status, sourceId, updatedAt:this.now() })
        return {}
      }
      case 'send': {
        if (!this.fixture && !providerFor(command.model)) throw new CommandError(400, 'Choose a connected model before sending.')
        const thread = this.thread(command.threadId)
        if (this.workState(thread.id).archived) throw new CommandError(409, 'This project is archived. Reopen it before sending.')
        let webSearch = false
        let grants: string[] = []
        let specialist: RunInput['specialist']
        let execution: RunInput['execution']
        let prompt
        let automatic: RunInput['automatic']
        let continuation: RunInput['continuation']
        let memory: Memory[] = []
        if (providerFor(command.model)) {
          const state = this.snapshot()
          const agent = state.agents.find(a => a.id === thread.agentId)
          const consult = command.consult
          if (consult) {
            const peer = state.agents.find(a => a.id === consult.agentId)
            if (!agent || !peer || peer.id === agent.id || peer.profile?.error ||
                (peer.profile?.version ?? '') !== consult.version) {
              throw new CommandError(409, 'Choose an available specialist again.')
            }
            const allowed = contextMemory(state.memories, thread).filter(m => m.scope !== 'agent')
            const shared = allowed.filter(m => consult.shared?.some(ref => ref.id === m.id && ref.version === m.version))
            if (shared.length !== (consult.shared?.length ?? 0)) throw new CommandError(409, 'Shared memory changed. Choose the specialist again.')
            specialist = { name: peer.name, model: consult.model,
              prompt: livePrompt(consult.model, consult.brief ?? command.text, peer, undefined, [], 'fresh', shared) }
          }
          const selected = command.action
          webSearch = !selected && !consult && canSearch(agent, command.model)
          grants = thread.agentId ? agent?.tools ?? [] : Object.keys(libraryTools)
          if (selected && (selected.tool === 'auto' ? !grants.some(id => Object.hasOwn(libraryTools, id)) : !grants.includes(selected.tool))) {
            throw new CommandError(403, 'This Library tool is off for this agent. Check Tools in the agent settings.')
          }
          if (selected?.baseline && !state.messages.some(message => {
            const a = message.result?.artifact
            return message.threadId === thread.id && a && selected.tool === 'cut' &&
              a.library === selected.library && a.name === selected.baseline!.name && a.revision === selected.baseline!.revision &&
              a.edits === selected.baseline!.edits && JSON.stringify(a.sources) === JSON.stringify(selected.files)
          })) throw new CommandError(409, 'Choose a draft from this conversation.')
          if (agent?.profile?.error) throw new CommandError(409, agent.profile.error)
          memory = contextMemory(state.memories, thread, command.fact)
          if (command.fact && !memory.some(m => m.kind === 'fact')) throw new CommandError(409, 'Choose an active fact in this conversation again.')
          if (JSON.stringify(memory).length > 16000) throw new CommandError(409, 'Too much active memory. Narrow the scope or revoke unused instructions.')
          const current = state.threads.find(t => t.id === thread.id)
          if (command.execution) {
            const dm = current?.kind === 'dm' || current?.kind === 'chat'
            const folder = dm ? agent?.id : this.projectFolder(thread.id)
            const grant = dm ? 'dm-' + command.execution : command.execution
            if (!folder || !agent || !viaPaseo(command.model) || !grants.includes(grant) ||
                selected || consult || (remote && (dm || command.execution === 'full'))) {
              throw new CommandError(403, 'Choose an authorized Paseo mode without attachments or consultation. Native chat execution and full access require the host Mac.')
            }
            execution = dm ? { mode:command.execution, folder, personal:true } : { mode:command.execution, folder }
          }
          const projectFolder = grants.includes('projectNotes') ? this.projectFolder(thread.id) : null
          const assets = grants.includes('projectMedia') ? current?.assets : undefined
          const team = teamFor(agent, state.agents, command.model)
          const recall = grants.includes('recall') && command.history !== 'fresh'
          if (!selected && !consult && agent && (recall || projectFolder || grants.includes('saveMemory') || grants.includes('suggestMemory') || assets?.files.length || assets?.references.length || team.length || grants.includes('knowledge') || grants.includes('inventory') || grants.includes('automaticMcp'))) {
            automatic = { agent: agent.id, remote, project: thread.kind === 'project',
              ...(command.history !== 'fresh' && grants.includes('automaticMcp') && !team.length ? { brainQuery: command.text } : {}), ...(projectFolder ? {projectFolder} : {}), ...(assets ? {assets} : {}), ...(team.length ? { team } : {}) }
            webSearch = false
            if (assets && viaPaseo(command.model) && grants.includes('reviewFrames')) {
              automatic.drafts = contextMessages(state.messages, current).flatMap(message => {
                const draft = message.result?.artifact
                return message.status === 'completed' && draft?.library === assets.library && draft.revision && draft.edits &&
                  draft.sources?.length && draft.sources.every(source => assets.files.some(f =>
                    f.name === source.name && f.revision === source.revision)) ? [draft] : []
              }).reverse()
            }
            if (recall && current) {
              const { model, history = 'provider', fact } = command
              const shown = new Set(promptHistory(model, state.messages, current, history, memory).map(pair => pair.id))
              automatic.recall = query => this.recall(agent.id, current, model, history, shown, query, fact)
            }
          }
          if (!execution && viaPaseo(command.model) && !selected && !consult && !command.fact && (command.history ?? 'provider') === 'provider') {
            const base = livePrompt(command.model, '', agent, current, [], 'fresh', memory, state.approvals)
            continuation = {
              context: createHash('sha256').update(JSON.stringify([command.model, base, remote, grants, agent?.toolVersion, team, current?.work?.version, assets])).digest('hex'),
              // Check continuity across the entire segment. Only the fallback prompt replays text.
              previous: contextMessages(state.messages, current)
                .filter(m => m.role === 'assistant' && m.status === 'completed').map(m => m.id),
              request: 'Current request\n' + command.text.trim(),
            }
          }
          prompt = livePrompt(command.model, command.text, agent, current, state.messages, command.history, memory, state.approvals, webSearch, command.execution)
          if (prompt !== command.confirmedPrompt) throw new CommandError(409, 'Review the latest context before sending. If this keeps happening, check that the app and host are on the same release.')
          if (this.runs('queued','attached','reconcile','launching').some(r => r.threadId === thread.id)) {
            throw new CommandError(409, 'Wait for the current response or stop it first.')
          }
        }
        this.db.prepare('UPDATE threads SET model = ? WHERE id = ?').run(command.model, command.threadId)
        const ownerMessage = this.addMessage(command.threadId, 'user', command.text, command.model, 'completed')
        const messageId = this.addMessage(command.threadId, 'assistant', '', command.model, 'queued')
        if (automatic && grants.includes('saveMemory')) {
          const target = automatic.agent
          automatic.savePreference = text => this.transaction(() => {
            const current = this.memory()
            const same = current.filter(m => m.scope === 'agent' && m.target === target && m.kind === 'preference'
              && m.text.normalize().trim().toLowerCase() === text.normalize().trim().toLowerCase())
            if (same.some(m => m.status === 'active')) return 'existing'
            if (same.some(m => m.status === 'revoked')) return 'revoked'
            const prior = same[0]
            const record: Memory = { id: prior?.id ?? randomUUID(), version: (prior?.version ?? 0) + 1,
              sourceId: prior?.sourceId ?? ownerMessage, kind:'preference', scope:'agent', target, text, status:'active', updatedAt:this.now() }
            if (JSON.stringify([...contextMemory(current, thread), record]).length > 16000) return 'full'
            this.writeMemory(record)
            this.bump()
            return 'saved'
          })
        }
        if (automatic && (grants.includes('suggestMemory') || grants.includes('saveMemory'))) {
          const agentId = automatic.agent
          automatic.propose = (text, scope = 'agent') => this.transaction(() => {
            if (scope === 'project' && thread.kind !== 'project') throw new CommandError(400, 'Open a project first.')
            const target = scope === 'project' ? thread.id : scope === 'agent' ? agentId : null
            const kind = scope === 'agent' ? 'preference' : 'decision'
            const prior = this.memory().find(m => m.scope === scope && m.target === target && m.kind === kind &&
              m.text.normalize().trim().toLowerCase() === text.normalize().trim().toLowerCase())
            if (prior) return prior.status === 'revoked' ? 'revoked' : 'existing'
            this.writeMemory({id:randomUUID(), version:1, scope, target, sourceId:ownerMessage, kind,
              status:'proposed', text, updatedAt:this.now()})
            this.bump()
          })
        }
        if (memory.length) this.db.prepare('UPDATE messages SET memoryRefs=? WHERE id=?')
          .run(JSON.stringify(memory.map(({id,version}) => ({id,version}))),messageId)
        this.db.prepare("INSERT INTO runs(messageId,phase) VALUES (?, 'queued')").run(messageId)
        if (prompt) this.prompts.set(messageId, { threadId: thread.id, execution, automatic, continuation, prompt, action: command.action, specialist, webSearch, grants })
        this.record(messageId, 'queued')
        this.db.prepare('DELETE FROM drafts WHERE threadId = ?').run(command.threadId)
        return { threadId: command.threadId, messageId }
      }
      case 'create':
        if (!this.fixture && !providerFor(command.model)) throw new CommandError(400, 'Choose a connected model before starting a chat.')
        if (command.agentId && !this.db.prepare('SELECT 1 FROM agents WHERE id=?').get(command.agentId)) {
          throw new CommandError(400, 'Choose an available agent.')
        }
        return { threadId: this.addThread(command.title, 'chat', command.agentId ?? null, command.model, null) }
      case 'createProject': {
        const seed = this.db.prepare('SELECT id, name, role, avatar FROM agents WHERE id = ?').get(command.agentId) as Agent | undefined
        if (!seed) throw new CommandError(400, 'Choose an available agent.')
        const dm = this.db.prepare("SELECT model FROM threads WHERE kind = 'dm' AND agentId = ?").get(seed.id)
        const model = this.profiles?.read(seed).profile?.defaultModel ?? dm?.model as Model | undefined ?? models[0]
        const threadId = this.addThread(command.title, 'project', seed.id, model, null)
        this.db.prepare('UPDATE threads SET workspaceId = ? WHERE id = ?').run(command.workspaceId, threadId)
        return { threadId }
      }
      case 'moveProject':
        if (this.thread(command.threadId).kind !== 'project') throw new CommandError(400, 'Only projects can be moved to a workspace.')
        this.db.prepare('UPDATE threads SET workspaceId = ? WHERE id = ?').run(command.workspaceId, command.threadId)
        return { threadId: command.threadId }
      case 'promote': {
        const source = this.message(command.sourceMessageId)
        // Two devices may accept the same suggestion under different command IDs.
        const existing = this.db.prepare('SELECT id FROM threads WHERE sourceMessageId = ?').get(source.id)
        if (existing) {
          const project = this.thread(String(existing.id))
          if (command.brief && (project.brief !== command.brief || project.title !== command.title ||
              String(project.sourceIds) !== JSON.stringify(command.sourceIds))) {
            throw new CommandError(409, 'This message already started a project. Choose another starting message.')
          }
          return { threadId: existing.id as string }
        }
        if (source.status === 'queued' || source.status === 'running' || source.status === 'unknown') {
          throw new CommandError(409, 'Wait for this message to finish, or cancel it, before starting a project from it')
        }
        if (!source.text) throw new CommandError(409, 'This message has no content to start a project from')
        const origin = this.thread(source.threadId)
        const threadId = this.addThread(command.title, 'project', origin.agentId, origin.model, source.id)
        if (command.brief && command.sourceIds) {
          for (const id of command.sourceIds) {
            const selected = this.message(id)
            if (selected.threadId !== source.threadId || selected.status !== 'completed') throw new CommandError(409, 'Invalid project selection')
          }
          this.db.prepare('UPDATE threads SET brief = ?, sourceIds = ? WHERE id = ?').run(command.brief, JSON.stringify(command.sourceIds), threadId)
          this.addMessage(threadId, 'user', command.brief, origin.model, 'completed')
        } else this.addMessage(threadId, source.role, source.text, source.model, source.status)
        return { threadId }
      }
      case 'finish':
      case 'project': {
        const { threadId, throughId } = command
        if (this.thread(threadId).kind !== 'project') throw new CommandError(400, 'Only projects can be finished or archived.')
        const now = this.workState(threadId)
        const action = command.type === 'finish' ? 'finish' : command.action
        const next = { ...now, archived: action === 'finish' || action === 'archive' ? 1 : 0 }
        if (action === 'restore') {
          const { contextAfter, outcome, undo } = this.workState(threadId, now.undo)
          Object.assign(next, { contextAfter, outcome, undo })
        }
        if ((action === 'finish' || action === 'fresh') && now.contextAfter !== throughId) {
          Object.assign(next, { contextAfter: throughId, undo: now.version })
        }
        if (command.type === 'finish') next.outcome = command.outcome
        else if (command.handover) {
          next.outcome = command.handover
          if (next.outcome !== now.outcome) next.undo = now.version
        }
        // Two devices may take the same step under different command IDs.
        if (next.archived === now.archived && next.contextAfter === now.contextAfter && next.outcome === now.outcome) return { threadId }
        if (now.version !== command.version) throw new CommandError(409, 'This project changed on another device. Check it before continuing.')
        if (this.db.prepare(`SELECT 1 FROM runs r JOIN messages m ON m.id = r.messageId
            WHERE m.threadId = ? AND r.phase <> 'done'`).get(threadId)) {
          throw new CommandError(409, 'Wait for the current response or stop it first.')
        }
        const last = this.db.prepare('SELECT id FROM messages WHERE threadId = ? ORDER BY seq DESC LIMIT 1').get(threadId)
        if ((last?.id ?? '') !== throughId) throw new CommandError(409, 'New messages arrived. Check them before continuing.')
        this.db.prepare(`INSERT INTO project_states (threadId, version, action, archived, contextAfter, outcome, undo, at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(threadId, now.version + 1, action, next.archived, next.contextAfter, next.outcome, next.undo, this.now())
        return { threadId }
      }
      case 'cancel': {
        const message = this.message(command.messageId)
        const receipt = { threadId: message.threadId, messageId: message.id }
        if (message.status === 'canceled') return receipt
        const run = this.runs('queued', 'launching', 'attached', 'reconcile').find(run => run.id === message.id)
        if (!run) throw new CommandError(409, 'This message has already finished')
        this.prompts.delete(run.id)
        this.settle(run, run.phase === 'queued' ? 'done' : 'canceling', 'canceled', run.text)
        return receipt
      }
      case 'draft':
        this.thread(command.threadId)
        if (command.text) {
          this.db.prepare('INSERT INTO drafts VALUES (?, ?) ON CONFLICT DO UPDATE SET text = excluded.text')
            .run(command.threadId, command.text)
        } else {
          this.db.prepare('DELETE FROM drafts WHERE threadId = ?').run(command.threadId)
        }
        return { threadId: command.threadId }
      case 'setTool': {
        if (remote && ['workspace','full','dm-full','dm-workspace','full-everywhere'].includes(command.tool)) throw new CommandError(403, 'Manage execution permissions on the host Mac.')
        const row = this.db.prepare('SELECT tools,toolVersion FROM agents WHERE id = ?').get(command.agentId)
        if (!row || row.toolVersion !== command.version) throw new CommandError(409, 'Tool access changed. Check the current settings.')
        if (this.db.prepare(`SELECT 1 FROM runs r JOIN messages m ON m.id=r.messageId JOIN threads t ON t.id=m.threadId
            WHERE t.agentId=? AND r.phase!='done'`).get(command.agentId)) {
          throw new CommandError(409, 'Finish or stop this agent’s pending work before changing access.')
        }
        if (command.tool.startsWith('delegate/')) {
          const peer = command.tool.slice('delegate/'.length)
          if (peer === command.agentId || !this.db.prepare('SELECT 1 FROM agents WHERE id=?').get(peer)) {
            throw new CommandError(400, 'Choose a different existing specialist.')
          }
        }
        const tools = new Set<string>(JSON.parse(String(row.tools)))
        if (command.enabled && command.tool === 'saveMemory') tools.delete('suggestMemory')
        if (command.enabled && command.tool === 'suggestMemory') tools.delete('saveMemory')
        const changes = command.tool === 'full-everywhere' ? ['full','dm-full'] : [command.tool]
        for (const tool of changes) {
          if (command.enabled && tool === 'dm-full') tools.delete('dm-workspace')
          if (command.enabled && tool === 'dm-workspace') tools.delete('dm-full')
          if (command.enabled) tools.add(tool)
          else tools.delete(tool)
        }
        this.db.prepare('UPDATE agents SET tools=?, toolVersion=toolVersion+1 WHERE id=?').run(JSON.stringify([...tools]), command.agentId)
        return {}
      }
      case 'importAgent':
      case 'addAgent': {
        if (!this.profiles) throw new CommandError(400, 'Profiles unavailable')
        if (this.snapshot().agents.some(agent => agent.name.toLowerCase() === command.name.toLowerCase())) {
          throw new CommandError(409, 'An agent already has this name.')
        }
        const agent = this.profiles.create(command)
        this.db.prepare('INSERT INTO agents(id,name,role,avatar) VALUES (?,?,?,?)').run(agent.id, agent.name, agent.role, agent.avatar)
        return { threadId: this.addThread(agent.name, 'dm', agent.id, models[0], null) }
      }
      case 'profile':
      case 'avatar':
        if (this.profiles) {
          const seed = this.db.prepare('SELECT id, name, role, avatar FROM agents WHERE id = ?').get(command.agentId) as Agent | undefined
          if (!seed) throw new CommandError(404, 'Agent not found')
          const current = this.profiles.read(seed)
          this.profiles.save(seed, command.type === 'profile' ? {
            defaultModel: current.profile?.defaultModel, consultModel: current.profile?.consultModel, ...command,
          } : {
            ...current, ...current.profile!, ...command, type: 'profile',
          })
          return {}
        }
        if (command.type === 'profile') throw new CommandError(400, 'Profiles unavailable')
        if (!this.db.prepare('UPDATE agents SET avatar = ? WHERE id = ?').run(command.avatar, command.agentId).changes) {
          throw new CommandError(404, 'Agent not found')
        }
        return {}
    }
  }

  /** Finds a phrase in one agent's own completed live exchanges, newest first, under the rules prompt history follows. */
  private recall(agentId: string, thread: Thread, model: Model, history: HistoryMode, shown: Set<string>, query: string, fact?: MemoryRef) {
    const words = query.normalize('NFC').match(/[\p{L}\p{N}\p{M}]+/gu)
    const matches: Recalled[] = []
    if (!words) return { matches, incomplete: false }
    const phrase = new RegExp('(?<![\\p{L}\\p{N}])' + words.join('[^\\p{L}\\p{N}]+') + '(?![\\p{L}\\p{N}])', 'iu')
    const active = contextMemory(this.memory(), thread, fact)
    const excerpt = (text: string, max: number) => {
      const start = Math.max(0, Math.min(text.search(phrase) - 200, text.length - max))
      const part = text.slice(start, start + max).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, '')
      return (start ? '… ' : '') + part + (start + max < text.length ? ' …' : '')
    }
    const rows = this.db.prepare(`SELECT a.id, a.model, a.memoryRefs, a.createdAt, a.text AS reply, u.text AS owner, t.title, t.kind
      FROM threads t JOIN messages a ON a.threadId = t.id
      JOIN messages u ON u.seq = (SELECT max(seq) FROM messages WHERE threadId = a.threadId AND seq < a.seq)
      WHERE t.agentId = ? AND a.role = 'assistant' AND a.status = 'completed' AND u.role = 'user' AND u.model = a.model
        AND a.seq > coalesce((SELECT m.seq FROM project_states s LEFT JOIN messages m ON m.id = s.contextAfter
          WHERE s.threadId = t.id ORDER BY s.version DESC LIMIT 1), 0)
      ORDER BY a.seq DESC LIMIT ?`).iterate(agentId, RECALL.exchanges + 1) as Iterable<Record<string, string | number | null>>
    let seen = 0
    let scanned = 0
    for (const row of rows) {
      const from = row.model as Model
      const owner = String(row.owner).normalize('NFC')
      const reply = String(row.reply).normalize('NFC')
      scanned += owner.length + reply.length
      if (++seen > RECALL.exchanges || scanned > RECALL.scan) return { matches, incomplete: true }
      if (shown.has(String(row.id)) || !providerFor(from) ||
          (history === 'provider' && (providerFor(from) !== providerFor(model) || viaPaseo(from) !== viaPaseo(model)))) continue
      // A reply can quote memory that was revoked or belongs to another project.
      const refs = row.memoryRefs ? JSON.parse(String(row.memoryRefs)) as MemoryRef[] : []
      if (refs.some(ref => !active.some(m => m.id === ref.id && m.version === ref.version))) continue
      if (!phrase.test(owner) && !phrase.test(reply)) continue
      const match: Recalled = {
        source: { conversation: String(row.title), kind: row.kind as Thread['kind'], at: new Date(Number(row.createdAt)).toISOString(), messageId: String(row.id) },
        owner: excerpt(owner, RECALL.owner), reply: excerpt(reply, RECALL.reply),
      }
      if (matches.length === RECALL.matches || JSON.stringify([...matches, match]).length > RECALL.size) return { matches, incomplete: true }
      matches.push(match)
    }
    return { matches, incomplete: false }
  }

  private madeCut(cut: { threadId: string; library: string; name: string; revision: string }) {
    const rows = this.db.prepare(`SELECT id, result FROM messages
      WHERE threadId = ? AND role = 'assistant' AND status = 'completed' AND result IS NOT NULL ORDER BY seq`).all(cut.threadId)
    for (const row of rows) {
      const { artifact } = JSON.parse(String(row.result)) as NonNullable<Message['result']>
      if (artifact?.edits && artifact.library === cut.library && artifact.name === cut.name && artifact.revision === cut.revision) {
        return { id: String(row.id), artifact: JSON.stringify(artifact) }
      }
    }
    throw new CommandError(409, 'Choose a draft made in this project.')
  }

  private thread(id: string) {
    const thread = this.db.prepare('SELECT * FROM threads WHERE id = ?').get(id)
    if (!thread) throw new CommandError(404, 'Conversation not found')
    return thread as unknown as Thread
  }

  private message(id: string) {
    const message = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id)
    if (!message) throw new CommandError(404, 'Message not found')
    return message as unknown as Message
  }

  private addThread(title: string, kind: Thread['kind'], agentId: string | null, model: Model, source: string | null) {
    const id = randomUUID()
    this.db.prepare('INSERT INTO threads (id, title, kind, agentId, model, sourceMessageId) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, title, kind, agentId, model, source)
    return id
  }

  private addMessage(threadId: string, role: Message['role'], text: string, model: Model, status: Message['status']) {
    const id = randomUUID()
    this.db.prepare(`INSERT INTO messages (id, threadId, role, text, createdAt, model, status)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, threadId, role, text, this.now(), model, status)
    return id
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }
}

// Rebuilds the command from known fields in a fixed order, so equal actions hash equally.
function parse(input: unknown): Command {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new CommandError(400, 'Invalid command')
  const fields = input as Record<string, unknown>
  const string = (name: string, max: number) => {
    const value = fields[name]
    if (typeof value !== 'string' || value.length > max || /\p{Surrogate}/u.test(value)) {
      throw new CommandError(400, `Invalid ${name}`)
    }
    return value
  }
  const id = (name: string) => {
    const value = string(name, 200)
    if (!value || /[\s\p{Cc}]/u.test(value)) throw new CommandError(400, `Invalid ${name}`)
    return value
  }
  const filled = (name: string, max: number) => {
    const value = string(name, max)
    if (!value.trim()) throw new CommandError(400, `Enter a ${name}`)
    return value
  }
  const model = () => {
    const value = fields.model as Model
    if (!models.includes(value) && !providerFor(value)) throw new CommandError(400, 'Unknown model')
    return value
  }
  const workspace = () => {
    const value = id('workspaceId')
    if (!Object.hasOwn(workspaces, value)) throw new CommandError(400, 'Choose an available workspace.')
    return value
  }
  const type = fields.type as Command['type']
  switch (type) {
    case 'recover':
      return { id: id('id'), type }
    case 'assets': {
      const { version, files, references } = fields
      if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0 || !Array.isArray(files) ||
        !Array.isArray(references) || files.length + references.length > 16) throw new CommandError(400, 'Choose up to 16 project assets.')
      const seen = new Set<string>()
      const selection = (items: unknown[]) => items.map(item => {
        const { name, revision } = (item ?? {}) as {name?:string; revision?:string}
        if (typeof name !== 'string' || !name.trim() || name.length > 200 || /^[.]|[\/\\\p{Cc}\p{Surrogate}]/u.test(name) ||
          typeof revision !== 'string' || !revision || revision.length > 200 || seen.has(name.normalize().toLowerCase())) {
          throw new CommandError(400, 'Choose distinct files from the Library.')
        }
        seen.add(name.normalize().toLowerCase())
        return { name, revision }
      })
      return { id:id('id'), type, threadId:id('threadId'), version, library:id('library'), files:selection(files), references:selection(references) }
    }
    case 'approve': {
      const { kind, version } = fields
      if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) throw new CommandError(400, 'Invalid approval')
      const target = { id: id('id'), type, threadId: id('threadId'), version, name: filled('name', 200) }
      if (kind === 'cut') return { ...target, kind, library: id('library'), revision: id('revision') }
      if (kind !== 'document') throw new CommandError(400, 'Invalid approval')
      const text = filled('text', MAX_DOCUMENT)
      if (Buffer.byteLength(text) > MAX_DOCUMENT) throw new CommandError(400, 'Text files can be up to 64 KB.')
      return { ...target, kind, text }
    }
    case 'memory': {
      const version = fields.version
      const memoryId = fields.memoryId === undefined ? undefined : id('memoryId')
      const {scope, kind, status} = fields
      if (typeof version !== 'number' || !Number.isSafeInteger(version) || (memoryId ? version < 1 : version !== 0) ||
          (kind !== 'fact' && kind !== 'preference' && kind !== 'decision') ||
          (status !== 'proposed' && status !== 'active' && status !== 'revoked') ||
          (scope !== 'agent' && scope !== 'workspace' && scope !== 'project') ||
          (scope === 'workspace' && fields.target !== null)) throw new CommandError(400,'Invalid memory settings.')
      return {type, id:id('id'), version, memoryId, kind, scope, target:scope === 'workspace' ? null : id('target'),
        status, text:filled('text',4000).trim(), sourceId:fields.sourceId === undefined ? undefined : id('sourceId')}
    }
    case 'send':
      const execution = fields.execution
      if (execution !== undefined && ((execution !== 'workspace' && execution !== 'full') || !viaPaseo(model()))) {
        throw new CommandError(400, 'Choose a Paseo execution mode.')
      }
      const fact = fields.fact as Pick<Memory,'id'|'version'> | undefined
      if (fact !== undefined && (!fact || typeof fact.id !== 'string' || !Number.isSafeInteger(fact.version) || !providerFor(model()))) {
        throw new CommandError(400, 'Choose a fact and live model.')
      }
      if (fields.history !== undefined && fields.history !== 'all' && fields.history !== 'provider' && fields.history !== 'fresh') {
        throw new CommandError(400, 'Invalid history selection')
      }
      const consult = fields.consult as Extract<Command, {type:'send'}>['consult']
      if (consult !== undefined && (!consult || typeof consult.agentId !== 'string' || typeof consult.version !== 'string' ||
          (consult.shared !== undefined && (!Array.isArray(consult.shared) || consult.shared.length > 100 ||
            consult.shared.some(ref => !ref || typeof ref.id !== 'string' || !Number.isSafeInteger(ref.version)))) ||
          (consult.brief !== undefined && (typeof consult.brief !== 'string' || !consult.brief.trim() || consult.brief.length > 16000)) ||
          typeof consult.model !== 'string' || !canCoordinate(consult.model) || !canCoordinate(model()) ||
          viaPaseo(consult.model) !== viaPaseo(model()) || fields.action !== undefined)) {
        throw new CommandError(400, 'Consultations require Claude or Codex on the same engine without Library tools.')
      }
      const action = fields.action as RunInput['action']
      if (action !== undefined && (!action || !providerFor(model()) ||
        typeof action.tool !== 'string' || (action.tool === 'auto' ? !!action.baseline : !Object.hasOwn(libraryTools, action.tool)) || typeof action.library !== 'string' ||
        !Array.isArray(action.files) || !action.files.length || action.files.length > 16 ||
        action.files.some(f => !f || typeof f.name !== 'string' || typeof f.revision !== 'string') ||
        ((action.visuals !== undefined || action.visualsTo !== undefined) && !framesAllowed(action, model())))) {
        throw new CommandError(400, 'Choose a live model and select files again.')
      }
      const refs = action?.references
      if (refs !== undefined && ((action?.tool !== 'cut' && action?.tool !== 'auto') || !Array.isArray(refs) || refs.length > 16 ||
          refs.some(f => !f || typeof f.name !== 'string' || !f.name || typeof f.revision !== 'string' || !f.revision) ||
          new Set([...action.files,...refs].map(f => f.name.normalize().toLowerCase())).size !== action.files.length + refs.length)) {
        throw new CommandError(400, 'Select reference videos separately from footage to edit.')
      }
      return { id: id('id'), type, execution, action, consult, fact, history: fields.history, threadId: id('threadId'), text: filled('text', 200_000), model: model(), confirmedPrompt: fields.confirmedPrompt === undefined ? undefined : string('confirmedPrompt', 400_000) }
    case 'create':
      return { id: id('id'), type, title: filled('title', 200).trim(), model: model(), agentId: fields.agentId === undefined ? undefined : id('agentId') }
    case 'createProject':
      return { id: id('id'), type, workspaceId: workspace(), title: filled('title', 200).trim(), agentId: id('agentId') }
    case 'moveProject':
      return { id: id('id'), type, threadId: id('threadId'), workspaceId: fields.workspaceId === null ? null : workspace() }
    case 'setTool':
      if (typeof fields.enabled !== 'boolean' || typeof fields.version !== 'number' || !Number.isSafeInteger(fields.version) ||
          typeof fields.tool !== 'string' || (fields.tool !== 'full-everywhere' && !Object.hasOwn(agentTools, fields.tool) && !fields.tool.startsWith('delegate/'))) throw new CommandError(400, 'Invalid tool setting')
      return { id: id('id'), type, agentId: id('agentId'), tool: fields.tool, enabled: fields.enabled, version: fields.version }
    case 'importAgent':
      if (!Array.isArray(fields.skills)) throw new CommandError(400, 'Invalid skills')
      return { id: id('id'), type, name: filled('name',60).trim(), role: filled('role',100).trim(),
        avatar: filled('avatar',64), instructions: filled('instructions',16000), skills: fields.skills }
    case 'addAgent':
      return { id: id('id'), type, name: filled('name', 60).trim(), role: filled('role', 100).trim() }
    case 'profile': {
      const { defaultModel, consultModel } = fields as {defaultModel?: Model; consultModel?: Model}
      if (defaultModel !== undefined && !models.includes(defaultModel) && !providerFor(defaultModel)) throw new CommandError(400, 'Choose a valid default model.')
      if (consultModel !== undefined && (typeof consultModel !== 'string' || !canConsult(consultModel))) throw new CommandError(400, 'Choose direct Codex or Claude for consultations.')
      if (!Array.isArray(fields.skills)) throw new CommandError(400, 'Invalid skills')
      return { id: id('id'), type, agentId: id('agentId'), name: filled('name',60), role: filled('role',100),
        avatar: filled('avatar',64), version: string('version',100), instructions: string('instructions',16000), skills: fields.skills,
        ...(fields.editModels === true || defaultModel !== undefined || consultModel !== undefined ? { defaultModel, consultModel } : {}) }
    }
    case 'promote':
      if (fields.brief !== undefined || fields.sourceIds !== undefined) {
        const ids = fields.sourceIds
        if (!Array.isArray(ids) || ids.length > 32 || !ids.includes(id('sourceMessageId')) ||
            ids.some(i => typeof i !== 'string') || new Set(ids).size !== ids.length) throw new CommandError(400, 'Invalid source messages')
        return { id: id('id'), type, sourceMessageId: id('sourceMessageId'), title: filled('title',120).trim(),
          brief: filled('brief',16000), sourceIds: ids }
      }
      return { id: id('id'), type, sourceMessageId: id('sourceMessageId'), title: filled('title', 200).trim() }
    case 'finish':
    case 'project': {
      const { version, action } = fields
      if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) throw new CommandError(400, 'Invalid project version')
      const target = { id: id('id'), threadId: id('threadId'), version,
        throughId: fields.throughId === '' && (action === 'archive' || action === 'unarchive') && type === 'project' ? '' : id('throughId') }
      if (type === 'finish') return { ...target, type, outcome: filled('outcome', MAX_OUTCOME).trim() }
      if (action !== 'archive' && action !== 'unarchive' && action !== 'fresh' && action !== 'restore') {
        throw new CommandError(400, 'Invalid project action')
      }
      if (fields.handover !== undefined) {
        if (action !== 'fresh') throw new CommandError(400, 'A handover starts fresh context.')
        return { ...target, type, action, handover: filled('handover', MAX_OUTCOME).trim() }
      }
      return { ...target, type, action }
    }
    case 'cancel':
      return { id: id('id'), type, messageId: id('messageId') }
    case 'draft':
      return { id: id('id'), type, threadId: id('threadId'), text: string('text', 200_000) }
    case 'avatar': {
      const avatar = string('avatar', 64)
      if (!emoji.test(avatar)) throw new CommandError(400, 'Choose a single emoji')
      return { id: id('id'), type, agentId: id('agentId'), avatar }
    }
    default:
      throw new CommandError(400, 'Unknown command type')
  }
}
