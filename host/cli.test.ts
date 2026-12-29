import { spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { checkAccount, executable, runChat } from './cli.ts'

type Reply = { code?: number; stdout?: string; stderr?: string; hang?: boolean }
const signal = new AbortController().signal
const lines = (...events: object[]) => events.map(event => JSON.stringify(event)).join('\n')

const signedIn = {
  codex: { stderr: 'Logged in using ChatGPT\n' },
  claude: { stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' }) },
}
const codexReply = lines(
  { type: 'thread.started', thread_id: 't' }, { type: 'turn.started' },
  { type: 'item.completed', item: { type: 'reasoning', text: 'hm' } },
  { type: 'item.completed', item: { type: 'agent_message', text: 'Hello' } },
  { type: 'turn.completed', usage: { input_tokens: 20, cached_input_tokens: 5, cache_write_input_tokens: 4, output_tokens: 3 } },
)
const claudeReply = {
  type: 'result', subtype: 'success', is_error: false, result: 'Hello',
  usage: { input_tokens: 2, cache_read_input_tokens: 10, cache_creation_input_tokens: 5, output_tokens: 3 },
  modelUsage: { 'claude-test': {} }, total_cost_usd: 0.25,
}

function setEnv(t: TestContext, name: string, value: string) {
  const saved = process.env[name]
  process.env[name] = value
  t.after(() => {
    if (saved === undefined) delete process.env[name]
    else process.env[name] = saved
  })
}

// A stand-in CLI under a temporary HOME. The real CLIs and accounts are never touched.
function fake(t: TestContext, name: 'codex' | 'claude' | 'agy', status: Reply, chat: Reply = {}) {
  const home = mkdtempSync(join(tmpdir(), 'glyph-fake-home-'))
  const bin = join(home, '.local/bin')
  const log = join(home, 'calls.jsonl')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, name), `#!${process.execPath}
const { appendFileSync, readFileSync, readdirSync } = require('node:fs')
const { spawn } = require('node:child_process')
const args = process.argv.slice(2)
const reply = args.includes('status') || args.includes('--status') || args.includes('usage') ? ${JSON.stringify(status)} : ${JSON.stringify(chat)}
let helper
if (reply.hang) {
  process.on('SIGTERM', () => {})
  helper = spawn('/bin/sleep', ['60'], { stdio: 'ignore' }).pid
}
const input = readFileSync(0, 'utf8')
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, env: process.env, cwd: process.cwd(), files: readdirSync('.'), input, pid: process.pid, helper }) + '\\n')
process.stdout.write(reply.stdout ?? '')
process.stderr.write(reply.stderr ?? '')
process.exitCode = reply.code ?? 0
if (reply.hang) setInterval(() => {}, 1000)
`, { mode: 0o755 })
  setEnv(t, 'HOME', home)
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return {
    path: join(bin, name),
    calls: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
  }
}

test('only a subscription login counts as connected', async t => {
  const claude = (value: object) => ({ stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'pro', ...value }) })
  const cases: ['codex' | 'claude' | 'google', Reply, string][] = [
    ['codex', signedIn.codex, 'connected'],
    ['codex', { code: 1, stderr: 'Not logged in\n' }, 'signed-out'],
    ['codex', { stderr: 'Logged in using an API key - sk-test\n' }, 'unsupported'],
    ['claude', claude({}), 'connected'],
    ['claude', { code: 1, stdout: '{"loggedIn":false}' }, 'signed-out'],
    ['claude', claude({ authMethod: 'api_key' }), 'unsupported'],
    ['claude', claude({ apiProvider: 'bedrock' }), 'unsupported'],
    ['claude', claude({ subscriptionType: null }), 'unsupported'],
    ['claude', { stdout: 'not json' }, 'unsupported'],
    ['google', { code: 1 }, 'signed-out'],
    ['google', { code: 0 }, 'unsupported'],
  ]
  for (const [provider, reply, expected] of cases) {
    await t.test(`${provider} ${JSON.stringify(reply)}`, async t => {
      const cli = fake(t, provider === 'google' ? 'agy' : provider, reply)
      assert.equal(executable(provider), cli.path)
      assert.equal(await checkAccount(provider), expected)
    })
  }
})

test('returns the reply with total input usage', async t => {
  await t.test('google account quota and one headless turn', async t => {
    const cli = fake(t, 'agy', { stdout: '{"limits":[{}]}' }, { stdout: lines(
      { event: 'result', result: { status: 'SUCCESS', response: 'Hello', usage: { input_tokens: 12, cache_read_tokens: 30, output_tokens: 2 } } },
    ) })
    assert.deepEqual(await runChat('google', 'Hi', signal), { text: 'Hello', inputTokens: 42, cachedInputTokens: 30, outputTokens: 2 })
    const calls = cli.calls()
    assert.deepEqual(calls[1].args, ['usage', '--json'])
    assert.equal(JSON.parse(calls[2].input).message.content, 'Hi')
    assert.ok(calls[2].args.includes('--sandbox'))
  })
  await t.test('codex', async t => {
    fake(t, 'codex', signedIn.codex, { stdout: codexReply })
    assert.deepEqual(await runChat('codex', 'Hi', signal), { text: 'Hello', inputTokens: 20, cachedInputTokens: 5, cacheWriteTokens: 4, outputTokens: 3 })
  })
  await t.test('claude', async t => {
    fake(t, 'claude', signedIn.claude, { stdout: JSON.stringify(claudeReply) })
    assert.deepEqual(await runChat('claude', 'Hi', signal), {
      text: 'Hello', model: 'claude-test', inputTokens: 17, cachedInputTokens: 10, cacheWriteTokens: 5, outputTokens: 3, apiUsd: 0.25,
    })
  })
})

test('leaves unreported usage and models unknown', async t => {
  await t.test('codex', async t => {
    fake(t, 'codex', signedIn.codex, { stdout: lines(
      { type: 'item.completed', item: { type: 'agent_message', text: 'Hello' } }, { type: 'turn.completed' },
    ) })
    assert.deepEqual(await runChat('codex', 'Hi', signal, 'gpt-test'), { text: 'Hello' })
  })
  await t.test('claude', async t => {
    fake(t, 'claude', signedIn.claude, { stdout: JSON.stringify({ type: 'result', is_error: false, result: 'Hello', modelUsage: { a: {}, b: {} } }) })
    assert.deepEqual(await runChat('claude', 'Hi', signal, 'claude-test'), { text: 'Hello' })
  })
})

test('requests exactly the selected model', async t => {
  const google = lines({ event: 'init', init: { model: 'gemini-test-high' } }, { event: 'result', result: { status: 'SUCCESS', response: 'Hello' } })
  const cases = [
    ['codex', 'codex', 'gpt-test', signedIn.codex, codexReply],
    ['claude', 'claude', 'claude-test[1m]', signedIn.claude, JSON.stringify(claudeReply)],
    ['google', 'agy', 'gemini-test-high', { stdout: '{"limits":[{}]}' }, google],
  ] as const
  for (const [provider, name, model, status, stdout] of cases) {
    await t.test(provider, async t => {
      const cli = fake(t, name, status, { stdout })
      const result = await runChat(provider, 'Hi', signal, model)
      const chosen = cli.calls().at(-1)
      await runChat(provider, 'Hi', signal)
      const unchosen = cli.calls().at(-1)
      assert.deepEqual(chosen.args, [...unchosen.args, '--model', model])
      const pins = (env: object) => Object.keys(env).filter(key => /^CLAUDE_CODE_DISABLE_.*(FALLBACK|REMAP)$/.test(key)).length
      assert.deepEqual([pins(chosen.env), pins(unchosen.env)], [provider === 'claude' ? 3 : 0, 0])
      // Only Claude's reply names the model that answered.
      assert.equal(result.model, provider === 'claude' ? 'claude-test' : undefined)
    })
  }
  await t.test('a Codex reroute is reported', async t => {
    fake(t, 'codex', signedIn.codex, { stdout: lines(
      { type: 'item.completed', item: { type: 'error', message: 'model rerouted: gpt-test -> gpt-other (HighRiskCyberActivity)' } },
    ) + '\n' + codexReply })
    assert.equal((await runChat('codex', 'Hi', signal, 'gpt-test')).model, 'gpt-other')
  })
})

test('rejects a malformed model before starting a CLI', async t => {
  const cli = fake(t, 'claude', signedIn.claude, { stdout: JSON.stringify(claudeReply) })
  for (const model of ['', ' ', '--help', '-m', 'a b', 'a\n', 'a\0', 'a,b', '../a', 'a[2m]', 'a'.repeat(129)]) {
    await assert.rejects(runChat('claude', 'Hi', signal, model), /Invalid model/, JSON.stringify(model))
  }
  assert.deepEqual(cli.calls(), [])
})

test('each turn rechecks the account, isolates the CLI and keeps the prompt off the command line', async t => {
  const cli = fake(t, 'claude', signedIn.claude, { stdout: JSON.stringify(claudeReply) })
  const secrets = ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'NODE_OPTIONS']
  for (const name of secrets) setEnv(t, name, name === 'NODE_OPTIONS' ? '--no-warnings' : 'synthetic')
  await runChat('claude', '--private prompt', signal)
  await runChat('claude', '--private prompt', signal)
  const calls = cli.calls()
  assert.deepEqual(calls.map(call => call.args[0]), ['auth', '--print', 'auth', '--print'])
  assert.equal(calls[1].input, '--private prompt')
  assert.equal(new Set(calls.map(call => call.cwd)).size, 4)
  for (const call of calls) {
    assert.ok(!call.args.includes('--private prompt'))
    assert.deepEqual(secrets.filter(name => name in call.env), [])
    assert.deepEqual(call.files, [])
    assert.ok(!existsSync(call.cwd))
  }
})

test('attaches images as private files for Codex and over stdin for Claude', async t => {
  await t.test('codex', async t => {
    const cli = fake(t, 'codex', signedIn.codex, { stdout: codexReply })
    await runChat('codex', 'Look', signal, 'gpt-test')
    const plain = cli.calls().at(-1)
    await runChat('codex', 'Look', signal, 'gpt-test', [Buffer.from('one'), Buffer.from('two')])
    const call = cli.calls().at(-1)
    assert.deepEqual(call.args, ['exec', '--image=image-1.jpg', '--image=image-2.jpg', ...plain.args.slice(1)])
    assert.equal(call.input, 'Look')
    assert.deepEqual(plain.files, [])
    assert.deepEqual(call.files, ['image-1.jpg', 'image-2.jpg'])
    assert.ok(!existsSync(call.cwd))
  })
  await t.test('a signed-out account never gets images on disk', async t => {
    const cli = fake(t, 'codex', { code: 1, stderr: 'Not logged in\n' })
    await assert.rejects(runChat('codex', 'Look', signal, undefined, [Buffer.from('one')]), /not available/)
    assert.deepEqual(cli.calls().map(call => call.files), [[]])
  })
  await t.test('claude', async t => {
    const cli = fake(t, 'claude', signedIn.claude, { stdout: JSON.stringify(claudeReply) })
    await runChat('claude', 'Look', signal, 'claude-test')
    const plain = cli.calls().at(-1)
    assert.deepEqual(await runChat('claude', 'Look', signal, 'claude-test', [Buffer.from('one'), Buffer.from('two')]), {
      text: 'Hello', model: 'claude-test', inputTokens: 17, cachedInputTokens: 10, cacheWriteTokens: 5, outputTokens: 3, apiUsd: 0.25,
    })
    const call = cli.calls().at(-1)
    const format = plain.args.indexOf('--output-format') + 1
    assert.deepEqual(call.args, ['--print', '--input-format', 'stream-json', '--verbose', ...plain.args.with(format, 'stream-json').slice(1)])
    const { type, message } = JSON.parse(call.input)
    assert.equal(type, 'user')
    assert.deepEqual(message.content[0], { type: 'text', text: 'Look' })
    assert.deepEqual(message.content.slice(1).map((block: any) => [block.type, block.source.media_type, Buffer.from(block.source.data, 'base64').toString()]),
      [['image', 'image/jpeg', 'one'], ['image', 'image/jpeg', 'two']])
    assert.deepEqual(call.files, [])
  })
  await t.test('google', async t => {
    const cli = fake(t, 'agy', { stdout: '{"limits":[{}]}' })
    await assert.rejects(runChat('google', 'Look', signal, undefined, [Buffer.from('one')]), /Only Codex and Claude/)
    assert.deepEqual(cli.calls(), [])
  })
})

test('does not send the prompt without a usable subscription', async t => {
  for (const [provider, name, status] of [
    ['codex', 'codex', { stderr: 'Logged in using an API key - sk-test\n' }],
    ['claude', 'claude', { code: 1, stdout: '{"loggedIn":false}' }],
    ['google', 'agy', { code: 0 }],
  ] as const) {
    await t.test(provider, async t => {
      const cli = fake(t, name, status)
      await assert.rejects(runChat(provider, 'Hi', signal), /not available/)
      assert.equal(cli.calls().length, provider === 'google' && status.code === 0 ? 2 : 1)
    })
  }
})

test('rejects failed, incomplete and tool-using turns', async t => {
  const cases: ['codex' | 'claude', Reply, RegExp][] = [
    ['codex', { code: 1, stdout: lines({ type: 'turn.failed', error: { message: 'usage limit' } }) }, /usage limit/],
    ['codex', { stdout: lines({ type: 'item.completed', item: { type: 'agent_message', text: 'Partial' } }) }, /did not complete/],
    ['codex', { stdout: `${lines({ type: 'item.started', item: { type: 'command_execution' } })}\n${codexReply}` }, /used a tool/],
    ['claude', { stdout: JSON.stringify({ ...claudeReply, is_error: true, result: 'usage limit' }) }, /usage limit/],
    ['claude', { code: 1, stdout: '' }, /did not complete/],
  ]
  for (const [provider, reply, expected] of cases) {
    await t.test(`${provider} ${expected}`, async t => {
      fake(t, provider, signedIn[provider], reply)
      await assert.rejects(runChat(provider, 'Hi', signal), expected)
    })
  }
})

test('live web search is opt-in, Codex only, and allows no other tool', async t => {
  const searched = (type: string) => `${lines({ type: 'item.completed', item: { type, query: 'fixture' } })}\n${codexReply}`
  await t.test('opted in', async t => {
    const cli = fake(t, 'codex', signedIn.codex, { stdout: searched('web_search') })
    await assert.rejects(runChat('codex', 'Hi', signal, 'gpt-test'), /used a tool.*web_search/)
    const closed = cli.calls().at(-1)
    assert.deepEqual(await runChat('codex', 'Hi', signal, 'gpt-test', [], true),
      { text: 'Hello', inputTokens: 20, cachedInputTokens: 5, cacheWriteTokens: 4, outputTokens: 3 })
    const open = cli.calls().at(-1)
    const mode = closed.args.indexOf('--web-search') + 1
    assert.equal(closed.args[mode], 'disabled')
    assert.deepEqual(open.args, closed.args.with(mode, 'live'))
  })
  await t.test('other tools stay denied', async t => {
    fake(t, 'codex', signedIn.codex, { stdout: searched('command_execution') })
    await assert.rejects(runChat('codex', 'Hi', signal, undefined, [], true), /used a tool.*command_execution/)
  })
  await t.test('claude', async t => {
    const cli = fake(t, 'claude', signedIn.claude, { stdout: JSON.stringify(claudeReply) })
    await assert.rejects(runChat('claude', 'Hi', signal, undefined, [], true), /Only Codex/)
    assert.deepEqual(cli.calls(), [])
  })
})

test('cancellation stops a CLI that ignores SIGTERM, with its helpers', { timeout: 20_000 }, async t => {
  const cli = fake(t, 'codex', signedIn.codex, { hang: true })
  const controller = new AbortController()
  const reply = runChat('codex', 'Hi', controller.signal)
  const rejected = assert.rejects(reply, { name: 'AbortError' })
  while (cli.calls().length < 2) await sleep(20, undefined, { signal: t.signal })
  const { pid, helper, cwd } = cli.calls()[1]
  controller.abort()
  await rejected
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  // launchd reaps the orphaned helper a moment later.
  await sleep(100)
  assert.throws(() => process.kill(helper, 0), { code: 'ESRCH' })
  assert.ok(!existsSync(cwd))
})

test('losing the host stops the active CLI group', { timeout: 15000 }, async t => {
  const cli = fake(t, 'codex', signedIn.codex, { hang: true })
  const host = spawn(process.execPath, ['--input-type=module', '-e',
    "import { runChat } from './host/cli.ts'; await runChat('codex', 'fixture', new AbortController().signal)"])
  t.after(() => { if (host.exitCode === null && !host.signalCode) host.kill('SIGKILL') })
  while (cli.calls().length < 2) await sleep(20, undefined, { signal: t.signal })
  const { pid, helper, cwd } = cli.calls()[1]
  const exit = once(host, 'exit')
  host.kill('SIGKILL')
  await exit
  await sleep(300)
  for (const id of [pid, helper]) assert.throws(() => process.kill(id, 0), { code: 'ESRCH' })
  assert.equal(existsSync(cwd), false)
})
