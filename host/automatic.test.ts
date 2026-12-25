import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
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
