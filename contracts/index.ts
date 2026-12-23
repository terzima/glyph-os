export type Model = 'Claude · Opus' | 'Claude · Sonnet' | 'Codex · GPT'
export const models: Model[] = ['Claude · Opus', 'Claude · Sonnet', 'Codex · GPT']
export type Agent = { id: string; name: string; role: string; avatar: string }
export type Thread = { id: string; title: string; kind: 'dm' | 'chat' | 'project'; agentId: string | null; model: Model; sourceMessageId?: string }
export type Message = { id: string; threadId: string; role: 'user' | 'assistant'; text: string; createdAt: number; model: Model; status: 'queued' | 'running' | 'completed' | 'canceled' | 'unknown' }
export type Snapshot = { revision: number; agents: Agent[]; threads: Thread[]; messages: Message[]; drafts: Record<string,string> }
export type Command = { id: string } & (
  | { type: 'send'; threadId: string; text: string; model: Model }
  | { type: 'create'; title: string; model: Model }
  | { type: 'promote'; sourceMessageId: string; title: string }
  | { type: 'cancel'; messageId: string }
  | { type: 'draft'; threadId: string; text: string }
  | { type: 'avatar'; agentId: string; avatar: string }
)
export type Receipt = { threadId?: string; messageId?: string }
