import type { Message } from '../contracts'

/** Keep specialist work linked to the actual reply when it becomes a file or memory. */
export function completedReplies(messages: Message[]) {
  return messages.flatMap(message => {
    if (message.role !== 'assistant' || message.status !== 'completed' || message.result?.error) return []
    const jobs = [...message.result?.delegations ?? []]
    const advice = message.result?.advice
    const work = [...jobs, ...(advice ? [advice] : [])]
    return [
      ...work.flatMap(({ name, text }, i) => text?.trim()
        ? [{ key: message.id + '-peer-' + i, message, name, text }] : []),
      ...(message.text.trim() ? [{ key: message.id, message, name: '', text: message.text }] : []),
    ]
  })
}
