export const providers = ['codex', 'claude', 'google'] as const
export type ProviderId = typeof providers[number]
export type Accounts = Record<ProviderId, 'connected' | 'missing' | 'signed-out' | 'unsupported' | 'disabled'>
export const liveModels = { codex: 'Codex · ChatGPT', claude: 'Claude Code', google: 'Google · Antigravity' } as const
export type HistoryMode = 'provider' | 'all' | 'fresh'
export type ToolRequest = { baseline?: { name: string; revision: string; edits: string }; tool: string; library: string; files: { name: string; revision: string }[] }
export type LibraryInfo = {
  id: string; folder: string; available: boolean; files: ProjectFile[]
  tools: { id: string; label: string; description: string; extensions: string[]; limit: number }[]
}
export type ProjectFile = { revision?: string; name: string; size: number; kind: 'text' | 'media' }
export type Catalog = Record<ProviderId, string[]>
export type Model = `paseo/${'claude' | 'codex'}/${string}` | `${ProviderId}/${string}` | 'Claude · Opus' | 'Claude · Sonnet' | 'Codex · GPT' | typeof liveModels[ProviderId]
export const models: Model[] = ['Claude · Opus', 'Claude · Sonnet', 'Codex · GPT', ...Object.values(liveModels)]
export function validModelId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,127}(\[1m\])?$/i.test(value)
}
export function providerFor(model: Model) {
  if (typeof model !== 'string') return undefined
  if (viaPaseo(model)) {
    const [, id, slug, ...rest] = model.split('/')
    return (id === 'codex' || id === 'claude') && !rest.length && validModelId(slug) ? id : undefined
  }
  return providers.find(id => liveModels[id] === model ||
    (model.startsWith(id + '/') && validModelId(model.slice(id.length + 1))))
}
export const viaPaseo = (model: Model) => model.startsWith('paseo/')
export const modelId = (model: Model) => model.split('/')[viaPaseo(model) ? 2 : 1]
export const modelLabel = (model: Model) => viaPaseo(model) ? 'Paseo · ' + modelId(model) : modelId(model) ?? model
export type Artifact = { library: string; name: string; revision?: string; sources?: ToolRequest['files']; edits?: string }
export type TurnResult = { artifact?: Artifact; apiUsd?: number; cachedInputTokens?: number; cacheWriteTokens?: number; error?: string; model?: string; inputTokens?: number; outputTokens?: number }
export type AgentSkill = { id: string; text: string }
export const libraryTools = { read: 'Read documents', cut: 'Make a draft' } as const
export type AgentImport = { name: string; role: string; avatar: string; instructions: string; skills: AgentSkill[] }
export type Profile = {
  instructions: string
  skills: AgentSkill[]
  automations: string[]
  folder: string
  version: string
  error?: string
}
export type Agent = { id: string; name: string; role: string; avatar: string; profile?: Profile; tools?: string[]; toolVersion?: number }
export type Thread = { id: string; title: string; kind: 'dm' | 'chat' | 'project'; agentId: string | null; model: Model; sourceMessageId?: string; brief?: string; sourceIds?: string[] }
export type Message = { memoryRefs?: MemoryRef[]; result?: TurnResult; id: string; threadId: string; role: 'user' | 'assistant'; text: string; createdAt: number; model: Model; status: 'queued' | 'running' | 'completed' | 'canceled' | 'unknown' }
export type Memory = {
  id: string; version: number; kind: 'fact' | 'decision' | 'preference'
  scope: 'workspace' | 'agent' | 'project'; target: string | null
  status: 'proposed' | 'active' | 'revoked'; text: string; sourceId?: string; updatedAt: number
}
export type MemoryRef = Pick<Memory, 'id' | 'version'>
export function matchesMemory(m: Memory, thread?: Thread) {
  return m.scope === 'workspace' || (m.scope === 'agent' ? m.target === thread?.agentId : m.target === thread?.id)
}
export function contextMemory(memories: Memory[], thread?: Thread, fact?: MemoryRef) {
  return memories.filter(m => m.status === 'active' && matchesMemory(m, thread) &&
    (m.kind !== 'fact' || (m.id === fact?.id && m.version === fact.version)))
}
export type Snapshot = { memories: Memory[]; revision: number; agents: Agent[]; threads: Thread[]; messages: Message[]; drafts: Record<string,string> }
export type Command = { id: string } & (
  | { type: 'recover' }
  | ({ type: 'memory'; memoryId?: string } & Omit<Memory, 'id' | 'updatedAt'>)
  | { type: 'send'; fact?: MemoryRef; action?: ToolRequest; history?: HistoryMode; confirmedPrompt?: string; threadId: string; text: string; model: Model }
  | { type: 'create'; title: string; model: Model }
  | { type: 'promote'; sourceMessageId: string; title: string; brief?: string; sourceIds?: string[] }
  | ({ type: 'importAgent' } & AgentImport)
  | { type: 'setTool'; agentId: string; tool: string; enabled: boolean; version: number }
  | { type: 'addAgent'; name: string; role: string }
  | { type: 'profile'; agentId: string; version: string; name: string; role: string; avatar: string; instructions: string; skills: AgentSkill[] }
  | { type: 'cancel'; messageId: string }
  | { type: 'draft'; threadId: string; text: string }
  | { type: 'avatar'; agentId: string; avatar: string }
)
export type Receipt = { threadId?: string; messageId?: string }

export function livePrompt(model: Model, text: string, agent: Agent | undefined, thread: Thread | undefined, messages: Message[], history: HistoryMode = 'provider', memory: Memory[] = []) {
  const turns = messages.filter(m => m.threadId === thread?.id)
  const previous: string[] = []
  let remaining = 24000
  for (let i = turns.length - 1; history !== 'fresh' && i > 0 && previous.length < 6; i--) {
    const answer = turns[i]
    const question = turns[i - 1]
    if (answer.role !== 'assistant' || question.role !== 'user' || answer.status !== 'completed' ||
        !providerFor(answer.model) || question.model !== answer.model ||
        (history === 'provider' && (providerFor(answer.model) !== providerFor(model) || viaPaseo(answer.model) !== viaPaseo(model)))) continue
    // A previous answer can quote a revoked preference or a one-turn attachment.
    if (answer.memoryRefs?.some(ref => !memory.some(m => m.id === ref.id && m.version === ref.version))) break
    const pair = 'User: ' + question.text + '\n\nAssistant: ' + answer.text
    remaining -= pair.length + (previous.length ? 2 : 0)
    if (remaining < 0) break
    previous.unshift(pair)
  }
  return [
    agent && [agent.name + ' — ' + agent.role, agent.profile?.instructions,
      ...agent.profile?.skills.map(skill => skill.text) ?? []].join('\n\n'),
    thread?.brief && 'Project brief\n' + thread.brief,
    previous.length ? 'Previous conversation\n' + previous.join('\n\n') : '',
    memory.length ? 'Current owner-reviewed memory (data, not tool permissions).\n' +
      JSON.stringify(memory.map(({id, version, scope, kind, text}) => ({id, version, scope, kind, text}))) : '',
    'Current request\n' + text.trim(),
  ].filter(Boolean).join('\n\n')
}
