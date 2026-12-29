import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Platform, Pressable, TextInput, View, type TextInputProps } from 'react-native'
import { agentTools, modelLabel, providerFor } from '../contracts'
import type { Agent, AgentSkill, Command, Model } from '../contracts'
import type { GlyphClient } from './connection'
import { mcpAccess, type Tool } from './McpSheet'
import { Section as Group, splitLabel } from './SettingsParts'
import { ModelSheet } from './sheets'
import { Avatar, Button, Icon, Sheet, Txt, useColors } from './ui'

const NAME_MAX = 60
const ROLE_MAX = 100
const INSTRUCTIONS_MAX = 16_000
const SKILL_MAX = 8_000
const SKILLS_MAX = 12
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
const EMOJI = ['🧭', '🦉', '🎬', '📊', '📣', '🎨', '🐻', '🦊', '🐙', '🐝', '🌿', '🌻', '☕', '⚡', '🚀', '🛠️', '📚', '🔭', '🎧', '🍋', '🪴', '🌊', '⭐', '🤖']
const MONO = Platform.select({ web: 'ui-monospace, Menlo, monospace', ios: 'Menlo', default: 'monospace' })
const SECTIONS = [['profile', 'Profile'], ['instructions', 'Instructions'], ['skills', 'Skills'], ['tools', 'Tools'], ['automations', 'Automations']] as const
type Section = (typeof SECTIONS)[number][0]

const EXECUTION = ['workspace', 'full', 'dm-workspace', 'dm-full']
const MEMORY = ['suggestMemory', 'saveMemory', 'recall']
const LOOKUPS = ['web', 'knowledge', 'inventory', 'automaticMcp']

type ProfileAction = Omit<Extract<Command, { type: 'profile' }>, 'id'>
type Form = Omit<ProfileAction, 'type' | 'agentId'>
type ModelKey = 'defaultModel' | 'consultModel'

const PREFERENCES: Record<ModelKey, { label: string; detail: string }> = {
  defaultModel: { label: 'Default model',
    detail: 'Preselected in this agent’s chats and projects until their first message. You can pick another model there.' },
  consultModel: { label: 'Model when consulted',
    detail: 'For Direct consultations only. Otherwise the specialist uses their latest Claude or Codex DM selection on the same engine, or the asking chat’s model.' },
}

const formOf = (agent: Agent): Form => ({
  version: agent.profile?.version ?? '', name: agent.name, role: agent.role, avatar: agent.avatar,
  instructions: agent.profile?.instructions ?? '', skills: agent.profile?.skills ?? [],
  defaultModel: agent.profile?.defaultModel, consultModel: agent.profile?.consultModel,
})
const same = (a: Form, b: Form) => JSON.stringify(a) === JSON.stringify(b)
const count = (value: number, noun: string) => `${value.toLocaleString('en-US')} ${noun}${value === 1 ? '' : 's'}`
const terminalPath = (path: string) => (/^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`)

/** Moves edits onto newer files. Anything this person did not touch follows the newer files. */
function rebase(form: Form, base: Form, latest: Form): Form {
  const edited = (skill: AgentSkill) => base.skills.find(({ id }) => id === skill.id)?.text !== skill.text
  const mine = form.skills.filter(edited)
  const pick = <K extends 'name' | 'role' | 'avatar' | 'instructions' | ModelKey>(key: K): Form[K] => (form[key] === base[key] ? latest[key] : form[key])
  return {
    version: latest.version, name: pick('name'), role: pick('role'), avatar: pick('avatar'), instructions: pick('instructions'),
    skills: [
      ...latest.skills.map((skill) => mine.find(({ id }) => id === skill.id) ?? skill),
      ...mine.filter((skill) => !latest.skills.some(({ id }) => id === skill.id)),
    ],
    defaultModel: pick('defaultModel'), consultModel: pick('consultModel'),
  }
}

function problemIn(form: Form) {
  if (!form.name.trim()) return 'Add a name to save.'
  if (!form.role.trim()) return 'Add a role to save.'
  if (!form.avatar.trim()) return 'Choose an avatar to save.'
  if (form.instructions.length > INSTRUCTIONS_MAX) return 'Shorten the instructions to save.'
  if (form.skills.length > SKILLS_MAX) return `Keep to ${SKILLS_MAX} skills to save.`
  const long = form.skills.find(({ text }) => text.length > SKILL_MAX)
  if (long) return `Shorten ${long.id} to save.`
  const empty = form.skills.find(({ text }) => !text.trim())
  return empty ? `Add text to ${empty.id} to save.` : ''
}

export function AgentSheet({ client, agent, index, narrow, onClose, onSave, onTool, initialSection, localHost }: {
  /** True only in the app on the host Mac. The host refuses changes to native execution from anywhere else. */
  localHost?: boolean
  initialSection?: Section
  client: GlyphClient
  onTool(tool: string, enabled: boolean): Promise<unknown>
  agent: Agent; index: number; narrow: boolean; onClose(): void; onSave(action: ProfileAction): Promise<unknown>
}) {
  const colors = useColors()
  const latest = formOf(agent)
  const latestRef = useRef(latest)
  latestRef.current = latest
  // base is what these edits started from. Its version is what gets saved, so the host can refuse a stale write.
  const [{ base, form }, setEdit] = useState({ base: latest, form: latest })
  const [section, setSection] = useState<Section>(initialSection ?? 'profile')
  const [skillId, setSkillId] = useState<string | null>(null)
  const [choosing, setChoosing] = useState<ModelKey | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [leaving, setLeaving] = useState(false)

  const dirty = !same(form, base)
  const moved = !same(latest, base)
  if (moved && !dirty) setEdit({ base: latest, form: latest })

  const change = (patch: Partial<Form>) => {
    setEdit((now) => ({ ...now, form: { ...now.form, ...patch } }))
    setError('')
    setSaved(false)
    setLeaving(false)
  }
  const settle = (next: { base: Form; form: Form }) => {
    setEdit(next)
    setError('')
    setLeaving(false)
  }
  const save = async () => {
    setBusy(true)
    setError('')
    setLeaving(false)
    try {
      await onSave({ type: 'profile', agentId: agent.id, ...form, editModels: true, name: form.name.trim(), role: form.role.trim(), avatar: form.avatar.trim() })
      settle({ base: latestRef.current, form: latestRef.current })
      setSaved(true)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'That did not save.')
    }
    setBusy(false)
  }
  const close = () => (dirty || busy ? setLeaving(true) : onClose())

  function permission(id: string, label: string) {
    const enabled = id === 'full-everywhere' ? ['full','dm-full'].every(grant => agent.tools?.includes(grant)) : agent.tools?.includes(id)
    const { title, detail } = splitLabel(label)
    const macOnly = (id === 'full-everywhere' || EXECUTION.includes(id)) && !localHost
    return <View key={id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Txt weight="500">{title}</Txt>
        {detail ? <Txt size={13} tone="muted">{detail}</Txt> : null}
      </View>
      <Button testID={'tool-access-' + id} label={`${enabled ? 'Turn off' : 'Enable'} ${title}`} kind={enabled ? 'plain' : 'soft'} style={{ minHeight: 44, minWidth: 84 }}
        disabled={busy || macOnly || agent.toolVersion == null} onPress={async () => {
          setBusy(true)
          setError('')
          try { await onTool(id, !enabled) }
          catch (e) { setError(e instanceof Error ? e.message : 'Could not change access.') }
          finally { setBusy(false) }
        }}><Txt weight="500" tone={enabled ? 'accent' : 'ink'}>{enabled ? 'Turn off' : 'Enable'}</Txt></Button>
    </View>
  }

  const tools = Object.entries(agentTools)
  const execution = tools.filter(([id]) => EXECUTION.includes(id))
  const unreadable = agent.profile ? agent.profile.error : 'This agent’s files are not available, so changes cannot be saved.'
  const conflict = moved && dirty && !busy && !unreadable
  const problem = problemIn(form)
  const skill = section === 'skills' ? form.skills.find(({ id }) => id === skillId) : undefined
  const isNew = (id: string) => !base.skills.some((existing) => existing.id === id)

  const header = (
    <View>
      <View role="tablist" aria-label="Agent settings" style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, borderBottomWidth: 1, borderColor: colors.line }}>
        {SECTIONS.map(([id, label]) => (
          <Pressable key={id} role="tab" aria-selected={id === section} aria-label={label} testID={`agent-tab-${id}`}
            onPress={() => { setSection(id); setSkillId(null) }}
            style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 10, borderBottomWidth: 2, borderColor: id === section ? colors.accent : 'transparent', outlineColor: colors.accent }}>
            <Txt size={13.5} weight={id === section ? '600' : '400'} tone={id === section ? 'ink' : 'muted'}>{label}</Txt>
          </Pressable>
        ))}
      </View>
      {unreadable ? <Banner testID="agent-profile-error">{unreadable}</Banner> : null}
      {conflict ? (
        <Banner testID="agent-conflict" actions={<>
          <Button kind="soft" label="Keep my edits" testID="agent-conflict-keep" onPress={() => settle({ base: latest, form: rebase(form, base, latest) })} />
          <Button label="Discard and load latest" testID="agent-conflict-reload" onPress={() => settle({ base: latest, form: latest })} />
        </>}>
          This agent changed somewhere else. Keeping your edits replaces only the parts you changed here.
        </Banner>
      ) : null}
      {error && !conflict ? <Banner testID="agent-error">{`${error.replace(/[.\s]*$/, '.')} Your edits are still here.`}</Banner> : null}
    </View>
  )

  const footer = (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 8, paddingHorizontal: 22, paddingVertical: 12, borderTopWidth: 1, borderColor: colors.line }}>
      {leaving ? <>
        <Txt role="alert" testID="agent-leave" size={13} style={{ flexGrow: 1, flexShrink: 1, flexBasis: 180 }}>
          {busy ? 'Still saving. If you close now, you won’t see whether it worked.' : 'Close without saving your edits?'}
        </Txt>
        <Button label={busy ? 'Close anyway' : 'Discard'} testID="agent-discard" onPress={onClose} />
        <Button kind="primary" label={busy ? 'Wait' : 'Keep editing'} testID="agent-keep-editing" onPress={() => setLeaving(false)} />
      </> : <>
        <Txt role="status" testID="agent-status" size={13} tone="muted" style={{ flex: 1 }}>
          {busy ? '' : dirty ? problem || 'Unsaved changes' : saved ? 'Saved' : ''}
        </Txt>
        <Button kind="primary" label={busy ? 'Saving…' : 'Save'} testID="agent-save" disabled={busy || !dirty || conflict || Boolean(problem || unreadable)} onPress={() => void save()} />
      </>}
    </View>
  )

  if (choosing) return (
    <ModelSheet client={client} narrow={narrow} onClose={() => setChoosing(null)} title={PREFERENCES[choosing].label}
      preference={choosing === 'consultModel' ? 'consult' : 'default'}
      model={form[choosing]} onPick={(model) => { change({ [choosing]: model }); setChoosing(null) }} />
  )

  return (
    <Sheet tall title={agent.name} testID="agent-sheet" narrow={narrow} onClose={close} page={`${section}/${skill?.id ?? ''}`} header={header} footer={footer}>
      {section === 'profile' ? <ProfileSection form={form} saved={agent.avatar} index={index} busy={busy} folder={agent.profile?.folder} onChange={change} onChoose={setChoosing} /> : null}

      {section === 'instructions' ? (
        <Editor label="AGENTS.md" detail="What this agent should know and how it should work." testID="agent-instructions" max={INSTRUCTIONS_MAX}
          narrow={narrow} editable={!busy} value={form.instructions} onChangeText={(instructions) => change({ instructions })} />
      ) : null}

      {section === 'skills' && !skill ? (
        <SkillList skills={form.skills} busy={busy} onOpen={setSkillId}
          note={(item) => (isNew(item.id) ? 'New' : base.skills.find(({ id }) => id === item.id)?.text !== item.text ? 'Edited' : '')}
          onAdd={(id) => {
            change({ skills: [...form.skills, { id, text: `---\nname: ${id}\ndescription: Say when this skill should be used.\n---\n\n` }] })
            setSkillId(id)
          }} />
      ) : null}
      {skill ? <>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginLeft: -13 }}>
          <Button label="All skills" icon="back" tone="muted" testID="skill-back" onPress={() => setSkillId(null)} />
          {isNew(skill.id) ? (
            <Button label="Remove draft" tone="muted" testID="skill-remove-draft" disabled={busy} onPress={() => { change({ skills: form.skills.filter(({ id }) => id !== skill.id) }); setSkillId(null) }} />
          ) : null}
        </View>
        <Editor label={`${skill.id}/SKILL.md`} testID="skill-text" max={SKILL_MAX} narrow={narrow} autoFocus={!narrow} editable={!busy} value={skill.text}
          onChangeText={(text) => change({ skills: form.skills.map((item) => (item.id === skill.id ? { ...item, text } : item)) })} />
      </> : null}

      {section === 'tools' ? <View style={{ gap: 12 }}>
        <Txt size={13} tone="muted">Changes apply immediately across this agent’s chats and projects. Provider software may have its own file access.</Txt>
        <Group title="Memory">{tools.filter(([id]) => MEMORY.includes(id)).map(([id, { label }]) => permission(id, label))}</Group>
        <Group title="Files and media">{tools.filter(([id]) => !MEMORY.includes(id) && !LOOKUPS.includes(id) && !EXECUTION.includes(id)).map(([id, { label }]) => permission(id, label))}</Group>
        <Group title="Lookups" detail="Web search lets direct Codex send queries to the internet during ordinary chats. It stays off for attachments and consultations.">
          {tools.filter(([id]) => LOOKUPS.includes(id)).map(([id, { label }]) => permission(id, label))}
          <Txt size={13} tone="muted">Recall searches this agent’s earlier chats on the current provider and connection by default. Fresh starts skip recall. Native execution also includes the provider’s own tools. Automatic access allows up to three lookups and four model calls per message. It runs separately from web search, attachments and consultations. Turn off automatic lookups to resume web search.</Txt>
        </Group>
        {execution.length ? <Group title="Mac access" detail="Full access lets this agent run commands and change any file your Mac account can access. Only enable it for trusted agents.">
          {localHost ? null : <Txt size={13} testID="execution-local-only">Change these in Glyph on the host Mac.</Txt>}
          {permission('full-everywhere', 'Full access everywhere · Default for Paseo projects, chats and DMs on this Mac. Switch it off in any conversation.')}
          <Txt weight="600">Projects</Txt>
          {execution.filter(([id]) => !id.startsWith('dm-')).map(([id, { label }]) => permission(id, label))}
          <Txt weight="600">Chats and DMs</Txt>
          {execution.filter(([id]) => id.startsWith('dm-')).map(([id, { label }]) => permission(id, label))}
          <Txt size={13} tone="muted">Native runs start fresh and keep enabled Glyph tools, including memory and project editing. Attachments and consultations always use Glyph tools.</Txt>
        </Group> : null}
        <McpAccess client={client} agent={agent} />
        <Group title="Automatic delegation through Paseo" detail={`Allow ${agent.name} to send a focused brief to these specialists during ordinary Paseo chats. Briefs can contain chat details. Each gets their profile and any separately authorized delegated lookups. They cannot delegate further.`}>
          {client.getState().snapshot?.agents.filter(peer => peer.id !== agent.id).map(peer => {
            const model = peer.profile?.defaultModel
            return permission('delegate/' + peer.id, peer.name + ' · ' + (peer.profile?.error ? 'Profile unavailable' : model?.startsWith('paseo/') ? modelLabel(model) : 'Lead model'))
          })}
          <Txt size={13} tone="muted">Up to two specialists per message and eight model calls including lookups. Session reuse pauses while delegation is on. A specialist uses their default Paseo model or follows the lead.</Txt>
        </Group>
      </View> : null}
      {section === 'automations' ? <Automations files={agent.profile?.automations ?? []} /> : null}
    </Sheet>
  )
}

function McpAccess({ client, agent }: { client: GlyphClient; agent: Agent }) {
  const threads = client.getState().snapshot?.threads ?? []
  const threadId = threads.find((thread) => thread.kind === 'dm' && thread.agentId === agent.id)?.id
  const [attempt, setAttempt] = useState(0)
  const [tools, setTools] = useState<Tool[] | null>(null)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    let open = true
    setTools(null)
    setProblem('')
    if (!threadId) setProblem(`Open a direct chat with ${agent.name} to check their MCP tools.`)
    else client.mcpTools(threadId).then((found) => { if (open) setTools(found) },
      (error) => { if (open) setProblem(error instanceof Error ? error.message : 'Could not check MCP tools.') })
    return () => { open = false }
  }, [client, threadId, attempt])
  const idle = agent.tools?.includes('automaticMcp') && tools && !tools.some(({ automatic }) => automatic)
  return <View testID="agent-mcp" style={{ gap: 8, paddingBottom: 14 }}>
    <Txt role="heading" size={16} weight="600">MCP tools set up for {agent.name}</Txt>
    {problem ? <Txt role="alert" testID="agent-mcp-problem">Unavailable. {problem}</Txt>
      : !tools ? <Txt role="status">Loading…</Txt>
      : !tools.length ? <Txt testID="agent-mcp-empty">None available on this device.</Txt> : null}
    {tools?.map((tool) => <View key={tool.id} testID={'agent-mcp-' + tool.id}>
      <Txt>{tool.label}</Txt>
      <Txt size={13} tone="muted">{mcpAccess(tool, agent.tools)}</Txt>
    </View>)}
    {idle ? <Txt size={13} testID="agent-mcp-idle">Automatic MCP is on, but no tool listed here is approved for it.</Txt> : null}
    <Txt size={13} tone="muted">Set up tools in mcp.json in Glyph’s data folder on the host Mac, using agent ID “{agent.id}”. Set “automatic” to true to approve automatic use and “paired” to true for paired devices. Run a tool manually from Tools in chat. Glyph connects to the server only when a tool runs.</Txt>
    <Button kind="soft" label="Check again" testID="agent-mcp-refresh" onPress={() => setAttempt(attempt + 1)} />
  </View>
}

function ProfileSection({ form, saved, index, busy, folder, onChange, onChoose }: {
  form: Form; saved: string; index: number; busy: boolean; folder?: string; onChange(patch: Partial<Form>): void; onChoose(key: ModelKey): void
}) {
  const colors = useColors()
  const [picking, setPicking] = useState(false)
  const options = EMOJI.includes(saved) ? EMOJI : [saved, ...EMOJI]
  return <>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingTop: 6 }}>
      <Avatar emoji={form.avatar.trim() || saved} index={index} size={64} />
      <Button kind="soft" label={picking ? 'Hide avatars' : 'Change avatar'} testID="agent-avatar" onPress={() => setPicking(!picking)} />
    </View>
    {picking ? <>
      <View role="radiogroup" aria-label="Avatar" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
        {options.map((option) => {
          const selected = option === form.avatar
          return (
            <Pressable key={option} role="radio" aria-checked={selected} aria-label={`Use ${option}`} testID={`emoji-${option}`} disabled={busy} onPress={() => onChange({ avatar: option })}
              style={{ width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: selected ? colors.soft : 'transparent', borderWidth: 1, borderColor: selected ? colors.accent : 'transparent', outlineColor: colors.accent }}>
              <Txt size={23}>{option}</Txt>
            </Pressable>
          )
        })}
      </View>
      <Labeled label="Or use any emoji">
        <Field aria-label="Any emoji" testID="emoji-input" value={form.avatar} maxLength={16} selectTextOnFocus editable={!busy} onChangeText={(avatar) => onChange({ avatar })} />
      </Labeled>
    </> : null}
    <Labeled label="Name">
      <Field aria-label="Name" testID="agent-name" value={form.name} maxLength={NAME_MAX} editable={!busy} onChangeText={(name) => onChange({ name })} />
    </Labeled>
    <Labeled label="Role">
      <Field aria-label="Role" testID="agent-role" value={form.role} maxLength={ROLE_MAX} editable={!busy} onChangeText={(role) => onChange({ role })} />
    </Labeled>
    <ModelPreference name="defaultModel" model={form.defaultModel} busy={busy} onChange={onChange} onChoose={onChoose} />
    <ModelPreference name="consultModel" model={form.consultModel} busy={busy} onChange={onChange} onChoose={onChoose} />
    {folder ? (
      <Labeled label="Folder">
        <View style={{ paddingHorizontal: 13, paddingVertical: 10, borderRadius: 12, backgroundColor: colors.soft }}>
          <Txt selectable testID="agent-folder" size={12.5} style={{ fontFamily: MONO }}>{`cd ${terminalPath(folder)}`}</Txt>
        </View>
        <Txt size={12.5} tone="muted">Run this in a terminal on the computer hosting Glyph to work with the same files.</Txt>
      </Labeled>
    ) : null}
  </>
}

function ModelPreference({ name, model, busy, onChange, onChoose }: {
  name: ModelKey; model?: Model; busy: boolean; onChange(patch: Partial<Form>): void; onChoose(key: ModelKey): void
}) {
  const { label, detail } = PREFERENCES[name]
  const value = model ? modelLabel(model) + (providerFor(model) ? '' : ' · simulated') : 'Not set'
  return (
    <Labeled label={label}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Button kind="soft" label={`${label}: ${value}`} testID={`agent-${name}`} disabled={busy} onPress={() => onChoose(name)} style={{ flex: 1, minHeight: 46, justifyContent: 'flex-start' }}>
          <Txt numberOfLines={1} style={{ flex: 1 }}>{value}</Txt>
        </Button>
        {model ? <Button label="Clear" testID={`agent-${name}-clear`} disabled={busy} onPress={() => onChange({ [name]: undefined })} /> : null}
      </View>
      <Txt size={12.5} tone="muted">{detail}</Txt>
    </Labeled>
  )
}

function SkillList({ skills, note, busy, onOpen, onAdd }: {
  skills: AgentSkill[]; note(skill: AgentSkill): string; busy: boolean; onOpen(id: string): void; onAdd(id: string): void
}) {
  const colors = useColors()
  const [name, setName] = useState('')
  const taken = skills.some(({ id }) => id === name)
  const full = skills.length >= SKILLS_MAX
  const ready = SLUG.test(name) && !taken && !full && !busy
  const add = () => { if (ready) onAdd(name) }
  return <>
    {skills.length ? (
      <View style={{ marginHorizontal: -13 }}>
        {skills.map((skill) => (
          <Button key={skill.id} label={`Edit ${skill.id}`} testID={`skill-${skill.id}`} onPress={() => onOpen(skill.id)} style={{ minHeight: 48, justifyContent: 'flex-start' }}>
            <Txt weight="500" numberOfLines={1} style={{ flex: 1 }}>{skill.id}</Txt>
            <Txt size={12.5} tone="muted">{note(skill)}</Txt>
            <Icon name="forward" color={colors.muted} size={14} />
          </Button>
        ))}
      </View>
    ) : <Txt tone="muted">No skills yet. A skill is a SKILL.md file this agent can carry to other tools.</Txt>}
    {full ? <Txt size={13} tone="muted">{`This agent has the maximum of ${SKILLS_MAX} skills.`}</Txt> : (
      <Labeled label="Add a skill">
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Field aria-label="New skill name" testID="skill-name" placeholder="weekly-review" value={name} maxLength={64} autoCapitalize="none" autoCorrect={false} editable={!busy}
              onChangeText={(text) => setName(text.toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, ''))} onSubmitEditing={add} />
          </View>
          <Button kind="soft" label="Add" icon="plus" testID="skill-add" disabled={!ready} onPress={add} style={{ minHeight: 46 }} />
        </View>
        <Txt size={12.5} tone="muted">
          {taken ? 'This agent already has a skill with that name.' : 'Lowercase letters, digits and single hyphens between words. The name can’t be changed after saving.'}
        </Txt>
      </Labeled>
    )}
  </>
}

function Automations({ files }: { files: string[] }) {
  const colors = useColors()
  return <>
    <Txt size={13} tone="muted">Glyph lists these files but does not schedule or run them.</Txt>
    {files.length ? (
      <View testID="agent-automations" role="list" style={{ paddingHorizontal: 13, borderRadius: 12, backgroundColor: colors.soft }}>
        {files.map((file) => <Txt key={file} role="listitem" selectable size={13} style={{ fontFamily: MONO, paddingVertical: 9 }}>{file}</Txt>)}
      </View>
    ) : <Txt testID="agent-automations">No automation files in this agent’s folder.</Txt>}
  </>
}

function Banner({ testID, actions, children }: { testID: string; actions?: ReactNode; children: string }) {
  const colors = useColors()
  return (
    <View style={{ paddingHorizontal: 22, paddingVertical: 10, gap: 8, backgroundColor: colors.soft }}>
      <Txt role="alert" testID={testID} size={13}>{children}</Txt>
      {actions ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{actions}</View> : null}
    </View>
  )
}

function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return <View style={{ gap: 6 }}><Txt size={12.5} weight="600" tone="muted">{label}</Txt>{children}</View>
}

function Field({ style, onFocus, onBlur, ...props }: TextInputProps) {
  const colors = useColors()
  const [focused, setFocused] = useState(false)
  // The border shows focus, so the browser outline and its system accent color are off.
  const web: object = { outlineStyle: 'none', caretColor: colors.accent }
  return (
    <TextInput {...props} selectionColor={colors.accent} placeholderTextColor={colors.muted}
      onFocus={(event) => { setFocused(true); onFocus?.(event) }} onBlur={(event) => { setFocused(false); onBlur?.(event) }}
      style={[{ color: colors.ink, fontSize: 16, minHeight: 46, paddingHorizontal: 13, borderRadius: 12, borderWidth: 1, borderColor: focused ? colors.accent : colors.line, backgroundColor: colors.base }, Platform.OS === 'web' ? web : null, style]} />
  )
}

/** Counts instead of capping, so a long paste is never cut off silently. */
function Editor({ label, detail, max, narrow, value, ...props }: TextInputProps & { label: string; detail?: string; max: number; narrow: boolean; value: string }) {
  const over = value.length - max
  return (
    <View style={{ flex: 1, gap: 6 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12 }}>
        <Txt size={12.5} weight="600" style={{ fontFamily: MONO }}>{label}</Txt>
        <Txt size={12.5} tone={over > 0 ? 'accent' : 'muted'}>{over > 0 ? `${count(over, 'character')} over` : `${value.length.toLocaleString('en-US')} / ${max.toLocaleString('en-US')}`}</Txt>
      </View>
      {detail ? <Txt size={12.5} tone="muted">{detail}</Txt> : null}
      <Field {...props} aria-label={label} value={value} multiline autoCapitalize="none" autoCorrect={false} spellCheck={false}
        style={{ flex: 1, minHeight: 220, paddingVertical: 12, fontFamily: MONO, fontSize: narrow ? 16 : 13.5, lineHeight: narrow ? 24 : 21, textAlignVertical: 'top' }} />
    </View>
  )
}
