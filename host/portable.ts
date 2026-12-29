// Keeps readable Markdown copies of current state beside the owner's files. SQLite stays the authority; nothing is read back.
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'

import { contextMessages, currentApprovals, workspaces } from '../contracts/index.ts'
import type { Memory, Snapshot, Thread } from '../contracts/index.ts'
import { ProjectFiles, publish } from './files.ts'
import { block, code } from './memory-export.ts'

const STATUS = 'Project status.md'
const LEARNED = 'Learned preferences.md'
const SHARED = 'Glyph OS decisions and preferences.md'
const MAX_CONFIG = 64 * 1024
const MAX_COPY = 1024 * 1024
// One larger file makes the shared brain refuse every search.
const MAX_SHARED = 256 * 1024
const SETTLE_MS = 250
const RETRY_MS = 60_000

export type Places = { directory: string; projects: string; agents: string }
export type Current = { state: Snapshot; folders: Map<string, string> }

/** Runs one sync at a time on the newest saved state. Requests during a sync cause one more. */
export class Portable {
  private places: Places
  private capture: () => Current
  private written = new Map<string, string>()
  private timer?: NodeJS.Timeout
  private busy = false
  private again = false
  private closed = false
  private reported = ''

  constructor(places: Places, capture: () => Current) {
    this.places = places
    this.capture = capture
  }

  request(delay = SETTLE_MS) {
    if (this.closed) return
    if (this.busy) {
      this.again = true
      return
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.run(), delay)
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
  }

  private async run() {
    this.busy = true
    let problems: string[]
    try {
      problems = await syncPortable(this.capture(), this.places, this.written)
    } catch {
      problems = ['Portable copies could not be updated.']
    }
    this.busy = false
    const report = problems.join('\n')
    if (report && report !== this.reported) console.error(report)
    this.reported = report
    if (this.again) {
      this.again = false
      this.request()
    } else if (report) this.request(RETRY_MS)
  }
}

/** `written` remembers what this process saved, so unchanged copies are not touched. Returns what could not be updated. */
export async function syncPortable({ state, folders }: Current, places: Places, written: Map<string, string>): Promise<string[]> {
  const problems: string[] = []
  const attempt = async (label: string, work: () => Promise<unknown>) => {
    try {
      await work()
    } catch (error) {
      // System errors can carry private paths.
      problems.push(`${label} was not updated. ${error instanceof Held ? error.message : 'Its folder or file is unavailable.'}`)
    }
  }
  const save = async (folder: string, name: string, body: string, create = true) => {
    const path = join(folder, name)
    const content = seal(body)
    if (written.get(path) === content) return
    if (await update(folder, name, content, create)) written.set(path, content)
  }

  const brains = new Set<string>()
  await attempt('Shared brain copy', async () => {
    for (const binding of await sharedBrains(places.directory)) await attempt('Shared brain copy', async () => {
      const notes = await readPlain(binding, MAX_CONFIG)
      if (!notes || !isAbsolute(notes)) throw new Held('Run the shared brain setup again.')
      brains.add(notes)
    })
  })

  const active = state.memories.filter(memory => memory.status === 'active')
  const shared = active.filter(memory => memory.scope === 'workspace' && memory.kind !== 'fact')
  for (const brain of brains) {
    await attempt('Shared brain copy', async () => {
      if (await real(brain) !== brain) throw new Held('Check the shared notes folder.')
      let body = renderShared(shared)
      if (Buffer.byteLength(seal(body)) > MAX_SHARED) body = renderShared([], shared.length)
      await save(brain, SHARED, body, shared.length > 0)
    })
  }

  // Everything below is private, so it must never land in a folder that agents search.
  const exposed = async (root: string) => {
    const path = await real(root)
    return [...brains].some(brain => within(brain, path) || within(path, brain))
  }

  if (await exposed(places.projects)) problems.push('Project status was not updated. Keep shared notes separate from project folders.')
  else {
    const files = new ProjectFiles(places.projects)
    for (const thread of state.threads) {
      const folder = folders.get(thread.id)
      if (thread.kind !== 'project' || !folder) continue
      await attempt('Project status ' + thread.id, async () =>
        save(await files.workspace(folder), STATUS, renderProject(state, thread, active)))
    }
  }

  if (await exposed(places.agents)) problems.push('Learned preferences were not updated. Keep shared notes separate from agent folders.')
  else for (const agent of state.agents) {
    // A missing or damaged profile is the owner's to restore.
    if (agent.profile?.error) continue
    const learned = active.filter(memory => memory.scope === 'agent' && memory.target === agent.id && memory.kind === 'preference')
    await attempt('Learned preferences ' + agent.id, async () =>
      save(join(places.agents, agent.id), LEARNED, renderLearned(agent.name, learned), learned.length > 0))
  }
  return problems
}

class Held extends Error {}

/** The notes.path files that scripts/brain.py wrote, found through the owner's grants in mcp.json. */
async function sharedBrains(directory: string): Promise<string[]> {
  const source = await readPlain(join(directory, 'mcp.json'), MAX_CONFIG, true)
  if (source === undefined) return []
  let tools: unknown
  try {
    tools = JSON.parse(source)?.tools
  } catch {
    // Reported below without quoting the contents.
  }
  if (!Array.isArray(tools)) throw new Held('Check mcp.json on the Mac.')
  const bindings = new Set<string>()
  for (const grant of tools) {
    if (grant?.tool !== 'bm_search' || grant.project !== 'shared' || !Array.isArray(grant.args)) continue
    const [script, mode] = grant.args
    if (typeof script !== 'string' || !isAbsolute(script) || basename(script) !== 'brain.py' || mode !== 'serve') continue
    bindings.add(join(dirname(script), 'notes.path'))
  }
  return [...bindings]
}

const real = (path: string) => realpath(path).catch(() => path)

function within(parent: string, path: string) {
  const step = relative(parent, path)
  return step !== '..' && !step.startsWith('../') && !isAbsolute(step)
}

/** Undefined when absent. Throws for links, other file types, oversized files and invalid text. */
async function readPlain(path: string, max: number, secret = false): Promise<string | undefined> {
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > max) throw new Error('Not a readable text file')
    if (secret && (stat.uid !== process.getuid?.() || stat.mode & 0o077)) throw new Error('Not private')
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.readFile())
  } finally {
    await file.close()
  }
}

// The last line identifies an untouched copy, even after a restart or a move to another Mac.
const digest = (body: string) => `<!-- glyph-os-copy sha256:${createHash('sha256').update(body).digest('hex')} -->\n`
const seal = (body: string) => body + digest(body)
const untouched = (content: string) => {
  const end = content.lastIndexOf('<!-- glyph-os-copy ')
  return end >= 0 && content.slice(end) === digest(content.slice(0, end))
}

/** False when nothing exists and nothing should be created. */
async function update(folder: string, name: string, content: string, create: boolean): Promise<boolean> {
  if (!(await lstat(folder)).isDirectory()) throw new Held('A link or file is where its folder belongs.')
  const target = join(folder, name)
  const edited = new Held(`${name} was edited or replaced. Rename it to get a fresh copy.`)
  const before = await readPlain(target, MAX_COPY).catch(() => { throw edited })
  if (before === content) return true
  if (before === undefined && !create) return false
  if (before !== undefined && !untouched(before)) throw edited

  const temporary = join(folder, `.glyph-${randomUUID()}.tmp`)
  const aside = join(folder, `.glyph-${randomUUID()}.tmp`)
  try {
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(content)
      await file.sync()
    } finally {
      await file.close()
    }
    if (before === undefined) await publish(temporary, target)
    else {
      // Moving the old copy first means an edit saved since the check is kept, not replaced. Readers may miss the file for a moment.
      await rename(target, aside)
      try {
        await publish(temporary, target)
      } catch (error) {
        await publish(aside, target).catch(() => {})
        throw error
      } finally {
        const moved = await readPlain(aside, MAX_COPY).catch(() => null)
        if (moved === before) await rm(aside, { force: true })
        else if (moved !== undefined) await rename(aside, join(folder, `${name.slice(0, -3)} (your edit ${randomUUID().slice(0, 8)}).md`))
      }
    }
    return true
  } catch (error) {
    throw (error as NodeJS.ErrnoException).code === 'EEXIST' ? edited : error
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}

const day = (at: number) => new Date(at).toISOString()
const page = (title: string, note: string, ...parts: string[]) => [
  '# ' + title,
  `Kept current by Glyph OS. ${note} Changes here are not read back. An edited copy is left alone and stops updating. Rename it to get a fresh one.`,
  ...parts,
].join('\n\n') + '\n\n'
const records = (memories: Memory[]) => memories.toSorted((a, b) => a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : 1))
  .map(memory => `Saved ${day(memory.updatedAt)}\n\n${block(memory.text)}`).join('\n\n') || 'None active.'

function renderShared(memories: Memory[], omitted = 0) {
  return page('Workspace decisions and preferences', 'Only entries the owner activated for the whole workspace.',
    ...(omitted ? [`${omitted} active entries are too long to list here. Review them in Memory.`] : [
      '## Decisions', records(memories.filter(memory => memory.kind === 'decision')),
      '## Preferences', records(memories.filter(memory => memory.kind === 'preference')),
    ]))
}

function renderLearned(name: string, memories: Memory[]) {
  return page('Learned preferences', 'Active preferences saved for this agent.', `Agent: ${code(name)}`, records(memories))
}

function renderProject(state: Snapshot, thread: Thread, active: Memory[]) {
  const { assets, work, brief, workspaceId } = thread
  const lead = state.agents.find(agent => agent.id === thread.agentId)
  const files = (label: string, items: { name: string; revision: string }[]) =>
    items.map(({ name, revision }) => `- ${label}: ${code(name)}, revision ${code(revision)}`)
  const approved = currentApprovals(state.approvals, thread.id)
    .map(({ kind, name, version, revision, approvedAt }) =>
      `- ${kind === 'cut' ? 'Cut' : 'Document'}: ${code(name)}, approval ${version}, revision ${code(revision)}, approved ${day(approvedAt)}`)
  const messages = contextMessages(state.messages, thread).filter(message => message.role === 'assistant')
  const unconfirmed = messages.filter(message => message.status === 'unknown').length
  // Running work changes too often to copy. Its checklist is saved once the reply settles.
  const tasks = messages.findLast(message => message.status !== 'queued' && message.status !== 'running')
    ?.result?.plan?.filter(task => task.state !== 'done') ?? []
  const open = [
    ...(unconfirmed ? [`Replies without a confirmed result: ${unconfirmed}.`] : []),
    ...(tasks.length ? ['Unfinished items on the agent’s own checklist in its latest reply, not checked by Glyph OS:',
      tasks.map(task => '- ' + code(task.text)).join('\n')] : []),
  ]
  const handedOver = work?.finished.findLast(entry => entry.outcome === work.outcome)
  return page('Project status', 'Recorded facts only, without the conversation.',
    [
      `- Project: ${code(thread.title)}`,
      `- ID: ${code(thread.id)}`,
      `- State: ${work?.archived ? 'archived' : 'active'}`,
      ...(workspaceId ? [`- Workspace: ${workspaces[workspaceId as keyof typeof workspaces] ?? code(workspaceId)}`] : []),
      ...(lead ? [`- Agent: ${code(lead.name)}`] : []),
    ].join('\n'),
    '## Brief', brief ? block(brief) : 'None recorded.',
    '## Assets', assets ? [...files('Source', assets.files), ...files('Reference', assets.references)].join('\n') || 'None selected.' : 'None recorded.',
    '## Current approvals', approved.join('\n') || 'None recorded.',
    '## Active decisions', records(active.filter(memory => memory.scope === 'project' && memory.target === thread.id && memory.kind === 'decision')),
    '## Latest handover', ...(work?.outcome ? [...(handedOver ? [`Saved ${day(handedOver.at)}`] : []), block(work.outcome)] : ['None recorded.']),
    '## Open work', ...(open.length ? open : ['None recorded.']),
  )
}
