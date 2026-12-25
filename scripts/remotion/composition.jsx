// Caption look adapted from the Glyph video template's OriginalCaption. Each frame is one still overlay state.
import React, { useLayoutEffect, useRef } from 'react'
import { AbsoluteFill, Composition, registerRoot, useCurrentFrame, useVideoConfig } from 'remotion'

const INK = 'rgba(14, 19, 48, 0.9)'
const PAPER = '#ffffff'
const YELLOW = '#ffd43b'
const LINE = 1.25
const MAX_LINES = 3

// Sizes are for a 1080 pixel short side. `center` is a fraction of the height.
const Plate = ({ words, active, center, size }) => {
  const { width, height } = useVideoConfig()
  const unit = Math.min(width, height) / 1080
  const plate = useRef(null)
  const text = useRef(null)

  // Depends only on the words, so moving the highlight never moves the phrase.
  useLayoutEffect(() => {
    const el = text.current
    const min = 32 * unit
    let px = size * unit
    while (el.offsetHeight > MAX_LINES * LINE * px + 1 && px > min) {
      px = Math.max(min, px - 4 * unit)
      el.style.fontSize = `${px}px`
    }
    // A wrapped block keeps its full available width. Shrink the backing to the longest line.
    const spans = [...el.children]
    const left = Math.min(...spans.map(s => s.offsetLeft))
    const right = Math.max(...spans.map(s => s.offsetLeft + s.offsetWidth))
    el.style.width = `${right - left + 2}px`
    plate.current.style.borderRadius = `${(el.offsetHeight > LINE * px * 1.5 ? 36 : 60) * unit}px`
  }, [size, unit])

  // Remotion first mounts each tab in a zero-width container, so the width is set here instead of inherited.
  return (
    <div style={{ position: 'absolute', left: 0, width, top: height * center, display: 'flex', justifyContent: 'center' }}>
      <div ref={plate} style={{ background: INK, padding: `${11 * unit}px ${30 * unit}px`, translate: '0 -50%' }}>
        <div
          ref={text}
          dir="auto"
          style={{
            maxWidth: width - 240 * unit,
            color: PAPER,
            fontFamily: '"Helvetica Neue", Arial, "Geeza Pro", sans-serif',
            fontWeight: 700,
            fontSize: size * unit,
            lineHeight: LINE,
            textAlign: 'center',
            textWrap: 'balance',
            overflowWrap: 'anywhere',
          }}
        >
          {/* Plain inline spans keep neighbouring Arabic words in right-to-left order inside a mixed phrase. */}
          {words.map((word, i) => (
            <React.Fragment key={i}>
              {i > 0 && ' '}
              <span style={i === active ? { color: YELLOW } : undefined}>{word.trim()}</span>
            </React.Fragment>
          ))}
        </div>
      </div>
    </div>
  )
}

const Overlay = ({ states }) => {
  const frame = useCurrentFrame()
  const { title, words = [], active = -1 } = states[frame]
  return (
    <AbsoluteFill key={frame}>
      {title?.trim() && <Plate words={title.trim().split(/\s+/)} active={-1} center={0.19} size={84} />}
      {words.some(word => word.trim()) && <Plate words={words} active={active} center={0.75} size={64} />}
    </AbsoluteFill>
  )
}

registerRoot(() => (
  <Composition id="Overlay" component={Overlay} width={1080} height={1920} fps={30} durationInFrames={1} defaultProps={{ states: [{}] }} />
))
