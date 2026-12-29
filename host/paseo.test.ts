import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { PaseoSessions, PaseoError, paseoStatus, runPaseo, runWorkspacePaseo } from './paseo.ts'

import { installPaseoFixture, type Plan } from '../tests/paseoFixture.ts'
import { livePrompt, type Thread } from '../contracts/index.ts'

const usage = { inputTokens: 20, cachedInputTokens: 5, outputTokens: 3, totalCostUsd: 0.25 }
const done = { events: [{ type: 'turn_completed', usage }], finish: { status: 'idle', lastMessage: 'Hello' } }
const idle = new AbortController().signal

// Node caches the imported SDK per path, so each case gets its own HOME.
function setup(t: TestContext, plan: Plan, connection?: unknown, version?: string) {
  const home = mkdtempSync(join(tmpdir(), 'glyph-paseo-'))
  const root = installPaseoFixture(home, plan, connection, version)
  const saved = process.env.HOME
  process.env.HOME = home
  t.after(() => {
    process.env.HOME = saved
    rmSync(home, { recursive: true, force: true })
  })
  return () => readFileSync(join(root, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { call: string; value: any })
}
const names = (calls: { call: string }[]) => calls.map(({ call }) => call)

test('ready only with the pinned SDK, a loopback password and agent tools off', async t => {
  const cases: [string, Plan, unknown, string | undefined, boolean][] = [
    ['ready', {}, undefined, undefined, true],
    ['refused', { refuse: true }, undefined, undefined, false],
    ['tools on', { tools: true }, undefined, undefined, false],
    ['no password', {}, { port: 6767 }, undefined, false],
    ['bad port', {}, { port: '6767', password: 'synthetic' }, undefined, false],
    ['other version', {}, undefined, '0.22.5', false],
  ]
  for (const [name, plan, connection, version, expected] of cases) {
    await t.test(name, async t => {
      const calls = setup(t, plan, connection, version)
      assert.equal((await paseoStatus()).ready, expected)
      assert.ok(!names(calls()).some(call => ['workspace', 'agent', 'send'].includes(call)))
    })
  }
})

test('lists the models Paseo reports without starting a chat or exposing provider errors', async t => {
  const entry = (provider: string, status: string, ids: string[] = [], more = {}) =>
    ({ provider, status, enabled: true, models: ids.map(id => ({ id })), ...more })
  const codex = { state: 'ready', models: ['gpt-test'] }
  const cases: [string, Plan, object | undefined, number][] = [
    ['waits for a lookup', { catalogs: [[entry('codex', 'loading'), entry('claude', 'loading')],
      [entry('codex', 'ready', ['gpt-test', 'gpt-test', 'bad/id']), entry('claude', 'ready', [], { models: [{ id: 'claude-test[1m]' }, { id: 'hidden', isSelectable: false }] })]] },
    { codex, claude: { state: 'ready', models: ['claude-test[1m]'] } }, 2],
    ['one failed', { catalogs: [[entry('codex', 'ready', ['gpt-test']), entry('claude', 'error', ['stale'], { error: 'secret detail' })]] },
      { codex, claude: { state: 'error', models: [] } }, 1],
    ['disabled or absent', { catalogs: [[entry('codex', 'unavailable', [], { enabled: false }), entry('other', 'loading')]] },
      { codex: { state: 'disabled', models: [] }, claude: { state: 'unavailable', models: [] } }, 1],
    ['no listing', {}, undefined, 1],
  ]
  for (const [name, plan, providers, lookups] of cases) {
    await t.test(name, async t => {
      const calls = setup(t, plan)
      const status = await paseoStatus()
      assert.deepEqual(status, providers ? { ready: true, providers } : { ready: true })
      assert.deepEqual(names(calls()), ['connect', ...Array(lookups).fill('snapshot'), 'close'])
    })
  }
  await t.test('a slow lookup stays loading and does not hold the check', async t => {
    setup(t, { catalogs: [[entry('codex', 'ready', ['gpt-test']), entry('claude', 'loading')]] })
    assert.deepEqual(await paseoStatus(), { ready: true, providers: { codex, claude: { state: 'loading', models: [] } } })
  })
})

test('sends the exact prompt once and returns only what Paseo reports', async t => {
  const prompt = 'Role\n\nCurrent request\n“Shorten” <this>'
  await t.test('codex', async t => {
    const calls = setup(t, done)
    assert.deepEqual(await runPaseo('run-1', 'codex', 'gpt-test', prompt, idle),
      { text: 'Hello', inputTokens: 20, cachedInputTokens: 5, outputTokens: 3, apiUsd: 0.25 })
    const log = calls()
    assert.deepEqual(names(log), ['connect', 'workspace', 'agent', 'subscribe', 'send', 'archive agent', 'archive workspace', 'close'])
    assert.equal(log[0].value.url, 'ws://127.0.0.1:6767/ws')
    assert.deepEqual(log[0].value.reconnect, { enabled: false })
    assert.deepEqual(log[1].value.source, { kind: 'managed_directory' })
    assert.equal(log[1].value.agent, undefined)
    const { config, prompt: early } = log[2].value
    assert.equal(early, undefined)
    assert.equal(config.provider, 'codex/gpt-test')
    assert.equal(config.options.sandbox_mode, 'read-only')
    assert.deepEqual(config.toolPolicy, { preapproved: [], unmatched: 'deny' })
    assert.equal(log[4].value, prompt)
  })
  await t.test('claude leaves its incomplete input count out', async t => {
    const calls = setup(t, done)
    assert.deepEqual(await runPaseo('run-1', 'claude', 'claude-test', prompt, idle),
      { text: 'Hello', cachedInputTokens: 5, outputTokens: 3, apiUsd: 0.25 })
    assert.equal(calls()[2].value.config.options.extraArgs.tools, '')
  })
})

test('anything but a completed turn is an error, stopped without a second send', async t => {
  const finish = { status: 'idle', lastMessage: 'partial' }
  const cases: [string, Plan, RegExp][] = [
    ['canceled', { events: [{ type: 'turn_canceled' }], finish }, /canceled/],
    ['failed', { events: [{ type: 'turn_failed', error: 'secret detail' }], finish }, /did not complete/],
    ['permission', { events: [{ type: 'permission_requested' }, ...done.events], finish }, /did not grant/],
    ['tool', { events: [{ type: 'timeline', item: { type: 'tool_call' } }, ...done.events], finish }, /tool/],
    ['more to come', { events: [{ type: 'turn_completed', nextTurnPending: true }], finish }, /completed reply/],
    ['not idle', { ...done, finish: { status: 'permission', lastMessage: 'partial' } }, /completed reply/],
    ['empty', { ...done, finish: { status: 'idle', lastMessage: ' ' } }, /completed reply/],
  ]
  for (const [name, plan, message] of cases) {
    await t.test(name, async t => {
      const calls = setup(t, plan)
      await assert.rejects(runPaseo('run-1', 'codex', 'gpt-test', 'Hi', idle), (error: unknown) =>
        error instanceof PaseoError && message.test(error.message) && !/secret|not confirm/.test(error.message))
      assert.equal(names(calls()).filter(call => call === 'send').length, 1)
      assert.equal(names(calls()).at(-2), 'archive workspace')
    })
  }
})

test('stopping archives the run and says when that is unconfirmed', async t => {
  for (const stuck of [false, true]) {
    await t.test(stuck ? 'unconfirmed' : 'confirmed', async t => {
      const calls = setup(t, { stuck })
      const stop = new AbortController()
      const reply = runPaseo('run-1', 'codex', 'gpt-test', 'Hi', stop.signal)
      const settled = assert.rejects(reply, (error: unknown) => stuck
        ? error instanceof PaseoError && /did not confirm that the run stopped/.test(error.message)
        : error === stop.signal.reason)
      while (!names(calls()).includes('send')) await sleep(5)
      stop.abort()
      await settled
      assert.ok(names(calls()).includes('archive agent'))
    })
  }
})

test('a lost connection fails the turn and reconnects only to clean up', async t => {
  const calls = setup(t, { drop: true })
  await assert.rejects(runPaseo('run-1', 'codex', 'gpt-test', 'Hi', idle), /connection to Paseo was lost/)
  assert.deepEqual(names(calls()).slice(4), ['send', 'connect', 'archive agent', 'archive workspace', 'close', 'close'])
})

test('a Paseo specialist and lead get distinct attempts and isolated prompts', async t => {
  const calls = setup(t, done)
  const { Runtime } = await import('./runtime.ts')
  const data = join(process.env.HOME!, 'Library/Application Support/local.glyph.os')
  mkdirSync(data, { recursive: true })
  const runtime = new Runtime(data)
  t.after(() => runtime.close())
  runtime.launch('pair', { model: 'paseo/codex/test', agent: null, messages: [], prompt: 'Lead only',
    specialist: { name: 'Lola', model: 'paseo/claude/test', prompt: 'Review this hook' } })
  let evidence = runtime.lookup('pair')
  for (let i = 0; evidence?.state === 'running' && i < 100; i++) {
    await sleep(20)
    evidence = runtime.lookup('pair')
  }
  assert.equal(evidence?.state, 'completed')
  assert.equal(evidence.result?.advice?.text, 'Hello')
  assert.equal(evidence.result?.apiUsd, 0.5)
  const log = calls()
  const prompts = log.filter(e => e.call === 'send').map(e => e.value)
  assert.equal(prompts[0], 'Review this hook')
  assert.match(prompts[1], /Lead only[\s\S]*Hello/)
  assert.equal(new Set(log.filter(e => e.call === 'agent').map(e => e.value.idempotencyKey)).size, 2)
})

test('a turn with Glyph tools reaches only those tools and keeps their address private', async t => {
  const url = 'http://127.0.0.1:4567/synthetic-secret'
  const native = { url, names: ['notes_search'] }
  const call = (name: string, status = 'running') => ({ type: 'timeline', item: { type: 'tool_call', name, callId: 'a', status,
    detail: { type: 'unknown', input: { query: 'private input' }, output: 'private output' } } })
  for (const [provider, prefix] of [['codex', 'glyph.'], ['claude', 'mcp__glyph__']] as const) {
    const run = (progress?: (text: string) => void, session?: Parameters<typeof runPaseo>[6], tools = native) =>
      runPaseo('run-1', provider, 'test', 'Full', idle, progress, session, true, undefined, [], tools)
    await t.test(provider, async t => {
      const calls = setup(t, { ...done, events: [call(prefix + 'notes_search'), call(prefix + 'notes_search', 'completed'), ...done.events] })
      const progress: string[] = []
      const reply = await run(text => progress.push(text))
      assert.deepEqual(reply.toolCalls, ['notes_search'])
      assert.ok(progress.includes('Using notes_search…'))
      assert.doesNotMatch(JSON.stringify([progress, reply]), /secret|private/)
      const { env, config } = calls().find(({ call }) => call === 'agent')!.value
      assert.deepEqual(config.mcpServers, { glyph: { type: 'http', url } })
      assert.deepEqual(config.toolPolicy, { preapproved: [{ kind: 'mcp', server: 'glyph', tool: 'notes_search' }], unmatched: 'deny' })
      if (provider === 'codex') assert.equal(config.options.sandbox_mode, 'read-only')
      else {
        // Safe mode would silently drop the server. Without it, saved settings and instructions need their own switches.
        const { extraArgs } = config.options
        assert.ok(!('safe-mode' in extraArgs))
        assert.deepEqual([extraArgs.tools, extraArgs['setting-sources'], extraArgs['strict-mcp-config']], ['', '', null])
        assert.equal(env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1')
      }
    })
    for (const name of ['shell', 'Bash', prefix + 'other', prefix.replace('glyph', 'mine') + 'notes_search', 'notes_search']) {
      await t.test(`${provider} stops at ${name}`, async t => {
        const calls = setup(t, { ...done, events: [call(name), ...done.events] })
        await assert.rejects(run(), (error: unknown) => error instanceof PaseoError && /tool/.test(error.message) && !/secret|private/.test(error.message))
        assert.equal(names(calls()).at(-2), 'archive workspace')
      })
    }
    await t.test(provider + ' never reuses a chat when its tools end with the turn', async t => {
      const calls = setup(t, { ...done, snapshot: { status: 'idle', updatedAt: 'v1' } })
      const sessions = new PaseoSessions()
      t.after(() => sessions.close())
      const take = (previous: string[]) => sessions.take('dm', { context: 'same', previous, request: 'New' })
      await runPaseo('a', provider, 'test', 'Full', idle, undefined, take([]))
      await run(undefined, take(['a']))
      assert.equal(take(['a', 'run-1'])?.prior, undefined)
      assert.deepEqual(calls().filter(({ call }) => call === 'send').map(({ value }) => value), ['Full', 'Full'])
      while (names(calls()).filter(call => call === 'archive workspace').length < 2) await sleep(5, undefined, { signal: t.signal })
    })
    await t.test(provider + ' refuses other addresses and names', async t => {
      const calls = setup(t, done)
      for (const bad of [{ url: 'http://example.com/secret', names: ['a'] }, { url: 'secret', names: ['a'] }, { url, names: [] }, { url, names: ['a,Bash'] }]) {
        await assert.rejects(run(undefined, undefined, bad), (error: unknown) => error instanceof PaseoError && !/secret/.test(error.message))
      }
      assert.deepEqual(calls(), [])
    })
  }
})

const bin = ['/opt/homebrew/bin', '/usr/local/bin'].find(path => existsSync(`${path}/ffmpeg`) && existsSync(`${path}/ffprobe`))

test('frames go through Paseo only for the route the owner chose', { skip: bin ? false : 'ffmpeg is not installed', timeout: 60_000 }, async t => {
  for (const provider of ['codex', 'claude'] as const) await t.test(provider, async t => {
    const calls = setup(t, { ...done, finish: { status: 'idle', lastMessage: '{"aspect":"square","clips":[{"source":1,"start":0,"end":1}]}' } })
    const { Runtime } = await import('./runtime.ts')
    const { Library } = await import('./library.ts')
    const data = join(process.env.HOME!, 'Library/Application Support/local.glyph.os')
    mkdirSync(data, { recursive: true })
    const { folder } = await new Library(data, true).info()
    execFileSync(`${bin}/ffmpeg`, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(folder, 'clip.mp4')])
    const { id: library, files } = await new Library(data, true).info()
    const runtime = new Runtime(data)
    t.after(() => runtime.close())
    const action = { tool: 'cut', library, files: files.map(({ name, revision }) => ({ name, revision: revision! })) }
    const send = async (id: string, extra: object) => {
      runtime.launch(id, { model: `paseo/${provider}/test`, agent: null, messages: [], prompt: 'Cut this', grants: ['cut'], action: { ...action, ...extra } })
      let evidence
      while ((evidence = runtime.lookup(id))?.state === 'running') await sleep(20, undefined, { signal: t.signal })
      return evidence as any
    }
    assert.ok((await send('plain', {})).result.artifact)
    assert.ok(!names(calls()).includes('images'))
    const shared = await send('shared', { visuals: true, visualsTo: `paseo/${provider}` })
    assert.equal(shared.result.error, undefined)
    assert.ok(shared.result.artifact)
    const log = calls()
    const images = log.filter(({ call }) => call === 'images').map(({ value }) => value)
    assert.equal(images.length, 1)
    assert.deepEqual(images[0].map(({ data, mimeType }: any) => [mimeType, Buffer.from(data, 'base64').subarray(0, 3).toString('hex')]), Array(2).fill(['image/jpeg', 'ffd8ff']))
    assert.match(log.filter(({ call }) => call === 'send').at(-1)!.value, /attached still frames/)
    // An attachment the model may answer without editing follows the same choice.
    assert.equal((await send('auto', { tool: 'auto' })).state, 'completed')
    assert.equal(names(calls()).filter(call => call === 'images').length, 1)
    assert.equal((await send('auto-shared', { tool: 'auto', visuals: true, visualsTo: `paseo/${provider}` })).state, 'completed')
    assert.equal(names(calls()).filter(call => call === 'images').length, 2)
    // Pictures never join a reusable chat session.
    assert.equal(log.filter(({ call }) => call === 'agent').at(-1)!.value.autoArchive, true)
  })
})

test('only matching chat history resumes, streaming assistant text without private events', async t => {
  const item = (type: string, text: string) => ({ type: 'timeline', item: { type, text } })
  const log = setup(t, { ...done, snapshot: { status: 'idle', updatedAt: 'v1' },
    events: [item('reasoning', 'private'), item('assistant_message', 'Hel'), item('assistant_message', 'lo'), ...done.events] })
  const sessions = new PaseoSessions()
  const progress: string[] = []
  const send = (id: string, context: string, previous: string[]) =>
    runPaseo(id, 'codex', 'test', 'Full ' + id, idle, text => progress.push(text),
      sessions.take('dm', { context, previous, request: 'New ' + id }), true)
  assert.equal((await send('a', 'profile', [])).session, 'new')
  assert.equal((await send('b', 'profile', ['a'])).session, 'continued')
  assert.deepEqual(progress.slice(-2), ['Hel', 'Hello'])
  assert.ok(!progress.join('').includes('private'))
  await send('c', 'changed', ['a','b'])
  await send('d', 'changed', ['b','c'])
  sessions.take('dm')
  await runPaseo('e', 'codex', 'test', 'Fresh', idle)
  assert.deepEqual(log().filter(e => e.call === 'send').map(e => e.value),
    ['Full a', 'New b', 'Full c', 'Full d', 'Fresh'])
})

test('a chat continues past six replies for eight hours, even after Paseo closed its idle process', async t => {
  const HOUR = 60 * 60_000
  const calls = setup(t, { ...done, snapshot: { status: 'closed', updatedAt: 'v1' } })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const sessions = new PaseoSessions()
  t.after(() => sessions.close())
  const previous: string[] = []
  const send = async (id: string) => {
    const reply = await runPaseo(id, 'claude', 'test', 'Full ' + id, idle, undefined, sessions.take('dm', { context: 'same', previous: [...previous], request: 'New ' + id }))
    previous.push(id)
    return reply.session
  }
  assert.equal(await send('0'), 'new')
  for (let i = 1; i < 10; i++) assert.equal(await send(String(i)), 'continued')
  t.mock.timers.tick(8 * HOUR - 1)
  assert.equal(await send('late'), 'continued')
  t.mock.timers.tick(8 * HOUR)
  assert.equal(await send('expired'), 'new')
  // Sleep stops timers but not the clock.
  t.mock.timers.setTime(Date.now() + 9 * HOUR)
  assert.equal(await send('slept'), 'new')
  assert.deepEqual(calls().filter(({ call }) => call === 'send').map(({ value }) => value).slice(-3), ['New late', 'Full expired', 'Full slept'])
})

test('reports context size and compactions only as Paseo reported them', async t => {
  const compaction = (status: string) => ({ type: 'timeline', item: { type: 'compaction', status } })
  const updated = (usage: object) => ({ type: 'usage_updated', usage })
  const cases: [string, object[], object][] = [
    ['none', done.events, {}],
    ['latest size', [updated({ contextWindowUsedTokens: 900, contextWindowMaxTokens: 1000 }), { type: 'turn_completed', usage: { ...usage, contextWindowUsedTokens: 950 } }], { contextTokens: 950, contextWindow: 1000 }],
    ['compacted', [updated({ contextWindowUsedTokens: 900, contextWindowMaxTokens: 1000 }), compaction('loading'), compaction('completed'), updated({ contextWindowUsedTokens: 200 }), ...done.events], { contextTokens: 200, contextWindow: 1000, compactions: 1 }],
    ['size unknown after compaction', [updated({ contextWindowUsedTokens: 900 }), compaction('completed'), updated({}), compaction('completed'), ...done.events], { compactions: 2 }],
  ]
  for (const [name, events, expected] of cases) await t.test(name, async t => {
    setup(t, { ...done, events })
    const { contextTokens, contextWindow, compactions } = await runPaseo('run-1', 'codex', 'test', 'Hi', idle)
    assert.deepEqual(JSON.parse(JSON.stringify({ contextTokens, contextWindow, compactions })), expected)
  })
})

test('an automatic chat keeps one agent and address, with only the current turn behind it', async t => {
  const { Runtime } = await import('./runtime.ts')
  const start = (t: TestContext, plan: Plan) => {
    const calls = setup(t, { ...done, snapshot: { status: 'idle', updatedAt: 'v1' }, ...plan })
    const data = join(process.env.HOME!, 'Library/Application Support/local.glyph.os')
    mkdirSync(data, { recursive: true })
    const runtime = new Runtime(data)
    t.after(() => runtime.close())
    const previous: string[] = []
    const send = async (id: string, extra: object, grants = ['recall']) => {
      runtime.launch(id, { threadId: 'dm', model: 'paseo/claude/test', agent: null, messages: [], prompt: 'Full ' + id, grants,
        automatic: { agent: 'lola', remote: false, recall: () => ({ matches: [], incomplete: false, id }) as any },
        continuation: { context: 'same', previous: [...previous], request: 'New ' + id }, ...extra })
      let evidence
      while ((evidence = runtime.lookup(id))?.state === 'running') await sleep(5, undefined, { signal: t.signal })
      if (evidence?.state === 'completed') previous.push(id)
      return evidence as any
    }
    const of = (name: string) => calls().filter(({ call }) => call === name).map(({ value }) => value)
    const urls = () => of('agent').map(({ config }) => config.mcpServers?.glyph.url as string)
    const status = (url: string) => fetch(url, { method: 'POST', body: '{}' }).then(({ status }) => status, () => 'gone')
    const retired = async (count: number) => { while (of('archive workspace').length < count) await sleep(5, undefined, { signal: t.signal }) }
    return { runtime, send, of, urls, status, retired }
  }
  const tool = { name: 'chat_recall', arguments: { query: 'cut' } }

  await t.test('continues, then ends with other tools, another kind of turn and the host', async t => {
    const { runtime, send, of, urls, status, retired } = start(t, { tool })
    assert.equal((await send('a', {})).result.session, 'new')
    assert.equal(await status(urls()[0]), 404)
    const secondTurn = (await send('b', {})).result
    assert.equal(secondTurn.session, 'continued')
    assert.equal(secondTurn.apiUsd, 0, 'unchanged Claude session total is not billed twice')
    assert.equal(urls().length, 1)
    const [first, second] = of('tool result')
    assert.ok(first.includes('\\"id\\":\\"a\\"') && second.includes('\\"id\\":\\"b\\"'), second)
    // The continued agent gets this turn's instructions but not the history again.
    assert.match(of('send')[1], /^New b\n\n[\s\S]*connected Glyph MCP tools/)
    assert.doesNotMatch(of('send')[1], /Current tool details|http:/)
    assert.equal(await status(urls()[0]), 404)

    assert.equal((await send('c', {}, ['recall', 'inventory'])).result.session, 'new')
    assert.match(of('send')[2], /^Full c/)
    assert.equal(urls().length, 2)
    assert.notEqual(urls()[0], urls()[1])
    assert.equal(await status(urls()[0]), 'gone')
    await retired(1)

    await send('d', { continuation: undefined, automatic: undefined })
    assert.equal(await status(urls()[1]), 'gone')
    await retired(3)
    assert.equal((await send('e', {})).result.session, 'new')
    assert.equal(await status(urls().at(-1)!), 404)
    runtime.close()
    assert.equal(await status(urls().at(-1)!), 'gone')
  })

  await t.test('changed descriptions reach the continued agent as text', async t => {
    const { send, of, urls } = start(t, {})
    const team = (name: string) => ({ automatic: { agent: 'doug', remote: false, team: [{ peer: { id: 'lola', name, role: 'advisor', avatar: '' }, model: 'paseo/claude/test' }] } })
    await send('a', team('Lola'), ['delegate/lola'])
    assert.equal((await send('b', team('Lola B'), ['delegate/lola'])).result.session, 'continued')
    assert.match(of('send')[1], /Current tool details[\s\S]*Lola B/)
    await send('c', team('Lola B'), ['delegate/lola'])
    assert.doesNotMatch(of('send')[2], /Current tool details/)
    assert.equal(urls().length, 1)
  })

  await t.test('recalled chats never reach a later turn that may delegate', async t => {
    const { send, urls, status, retired } = start(t, { tool })
    const team = [{ peer: { id: 'lola', name: 'Lola', role: 'advisor', avatar: '' }, model: 'paseo/claude/test' }]
    const extra = { automatic: { agent: 'doug', remote: false, team, recall: () => ({ matches: [], incomplete: false }) } }
    await send('a', extra, ['delegate/lola', 'recall'])
    await retired(1)
    assert.equal(await status(urls()[0]), 'gone')
    assert.equal((await send('b', extra, ['delegate/lola', 'recall'])).result.session, 'new')
  })

  await t.test('a failed turn, or one that never starts, leaves no agent or address', async t => {
    const { send, urls, status, retired } = start(t, {})
    await send('a', {})
    // Preparation fails before Paseo is asked to continue.
    writeFileSync(join(process.env.HOME!, 'Library/Application Support/local.glyph.os/mcp.json'), '{', { mode: 0o600 })
    assert.equal((await send('b', {}, ['recall', 'automaticMcp'])).state, 'failed')
    await retired(1)
    assert.equal(await status(urls()[0]), 'gone')
    await send('c', {})
    writeFileSync(join(process.env.HOME!, '.local/share/glyph-os/paseo/plan.json'), JSON.stringify({ snapshot: { status: 'idle', updatedAt: 'v1' }, events: [{ type: 'turn_failed' }] }))
    assert.equal((await send('d', {})).state, 'failed')
    await retired(2)
    assert.equal(urls().length, 2)
    assert.equal(await status(urls()[1]), 'gone')
  })

  await t.test('an agent changed in Paseo loses its address', async t => {
    const { send, urls, status } = start(t, {})
    await send('a', {})
    writeFileSync(join(process.env.HOME!, '.local/share/glyph-os/paseo/plan.json'), JSON.stringify({ ...done, snapshot: { status: 'running', updatedAt: 'v2' } }))
    assert.equal((await send('b', {})).result.session, 'new')
    assert.equal(await status(urls()[0]), 'gone')
    assert.equal(await status(urls()[1]), 404)
  })
})

test('Paseo delegates only to permitted specialists and combines usage once', async t => {
  for (const second of ['felix','unknown','lola']) await t.test(second, async t => {
    const assign = {tasks:[
      {agent:'lola', brief:'Review script'}, {agent:second, brief:'Check retention'},
    ]}
    const calls = setup(t, { ...done, assign })
    const { Runtime } = await import('./runtime.ts')
    const data = join(process.env.HOME!, 'Library/Application Support/local.glyph.os')
    mkdirSync(data, { recursive: true })
    const runtime = new Runtime(data)
    t.after(() => runtime.close())
    const team = ['lola','felix'].map(id => ({peer:{id,name:id,role:'advisor',avatar:''},model:'paseo/claude/test' as const}))
    runtime.launch('team', { model:'paseo/codex/test', agent:null, messages:[], prompt:'Private lead info',
      grants:['delegate/lola','delegate/felix'], automatic:{agent:'doug',remote:false,team} })
    let evidence = runtime.lookup('team')
    while (evidence?.state === 'running') {
      await sleep(10, undefined, {signal:t.signal})
      evidence = runtime.lookup('team')
    }
    const sends = calls().filter(c => c.call === 'send').map(c => c.value)
    if (second !== 'felix') {
      assert.equal(sends.length,1)
      assert.equal(evidence?.state,'failed')
      return
    }
    assert.equal(evidence?.state,'completed')
    assert.deepEqual(evidence.result?.delegations?.map(d => d.name),['lola','felix'])
    assert.equal(evidence.result?.apiUsd,0.75)
    assert.equal(evidence.result?.inputTokens,undefined)
    assert.equal(evidence.result?.outputTokens,9)
    assert.equal(sends.length,3)
    for (const brief of ['Review script','Check retention']) {
      const child = sends.slice(1,3).find(text => text.includes(brief))
      assert.ok(child)
      assert.doesNotMatch(child,/Private lead info|GLYPH_TOOL/)
    }
    assert.match(calls().find(c => c.call === 'tool result')!.value,/Hello/)
    assert.equal(new Set(calls().filter(c => c.call === 'agent').map(c => c.value.idempotencyKey)).size,3)
  })
})

test('workspace and full access apply to one isolated agent in the chosen folder', async t => {
  const call = (callId: string, status: string, detail: object) => ({ type: 'timeline', item: { type: 'tool_call', name: 'shell', callId, status, detail } })
  const command = '# Check the clip length\nffprobe clip.mov --token=synthetic-secret'
  const events = [
    { type: 'timeline', item: { type: 'assistant_message', messageId: 'm1', text: 'Checking the clip first.\n\n- [ ] Check the clip\n- [ ] Read the brief --token=synthetic-secret\n- [ ] Report back' } },
    call('a', 'running', { type: 'shell', command: '' }),
    call('a', 'running', { type: 'shell', command }),
    call('a', 'completed', { type: 'shell', command, output: 'private output', exitCode: 0 }),
    { type: 'timeline', item: { type: 'assistant_message', messageId: 'm2', text: 'Now the brief.' } },
    call('b', 'running', { type: 'read', filePath: '/work/notes/brief.md' }),
    call('b', 'failed', { type: 'read', filePath: '/work/notes/brief.md' }),
    { type: 'timeline', item: { type: 'assistant_message', messageId: 'm3', text: '- [x] Read the  brief --token=synthetic-secret\nThe brief is miss' } },
    { type: 'timeline', item: { type: 'assistant_message', messageId: 'm3', text: 'ing.\n- [x] Rep' } },
    ...done.events,
  ]
  for (const provider of ['codex', 'claude'] as const) for (const mode of ['workspace', 'full'] as const) {
    await t.test(provider + ' ' + mode, async t => {
      const calls = setup(t, { ...done, events })
      const work = join(process.env.HOME!, 'work')
      mkdirSync(work)
      const progress: string[] = []
      const seen: unknown[] = []
      const plans: unknown[] = []
      const reply = await runWorkspacePaseo('run-1', provider, 'test', 'Edit it', idle, (text, steps, plan) => { progress.push(text); if (steps) seen.push(steps); if (plan) plans.push(plan) }, work, mode)
      assert.equal(reply.text, 'Hello')
      // The bubble shows the agent's updates, never an action label, and a tick counts before any action follows it.
      assert.deepEqual([...new Set(progress.filter(text => !text.endsWith('…')))], ['Checking the clip first.', 'Now the brief.', 'The brief is miss', 'The brief is missing.'])
      assert.deepEqual(plans.at(-1), [{ text: 'Check the clip', state: 'done' }, { text: 'Read the brief --token=•••', state: 'done' }, { text: 'Report back', state: 'active' }])
      const steps = [
        { label: 'Checking the clip first.', state: 'note' },
        { label: 'Check the clip length', detail: 'ffprobe clip.mov --token=•••', state: 'done' },
        { label: 'Now the brief.', state: 'note' },
        { label: 'Read brief.md', detail: '/work/notes/brief.md', state: 'failed' },
      ]
      assert.deepEqual(reply.steps, steps)
      const brief = 'Read the brief --token=•••'
      // A bullet still being written is held back until its line ends or an action follows.
      assert.deepEqual(plans[0], [{ text: 'Check the clip', state: 'active' }, { text: brief, state: 'pending' }])
      assert.deepEqual(plans[1], [{ text: 'Check the clip', state: 'active' }, { text: brief, state: 'pending' }, { text: 'Report back', state: 'pending' }])
      assert.deepEqual(reply.plan, [{ text: 'Check the clip', state: 'done' }, { text: brief, state: 'done' }, { text: 'Report back', state: 'done' }])
      assert.deepEqual(seen.at(-1), steps)
      assert.deepEqual((seen[2] as object[])[1], { label: 'Check the clip length', detail: 'ffprobe clip.mov --token=•••', state: 'running' })
      assert.deepEqual(reply.toolCalls,['Paseo · ' + mode, 'shell'])
      const log = calls()
      assert.deepEqual(names(log), ['connect', 'workspace', 'agent', 'subscribe', 'send', 'archive agent', 'archive workspace', 'close'])
      assert.deepEqual(log[1].value.source, { kind: 'directory', path: realpathSync(work) })
      const { modeId, options, toolPolicy } = log[2].value.config
      assert.equal(toolPolicy.unmatched, 'deny')
      if (mode === 'full') {
        assert.equal(modeId, provider === 'codex' ? 'full-access' : 'bypassPermissions')
      } else if (provider === 'codex') {
        assert.equal(options.sandbox_mode, 'workspace-write')
        assert.deepEqual(options.sandbox_workspace_write,
          { writable_roots: [], network_access: false, exclude_slash_tmp: true, exclude_tmpdir_env_var: true })
      } else {
        assert.equal(modeId, 'acceptEdits')
        assert.equal(options.sandbox.failIfUnavailable, true)
        assert.equal(options.sandbox.allowUnsandboxedCommands, false)
        assert.equal(options.extraArgs['setting-sources'], '')
      }
    })
  }
})

test('workspace work is refused before connecting and warns about edits after a failure', async t => {
  const calls = setup(t, { events: [{ type: 'turn_failed', error: 'secret detail' }] })
  const work = join(process.env.HOME!, 'work')
  mkdirSync(work)
  const run = (directory: string, mode: 'workspace' | 'full') => runWorkspacePaseo('run-1', 'codex', 'test', 'Edit it', idle, () => {}, directory, mode)
  await assert.rejects(run(process.env.HOME!, 'workspace'), (error: unknown) => error instanceof PaseoError && /project folder/.test(error.message))
  assert.deepEqual(calls(), [])
  await assert.rejects(run(work, 'workspace'), (error: unknown) =>
    error instanceof PaseoError && /did not complete.*Files may already have changed/.test(error.message) && !/secret/.test(error.message))
  assert.equal(names(calls()).filter(call => call === 'send').length, 1)
})

const project: Thread = { id:'project', title:'Film', kind:'project', agentId:'lola', model:'paseo/codex/test' }
const opening = { type:'timeline', item:{type:'assistant_message', messageId:'intro', text:'Checking.\n- [ ] Inspect footage\n- [ ] Report findings'} }
const finish = {status:'idle', lastMessage:'- [x] Report findings\nAll checked.'}

test('project execution asks for multipart progress and removes closing ticks', async t => {
  const prompt = livePrompt(project.model, 'Inspect and report', undefined, project, [], 'provider', [], [], false, 'full')
  assert.match(prompt, /Only for work with multiple parts/)
  const action = { type:'tool_call', name:'read', callId:'a', detail:{type:'read', filePath:'clip.mov'} }
  const shortened = {...finish, lastMessage:'- [x] Report\nAll checked.'}
  setup(t, {finish:shortened,events:[opening, ...['running','completed'].map(status => ({type:'timeline', item:{...action,status}})), ...done.events]})
  const folder = join(process.env.HOME!, 'project')
  mkdirSync(folder)
  const reply = await runWorkspacePaseo('project', 'codex', 'test', prompt, idle, () => {}, folder, 'full')
  assert.equal(reply.text, 'All checked.')
  assert.deepEqual(reply.plan?.map(p => p.state), ['done','done'])
})

test('ordinary Paseo chat streams the plan and records only the authorized MCP name', async t => {
  const prompt = livePrompt(project.model, 'Inspect and report', undefined, project, [])
  assert.match(prompt, /single action, skip the checklist/)
  const action = {type:'tool_call', name:'glyph.notes_search', callId:'a', detail:{type:'read',filePath:'private'}}
  setup(t, {finish,events:[opening, ...['running','completed'].map(status => ({type:'timeline', item:{...action,status}})), ...done.events]})
  const updates: unknown[] = []
  const reply = await runPaseo('chat', 'codex', 'test', prompt, idle, (text,steps,plan) => {
    if (plan?.length && steps?.length) updates.push({text,steps,plan})
  }, undefined, true, undefined, [], {url:'http://127.0.0.1:4567/secret',names:['notes_search']})
  assert.ok(updates.length)
  assert.doesNotMatch(JSON.stringify([updates,reply]), /private|secret/)
  assert.equal(reply.text, 'All checked.')
  assert.deepEqual(reply.plan?.map(p => p.state), ['done','done'])
  assert.deepEqual(reply.steps?.at(-1), {label:'notes search',state:'done'})
})

for (const provider of ['codex','claude'] as const) for (const mode of ['workspace','full'] as const) {
  test(`${provider} keeps ${mode} execution and grants only enabled Glyph tools`, async t => {
    const calls = setup(t, {...done, tool:{name:'memory_propose',arguments:{text:'Short titles'}}})
    const {Runtime} = await import('./runtime.ts')
    const data = join(process.env.HOME!, 'Library/Application Support/local.glyph.os')
    mkdirSync(data,{recursive:true})
    const runtime = new Runtime(data)
    t.after(() => runtime.close())
    mkdirSync(join(process.env.HOME!, 'Glyph OS'))
    const saved:string[] = []
    runtime.launch('combined', {model:`paseo/${provider}/test`, agent:null, messages:[], prompt:'Remember short titles',
      execution:{mode,folder:'lola',personal:true}, grants:['dm-' + mode,'saveMemory'],
      automatic:{agent:'lola',remote:false,savePreference(text){saved.push(text);return 'saved'}}})
    let reply = runtime.lookup('combined')
    while (reply?.state === 'running') {
      await sleep(20,undefined,{signal:t.signal})
      reply = runtime.lookup('combined')
    }
    assert.equal(reply?.state,'completed')
    assert.deepEqual(saved,['Short titles'])
    assert.deepEqual(reply.result?.toolCalls, ['Paseo · ' + mode, 'Agent preference'])
    const {config} = calls().find(c => c.call === 'agent')!.value
    assert.deepEqual(config.toolPolicy.preapproved,[{kind:'mcp',server:'glyph',tool:'memory_propose'}])
    assert.equal(config.toolPolicy.unmatched,'deny')
    assert.equal(config.modeId,provider === 'codex' ? mode === 'full' ? 'full-access' : 'auto' : mode === 'full' ? 'bypassPermissions' : 'acceptEdits')
    if (mode === 'workspace' && provider === 'claude') {
      assert.equal(config.options.sandbox.failIfUnavailable,true)
      assert.equal(config.options.extraArgs['strict-mcp-config'],null)
      assert.equal(config.options.extraArgs['setting-sources'],'')
      assert.ok(!('safe-mode' in config.options.extraArgs))
    }
    await assert.rejects(fetch(config.mcpServers.glyph.url))
  })
}

const mediaBin = ['/opt/homebrew/bin','/usr/local/bin'].find(dir => existsSync(join(dir,'ffmpeg')) && existsSync(join(dir,'ffprobe')))
test('full access can prepare and render saved media through Glyph in a single project run', {skip: !mediaBin,timeout:30000}, async t => {
  const calls = setup(t, {...done, tool:[
    {name:'project_cut', arguments:{sources:[1]}},
    {name:'project_render', arguments:{plan:{aspect:'vertical', clips:[{source:1,start:0,end:0.5}]}}},
  ]})
  const {Runtime} = await import('./runtime.ts')
  const {Library} = await import('./library.ts')
  const data = join(process.env.HOME!, 'Library/Application Support/local.glyph.os')
  mkdirSync(data,{recursive:true})
  const library = new Library(data,true)
  const {folder,id} = await library.info()
  const name = 'Take.mp4'
  execFileSync(join(mediaBin!,'ffmpeg'),['-v','error','-f','lavfi','-i','color=blue:s=160x120:r=30:d=1','-c:v','libx264',join(folder,name)])
  const revision = (await library.info()).files[0].revision!
  const runtime = new Runtime(data)
  t.after(() => runtime.close())
  runtime.launch('edit', {model:'paseo/claude/test',agent:null,messages:[],prompt:'Make the draft',
    execution:{mode:'full',folder:crypto.randomUUID()},grants:['full','projectMedia','cut'],
    automatic:{agent:'lola',remote:false,project:true,assets:{version:1,library:id,files:[{name,revision}],references:[]}}})
  let reply = runtime.lookup('edit')
  while (reply?.state === 'running') {
    await sleep(20,undefined,{signal:t.signal})
    reply = runtime.lookup('edit')
  }
  assert.equal(reply?.state,'completed')
  const draft = reply.result?.artifact
  assert.ok(draft?.revision && draft.edits,reply.text)
  assert.deepEqual(draft.sources,[{name,revision}])
  assert.ok(existsSync(join(folder,draft.name)))
  assert.equal(calls().filter(c => c.call === 'agent').length,1)
  assert.equal(reply.result?.session,undefined)
})
