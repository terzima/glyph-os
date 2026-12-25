import { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import type { DictationRecorder } from './DictationRecorder'
import { Txt, useColors } from './ui'

const TICK = 100
const BARS = 48
// Room noise usually sits below this and speech above it.
const QUIET = -50
const SILENT_AFTER = 5000
// A new audio context or recorder can need a moment before its first reading.
const UNAVAILABLE_AFTER = 2000

const flat = Array<number>(BARS).fill(0)
const scale = (decibels: number) => Math.min(1, Math.max(0, (decibels + 60) / 50))

/** Mount only while recording, so pausing and resuming starts the warnings afresh. */
export function DictationMeter({ level }: Pick<DictationRecorder, 'level'>) {
  const colors = useColors()
  const read = useRef(level)
  read.current = level
  const [bars, setBars] = useState(flat)
  const [problem, setProblem] = useState<'silent' | 'unavailable' | null>(null)

  useEffect(() => {
    let measured = Date.now()
    let heard = measured
    const timer = setInterval(() => {
      const now = Date.now()
      const decibels = read.current()
      if (decibels !== null) measured = now
      // Without a reading, silence is unknown.
      if (decibels === null || decibels > QUIET) heard = now
      setBars(bars => [...bars.slice(1), decibels === null ? 0 : scale(decibels)])
      setProblem(now - measured >= UNAVAILABLE_AFTER ? 'unavailable' : now - heard >= SILENT_AFTER ? 'silent' : null)
    }, TICK)
    return () => clearInterval(timer)
  }, [])

  return <>
    {problem ? <Txt role="alert" testID="dictation-meter-warning">{problem === 'silent'
      ? 'No sound for a few seconds. If you are speaking, check that your microphone is on and selected.'
      : 'The sound level isn’t available, so Glyph can’t tell whether your microphone is picking you up.'}</Txt> : null}
    {problem !== 'unavailable' && <View testID="dictation-waveform" role="meter" aria-label="Microphone level"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(bars[BARS - 1] * 100)}
      style={{flexDirection:'row', alignItems:'center', gap:2, height:28}}>
      {bars.map((bar, index) => <View key={index} style={{flex:1, height:2 + bar * 26, borderRadius:1,
        backgroundColor: problem ? colors.muted : colors.accent}} />)}
    </View>}
  </>
}
