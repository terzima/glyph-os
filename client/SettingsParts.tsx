import type { ReactNode } from 'react'
import { Pressable, ScrollView, View } from 'react-native'
import { agentTools, type Agent } from '../contracts'
import { Avatar, Button, Icon, Txt, useColors } from './ui'

/** Contract labels read "Name · what it shares". */
export function splitLabel(label: string) {
  const [title = label, ...rest] = label.split(' · ')
  const detail = rest.join(' · ')
  return { title, detail: detail.charAt(0).toUpperCase() + detail.slice(1) }
}

export function Section({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return <View style={{ gap: 10, paddingBottom: 14 }}>
    <View>
      <Txt role="heading" size={16} weight="600" style={{ letterSpacing: -0.2 }}>{title}</Txt>
      {detail ? <Txt size={13} tone="muted">{detail}</Txt> : null}
    </View>
    {children}
  </View>
}

export function SectionTabs<T extends string>({ items, value, onChange }: { items: readonly (readonly [T, string])[]; value: T; onChange(value: T): void }) {
  const colors = useColors()
  return <View style={{ borderBottomWidth: 1, borderColor: colors.line }}>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 12 }}>
      <View role="tablist" aria-label="Settings sections" style={{ flexDirection: 'row' }}>
        {items.map(([id, label]) => <Pressable key={id} role="tab" aria-selected={id === value} aria-label={label} testID={'settings-tab-' + id} onPress={() => onChange(id)}
          style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 10, borderBottomWidth: 2, borderColor: id === value ? colors.accent : 'transparent', outlineColor: colors.accent, outlineOffset: -2 }}>
          <Txt size={13.5} weight={id === value ? '600' : '400'} tone={id === value ? 'ink' : 'muted'}>{label}</Txt>
        </Pressable>)}
      </View>
    </ScrollView>
  </View>
}

/** Lines its text up with the section heading while the hover area extends past it. */
export function LinkRow({ title, detail, label = title, testID, leading, onPress }: {
  title: string; detail?: string; label?: string; testID: string; leading?: ReactNode; onPress(): void
}) {
  const colors = useColors()
  return <Button label={detail ? `${label}. ${detail}` : label} testID={testID} onPress={onPress}
    style={{ justifyContent: 'flex-start', gap: 12, minHeight: 54, paddingVertical: 7, marginHorizontal: -13 }}>
    {leading}
    <View style={{ flex: 1, minWidth: 0 }}>
      <Txt weight="500" numberOfLines={1}>{title}</Txt>
      {detail ? <Txt size={13} tone="muted" numberOfLines={2}>{detail}</Txt> : null}
    </View>
    <Icon name="forward" color={colors.muted} size={14} />
  </Button>
}

function permissionSummary({ tools = [] }: Agent) {
  const on = Object.entries(agentTools).filter(([id]) => tools.includes(id)).map(([, { label }]) => splitLabel(label).title)
  const delegates = tools.filter(id => id.startsWith('delegate/')).length
  if (delegates) on.push(`Delegates to ${delegates} ${delegates === 1 ? 'specialist' : 'specialists'}`)
  return on.join(', ') || 'No tools on'
}

export function PermissionRows({ agents, onOpen }: { agents: Agent[]; onOpen(agentId: string): void }) {
  return <View>{agents.map((agent, index) => <LinkRow key={agent.id} testID={'permissions-' + agent.id} title={agent.name}
    label={`Permissions for ${agent.name}`} detail={permissionSummary(agent)} leading={<Avatar emoji={agent.avatar} index={index} size={34} />}
    onPress={() => onOpen(agent.id)} />)}</View>
}
