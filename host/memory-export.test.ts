import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { Memory } from '../contracts/index.ts'
import { Library } from './library.ts'
import { exportMemory } from './memory-export.ts'

const memory = (id: string, version: number, status: Memory['status'], more: Partial<Memory> = {}): Memory =>
  ({ id, version, status, kind: 'fact', scope: 'workspace', target: null, text: `${id} ${version}`, updatedAt: 0, ...more })

async function setup(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'glyph-memory-')))
  t.after(() => rmSync(base, { recursive: true }))
  const drive = join(base, 'drive')
  mkdirSync(join(base, 'data'))
  mkdirSync(drive)
  const library = new Library(join(base, 'data'), false)
  await library['bind'](drive)
  return { base, drive, library }
}

test('exports every revision to a new file in the chosen Library', async t => {
  const { drive, library } = await setup(t)
  const revisions = [
    memory('tone', 1, 'active', { text: 'Old tone' }),
    memory('tone', 10, 'active', {
      kind: 'preference', scope: 'project', target: 'project-1', sourceId: 'turn-7', updatedAt: Date.UTC(2026, 0, 2),
      text: 'Keep it short.\n```\n## Revoked',
    }),
    memory('price', 1, 'active'),
    memory('price', 2, 'revoked'),
    memory('idea', 1, 'active'),
    memory('idea', 2, 'proposed'),
  ]
  const path = await exportMemory(library, revisions)
  assert.equal(dirname(path), join(drive, 'Brain'))
  const text = readFileSync(path, 'utf8')
  assert.deepEqual(text.match(/^(## |###).*/gm), [
    '## Current', '### Memory `tone`', '#### Version 10 (Current)',
    '## Revoked', // Saved text, inside the longer fence checked below.
    '#### Version 1 (Prior)',
    '## Proposed', '### Memory `idea`', '#### Version 2 (Proposed)', '#### Version 1 (Prior)',
    '## Revoked', '### Memory `price`', '#### Version 2 (Revoked)', '#### Version 1 (Prior)',
  ])
  assert.ok(text.includes([
    '- Status: active', '- Kind: preference', '- Scope: project `project-1`', '- Source: `turn-7`',
    '- Updated: 2026-01-02T00:00:00.000Z', '', '````text', 'Keep it short.', '```', '## Revoked', '````', '',
  ].join('\n')))
  assert.ok(text.includes('- Source: not recorded'))

  const second = await exportMemory(library, [])
  assert.notEqual(second, path)
  assert.equal(readFileSync(path, 'utf8'), text)
  assert.equal(readdirSync(join(drive, 'Brain')).length, 2)
})

test('refuses a linked or occupied Brain folder and a missing drive', async t => {
  const { base, drive, library } = await setup(t)
  const outside = join(base, 'outside')
  const brain = join(drive, 'Brain')
  const refused = () => assert.rejects(exportMemory(library, [memory('a', 1, 'active')]), { status: 409 })
  mkdirSync(outside)
  symlinkSync(outside, brain)
  await refused()
  assert.deepEqual(readdirSync(outside), [])
  rmSync(brain)
  writeFileSync(brain, 'mine')
  await refused()
  assert.equal(readFileSync(brain, 'utf8'), 'mine')
  renameSync(drive, join(base, 'away'))
  await refused()
  assert.deepEqual(readdirSync(base).sort(), ['away', 'data', 'outside'])
})
