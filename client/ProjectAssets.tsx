import { useState, useSyncExternalStore } from 'react'
import { View } from 'react-native'
import type { MediaSelection, ProjectAssets, ProjectFile } from '../contracts'
import type { GlyphClient } from './connection'
import { Button, Txt, useColors } from './ui'

export const MAX_ASSETS = 16
export type AssetRole = 'files' | 'references'
export type Asset = MediaSelection[number] & { role: AssetRole; state: 'ready' | 'changed' | 'missing' | 'unchecked' }

/** The saved collection as it is now, including edits from other devices. */
export function useProjectAssets(client: GlyphClient, project?: string) {
  const { snapshot } = useSyncExternalStore(client.subscribe, client.getState, client.getState)
  const thread = project ? snapshot?.threads.find(({ id }) => id === project) : undefined
  return { current: thread?.assets, archived: Boolean(thread?.work?.archived) }
}

export function countAssets(assets?: Pick<ProjectAssets, AssetRole>) {
  const sources = assets?.files.length ?? 0
  const references = assets?.references.length ?? 0
  return !sources && !references ? 'None saved yet'
    : `${sources} source ${sources === 1 ? 'file' : 'files'} · ${references} video ${references === 1 ? 'reference' : 'references'}`
}

export function checkAssets(assets: ProjectAssets | undefined, files: ProjectFile[]): Asset[] {
  const check = (role: AssetRole) => (assets?.[role] ?? []).map((asset): Asset => {
    const file = files.find(({ name }) => name === asset.name)
    return { ...asset, role, state: !file ? 'missing' : !file.revision ? 'unchecked' : file.revision === asset.revision ? 'ready' : 'changed' }
  })
  return [...check('files'), ...check('references')]
}

const hints = {
  ready: '', changed: 'Changed since it was saved', missing: 'No longer in this Library folder', unchecked: 'Can’t be checked yet. Try refreshing.',
}

type Props = {
  assets: Asset[]
  /** Saved from a Library folder other than the open one, so nothing can be checked or selected. */
  elsewhere: boolean
  archived: boolean
  disabled: boolean
  /** Why references can't be selected now, or empty. */
  referenceBlock: string
  revising: boolean
  onSelect(role: AssetRole): void
  onRemove(asset: Asset): void
  onUpdate(asset: Asset): void
  onClear(): void
}
export function ProjectAssetsPanel({ assets, elsewhere, archived, disabled, referenceBlock, revising, onSelect, onRemove, onUpdate, onClear }: Props) {
  const colors = useColors()
  const [managing, setManaging] = useState(false)
  const [clearing, setClearing] = useState(false)
  const of = (role: AssetRole) => assets.filter((asset) => asset.role === role)
  const selectable = (role: AssetRole) => of(role).some(({ state }) => state === 'ready')
  // Anything that needs a decision shows without opening the full list.
  const rows = managing ? assets : elsewhere ? [] : assets.filter(({ state }) => state !== 'ready')
  const locked = disabled || archived
  const row = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 } as const

  return <View role="group" aria-label="Project assets" testID="project-assets" style={{ gap: 10, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.base }}>
    <View style={row}>
      <View style={{ flex: 1, minWidth: 150 }}>
        <Txt weight="600">Project assets</Txt>
        <Txt size={13} tone="muted" testID="project-assets-count">{countAssets({ files: of('files'), references: of('references') })}</Txt>
      </View>
      {assets.length ? <Button label={managing ? 'Done' : 'Manage'} tone="muted" testID="project-assets-manage" onPress={() => { setManaging(!managing); setClearing(false) }} /> : null}
    </View>
    {!assets.length ? <Txt size={13} tone="muted">Select files below, then save them here to reuse in this project on any device.</Txt> : null}
    {archived ? <Txt size={13} tone="muted" testID="project-assets-archived">Reopen this project to change its assets.</Txt> : null}
    {elsewhere ? <Txt size={13} testID="project-assets-elsewhere">Saved from another Library folder. Choose that folder on the Mac to use them, or clear them to start from this one.</Txt> : null}
    {assets.length && !elsewhere ? <View style={{ gap: 4 }}>
      <View style={row}>
        {of('files').length && !revising ? <Button kind="soft" label="Select sources" testID="project-assets-select-files" disabled={disabled || !selectable('files')} onPress={() => onSelect('files')} /> : null}
        {of('references').length ? <Button kind="soft" label="Select references" testID="project-assets-select-references" disabled={disabled || Boolean(referenceBlock) || !selectable('references')} onPress={() => onSelect('references')} /> : null}
      </View>
      {of('references').length && referenceBlock ? <Txt size={12.5} tone="muted" testID="project-assets-reference-block">{referenceBlock}</Txt> : null}
    </View> : null}

    {rows.map((asset) => {
      const hint = elsewhere ? '' : hints[asset.state]
      return <View key={asset.name} testID={`project-asset-${asset.name}`} style={[row, { gap: 4 }]}>
        <View style={{ flex: 1, minWidth: 150 }}>
          <Txt numberOfLines={1}>{asset.name}</Txt>
          <Txt size={12} tone={hint ? 'accent' : 'muted'}>{asset.role === 'files' ? 'Source' : 'Reference'}{hint ? ` · ${hint}` : ''}</Txt>
        </View>
        {!elsewhere ? <View style={{ flexDirection: 'row' }}>
          {asset.state === 'changed' ? <Button label={`Save the current version of ${asset.name}`} testID={`project-asset-update-${asset.name}`} disabled={locked} onPress={() => onUpdate(asset)}>
            <Txt size={13} weight="500">Save current version</Txt>
          </Button> : null}
          <Button label={`Remove ${asset.name} from project assets`} testID={`project-asset-remove-${asset.name}`} disabled={locked} onPress={() => onRemove(asset)}>
            <Txt size={13} tone="muted">Remove</Txt>
          </Button>
        </View> : null}
      </View>
    })}

    {assets.length && (managing || elsewhere) ? clearing ? <View style={row}>
      <Txt size={13} style={{ flex: 1, minWidth: 150 }}>Clear all project assets? The files stay in their folder.</Txt>
      <Button label="Keep" tone="muted" testID="project-assets-clear-cancel" onPress={() => setClearing(false)} />
      <Button kind="soft" label="Clear" testID="project-assets-clear-confirm" disabled={locked} onPress={() => { setClearing(false); setManaging(false); onClear() }} />
    </View> : <View style={{ alignItems: 'flex-start' }}>
      <Button label="Clear all" tone="muted" testID="project-assets-clear" disabled={locked} onPress={() => setClearing(true)} />
    </View> : null}
  </View>
}
