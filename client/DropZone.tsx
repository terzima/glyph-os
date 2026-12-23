// Native build. The web build uses DropZone.web.tsx; both export the same names.
import { Txt } from './ui'

export type DropZoneProps = {
  disabled: boolean
  /** Folders cannot be imported, so their names arrive separately. */
  onFiles(files: File[], folders: string[]): void
}

export function DropZone(_props: DropZoneProps) {
  return <Txt size={13} tone="muted">Adding files isn’t available on this device yet. Use the Mac app.</Txt>
}
