import { join } from 'node:path'
import { homedir } from 'node:os'
import { providerFor } from '../contracts/index.ts'
import { runChat } from './cli.ts'
import { FakeProvider, type Evidence, type Provider, type RunInput } from './provider.ts'

export const personal = (directory: string) =>
  directory === join(homedir(), 'Library', 'Application Support', 'local.glyph.os')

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
    void runChat(provider, input.prompt, turn.controller.signal).then(({ text, ...result }) => {
      turn.evidence = { state: 'completed', text, result }
    }, () => {
      turn.evidence = { state: 'failed', error: 'No reply received. Check the account and usage limits in Connections. This request won’t be retried.' }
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
