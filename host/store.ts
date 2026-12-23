import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { models } from '../contracts/index.ts'
import type { Agent, Command, Message, Model, Receipt, Snapshot, Thread } from '../contracts/index.ts'
import type { Evidence, Provider, RunInput } from './provider.ts'

export class CommandError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const migrations = ['001.sql']
const CONTEXT_MESSAGES = 20
const emoji = new RegExp('^(?:\\p{RGI_Emoji}|\\p{Emoji_Presentation}|\\p{Extended_Pictographic})$', 'v')

type Run = Message & { phase: 'queued' | 'launching' | 'attached' | 'reconcile' | 'canceling' | 'done' }

export class Store {
  db: DatabaseSync
  provider: Provider
  now: () => number

  constructor(path: string, provider: Provider, now: () => number = Date.now) {
    this.provider = provider
    this.now = now
    this.db = new DatabaseSync(path)
    // The exclusive lock makes a second host on the same data directory fail at startup.
    this.db.exec(`PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON`)
    this.transaction(() => {
      const { user_version: version } = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
      if (version > migrations.length) throw new Error(`Database version ${version} is newer than this host`)
      for (const file of migrations.slice(version)) {
        this.db.exec(readFileSync(new URL(`./migrations/${file}`, import.meta.url), 'utf8'))
      }
      this.db.exec(`PRAGMA user_version = ${migrations.length}`)
      // A launch interrupted by a crash may or may not have been accepted.
      for (const run of this.runs('launching')) this.toUnknown(run)
    })
  }

  close() {
    this.db.close()
    this.provider.close()
  }

  snapshot(): Snapshot {
    const { revision } = this.db.prepare('SELECT revision FROM meta').get() as { revision: number }
    const agents = this.db.prepare('SELECT id, name, role, avatar FROM agents ORDER BY seq').all() as unknown as Agent[]
    const threads = this.db.prepare('SELECT id, title, kind, agentId, model, sourceMessageId FROM threads ORDER BY seq')
      .all().map(({ sourceMessageId, ...thread }) =>
        (sourceMessageId ? { ...thread, sourceMessageId } : thread) as unknown as Thread)
    const messages = this.db.prepare('SELECT id, threadId, role, text, createdAt, model, status FROM messages ORDER BY seq')
      .all() as unknown as Message[]
    const drafts = this.db.prepare('SELECT threadId, text FROM drafts').all() as { threadId: string; text: string }[]
    return { revision, agents, threads, messages, drafts: Object.fromEntries(drafts.map(d => [d.threadId, d.text])) }
  }

  execute(input: unknown): Receipt {
    const command = parse(input)
    const hash = createHash('sha256').update(JSON.stringify(command)).digest('hex')
    return this.transaction(() => {
      const prior = this.db.prepare('SELECT hash, receipt FROM receipts WHERE commandId = ?').get(command.id) as
        { hash: string; receipt: string } | undefined
      if (prior) {
        if (prior.hash !== hash) throw new CommandError(409, 'This command ID was already used for a different action')
        return JSON.parse(prior.receipt) as Receipt
      }
      const receipt = this.apply(command)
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
    for (const run of this.runs('attached', 'reconcile')) this.observe(run.id, this.lookup(run.id))
    for (const run of this.runs('queued')) this.launch(run)

    if (this.runs('attached').length) return 75
    return this.runs('queued', 'reconcile', 'canceling').length ? 1000 : null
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
      if (evidence.state === 'completed') return this.settle(run, 'done', 'completed', evidence.text)
      this.settle(run, 'attached', 'running', evidence.text.length > run.text.length ? evidence.text : run.text)
    })
  }

  private launch(run: Run) {
    const input = this.transaction(() => {
      // One reply at a time per thread, so each run sees the answer before it.
      const blocked = this.db.prepare(`SELECT 1 FROM runs r JOIN messages m ON m.id = r.messageId
        WHERE m.threadId = ? AND r.phase IN ('launching', 'attached', 'reconcile', 'canceling')`).get(run.threadId)
      if (blocked) return null
      const built = this.input(run)
      this.setPhase(run.id, 'launching')
      return built
    })
    if (!input) return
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
    const agent = this.db.prepare('SELECT a.name, a.role FROM threads t JOIN agents a ON a.id = t.agentId WHERE t.id = ?')
      .get(run.threadId) as { name: string; role: string } | undefined
    const messages = this.db.prepare(`SELECT role, text FROM messages
      WHERE threadId = ? AND text <> '' AND seq < (SELECT seq FROM messages WHERE id = ?)
      ORDER BY seq DESC LIMIT ?`).all(run.threadId, run.id, CONTEXT_MESSAGES) as unknown as RunInput['messages']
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
    this.db.prepare('UPDATE runs SET phase = ? WHERE messageId = ?').run(phase, messageId)
    if (phase === 'launching') this.record(messageId, phase)
  }

  private record(messageId: string, kind: string) {
    this.db.prepare('INSERT INTO events (messageId, at, kind) VALUES (?, ?, ?)').run(messageId, this.now(), kind)
  }

  private bump() {
    this.db.exec('UPDATE meta SET revision = revision + 1')
  }

  private apply(command: Command): Receipt {
    switch (command.type) {
      case 'send': {
        this.thread(command.threadId)
        this.db.prepare('UPDATE threads SET model = ? WHERE id = ?').run(command.model, command.threadId)
        this.addMessage(command.threadId, 'user', command.text, command.model, 'completed')
        const messageId = this.addMessage(command.threadId, 'assistant', '', command.model, 'queued')
        this.db.prepare("INSERT INTO runs VALUES (?, 'queued')").run(messageId)
        this.record(messageId, 'queued')
        this.db.prepare('DELETE FROM drafts WHERE threadId = ?').run(command.threadId)
        return { threadId: command.threadId, messageId }
      }
      case 'create':
        return { threadId: this.addThread(command.title, 'chat', null, command.model, null) }
      case 'promote': {
        const source = this.message(command.sourceMessageId)
        // Two devices may accept the same suggestion under different command IDs.
        const existing = this.db.prepare('SELECT id FROM threads WHERE sourceMessageId = ?').get(source.id)
        if (existing) return { threadId: existing.id as string }
        if (source.status === 'queued' || source.status === 'running' || source.status === 'unknown') {
          throw new CommandError(409, 'Wait for this message to finish, or cancel it, before starting a project from it')
        }
        if (!source.text) throw new CommandError(409, 'This message has no content to start a project from')
        const origin = this.thread(source.threadId)
        const threadId = this.addThread(command.title, 'project', origin.agentId, origin.model, source.id)
        this.addMessage(threadId, source.role, source.text, source.model, source.status)
        return { threadId }
      }
      case 'cancel': {
        const message = this.message(command.messageId)
        const receipt = { threadId: message.threadId, messageId: message.id }
        if (message.status === 'canceled') return receipt
        const run = this.runs('queued', 'launching', 'attached', 'reconcile').find(run => run.id === message.id)
        if (!run) throw new CommandError(409, 'This message has already finished')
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
      case 'avatar':
        if (!this.db.prepare('UPDATE agents SET avatar = ? WHERE id = ?').run(command.avatar, command.agentId).changes) {
          throw new CommandError(404, 'Agent not found')
        }
        return {}
    }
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
    if (!models.includes(value)) throw new CommandError(400, 'Unknown model')
    return value
  }
  const type = fields.type as Command['type']
  switch (type) {
    case 'send':
      return { id: id('id'), type, threadId: id('threadId'), text: filled('text', 200_000), model: model() }
    case 'create':
      return { id: id('id'), type, title: filled('title', 200).trim(), model: model() }
    case 'promote':
      return { id: id('id'), type, sourceMessageId: id('sourceMessageId'), title: filled('title', 200).trim() }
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
