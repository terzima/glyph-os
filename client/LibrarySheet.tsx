import { useEffect, useRef, useState } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import { frameRoutes } from '../contracts'
import type { LibraryInfo, MediaSelection, ProjectFile, ToolRequest } from '../contracts'
import { Interrupted, type GlyphClient } from './connection'
import { nameIssue } from './DocumentEditor'
import { host } from './platform'
import { Download } from './Download'
import { DropZone } from './DropZone'
import { pickFile, pickVideo, type PickedFile, type PickFile } from './pickFile'
import { libraryIssue, progressOf, sendFile } from './pickFileUpload'
import { checkAssets, MAX_ASSETS, ProjectAssetsPanel, useProjectAssets, type Asset, type AssetRole } from './ProjectAssets'
import { Button, Sheet, Txt, useColors } from './ui'

type Props = {
  client: GlyphClient
  narrow: boolean
  onClose(): void
  /** Project thread ID. Its saved assets show here and can be edited. */
  project?: string
  allowed?: string[]
  selection?: ToolRequest
  /** Tool to open with. Files already selected stay selected. */
  initialTool?: string
  onPlay(id: string, file: ProjectFile): void
  onUse(value: ToolRequest): void
}
type Tool = LibraryInfo['tools'][number]

// Timeouts and dropped connections carry browser wording. Only plain errors are written for people.
const reason = (failure: unknown, fallback: string) => failure instanceof Error && failure.name === 'Error' && failure.message ? failure.message : fallback
const accepts = (tool: Tool, name: string) => tool.extensions.some((extension) => name.toLowerCase().endsWith(extension))
/** Not a host tool. The model decides what to do with the files, within the tools this agent has. */
const AUTO = 'auto'
const FILTER_FROM = 6
const plain = (name: string) => name.normalize().toLowerCase()
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const namesOf = (files: { name: string }[]) => files.map(({ name }) => name).join(', ')

export function LibrarySheet({ allowed, client, narrow, onClose, selection, initialTool, onUse, onPlay, project }: Props) {
  const colors = useColors()
  const { current, archived } = useProjectAssets(client, project)
  const [info, setInfo] = useState<LibraryInfo>()
  const [toolId, setToolId] = useState(initialTool ?? selection?.tool ?? AUTO)
  /** In the order chosen, which is the order the tool receives. */
  const [picked, setPicked] = useState(selection?.files ?? [])
  /** Inspiration for a draft. Kept apart from picked so a reference is never sent as footage. */
  const [examples, setExamples] = useState(selection?.references ?? [])
  const revising = selection?.baseline
  const [adding, setAdding] = useState<'clip' | 'reference'>(revising ? 'reference' : 'clip')
  const [filter, setFilter] = useState('')
  const [projectOnly, setProjectOnly] = useState(false)
  /** Shown beside the save button, since the top of the sheet may be out of view. */
  const [assetError, setAssetError] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  /** Set while a phone file is on its way. */
  const [upload, setUpload] = useState<AbortController>()
  /** An interrupted phone file, kept so it can be sent again without choosing it again. */
  const [unsent, setUnsent] = useState<PickedFile>()
  const held = useRef<{ picked?: PickedFile; upload?: AbortController }>({})

  const run = async (label: string, fallback: string, work: () => Promise<void>) => {
    setBusy(label)
    setError('')
    setAssetError('')
    setNotice('')
    try { await work() }
    catch (failure) { setError(reason(failure, fallback)) }
    finally { setBusy('') }
  }

  const load = async () => {
    const next = await client.library()
    const sameLibrary = next.id === (info?.id ?? selection?.library)
    // A disconnected folder lists nothing. Keep the choices until it can be checked again.
    const keep = (picks: typeof picked) => !sameLibrary ? [] : !next.available ? picks
      : picks.filter((pick) => next.files.some((file) => file.name === pick.name && file.revision === pick.revision))
    const kept = keep(picked)
    const keptExamples = keep(examples)
    const dropped = [...picked, ...examples].filter((pick) => !kept.includes(pick) && !keptExamples.includes(pick))
    setInfo(next)
    setPicked(kept)
    setExamples(keptExamples)
    if (dropped.length) setNotice(`Changed or no longer in this library, so not selected: ${namesOf(dropped)}.`)
  }
  const refresh = () => run('Loading library…', 'Could not load the library. Try refreshing.', load)
  useEffect(() => { void refresh() }, [client])

  const chooseFolder = () => run('Choose a folder in the Finder window…', 'Could not choose a folder. Refresh to see the current one.', async () => {
    await client.chooseFolder()
    await load()
  })

  const reveal = (id: string, name?: string) => run('Opening Finder…', 'Could not show that in Finder.', () => client.reveal(id, name))

  const add = (files: File[], folders: string[]) => info && run('Adding files…', 'Could not add those files. Try refreshing.', async () => {
    const problems = folders.map((name) => `${name} is a folder. Add the files inside it.`)
    for (const [index, file] of files.entries()) {
      setBusy(`Adding ${file.name} (${index + 1} of ${files.length})…`)
      try { await client.importFile(info.id, file.name, file) }
      catch (failure) { problems.push(`${file.name}: ${reason(failure, 'could not confirm it was added.')}`) }
    }
    await load().catch(() => problems.push('Could not refresh the list. Try refreshing.'))
    setError(problems.join('\n'))
  })

  const release = () => {
    held.current.picked?.release?.()
    held.current.picked = undefined
    setUnsent(undefined)
  }
  useEffect(() => () => { held.current.upload?.abort(); held.current.picked?.release?.() }, [])
  const close = () => upload ? setError('A file is still being sent. Cancel the upload before closing.') : onClose()

  const send = (picked: PickedFile) => info && run(`Checking ${picked.name}…`, 'Could not add that file.', async () => {
    const { name, body } = picked
    if (!('send' in body)) return
    const abort = new AbortController()
    held.current.upload = abort
    setUpload(abort)
    try {
      const saved = await sendFile({
        name, file: body,
        transfer: { signal: abort.signal, onProgress: (sent, total) => setBusy(progressOf(name, sent, total)) },
        put: (transfer) => client.importFile(info.id, name, body, transfer),
        list: async () => {
          const next = await client.library()
          if (next.id !== info.id) return null
          setInfo(next)
          return next.files
        },
      })
      release()
      setError('')
      setNotice(`Added ${saved.name}.`)
      await load().catch(() => {})
    } catch (failure) {
      if (failure instanceof Interrupted) setUnsent(picked)
      else release()
      throw failure
    } finally {
      held.current.upload = undefined
      setUpload(undefined)
    }
  })
  const pick = async (from: PickFile) => {
    let picked: PickedFile | null = null
    await run('Preparing the file…', 'Could not open that file.', async () => {
      picked = await from('')
      if (!picked) return
      release()
      held.current.picked = picked
      const { name, body } = picked
      const problem = libraryIssue(name, body.size) || nameIssue(name, name.slice(name.lastIndexOf('.')))
      if (!problem) return
      release()
      picked = null
      throw new Error(problem)
    })
    if (picked) await send(picked)
  }

  const tools = info?.tools.filter(t => (!allowed || allowed.includes(t.id)) && (!revising || t.id === selection.tool)) ?? []
  const auto = toolId === AUTO && !revising
  const tool = auto ? undefined : tools.find(({ id }) => id === toolId) ?? (tools.length === 1 ? tools[0] : undefined)
  const cut = tools.find(({ id }) => id === 'cut')
  const drafting = auto ? Boolean(cut && picked.length + examples.length && picked.every(({ name }) => accepts(cut, name))) : tool?.id === 'cut'
  const references = drafting ? examples : []
  const total = picked.length + references.length
  const chosen = [...picked, ...references]
  const unsupported = chosen.filter(({ name }) => auto ? !tools.some((each) => accepts(each, name)) : tool && !accepts(tool, name))
  /** In automatic mode, the tools that could take everything chosen so far. */
  const matching = auto ? tools.filter((each) => chosen.every(({ name }) => accepts(each, name)) && (!references.length || each === cut)) : []
  const eligible = matching.filter(({ limit }) => total <= limit)
  const most = (some: Tool[]) => Math.max(...some.map(({ limit }) => limit))
  const autoProblem = !picked.length ? references.length ? 'Choose at least one clip, not only references.' : 'Choose at least one file.'
    : unsupported.length ? `This agent’s tools can’t use ${namesOf(unsupported)}.`
      : !matching.length ? 'Choose documents or videos, not both.'
        : !eligible.length ? `Attach up to ${most(matching)} files${references.length ? ', counting references' : ''}.` : ''
  const music = (name: string) => /\.(mp3|m4a|wav)$/i.test(name)
  const tracks = picked.filter(f => music(f.name))
  const problem = drafting && tracks.length && (tracks.length > 8 || tracks.length === picked.length)
    ? 'Select video clips and up to eight audio files.'
    : auto ? autoProblem : !tool ? 'Choose a tool.'
    : revising && !same(picked, selection.files) ? 'This draft’s source footage changed, so it can’t be revised. Close Library and remove the revision to start again.'
    : !picked.length ? drafting ? 'Choose at least one clip to edit.' : 'Choose at least one file.'
      : unsupported.length ? `${tool.label} can’t use ${namesOf(unsupported)}.`
        : total > tool.limit ? `${tool.label} takes up to ${tool.limit} ${tool.limit === 1 ? 'file' : 'files'}${drafting ? ', counting references' : ''}.` : ''

  const autoBlock = (name: string) => {
    const able = tools.filter((each) => accepts(each, name))
    const together = able.filter((each) => matching.includes(each) && (!drafting || adding === 'clip' || each === cut))
    return !able.length ? 'Not supported by this agent’s tools'
      : !together.length ? 'Can’t be combined with the selected files'
        : total >= most(together) ? `Limit of ${most(together)} reached` : ''
  }
  const autoDisclosure = !total ? 'Choose documents or videos, attach them, then just ask.'
    : eligible.some(({ id }) => id === 'read') ? 'The names and text of these documents go to your model so it can reply.'
      : `Timing, format and any speech transcripts from these videos${references.length ? ' and references' : ''} go to your model. It can reply${cut && eligible.includes(cut) ? ' or render a new draft' : ''}. No video${drafting ? ' or audio is' : ', audio or still frames are'} sent.`
  const disclosure = !auto ? tool?.description : tools.length && (!problem || !total) ? autoDisclosure : ''

  const toggle = ({ name, revision }: ProjectFile) => {
    if (picked.some((pick) => pick.name === name)) setPicked(picked.filter((pick) => pick.name !== name))
    else if (references.some((pick) => pick.name === name)) setExamples(references.filter((pick) => pick.name !== name))
    else if (revision && drafting && adding === 'reference') setExamples([...references, { name, revision }])
    else if (revision) setPicked(tool?.limit === 1 ? [{ name, revision }] : [...picked, { name, revision }])
  }

  const clips = picked.filter(f => !music(f.name))
  const summary = !drafting ? `${picked.length} selected`
    : `${clips.length} ${clips.length === 1 ? 'clip' : 'clips'} to edit: ${namesOf(clips)}`
      + (tracks.length ? `\nAudio: ${namesOf(tracks)}` : '')
      + (references.length ? `\n${references.length} for reference only: ${namesOf(references)}` : '')
  // Sharing was agreed for one exact selection, so any change asks again.
  const unchanged = (tool?.id ?? (auto ? AUTO : undefined)) === selection?.tool && info?.id === selection?.library && same(picked, selection?.files) && same(references, selection?.references ?? [])
  const sharing = !drafting ? '' : !selection?.visuals ? 'Still frames: not shared. Claude and Codex can turn this on beside your message.'
    : unchanged ? `Still frames: up to 24 shared with ${frameRoutes[selection.visualsTo ?? 'codex']} from ${references.length ? 'clips and references' : 'clips'}.${selection.visualsTo?.startsWith('paseo/') ? ' Paseo keeps copies on the host Mac.' : ''}`
      : 'Still frames: sharing turns off because the selection changed. Turn it on again beside your message.'
  const files = info?.files ?? []

  const assets = checkAssets(current, files)
  const elsewhere = Boolean(assets.length && info && current?.library !== info.id)
  const savedAs = (name: string) => assets.find((asset) => plain(asset.name) === plain(name))
  const added = (picks: MediaSelection) => picks.filter(({ name }) => !savedAs(name))
  const fresh = added(chosen).length
  const older = chosen.filter(({ name, revision }) => { const saved = savedAs(name); return saved && saved.revision !== revision })
  const otherRole = [...picked.filter(({ name }) => savedAs(name)?.role === 'references'), ...references.filter(({ name }) => savedAs(name)?.role === 'files')]
  const over = assets.length + fresh - MAX_ASSETS
  const saveBlock = !chosen.length ? '' : archived ? 'Reopen this project to save assets.'
    : elsewhere ? 'Project assets come from another Library folder. Clear them to save from this one.'
      : fresh && over > 0 ? `A project holds up to ${MAX_ASSETS} assets. Remove ${over} to save this selection.` : ''
  const saveHint = saveBlock || (elsewhere ? '' : [
    older.length ? `The project has an earlier version of ${namesOf(older)}. Update it under Project assets.` : '',
    otherRole.length ? `Saved in the project with a different role: ${namesOf(otherRole)}. Remove it there first to change that.` : '',
  ].filter(Boolean).join('\n'))
  const savedAlready = Boolean(chosen.length && !fresh && !saveHint)

  const saveAssets = (next: { files: MediaSelection; references: MediaSelection }) => info && project && run('Saving project assets…', 'Could not save project assets. Try again.', async () => {
    const bare = (picks: MediaSelection) => picks.map(({ name, revision }) => ({ name, revision }))
    // The version on screen, so a change from another device is refused instead of overwritten.
    try { await client.submit({ type: 'assets', threadId: project, version: current?.version ?? 0, library: info.id, files: bare(next.files), references: bare(next.references) }) }
    catch (failure) { setAssetError(reason(failure, 'Could not save project assets. Try again.')) }
  })
  const saved = { files: current?.files ?? [], references: current?.references ?? [] }
  const saveSelection = () => saveAssets({ files: [...saved.files, ...added(picked)], references: [...saved.references, ...added(references)] })
  const removeAsset = ({ name, role }: Asset) => saveAssets({ ...saved, [role]: saved[role].filter((asset) => asset.name !== name) })
  const updateAsset = ({ name, role }: Asset) => {
    const revision = files.find((file) => file.name === name)?.revision
    if (revision) void saveAssets({ ...saved, [role]: saved[role].map((asset) => asset.name === name ? { name, revision } : asset) })
  }

  const referenceBlock = !cut ? 'This agent can’t make drafts, so references can’t be used.'
    : !auto && tool?.id !== 'cut' ? `Choose ${revising ? '' : 'Automatic or '}${cut.label} to use references.`
      : !picked.every(({ name }) => accepts(cut, name)) ? 'References can’t be combined with the selected documents.' : ''
  /** Adds to the selection. Files already chosen keep their role and order. */
  const selectAssets = (role: AssetRole) => {
    const left: string[] = []
    const more: MediaSelection = []
    for (const { name, revision, state } of assets.filter((asset) => asset.role === role)) {
      if ((role === 'files' ? picked : examples).some((pick) => pick.name === name)) continue
      const usable = role === 'references' || references.length ? cut && accepts(cut, name) && !(role === 'references' && music(name))
        : tool ? accepts(tool, name) : tools.some((each) => accepts(each, name))
      if (state !== 'ready') left.push(`${name} (${state === 'changed' ? 'changed' : state === 'missing' ? 'missing' : 'can’t be checked'})`)
      else if ((role === 'files' ? examples : picked).some((pick) => pick.name === name)) left.push(`${name} (already chosen as ${role === 'files' ? 'a reference' : 'a source'})`)
      else if (!usable) left.push(`${name} (can’t be used with this choice)`)
      else more.push({ name, revision })
    }
    if (role === 'files') setPicked([...picked, ...more])
    else setExamples([...examples, ...more])
    setError('')
    setNotice([more.length ? `Selected ${namesOf(more)}.` : left.length ? '' : 'These are already selected.', left.length ? `Not selected: ${left.join(', ')}.` : ''].filter(Boolean).join('\n'))
  }

  const scoped = projectOnly && assets.length > 0 && !elsewhere
  const listed = scoped ? files.filter(({ name }) => savedAs(name)) : files
  const filterable = files.length >= FILTER_FROM
  const visible = filterable ? listed.filter(({ name }) => plain(name).includes(plain(filter.trim()))) : listed

  const ready = Boolean(info?.available) && !busy
  const row = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 } as const

  return (
    <Sheet title="Library" testID="library-sheet" narrow={narrow} tall onClose={close}
      footer={info?.available ? <View style={{ paddingHorizontal: 22, paddingVertical: 14, gap: 10, borderTopWidth: 1, borderColor: colors.line }}>
        {disclosure ? <View testID="library-disclosure" style={{ gap: 2 }}>
          <Txt size={12.5} weight="600" tone="muted">With your next message</Txt>
          <Txt size={13}>{disclosure}</Txt>
          {sharing ? <Txt size={13} testID="library-sharing">{sharing}</Txt> : null}
        </View> : null}
        {assetError ? <Txt role="alert" size={13} tone="accent" testID="project-assets-error">{assetError}</Txt> : null}
        {project && saveHint ? <Txt size={13} tone="muted" testID="project-assets-hint">{saveHint}</Txt> : null}
        <View style={[row, { justifyContent: 'flex-end' }]}>
          <Txt role="status" testID="library-selection" size={13} tone="muted" style={{ flex: 1, minWidth: project ? narrow ? '100%' : 160 : undefined }}>{problem || summary}</Txt>
          {project ? <Button kind="soft" label={savedAlready ? 'Saved to project' : 'Save to project'} testID="project-assets-save" disabled={!ready || !fresh || Boolean(saveBlock)} onPress={() => void saveSelection()} /> : null}
          <Button kind="primary" label={auto ? 'Attach' : 'Use in next message'} testID="library-use" disabled={!ready || Boolean(problem)}
            onPress={() => { if (auto || tool) onUse({
              tool: tool?.id ?? AUTO, library: info.id, files: picked,
              ...(references.length ? { references } : {}), ...(revising ? { baseline: revising } : {}),
              ...(drafting && unchanged && selection?.visuals ? { visuals: true, visualsTo: selection.visualsTo } : {}),
            }) }} />
        </View>
      </View> : null}>
      <View style={{ gap: 4 }}>
        {info?.folder ? <Txt selectable size={13} tone="muted" testID="library-folder">{info.folder}</Txt> : null}
        <View style={row}>
          {host && <><Button kind="soft" label="Choose folder" testID="library-choose" disabled={Boolean(busy)} onPress={() => void chooseFolder()} />
          <Button label="Show in Finder" testID="library-reveal" disabled={!ready} onPress={() => { if (info) void reveal(info.id) }} /></>}
          <Button label="Refresh" tone="muted" testID="library-refresh" disabled={Boolean(busy)} onPress={() => void refresh()} />
        </View>
      </View>
      {error ? <Txt role="alert" testID="library-error" tone="accent">{error}</Txt> : null}
      {busy || notice ? <Txt role="status" testID="library-status" size={13} tone="muted">{busy || notice}</Txt> : null}
      {info && !info.available ? <Txt testID="library-unavailable">This folder isn’t available. Reconnect its drive and refresh, or choose another folder.</Txt> : null}

      {info?.available ? <>
        {tools.length ? <View role="radiogroup" aria-label="Tool" testID="library-tools" style={row}>
          {[...(revising ? [] : [{ id: AUTO, label: 'Automatic' }]), ...tools].map(({ id, label }) => {
            const selected = auto ? id === AUTO : id === tool?.id
            return <Pressable key={id} role="radio" aria-checked={selected} aria-label={label} testID={`library-tool-${id}`} disabled={!ready} onPress={() => setToolId(id)}
              style={{ minHeight: 40, justifyContent: 'center', paddingHorizontal: 13, borderRadius: 11, borderWidth: 1, borderColor: selected ? colors.accent : colors.line, backgroundColor: selected ? colors.soft : 'transparent' }}>
              <Txt weight="500">{label}</Txt>
            </Pressable>
          })}
        </View> : <Txt testID="library-no-tools" tone="muted">{allowed?.length === 0 ? 'Enable Library tools in this agent’s Tools tab.' : 'No tools are available for these files.'}</Txt>}

        {pickFile && pickVideo ? <View testID="library-pick" style={{ gap: 8 }}>
          <View style={row}>
            {upload ? <Button kind="soft" label="Cancel upload" testID="library-cancel" disabled={upload.signal.aborted} onPress={() => { upload.abort(); setBusy('Cancelling…') }} />
              : unsent ? <>
                <Button kind="soft" label={`Try ${unsent.name} again`} testID="library-retry" disabled={!ready} onPress={() => void send(unsent)} />
                <Button label="Discard" tone="muted" testID="library-discard" disabled={!ready} onPress={() => { release(); setError('') }} />
              </> : <>
                <Button kind="soft" label="Add from Files" icon="plus" testID="library-add" disabled={!ready} onPress={() => { if (pickFile) void pick(pickFile) }} />
                <Button kind="soft" label="Video from Photos" testID="library-add-video" disabled={!ready} onPress={() => { if (pickVideo) void pick(pickVideo) }} />
              </>}
          </View>
          <Txt size={13} tone="muted">One file at a time. Keep Glyph open until it finishes.</Txt>
        </View> : <DropZone disabled={!ready} onFiles={(files, folders) => void add(files, folders)} />}

        {revising ? <Txt testID="library-revising">Revising {revising.name}. It keeps the same source footage. You can change the references.</Txt>
          : drafting ? <View role="radiogroup" aria-label="Choose files as" testID="library-roles" style={row}>
            {([['clip', 'Clips to edit'], ['reference', 'References']] as const).map(([id, label]) => {
              const selected = id === adding
              return <Pressable key={id} role="radio" aria-checked={selected} aria-label={label} testID={`library-role-${id}`} disabled={!ready} onPress={() => setAdding(id)}
                style={{ minHeight: 40, justifyContent: 'center', paddingHorizontal: 13, borderRadius: 11, borderWidth: 1, borderColor: selected ? colors.accent : colors.line, backgroundColor: selected ? colors.soft : 'transparent' }}>
                <Txt weight="500">{label}</Txt>
              </Pressable>
            })}
          </View> : null}
        {drafting && adding === 'reference' ? <Txt size={13} tone="muted">References show the style you want. Their footage is never used in the edit.</Txt> : null}
        {project ? <ProjectAssetsPanel assets={assets} elsewhere={elsewhere} archived={archived} disabled={!ready} referenceBlock={referenceBlock} revising={Boolean(revising)}
          onSelect={selectAssets} onRemove={(asset) => void removeAsset(asset)} onUpdate={updateAsset} onClear={() => void saveAssets({ files: [], references: [] })} /> : null}
        {project && assets.length && !elsewhere ? <Pressable role="checkbox" aria-checked={scoped} aria-label="Project assets only" testID="library-project-only" onPress={() => setProjectOnly(!projectOnly)}
          style={{ alignSelf: 'flex-start', minHeight: 40, justifyContent: 'center', paddingHorizontal: 13, borderRadius: 11, borderWidth: 1, borderColor: scoped ? colors.accent : colors.line, backgroundColor: scoped ? colors.soft : 'transparent' }}>
          <Txt weight="500">Project assets only</Txt>
        </Pressable> : null}
        {filterable ? <TextInput aria-label="Filter files by name" testID="library-filter" placeholder="Filter by name" placeholderTextColor={colors.muted} value={filter} onChangeText={setFilter}
          style={{ minHeight: 42, paddingHorizontal: 13, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.base, color: colors.ink, fontSize: 16 }} /> : null}
        {files.length && !visible.length ? <Txt role="status" testID="library-no-match" tone="muted">{scoped ? listed.length ? 'No project assets match that name.' : 'None of the project’s assets are in this folder.' : 'No files match that name.'}</Txt> : null}

        {files.length ? <View role="group" aria-label="Files" testID="library-files" style={{ gap: 2 }}>
          {visible.map((file) => {
            const order = picked.findIndex(({ name }) => name === file.name) + 1
            const reference = references.findIndex(({ name }) => name === file.name) + 1
            const mark = order ? String(order) : reference ? `R${reference}` : ''
            const role = order && music(file.name) ? 'Audio' : reference ? 'Reference only' : order && revising ? 'Footage in this draft' : ''
            const blocked = mark ? '' : !file.revision ? 'Can’t be used yet. Try refreshing.'
              : drafting && adding === 'reference' && music(file.name) ? 'References must be videos'
              : auto ? autoBlock(file.name) : tool && !accepts(tool, file.name) ? `Not supported by ${tool.label}`
                : tool && tool.limit > 1 && total >= tool.limit ? `Limit of ${tool.limit} reached` : ''
            const asset = project && !elsewhere ? savedAs(file.name) : undefined
            const detail = [blocked || role, asset ? `Project ${asset.role === 'files' ? 'source' : 'reference'}${asset.state === 'changed' ? ', changed since saved' : ''}` : ''].filter(Boolean).join(' · ')
            return <View key={file.name} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
              <Pressable role="checkbox" aria-checked={Boolean(mark)} aria-label={reference ? `${file.name}, reference ${reference}` : order ? `${file.name}, number ${order}` : blocked ? `${file.name}, ${blocked}` : file.name}
                testID={`library-file-${file.name}`} disabled={!ready || Boolean(blocked) || Boolean(order && revising)} onPress={() => toggle(file)}
                style={{ flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 10, borderRadius: 11, backgroundColor: mark ? colors.soft : 'transparent', opacity: blocked ? 0.5 : 1 }}>
                <View style={{ width: 22, height: 22, borderRadius: 7, alignItems: 'center', justifyContent: 'center', borderWidth: mark ? 0 : 1.5, borderColor: colors.muted, backgroundColor: mark ? colors.hot : 'transparent' }}>
                  {mark ? <Txt size={12} weight="700" tone="onHot">{mark}</Txt> : null}
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Txt numberOfLines={1}>{file.name}</Txt>
                  {detail ? <Txt size={12} tone="muted">{detail}</Txt> : null}
                </View>
              </Pressable>
              {file.revision && /\.(mp4|mov|webm|m4v)$/i.test(file.name)
                ? <Button label="Play" tone="accent" testID={'play-' + file.name} onPress={() => onPlay(info.id, file)} /> : null}
              {file.revision && /\.mp4$/i.test(file.name)
                ? <Download client={client} library={info.id} name={file.name} revision={file.revision} compact /> : null}
              {host && <Button label={`Show ${file.name} in Finder`} testID={`library-reveal-${file.name}`} disabled={!ready} onPress={() => void reveal(info.id, file.name)}>
                <Txt size={13} tone="muted">Show</Txt>
              </Button>}
            </View>
          })}
        </View> : <Txt testID="library-empty" tone="muted">No files in this folder yet.</Txt>}
      </> : null}
    </Sheet>
  )
}
