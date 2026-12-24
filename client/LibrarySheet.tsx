import { useEffect, useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import type { LibraryInfo, ProjectFile, ToolRequest } from '../contracts'
import { Interrupted, type GlyphClient } from './connection'
import { nameIssue } from './DocumentEditor'
import { host } from './platform'
import { DropZone } from './DropZone'
import { pickFile, pickVideo, type PickedFile, type PickFile } from './pickFile'
import { libraryIssue, progressOf, sendFile } from './pickFileUpload'
import { Button, Sheet, Txt, useColors } from './ui'

type Props = {
  client: GlyphClient
  narrow: boolean
  onClose(): void
  allowed?: string[]
  selection?: ToolRequest
  onPlay(id: string, file: ProjectFile): void
  onUse(value: ToolRequest): void
}
type Tool = LibraryInfo['tools'][number]

// Timeouts and dropped connections carry browser wording. Only plain errors are written for people.
const reason = (failure: unknown, fallback: string) => failure instanceof Error && failure.name === 'Error' && failure.message ? failure.message : fallback
const accepts = (tool: Tool, name: string) => tool.extensions.some((extension) => name.toLowerCase().endsWith(extension))
const namesOf = (files: { name: string }[]) => files.map(({ name }) => name).join(', ')

export function LibrarySheet({ allowed, client, narrow, onClose, selection, onUse, onPlay }: Props) {
  const colors = useColors()
  const [info, setInfo] = useState<LibraryInfo>()
  const [toolId, setToolId] = useState(selection?.tool)
  /** In the order chosen, which is the order the tool receives. */
  const [picked, setPicked] = useState(selection?.files ?? [])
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
    setNotice('')
    try { await work() }
    catch (failure) { setError(reason(failure, fallback)) }
    finally { setBusy('') }
  }

  const load = async () => {
    const next = await client.library()
    const sameLibrary = next.id === (info?.id ?? selection?.library)
    // A disconnected folder lists nothing. Keep the choices until it can be checked again.
    const kept = !sameLibrary ? [] : !next.available ? picked
      : picked.filter((pick) => next.files.some((file) => file.name === pick.name && file.revision === pick.revision))
    const dropped = picked.filter((pick) => !kept.includes(pick))
    setInfo(next)
    setPicked(kept)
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

  const tools = info?.tools.filter(t => !allowed || allowed.includes(t.id)) ?? []
  const tool = tools.find(({ id }) => id === toolId) ?? (tools.length === 1 ? tools[0] : undefined)
  const unsupported = tool ? picked.filter(({ name }) => !accepts(tool, name)) : []
  const problem = !tool ? 'Choose a tool.'
    : !picked.length ? 'Choose at least one file.'
      : unsupported.length ? `${tool.label} can’t use ${namesOf(unsupported)}.`
        : picked.length > tool.limit ? `${tool.label} takes up to ${tool.limit} ${tool.limit === 1 ? 'file' : 'files'}.` : ''

  const toggle = ({ name, revision }: ProjectFile) => {
    if (picked.some((pick) => pick.name === name)) setPicked(picked.filter((pick) => pick.name !== name))
    else if (revision) setPicked(tool?.limit === 1 ? [{ name, revision }] : [...picked, { name, revision }])
  }

  const ready = Boolean(info?.available) && !busy
  const row = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 } as const

  return (
    <Sheet title="Library" testID="library-sheet" narrow={narrow} tall onClose={close}
      footer={info?.available ? <View style={{ paddingHorizontal: 22, paddingVertical: 14, gap: 10, borderTopWidth: 1, borderColor: colors.line }}>
        {tool ? <View testID="library-disclosure" style={{ gap: 2 }}>
          <Txt size={12.5} weight="600" tone="muted">With your next message</Txt>
          <Txt size={13}>{tool.description}</Txt>
        </View> : null}
        <View style={[row, { justifyContent: 'flex-end' }]}>
          <Txt role="status" testID="library-selection" size={13} tone="muted" style={{ flex: 1 }}>{problem || `${picked.length} selected`}</Txt>
          <Button kind="primary" label="Use in next message" testID="library-use" disabled={!ready || Boolean(problem)}
            onPress={() => { if (tool) onUse({ tool: tool.id, library: info.id, files: picked }) }} />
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
          {tools.map(({ id, label }) => {
            const selected = id === tool?.id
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

        {info.files.length ? <View role="group" aria-label="Files" testID="library-files" style={{ gap: 2 }}>
          {info.files.map((file) => {
            const order = picked.findIndex(({ name }) => name === file.name) + 1
            const blocked = order ? '' : !file.revision ? 'Can’t be used yet. Try refreshing.'
              : tool && !accepts(tool, file.name) ? `Not supported by ${tool.label}`
                : tool && tool.limit > 1 && picked.length >= tool.limit ? `Limit of ${tool.limit} reached` : ''
            return <View key={file.name} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Pressable role="checkbox" aria-checked={order > 0} aria-label={order ? `${file.name}, number ${order}` : blocked ? `${file.name}, ${blocked}` : file.name}
                testID={`library-file-${file.name}`} disabled={!ready || Boolean(blocked)} onPress={() => toggle(file)}
                style={{ flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 10, borderRadius: 11, backgroundColor: order ? colors.soft : 'transparent', opacity: blocked ? 0.5 : 1 }}>
                <View style={{ width: 22, height: 22, borderRadius: 7, alignItems: 'center', justifyContent: 'center', borderWidth: order ? 0 : 1.5, borderColor: colors.muted, backgroundColor: order ? colors.hot : 'transparent' }}>
                  {order ? <Txt size={12} weight="700" tone="onHot">{order}</Txt> : null}
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Txt numberOfLines={1}>{file.name}</Txt>
                  {blocked ? <Txt size={12} tone="muted">{blocked}</Txt> : null}
                </View>
              </Pressable>
              {file.revision && /\.(mp4|mov|webm|m4v)$/i.test(file.name)
                ? <Button label="Play" tone="accent" testID={'play-' + file.name} onPress={() => onPlay(info.id, file)} /> : null}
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
