import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Model, ToolRequest } from '../contracts/index.ts'
import { Library } from './library.ts'
import type { Evidence } from './provider.ts'
import { Runtime } from './runtime.ts'

const bin = ['/opt/homebrew/bin', '/usr/local/bin'].find(path => existsSync(`${path}/ffmpeg`) && existsSync(`${path}/ffprobe`))
const skip = bin ? false : 'ffmpeg is not installed'

// The installed app's layout under a temporary HOME, with a scripted Codex. No real account or library is touched.
async function setup(t: TestContext, hang = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'glyph-runtime-')))
  const temporary = join(home, 'tmp')
  const log = join(home, 'calls.jsonl')
  const directory = join(home, 'Library', 'Application Support', 'local.glyph.os')
  for (const path of [join(home, '.local/bin'), temporary, directory]) mkdirSync(path, { recursive: true })
  const reply = [
    { type: 'item.completed', item: { type: 'agent_message', text: '{"aspect":"square","clips":[{"source":1,"start":1,"end":2}]}' } },
    { type: 'turn.completed' },
  ].map(event => JSON.stringify(event)).join('\n')
  writeFileSync(join(home, '.local/bin/codex'), `#!${process.execPath}
const { appendFileSync, readFileSync, readdirSync, statSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('status')) process.stderr.write('Logged in using ChatGPT\\n')
else {
  const input = readFileSync(0, 'utf8')
  const images = args.filter(arg => arg.startsWith('--image=')).map(arg => arg.slice(8)).map(name => ({
    mode: statSync(name).mode & 0o777, folder: statSync('.').mode & 0o777, start: readFileSync(name).subarray(0, 3).toString('hex') }))
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ input, images, cwd: process.cwd() }) + '\\n')
  if (${hang}) setInterval(() => {}, 1000)
  else process.stdout.write(${JSON.stringify(reply)})
}
`, { mode: 0o755 })
  for (const [name, value] of [['HOME', home], ['TMPDIR', temporary]]) {
    const saved = process.env[name]
    process.env[name] = value
    t.after(() => {
      if (saved === undefined) delete process.env[name]
      else process.env[name] = saved
    })
  }
  const { id, folder } = await new Library(directory, true).info()
  execFileSync(`${bin}/ffmpeg`, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(folder, 'clip.mp4')])
  const runtime = new Runtime(directory)
  t.after(() => {
    runtime.close()
    rmSync(home, { recursive: true, force: true })
  })
  const { files } = await new Library(directory, true).info()
  const action: ToolRequest = { tool: 'cut', library: id, files: files.map(({ name, revision }) => ({ name, revision: revision! })) }
  return {
    runtime, action, folder, temporary,
    calls: () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line)) : [],
    async send(action: ToolRequest, model: Model = 'Codex · ChatGPT') {
      runtime.launch('run', { action, model, prompt: 'Cut this', agent: null, messages: [] })
      let evidence: Evidence | null
      while ((evidence = runtime.lookup('run'))?.state === 'running') await sleep(20, undefined, { signal: t.signal })
      return evidence as any
    },
  }
}

test('frames reach Codex only after an explicit opt-in', { skip, timeout: 60_000 }, async t => {
  const { action, calls, send, temporary } = await setup(t)
  const plain = await send(action)
  assert.equal(plain.state, 'completed')
  assert.deepEqual(calls()[0].images, [])
  assert.doesNotMatch(calls()[0].input, /attached still frames/)

  const shared = await send({ ...action, visuals: true })
  assert.equal(shared.result.error, undefined)
  assert.ok(shared.result.artifact)
  const call = calls()[1]
  assert.deepEqual(call.images, Array(4).fill({ mode: 0o600, folder: 0o700, start: 'ffd8ff' }))
  const listed = [0.25, 0.75, 1.25, 1.75].map((at, index) => ({ image: index + 1, source: 1, at }))
  assert.ok(call.input.startsWith('Cut this') && call.input.includes(JSON.stringify(listed)))
  assert.deepEqual(readdirSync(temporary), [])
})

test('refuses to share frames with another route, tool or changed file', { skip, timeout: 60_000 }, async t => {
  const { action, calls, folder, send, temporary } = await setup(t)
  const visuals = { ...action, visuals: true as const }
  // Without a named route, sharing was agreed for direct Codex. A model switch must not redirect it.
  for (const model of ['Claude Code', 'Google · Antigravity', 'paseo/codex/gpt-test', 'paseo/claude/test'] as Model[]) {
    assert.match((await send(visuals, model)).error, /not shared with this model/, model)
  }
  for (const [visualsTo, model] of [['claude', 'Codex · ChatGPT'], ['paseo/claude', 'claude/test'], ['paseo/claude', 'paseo/codex/test'], ['codex', 'paseo/codex/test']] as const) {
    assert.match((await send({ ...visuals, visualsTo }, model)).error, /not shared with this model/, visualsTo + ' ' + model)
  }
  assert.match((await send({ ...visuals, tool: 'read' })).error, /not shared with this model/)
  assert.match((await send({ ...visuals, tool: 'auto', files: [{ name: 'notes.md', revision: '1' }] })).error, /not shared with this model/)
  assert.match((await send({ ...visuals, library: 'other' })).error, /library folder has changed/)
  assert.equal((await send({ ...visuals, files: [{ name: '../clip.mp4', revision: 'x' }] })).state, 'failed')
  utimesSync(join(folder, 'clip.mp4'), 1, 1)
  assert.match((await send(visuals)).error, /files changed/)
  assert.deepEqual(calls(), [])
  assert.deepEqual(readdirSync(temporary), [])
})

test('cancelling a shared turn removes its frames', { skip, timeout: 60_000 }, async t => {
  const { action, calls, runtime, temporary } = await setup(t, true)
  runtime.launch('run', { action: { ...action, visuals: true }, model: 'Codex · ChatGPT', prompt: 'Cut this', agent: null, messages: [] })
  while (!calls().length) await sleep(20, undefined, { signal: t.signal })
  assert.ok(existsSync(join(calls()[0].cwd, 'image-1.jpg')))
  runtime.cancel('run')
  while (readdirSync(temporary).length) await sleep(20, undefined, { signal: t.signal })
})

test('canceling a specialist stops the handoff before the lead receives any prompt', {skip, timeout:15000}, async t => {
  const {runtime,calls,temporary} = await setup(t,true)
  runtime.launch('consult', {
    agent:null, messages:[], model:'codex/test', prompt:'Private lead instructions',
    specialist:{name:'Lola',model:'codex/test',prompt:'Review this hook'},
  })
  while (!calls().length) await sleep(20,undefined,{signal:t.signal})
  runtime.cancel('consult')
  while (readdirSync(temporary).length) await sleep(20,undefined,{signal:t.signal})
  assert.deepEqual(calls().map(call=>call.input), ['Review this hook'])
  assert.equal(runtime.lookup('consult'), null)
})
