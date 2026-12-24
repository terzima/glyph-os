import { useEffect, useState } from 'react'
import { Pressable, ScrollView, TextInput, View } from 'react-native'
import type { Message, ProjectFile } from '../contracts'
import { titleFrom, type GlyphClient } from './connection'
import { DocumentEditor, editable, freeStem, MAX_TEXT, nameIssue, nameOf, same, taken, type Revision } from './DocumentEditor'
import { pickFile } from './pickFile'
import { Button, Sheet, Txt, useColors } from './ui'

const MAX_FILE = 512 * 1024 * 1024
const PAGE = 12
const FILTER_FROM = 6
// Every entry must also be accepted by host/files.ts.
const TEXT = ['.md', '.txt', '.csv', '.tsv', '.json', '.srt', '.vtt']
const MEDIA = ['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.mp3', '.m4a', '.wav', '.aac', '.flac', '.ogg', '.opus', '.aif', '.aiff']

type Listing = { files: ProjectFile[]; probe: boolean; folder: string }
type Pending = { stem: string; ext: string; body: Blob }
type Props = {
  narrow: boolean
  onClose(): void
  client: GlyphClient
  /** Thread ID. Key the sheet by it, so nothing carries over between projects. */
  project: string
  messages: Message[]
  onInsert(text: string): void
}

const sizeOf = (bytes: number) => bytes < 1024 ? `${bytes} B`
  : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB`
    : bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`
// Timeouts and dropped connections carry browser wording. Only plain errors are written for people.
const reason = (failure: unknown, fallback: string) => failure instanceof Error && failure.name === 'Error' && failure.message ? failure.message : fallback

/** Exactly what the draft receives, and what the preview shows. */
const insertion = ({ name, kind }: ProjectFile, text: string) => kind === 'text'
  ? `File: ${name}\n\n${text}`
  : `Technical details of ${name}, read by FFprobe. The recording itself is not included and has not been watched or heard.\n\n${text}`

export function FilesSheet({ narrow, onClose, client, project, messages, onInsert }: Props) {
  const colors = useColors()
  const [listing, setListing] = useState<Listing>()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [preview, setPreview] = useState<Revision>()
  const [choosing, setChoosing] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const [pending, setPending] = useState<Pending>()
  const [editing, setEditing] = useState<{ source?: Revision }>()
  const [filter, setFilter] = useState('')

  const files = listing?.files ?? []
  const filterable = files.length >= FILTER_FROM
  const visible = filterable ? files.filter((file) => file.name.normalize().toLowerCase().includes(filter.trim().normalize().toLowerCase())) : files
  const replies = messages.filter((message) => message.threadId === project && message.role === 'assistant'
    && message.status === 'completed' && !message.result?.error && message.text.trim())

  const run = async (label: string, fallback: string, work: () => Promise<void>) => {
    setBusy(label)
    setError('')
    setNotice('')
    try { await work() }
    catch (failure) { setError(reason(failure, fallback)) }
    finally { setBusy('') }
  }
  const load = () => run('Loading files…', 'Could not load the files. Try refreshing.', async () => setListing(await client.projectFiles(project)))
  useEffect(() => { void load() }, [client, project])

  const back = () => {
    setError('')
    if (pending) setPending(undefined)
    else if (preview) setPreview(undefined)
    else setChoosing(false)
  }

  const inspect = (file: ProjectFile) => run(file.kind === 'text' ? `Opening ${file.name}…` : `Reading details of ${file.name}…`, 'Could not read that file.', async () => {
    const { text } = await client.inspectFile(project, file.name)
    setPreview({ file, text })
  })

  const put = async (name: string, body: Blob) => {
    try {
      const saved = await client.putFile(project, name, body)
      setListing((old) => old && { ...old, files: [...old.files.filter((file) => !same(file.name, saved.name)), saved] })
      setFilter('')
      return saved
    } catch (failure) {
      // The file may have landed, or someone else may hold the name. Show the current list either way.
      await client.projectFiles(project).then(setListing, () => {})
      throw failure
    }
  }
  const save = (item: Pending) => run(`Saving ${nameOf(item)}…`, 'Could not save the file.', async () => {
    const saved = await put(nameOf(item), item.body)
    setPending(undefined)
    setChoosing(false)
    setNotice(`Saved ${saved.name}.`)
  })
  const saveDocument = async (name: string, text: string) => {
    const body = new Blob([text], { type: 'text/plain' })
    const file = await put(name, body).catch(async (failure): Promise<ProjectFile> => {
      // If only the reply was lost, the file already holds this text. Saving again would leave two copies.
      const landed = await client.inspectFile(project, name).catch(() => undefined)
      if (landed?.text !== text) throw new Error(reason(failure, 'Could not reach Glyph. Try again.'))
      return { name, size: body.size, kind: 'text' }
    })
    // Going back from the editor shows the version just saved.
    setPreview({ file, text })
    return file
  }

  const importFile = async () => {
    if (!pickFile || !listing) return
    setError('')
    setNotice('')
    try {
      const picked = await pickFile([...TEXT, ...MEDIA].join(','))
      if (!picked) return
      const dot = picked.name.lastIndexOf('.')
      const ext = dot > 0 ? picked.name.slice(dot) : ''
      const isText = TEXT.includes(ext.toLowerCase())
      const { size } = picked.body
      const problem = !isText && !MEDIA.includes(ext.toLowerCase()) ? 'Choose a Markdown, plain text, video or audio file.'
        : !size ? `${picked.name} is empty.`
          : isText && size > MAX_TEXT ? `${picked.name} is ${sizeOf(size)}. Text files can be up to 64 KB.`
            : size > MAX_FILE ? `${picked.name} is ${sizeOf(size)}. Recordings can be up to 512 MB.` : ''
      if (problem) return setError(problem)
      const item = { stem: picked.name.slice(0, dot), ext, body: picked.body }
      setPending(item)
      if (!taken(listing.files, nameOf(item))) await save(item)
    } catch (failure) {
      setError(reason(failure, 'Could not open that file.'))
    }
  }

  const chooseReply = (message: Message) => {
    const body = new Blob([message.text], { type: 'text/markdown' })
    if (body.size > MAX_TEXT) return setError(`That reply is ${sizeOf(body.size)}. Text files can be up to 64 KB.`)
    const stem = titleFrom(message.text).replace(/[^\p{L}\p{N}\p{M} _-]/gu, '').trim() || 'Reply'
    setError('')
    setPending({ stem: freeStem(files, stem, '.md'), ext: '.md', body })
  }

  const name = pending ? nameOf(pending) : ''
  const duplicate = Boolean(pending) && !busy && taken(files, name)
  const nameProblem = !pending || busy ? ''
    : nameIssue(name, pending.ext) || (duplicate ? `${name} is already in this project. Choose another name, or go back to keep the existing file.` : '')

  const page = pending ? 'name' : preview ? 'preview' : choosing ? 'replies' : 'files'
  const title = { name: 'Name this file', preview: preview?.file.name ?? '', replies: 'Save a reply', files: 'Files' }[page]
  const frame = { borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.base } as const
  const row = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 } as const

  if (editing) return (
    <DocumentEditor narrow={narrow} files={files} source={editing.source} onSave={saveDocument} onClose={onClose}
      onBack={() => setEditing(undefined)} onInsert={({ file, text }) => onInsert(insertion(file, text))} />
  )

  return (
    <Sheet title={title} testID="files-sheet" narrow={narrow} tall page={page} onClose={onClose}
      header={page === 'files' ? null : <View style={{ paddingHorizontal: 12, alignItems: 'flex-start' }}>
        <Button label="Back" icon="back" tone="muted" testID="files-back" disabled={Boolean(busy)} onPress={back} />
      </View>}
      footer={preview && page === 'preview' ? <View style={{ paddingHorizontal: 22, paddingVertical: 14, borderTopWidth: 1, borderColor: colors.line, flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
        {editable(preview.file) ? <Button kind="soft" label="Edit" testID="file-edit" onPress={() => { setError(''); setNotice(''); setEditing({ source: preview }) }} /> : null}
        <Button kind="primary" label="Insert into draft" testID="file-insert" onPress={() => onInsert(insertion(preview.file, preview.text))} />
      </View> : null}>
      {error ? <Txt role="alert" testID="files-error" tone="accent">{error}</Txt> : null}
      {busy || notice ? <Txt role="status" testID="files-status" size={13} tone="muted">{busy || notice}</Txt> : null}

      {page === 'files' ? <>
        <View style={row}>
          {pickFile ? <Button kind="primary" label="Import file" icon="plus" testID="file-import" disabled={Boolean(busy) || !listing} onPress={() => void importFile()} /> : null}
          <Button kind="soft" label="New script" testID="file-new" disabled={Boolean(busy) || !listing} onPress={() => { setError(''); setNotice(''); setEditing({}) }} />
          <Button kind="soft" label="Save a reply" testID="file-save-reply" disabled={Boolean(busy) || !listing || !replies.length} onPress={() => { setError(''); setNotice(''); setChoosing(true) }} />
          <Button label="Refresh" tone="muted" testID="files-refresh" disabled={Boolean(busy)} onPress={() => void load()} />
        </View>
        <Txt size={12.5} tone="muted">{pickFile ? 'Markdown or plain text up to 64 KB, video or audio up to 512 MB.' : 'Importing files isn’t available on this device yet. Use the Mac app.'}</Txt>

        {listing && !files.length ? <View testID="files-empty" style={[frame, { padding: 18, gap: 4 }]}>
          <Txt weight="600">No files yet</Txt>
          <Txt tone="muted">Write a script, import a file, or save a finished reply as Markdown.</Txt>
        </View> : null}
        {filterable ? <TextInput aria-label="Filter files by name" testID="files-filter" placeholder="Filter by name" placeholderTextColor={colors.muted} value={filter} onChangeText={setFilter}
          style={[frame, { minHeight: 42, paddingHorizontal: 13, color: colors.ink, fontSize: 16 }]} /> : null}
        {files.length && !visible.length ? <Txt role="status" testID="files-no-match" tone="muted">No files match that name.</Txt> : null}
        {visible.length ? <View testID="files-list" style={{ gap: 8 }}>
          {visible.map((file) => (
            <View key={file.name} testID={`file-${file.name}`} style={[frame, { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14, paddingRight: 8, paddingVertical: 8 }]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Txt weight="500" numberOfLines={2}>{file.name}</Txt>
                <Txt size={12.5} tone="muted">{file.kind === 'text' ? 'Text' : 'Video or audio'} · {sizeOf(file.size)}</Txt>
              </View>
              <Button kind="soft" label={`${file.kind === 'text' ? 'Preview' : 'Read details of'} ${file.name}`} testID={`inspect-${file.name}`}
                disabled={Boolean(busy) || (file.kind === 'media' && !listing?.probe)} onPress={() => void inspect(file)}>
                <Txt weight="500">{file.kind === 'text' ? 'Preview' : 'Details'}</Txt>
              </Button>
            </View>
          ))}
        </View> : null}

        {listing ? <View style={{ gap: 10 }}>
          <View style={{ gap: 2 }}>
            <Txt size={12.5} weight="600" tone="muted">Folder on the Mac</Txt>
            <Txt selectable size={13} testID="files-folder">{listing.folder}</Txt>
          </View>
          <View testID="files-probe" style={{ gap: 2 }}>
            <Txt size={12.5} weight="600" tone="muted">Media details</Txt>
            {listing.probe
              ? <Txt size={13} tone="muted">FFprobe is ready on the Mac. It reads facts such as length, size and format. Agents can’t watch or hear the recording.</Txt>
              : <Txt selectable size={13} tone="muted">FFprobe isn’t installed. To read media details, run “brew install ffmpeg” in Terminal on the Mac, then refresh.</Txt>}
          </View>
        </View> : null}
      </> : null}

      {page === 'replies' ? <View testID="file-replies" style={{ gap: 8 }}>
        {replies.slice(-shown).reverse().map((message) => (
          <Pressable key={message.id} role="button" aria-label={`Save reply: ${titleFrom(message.text)}`} testID={`file-reply-${message.id}`} onPress={() => chooseReply(message)} style={[frame, { padding: 14 }]}>
            <Txt numberOfLines={3}>{message.text.trim()}</Txt>
          </Pressable>
        ))}
        {replies.length > shown ? <Button label="Show earlier replies" tone="muted" testID="file-replies-earlier" onPress={() => setShown(shown + PAGE)} /> : null}
      </View> : null}

      {pending ? <>
        <View style={[row, { flexWrap: 'nowrap' }]}>
          <TextInput aria-label="File name" testID="file-name" value={pending.stem} editable={!busy} onChangeText={(stem) => setPending({ ...pending, stem })}
            style={[frame, { flex: 1, minWidth: 0, minHeight: 46, paddingHorizontal: 13, color: colors.ink, fontSize: 16 }]} />
          <Txt tone="muted">{pending.ext}</Txt>
        </View>
        {nameProblem ? <Txt role="status" testID="file-name-problem" size={13} tone="accent">{nameProblem}</Txt> : null}
        <View style={[row, { justifyContent: 'flex-end' }]}>
          {duplicate ? <Button label="Use a free name" testID="file-name-suggest" onPress={() => setPending({ ...pending, stem: freeStem(files, name.slice(0, -pending.ext.length), pending.ext) })} /> : null}
          <Button kind="primary" label={busy ? 'Saving…' : 'Save file'} testID="file-save" disabled={Boolean(busy || nameProblem)} onPress={() => void save(pending)} />
        </View>
      </> : null}

      {preview && page === 'preview' ? <>
        <Txt size={13} tone="muted">This text goes into your draft. Nothing is sent until you send it.</Txt>
        <ScrollView testID="file-preview" style={[frame, { flex: 1, minHeight: 160 }]} contentContainerStyle={{ padding: 14 }}>
          <Txt selectable>{insertion(preview.file, preview.text)}</Txt>
        </ScrollView>
      </> : null}
    </Sheet>
  )
}
