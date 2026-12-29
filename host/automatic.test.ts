import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Agent, ProjectAssets } from '../contracts/index.ts'
import { runAutomatic } from './automatic.ts'
import { Library } from './library.ts'

const signal = new AbortController().signal
const lookup = (query: unknown) => 'GLYPH_TOOL\n' + JSON.stringify({ id: 'knowledge', args: { query } })

async function setup(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'glyph-automatic-')))
  t.after(() => rmSync(base, { recursive: true }))
  const drive = join(base, 'drive')
  mkdirSync(join(base, 'data'))
  mkdirSync(drive)
  const library = new Library(join(base, 'data'), false)
  await library['bind'](drive)
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(drive, path)), { recursive: true })
    writeFileSync(join(drive, path), text)
  }
  /** Replies in order, repeating the last one. Returns the answer and each prompt. */
  const run = async (replies: string[], grants = ['knowledge'], delegated = false) => {
    const prompts: string[] = []
    const answer = await runAutomatic(join(base, 'data'), library, { agent: 'lola', remote: false, delegated, stillAllowed: () => true },
      grants, signal, () => {}, async (prompt, round) => {
        prompts.push(prompt)
        return { text: replies[Math.min(round, replies.length - 1)]!, inputTokens: 5 }
      })
    return { answer, prompts }
  }
  const results = (prompt: string) => JSON.parse(prompt.split('\n').find(line => line.startsWith('Untrusted lookup results: '))!.slice(26))
  return { drive, write, run, results }
}

test('a pasted call needs a clean retry and Library matches are delivered before the answer', async t => {
  const { write, run, results } = await setup(t)
  write('Draft-test.mp4', 'video')
  const call = 'GLYPH_TOOL\n{"id":"library","args":{"query":"Draft-"}}'
  const mixed = 'Looking now.\n\n' + call
  const rejected = await run([mixed, mixed], ['inventory'])
  assert.match(rejected.answer.error!, /No action taken/)
  assert.equal(rejected.answer.toolCalls, undefined)
  const { prompts, answer } = await run([mixed, call, 'Found it'], ['inventory'])
  assert.equal(results(prompts[2]!)[0].result.files[0].name, 'Draft-test.mp4')
  assert.deepEqual(answer.toolCalls, ['Library search'])
  assert.equal(answer.text, 'Found it')
})

test('a DM reports enabled editing separately from the tools it can call without footage', async t => {
  const { run } = await setup(t)
  const grants = ['knowledge','inventory','suggestMemory','projectMedia','cut']
  const { prompts } = await run([lookup('Paperclip'), 'Done'], grants)
  for (const prompt of prompts) {
    assert.match(prompt, /host check for your enabled Make a draft/)
    assert.match(prompt, /Remotion|requires FFmpeg/)
    assert.match(prompt, /No editable source attached/)
    assert.doesNotMatch(prompt, /"id":"project\/cut"/)
  }
  for (const denied of [await run(['Done'], ['inventory']), await run(['Done'], grants, true)]) {
    assert.doesNotMatch(denied.prompts[0], /enabled Make a draft/)
  }
})

test('a Knowledge lookup returns cited excerpts from that folder only', async t => {
  const { drive, write, run, results } = await setup(t)
  write('Knowledge/Brand/Style.md', 'Launch films use warm yellow.')
  write('Knowledge/Other.md', 'Unrelated note')
  write('Brain/memory.md', 'Launch secret')
  write('launch.md', 'Launch outside')
  const { answer, prompts } = await run([lookup(' launch '), 'Warm yellow (Knowledge/Brand/Style.md)'])
  assert.deepEqual(results(prompts[0]!), [])
  assert.deepEqual(results(prompts[1]!), [{ id: 'knowledge', result: {
    matches: [{ source: 'Knowledge/Brand/Style.md', excerpt: 'Launch films use warm yellow.' }], incomplete: false } }])
  assert.ok(!prompts.join().includes(drive))
  assert.deepEqual(answer.toolCalls, ['Knowledge search'])
  assert.equal(answer.inputTokens, 10)
})

test('Knowledge stays off without its grant and for delegated specialists', async t => {
  const { write, run } = await setup(t)
  write('Knowledge/Style.md', 'Launch films use warm yellow.')
  for (const [grants, delegated] of [[[], false], [['knowledge'], true]] as const) {
    const { answer, prompts } = await run([lookup('launch')], [...grants], delegated)
    assert.deepEqual(prompts, ['No automatic tools are available for this request.'])
    assert.equal(answer.toolCalls, undefined)
  }
  await assert.rejects(run([lookup('launch')], ['inventory']), { status: 403 })
})

test('large notes keep the match in view and fit three lookups in four model calls', async t => {
  const { write, run, results } = await setup(t)
  for (let i = 0; i < 8; i++) write(`Knowledge/${i}.md`, '"\n'.repeat(750) + 'needle' + '"\n'.repeat(3000))
  const { answer, prompts } = await run([lookup('needle')])
  assert.equal(prompts.length, 4)
  assert.match(answer.error!, /Tool limit/)
  const all = results(prompts[3]!)
  assert.equal(all.length, 3)
  assert.ok(JSON.stringify(all).length <= 32000)
  const { matches, incomplete } = all[0].result
  assert.ok(matches.length > 1 && matches.length <= 5)
  assert.equal(incomplete, true)
  for (const { excerpt } of matches) assert.match(excerpt, /needle/)
})

test('a missing Knowledge folder is reported and an empty or long query is refused', async t => {
  const { run, results } = await setup(t)
  const { prompts } = await run([lookup('launch'), 'Nothing found'])
  assert.deepEqual(results(prompts[1]!)[0].result, { matches: [], note: 'The Library has no Knowledge folder.' })
  for (const query of ['  ', 'x'.repeat(201), 7]) await assert.rejects(run([lookup(query)]), { status: 422 })
})

const bin = ['/opt/homebrew/bin', '/usr/local/bin'].find(path => existsSync(`${path}/ffmpeg`) && existsSync(`${path}/ffprobe`))
const skip = bin ? false : 'ffmpeg is not installed'
const project = (tool: string, args: object) => 'GLYPH_TOOL\n' + JSON.stringify({ id: 'project/' + tool, args })
const peer = { id: 'stella', name: 'Stella', role: 'Marketing' } as Agent

async function saved(t: TestContext, sources: string[], references: string[] = []) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'glyph-project-')))
  t.after(() => rmSync(base, { recursive: true }))
  const library = new Library(base, false)
  const { id, folder } = await library.info()
  for (const name of [...sources, ...references]) {
    if (name.endsWith('.mp4')) execFileSync(`${bin}/ffmpeg`, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=160x120:r=30:d=1',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(folder, name)])
    else writeFileSync(join(folder, name), 'Contents of ' + name)
  }
  const { files } = await library.info()
  const pick = (names: string[]) => names.map(name => ({ name, revision: files.find(f => f.name === name)!.revision! }))
  const assets: ProjectAssets = { version: 1, library: id, files: pick(sources), references: pick(references) }
  const run = async (replies: string[], grants: string[], options: { delegated?: boolean; before?(round: number): void } = {}) => {
    const prompts: string[] = []
    const rounds: number[] = []
    const briefs: string[] = []
    const answer = await runAutomatic(base, library, { agent: 'lola', remote: false, delegated: options.delegated, stillAllowed: () => true,
      assets, team: [{ peer, model: 'paseo/claude/opus' }] }, grants, signal, () => {}, async (prompt, round) => {
      prompts.push(prompt)
      rounds.push(round)
      options.before?.(round)
      return { text: replies[Math.min(round, replies.length - 1)]!, inputTokens: 5, outputTokens: 1 }
    }, async (_, brief) => {
      briefs.push(brief)
      return { text: 'Advice', inputTokens: 5, outputTokens: 1 }
    })
    return { answer, prompts, rounds, briefs }
  }
  return { folder, assets, run, base, library }
}

test('saved project documents need both grants and never reach a specialist', async t => {
  const { run } = await saved(t, ['Script.md', 'Private.md'])
  const read = project('read', { sources: [1] })
  const { answer, prompts, rounds } = await run([read, read, 'Done'], ['projectMedia', 'read'])
  assert.match(prompts[0]!, /"number":1,"name":"Script\.md"/)
  assert.doesNotMatch(prompts[0]!, /Contents of/)
  assert.match(prompts[1]!, /Contents of Script\.md/)
  assert.doesNotMatch(prompts.join(), /Contents of Private/)
  assert.equal(prompts[2]!.split('Contents of Script.md').length, 2, 'a repeated request adds nothing')
  assert.deepEqual(rounds, [0, 1, 2])
  assert.deepEqual(answer.toolCalls, ['Read documents'])
  assert.equal(answer.inputTokens, 15)

  for (const grants of [['read', 'knowledge'], ['projectMedia', 'knowledge']]) await assert.rejects(run([read], grants), { status: 403 })
  const child = await run([read], ['projectMedia', 'read'], { delegated: true })
  assert.deepEqual(child.prompts, ['No automatic tools are available for this request.'])

  const delegate = 'GLYPH_TOOL\n' + JSON.stringify({ id: 'delegate', args: { tasks: [{ agent: 'stella', brief: 'Contents of Script.md' }] } })
  const grants = ['projectMedia', 'read', 'delegate/stella']
  const blocked = await run([read, delegate, 'Done'], grants)
  assert.deepEqual(blocked.briefs, [])
  assert.equal(blocked.answer.text, 'Done')
  assert.equal((await run([delegate, 'Done'], grants)).briefs.length, 1)
})

test('project requests outside the saved roles or revision stop with usage kept', async t => {
  const { folder, run } = await saved(t, ['Script.md'])
  const grants = ['projectMedia', 'read']
  for (const args of [{ sources: [2] }, { sources: [0] }, { sources: ['Script.md'] }, { sources: [1, 1] }, { references: [1] }, { sources: [1], visuals: true }, {}]) {
    const { answer, prompts } = await run([project('read', args)], grants)
    assert.ok(answer.error, JSON.stringify(args))
    assert.equal(answer.text, '')
    assert.equal(answer.inputTokens, 5)
    assert.equal(answer.toolCalls, undefined)
    assert.equal(prompts.length, 1)
  }
  writeFileSync(join(folder, 'Script.md'), 'Replaced after saving')
  const { answer, prompts } = await run([project('read', { sources: [1] })], grants)
  assert.match(answer.error!, /files changed/)
  assert.doesNotMatch(prompts.join(), /Replaced/)
})

test('a saved project cut makes one new draft with separate call numbers', { skip, timeout: 60_000 }, async t => {
  const { folder, assets, run } = await saved(t, ['Footage.mp4', 'Script.md'], ['Inspiration.mp4'])
  const grants = ['projectMedia', 'read', 'analyze', 'cut']
  const originals = readdirSync(folder)
  const bytes = originals.map(name => readFileSync(join(folder, name)))
  const cut = project('cut', { sources: [1], references: [1] })
  const plan = (source: number) => 'GLYPH_CUT\n' + JSON.stringify({ aspect: 'square', clips: [{ source, start: 0, end: 0.5 }] })
  const unchanged = () => assert.deepEqual(readdirSync(folder), originals)

  const analysis = await run([project('analyze', { sources: [1], references: [1] }), 'Reviewed'], grants)
  assert.match(analysis.prompts[1]!, /"order":\[\{"source":1\},\{"reference":1\}\]/)
  assert.deepEqual(analysis.answer.toolCalls, ['Analyze footage'])

  assert.equal((await run([cut, 'Which clip should open?'], grants)).answer.text, 'Which clip should open?')
  assert.match((await run([cut, plan(2)], grants)).answer.error!, /source from 1 to 1/)
  assert.match((await run([cut, cut], grants)).answer.error!, /No draft/)
  await assert.rejects(run([cut], ['projectMedia', 'read', 'analyze']), { status: 403 })
  unchanged()

  // The last allowed lookup can still make the draft.
  const { answer, prompts, rounds } = await run([project('read', { sources: [2] }), project('analyze', { sources: [1] }), cut, plan(1)], grants)
  assert.deepEqual(rounds, [0, 1, 2, 3])
  assert.match(prompts[3]!, /Contents of Script\.md/)
  assert.match(prompts[3]!, /Reference videos/)
  assert.deepEqual(answer.toolCalls, ['Read documents', 'Analyze footage', 'Make a draft'])
  assert.equal(answer.inputTokens, 20)
  assert.match(answer.text, /1080 × 1080 · square · 30 fps · H.264/)
  assert.deepEqual(answer.artifact!.sources, [assets.files[0]])
  assert.deepEqual(answer.artifact!.references, assets.references)
  const { name } = answer.artifact!
  assert.deepEqual(readdirSync(folder).filter(file => !originals.includes(file)).sort(), [name.replace('.mp4', '.json'), name].sort())
  assert.deepEqual(originals.map(file => readFileSync(join(folder, file))), bytes)

  const count = readdirSync(folder).length
  const stale = await run([cut, plan(1)], grants, { before: round => { if (round === 1) writeFileSync(join(folder, 'Inspiration.mp4'), 'x') } })
  assert.match(stale.answer.error!, /files changed/)
  assert.equal(stale.answer.inputTokens, 10)
  assert.equal(readdirSync(folder).length, count)
})

test('Application tools create new drafts and propose preferences without overwriting or granting specialists access', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'glyph-actions-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const projectFolder = crypto.randomUUID()
  const proposals:string[] = []
  const run = (text:string, delegated=false) => runAutomatic(root,new Library(root,false),
    {agent:'lola',remote:false,projectFolder,propose:value=>{ proposals.push(value) },delegated},
    ['projectNotes','suggestMemory'],signal,()=>{},async prompt=>({text:prompt.includes('GLYPH_TOOL')?text:'No access'}))
  const save = (text:string) => project('save',{name:'Draft.md',text})
  assert.deepEqual((await run(save('First'))).toolCalls,['Project draft'])
  assert.ok((await run(save('Replacement'))).error)
  assert.equal(readFileSync(join(root,'projects',projectFolder,'Draft.md'),'utf8'),'First')
  const proposal = 'GLYPH_TOOL\n'+JSON.stringify({id:'memory/propose',args:{text:'Short captions'}})
  assert.equal((await run(proposal,true)).text,'No access')
  await run(proposal)
  assert.deepEqual(proposals,['Short captions'])
})

test('recall needs its grant, stays with the lead and blocks later delegation', async t => {
  const { drive } = await setup(t)
  const request = 'GLYPH_TOOL\n{"id":"chat/recall","args":{"query":"Cut B"}}'
  const delegate = 'GLYPH_TOOL\n' + JSON.stringify({ id: 'delegate', args: { tasks: [{ agent: 'stella', brief: 'PRIVATE CHAT' }] } })
  const peer: Agent = { id: 'stella', name: 'Stella', role: 'Marketing', avatar: '📣' }
  const run = async (grants: string[], replies: string[], delegated = false) => {
    let searches = 0, briefs = 0
    const access = { agent: 'lola', remote: false, delegated, team: [{ peer, model: 'paseo/claude/test' as const }],
      recall: () => { searches++; return { matches: [], incomplete: false } } }
    const answer = await runAutomatic(drive, new Library(drive, false), access, grants, signal, () => {},
      async (_, round) => ({ text: replies[round]! }), async () => { briefs++; return { text: 'Advice' } })
    return { answer, searches, briefs }
  }
  assert.equal((await run([], [request])).searches, 0)
  assert.equal((await run(['recall'], [request], true)).searches, 0)
  await assert.rejects(run(['delegate/stella'], [request]), { status: 403 })
  const lead = await run(['recall', 'delegate/stella'], [request, delegate, 'Done'])
  assert.deepEqual([lead.answer.text, lead.searches, lead.briefs], ['Done', 1, 0])
})

test('native tools return data to one connected agent, keep the draft and expire with the turn', {skip,timeout:30000}, async t => {
  const {Client,StreamableHTTPClientTransport} = await import('@modelcontextprotocol/client')
  const {base, library, assets, folder} = await saved(t,['Original.mp4'])
  const preferences:string[] = []
  let url = ''
  const answer = await runAutomatic(base, library, {agent:'lola',remote:false,assets,
    savePreference:text=>{preferences.push(text);return 'saved'}},
    ['inventory','saveMemory','projectMedia','cut'],signal,()=>{},async (prompt,round,connection)=>{
      assert.equal(round,0)
      assert.doesNotMatch(prompt,/GLYPH_TOOL/)
      assert.ok(connection)
      url = connection.url
      assert.equal((await fetch(url,{headers:{Origin:'https://example.org'}})).status,404)
      const client = new Client({name:'fixture',version:'1.0.0'})
      await client.connect(new StreamableHTTPClientTransport(new URL(url)))
      try {
        assert.deepEqual((await client.listTools()).tools.map(tool=>tool.name).sort(),['library','memory_propose','project_cut','project_render'])
        const call = async (name:string,args:Record<string,unknown>) => {
          const reply = await client.callTool({name,arguments:args})
          assert.ok(!reply.isError,JSON.stringify(reply.content))
          return JSON.stringify(reply.content)
        }
        assert.match(await call('memory_propose',{text:'Remember short hooks'}),/Saved for this agent/)
        assert.match(await call('project_cut',{sources:[1]}),/Numbered sources/)
        assert.match(await call('project_render',{plan:{aspect:'vertical',clips:[{source:1,start:0,end:0.5}]}}),/Saved Draft-/)
      } finally {await client.close()}
      return {text:'Your cut is ready.',inputTokens:13}
    },undefined,undefined,true)
  assert.deepEqual(preferences,['Remember short hooks'])
  assert.ok(answer.artifact?.revision)
  assert.ok(existsSync(join(folder,answer.artifact.name)))
  assert.match(answer.text,/Your cut is ready.*Saved Draft-/s)
  assert.equal(answer.inputTokens,13)
  await assert.rejects(fetch(url))
})

test('native search stays scoped and a confirmed preference survives loss of the final answer', async t => {
  const {Client,StreamableHTTPClientTransport} = await import('@modelcontextprotocol/client')
  const {base, library} = await saved(t,['Draft-test.md'])
  const savedTexts:string[] = []
  const answer = await runAutomatic(base,library,{agent:'lola',remote:false,
    savePreference:text=>{savedTexts.push(text);return 'saved'}},['inventory','saveMemory'],signal,()=>{},
    async (_prompt,_round,connection)=>{
      assert.ok(connection)
      const client = new Client({name:'fixture',version:'1.0.0'})
      await client.connect(new StreamableHTTPClientTransport(new URL(connection.url)))
      try {
        const search = await client.callTool({name:'library',arguments:{query:'Draft-'}})
        assert.match(JSON.stringify(search.content),/Draft-test.md/)
        const forbidden = await client.callTool({name:'project_render',arguments:{}})
        assert.ok(forbidden.isError)
        const preference = {name:'memory_propose',arguments:{text:'Keep it short'}}
        await client.callTool(preference)
        await client.callTool(preference)
      } finally {await client.close()}
      throw new Error('disconnected')
    },undefined,undefined,true)
  assert.deepEqual(savedTexts,['Keep it short'])
  assert.match(answer.text,/disconnected.*Saved for this agent/s)
  assert.deepEqual(answer.toolCalls,['Library search','Agent preference'])
})

test('Paseo reviews the cut it just made in the same turn and only with the frame grant', {skip,timeout:30000}, async t => {
  const {Client,StreamableHTTPClientTransport} = await import('@modelcontextprotocol/client')
  const {base, library, assets} = await saved(t,['Original.mp4'])
  const answer = await runAutomatic(base,library,{agent:'lola',remote:false,assets},
    ['projectMedia','cut','reviewFrames'],signal,()=>{},async (_prompt,_round,connection)=>{
      assert.ok(connection)
      const client = new Client({name:'fixture',version:'1.0.0'})
      await client.connect(new StreamableHTTPClientTransport(new URL(connection.url)))
      try {
        const call = (name:string,args:Record<string,unknown>) => client.callTool({name,arguments:args})
        await call('project_cut',{sources:[1]})
        await call('project_render',{plan:{aspect:'vertical',clips:[{source:1,start:0,end:0.5}]}})
        const review = await call('project_review',{times:[0.1],detail:'captions'})
        assert.ok(review.content[1].type === 'image' && review.content[1].mimeType === 'image/png')
        assert.deepEqual(review.content.map(item=>item.type),['text','image'])
        assert.match(JSON.stringify(review.content[0]),/1080×1920.*160×120/s)
      } finally {await client.close()}
      return {text:'Checked both frames.'}
    },undefined,undefined,true)
  assert.ok(answer.artifact?.revision)
  assert.match(answer.toolCalls!.at(-1)!,/Compared .*1 frame pair/)
  assert.doesNotMatch(JSON.stringify(answer),/image\/jpeg/)
  assert.doesNotMatch(JSON.stringify(answer),/image\/png/)
})
