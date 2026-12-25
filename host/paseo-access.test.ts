import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { checkAccess } from './paseo-access.ts'

function home(t: TestContext) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'glyph-access-')))
  const saved = process.env.HOME
  process.env.HOME = path
  t.after(() => {
    process.env.HOME = saved
    rmSync(path, { recursive: true, force: true })
  })
  mkdirSync(join(path, 'work/apps'), { recursive: true })
  return path
}

test('workspace access takes a project folder, never one that holds app settings', async t => {
  const root = home(t)
  const work = join(root, 'work')
  symlinkSync(root, join(work, 'up'))
  symlinkSync(work, join(root, 'alias'))
  mkdirSync(join(root, '.codex/sub'), { recursive: true })
  writeFileSync(join(root, 'file'), '')
  assert.equal(await checkAccess('claude', join(root, 'alias'), 'workspace'), work)
  for (const path of [root, dirname(root), '/', join(work, 'up'), join(root, '.codex/sub')]) {
    await assert.rejects(checkAccess('claude', path, 'workspace'), /project folder/, path)
    assert.equal(await checkAccess('claude', path, 'full'), realpathSync(path))
  }
  for (const path of ['work', '', join(root, 'missing'), join(root, 'file')]) {
    await assert.rejects(checkAccess('claude', path, 'full'), /existing folder/, path)
  }
  await assert.rejects(checkAccess('claude', work, 'other' as 'full'), /workspace or full/)
})

test('neither mode takes a folder that Paseo may delete', async t => {
  const root = home(t)
  for (const name of ['.local/share/glyph-os/paseo/service/worktrees/a', '.paseo/worktrees/a']) {
    mkdirSync(join(root, name), { recursive: true })
    for (const mode of ['workspace', 'full'] as const) {
      await assert.rejects(checkAccess('codex', join(root, name), mode), /may delete/)
    }
  }
})

test('Codex settings that act outside the sandbox block workspace access only', async t => {
  const cases: [string, string, boolean][] = [
    ['.codex/rules/default.rules', '', false],
    ['work/.codex/rules/team.rules', '', false],
    ['.codex/config.toml', '[mcp_servers.notes]\ncommand = "notes"', false],
    ['.codex/config.toml', 'mcp_servers = { notes = { command = "notes" } }', false],
    ['.codex/config.toml', '[plugins."notes"]\nenabled = true', false],
    ['.codex/config.toml', '# mcp_servers\n[projects."/work/apps"]\ntrust_level = "trusted"', true],
  ]
  for (const [file, text, allowed] of cases) {
    await t.test(file + ' ' + text.split('\n')[0], async t => {
      const root = home(t)
      const work = join(root, 'work')
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), text)
      const check = checkAccess('codex', work, 'workspace')
      if (allowed) assert.equal(await check, work)
      else await assert.rejects(check, /Use Claude, remove them from Codex, or send with full access/)
      assert.equal(await checkAccess('claude', work, 'workspace'), work)
      assert.equal(await checkAccess('codex', work, 'full'), work)
    })
  }
})
