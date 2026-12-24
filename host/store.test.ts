import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { livePrompt, contextMemory } from '../contracts/index.ts'
import type { Snapshot } from '../contracts/index.ts'
import { FakeProvider } from './provider.ts'
import type { Evidence, RunInput } from './provider.ts'
import { Profiles } from './profiles.ts'
import { Store } from './store.ts'

const model = 'Claude · Opus'
let commands = 0
const id = () => `command-${++commands}`

function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'glyph-host-'))
  const clock = { now: 1_000_000 }
  const open = () => {
    const provider = new FakeProvider(join(directory, 'fake-provider.sqlite'), () => clock.now)
    return { provider, store: new Store(join(directory, 'glyph.sqlite'), provider, () => clock.now) }
  }
  const context = {
    ...open(),
    clock,
    restart() {
      context.store.close()
      Object.assign(context, open())
    },
    finish() {
      context.store.pump()
      clock.now += 60_000
      context.store.pump()
    },
  }
  t.after(() => {
    context.store.close()
    rmSync(directory, { recursive: true })
  })
  return context
}

const messageIn = (state: Snapshot, messageId?: string) => state.messages.find(message => message.id === messageId)!
const launches = (provider: FakeProvider) =>
  provider.db.prepare('SELECT runId, input FROM launches').all().map(row =>
    ({ runId: row.runId as string, input: JSON.parse(row.input as string) as RunInput }))

test('J01: promotion copies only the selected message, once, and leaves the DM usable', t => {
  const c = setup(t)
  c.store.execute({ id: id(), type: 'send', threadId: 'dm-doug', text: 'UNRELATED budget', model })
  c.finish()
  const { messageId } = c.store.execute({ id: id(), type: 'send', threadId: 'dm-doug', text: 'Plan a launch', model })
  const promote = { id: id(), type: 'promote', sourceMessageId: messageId, title: 'Launch' }
  c.store.pump()
  assert.throws(() => c.store.execute(promote), { status: 409 })
  c.finish()

  const { threadId } = c.store.execute(promote)
  c.restart()
  assert.deepEqual(c.store.execute(promote), { threadId })
  assert.deepEqual(c.store.execute({ ...promote, id: id() }), { threadId })
  assert.throws(() => c.store.execute({ ...promote, title: 'Other' }), { status: 409 })

  const state = c.store.snapshot()
  const projects = state.threads.filter(thread => thread.kind === 'project')
  assert.deepEqual(projects, [{ id: threadId, title: 'Launch', kind: 'project', agentId: 'doug', model, sourceMessageId: messageId }])
  const copied = state.messages.filter(message => message.threadId === threadId)
  assert.deepEqual(copied.map(message => message.text), [messageIn(state, messageId).text])

  const run = c.store.execute({ id: id(), type: 'send', threadId, text: 'Go', model })
  c.store.execute({ id: id(), type: 'send', threadId: 'dm-doug', text: 'Still here', model })
  c.finish()
  const input = launches(c.provider).find(launch => launch.runId === run.messageId)!.input
  assert.deepEqual(input.messages.map(message => message.text), [copied[0].text, 'Go'])
  assert.equal(JSON.stringify(input).includes('UNRELATED'), false)
})

test('J02: a retried send launches once and resumes the same run after restart', t => {
  const c = setup(t)
  const send = { id: id(), type: 'send', threadId: 'dm-doug', text: 'Hello', model }
  c.store.execute({ id: id(), type: 'draft', threadId: 'dm-doug', text: 'Hello' })
  const receipt = c.store.execute(send)
  c.store.pump()
  c.clock.now += 1000
  c.store.pump()
  const partial = messageIn(c.store.snapshot(), receipt.messageId)
  assert.equal(partial.status, 'running')
  assert.ok(partial.text)

  c.restart()
  assert.deepEqual(c.store.execute(send), receipt)
  c.finish()
  const state = c.store.snapshot()
  assert.equal(messageIn(state, receipt.messageId).status, 'completed')
  assert.ok(messageIn(state, receipt.messageId).text.startsWith(partial.text))
  assert.equal(state.messages.length, 2)
  assert.deepEqual(state.drafts, {})
  assert.equal(launches(c.provider).length, 1)
  assert.deepEqual(c.store.db.prepare('SELECT kind FROM events ORDER BY seq').all().map(row => row.kind),
    ['queued', 'launching', 'running', 'completed'])
})

test('J02: a stale completion cannot overwrite a cancellation', t => {
  const c = setup(t)
  const { messageId } = c.store.execute({ id: id(), type: 'send', threadId: 'dm-doug', text: 'Hello', model })
  c.store.pump()
  c.clock.now += 1000
  c.store.pump()
  c.store.execute({ id: id(), type: 'cancel', messageId })
  const canceled = c.store.snapshot()
  assert.equal(messageIn(canceled, messageId).status, 'canceled')
  c.store.observe(messageId!, { state: 'completed', text: 'late' })
  c.finish()
  c.store.observe(messageId!, { state: 'completed', text: 'late' })
  assert.deepEqual(c.store.snapshot(), canceled)
  assert.equal(c.provider.lookup(messageId!), null)
})

test('canceling a queued reply never launches it', t => {
  const c = setup(t)
  const { messageId } = c.store.execute({ id: id(), type: 'send', threadId: 'dm-doug', text: 'Hello', model })
  c.store.execute({ id: id(), type: 'cancel', messageId })
  c.finish()
  assert.equal(launches(c.provider).length, 0)
})

test('J02: a lost acknowledgement with a stale lookup stays unknown until evidence arrives', t => {
  const c = setup(t)
  const launch = c.provider.launch.bind(c.provider)
  let attempts = 0
  c.provider.launch = (runId, input) => {
    attempts++
    launch(runId, input)
    throw new Error('acknowledgement lost')
  }
  c.provider.lookup = () => null
  const { messageId } = c.store.execute({ id: id(), type: 'send', threadId: 'dm-doug', text: 'Hello', model })
  c.store.pump()
  c.finish()
  assert.equal(messageIn(c.store.snapshot(), messageId).status, 'unknown')
  assert.equal(attempts, 1)
  const followUp = c.store.execute({ id: id(), type: 'send', threadId: 'dm-doug', text: 'Use that answer', model })
  c.store.pump()
  assert.equal(messageIn(c.store.snapshot(), followUp.messageId).status, 'queued')
  c.store.execute({ id: id(), type: 'cancel', messageId: followUp.messageId })

  c.restart()
  c.finish()
  assert.equal(messageIn(c.store.snapshot(), messageId).status, 'completed')
  assert.equal(launches(c.provider).length, 1)
})

test('J02: a crash before acceptance, or a session closed before the prompt, is never relaunched', t => {
  const c = setup(t)
  const { messageId } = c.store.execute({ id: id(), type: 'send', threadId: 'dm-doug', text: 'Hello', model })
  c.store.db.exec("UPDATE runs SET phase = 'launching'")
  c.restart()
  c.finish()
  assert.equal(messageIn(c.store.snapshot(), messageId).status, 'unknown')
  assert.equal(launches(c.provider).length, 0)

  const closed: Evidence = { state: 'created', closed: true }
  c.provider.launch = () => {}
  c.provider.lookup = () => closed
  const second = c.store.execute({ id: id(), type: 'send', threadId: 'dm-lola', text: 'Hello', model })
  c.store.pump()
  c.provider.launch = () => assert.fail('relaunched')
  c.finish()
  assert.equal(messageIn(c.store.snapshot(), second.messageId).status, 'unknown')
})

test('replies in one thread run in order and see the earlier answer', t => {
  const c = setup(t)
  const first = c.store.execute({ id: id(), type: 'send', threadId: 'dm-doug', text: 'One', model })
  const second = c.store.execute({ id: id(), type: 'send', threadId: 'dm-doug', text: 'Two', model })
  c.store.pump()
  assert.deepEqual(launches(c.provider).map(launch => launch.runId), [first.messageId])
  c.finish()
  c.finish()
  const input = launches(c.provider).find(launch => launch.runId === second.messageId)!.input
  assert.deepEqual(input.messages.map(message => message.role), ['user', 'assistant', 'user'])
})

test('drafts, chats and avatars persist, and receipts keep no draft text', t => {
  const c = setup(t)
  assert.deepEqual(c.store.snapshot().threads.map(thread => thread.title), ['Doug', 'Lola', 'Felix', 'Stella'])
  c.store.execute({ id: id(), type: 'draft', threadId: 'dm-doug', text: 'OBSOLETE' })
  c.store.execute({ id: id(), type: 'draft', threadId: 'dm-doug', text: 'Current' })
  c.store.execute({ id: id(), type: 'avatar', agentId: 'doug', avatar: '👩🏽‍🚀' })
  const { threadId } = c.store.execute({ id: crypto.randomUUID(), type: 'create', title: 'Ideas', model: 'Codex · GPT' })
  c.restart()
  const state = c.store.snapshot()
  assert.deepEqual(state.drafts, { 'dm-doug': 'Current' })
  assert.equal(state.agents[0].avatar, '👩🏽‍🚀')
  assert.deepEqual(state.threads.at(-1), { id: threadId, title: 'Ideas', kind: 'chat', agentId: null, model: 'Codex · GPT' })
  assert.equal(JSON.stringify(c.store.db.prepare('SELECT * FROM receipts').all()).includes('OBSOLETE'), false)
})

test('invalid commands change nothing', t => {
  const c = setup(t)
  const before = c.store.snapshot()
  const invalid: [number, unknown][] = [
    [400, null],
    [400, { id: '', type: 'draft', threadId: 'dm-doug', text: 'x' }],
    [400, { id: 'a', type: 'send', threadId: 'dm-doug', text: '  ', model }],
    [400, { id: 'a', type: 'send', threadId: 'dm-doug', text: 'x', model: 'other' }],
    [400, { id: 'a', type: 'avatar', agentId: 'doug', avatar: 'DG' }],
    [400, { id: 'a', type: 'constructor' }],
    [404, { id: 'a', type: 'draft', threadId: 'missing', text: 'x' }],
    [404, { id: 'a', type: 'promote', sourceMessageId: 'missing', title: 'x' }],
  ]
  for (const [status, command] of invalid) assert.throws(() => c.store.execute(command), { status })
  assert.deepEqual(c.store.snapshot(), before)
})

test('a v1 upgrade retains drafts and leaves a restorable v1 snapshot', t => {
  const directory = mkdtempSync(join(tmpdir(), 'glyph-upgrade-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'glyph.sqlite')
  const original = new DatabaseSync(path)
  original.exec(readFileSync(new URL('./migrations/001.sql', import.meta.url), 'utf8'))
  original.exec("PRAGMA user_version=1; INSERT INTO drafts VALUES('dm-doug','Unsaved plan')")
  original.close()
  const store = new Store(path, new FakeProvider(':memory:'))
  assert.equal(store.snapshot().drafts['dm-doug'], 'Unsaved plan')
  assert.deepEqual(store.snapshot().agents[0].tools, ['read','cut'])
  store.close()
  const backup = new DatabaseSync(join(directory, readdirSync(directory).find(file => file.endsWith('.backup'))!))
  assert.equal(backup.prepare('PRAGMA user_version').get()?.user_version, 1)
  assert.equal(backup.prepare('SELECT text FROM drafts').get()?.text, 'Unsaved plan')
  backup.close()
})

test('recover returns a committed receipt or prevents delayed delivery of that ID', t => {
  const { store } = setup(t)
  const send = { type: 'send', id: id(), threadId: 'dm-doug', text: 'Hi', model }
  const receipt = store.execute(send)
  assert.deepEqual(store.execute({ type: 'recover', id: send.id }), receipt)
  const late = { ...send, id: id() }
  assert.deepEqual(store.execute({ type: 'recover', id: late.id }), {})
  assert.throws(() => store.execute(late), { status: 409 })
  assert.equal(store.snapshot().messages.length, 2)
})

test('An import recovers staged files without inheriting access and rejects stale grants in projects', t => {
  const {store} = setup(t)
  const folder = mkdtempSync(join(tmpdir(), 'glyph-import-'))
  t.after(() => rmSync(folder, {recursive: true}))
  store.profiles = new Profiles(folder)
  const command = {type: 'importAgent' as const, id: id(), name:'Kai', role:'Editor', avatar:'🎬',
    instructions:'Review.', skills:[], tools:['cut','read']}
  const seed = store.profiles.create(command)
  const receipt = store.execute(command)
  assert.deepEqual(store.execute(command), receipt)
  assert.equal(store.snapshot().threads.find(th => th.id === receipt.threadId)?.agentId, seed.id)
  const send = {type:'send', threadId:receipt.threadId, text:'Start', model}
  const pending = store.execute({...send, id:id()})
  const project = store.execute({type:'promote', id:id(), title:'Test', sourceMessageId:store.snapshot().messages.at(-2)!.id})
  const grant = {type:'setTool', agentId:seed.id, tool:'read', enabled:true, version:0}
  assert.throws(() => store.execute({...grant, id:id()}), /pending work/)
  const forbidden = (tool:string, threadId?:string) => store.execute({...send, threadId, id:id(), model:'codex/test',
    action:{tool, library:'library', files:[{name:'file', revision:'1'}]}})
  assert.throws(() => forbidden('cut', receipt.threadId), /tool is off/)
  assert.throws(() => forbidden('read', project.threadId), /tool is off/)
  store.execute({id:id(), type:'cancel', messageId:pending.messageId})
  store.pump()
  store.execute({...grant, id:id()})
  store.execute({...grant, id:id(), enabled:false, version:1})
  assert.throws(() => store.execute({...grant, id:id()}), /access changed/)
  assert.throws(() => forbidden('read', project.threadId), /tool is off/)
})

test('J03: a handoff keeps workspace and scoped rules but an unrelated chat cannot request a project fact', t => {
  const c = setup(t)
  const {messageId} = c.store.execute({id:id(), type:'send', threadId:'dm-doug', text:'Plan', model})
  c.finish()
  const {threadId} = c.store.execute({id:id(), type:'promote', sourceMessageId:messageId, title:'Plan'})
  const rule = {type:'memory', version:0, kind:'decision', scope:'project', target:threadId, status:'active', text:'Preserve ending'}
  for (const fields of [{}, {scope:'workspace',target:null,text:'No publishing'}, {scope:'agent',target:'doug',text:'Use bullets'},
    {kind:'fact',text:'Cedar drive'}, {status:'proposed',text:'Private proposal'}]) c.store.execute({...rule,...fields,id:id()})
  c.restart()
  const state = c.store.snapshot()
  const selected = (key?:string) => contextMemory(state.memories,state.threads.find(th=>th.id===key)).map(m=>m.text).sort()
  assert.deepEqual(selected(threadId), ['No publishing','Preserve ending','Use bullets'])
  assert.deepEqual(selected('dm-doug'), ['No publishing','Use bullets'])
  assert.deepEqual(selected('dm-lola'), ['No publishing'])
  const [memoryId] = c.store.searchMemory('cedar')
  assert.ok(memoryId)
  const send = {type:'send',threadId,model:'codex/test',text:'Check',fact:{id:memoryId, version:1}}
  assert.throws(()=>c.store.execute({...send,id:id(),threadId:'dm-doug'}),/active fact/)
  const thread = state.threads.find(th=>th.id===threadId)
  const memory = contextMemory(state.memories,thread,send.fact)
  const confirmedPrompt = livePrompt('codex/test',send.text,state.agents.find(a=>a.id==='doug'),thread,state.messages,'fresh',memory)
  assert.match(confirmedPrompt,/Cedar drive/)
  assert.doesNotMatch(confirmedPrompt,/Private proposal/)
  const queued = c.store.execute({...send,id:id(),history:'fresh',confirmedPrompt})
  const replace = {...rule,id:id(),kind:'fact',memoryId, version:1, text:'Maple drive'}
  c.store.execute(replace)
  assert.throws(()=>c.store.execute({...replace,id:id()}),/changed/)
  assert.deepEqual(c.store.searchMemory('cedar'),[])
  assert.deepEqual(c.store.searchMemory('maple'),[memoryId])
  c.store.pump()
  assert.equal(messageIn(c.store.snapshot(),queued.messageId).status,'canceled')
  assert.equal(launches(c.provider).some(run=>run.runId===queued.messageId),false)
})
