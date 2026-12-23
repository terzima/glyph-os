import { join } from 'node:path'
import { homedir } from 'node:os'
import { modelId, providerFor, type TurnResult } from '../contracts/index.ts'
import { runChat } from './cli.ts'
import { FakeProvider, type Evidence, type Provider, type RunInput } from './provider.ts'

export const personal = (directory: string) =>
  directory === join(homedir(), 'Library', 'Application Support', 'local.glyph.os')

// Standard text API rates per million, 2026-12-23. Store the estimate with the reply.
const rates = new Map<string, number[]>([
  ['gpt-6.3-astra', [8, 0.40, 40]],
  ['gpt-6.2-sol', [2, 0.10, 10]],
  ['gpt-6.1-terra', [1, 0.05, 5]],
  ['gpt-6-luna', [0.10, 0.01, 0.50]],
])

function codexEstimate(requested: string | undefined, result: TurnResult) {
  const rate = rates.get(result.model ?? requested ?? '')
  const { inputTokens: input, cachedInputTokens: cached, outputTokens: output } = result
  if (!rate || input == null || cached == null || output == null || cached > input || result.cacheWriteTokens) return
  const long = input > 272000
  return (((input - cached) * rate[0] + cached * rate[1]) * (long ? 2 : 1) + output * rate[2] * (long ? 1.5 : 1)) / 1e6
}

export class Runtime implements Provider {
  private demo: FakeProvider
  private enabled: boolean
  private turns = new Map<string, { controller: AbortController; evidence: Evidence }>()

  constructor(directory: string) {
    this.demo = new FakeProvider(join(directory, 'fake-provider.sqlite'))
    this.enabled = personal(directory)
  }

  launch(id: string, input: RunInput) {
    const provider = providerFor(input.model)
    if (!provider) return this.demo.launch(id, input)
    const turn = { controller: new AbortController(), evidence: { state: 'running', text: '' } as Evidence }
    this.turns.set(id, turn)
    if (!this.enabled || !input.prompt) {
      turn.evidence = { state: 'failed', error: 'Live chat requires the installed Mac app and a confirmed request.' }
      return
    }
    void runChat(provider, input.prompt, turn.controller.signal, modelId(input.model)).then(({ text, ...result }) => {
      if (provider === 'codex' && result.apiUsd == null) result.apiUsd = codexEstimate(modelId(input.model), result)
      turn.evidence = { state: 'completed', text, result }
    }, () => {
      turn.evidence = { state: 'failed', error: 'No reply received. Check the selected model, account and usage limits. This request won’t be retried.' }
    })
  }

  lookup(id: string) {
    const turn = this.turns.get(id)
    if (!turn) return this.demo.lookup(id)
    if (turn.evidence.state !== 'running') this.turns.delete(id)
    return turn.evidence
  }

  cancel(id: string) {
    this.turns.get(id)?.controller.abort()
    this.turns.delete(id)
    this.demo.cancel(id)
  }

  close() {
    for (const turn of this.turns.values()) turn.controller.abort()
    this.demo.close()
  }
}
