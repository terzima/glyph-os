import { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import type { DropZoneProps } from './DropZone'
import { Button, Txt, useColors } from './ui'

const hasFiles = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes('Files'))

/** Listens on the window: a file dropped just outside the box would otherwise replace the app with that file. */
export function DropZone({ disabled, onFiles }: DropZoneProps) {
  const colors = useColors()
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)

  useEffect(() => {
    const drag = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      event.dataTransfer!.dropEffect = disabled ? 'none' : 'copy'
      setOver(!disabled)
    }
    const leave = (event: DragEvent) => {
      if (!event.relatedTarget) setOver(false)
    }
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      setOver(false)
      if (disabled) return
      const files: File[] = []
      const folders: string[] = []
      for (const item of event.dataTransfer!.items) {
        const file = item.getAsFile()
        if (!file) continue
        if (item.webkitGetAsEntry?.()?.isDirectory) folders.push(file.name)
        else files.push(file)
      }
      if (files.length || folders.length) onFiles(files, folders)
    }
    window.addEventListener('dragover', drag)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', drag)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [disabled, onFiles])

  return (
    <View testID="library-drop" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: 10, borderRadius: 12, borderWidth: 1, borderStyle: 'dashed', borderColor: over ? colors.accent : colors.line, backgroundColor: over ? colors.soft : 'transparent' }}>
      <Button kind="soft" label="Add files" icon="plus" testID="library-add" disabled={disabled} onPress={() => input.current?.click()} />
      <Txt size={13} tone="muted">{over ? 'Drop to add to the library' : 'or drop files from Finder'}</Txt>
      <input ref={input} type="file" multiple hidden disabled={disabled} data-testid="library-input" onChange={(event) => {
        const files = [...event.currentTarget.files ?? []]
        // Lets the same file be chosen again after a failed import.
        event.currentTarget.value = ''
        if (files.length) onFiles(files, [])
      }} />
    </View>
  )
}
