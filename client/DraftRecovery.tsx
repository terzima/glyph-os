import { useSyncExternalStore } from 'react'
import { View } from 'react-native'
import { draftText, NEW_CHAT, type ClientState, type GlyphClient } from './connection'
import { joinDraft, type Drafts } from './draftStore'
import { Button, Txt, useColors } from './ui'

/** Offers text from before the app closed. Restoring only fills a composer. It never sends. */
export function DraftRecovery({ drafts, client, state, onOpen }: {
  drafts: Drafts; client: GlyphClient; state: ClientState; onOpen(key: string): void
}) {
  const colors = useColors()
  const items = useSyncExternalStore(drafts.subscribe, drafts.list, drafts.list)
  const item = items[0]
  if (!item) return null
  const thread = state.snapshot?.threads.find(({ id }) => id === item.key)
  const key = thread && !thread.work?.archived ? thread.id : NEW_CHAT

  const restore = () => {
    // Save the restored copy first. A crash in between can repeat the text but not lose it.
    client.setDraft(key, joinDraft(draftText(client.getState(), key), item.text))
    drafts.resolve(item)
    onOpen(key)
  }

  return (
    <View testID="draft-recovery" style={{ margin: 14, padding: 14, gap: 6, borderRadius: 12, backgroundColor: colors.soft }}>
      <Txt role="status" weight="600">{item.sent ? 'Unconfirmed message' : 'Unsynced draft'} · {thread?.title ?? 'New chat'}{items.length > 1 ? ` · 1 of ${items.length}` : ''}</Txt>
      {item.sent ? <Txt size={13} tone="muted">This may already have been sent. Check the chat before sending it again.</Txt> : null}
      <Txt numberOfLines={3}>{item.text}</Txt>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button label={key === item.key ? 'Restore draft' : 'Restore to new chat'} testID="draft-restore" kind="primary" disabled={state.status !== 'live'} onPress={restore} />
        <Button label="Discard" testID="draft-discard" onPress={() => drafts.resolve(item)} />
      </View>
    </View>
  )
}
