import { useEffect, useRef } from 'react'
import type { DictationRecorder } from './DictationRecorder'

type Session = { stream: MediaStream; recorder: MediaRecorder; chunks: Blob[] }

export function useDictationRecorder(onInterrupted: () => void): DictationRecorder {
  const interrupted = useRef(onInterrupted)
  interrupted.current = onInterrupted
  const session = useRef<Session | null>(null)
  const gone = useRef(false)

  const listen = (on: boolean) => session.current?.stream.getTracks().forEach(track => { track.enabled = on })
  const release = () => {
    session.current?.stream.getTracks().forEach(track => track.stop())
    session.current = null
  }
  const hold = () => {
    if (session.current?.recorder.state !== 'recording') return
    session.current.recorder.pause()
    listen(false)
    interrupted.current()
  }

  useEffect(() => {
    gone.current = false
    // Closing the Mac window only hides it, so it must not keep listening.
    const hidden = () => { if (document.visibilityState === 'hidden') hold() }
    document.addEventListener('visibilitychange', hidden)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      gone.current = true
      release()
    }
  }, [])

  return {
    async start() {
      release()
      // WebKit leaves this out when the app or page may not use a microphone at all.
      if (!navigator.mediaDevices) throw new Error('The microphone isn’t available in this window.')
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((error: DOMException) => {
        throw new Error(error.name === 'NotAllowedError'
          ? 'Allow the microphone for Glyph in your system or browser settings, then try again.'
          : 'No microphone could be opened. Check that one is connected, then try again.')
      })
      if (gone.current) return stream.getTracks().forEach(track => track.stop())
      try {
        const mimeType = ['audio/mp4', 'audio/webm;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type))
        const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 })
        const chunks: Blob[] = []
        recorder.ondataavailable = event => chunks.push(event.data)
        // An unplugged microphone ends the recorder by itself.
        recorder.addEventListener('stop', () => { if (session.current?.recorder === recorder) interrupted.current() })
        session.current = { stream, recorder, chunks }
        recorder.start()
      } catch {
        stream.getTracks().forEach(track => track.stop())
        session.current = null
        throw new Error('Recording could not start. Check your microphone and try again.')
      }
    },
    pause() {
      if (session.current?.recorder.state === 'recording') session.current.recorder.pause()
      listen(false)
    },
    resume() {
      if (session.current?.recorder.state !== 'paused') return false
      listen(true)
      session.current.recorder.resume()
      return true
    },
    async stop() {
      const { recorder, chunks } = session.current!
      const ended = recorder.state === 'inactive' ? undefined
        : new Promise(resolve => recorder.addEventListener('stop', resolve, { once: true }))
      if (ended) recorder.stop()
      release()
      await ended
      return new Blob(chunks, { type: recorder.mimeType })
    },
    discard: release,
  }
}
