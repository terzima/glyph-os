import { useState } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import { models, type Agent, type Message, type Model } from '../contracts'
import { titleFrom } from './connection'
import { Avatar, Button, Sheet, Txt, useColors, type ThemeName } from './ui'

type SheetProps = { narrow: boolean; onClose(): void }

function Choice({ label, detail, selected, testID, onPress }: { label: string; detail?: string; selected: boolean; testID: string; onPress(): void }) {
  const colors = useColors()
  return (
    <Pressable role="radio" aria-checked={selected} aria-label={label} testID={testID} onPress={onPress}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 12, borderRadius: 12, backgroundColor: selected ? colors.soft : 'transparent' }}>
      <View style={{ width: 18, height: 18, borderRadius: 9, borderWidth: selected ? 5 : 1.5, borderColor: selected ? colors.accent : colors.muted }} />
      <Txt weight="500" style={{ flex: 1 }}>{label}</Txt>
      {detail ? <Txt size={12.5} tone="muted">{detail}</Txt> : null}
    </Pressable>
  )
}

function useField() {
  const colors = useColors()
  return { color: colors.ink, fontSize: 16, minHeight: 46, paddingHorizontal: 13, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.base }
}

export function ModelSheet({ model, onPick, ...sheet }: SheetProps & { model: Model; onPick(model: Model): void }) {
  return (
    <Sheet title="Model" testID="model-sheet" {...sheet}>
      <View role="radiogroup" aria-label="Model" style={{ gap: 2 }}>
        {models.map((name, index) => <Choice key={name} label={name} detail="simulated" selected={name === model} testID={`model-${index}`} onPress={() => onPick(name)} />)}
      </View>
      <Txt size={13} tone="muted">Used from your next message. These are labels in this prototype. No provider is called.</Txt>
    </Sheet>
  )
}

export function SettingsSheet({ theme, agents, onTheme, onAvatar, ...sheet }: SheetProps & {
  theme: ThemeName; agents: Agent[]; onTheme(theme: ThemeName): void; onAvatar(agentId: string): void
}) {
  return (
    <Sheet title="Settings" testID="settings-sheet" {...sheet}>
      <View role="radiogroup" aria-label="Appearance" style={{ gap: 2 }}>
        <Choice label="Dark" selected={theme === 'dark'} testID="theme-dark" onPress={() => onTheme('dark')} />
        <Choice label="Light" selected={theme === 'light'} testID="theme-light" onPress={() => onTheme('light')} />
      </View>
      <View style={{ gap: 2 }}>
        <Txt role="heading" size={12} weight="600" tone="muted" style={{ paddingHorizontal: 12, marginBottom: 4 }}>Avatars</Txt>
        {agents.map((agent, index) => (
          <Button key={agent.id} label={`Change ${agent.name}’s avatar`} testID={`edit-avatar-${agent.id}`} onPress={() => onAvatar(agent.id)} style={{ justifyContent: 'flex-start', gap: 12, minHeight: 54 }}>
            <Avatar emoji={agent.avatar} index={index} size={34} />
            <Txt weight="500" style={{ flex: 1 }}>{agent.name}</Txt>
            <Txt size={13} tone="muted">Change</Txt>
          </Button>
        ))}
      </View>
      <Txt size={13} tone="muted">This is a simulated workspace. Agents and replies are samples, and no AI account or billing is connected.</Txt>
    </Sheet>
  )
}

const EMOJI = ['🧭', '🦉', '🎬', '📊', '📣', '🎨', '🐻', '🦊', '🐙', '🐝', '🌿', '🌻', '☕', '⚡', '🚀', '🛠️', '📚', '🔭', '🎧', '🍋', '🪴', '🌊', '⭐', '🤖']

export function AvatarSheet({ agent, index, onSave, ...sheet }: SheetProps & { agent: Agent; index: number; onSave(emoji: string): Promise<unknown> }) {
  const colors = useColors()
  const field = useField()
  const [emoji, setEmoji] = useState(agent.avatar)
  const { busy, error, run, clear } = useSubmit()
  const choose = (value: string) => {
    setEmoji(value)
    clear()
  }
  return (
    <Sheet title={`${agent.name}’s avatar`} testID="avatar-sheet" {...sheet}>
      <View style={{ alignItems: 'center' }}><Avatar emoji={emoji.trim() || agent.avatar} index={index} size={72} /></View>
      <View role="radiogroup" aria-label="Emoji" style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 4 }}>
        {EMOJI.map((option) => (
          <Pressable key={option} role="radio" aria-checked={option === emoji} aria-label={`Use ${option}`} testID={`emoji-${option}`} onPress={() => choose(option)}
            style={{ width: 46, height: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: option === emoji ? colors.soft : 'transparent', borderWidth: 1, borderColor: option === emoji ? colors.accent : 'transparent' }}>
            <Txt size={23}>{option}</Txt>
          </Pressable>
        ))}
      </View>
      <TextInput aria-label="Any emoji" testID="emoji-input" value={emoji} onChangeText={choose} maxLength={16} selectTextOnFocus style={[field, { textAlign: 'center' }]} />
      {error}
      <Button kind="primary" label={busy ? 'Saving…' : 'Save avatar'} testID="avatar-save" disabled={busy || !emoji.trim()} onPress={() => run(() => onSave(emoji.trim()))} />
    </Sheet>
  )
}

export function PromoteSheet({ message, agent, alreadyStarting, onAccept, ...sheet }: SheetProps & {
  message: Message; agent: Agent | undefined; alreadyStarting: boolean; onAccept(title: string): Promise<unknown>
}) {
  const colors = useColors()
  const field = useField()
  const [title, setTitle] = useState(() => titleFrom(message.text))
  const { busy, error, run } = useSubmit()
  const waiting = busy || alreadyStarting
  const name = agent?.name ?? 'this agent'
  return (
    <Sheet title="Start a project?" testID="promote-sheet" {...sheet}>
      <Txt tone="muted">Opens a fresh thread with {name} in its own tab. This chat stays as it is.</Txt>
      <View style={{ gap: 6 }}>
        <Txt size={12.5} weight="600" tone="muted">Name</Txt>
        <TextInput aria-label="Project name" testID="project-title" value={title} onChangeText={setTitle} maxLength={120} style={field} />
      </View>
      <View style={{ gap: 6 }}>
        <Txt size={12.5} weight="600" tone="muted">Goes with it</Txt>
        <View testID="promote-context" style={{ padding: 13, borderRadius: 12, backgroundColor: colors.soft, gap: 3 }}>
          <Txt size={12.5} tone="muted">{message.role === 'user' ? 'You' : name}</Txt>
          <Txt>{message.text}</Txt>
        </View>
        <Txt size={12.5} tone="muted">Only this message is copied. Nothing else from the chat is shared.</Txt>
      </View>
      {error}
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8 }}>
        <Button label="Stay in chat" tone="muted" testID="promote-decline" onPress={sheet.onClose} />
        <Button kind="primary" label={waiting ? 'Starting…' : 'Start project'} testID="promote-accept" disabled={waiting || !title.trim()} onPress={() => run(() => onAccept(title.trim()))} />
      </View>
    </Sheet>
  )
}

function useSubmit() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setMessage('')
    try {
      await work()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'That did not work.')
    }
    setBusy(false)
  }
  return { busy, run, clear: () => setMessage(''), error: message ? <Txt role="alert" testID="sheet-error" tone="accent">{message}</Txt> : null }
}
