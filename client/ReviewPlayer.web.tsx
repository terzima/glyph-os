import { useImperativeHandle, useRef, useState } from 'react'
import { Button } from './ui'
import type { ReviewPlayerProps } from './ReviewPlayer'

export function ReviewPlayer({ ref, name, url, hidden, onMedia }: ReviewPlayerProps) {
  const [actual, setActual] = useState(false)
  const video = useRef<HTMLVideoElement>(null)

  useImperativeHandle(ref, () => ({
    pause() {
      video.current!.pause()
      return video.current!.currentTime
    },
    seek(at) {
      video.current!.pause()
      video.current!.currentTime = at
      video.current!.scrollIntoView({ block: 'nearest' })
    },
    retry() {
      const at = video.current!.currentTime
      video.current!.load()
      // Before metadata arrives this sets where playback will start.
      video.current!.currentTime = at
    },
    focus: () => video.current!.focus(),
  }), [])

  return <>
    {!hidden && <Button label={actual ? 'Fit video' : 'Actual size'} testID="review-size" onPress={() => setActual(value => !value)} />}
    <div hidden={hidden} style={{ overflow: 'auto', flexShrink: 0, width: '100%', maxHeight: '96dvh', backgroundColor: '#000', borderRadius: 14 }}>
    <video ref={video} src={url} controls playsInline preload="auto" tabIndex={0} aria-label={`Draft video ${name}`} data-testid="review-video"
    onLoadedMetadata={() => onMedia('ready')} onError={() => onMedia('failed')}
      style={{ display: 'block', margin: 'auto', width: actual ? 'auto' : '100%', maxWidth: 'none', maxHeight: actual ? 'none' : '96dvh', objectFit: 'contain' }} />
    </div>
  </>
}
