// Native draft recovery with real files and the real client. Expo modules, the UI kit and the host are simulated.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import ts from 'typescript'

const device = globalThis.device = { folder: '', secrets: new Map(), commands: [], online: false, drafts: {}, readFileSync, writeFileSync, existsSync, rmSync, join }
const stubs = {
  'expo-file-system': `export const Paths = { get document() { return device.folder } }
    export class File { constructor(...parts) { this.path = device.join(...parts) } get exists() { return device.existsSync(this.path) }
      textSync() { return device.readFileSync(this.path, 'utf8') } writeSync(text) { device.writeFileSync(this.path, text) } delete() { device.rmSync(this.path) } }`,
  'expo-secure-store': `export const getItemAsync = async key => device.secrets.get(key) ?? null
    export const setItemAsync = async (key, value) => { if (device.locked) throw Error('locked'); device.secrets.set(key, value) }
    export const deleteItemAsync = async key => { device.secrets.delete(key) }`,
  'react-native': 'export const AppState = {}, Linking = {}, Platform = {}, ScrollView = null, TextInput = null, View = null',
  './ui': 'export const Button = null, Logo = null, Txt = null, useColors = null',
}
registerHooks({
  resolve(specifier, context, next) {
    if (stubs[specifier]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]), shortCircuit: true }
    if (specifier === '../contracts') return next('../contracts/index.ts', context)
    if (/^\.\/\w+$/.test(specifier) && context.parentURL?.includes('/client/')) return next(specifier + '.ts', context)
    return next(specifier, context)
  },
  load(url, context, next) {
    if (!url.endsWith('.tsx')) return next(url, context)
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX } })
    return { format: 'module', source: outputText, shortCircuit: true }
  },
})
const { GlyphClient, NEW_CHAT, draftText } = await import('../../client/connection.ts')
const { joinDraft } = await import('../../client/draftStore.ts')
const { openDrafts, pairingDrafts } = await import('../../client/drafts.ts')
const { forget, restore } = await import('../../client/Pair.tsx')

globalThis.fetch = async (url, init) => {
  if (!device.online) throw new TypeError('offline')
  if (url.endsWith('/api/command')) {
    const command = JSON.parse(init.body)
    device.commands.push(command)
    if (command.type === 'draft') device.drafts[command.threadId] = command.text
    return Response.json({ threadId: command.threadId })
  }
  return Response.json({ revision: device.commands.length, agents: [], threads: [], messages: [], memories: [], approvals: [], drafts: { ...device.drafts } })
}

const model = 'Simulated'
let ids = 0
const pair = () => device.secrets.set('glyph.host', JSON.stringify({ baseUrl: 'https://mac.example.ts.net:9443', token: 'a'.repeat(43) }))
const files = () => ['a', 'b'].map(name => join(device.folder, `glyph-drafts-${name}.json`))
const until = async check => { while (!check()) await new Promise(resolve => setTimeout(resolve, 20)) }

/** A new launch sees only the device's files and keychain. */
async function launch(t) {
  const host = await restore()
  const drafts = pairingDrafts()
  const client = new GlyphClient(host, drafts.store, () => `id-${++ids}`)
  const stop = client.start()
  t.after(stop)
  return { drafts, client, stop }
}
function setup(t) {
  device.folder = mkdtempSync(join(tmpdir(), 'glyph-drafts-'))
  t.after(() => rmSync(device.folder, { recursive: true, force: true }))
  Object.assign(device, { secrets: new Map(), commands: [], online: false, locked: false, drafts: {} })
  pair()
}
const texts = drafts => drafts.list().map(({ key, text, sent }) => [key, text, sent])

test('unsynced text returns for review and is never delivered by itself', { timeout: 20_000 }, async t => {
  setup(t)
  const first = await launch(t)
  first.client.store.set('glyph.script.project', 'Unfinished opening')
  first.client.setDraft('dm', 'Half a thought')
  first.client.setDraft(NEW_CHAT, 'A new idea')
  void first.client.startChat(model)
  first.client.setDraft('project', 'Please cut the intro')
  first.client.send('project', model)
  first.client.setDraft('blank', '  ')
  first.stop()

  device.online = true
  device.drafts.dm = 'Newer text from the Mac'
  const second = await launch(t)
  assert.equal(second.client.store.get('glyph.script.project'), 'Unfinished opening')
  assert.deepEqual(texts(second.drafts).sort(), [['dm', 'Half a thought', false], ['new', 'A new idea', true], ['project', 'Please cut the intro', true]])
  await until(() => second.client.getState().status === 'live')
  await new Promise(resolve => setTimeout(resolve, 700))
  assert.deepEqual(device.commands, [])
  assert.equal(draftText(second.client.getState(), 'dm'), 'Newer text from the Mac')

  // Unanswered offers survive another termination. Restoring keeps both texts and only syncs a draft.
  second.stop()
  const third = await launch(t)
  await until(() => third.client.getState().status === 'live')
  const item = third.drafts.list().find(({ key }) => key === 'dm')
  third.client.setDraft('dm', joinDraft(draftText(third.client.getState(), 'dm'), item.text))
  third.drafts.resolve(item)
  await until(() => device.drafts.dm === 'Newer text from the Mac\n\nHalf a thought' && !third.client.getState().outbox.length)
  assert.deepEqual(device.commands.map(({ type }) => type), ['draft'])
  third.stop()
  const fourth = await launch(t)
  assert.deepEqual(fourth.drafts.list().map(({ key }) => key).sort(), ['new', 'project'])
})

test('a save cut short leaves the previous copy', async t => {
  setup(t)
  const { client, stop } = await launch(t)
  client.setDraft('dm', 'one')
  client.setDraft('dm', 'one two')
  stop()
  const newest = files().toSorted((a, b) => JSON.parse(readFileSync(b, 'utf8')).version - JSON.parse(readFileSync(a, 'utf8')).version)[0]
  writeFileSync(newest, readFileSync(newest, 'utf8').slice(0, 30))
  const next = await launch(t)
  assert.deepEqual(texts(next.drafts), [['dm', 'one', false]])
  next.client.setDraft('other', 'later')
  next.stop()
  assert.deepEqual(texts((await launch(t)).drafts), [['dm', 'one', false], ['other', 'later', false]])
})

test('drafts stay with their pairing and forgetting deletes them for good', async t => {
  setup(t)
  const { client, stop } = await launch(t)
  client.setDraft('dm', 'Private')
  assert(files().some(existsSync))
  assert(!files().filter(existsSync).some(file => readFileSync(file, 'utf8').includes('a'.repeat(43))), 'the token stays in the keychain')
  await forget()
  client.setDraft('dm', 'A late write from the old client')
  assert(!files().some(existsSync))
  assert.equal(device.secrets.size, 0)
  stop()

  pair()
  const old = await launch(t)
  old.client.setDraft('dm', 'For the first Mac')
  old.stop()
  openDrafts('another-pairing')
  assert.deepEqual(pairingDrafts().list(), [])
  assert(!files().some(existsSync))
})

test('without a saved pairing, drafts stay in memory', async t => {
  setup(t)
  await forget()
  pair()
  device.locked = true
  const { client } = await launch(t)
  client.setDraft('dm', 'Typed anyway')
  assert.equal(draftText(client.getState(), 'dm'), 'Typed anyway')
  assert(!files().some(existsSync))
})
