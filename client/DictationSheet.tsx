import { useEffect, useRef, useState } from 'react'
import { TextInput, View } from 'react-native'
import { useDictationRecorder } from './DictationRecorder'
import { growingInput } from './platform'
import { Button, Sheet, Txt, useColors } from './ui'

// The recognizer stops after ten minutes of work, so recordings stay well inside that.
const LIMIT = 10 * 60
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

type Props = {
  narrow: boolean
  /** Whether the Mac has its local speech engine. */
  available(): Promise<boolean>
  transcribe(audio: Blob, signal: AbortSignal): Promise<string>
  /** Adds the reviewed words to the draft. It must never send. */
  onInsert(text: string): void
  onClose(): void
}

export function DictationSheet({ narrow, available, transcribe, onInsert, onClose }: Props) {
  const colors = useColors()
  const [ready, setReady] = useState<boolean | null>(null)
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'paused' | 'transcribing'>('idle')
  const [seconds, setSeconds] = useState(0)
  const [audio, setAudio] = useState<Blob | null>(null)
  /** Null until the first transcript, so clearing the box does not remove it. */
  const [text, setText] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [leaving, setLeaving] = useState(false)
  const work = useRef<AbortController | null>(null)
  const recorder = useDictationRecorder(() => {
    setPhase(now => now === 'recording' ? 'paused' : now)
    setNote('Paused. Glyph was hidden or the microphone was interrupted.')
  })

  const check = () => {
    setReady(null)
    setNote('')
    available().then(found => {
      setReady(found)
      if (!found) setNote('Dictation needs the local speech engine on your Mac. It isn’t set up.')
    }, () => setNote('Can’t reach the Mac. Check the connection, then try again.'))
  }
  useEffect(() => {
    check()
    return () => work.current?.abort()
  }, [])

  useEffect(() => {
    if (phase !== 'recording') return
    const from = Date.now() - seconds * 1000
    const timer = setInterval(() => {
      const now = (Date.now() - from) / 1000
      setSeconds(now)
      if (now < LIMIT) return
      recorder.pause()
      setPhase('paused')
      setNote('Ten minutes recorded. Stop to get the text, then record more.')
    }, 250)
    return () => clearInterval(timer)
  }, [phase])

  const start = async () => {
    setNote('')
    setSeconds(0)
    setPhase('starting')
    try {
      await recorder.start()
      setPhase('recording')
    } catch (error) {
      setPhase('idle')
      setNote((error as Error).message)
    }
  }
  const pause = () => {
    recorder.pause()
    setPhase('paused')
  }
  const resume = () => {
    setLeaving(false)
    if (recorder.resume()) {
      setNote('')
      setPhase('recording')
    } else setNote('This recording has ended. Stop to get the text, then record more.')
  }
  const read = async (recording: Blob) => {
    const { signal } = work.current = new AbortController()
    setNote('')
    setPhase('transcribing')
    try {
      const words = (await transcribe(recording, signal)).trim()
      recorder.discard()
      setAudio(null)
      if (words) setText(now => now?.trim() ? `${now.trimEnd()} ${words}` : words)
      else setNote('No speech was heard.')
    } catch {
      setNote(signal.aborted ? 'Stopped. The recording is still here.' : 'Could not get the text. The recording is still here, so you can try again.')
    }
    setPhase('idle')
  }
  const stop = async () => {
    setLeaving(false)
    setPhase('transcribing')
    try {
      const recording = await recorder.stop()
      setAudio(recording)
      await read(recording)
    } catch {
      recorder.discard()
      setPhase('idle')
      setNote('The recording could not be saved. Record it again.')
    }
  }
  const discardAudio = () => {
    recorder.discard()
    setAudio(null)
    setNote('')
  }

  const capturing = phase === 'recording' || phase === 'paused'
  const close = () => {
    if (!capturing && phase !== 'transcribing' && !audio && !text?.trim()) return onClose()
    if (phase === 'recording') pause()
    setLeaving(true)
  }
  const status = ready === null && !note ? 'Checking the speech engine…'
    : { idle: '', starting: 'Waiting for the microphone…', recording: `Recording · ${clock(seconds)}`, paused: `Paused · ${clock(seconds)}`,
      transcribing: 'Getting the text on your Mac. This can take as long as you spoke.' }[phase]

  return (
    <Sheet title="Dictate" testID="dictation" narrow={narrow} onClose={close}
      footer={leaving ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: 12 }}>
          <Txt role="alert" style={{ flex: 1, paddingLeft: 10 }}>Discard this dictation?</Txt>
          <Button label="Keep" testID="dictation-keep" kind="soft" onPress={() => setLeaving(false)} />
          <Button label="Discard" testID="dictation-discard" onPress={onClose} />
        </View>
      ) : null}>
      <Txt tone="muted">Your Mac turns the recording into text. You check it before it goes into your draft. Nothing is sent.</Txt>
      {status ? <Txt role="status" testID="dictation-status" weight="600">{status}</Txt> : null}
      {note ? <Txt role="alert" testID="dictation-note">{note}</Txt> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {ready !== true && note ? <Button label="Check again" testID="dictation-check" kind="soft" onPress={check} /> : null}
        {phase === 'idle' && !audio && ready ? <Button label={text === null ? 'Start recording' : 'Record more'} testID="dictation-start" kind={text === null ? 'primary' : 'soft'} onPress={() => void start()} /> : null}
        {phase === 'recording' ? <Button label="Pause" testID="dictation-pause" kind="soft" onPress={pause} /> : null}
        {phase === 'paused' && seconds < LIMIT ? <Button label="Resume" testID="dictation-resume" kind="soft" onPress={resume} /> : null}
        {capturing ? <Button label="Stop" testID="dictation-stop" kind="primary" icon="stop" onPress={() => void stop()} /> : null}
        {phase === 'transcribing' && audio ? <Button label="Cancel" testID="dictation-cancel" kind="soft" onPress={() => work.current?.abort()} /> : null}
        {phase === 'idle' && audio ? <>
          <Button label="Try again" testID="dictation-retry" kind="primary" onPress={() => void read(audio)} />
          <Button label="Delete recording" testID="dictation-delete" onPress={discardAudio} />
        </> : null}
      </View>
      {text !== null ? <>
        <TextInput testID="dictation-text" aria-label="Dictated text" multiline value={text} onChangeText={setText}
          style={[{ color: colors.ink, fontSize: 16, lineHeight: 23, minHeight: 120, maxHeight: 320, padding: 12, borderWidth: 1, borderColor: colors.line, borderRadius: 12, textAlignVertical: 'top' }, growingInput]} />
        <Button label="Insert into draft" testID="dictation-insert" kind="primary" disabled={phase !== 'idle' || Boolean(audio) || !text.trim()} onPress={() => onInsert(text.trim())} />
      </> : null}
    </Sheet>
  )
}
