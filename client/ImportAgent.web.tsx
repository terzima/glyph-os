import { useRef, useState, type ReactNode } from 'react'
import { ScrollView, TextInput, View } from 'react-native'
import type { AgentSkill } from '../contracts'
import type { ImportAgentProps } from './ImportAgent'
import { Avatar, Button, Txt, useColors } from './ui'

// Same limits as host/profiles.ts, which still has the final say.
const MAX = { name: 60, role: 100, avatar: 64, instructions: 16_000, skill: 8_000, skills: 12, json: 16_000 }
const SLUG = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/
const FOUND_MAX = 100
const DEFAULT_AVATAR = '✨'
const MONO = 'ui-monospace, Menlo, monospace'

type Found = { id: string; text: string; problem?: string }
type Preview = { folder: string; name: string; role: string; avatar: string; notice: string; instructions: string; skills: Found[] }

const reason = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback)

async function read(file: File, label: string, max: number) {
  if (file.size > max * 3) throw Error(`${label} is too long.`)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
  } catch {
    throw Error(`${label} could not be read as UTF-8 text.`)
  }
  if (text.includes('\0')) throw Error(`${label} is not plain text.`)
  if (text.length > max) throw Error(`${label} is longer than ${max.toLocaleString('en-US')} characters.`)
  return text
}

function line(value: unknown, max: number) {
  return typeof value === 'string' && value.trim() && value.length <= max && !/[\p{Cc}\p{Surrogate}\u2028\u2029]/u.test(value) ? value.trim() : ''
}

function emoji(value: unknown) {
  // Built here because an older WebKit rejects the v flag, which must not stop the whole app from loading.
  const single = new RegExp('^(?:\\p{RGI_Emoji}|\\p{Emoji_Presentation}|\\p{Extended_Pictographic})$', 'v')
  return typeof value === 'string' && value.length <= MAX.avatar && single.test(value) ? value : ''
}

/** Takes only name, role and avatar. Any other setting in the file is dropped here. */
async function identity(file: File | undefined) {
  const blank = { name: '', role: '', avatar: DEFAULT_AVATAR }
  if (!file) return { ...blank, notice: 'No agent.json here. Enter a name and role.' }
  let json: Record<string, unknown>
  try {
    json = JSON.parse(await read(file, 'agent.json', MAX.json))
    if (typeof json !== 'object' || json === null || Array.isArray(json)) throw Error()
  } catch {
    return { ...blank, notice: 'agent.json is not usable. Enter a name and role.' }
  }
  const found = { name: line(json.name, MAX.name), role: line(json.role, MAX.role), avatar: emoji(json.avatar) }
  const missing = (['name', 'role', 'avatar'] as const).filter((key) => !found[key])
  return {
    ...found, avatar: found.avatar || DEFAULT_AVATAR,
    notice: missing.length ? `agent.json has no usable ${missing.join(' or ')}.${found.avatar ? '' : ' You can change the avatar after importing.'}` : '',
  }
}

/** Only the three known paths are ever opened. The rest of the folder stays unread. */
async function preview(files: File[]): Promise<Preview> {
  const known = new Map<string, File>()
  const skillFiles: { id: string; file: File }[] = []
  for (const file of files) {
    const [, ...path] = file.webkitRelativePath.split('/')
    if (path.length === 1 && (path[0] === 'AGENTS.md' || path[0] === 'agent.json')) known.set(path[0], file)
    if (path.length === 3 && path[0] === 'skills' && path[2] === 'SKILL.md' && !path[1].startsWith('.')) skillFiles.push({ id: path[1], file })
  }
  const agents = known.get('AGENTS.md')
  if (!agents) throw Error('Choose an agent folder with AGENTS.md at its top level.')
  if (skillFiles.length > FOUND_MAX) throw Error(`This folder has more than ${FOUND_MAX} skills. Import a smaller copy.`)
  const instructions = await read(agents, 'AGENTS.md', MAX.instructions)
  if (!instructions.trim()) throw Error('AGENTS.md is empty.')
  const skills = await Promise.all(skillFiles.map(async ({ id, file }): Promise<Found> => {
    if (!SLUG.test(id)) return { id, text: '', problem: 'The folder name needs lowercase letters, numbers and single hyphens.' }
    try {
      const text = await read(file, 'SKILL.md', MAX.skill)
      return text.trim() ? { id, text } : { id, text: '', problem: 'SKILL.md is empty.' }
    } catch (error) {
      return { id, text: '', problem: reason(error, 'SKILL.md could not be read.') }
    }
  }))
  return {
    folder: agents.webkitRelativePath.split('/')[0], ...await identity(known.get('agent.json')), instructions,
    skills: skills.sort((a, b) => (a.id < b.id ? -1 : 1)),
  }
}

export function ImportAgent({ onImport, onCancel }: ImportAgentProps) {
  const input = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState<Preview | null>(null)
  const [reviewed, setReviewed] = useState(false)
  const [chosen, setChosen] = useState<string[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState<'reading' | 'importing' | null>(null)
  const [error, setError] = useState('')
  const supported = 'webkitdirectory' in HTMLInputElement.prototype

  const pick = async (files: File[]) => {
    setBusy('reading')
    setError('')
    setDraft(null)
    setReviewed(false)
    setChosen([])
    setOpen(null)
    try {
      setDraft(await preview(files))
    } catch (failure) {
      setError(reason(failure, 'That folder could not be read.'))
    }
    setBusy(null)
  }

  const name = line(draft?.name, MAX.name)
  const role = line(draft?.role, MAX.role)
  const submit = async () => {
    if (!draft || busy) return
    setBusy('importing')
    setError('')
    try {
      const skills: AgentSkill[] = draft.skills.filter(({ id, problem }) => !problem && chosen.includes(id)).map(({ id, text }) => ({ id, text }))
      // Stays busy on success, so a second press cannot create another agent before this unmounts.
      await onImport({ name, role, avatar: draft.avatar, instructions: draft.instructions, skills })
    } catch (failure) {
      setError(reason(failure, 'Could not import this agent.'))
      setBusy(null)
    }
  }

  const full = chosen.length >= MAX.skills
  const status = busy === 'reading' ? 'Reading folder…' : busy || !draft ? ''
    : !name || !role ? 'Enter a valid name and role to import.' : !reviewed ? 'Review the instructions to import.'
    : `${chosen.length} of ${draft.skills.length} skills selected`

  return (
    <View testID="import-agent" style={{ gap: 12 }}>
      <Txt size={13} tone="muted">Reads AGENTS.md, the name, role and avatar in agent.json, and each skill’s SKILL.md. Everything else is ignored. Your browser may call this an upload, but nothing leaves this device until you import.</Txt>
      {supported ? <>
        <Button kind="soft" label={draft ? 'Choose another folder' : 'Choose agent folder'} testID="import-choose" disabled={Boolean(busy)} onPress={() => input.current?.click()} />
        <input ref={input} type="file" webkitdirectory="" hidden disabled={Boolean(busy)} data-testid="import-input" onChange={(event) => {
          const files = [...event.currentTarget.files ?? []]
          // Lets the same folder be chosen again after it is fixed.
          event.currentTarget.value = ''
          void pick(files)
        }} />
      </> : <Txt testID="import-unavailable">This browser can’t choose folders. Use the Mac app or a desktop browser.</Txt>}

      {draft ? <>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Avatar emoji={draft.avatar} index={0} size={44} />
          <Txt testID="import-folder" weight="600" numberOfLines={1} style={{ flex: 1 }}>{draft.folder}</Txt>
        </View>
        {draft.notice ? <Txt testID="import-notice" size={13} tone="accent">{draft.notice}</Txt> : null}
        <Field label="Imported agent name" placeholder="Name" testID="import-name" max={MAX.name} disabled={Boolean(busy)} value={draft.name} onChange={(value) => setDraft({ ...draft, name: value })} />
        <Field label="Imported agent role" placeholder="Role" testID="import-role" max={MAX.role} disabled={Boolean(busy)} value={draft.role} onChange={(value) => setDraft({ ...draft, role: value })} />

        <Txt role="heading" weight="600">Instructions</Txt>
        <Source label="AGENTS.md" testID="import-instructions" text={draft.instructions} />
        <Check testID="import-reviewed" checked={reviewed} disabled={Boolean(busy)} onChange={setReviewed}>I reviewed these instructions</Check>

        <Txt role="heading" weight="600">Skills</Txt>
        <Txt size={13} tone="muted">
          {draft.skills.length ? `Choose only the ones you want, up to ${MAX.skills}. Scripts and other files beside a SKILL.md are not imported.` : 'No skills in this folder.'}
        </Txt>
        {draft.skills.map(({ id, text, problem }) => {
          const checked = chosen.includes(id)
          return (
            <View key={id} style={{ gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Check testID={`import-skill-${id}`} checked={checked} disabled={Boolean(busy || problem || (full && !checked))}
                    onChange={(on) => setChosen((now) => (on ? [...now, id] : now.filter((item) => item !== id)))}>{id}</Check>
                </View>
                {problem ? null : <Button label={`${open === id ? 'Hide' : 'View'} ${id}`} testID={`import-view-${id}`} onPress={() => setOpen(open === id ? null : id)}>
                  <Txt size={13} tone="muted">{open === id ? 'Hide' : 'View'}</Txt>
                </Button>}
              </View>
              {problem ? <Txt testID={`import-problem-${id}`} size={12.5} tone="muted">{problem}</Txt> : null}
              {open === id ? <Source label={`${id}/SKILL.md`} testID={`import-text-${id}`} text={text} /> : null}
            </View>
          )
        })}
      </> : null}

      {error ? <Txt role="alert" testID="import-error" tone="accent">{error}</Txt> : null}
      <Txt role="status" testID="import-status" size={13} tone="muted">{status}</Txt>
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
        <Button label="Cancel" testID="import-cancel" disabled={busy === 'importing'} onPress={onCancel} />
        {draft ? <Button kind="primary" label={busy === 'importing' ? 'Importing…' : 'Import agent'} testID="import-submit" disabled={Boolean(busy) || !reviewed || !name || !role} onPress={() => void submit()} /> : null}
      </View>
    </View>
  )
}

function Field({ label, placeholder, testID, max, disabled, value, onChange }: {
  label: string; placeholder: string; testID: string; max: number; disabled: boolean; value: string; onChange(value: string): void
}) {
  const colors = useColors()
  return <TextInput aria-label={label} placeholder={placeholder} placeholderTextColor={colors.muted} testID={testID} maxLength={max} editable={!disabled} value={value} onChangeText={onChange}
    style={{ padding: 12, borderRadius: 10, color: colors.ink, backgroundColor: colors.base }} />
}

/** A native checkbox, so Space, labels and screen readers work without extra code. */
function Check({ testID, checked, disabled, onChange, children }: { testID: string; checked: boolean; disabled: boolean; onChange(on: boolean): void; children: ReactNode }) {
  const colors = useColors()
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, opacity: disabled ? 0.55 : 1 }}>
      <input type="checkbox" data-testid={testID} checked={checked} disabled={disabled} onChange={(event) => onChange(event.currentTarget.checked)}
        style={{ width: 18, height: 18, margin: 0, flexShrink: 0, accentColor: colors.accent }} />
      <Txt weight="500" style={{ flexShrink: 1, wordBreak: 'break-word' } as object}>{children}</Txt>
    </label>
  )
}

function Source({ label, testID, text }: { label: string; testID: string; text: string }) {
  const colors = useColors()
  return (
    <ScrollView role="region" aria-label={label} tabIndex={0} nestedScrollEnabled style={{ maxHeight: 240, borderRadius: 12, backgroundColor: colors.base }} contentContainerStyle={{ padding: 12 }}>
      <Txt selectable testID={testID} size={12.5} style={{ fontFamily: MONO }}>{text}</Txt>
    </ScrollView>
  )
}
