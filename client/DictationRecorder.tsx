// Native build. The web build uses DictationRecorder.web.tsx; both export the same names.
import { AudioQuality, IOSOutputFormat, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, type RecordingOptions } from 'expo-audio'
import { File } from 'expo-file-system'
import { useEffect, useRef } from 'react'
import { AppState } from 'react-native'

export type DictationRecorder = {
  /** Asks for the microphone if needed. Rejects with a message for the person. */
  start(): Promise<void>
  pause(): void
  /** False when the system ended the recording. What was captured can still be stopped and used. */
  resume(): boolean
  /** Current loudness in decibels, where 0 is the loudest. Null when it cannot be measured. */
  level(): number | null
  /** The recording stays readable until the next start, discard or unmount. */
  stop(): Promise<Blob>
  /** Turns the microphone off and deletes the recording. */
  discard(): void
}

const options: RecordingOptions = {
  extension: '.m4a', sampleRate: 44100, numberOfChannels: 1, bitRate: 64000, isMeteringEnabled: true,
  android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
  ios: { outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.MEDIUM },
  web: {},
}

export function useDictationRecorder(onInterrupted: () => void): DictationRecorder {
  const recorder = useAudioRecorder(options)
  const interrupted = useRef(onInterrupted)
  interrupted.current = onInterrupted
  const recording = useRef(false)
  const gone = useRef(false)
  const file = useRef<string | null>(null)

  const release = () => {
    recording.current = false
    if (!file.current) return
    try { new File(file.current).delete() } catch { /* Never written. */ }
    file.current = null
    void setAudioModeAsync({ allowsRecording: false }).catch(() => {})
  }

  useEffect(() => {
    gone.current = false
    const hold = () => {
      if (!recording.current) return
      recording.current = false
      // Also needed after a system pause: otherwise expo-audio resumes on its own when the app returns.
      try { recorder.pause() } catch { /* Already ended. */ }
      interrupted.current()
    }
    const app = AppState.addEventListener('change', state => { if (state === 'background') hold() })
    // Calls and other audio interruptions have no event.
    const check = setInterval(() => { if (recording.current && !recorder.getStatus().isRecording) hold() }, 500)
    return () => {
      app.remove()
      clearInterval(check)
      gone.current = true
      // useAudioRecorder stops the released recorder itself.
      release()
    }
  }, [recorder])

  return {
    async start() {
      release()
      const { granted } = await requestRecordingPermissionsAsync()
      if (!granted) throw new Error('Allow the microphone for Glyph in Settings, then try again.')
      if (gone.current) return
      try {
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true })
        if (gone.current) return void setAudioModeAsync({ allowsRecording: false }).catch(() => {})
        await recorder.prepareToRecordAsync()
        file.current = recorder.uri
        if (gone.current) return release()
        recorder.record()
        recording.current = true
      } catch {
        release()
        throw new Error('The microphone could not start. Close other apps that use it, then try again.')
      }
    },
    pause() {
      recording.current = false
      recorder.pause()
    },
    resume() {
      try { recorder.record() } catch { return false }
      return recording.current = recorder.getStatus().isRecording
    },
    level() {
      if (!recording.current) return null
      try { return recorder.getStatus().metering ?? null } catch { return null }
    },
    async stop() {
      recording.current = false
      await recorder.stop()
      void setAudioModeAsync({ allowsRecording: false }).catch(() => {})
      return new File(file.current!)
    },
    discard() {
      if (gone.current) return
      recording.current = false
      void recorder.stop().catch(() => {}).then(release)
    },
  }
}
