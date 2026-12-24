// Native build. The web build uses ReviewSheet.web.tsx; both export the same names.
import { Button, Sheet, Txt } from './ui'

export type ReviewSheetProps = {
  narrow: boolean
  /** The draft's file name. It heads the inserted notes. */
  name: string
  /** Short-lived and already authorized. Never shown or inserted. */
  url: string
  onClose(): void
  /** Adds text to the composer and closes the sheet. Must not send. */
  onInsert(text: string): void
  onRevise?(text: string): void
  onReveal(): void
}

export function ReviewSheet({ narrow, name, onClose, onReveal }: ReviewSheetProps) {
  return (
    <Sheet title="Review draft" testID="review-sheet" narrow={narrow} onClose={onClose}>
      <Txt size={13} tone="muted" testID="review-name">{name}</Txt>
      <Txt testID="review-unavailable">Video review isn’t available on this device yet. Use the Mac app, or open the draft in Finder on your Mac.</Txt>
      <Button kind="soft" label="Show in Finder" testID="review-reveal" onPress={onReveal} />
    </Sheet>
  )
}
