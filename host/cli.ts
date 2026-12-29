import { validModelId } from '../contracts/index.ts'
import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

export type CliProvider = 'codex' | 'claude' | 'google'
export type AccountState = 'connected' | 'missing' | 'signed-out' | 'unsupported'
export type ChatResult = {
  text: string
  model?: string // Observed, never the requested one.
  inputTokens?: number // Includes both cache counts.
  cachedInputTokens?: number
  cacheWriteTokens?: number
  outputTokens?: number
  apiUsd?: number // The CLI's estimate at API prices, not a charge.
}

const STATUS_MS = 15_000
const CHAT_MS = 10 * 60_000
const KILL_MS = 2_000
const MAX_OUTPUT = 16 * 1024 * 1024

const commands = { codex: 'codex', claude: 'claude', google: 'agy' }

// The status check and the turn must read the same store: the turn ignores the user's config, the check cannot.
const codexStore = ['-c', 'cli_auth_credentials_store="file"']
// Codex has no single "no tools" switch. An unknown name makes a future CLI exit instead of running with more.
const codexOff = [
  'shell_tool', 'shell_snapshot', 'code_mode_host', 'view_image', 'image_generation', 'sleep_tool', 'goals', 'multi_agent',
  'apps', 'plugins', 'remote_plugin', 'tool_suggest', 'skill_mcp_dependency_install', 'workspace_dependencies', 'hooks',
  'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser', 'daemon_auto_start',
]
const chatArgs = {
  google: [
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--no-server', '--sandbox',
    '--mode', 'plan', '--disable-slash-commands', '--settings', JSON.stringify({ permissions: {
      deny: ['read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)', 'command(*)', 'mcp(*)'],
    } }),
  ],
  codex: [
    'exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
    '--sandbox', 'read-only', '--web-search', 'disabled', '--no-subagents', '--no-read-memories',
    ...codexOff.flatMap(name => ['--disable', name]),
    '-c', 'project_doc_max_bytes=0', '-c', 'skills.include_instructions=false', ...codexStore, '-',
  ],
  // Not --bare: it ignores the subscription login and accepts only API keys.
  claude: [
    '--print', '--output-format', 'json', '--no-session-persistence', '--restricted', '--safe-mode', '--strict-mcp-config',
    '--tools', '', '--disable-slash-commands', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--no-chrome',
  ],
}

// --model alone still lets Claude Code answer with another model when one is refused, flagged or old.
const claudePinned = {
  CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: '1',
  CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1',
  CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP: '1',
}

export function executable(provider: CliProvider): string | undefined {
  const home = homedir()
  return [join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.local/share/glyph-os/bin')]
    .map(directory => join(directory, commands[provider]))
    .find(path => {
      try {
        accessSync(path, constants.X_OK)
        return true
      } catch {
        return false
      }
    })
}

// An allowlist, so API keys, tokens, base URLs and cloud provider switches never reach a CLI.
function environment() {
  const env: NodeJS.ProcessEnv = {
    PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    DISABLE_AUTOUPDATER: '1',
  }
  for (const name of ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL']) {
    if (process.env[name]) env[name] = process.env[name]
  }
  return env
}

const imageName = (index: number) => `image-${index + 1}.jpg`

async function run(file: string, args: string[], timeout: number, caller?: AbortSignal, input = '', extra: NodeJS.ProcessEnv = {}, images: Buffer[] = []) {
  const expired = AbortSignal.timeout(timeout)
  const signal = caller ? AbortSignal.any([caller, expired]) : expired
  signal.throwIfAborted()
  const cwd = await mkdtemp(join(tmpdir(), 'glyph-cli-'))
  try {
    for (const [index, image] of images.entries()) await writeFile(join(cwd, imageName(index)), image, { mode: 0o600, flag: 'wx', signal })
    return await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      // Its own process group, so stopping also reaches helpers the CLI started.
      const child = spawn(file, args, { cwd, env: { ...environment(), ...extra }, detached: true })
      const guard = input && child.pid ? spawn(process.execPath,
        [fileURLToPath(new URL('./guard.ts', import.meta.url)), String(child.pid)],
        { cwd, env: environment(), detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }) : undefined
      const output = { stdout: '', stderr: '' }
      let failure: unknown
      let force: NodeJS.Timeout | undefined
      const kill = (name: NodeJS.Signals) => {
        try {
          if (child.pid) process.kill(-child.pid, name)
        } catch {
          // The group has already exited.
        }
      }
      const stop = (reason: unknown) => {
        if (force) return
        failure = reason
        kill('SIGTERM')
        force = setTimeout(() => {
          kill('SIGKILL')
          child.stdout.destroy()
          child.stderr.destroy()
        }, KILL_MS)
      }
      guard?.on('error', stop)
      guard?.on('exit', () => {
        if (child.exitCode === null && !child.signalCode) stop(new Error('CLI supervisor stopped'))
      })
      const abort = () => stop(signal.reason)
      for (const name of ['stdout', 'stderr'] as const) {
        child[name].setEncoding('utf8').on('data', (chunk: string) => {
          output[name] += chunk
          if (output[name].length > MAX_OUTPUT) stop(new Error('The CLI returned too much output'))
        })
      }
      child.on('error', error => { failure ??= error })
      child.on('close', code => {
        clearTimeout(force)
        signal.removeEventListener('abort', abort)
        kill('SIGKILL')
        guard?.kill()
        if (failure) reject(failure)
        else resolve({ code, ...output })
      })
      signal.addEventListener('abort', abort, { once: true })
      // Aborted while the directory was being created: the listener would never fire.
      if (signal.aborted) abort()
      child.stdin.on('error', () => {}) // The CLI may exit before reading its input.
      if (guard) guard.once('message', () => { if (!signal.aborted) child.stdin.end(input) })
      else child.stdin.end(input)
    })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

async function account(provider: CliProvider, file: string | undefined, signal?: AbortSignal): Promise<AccountState> {
  if (!file) return 'missing'
  if (provider === 'google') {
    const { code } = await run(file, ['login', '--status'], STATUS_MS, signal)
    if (code === 1) return 'signed-out'
    if (code !== 0 || existsSync(join(homedir(), '.gemini/config/hooks.json'))) return 'unsupported'
    // Google documents that usage is unavailable in API-key mode. It doesn't identify the plan.
    const quota = await run(file, ['usage', '--json'], STATUS_MS, signal)
    const report = parse(quota.stdout)
    return quota.code === 0 && report && typeof report === 'object' && !report.error && Object.keys(report).length
      ? 'connected' : 'unsupported'
  }
  if (provider === 'codex') {
    const { code, stdout, stderr } = await run(file, ['login', 'status', ...codexStore], STATUS_MS, signal)
    const status = `${stdout}\n${stderr}`
    if (code === 0 && /^Logged in using ChatGPT\s*$/m.test(status)) return 'connected'
    return /^Not logged in\s*$/m.test(status) ? 'signed-out' : 'unsupported'
  }
  const { code, stdout } = await run(file, ['auth', 'status', '--json'], STATUS_MS, signal)
  const status = parse(stdout)
  if (status?.loggedIn === false) return 'signed-out'
  return code === 0 && status?.loggedIn === true && status.authMethod === 'claude.ai'
    && status.apiProvider === 'firstParty' && status.subscriptionType ? 'connected' : 'unsupported'
}

export async function checkAccount(provider: CliProvider): Promise<AccountState> {
  return account(provider, executable(provider))
}

export async function runChat(provider: CliProvider, prompt: string, signal: AbortSignal, modelId?: string, images: Buffer[] = [], webSearch = false): Promise<ChatResult> {
  if (images.length && provider === 'google') throw new Error('Only Codex and Claude accept images')
  if (webSearch && provider !== 'codex') throw new Error('Only Codex can search the web')
  if (modelId !== undefined && !validModelId(modelId)) throw new Error('Invalid model identifier')
  signal.throwIfAborted()
  const file = executable(provider)
  const state = await account(provider, file, signal)
  if (!file || state !== 'connected') {
    throw new Error(`${provider} subscription is not available: ${state}`)
  }
  const base = webSearch ? chatArgs.codex.map((arg, index) => chatArgs.codex[index - 1] === '--web-search' ? 'live' : arg) : chatArgs[provider]
  const args = modelId ? [...base, '--model', modelId] : base
  if (provider === 'google') {
    const input = JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n'
    const { code, stdout } = await run(file, args, CHAT_MS, signal, input)
    const events = stdout.trim().split('\n').map(parse)
    const result = events.findLast(event => event?.event === 'result')?.result
    if (code !== 0 || result?.status !== 'SUCCESS' || typeof result.response !== 'string' || !result.response.trim()) {
      throw new Error('Google did not complete the reply')
    }
    const { usage } = result
    const cached = count(usage?.cache_read_tokens)
    // Like Claude, Google reports cached input separately. Its init event only echoes the requested model.
    return known({
      text: result.response,
      inputTokens: total(usage?.input_tokens, cached),
      cachedInputTokens: cached,
      outputTokens: count(usage?.output_tokens),
    })
  }
  if (provider === 'claude' && images.length) {
    // Only stream input carries pictures, and it needs stream output. They travel over stdin and never touch the disk.
    const streamed = args.map((arg, index) => args[index - 1] === '--output-format' ? 'stream-json' : arg)
    const content = [{ type: 'text', text: prompt }, ...images.map(image =>
      ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image.toString('base64') } }))]
    const { code, stdout } = await run(file, [streamed[0], '--input-format', 'stream-json', '--verbose', ...streamed.slice(1)], CHAT_MS, signal,
      JSON.stringify({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }) + '\n', modelId ? claudePinned : {})
    return claudeResult(code, stdout.split('\n').findLast(line => parse(line)?.type === 'result') ?? '')
  }
  // `--image` takes several values. One `=` each keeps it from taking the `-` that reads the prompt from stdin.
  const attached = images.map((_, index) => `--image=${imageName(index)}`)
  const { code, stdout } = await run(file, attached.length ? [args[0], ...attached, ...args.slice(1)] : args,
    CHAT_MS, signal, prompt, provider === 'claude' && modelId ? claudePinned : {}, images)
  return provider === 'codex' ? codexResult(code, stdout, webSearch) : claudeResult(code, stdout)
}

function codexResult(code: number | null, stdout: string, webSearch: boolean): ChatResult {
  const events = stdout.split('\n').filter(line => line.trim()).map(parse)
  const failed = events.find(event => event?.type === 'turn.failed')
  if (failed) throw failure('Codex', failed.error?.message)
  const items = events.filter(event => event?.item).map(event => event.item)
  const allowed = ['agent_message', 'reasoning', 'todo_list', 'error', ...(webSearch ? ['web_search'] : [])]
  const tool = items.find(item => !allowed.includes(item.type))
  if (tool) throw new Error(`Codex used a tool in a chat-only turn: ${tool.type}`)
  const text = items.findLast(item => item.type === 'agent_message')?.text
  const done = events.findLast(event => event?.type === 'turn.completed')
  if (code !== 0 || !done || typeof text !== 'string') {
    throw failure('Codex', events.findLast(event => event?.type === 'error')?.message)
  }
  // Codex names the serving model only when the service reroutes the turn.
  const rerouted = items.filter(item => item.type === 'error')
    .map(item => /^model rerouted: \S+ -> (\S+) \(/.exec(item.message)?.[1]).findLast(Boolean)
  return known({
    text,
    model: rerouted,
    inputTokens: count(done.usage?.input_tokens),
    cachedInputTokens: count(done.usage?.cached_input_tokens),
    cacheWriteTokens: count(done.usage?.cache_write_input_tokens),
    outputTokens: count(done.usage?.output_tokens),
  })
}

function claudeResult(code: number | null, stdout: string): ChatResult {
  const result = parse(stdout)
  // A failed sign-in or usage limit still has subtype "success".
  if (code !== 0 || result?.type !== 'result' || result.is_error !== false || typeof result.result !== 'string') {
    throw failure('Claude', result?.result)
  }
  const { usage } = result
  const models = Object.keys(result.modelUsage ?? {})
  const cached = count(usage?.cache_read_input_tokens)
  const written = count(usage?.cache_creation_input_tokens)
  return known({
    text: result.result,
    model: models.length === 1 ? models[0] : undefined,
    // Claude reports cached input separately. Codex already includes it.
    inputTokens: total(usage?.input_tokens, cached, written),
    cachedInputTokens: cached,
    cacheWriteTokens: written,
    outputTokens: count(usage?.output_tokens),
    apiUsd: count(result.total_cost_usd),
  })
}

function parse(text: string): any {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const count = (value: unknown) => typeof value === 'number' ? value : undefined
const total = (input: unknown, ...cache: (number | undefined)[]) =>
  typeof input === 'number' ? cache.reduce<number>((sum, value) => sum + (value ?? 0), input) : undefined
const known = (result: ChatResult) =>
  Object.fromEntries(Object.entries(result).filter(([, value]) => value !== undefined)) as ChatResult
const failure = (name: string, detail: unknown) =>
  new Error(typeof detail === 'string' && detail ? `${name}: ${detail.slice(0, 500)}` : `${name} did not complete the reply`)
