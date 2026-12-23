import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { providers, validModelId, type Catalog, type ProviderId } from '../contracts/index.ts'
import { checkAccount, executable } from './cli.ts'

export async function accounts(enabled: boolean) {
  return Object.fromEntries(await Promise.all(providers.map(async id =>
    [id, enabled ? await checkAccount(id).catch(() => 'unsupported') : 'disabled'])))
}

const login = { codex: "login -c 'cli_auth_credentials_store=\"file\"'", claude: 'auth login --claudeai', google: 'login' }

export async function startLogin(id: ProviderId) {
  const file = executable(id)
  if (!file) return false
  const folder = await mkdtemp(join(tmpdir(), 'glyph-login-'))
  const script = join(folder, 'Sign in.command')
  try {
    const quoted = "'" + file.replaceAll("'", "'\\''") + "'"
    await writeFile(script, `#!/bin/sh
cd "$HOME" || exit 1
/bin/rm -f "$0"
/bin/rmdir "$(dirname "$0")"
exec /usr/bin/env -i HOME="$HOME" USER="$USER" TMPDIR="$TMPDIR" LANG="$LANG" PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin ${quoted} ${login[id]}
`, { mode: 0o700 })
    await promisify(execFile)('/usr/bin/open', ['-a', 'Terminal', script])
    return true
  } catch {
    await rm(folder, { recursive: true, force: true })
    return false
  }
}

export async function catalog(enabled: boolean): Promise<Catalog> {
  const result: Catalog = { codex: [], claude: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2'], google: [] }
  if (!enabled) return result
  try {
    const cache = JSON.parse(await readFile(join(homedir(), '.codex/models_cache.json'), 'utf8'))
    for (const item of cache.models) {
      if (item?.visibility === 'list' && validModelId(item.slug) && !result.codex.includes(item.slug)) result.codex.push(item.slug)
    }
  } catch {
    // The cache is optional. A custom model ID still works.
  }
  return result
}
