import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react'
import { Modal, TextInput, View } from 'react-native'
import type { Approval, ProjectFile } from '../contracts'
import { Button, Txt, useColors } from './ui'

export const MAX_TEXT = 64 * 1024

// Mac file names usually ignore case, so "Notes.md" and "notes.md" are the same file.
export const same = (a: string, b: string) => a.normalize().toLowerCase() === b.normalize().toLowerCase()
export const taken = (files: ProjectFile[], name: string) => files.some((file) => same(file.name, name))
export function freeStem(files: ProjectFile[], stem: string, ext: string) {
  let next = stem
  for (let n = 2; taken(files, next + ext); n++) next = `${stem} ${n}`
  return next
}
export const nameOf = ({ stem, ext }: { stem: string; ext: string }) => {
  const trimmed = stem.trim()
  return (trimmed.toLowerCase().endsWith(ext.toLowerCase()) ? trimmed.slice(0, -ext.length).trim() : trimmed) + ext
}
export const nameIssue = (name: string, ext: string) => name === ext ? 'Name the file.'
  : name.startsWith('.') || /[\/\\:\p{Cc}]/u.test(name) ? 'Use a name without slashes or colons that doesn’t start with a dot.'
    : new Blob([name]).size > 200 ? 'Use a shorter name.' : ''

/** "Script" becomes "Script v2". A bare number stays, because "Episode 12" is not a version of episode 11. */
function nextVersion(files: ProjectFile[], stem: string, ext: string) {
  const [, base = stem, version = '1'] = /^(.*\S) v(\d{1,4})$/i.exec(stem) ?? []
  let n = Number(version) + 1
  while (taken(files, `${base} v${n}${ext}`)) n++
  return `${base} v${n}`
}

const extOf = (name: string) => name.slice(name.lastIndexOf('.'))
export const editable = ({ name }: ProjectFile) => ['.md', '.txt'].includes(extOf(name).toLowerCase())

/** The caret shows focus on a full page. 'none' is valid on the web but missing from React Native's types. */
const noOutline: object = { outlineStyle: 'none' }

export type Revision = { file: ProjectFile; text: string }
type Props = {
  project: string
  store: import('./connection').KeyValueStore
  narrow: boolean
  files: ProjectFile[]
  /** The revision to start from. Omit it for a new script. */
  source?: Revision
  /** Creates a new file. Rejects with a message written for people, and must never replace a file. */
  onSave(name: string, text: string): Promise<ProjectFile>
  onInsert(revision: Revision): void
  /** The project's current approved document. */
  approved?: Approval
  /** Approves the exact saved text. */
  onApprove?(revision: Revision): Promise<unknown>
  onBack(): void
  onClose(): void
}

export function DocumentEditor({ project, store, narrow, files, source, onSave, onInsert, approved, onApprove, onBack, onClose }: Props) {
  const colors = useColors()
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  // Text boxes only report \n, so a Windows file would otherwise look edited after an undo.
  const [saved, setSaved] = useState(() => source && { ...source, text: source.text.replace(/\r\n?/g, '\n') })
  const draftKey = 'glyph.script.' + JSON.stringify([project, saved?.file.name])
  const [restored] = useState(() => store.get(draftKey))
  const [text, setText] = useState(restored ?? saved?.text ?? '')
  const [ext, setExt] = useState(source ? extOf(source.file.name) : '.md')
  /** Unset means the next free name, which moves on after each save. */
  const [typed, setTyped] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [leaving, setLeaving] = useState<'back' | 'close'>()
  const [approving, setApproving] = useState(false)

  // Stable, because Modal calls onShow again whenever the function changes.
  const focusText = useCallback(() => input.current?.focus(), [])

  const dirty = saved ? text !== saved.text : Boolean(text.trim())
  const stem = typed ?? (saved ? nextVersion(files, saved.file.name.slice(0, -ext.length), ext) : freeStem(files, 'Script', ext))
  const name = nameOf({ stem, ext })
  const duplicate = !saving && taken(files, name)
  const size = new Blob([text]).size
  const words = text.trim() ? text.trim().split(/\s+/).length : 0
  const problem = saving ? ''
    : size > MAX_TEXT ? `Text files can be up to 64 KB. This is over by ${size - MAX_TEXT} B.`
      : nameIssue(name, ext) || (duplicate ? `${name} is already in this project. Choose another name.` : '')
  const canSave = dirty && Boolean(text.trim()) && !saving && !problem

  useEffect(() => {
    if (!dirty || typeof window === 'undefined' || !window.addEventListener) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const leave = (to: 'back' | 'close') => {
    if (dirty) setLeaving(to)
    else if (to === 'back') onBack()
    else onClose()
  }
  const save = async () => {
    if (!canSave) return
    setSaving(true)
    setError('')
    setLeaving(undefined)
    // Hold the name while the file list changes underneath. A failed save keeps it too.
    setTyped(stem)
    try {
      setSaved({ file: await onSave(name, text), text })
      store.remove(draftKey)
      setTyped(undefined)
    } catch (failure) {
      setError(`Not saved. Your text is still here. ${failure instanceof Error ? failure.message : ''}`)
    } finally {
      setSaving(false)
    }
  }
  // Approve the file's own bytes, not the text box's line endings.
  const exact = saved && (saved.file === source?.file ? source : saved)
  const isApproved = Boolean(approved && exact && approved.name === exact.file.name && approved.text === exact.text)
  const approve = async () => {
    if (!exact || !onApprove) return
    setApproving(true)
    setError('')
    try { await onApprove(exact) }
    catch (failure) { setError(`Not approved. ${failure instanceof Error ? failure.message : ''}`) }
    finally { setApproving(false) }
  }
  const suggest = () => {
    const current = name.slice(0, -ext.length)
    setTyped(/ v\d{1,4}$/i.test(current) ? nextVersion(files, current, ext) : freeStem(files, current, ext))
  }

  const row = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 } as const
  const gutter = narrow ? 18 : 28

  return (
    // The sheet this replaces gives focus back as it closes, so autoFocus alone loses it.
    <Modal animationType="none" onShow={focusText} onRequestClose={() => leave('close')}>
      <View testID="document-editor" style={{ flex: 1, backgroundColor: colors.base }}>
        {restored !== null && dirty && <Txt>Recovered local text. Review before saving a new version.</Txt>}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 62, paddingHorizontal: narrow ? 8 : 18, borderBottomWidth: 1, borderColor: colors.line }}>
          <Button label="Back" icon="back" tone="muted" testID="document-back" disabled={saving} onPress={() => leave('back')} />
          <Txt role="heading" testID="document-title" numberOfLines={1} size={15} weight="600" style={{ flex: 1, minWidth: 0 }}>{saved?.file.name ?? 'New script'}</Txt>
          <Txt testID="document-words" size={13} tone="muted">{words} {words === 1 ? 'word' : 'words'}</Txt>
          <Button label="Close" icon="close" iconOnly tone="muted" testID="document-close" onPress={() => leave('close')} />
        </View>

        <TextInput ref={input} multiline aria-label="Document text" testID="document-text" placeholder="Start writing…" placeholderTextColor={colors.muted}
          value={text} onChangeText={(next) => {
            if (next === (saved?.text ?? '')) store.remove(draftKey)
            else store.set(draftKey, next)
            setText(next)
            setLeaving(undefined)
          }}
          onKeyPress={(event) => {
            // On the web this is the browser's own key event.
            const key = event as unknown as { key?: string; metaKey?: boolean; ctrlKey?: boolean }
            if (key.key?.toLowerCase() !== 's' || !(key.metaKey || key.ctrlKey)) return
            event.preventDefault()
            void save()
          }}
          style={[{ flex: 1, minHeight: 0, width: '100%', maxWidth: 820, alignSelf: 'center', paddingHorizontal: gutter, paddingVertical: narrow ? 20 : 36, borderWidth: 0, backgroundColor: colors.base, color: colors.ink, fontSize: narrow ? 17 : 18, lineHeight: narrow ? 27 : 30, textAlignVertical: 'top' }, noOutline]} />

        <View style={{ borderTopWidth: 1, borderColor: colors.line, backgroundColor: colors.panel }}>
          <View style={{ width: '100%', maxWidth: 820, alignSelf: 'center', paddingHorizontal: gutter, paddingVertical: 14, gap: 10 }}>
            {error ? <Txt role="alert" testID="document-error" size={13} tone="accent">{error}</Txt> : null}
            {leaving && dirty ? <View style={row}>
              <Txt role="alert" testID="document-leaving" style={{ flex: 1, minWidth: 160 }}>Discard your unsaved writing?</Txt>
              <Button label="Discard" testID="document-discard" onPress={() => { store.remove(draftKey); if (leaving === 'back') onBack(); else onClose() }} />
              <Button kind="soft" label="Keep writing" testID="document-keep" onPress={() => { setLeaving(undefined); focusText() }} />
            </View> : <>
              <View style={[row, { flexWrap: 'nowrap' }]}>
                <Txt size={13} tone="muted">Save as</Txt>
                <TextInput aria-label="Name for the new version" testID="document-name" value={stem} editable={!saving} onChangeText={setTyped}
                  style={{ flex: 1, minWidth: 0, minHeight: 42, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.base, color: colors.ink, fontSize: 16 }} />
                {saved ? <Txt tone="muted">{ext}</Txt>
                  : <Button kind="soft" label={ext === '.md' ? 'Markdown (.md). Switch to plain text' : 'Plain text (.txt). Switch to Markdown'} testID="document-format" disabled={saving}
                      onPress={() => setExt(ext === '.md' ? '.txt' : '.md')}><Txt weight="500">{ext}</Txt></Button>}
              </View>
              {problem ? <View style={row}>
                <Txt role="status" testID="document-problem" size={13} tone="accent" style={{ flex: 1, minWidth: 160 }}>{problem}</Txt>
                {duplicate ? <Button label="Use a free name" testID="document-name-suggest" onPress={suggest} /> : null}
              </View> : null}
              {onApprove ? <View style={row}>
                <Txt role="status" testID="document-approval" size={13} tone="muted" style={{ flex: 1, minWidth: 160 }}>
                  {isApproved ? `${dirty ? 'The saved version is approved' : 'Approved'} as document v${approved!.version}.`
                    : approved ? `Approved document: ${approved.name} (v${approved.version}). Approving another replaces it and keeps the record.` : 'No approved document yet.'}
                </Txt>
                {isApproved ? null : <Button kind="soft" label={approving ? 'Approving…' : 'Approve this version'} testID="document-approve"
                  disabled={!exact?.text.trim() || dirty || saving || approving} onPress={() => void approve()} />}
              </View> : null}
              <View style={row}>
                <Txt role="status" testID="document-status" size={13} tone="muted" style={narrow ? { width: '100%' } : { flex: 1, minWidth: 160 }}>
                  {saving ? 'Saving…' : dirty ? 'Unsaved. Save a version to insert it.' : saved ? `Saved as ${saved.file.name}.` : 'Each save makes a new file.'}
                </Txt>
                <Button kind="soft" label="Insert into draft" testID="document-insert" disabled={!saved || dirty || saving} onPress={() => { if (saved) onInsert(saved) }} />
                <Button kind="primary" label={saving ? 'Saving…' : saved ? 'Save new version' : 'Save'} testID="document-save" disabled={!canSave} onPress={() => void save()} />
              </View>
            </>}
          </View>
        </View>
      </View>
    </Modal>
  )
}
