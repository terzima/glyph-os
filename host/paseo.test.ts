import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { PaseoSessions, PaseoError, paseoStatus, runPaseo, runWorkspacePaseo } from './paseo.ts'

// A stand-in for the SDK root. The real SDK, daemon and CLIs are exercised by a separate disposable fixture.
const sdk = `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
const file = name => new URL('../../../../' + name, import.meta.url)
const log = (call, value) => appendFileSync(file('calls.jsonl'), JSON.stringify({ call, value }) + '\\n')
export function createPaseoClient(config) {
  const plan = JSON.parse(readFileSync(file('plan.json'), 'utf8'))
  let status = 'idle', listener
  const agent = {
    async refresh() { log('refresh') },
    current() { return plan.snapshot && { ...plan.snapshot, workspaceId: JSON.parse(readFileSync(file('workspace.json'), 'utf8')) } },
    timeline: { subscribe(handler) { listener = handler; log('subscribe'); return { ready: Promise.resolve() } } },
    async send(text) {
      log('send', text)
      if (plan.assign && text.includes('Untrusted lookup results: []')) plan.finish.lastMessage = plan.assign
      for (const event of plan.events ?? []) listener({ event })
      if (plan.drop) status = 'disconnected'
    },
    async waitForFinish() { return { ...plan.finish, final: agent.current() } },
    async archive() { log('archive agent') },
  }
  return {
    async connect() { log('connect', config); if (plan.refuse) throw new Error('secret detail'); status = 'connected' },
    async close() { log('close'); status = 'disposed' },
    getConnectionState: () => ({ status }),
    config: { get: async () => ({ config: { tools: { enabled: plan.tools ?? false } } }) },
    providers: { async snapshot() {
      log('snapshot')
      if (!plan.catalogs) throw new Error('secret detail')
      return { entries: plan.catalogs.length > 1 ? plan.catalogs.shift() : plan.catalogs[0] }
    } },
    agents: { ref: () => agent },
    workspaces: {
      async create(options) {
        writeFileSync(file('workspace.json'), JSON.stringify(options.workspaceId))
        log('workspace', options)
        return { agents: { async create(options) { log('agent', options); return agent } } }
      },
      async archive(id, options) { log('archive workspace', { id, options }); if (plan.stuck) throw new Error('gone'); return { archivedAt: 'now' } },
    },
  }
}
`
type Plan = { assign?: string; catalogs?: object[][]; snapshot?: object; events?: object[]; finish?: object; tools?: boolean; refuse?: boolean; drop?: boolean; stuck?: boolean }
const usage = { inputTokens: 20, cachedInputTokens: 5, outputTokens: 3, totalCostUsd: 0.25 }
const done = { events: [{ type: 'turn_completed', usage }], finish: { status: 'idle', lastMessage: 'Hello' } }
const idle = new AbortController().signal

// Node caches the imported SDK per path, so each case gets its own HOME.
function setup(t: TestContext, plan: Plan, connection: unknown = { port: 6767, password: 'synthetic' }, version = '0.22.4') {
  const home = mkdtempSync(join(tmpdir(), 'glyph-paseo-'))
  const root = join(home, '.local/share/glyph-os/paseo')
  const client = join(root, 'node_modules/@getpaseo/client')
  mkdirSync(join(client, 'dist'), { recursive: true })
  writeFileSync(join(client, 'package.json'), JSON.stringify({ name: '@getpaseo/client', version, type: 'module', exports: { '.': { default: './dist/index.js' } } }))
  writeFileSync(join(client, 'dist/index.js'), sdk)
  writeFileSync(join(root, 'connection.json'), JSON.stringify(connection))
  // The stand-in resolves these from its own real path.
  writeFileSync(join(root, 'plan.json'), JSON.stringify(plan))
  writeFileSync(join(root, 'calls.jsonl'), '')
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

test('Paseo delegates only to permitted specialists and combines usage once', async t => {
  for (const second of ['felix','unknown','lola']) await t.test(second, async t => {
    const assign = 'GLYPH_TOOL\n' + JSON.stringify({id:'delegate', args:{tasks:[
      {agent:'lola', brief:'Review script'}, {agent:second, brief:'Check retention'},
    ]}})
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
    assert.equal(evidence.result?.apiUsd,1)
    assert.equal(evidence.result?.inputTokens,undefined)
    assert.equal(evidence.result?.outputTokens,12)
    assert.equal(sends.length,4)
    for (const brief of ['Review script','Check retention']) {
      const child = sends.slice(1,3).find(text => text.includes(brief))
      assert.ok(child)
      assert.doesNotMatch(child,/Private lead info|GLYPH_TOOL/)
    }
    assert.match(sends[3],/Hello/)
    assert.equal(new Set(calls().filter(c => c.call === 'agent').map(c => c.value.idempotencyKey)).size,4)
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
    { type: 'timeline', item: { type: 'assistant_message', messageId: 'm2', text: '- [x] Check the  clip\nNow the brief.' } },
    call('b', 'running', { type: 'read', filePath: '/work/notes/brief.md' }),
    call('b', 'failed', { type: 'read', filePath: '/work/notes/brief.md' }),
    { type: 'timeline', item: { type: 'assistant_message', messageId: 'm3', text: '- [x] Read the brief --token=synthetic-secret\nThe brief is miss' } },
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
