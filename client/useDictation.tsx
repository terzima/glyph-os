import { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import { DictationMeter } from './DictationMeter'
import { useDictationRecorder } from './DictationRecorder'
import { Button, Txt } from './ui'

// The recognizer stops after ten minutes of work, so recordings stay well inside that.
const LIMIT = 10 * 60
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

export type Speech = Pick<import('./connection').GlyphClient, 'speechAvailable' | 'dictate'>

export function useDictation(speech: Speech, onDictated: (words: string) => void) {
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'paused' | 'transcribing'>('idle')
  const [seconds, setSeconds] = useState(0)
  const [audio, setAudio] = useState<Blob | null>(null)
  const [note, setNote] = useState('')
  const mounted = useRef(false)
  const work = useRef<AbortController | null>(null)
  const recorder = useDictationRecorder(() => {
    setPhase(now => now === 'recording' ? 'paused' : now)
    setNote('Paused. Glyph was hidden or the microphone was interrupted.')
  })

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      work.current?.abort()
    }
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
      if (!mounted.current) return
      void speech.speechAvailable().then(available => {
        if (!available && mounted.current) setNote('Local speech recognition needs setup on the host Mac.')
      }).catch(() => {})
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
      const words = (await speech.dictate(recording, signal)).trim()
      if (!mounted.current) return
      if (signal.aborted) throw new Error('Cancelled')
      recorder.discard()
      setAudio(null)
      if (words) onDictated(words)
      else setNote('No speech was heard.')
    } catch {
      setNote(signal.aborted ? 'Stopped. The recording is still here.' : 'Could not get the text. The recording is still here, so you can try again.')
    }
    setPhase('idle')
  }
  const stop = async () => {
    setPhase('transcribing')
    try {
      const recording = await recorder.stop()
      if (!mounted.current) return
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
  const status = { idle: '', starting: 'Starting microphone…', recording: `Recording · ${clock(seconds)}`,
    paused: `Paused · ${clock(seconds)}`, transcribing: 'Transcribing…' }[phase]
  const active = phase !== 'idle'
  const button = <Button testID="dictate" iconOnly icon={capturing ? 'stop' : 'mic'}
    label={capturing ? 'Stop and transcribe' : 'Start dictation'} kind={capturing ? 'primary' : 'plain'}
    disabled={!capturing && (active || !!audio)} onPress={() => void (capturing ? stop() : start())} />
  const feedback = active || audio || note ? <View style={{paddingHorizontal:9}}>
    {note ? <Txt role="alert" testID="dictation-note">{note}</Txt> : null}
    {phase === 'recording' && <DictationMeter level={recorder.level} />}
    <View style={{flexDirection:'row', alignItems:'center', gap:6}}>
      {status ? <Txt role="status" testID="dictation-status" size={14} style={{flex:1}}>{status}</Txt> : null}
      {phase === 'recording' && <Button label="Pause" testID="dictation-pause" onPress={pause} />}
      {phase === 'paused' && seconds < LIMIT && <Button label="Resume" testID="dictation-resume" onPress={resume} />}
      {phase === 'transcribing' && audio && <Button label="Cancel" onPress={() => work.current?.abort()} />}
      {!active && audio && <>
        <Button label="Try again" testID="dictation-retry" onPress={() => void read(audio)} />
        <Button label="Discard" onPress={discardAudio} />
      </>}
    </View>
  </View> : null
  return { active, button, feedback }
}
