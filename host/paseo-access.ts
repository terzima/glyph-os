// What a Paseo agent may do in an owner-selected directory. Workspace is confined by the provider's own sandbox.
// Full is unconfined and uses the owner's normal provider setup.
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'

export type Access = 'workspace' | 'full'
export class AccessError extends Error {}

const denied = 'Glyph OS refused this automatically. Do not ask again or look for a way around it. Finish what you can, then say exactly what was blocked and that the owner can send again with full access.'
const policy = { preapproved: [], unmatched: 'deny', denyMessage: denied }

export const access = {
  workspace: {
    codex: {
      modeId: 'auto',
      options: {
        approval_policy: 'on-request', sandbox_mode: 'workspace-write', web_search: 'disabled',
        // Every key is set because a missing one falls back to the owner's Codex configuration.
        sandbox_workspace_write: { writable_roots: [], network_access: false, exclude_slash_tmp: true, exclude_tmpdir_env_var: true },
      },
    },
    claude: {
      modeId: 'acceptEdits',
      options: {
        sandbox: {
          enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: true,
        },
        // Saved settings could add allow rules, writable paths and commands excluded from the sandbox.
        extraArgs: {
          tools: 'Bash,Read,Edit,Write,Glob,Grep', 'setting-sources': '', 'safe-mode': null, 'strict-mcp-config': null,
          'disable-slash-commands': null, 'no-chrome': null,
        },
      },
    },
    toolPolicy: policy,
    systemPrompt: 'You can change files only inside the current directory and have no network access. Nobody can approve more during this turn. If something is blocked, finish what you can, then say exactly what was blocked and that the owner can send again with full access.',
  },
  full: {
    codex: { modeId: 'full-access', options: { approval_policy: 'never', sandbox_mode: 'danger-full-access' } },
    claude: { modeId: 'bypassPermissions', options: {} },
    toolPolicy: policy,
    systemPrompt: 'Nobody can answer questions during this turn. If you need a decision, stop and ask for it in your reply.',
  },
}

const inside = (child: string, parent: string) => {
  const path = relative(parent, child)
  return path !== '..' && !path.startsWith('../') && !isAbsolute(path)
}

// Returns the real path to use, or explains what the owner can change.
export async function checkAccess(provider: 'codex' | 'claude', directory: string, mode: Access): Promise<string> {
  if (!Object.hasOwn(access, mode)) throw new AccessError('Choose workspace or full access.')
  const path = isAbsolute(directory) ? await realpath(directory).catch(() => '') : ''
  if (!path || !(await stat(path)).isDirectory()) throw new AccessError('Choose an existing folder on this Mac.')
  const real = (name: string) => realpath(join(homedir(), name)).catch(() => join(homedir(), name))
  // Archiving a workspace makes Paseo delete a directory it owns.
  for (const name of ['.local/share/glyph-os', '.paseo']) {
    if (inside(path, await real(name))) throw new AccessError('Paseo manages this folder and may delete it. Choose another folder.')
  }
  if (mode === 'full') return path

  for (const name of ['.', '.codex', '.claude', 'Library/Application Support/local.glyph.os']) {
    const guarded = await real(name)
    if (inside(guarded, path) || (name !== '.' && inside(path, guarded))) {
      throw new AccessError('Workspace access needs a project folder, not your home folder or app settings. Choose a folder inside it.')
    }
  }
  if (provider === 'codex') await checkCodex(path)
  return path
}

// Command rules can start a command outside the sandbox. MCP servers, apps and plugins always run outside it.
// Paseo has no option to ignore them.
async function checkCodex(directory: string) {
  const homes = [join(homedir(), '.codex')]
  for (let at = directory; ; at = dirname(at)) {
    homes.push(join(at, '.codex'))
    if (at === dirname(at)) break
  }
  for (const home of new Set(homes)) {
    const config = await optional(readFile(join(home, 'config.toml'), 'utf8')) ?? ''
    const rules = await optional(readdir(join(home, 'rules'))) ?? []
    if (rules.some(name => name.endsWith('.rules')) || /^\s*\[*\s*(profiles\.[^.\n]+\.)?["']?(mcp_servers|plugins|apps)\b/m.test(config)) {
      throw new AccessError('Codex has saved command rules, MCP servers, apps or plugins that can act outside this folder. Use Claude, remove them from Codex, or send with full access.')
    }
  }
}

// Only a missing file is safe to ignore.
const optional = <T>(work: Promise<T>) => work.catch(error => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
  throw new AccessError('Glyph OS could not check the Codex settings for this folder. Use Claude or send with full access.')
})
