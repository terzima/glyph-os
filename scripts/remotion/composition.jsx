// Caption look adapted from the Glyph video template's OriginalCaption. Each frame is one still overlay state.
import React, { useLayoutEffect, useRef } from 'react'
import { AbsoluteFill, Composition, registerRoot, useCurrentFrame, useVideoConfig } from 'remotion'

const INK = 'rgba(14, 19, 48, 0.9)'
const PAPER = '#ffffff'
const YELLOW = '#ffd43b'
const LINE = 1.25
const MAX_LINES = 3
const PAD_X = 30
// Vertical drafts play under the TikTok and Reels interface: buttons down the right side, the account name and
// description along the bottom. A centred plate at most 720 wide stays clear of the buttons, and a caption plate never
// reaches below three quarters of the height.
const SAFE_WIDTH = 720
const SAFE_BOTTOM = 0.75

// Sizes are for a 1080 pixel short side. `center` and `bottom` are fractions of the height.
const Plate = ({ words, active, center, size, bottom = 1 }) => {
  const { width, height } = useVideoConfig()
  const unit = Math.min(width, height) / 1080
  const vertical = height > width
  const maxText = vertical ? (SAFE_WIDTH - 2 * PAD_X) * unit : width - 240 * unit
  const lowest = vertical ? height * bottom : height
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
    const box = plate.current
    box.style.borderRadius = `${(el.offsetHeight > LINE * px * 1.5 ? 36 : 60) * unit}px`
    // 4:2:0 video keeps one colour sample per 2x2 pixels. A plate edge that splits a pair leaves a discoloured fringe,
    // so the plate gets an even size at an even position.
    const even = value => Math.round(value / 2) * 2
    const w = Math.ceil(box.offsetWidth / 2) * 2
    const h = Math.ceil(box.offsetHeight / 2) * 2
    Object.assign(box.style, {
      position: 'absolute', translate: 'none', width: `${w}px`, height: `${h}px`,
      left: `${even((width - w) / 2)}px`, top: `${even(Math.min(height * center - h / 2, lowest - h))}px`,
    })
  }, [size, unit, width, height, center, lowest])

  // Remotion first mounts each tab in a zero-width container, so the width is set here instead of inherited.
  return (
    <div style={{ position: 'absolute', left: 0, width, top: 0, display: 'flex', justifyContent: 'center' }}>
      <div ref={plate} style={{ position: 'relative', top: height * center, translate: '0 -50%', boxSizing: 'border-box', background: INK, padding: `${11 * unit}px ${PAD_X * unit}px` }}>
        <div
          ref={text}
          dir="auto"
          style={{
            maxWidth: maxText,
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
      {words.some(word => word.trim()) && <Plate words={words} active={active} center={0.7} size={64} bottom={SAFE_BOTTOM} />}
    </AbsoluteFill>
  )
}

registerRoot(() => (
  <Composition id="Overlay" component={Overlay} width={1080} height={1920} fps={30} durationInFrames={1} defaultProps={{ states: [{}] }} />
))
