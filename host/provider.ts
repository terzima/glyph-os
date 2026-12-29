import { DatabaseSync } from 'node:sqlite'
import type { Artifact, Execution, Recalled, ProjectAssets, Agent, Model, ToolRequest, TurnResult } from '../contracts/index.ts'

export type PaseoCheckpoint = { agentId: string; workspaceId: string }
export type RunInput = {
  checkpoint?(handle: PaseoCheckpoint): void
  execution?: { mode: Execution; folder: string; personal?: true }
  automatic?: {
    brainQuery?: string
    project?: boolean
    drafts?: Artifact[]; recall?(query: string): { matches: Recalled[]; incomplete: boolean }; projectFolder?: string; propose?(text: string, scope?: 'agent' | 'project' | 'workspace'): void | 'existing' | 'revoked'; savePreference?(text: string): 'saved' | 'existing' | 'revoked' | 'full'; assets?: ProjectAssets; agent: string; remote: boolean; delegated?: boolean; stillAllowed?(agent: string): boolean; team?: { peer: Agent; model: Model }[] }
  threadId?: string
  continuation?: { context: string; previous: string[]; request: string }
  webSearch?: boolean
  grants?: string[]
  specialist?: { name: string; prompt: string; model: Model }
  action?: ToolRequest
  prompt?: string
  model: Model
  agent: { name: string; role: string } | null
  messages: { role: 'user' | 'assistant'; text: string }[]
}
// 'created' means the session exists but there is no evidence the prompt was received.
export type Evidence =
  | { state: 'created'; closed: boolean }
  | { state: 'running' | 'completed'; text: string; result?: TurnResult }
  | { state: 'failed'; error: string }

export interface Provider {
  // May throw after acceptance. The caller must then reconcile through lookup, never launch again.
  launch(runId: string, input: RunInput): void
  resume?(id: string, model: Model, handle: PaseoCheckpoint, text: string): void
  // null means "not found right now", which does not prove the launch was lost.
  lookup(runId: string): Evidence | null
  cancel(runId: string): void
  close(): void
}

const START_MS = 350
const WORD_MS = 45

// Stands in for a remote service: its own ledger, and progress that continues while the host is down.
export class FakeProvider implements Provider {
  db: DatabaseSync
  now: () => number

  constructor(path: string, now: () => number = Date.now) {
    this.now = now
    this.db = new DatabaseSync(path)
    this.db.exec(`CREATE TABLE IF NOT EXISTS launches (
      runId TEXT PRIMARY KEY, input TEXT NOT NULL, reply TEXT NOT NULL,
      acceptedAt INTEGER NOT NULL, canceled INTEGER NOT NULL DEFAULT 0) STRICT`)
  }

  launch(runId: string, input: RunInput) {
    // The primary key makes a second launch of the same run an error rather than a silent success.
    this.db.prepare('INSERT INTO launches (runId, input, reply, acceptedAt) VALUES (?, ?, ?, ?)')
      .run(runId, JSON.stringify(input), reply(input), this.now())
  }

  lookup(runId: string): Evidence | null {
    const row = this.db.prepare('SELECT reply, acceptedAt FROM launches WHERE runId = ? AND canceled = 0')
      .get(runId) as { reply: string; acceptedAt: number } | undefined
    if (!row) return null
    const elapsed = this.now() - row.acceptedAt - START_MS
    if (elapsed < 0) return { state: 'created', closed: false }
    const words = row.reply.split(/(?<=\s)/)
    const shown = Math.floor(elapsed / WORD_MS)
    return shown >= words.length
      ? { state: 'completed', text: row.reply }
      : { state: 'running', text: words.slice(0, shown).join('') }
  }

  cancel(runId: string) {
    this.db.prepare('UPDATE launches SET canceled = 1 WHERE runId = ?').run(runId)
  }

  close() {
    this.db.close()
  }
}

const approaches: Record<string, string> = {
  Doug: 'I would settle three things first: the outcome you want, who owns it, and the date it matters. After that I can suggest which specialist should take the first piece.',
  Lola: 'I would start from the feeling the audience should leave with, then sketch two contrasting directions so you can react to something concrete instead of a blank page.',
  Felix: 'I would compare the same days last week, split the funnel by acquisition source, and check which step changed most. I have no live analytics connected here.',
  Stella: 'I would pick one audience, one promise, and one action you want them to take. We could test two hooks against that same goal.',
}

function reply({ agent, messages }: RunInput) {
  const request = messages.findLast(message => message.role === 'user') ?? messages.at(-1)
  const words = (request?.text ?? '').trim().split(/\s+/)
  const topic = words.slice(0, 16).join(' ').slice(0, 160) + (words.length > 16 ? '…' : '')
  const approach = (agent && approaches[agent.name])
    ?? 'I would write down the goal, list what is still unknown, and answer the question that blocks the rest first.'
  const next = messages.length > 1
    ? 'I have the earlier messages in this thread, so tell me what has changed.'
    : 'What would a good result look like to you?'
  return `On “${topic}”: ${approach}\n\n${next}\n\n(Simulated reply. No model ran and nothing was changed.)`
}
