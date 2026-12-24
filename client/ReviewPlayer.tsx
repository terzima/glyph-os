// Native build. The web build uses ReviewPlayer.web.tsx; both export the same names.
import { useVideoPlayer, VideoView } from 'expo-video'
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import { useWindowDimensions } from 'react-native'

export type ReviewPlayerHandle = {
  /** Pauses and returns the position in seconds. */
  pause(): number
  /** Pauses at an exact position. */
  seek(at: number): void
  /** Loads the same link again and keeps the position. */
  retry(): void
  focus(): void
}

export type ReviewPlayerProps = {
  ref: Ref<ReviewPlayerHandle>
  name: string
  url: string
  hidden: boolean
  /** Must be stable between renders. */
  onMedia(state: 'ready' | 'failed'): void
}

export function ReviewPlayer({ ref, name, url, hidden, onMedia }: ReviewPlayerProps) {
  const { height } = useWindowDimensions()
  // The link has no extension. Caching stays off so the private cut is not kept on the device.
  const source = { uri: url, contentType: 'progressive', useCaching: false } as const
  const player = useVideoPlayer(source)
  const resumeAt = useRef(0)

  useEffect(() => {
    const report = (status: typeof player.status) => {
      if (status === 'readyToPlay') onMedia('ready')
      if (status === 'error') {
        // A reload that fails again reports zero, so the last real position is kept.
        resumeAt.current = player.currentTime || resumeAt.current
        onMedia('failed')
      }
    }
    const subscription = player.addListener('statusChange', ({ status }) => report(status))
    report(player.status)
    return () => subscription.remove()
  }, [player, onMedia])

  useImperativeHandle(ref, () => ({
    pause() {
      player.pause()
      return player.currentTime
    },
    seek(at) {
      player.pause()
      player.currentTime = at
    },
    retry() {
      player.replaceAsync(source).then(() => { player.currentTime = resumeAt.current }).catch(() => onMedia('failed'))
    },
    focus() {},
  }))

  // A texture view scrolls and clips with the sheet on Android.
  return <VideoView player={player} testID="review-video" accessibilityLabel={`Draft video ${name}`} nativeControls contentFit="contain" surfaceType="textureView"
    style={{ display: hidden ? 'none' : 'flex', flexShrink: 0, width: '100%', height: height * 0.4, borderRadius: 14, overflow: 'hidden', backgroundColor: '#000' }} />
}
