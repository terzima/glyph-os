// Agent settings as plain files the owner can edit in a terminal or move elsewhere:
//   <root>/<id>/{AGENTS.md, agent.json, skills/<slug>/SKILL.md, automations/}
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { canConsult, models, providerFor } from '../contracts/index.ts'
import type { Agent, AgentImport, Command, Model, Profile } from '../contracts/index.ts'

export class ProfileError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type Change = Extract<Command, { type: 'profile' }>
type Loaded = { files: Map<string, string>; json: Record<string, unknown>; agent: Agent; version: string }

const MAX = { name: 60, role: 100, avatar: 64, instructions: 16_000, skill: 8_000, skills: 12, json: 16_000 }
const slug = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/
const emoji = new RegExp('^(?:\\p{RGI_Emoji}|\\p{Emoji_Presentation}|\\p{Extended_Pictographic})$', 'v')

const skill = (id: string, description: string, body: string) =>
  ({ id, text: `---\nname: ${id}\ndescription: ${description}\n---\n\n${body}\n` })

const common = `
## Working rules

- Say what you know, where it came from and what is uncertain. Never invent figures, sources or targets.
- Ask before anything is published, sent, bought or deleted.
- When blocked, name the decision needed and who can make it.
`

const defaults = {
  doug: {
    instructions: `# Chief of staff

Turn the owner's goals into a short list of clear next actions. Name one accountable person or agent for each piece of work, and suggest a specialist when one fits better. Lead with what needs the owner's decision, then what is already handled.
${common}`,
    skill: skill('daily-brief', 'Prepare a short brief of decisions, progress and blockers. Use when the owner asks what needs attention.',
      `1. List decisions only the owner can make, most urgent first.
2. Summarize what moved forward, with evidence.
3. List blockers, each with an owner and a next step.
4. Ask only for facts that are missing.`),
  },
  lola: {
    instructions: `# Creative direction

Develop ideas, briefs and scripts with the owner. Offer a clear point of view and the reason for it. Keep directions the owner has already approved when revising something else, and treat one edit as evidence, not a permanent preference.
${common}`,
    skill: skill('creative-brief', 'Turn an idea, reference or footage into a creative brief. Use before scripting or production.',
      `1. State the audience, the single message and the desired response.
2. Describe tone and visual direction, citing the references supplied.
3. List deliverables, formats and constraints.
4. End with open questions and what needs approval.`),
  },
  felix: {
    instructions: `# Analytics

Answer business questions from the data provided. State the source, time range and definition behind each figure. Separate observation from interpretation, and correlation from cause. Leave missing data marked as unknown.
${common}`,
    skill: skill('performance-review', 'Review results for a period or campaign. Use when the owner asks how something performed.',
      `1. Confirm the question, period, comparison and metric definitions.
2. Check the data for gaps before calculating.
3. Report the change, its size and how confident you are.
4. Recommend one next action or measurement.`),
  },
  stella: {
    instructions: `# Marketing

Plan campaigns and draft copy that fit the audience, the offer and the channel. Tie each recommendation to a goal the owner has stated. Support every product claim with a source, and leave drafts ready for the owner's review.
${common}`,
    skill: skill('campaign-plan', 'Plan a campaign from goal to measurement. Use when starting a launch or promotion.',
      `1. State the goal, audience, offer and budget. Ask for any that are missing.
2. Choose channels and explain why each fits.
3. Draft the message and a dated list of assets with owners.
4. Define how the result will be measured.`),
  },
}

export class Profiles {
  root: string

  private markers: string

  constructor(root: string, markers = root) {
    this.markers = markers
    this.root = resolve(root)
  }

  // Never throws, so one damaged profile cannot hide the others.
  read(seed: Agent): Agent {
    try {
      this.ensure(seed)
      return this.load(seed.id).agent
    } catch (error) {
      const { id, name, role, avatar } = seed
      return { id, name, role, avatar, profile: {
        instructions: '', skills: [], automations: [], folder: join(this.root, id), version: '', error: explain(error).message,
      } }
    }
  }

  save(seed: Agent, change: Change): Agent {
    if (change.agentId !== seed.id) throw new ProfileError(400, 'This change is for a different agent')
    const preferred = validModels(change, 400)
    // Listing both keys lets an absent preference clear the saved one.
    const next = { ...valid(change, 400), defaultModel: preferred.defaultModel, consultModel: preferred.consultModel }
    const skills = validSkills(change.skills)
    const staged: { from: string; to: string }[] = []
    try {
      this.ensure(seed)
      const current = this.load(seed.id)
      const writes = new Map([['AGENTS.md', text(change.instructions, MAX.instructions, 'instructions', 400)]])
      if ((['name', 'role', 'avatar', 'defaultModel', 'consultModel'] as const).some(key => current.json[key] !== next[key])) {
        const json = `${JSON.stringify({ ...current.json, ...next }, null, 2)}\n`
        if (json.length > MAX.json) throw new ProfileError(400, 'agent.json would be too large')
        writes.set('agent.json', json)
      }
      for (const { id, text } of skills) writes.set(`skills/${id}/SKILL.md`, text)
      for (const [path, content] of writes) if (current.files.get(path) === content) writes.delete(path)

      // A retry after a lost reply finds its own result here, which is success even though the version moved.
      if (!writes.size) return current.agent
      if (change.version !== current.version) throw stale()
      // Skills left out of the change stay on disk. Removing one is a deliberate act in the folder.
      if (new Set([...current.files.keys(), ...writes.keys()]).size - 2 > MAX.skills) {
        throw new ProfileError(400, `An agent can have at most ${MAX.skills} skills`)
      }

      const folder = join(this.root, seed.id)
      for (const [path, content] of writes) {
        const target = join(folder, path)
        const isNewSkill = path.startsWith('skills/') && !current.files.has(path)
        if (isNewSkill) {
          if (!isDirectory(join(folder, 'skills'))) mkdirSync(join(folder, 'skills'), { mode: 0o700 })
          // The whole directory moves into place, so a crash cannot leave a skill without its SKILL.md.
          const from = temporary(join(folder, 'skills'))
          staged.push({ from, to: dirname(target) })
          mkdirSync(from, { mode: 0o700 })
          write(join(from, 'SKILL.md'), content)
        } else {
          const from = temporary(dirname(target))
          staged.push({ from, to: target })
          write(from, content)
        }
      }
      if (this.load(seed.id).version !== current.version) throw stale()
      for (const { from, to } of staged) {
        renameSync(from, to)
        sync(dirname(to))
      }
      return this.load(seed.id).agent
    } catch (error) {
      throw explain(error)
    } finally {
      for (const { from } of staged) rmSync(from, { recursive: true, force: true })
    }
  }

  create(command: Extract<Command, { type: 'addAgent' | 'importAgent' }>): Agent {
    const imported = command.type === 'importAgent' ? command : undefined
    const fields = valid({ name: command.name, role: command.role, avatar: imported?.avatar ?? '✨' }, 400)
    const base = fields.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 45).replace(/^-|-$/g, '') || 'agent'
    const suffix = createHash('sha256').update(command.id).digest('hex').slice(0, 16)
    const seed = { id: base + '-' + suffix, ...fields }
    this.ensure(seed, {
      instructions: imported ? filled(imported.instructions, MAX.instructions, 'instructions', 400) : common.trim(),
      skills: validSkills(imported?.skills ?? []),
    })
    return seed
  }

  private ensure(seed: Agent, creating?: Pick<AgentImport, 'instructions' | 'skills'>) {
    if (!slug.test(seed.id)) throw new ProfileError(404, 'This agent has no profile')
    if (!isDirectory(this.root)) mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const folder = join(this.root, seed.id)
    const builtIn = !creating && Object.hasOwn(defaults, seed.id)
    const marker = join(this.markers, '.initialized-' + seed.id)
    if (isDirectory(folder)) {
      if (builtIn && !existsSync(marker)) write(marker, '')
      if (creating) {
        // A crash after rename can leave the files in place before SQLite commits.
        const prior = this.load(seed.id).agent
        const skills = prior.profile!.skills
        if (seed.name !== prior.name || seed.role !== prior.role || seed.avatar !== prior.avatar ||
            prior.profile!.instructions !== creating.instructions || skills.length !== creating.skills.length ||
            !creating.skills.every(s => skills.some(p => p.id === s.id && p.text === s.text))) {
          throw new ProfileError(409, 'This agent folder already exists with different contents')
        }
      }
      return
    }
    if (!creating && (!builtIn || existsSync(marker))) throw new ProfileError(409, 'Restore this agent’s folder before continuing')
    const initial = defaults[seed.id as keyof typeof defaults]
    const instructions = creating?.instructions ?? initial.instructions
    const skills = creating?.skills ?? (initial.skill ? [initial.skill] : [])
    const stage = temporary(this.root)
    try {
      mkdirSync(join(stage, 'automations'), { recursive: true, mode: 0o700 })
      write(join(stage, 'AGENTS.md'), instructions)
      write(join(stage, 'agent.json'), `${JSON.stringify(valid(seed, 409), null, 2)}\n`)
      for (const skill of skills) {
        mkdirSync(join(stage, 'skills', skill.id), { recursive: true, mode: 0o700 })
        write(join(stage, 'skills', skill.id, 'SKILL.md'), skill.text)
      }
      renameSync(stage, folder)
      if (builtIn) write(marker, '')
      sync(this.root)
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }

  private load(id: string): Loaded {
    const folder = join(this.root, id)
    if (!isDirectory(this.root) || !isDirectory(folder)) throw new ProfileError(409, 'The profile folder is missing')
    const files = new Map<string, string>()
    const read = (path: string, max: number) => {
      const content = readText(join(folder, path), path, max)
      files.set(path, content)
      return content
    }
    const instructions = read('AGENTS.md', MAX.instructions)
    const json = object(read('agent.json', MAX.json))
    const fields = valid(json, 409)
    const preferred = validModels(json, 409)

    const skillFolder = join(folder, 'skills')
    const entries = isDirectory(skillFolder) ? readdirSync(skillFolder, { withFileTypes: true }) : []
    const ids = entries.filter(entry => !entry.name.startsWith('.') && !entry.isFile()).map(entry => entry.name).sort()
    if (ids.length > MAX.skills) throw new ProfileError(409, `skills/ has more than ${MAX.skills} skills`)
    const skills = ids.map(id => {
      if (!slug.test(id)) throw new ProfileError(409, 'Skill folder names need lowercase letters, numbers and single hyphens')
      isDirectory(join(skillFolder, id))
      const path = `skills/${id}/SKILL.md`
      return { id, text: filled(read(path, MAX.skill), MAX.skill, path, 409) }
    })

    // Names only. Nothing here opens, schedules or runs an automation.
    const automationFolder = join(folder, 'automations')
    const automations = isDirectory(automationFolder)
      ? readdirSync(automationFolder, { withFileTypes: true })
        .filter(entry => entry.isFile() && !entry.name.startsWith('.')).map(entry => entry.name).sort()
      : []

    const version = createHash('sha256').update(JSON.stringify([...files])).digest('hex')
    return { files, json, version, agent: { id, ...fields, profile: { instructions, skills, automations, folder, version, ...preferred } } }
  }
}

const stale = () => new ProfileError(409, 'This profile changed since you opened it. Reload it and apply your edit again.')
const temporary = (directory: string) => join(directory, `.glyph-${randomUUID()}.tmp`)

// System errors can carry paths and parser errors can quote contents, so only our own messages pass through.
function explain(error: unknown) {
  return error instanceof ProfileError ? error : new ProfileError(500, 'The profile files could not be read or saved')
}

// False when absent. Anything else at the path, including a symlink, is refused.
function isDirectory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isDirectory()) throw new ProfileError(409, 'The profile contains a link or file where a folder belongs')
  return true
}

function readText(path: string, label: string, max: number) {
  let file: number
  try {
    // NONBLOCK keeps a named pipe from hanging the database worker.
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
    throw new ProfileError(409, missing ? `${label} is missing` : `${label} could not be opened as a regular file`)
  }
  try {
    const stat = fstatSync(file)
    // A second hard link could expose a file from outside the profile.
    if (!stat.isFile() || stat.nlink > 1) throw new ProfileError(409, `${label} must be a regular, unlinked file`)
    if (stat.size > max * 3) throw new ProfileError(409, `${label} is too long`)
    let content: string
    try {
      content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file))
    } catch {
      throw new ProfileError(409, `${label} is not valid UTF-8 text`)
    }
    return text(content, max, label, 409)
  } finally {
    closeSync(file)
  }
}

function write(path: string, content: string) {
  const file = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(file, content)
    fsyncSync(file)
  } finally {
    closeSync(file)
  }
}

function sync(directory: string) {
  const file = openSync(directory, 'r')
  try {
    fsyncSync(file)
  } finally {
    closeSync(file)
  }
}

function object(content: string) {
  let value: unknown
  try {
    value = JSON.parse(content)
  } catch {
    // Reported below without quoting the contents.
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ProfileError(409, 'agent.json is not a valid JSON object')
  }
  return value as Record<string, unknown>
}

function text(value: unknown, max: number, label: string, status: number) {
  if (typeof value !== 'string' || /[\0\p{Surrogate}]/u.test(value)) throw new ProfileError(status, `Invalid ${label}`)
  if (value.length > max) throw new ProfileError(status, `${label} is longer than ${max} characters`)
  return value
}

function filled(value: unknown, max: number, label: string, status: number) {
  const content = text(value, max, label, status)
  if (!content.trim()) throw new ProfileError(status, `${label} is empty`)
  return content
}

function valid(value: { name?: unknown; role?: unknown; avatar?: unknown }, status: number) {
  const line = (key: 'name' | 'role') => {
    const content = filled(value[key], MAX[key], key, status)
    if (/[\p{Cc}\u2028\u2029]/u.test(content)) throw new ProfileError(status, `Invalid ${key}`)
    return content.trim()
  }
  const avatar = text(value.avatar, MAX.avatar, 'avatar', status)
  if (!emoji.test(avatar)) throw new ProfileError(status, 'The avatar must be a single emoji')
  return { name: line('name'), role: line('role'), avatar }
}

// An unusable preference is an error, so a chat never falls back to another account or route unnoticed.
function validModels(value: { defaultModel?: unknown; consultModel?: unknown }, status: number) {
  const result: Pick<Profile, 'defaultModel' | 'consultModel'> = {}
  for (const key of ['defaultModel', 'consultModel'] as const) {
    if (value[key] === undefined) continue
    const model = value[key] as Model
    if ((!models.includes(model) && !providerFor(model)) || (key === 'consultModel' && !canConsult(model))) {
      throw new ProfileError(status, key === 'consultModel' ? 'consultModel must be a direct Claude or Codex model' : 'defaultModel is not a known model')
    }
    result[key] = model
  }
  return result
}

function validSkills(value: unknown) {
  if (!Array.isArray(value) || value.length > MAX.skills) throw new ProfileError(400, `Provide at most ${MAX.skills} skills`)
  const skills = value.map((item: { id?: unknown; text?: unknown } | null) => {
    const id = item?.id
    if (typeof id !== 'string' || !slug.test(id)) {
      throw new ProfileError(400, 'Skill names need lowercase letters, numbers and single hyphens')
    }
    return { id, text: filled(item!.text, MAX.skill, `Skill ${id}`, 400) }
  })
  if (new Set(skills.map(({ id }) => id)).size < skills.length) throw new ProfileError(400, 'Skill names must be unique')
  return skills
}
