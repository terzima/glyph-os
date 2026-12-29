import { useEffect, useRef, useState } from 'react'
import { ScrollView, View } from 'react-native'
import type { Artifact, Message, Thread } from '../contracts'
import type { GlyphClient } from './connection'
import { Download } from './Download'
import { ReviewPlayer, type ReviewPlayerHandle } from './ReviewPlayer'
import { timestamp } from './ReviewSheet'
import { Button, Txt, useColors } from './ui'

type Props = {
  thread: Thread
  messages: Message[]
  client: GlyphClient
  onAssets(): void
  onReview(artifact: Artifact): void
  onComment(text: string): void
}

const identity = (file: Artifact) => JSON.stringify([file.library, file.name, file.revision])
const playable = (file: Artifact) => file.revision && /\.(mp4|mov|m4v|webm)$/i.test(file.name)

export function VideoProject({ thread, messages, client, onAssets, onReview, onComment }: Props) {
  const colors = useColors()
  const [selected, setSelected] = useState('')
  const { assets } = thread
  const drafts = messages.flatMap(({ result }) => result?.artifact ? [result.artifact] : []).reverse()
  const groups = [
    { title: 'Drafts', items: drafts },
    { title: 'Footage', items: assets?.files.map(file => ({ ...file, library: assets.library })) ?? [] },
    { title: 'References', items: assets?.references.map(file => ({ ...file, library: assets.library })) ?? [] },
  ].map(group => ({ ...group, items: group.items.filter(playable) }))
  const clips = groups.flatMap(group => group.items)
  const current = clips.find(file => identity(file) === selected) ?? clips[0]

  return <ScrollView testID="video-project" style={{ flex: 1, minWidth: 0, borderRightWidth: 1, borderColor: colors.line }}
    contentContainerStyle={{ padding: 16, gap: 16, flexGrow: 1 }}>
    {current ? <>
      <Stage key={identity(current)} file={current} client={client} onReview={onReview} onComment={onComment} />
      {groups.map(({ title, items }) => items.length > 0 && <View key={title} style={{ gap: 4 }}>
        <Txt tone="muted" size={13}>{title}</Txt>
        {items.map((file, index) => <Button key={index} label={file.name} kind={identity(file) === identity(current) ? 'soft' : 'plain'}
          onPress={() => setSelected(identity(file))} />)}
      </View>)}
      <Button label="Manage footage" onPress={onAssets} />
    </> : <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
      <Txt size={20} weight="600">Start with your footage</Txt>
      <Txt tone="muted" style={{ textAlign: 'center', maxWidth: 300 }}>Choose clips and references in the Library. Your drafts will appear here for review.</Txt>
      <Button label="Add footage" icon="plus" kind="soft" testID="video-add" onPress={onAssets} />
    </View>}
  </ScrollView>
}

function Stage({ file, client, onReview, onComment }: Pick<Props, 'client' | 'onReview' | 'onComment'> & { file: Artifact }) {
  const player = useRef<ReviewPlayerHandle>(null)
  const [url, setUrl] = useState('')
  const [media, setMedia] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [attempt, retry] = useState(0)
  const { library, name, revision } = file
  useEffect(() => {
    let active = true
    client.playback(library, name, revision!).then(link => {
      if (active) setUrl(link)
    }).catch(() => { if (active) setMedia('failed') })
    return () => { active = false }
  }, [client, library, name, revision, attempt])

  return <>
    <Txt weight="600" numberOfLines={2}>{name}</Txt>
    {url && <ReviewPlayer ref={player} name={name} url={url} hidden={media === 'failed'} onMedia={setMedia} />}
    {media === 'loading' && <Txt tone="muted">Opening video…</Txt>}
    {media === 'failed' && <>
      <Txt>Couldn’t play this version. Check the Library drive and file.</Txt>
      <Button label="Try again" onPress={() => { setUrl(''); setMedia('loading'); retry(attempt + 1) }} />
    </>}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      <Button label="Comment here" testID="video-comment" kind="soft" disabled={media !== 'ready'} onPress={() => {
        if (player.current) onComment(name + ' · ' + timestamp(player.current.pause()) + ' — ')
      }} />
      {file.edits && <Button label="Review draft" onPress={() => { player.current?.pause(); onReview(file) }} />}
      {revision && <Download client={client} library={library} name={name} revision={revision} />}
    </View>
  </>
}
