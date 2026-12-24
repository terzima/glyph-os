import { useImperativeHandle, useRef } from 'react'
import type { ReviewPlayerProps } from './ReviewPlayer'

export function ReviewPlayer({ ref, name, url, hidden, onMedia }: ReviewPlayerProps) {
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

  return <video ref={video} src={url} controls playsInline preload="auto" tabIndex={0} aria-label={`Draft video ${name}`} data-testid="review-video"
    onLoadedMetadata={() => onMedia('ready')} onError={() => onMedia('failed')}
    style={{ display: hidden ? 'none' : 'block', flexShrink: 0, width: '100%', maxHeight: '50dvh', objectFit: 'contain', borderRadius: 14, backgroundColor: '#000' }} />
}
