export const providers = ['codex', 'claude', 'google'] as const
export type ProviderId = typeof providers[number]
export type Accounts = Record<ProviderId, 'connected' | 'missing' | 'signed-out' | 'unsupported' | 'disabled'>
export const liveModels = { codex: 'Codex · ChatGPT', claude: 'Claude Code', google: 'Google · Antigravity' } as const
export type Model = 'Claude · Opus' | 'Claude · Sonnet' | 'Codex · GPT' | typeof liveModels[ProviderId]
export const models: Model[] = ['Claude · Opus', 'Claude · Sonnet', 'Codex · GPT', ...Object.values(liveModels)]
export const providerFor = (model: Model) => providers.find(id => liveModels[id] === model)
export type TurnResult = { error?: string; model?: string; inputTokens?: number; outputTokens?: number }
export type AgentSkill = { id: string; text: string }
export type Profile = {
  instructions: string
  skills: AgentSkill[]
  automations: string[]
  folder: string
  version: string
  error?: string
}
export type Agent = { id: string; name: string; role: string; avatar: string; profile?: Profile }
export type Thread = { id: string; title: string; kind: 'dm' | 'chat' | 'project'; agentId: string | null; model: Model; sourceMessageId?: string; brief?: string; sourceIds?: string[] }
export type Message = { result?: TurnResult; id: string; threadId: string; role: 'user' | 'assistant'; text: string; createdAt: number; model: Model; status: 'queued' | 'running' | 'completed' | 'canceled' | 'unknown' }
export type Snapshot = { revision: number; agents: Agent[]; threads: Thread[]; messages: Message[]; drafts: Record<string,string> }
export type Command = { id: string } & (
  | { type: 'recover' }
  | { type: 'send'; confirmedPrompt?: string; threadId: string; text: string; model: Model }
  | { type: 'create'; title: string; model: Model }
  | { type: 'promote'; sourceMessageId: string; title: string; brief?: string; sourceIds?: string[] }
  | { type: 'profile'; agentId: string; version: string; name: string; role: string; avatar: string; instructions: string; skills: AgentSkill[] }
  | { type: 'cancel'; messageId: string }
  | { type: 'draft'; threadId: string; text: string }
  | { type: 'avatar'; agentId: string; avatar: string }
)
export type Receipt = { threadId?: string; messageId?: string }

export function livePrompt(model: Model, text: string, agent: Agent | undefined, thread: Thread | undefined, messages: Message[]) {
  const seed = thread?.brief ? messages.find(item => item.threadId === thread.id)?.id : undefined
  const previous = messages.filter(m => m.threadId === thread?.id && m.model === model && m.status === 'completed')
    .filter(m => m.id !== seed)
    .slice(-12).map(m => (m.role === 'assistant' ? 'Assistant' : 'User') + ': ' + m.text)
  while (previous.join('\n').length > 24000) previous.shift()
  return [
    agent && [agent.name + ' — ' + agent.role, agent.profile?.instructions,
      ...agent.profile?.skills.map(skill => skill.text) ?? []].join('\n\n'),
    thread?.brief && 'Project brief\n' + thread.brief,
    previous.length ? 'Previous conversation\n' + previous.join('\n\n') : '',
    'Current request\n' + text.trim(),
  ].filter(Boolean).join('\n\n')
}
