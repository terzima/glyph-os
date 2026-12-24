import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { Agent, Command } from '../contracts/index.ts'
import { Profiles } from './profiles.ts'

type Change = Extract<Command, { type: 'profile' }>
const doug: Agent = { id: 'doug', name: 'Doug', role: 'Chief of staff', avatar: '🧭' }

function setup(t: TestContext) {
  const outside = mkdtempSync(join(tmpdir(), 'glyph-profiles-'))
  t.after(() => rmSync(outside, { recursive: true }))
  const root = join(outside, 'agents')
  const profiles = new Profiles(root)
  const change = (agent: Agent, fields: Partial<Change> = {}): Change => ({
    id: 'c', type: 'profile', agentId: agent.id, version: agent.profile!.version, name: agent.name, role: agent.role,
    avatar: agent.avatar, instructions: agent.profile!.instructions, skills: agent.profile!.skills, ...fields,
  })
  return { outside, root, profiles, change, file: (...path: string[]) => join(root, 'doug', ...path) }
}

test('a moved built-in profile stays missing after restart', t => {
  const { profiles, root, outside, file } = setup(t)
  profiles.read(doug)
  renameSync(file(), join(outside, 'saved'))
  assert.match(new Profiles(root).read(doug).profile!.error!, /Restore/)
  assert.equal(existsSync(file()), false)
})

const hidden = (root: string) =>
  (readdirSync(root, { recursive: true }) as string[]).filter(path => path.includes('.glyph-'))

test('seeds four distinct private profiles once and keeps outside edits', t => {
  const { root, profiles, file } = setup(t)
  const agents = ['doug', 'lola', 'felix', 'stella'].map(id => profiles.read({ ...doug, id }))
  for (const { profile } of agents) {
    assert.equal(profile!.error, undefined)
    assert.equal(profile!.skills.length, 1)
  }
  assert.equal(new Set(agents.map(agent => agent.profile!.instructions)).size, 4)
  assert.equal(statSync(root).mode & 0o777, 0o700)
  for (const path of readdirSync(root, { recursive: true }) as string[]) {
    assert.equal(statSync(join(root, path)).mode & 0o077, 0, path)
  }

  writeFileSync(file('AGENTS.md'), 'Mine')
  writeFileSync(file('automations', 'evening.md'), 'PRIVATE')
  mkdirSync(file('skills', 'from-terminal'))
  writeFileSync(file('skills', 'from-terminal', 'SKILL.md'), 'Do it')
  const read = new Profiles(root).read({ ...doug, name: 'Database name' })
  assert.equal(read.name, 'Doug')
  assert.equal(read.profile!.instructions, 'Mine')
  assert.deepEqual(read.profile!.automations, ['evening.md'])
  assert.deepEqual(read.profile!.skills.map(skill => skill.id), ['daily-brief', 'from-terminal'])
  assert.doesNotMatch(JSON.stringify(read), /PRIVATE/)
})

test('save edits and creates files while keeping unknown and omitted ones', t => {
  const { root, profiles, change, file } = setup(t)
  profiles.read(doug)
  writeFileSync(file('agent.json'), JSON.stringify({ name: 'Doug', role: 'Chief', avatar: '🧭', custom: { keep: 1 } }))
  writeFileSync(file('notes.txt'), 'keep')
  writeFileSync(file('skills', 'daily-brief', 'extra.txt'), 'keep')
  const before = profiles.read(doug)
  const input = change(before, { name: ' Dee ', instructions: 'New\r\n', skills: [{ id: 'new-skill', text: 'Text' }] })
  const saved = profiles.save(doug, input)
  assert.equal(saved.name, 'Dee')
  assert.notEqual(saved.profile!.version, before.profile!.version)
  assert.deepEqual(saved, profiles.read(doug))
  assert.deepEqual(saved.profile!.skills, [...before.profile!.skills, { id: 'new-skill', text: 'Text' }])
  assert.equal(readFileSync(file('AGENTS.md'), 'utf8'), 'New\r\n')
  assert.deepEqual(JSON.parse(readFileSync(file('agent.json'), 'utf8')).custom, { keep: 1 })
  assert.equal(readFileSync(file('notes.txt'), 'utf8'), 'keep')
  assert.equal(readFileSync(file('skills', 'daily-brief', 'extra.txt'), 'utf8'), 'keep')
  assert.equal(statSync(file('skills', 'new-skill', 'SKILL.md')).mode & 0o777, 0o600)
  assert.deepEqual(hidden(root), [])

  assert.deepEqual(profiles.save(doug, input), saved, 'an identical retry succeeds')
  assert.throws(() => profiles.save(doug, { ...input, instructions: 'Other' }), { status: 409 })
})

test('model preferences are optional, portable and removable', t => {
  const { outside, profiles, change, file } = setup(t)
  const plain = profiles.read(doug)
  const original = readFileSync(file('agent.json'), 'utf8')
  assert.doesNotMatch(original, /Model/)
  assert.equal('defaultModel' in plain.profile! || 'consultModel' in plain.profile!, false)
  profiles.save(doug, change(plain, { instructions: 'Edited' }))
  assert.equal(readFileSync(file('agent.json'), 'utf8'), original, 'an unrelated save adds no preference')

  writeFileSync(file('agent.json'), JSON.stringify({ ...JSON.parse(original), custom: 1 }))
  const open = profiles.read(doug)
  const chosen = { defaultModel: 'paseo/claude/claude-test', consultModel: 'codex/gpt-test' } as const
  const input = change(open, chosen)
  const saved = profiles.save(doug, input)
  assert.deepEqual([saved.profile!.defaultModel, saved.profile!.consultModel], [chosen.defaultModel, chosen.consultModel])
  assert.notEqual(saved.profile!.version, open.profile!.version)
  assert.deepEqual(profiles.save(doug, input), saved, 'an identical retry succeeds')
  assert.throws(() => profiles.save(doug, change(open)), { status: 409 }, 'a stale save cannot clear them')

  const moved = join(outside, 'moved')
  mkdirSync(moved)
  cpSync(file(), join(moved, 'doug'), { recursive: true })
  const copy = new Profiles(moved).read(doug).profile!
  assert.deepEqual([copy.defaultModel, copy.consultModel], [chosen.defaultModel, chosen.consultModel])

  const cleared = profiles.save(doug, change(saved, { consultModel: chosen.consultModel }))
  assert.equal('defaultModel' in cleared.profile!, false)
  assert.equal(cleared.profile!.consultModel, chosen.consultModel)
  assert.deepEqual(JSON.parse(readFileSync(file('agent.json'), 'utf8')), { ...JSON.parse(original), custom: 1, consultModel: chosen.consultModel })
  assert.equal(profiles.save(doug, change(cleared, { defaultModel: 'Claude · Opus' })).profile!.defaultModel, 'Claude · Opus', 'demo models are allowed')
})

test('unusable model preferences never reach a chat', t => {
  const { profiles, change, file } = setup(t)
  const open = profiles.read(doug)
  const original = readFileSync(file('agent.json'), 'utf8')
  const invalid = [
    ...['', 'unknown', 'codex/', 'codex/--flag', 'codex/a/b', 'other/model', 'paseo/google/x', null, 1, ['codex/x']].map(defaultModel => ({ defaultModel })),
    ...['paseo/codex/gpt-test', 'google/gemini-test', 'Claude · Opus', 'unknown', null].map(consultModel => ({ consultModel })),
  ]
  for (const fields of invalid) {
    const label = JSON.stringify(fields)
    assert.throws(() => profiles.save(doug, change(open, fields as Partial<Change>)), { status: 400 }, label)
    assert.equal(readFileSync(file('agent.json'), 'utf8'), original, label)
    writeFileSync(file('agent.json'), JSON.stringify({ ...JSON.parse(original), ...fields }))
    const read = profiles.read(doug).profile!
    assert.ok(read.error, label)
    assert.equal(read.defaultModel ?? read.consultModel, undefined, label)
    writeFileSync(file('agent.json'), original)
  }
  assert.deepEqual(profiles.read(doug), open)
})

test('any outside edit makes an open version stale and survives', t => {
  const { profiles, change, file } = setup(t)
  for (const path of [['AGENTS.md'], ['agent.json'], ['skills', 'daily-brief', 'SKILL.md']]) {
    const open = profiles.read(doug)
    const edited = `${readFileSync(file(...path), 'utf8')}\n`
    writeFileSync(file(...path), edited)
    assert.throws(() => profiles.save(doug, change(open, { instructions: 'Lost' })), { status: 409 })
    assert.equal(readFileSync(file(...path), 'utf8'), edited)
  }
})

test('invalid input is rejected before anything is written', t => {
  const { profiles, change, file } = setup(t)
  const open = profiles.read(doug)
  const skills = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `s${i}`, text: 'x' }))
  const invalid: Partial<Record<keyof Change, unknown>>[] = [
    { agentId: 'lola' }, { name: ' ' }, { name: 'x'.repeat(61) }, { name: 'a\nb' }, { role: 'x'.repeat(101) }, { avatar: 'DG' },
    { instructions: 'x'.repeat(16_001) }, { instructions: '\ud800' }, { instructions: 1 }, { skills: null }, { skills: [null] },
    { skills: [{ id: 'a', text: 'x'.repeat(8_001) }] }, { skills: [{ id: 'a', text: '' }] },
    { skills: [{ id: 'a', text: 'x' }, { id: 'a', text: 'y' }] }, { skills: skills(13) }, { skills: skills(12) },
    ...['../x', 'A', 'a--b', '-a', 'a/b', '.', '', 'a\n', 'x'.repeat(65)].map(id => ({ skills: [{ id, text: 'x' }] })),
  ]
  for (const fields of invalid) {
    assert.throws(() => profiles.save(doug, change(open, fields as Partial<Change>)), { status: 400 }, JSON.stringify(fields).slice(0, 80))
  }
  assert.deepEqual(profiles.read(doug), open)
  assert.deepEqual(readdirSync(file('skills')), ['daily-brief'])
  assert.equal(profiles.save(doug, change(open, { instructions: 'x'.repeat(16_000), skills: skills(11) })).profile!.skills.length, 12)
})

test('links and unusual files never expose or change outside data', t => {
  const { outside, root, profiles, change, file } = setup(t)
  const secret = join(outside, 'secret')
  mkdirSync(secret)
  for (const name of ['AGENTS.md', 'SKILL.md', 'agent.json']) writeFileSync(join(secret, name), 'SECRET')
  const cases: [string, (path: string) => void][] = [
    ['AGENTS.md', path => symlinkSync(join(secret, 'AGENTS.md'), path)],
    ['AGENTS.md', path => linkSync(join(secret, 'AGENTS.md'), path)],
    ['AGENTS.md', path => execFileSync('mkfifo', [path])],
    ['agent.json', path => symlinkSync(join(secret, 'agent.json'), path)],
    ['skills', path => symlinkSync(secret, path)],
    ['skills/daily-brief', path => symlinkSync(secret, path)],
    ['skills/daily-brief/SKILL.md', path => symlinkSync(join(secret, 'SKILL.md'), path)],
    ['automations', path => symlinkSync(secret, path)],
    ['', path => symlinkSync(secret, path)],
  ]
  const open = profiles.read(doug)
  for (const [path, replace] of cases) {
    const target = join(root, 'doug', path)
    renameSync(target, join(outside, 'original'))
    replace(target)
    const read = profiles.read(doug)
    assert.ok(read.profile!.error, path)
    assert.doesNotMatch(JSON.stringify(read), /SECRET/)
    assert.throws(() => profiles.save(doug, change(open, { instructions: 'Overwrite' })), { status: 409 })
    rmSync(target)
    renameSync(join(outside, 'original'), target)
  }
  symlinkSync(join(secret, 'AGENTS.md'), file('automations', 'link.md'))
  assert.deepEqual(profiles.read(doug), open)
  for (const name of readdirSync(secret)) assert.equal(readFileSync(join(secret, name), 'utf8'), 'SECRET')

  symlinkSync(secret, join(outside, 'linked-root'))
  assert.ok(new Profiles(join(outside, 'linked-root')).read(doug).profile!.error)
  assert.ok(profiles.read({ ...doug, id: '../secret' }).profile!.error)
  assert.ok(profiles.read({ ...doug, id: 'constructor' }).profile!.error)
  assert.equal(readdirSync(secret).length, 3)
})

test('a damaged profile reports its own error, is left alone and does not affect others', t => {
  const { profiles, change, file } = setup(t)
  const open = profiles.read(doug)
  const damage: [string, string | Buffer | null][] = [
    ['agent.json', '{"token":"SECRET",'], ['agent.json', '[]'], ['agent.json', '{"name":"Doug"}'],
    ['AGENTS.md', Buffer.from([0xff, 0xfe])], ['AGENTS.md', 'x'.repeat(16_001)], ['AGENTS.md', null],
    ['skills/daily-brief/SKILL.md', null],
  ]
  for (const [path, content] of damage) {
    const original = readFileSync(file(path))
    if (content === null) rmSync(file(path))
    else writeFileSync(file(path), content)
    const read = profiles.read(doug)
    assert.ok(read.profile!.error, path)
    assert.doesNotMatch(read.profile!.error, /SECRET/)
    assert.equal(profiles.read({ ...doug, id: 'lola' }).profile!.error, undefined)
    for (const version of [open.profile!.version, read.profile!.version]) {
      assert.throws(() => profiles.save(doug, change(open, { version, instructions: 'New' })), { status: 409 })
    }
    if (content === null) assert.equal(existsSync(file(path)), false)
    else assert.deepEqual(readFileSync(file(path)), Buffer.from(content))
    writeFileSync(file(path), original)
  }
  assert.deepEqual(profiles.read(doug), open)
})
