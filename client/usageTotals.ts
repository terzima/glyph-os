import { modelId, providerFor, viaPaseo, type Message, type Model, type ProviderId } from '../contracts'

/** Without a reported total, `value` is the part that is known, so it is only a lower bound. */
type Figure = { value?: number; exact: boolean }
type Figures = Record<'input' | 'cached' | 'output' | 'tokens' | 'api', Figure>
/** `known` counts runs with a complete figure. `sum` is a lower bound unless every run is known. */
export type Meter = { sum: number; known: number; some: boolean }
export type Usage = Record<keyof Figures, Meter> & {
  runs: number; failed: number; stopped: number; unconfirmed: number
  specialists: number; specialistsFailed: number; lastAt: number
}
export type TaskUsage = { threadId: string; usage: Usage }
export type ModelUsage = { key: string; label: string; detail: string; usage: Usage; tasks: TaskUsage[] }
export type UsageReport = { total: Usage; direct: Usage; paseo: Usage; running: number; tasks: TaskUsage[]; models: ModelUsage[] }

type Outcome = 'ok' | 'failed' | 'stopped' | 'unconfirmed'
type Run = { key: string; label: string; detail: string; runs: number; outcome: Outcome; figures: Figures }
type Reported = { input?: number; cached?: number; output?: number; api?: number }

const names: Record<ProviderId, string> = { codex: 'Codex', claude: 'Claude', google: 'Google' }

const emptyMeter = (): Meter => ({ sum: 0, known: 0, some: false })
export const emptyUsage = (): Usage => ({
  input: emptyMeter(), cached: emptyMeter(), output: emptyMeter(), tokens: emptyMeter(), api: emptyMeter(),
  runs: 0, failed: 0, stopped: 0, unconfirmed: 0, specialists: 0, specialistsFailed: 0, lastAt: 0,
})

function figure(reported?: number, floor?: number): Figure {
  return reported != null ? { value: reported, exact: true } : { value: floor, exact: false }
}

function sumKnown(values: (number | undefined)[]) {
  const known = values.filter(value => value != null)
  return known.length ? known.reduce((a, b) => a + b, 0) : undefined
}

function figures(total: Reported, floor: Reported = {}): Figures {
  // The host includes cached tokens in input, so a cached count alone still bounds the input.
  const bounds = [total.cached, floor.input].filter(value => value != null)
  const input = figure(total.input, bounds.length ? Math.max(...bounds) : undefined)
  const output = figure(total.output, floor.output)
  return {
    input, output, cached: figure(total.cached), api: figure(total.api, floor.api),
    tokens: { value: sumKnown([input.value, output.value]), exact: input.exact && output.exact },
  }
}

function add(usage: Usage, run: Pick<Run, 'runs' | 'outcome' | 'figures'>, at: number) {
  usage.runs += run.runs
  if (run.outcome !== 'ok') usage[run.outcome] += 1
  usage.lastAt = Math.max(usage.lastAt, at)
  for (const key of ['input', 'cached', 'output', 'tokens', 'api'] as const) {
    const { value, exact } = run.figures[key]
    if (value != null) {
      usage[key].sum += value
      usage[key].some = true
    }
    if (exact) usage[key].known += run.runs
  }
}

function identify(model: Model, observed?: string) {
  const provider = providerFor(model)!
  const engine = viaPaseo(model) ? 'Paseo' : 'Direct'
  const label = observed ?? modelId(model) ?? `${names[provider]} default`
  return {
    key: [engine, provider, label, observed ? 'reported' : 'requested'].join('/'), label,
    detail: `${names[provider]} · ${engine}${observed ? '' : ' · as requested'}`,
  }
}

function outcomeOf(message: Message): Outcome {
  if (message.status === 'unknown') return 'unconfirmed'
  if (message.result?.error) return 'failed'
  return message.status === 'canceled' ? 'stopped' : 'ok'
}

/** One reply's own total. The host has already added specialists to it, so they are never added again. */
function replyFigures({ result }: Message) {
  const jobs = result?.delegations ?? []
  return figures({ input: result?.inputTokens, cached: result?.cachedInputTokens, output: result?.outputTokens, api: result?.apiUsd }, {
    input: sumKnown(jobs.map(job => job.inputTokens)), output: sumKnown(jobs.map(job => job.outputTokens)), api: sumKnown(jobs.map(job => job.apiUsd)),
  })
}

/** Splits a reply between the models that worked on it. A share that can't be separated stays unknown. */
function runsOf(message: Message): Run[] {
  const { result } = message
  const outcome = outcomeOf(message)
  const lead = identify(message.model, result?.model)
  const { advice } = result ?? {}
  if (advice && providerFor(advice.model)) {
    // Advice is stored without its own usage.
    const peer = identify(advice.model)
    const shared = advice.model === message.model ? lead
      : { key: `${lead.key}+${peer.key}`, label: `${lead.label} + ${peer.label}`, detail: `Combined usage with ${advice.name}` }
    return [{ ...shared, runs: 2, outcome, figures: replyFigures(message) }]
  }
  const jobs = (result?.delegations ?? []).filter(job => providerFor(job.model))
  if (!jobs.length) return [{ ...lead, runs: 1, outcome, figures: replyFigures(message) }]
  const rest = (total: number | undefined, parts: (number | undefined)[]) => {
    if (total == null || parts.some(part => part == null)) return undefined
    const left = total - sumKnown(parts)!
    return left > -1e-9 ? Math.max(0, left) : undefined
  }
  return [
    { ...lead, runs: 1, outcome, figures: figures({
      cached: rest(result!.cachedInputTokens, jobs.map(job => job.cachedInputTokens)),
      input: rest(result!.inputTokens, jobs.map(job => job.inputTokens)),
      output: rest(result!.outputTokens, jobs.map(job => job.outputTokens)),
      api: rest(result!.apiUsd, jobs.map(job => job.apiUsd)),
    }) },
    ...jobs.map((job): Run => ({
      ...identify(job.model), runs: 1, outcome: job.error != null ? 'failed' : job.text != null ? 'ok' : 'unconfirmed',
      figures: figures({ cached: job.cachedInputTokens, input: job.inputTokens, output: job.outputTokens, api: job.apiUsd }),
    })),
  ]
}

const heaviest = (a: { usage: Usage }, b: { usage: Usage }) => b.usage.tokens.sum - a.usage.tokens.sum || b.usage.lastAt - a.usage.lastAt

/** Totals for settled live replies. Simulated replies are left out and running ones are only counted. */
export function reportUsage(messages: Message[], since = 0): UsageReport {
  const total = emptyUsage(), direct = emptyUsage(), paseo = emptyUsage()
  const tasks = new Map<string, Usage>()
  const models = new Map<string, Omit<ModelUsage, 'tasks'> & { tasks: Map<string, Usage> }>()
  let running = 0
  const within = (map: Map<string, Usage>, id: string) => {
    if (!map.has(id)) map.set(id, emptyUsage())
    return map.get(id)!
  }
  for (const message of messages) {
    if (message.role !== 'assistant' || !providerFor(message.model) || message.createdAt < since) continue
    if (message.status === 'queued' || message.status === 'running') {
      running++
      continue
    }
    const { threadId, createdAt, result } = message
    const reply = { runs: 1, outcome: outcomeOf(message), figures: replyFigures(message) }
    const jobs = result?.delegations ?? []
    for (const usage of [total, viaPaseo(message.model) ? paseo : direct, within(tasks, threadId)]) {
      add(usage, reply, createdAt)
      usage.specialists += jobs.length + (result?.advice ? 1 : 0)
      usage.specialistsFailed += jobs.filter(job => job.error != null).length
    }
    for (const run of runsOf(message)) {
      let model = models.get(run.key)
      if (!model) models.set(run.key, model = { key: run.key, label: run.label, detail: run.detail, usage: emptyUsage(), tasks: new Map() })
      add(model.usage, run, createdAt)
      add(within(model.tasks, threadId), run, createdAt)
    }
  }
  const list = (map: Map<string, Usage>) => [...map].map(([threadId, usage]) => ({ threadId, usage })).sort(heaviest)
  return { total, direct, paseo, running, tasks: list(tasks), models: [...models.values()].map(model => ({ ...model, tasks: list(model.tasks) })).sort(heaviest) }
}

export const isComplete = (usage: Usage, meter: Meter) => meter.known === usage.runs

function money(value: number) {
  return '$' + value.toFixed(value < 1 ? 4 : 2)
}

function compact(value: number) {
  if (value >= 999_500) return (value / 1e6).toFixed(1) + 'M'
  return value >= 10_000 ? Math.round(value / 1000) + 'k' : value.toLocaleString()
}

export function tokenText(usage: Usage, short = false) {
  const { tokens } = usage
  if (!tokens.some) return 'Tokens unknown'
  return (isComplete(usage, tokens) ? '' : 'At least ') + (short ? compact(tokens.sum) : tokens.sum.toLocaleString()) + ' tokens'
}

export function costText(usage: Usage) {
  if (!usage.api.some) return 'Cost unknown'
  if (!isComplete(usage, usage.api)) return 'At least ' + money(usage.api.sum)
  return usage.api.sum > 0 && usage.api.sum < 0.0001 ? 'Under $0.0001' : '~' + money(usage.api.sum)
}
