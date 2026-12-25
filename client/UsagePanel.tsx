import { useMemo, useState } from 'react'
import { Pressable, View } from 'react-native'
import type { Message } from '../contracts'
import { Button, Icon, Txt, useColors } from './ui'
import { costText, isComplete, reportUsage, tokenText, type Meter, type TaskUsage, type Usage } from './usageTotals'

const DAY = 24 * 60 * 60 * 1000
const PERIODS = [{ id: 'week', label: '7 days', days: 7 }, { id: 'month', label: '30 days', days: 30 }, { id: 'all', label: 'All', days: 0 }] as const
const SHOWN = 6

const count = (value: number, one: string, many = one + 's') => `${value} ${value === 1 ? one : many}`

function outcomes(usage: Usage) {
  return [
    usage.failed && `${usage.failed} failed`, usage.stopped && `${usage.stopped} stopped`,
    usage.unconfirmed && `${usage.unconfirmed} unconfirmed`,
  ].filter(Boolean).join(' · ')
}

function specialists(usage: Usage) {
  if (!usage.specialists) return ''
  return count(usage.specialists, 'specialist run') + (usage.specialistsFailed ? ` (${usage.specialistsFailed} failed)` : '')
}

export function Segments<T extends string>({ label, items, value, onChange, testID }: {
  label: string; items: readonly { id: T; label: string }[]; value: T; onChange(value: T): void; testID: string
}) {
  const colors = useColors()
  return (
    <View role="radiogroup" aria-label={label} style={{ flexDirection: 'row', gap: 4, padding: 4, borderRadius: 13, backgroundColor: colors.soft }}>
      {items.map(item => (
        <Pressable key={item.id} role="radio" aria-checked={item.id === value} aria-label={item.label} testID={`${testID}-${item.id}`} onPress={() => onChange(item.id)}
          style={{ flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 10, outlineColor: colors.accent, backgroundColor: item.id === value ? colors.raised : 'transparent' }}>
          <Txt size={13} weight="600" tone={item.id === value ? 'accent' : 'muted'}>{item.label}</Txt>
        </Pressable>
      ))}
    </View>
  )
}

/** Totals and what they leave out. Shared with the model picker. */
export function UsageTotals({ usage }: { usage: Usage }) {
  const figure = (name: string, meter: Meter) => (
    <View style={{ flexGrow: 1, flexBasis: 88 }}>
      <Txt size={12} tone="muted">{name}</Txt>
      <Txt size={13} weight="500">{meter.some ? (isComplete(usage, meter) ? '' : 'At least ') + meter.sum.toLocaleString() : 'Unknown'}</Txt>
    </View>
  )
  const gaps = [
    !isComplete(usage, usage.tokens) && `Full token counts for ${usage.tokens.known} of ${usage.runs} replies.`,
    !isComplete(usage, usage.api) && `Full price estimates for ${usage.api.known} of ${usage.runs}.`,
  ].filter(Boolean).join(' ')
  return (
    <View style={{ gap: 8 }}>
      <View>
        <Txt size={18} weight="600">{tokenText(usage)}</Txt>
        <Txt>{costText(usage)} <Txt tone="muted">API equivalent</Txt></Txt>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {figure('Input', usage.input)}
        {figure('Cached input', usage.cached)}
        {figure('Output', usage.output)}
      </View>
      {gaps || usage.cached.some ? <Txt size={12.5} tone="muted">{gaps ? `${gaps} Missing usage is unknown, not zero. ` : ''}{usage.cached.some ? 'Input already includes cached tokens.' : ''}</Txt> : null}
    </View>
  )
}

export function UsagePanel({ messages, titleOf, onOpen }: { messages: Message[]; titleOf(threadId: string): string; onOpen(threadId: string): void }) {
  const colors = useColors()
  const [period, setPeriod] = useState<typeof PERIODS[number]['id']>('week')
  const [view, setView] = useState<'task' | 'model'>('task')
  const [expanded, setExpanded] = useState<string>()
  const [all, setAll] = useState(false)
  const report = useMemo(() => {
    const { days } = PERIODS.find(({ id }) => id === period)!
    return reportUsage(messages, days ? Date.now() - days * DAY : 0)
  }, [messages, period])
  const { total, direct, paseo, running, tasks, models } = report

  const line = ({ id, title, detail, usage, icon, open, nested, onPress }: {
    id: string; title: string; detail: string; usage: Usage; icon: 'forward' | 'up' | 'down'; open?: boolean; nested?: boolean; onPress(): void
  }) => {
    const numbers = `${tokenText(usage, true)} · ${costText(usage)}`
    return (
      <Pressable key={id} role="button" testID={id} onPress={onPress} aria-expanded={open}
        aria-label={`${icon === 'forward' ? 'Open ' : ''}${title}, ${numbers}, ${detail}`}
        style={(press) => ({
          flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, outlineColor: colors.accent,
          marginLeft: nested ? 12 : 0,
          backgroundColor: press.pressed || (press as { hovered?: boolean }).hovered || !nested ? colors.soft : 'transparent',
        })}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Txt numberOfLines={nested ? 1 : 2} weight="600">{title}</Txt>
          <Txt size={12.5}>{numbers}</Txt>
          <Txt size={12} tone="muted">{detail}</Txt>
        </View>
        <Icon name={icon} size={14} color={colors.muted} />
      </Pressable>
    )
  }
  const task = ({ threadId, usage }: TaskUsage, within = '') => line({
    id: `usage-task-${within}${threadId}`, title: titleOf(threadId), usage, icon: 'forward', nested: Boolean(within), onPress: () => onOpen(threadId),
    detail: [count(usage.runs, within ? 'run' : 'reply', within ? 'runs' : 'replies'), specialists(usage), outcomes(usage)].filter(Boolean).join(' · '),
  })
  const rows = view === 'task' ? tasks : models
  const hidden = all ? 0 : Math.max(0, rows.length - SHOWN)
  const limit = rows.length - hidden

  return (
    <View testID="usage-panel" style={{ gap: 14 }}>
      <Segments label="Period" testID="usage-period" items={PERIODS} value={period} onChange={next => { setPeriod(next); setAll(false) }} />
      {running ? <Txt size={12.5} tone="muted">{count(running, 'reply', 'replies')} still running. Usage is added after each one ends.</Txt> : null}
      {total.runs ? <>
        <View testID="usage-total" style={{ gap: 8 }}>
          <UsageTotals usage={total} />
          <Txt size={12.5} tone="muted">{[count(total.runs, 'live reply', 'live replies'), specialists(total), outcomes(total)].filter(Boolean).join(' · ')}</Txt>
        </View>
        <View testID="usage-billing" style={{ gap: 6, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.line }}>
          {direct.runs ? <Txt size={12.5}><Txt size={12.5} weight="600">Direct · </Txt>{costText(direct)} API equivalent. Runs on the CLI accounts signed in on your Mac. Plan limits and paid extras can apply.</Txt> : null}
          {paseo.runs ? <Txt size={12.5}><Txt size={12.5} weight="600">Paseo · </Txt>{costText(paseo)} API equivalent. Uses Paseo’s own accounts, which may charge you.</Txt> : null}
          <Txt size={12.5} tone="muted">These are estimates at API prices, not charges. Glyph can’t see your bill or what your subscription covers.</Txt>
        </View>
        <Segments label="Group usage" testID="usage-by" items={[{ id: 'task', label: 'By task' }, { id: 'model', label: 'By model' }]} value={view}
          onChange={next => { setView(next); setAll(false) }} />
        <View style={{ gap: 8 }}>
          {view === 'task' ? tasks.slice(0, limit).map(item => task(item)) : models.slice(0, limit).map(model => {
            const open = expanded === model.key
            const { cached } = model.usage
            return (
              <View key={model.key} style={{ gap: 4 }}>
                {line({
                  id: `usage-model-${model.key}`, title: model.label, usage: model.usage, icon: open ? 'up' : 'down', open, onPress: () => setExpanded(open ? undefined : model.key),
                  detail: [model.detail, count(model.usage.runs, 'run'), cached.some ? `${isComplete(model.usage, cached) ? '' : 'at least '}${cached.sum.toLocaleString()} cached` : 'cached unknown', outcomes(model.usage)].filter(Boolean).join(' · '),
                })}
                {open ? model.tasks.map(item => task(item, model.key + '-')) : null}
              </View>
            )
          })}
          {hidden ? <Button label={`Show ${hidden} more`} testID="usage-more" onPress={() => setAll(true)} style={{ minHeight: 44 }} /> : null}
        </View>
        <Txt size={12} tone="muted">{view === 'task' ? 'Specialist work is included once in the task that asked for it.'
          : 'Each specialist run counts under its own model. “As requested” means the provider didn’t report which model answered.'}</Txt>
      </> : running ? null : <Txt tone="muted">No live replies in this period. Simulated replies aren’t counted.</Txt>}
    </View>
  )
}
