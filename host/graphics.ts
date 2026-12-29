// Paper-and-ink motion graphics, drawn on the host from bounded settings. Plan text is only ever painted, never run.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { FileError } from './files.ts'

const inks = { ink: '#1d1b26', red: '#c43d2c', blue: '#2b5b8c', yellow: '#e8b233', white: '#fdfaf2' } as const
const papers = { cream: '#f3ead6', white: '#fbf9f3', kraft: '#cba679', yellow: '#f3d06a', red: '#cf5443', blue: '#5484ad', ink: '#24222e' } as const
const marks = ['arrow', 'circle', 'underline', 'box', 'cross', 'check', 'burst', 'sketch'] as const
const kinds = ['page', 'card', 'text', 'wipe', ...marks] as const
const enters = ['draw', 'from-left', 'from-right', 'from-top', 'from-bottom', 'pop', 'fold', 'none'] as const
const exits = ['to-left', 'to-right', 'to-top', 'to-bottom', 'pop', 'fold', 'none'] as const
const LIMIT = { graphics: 40, seconds: 20, wipe: 2, text: 90, strokes: 12, points: 40 }
/** Movement is drawn on twos and the ink line is redrawn every sixth frame, like hand animation. */
const STEP = 2
const BOIL = 6
const FONT = '"Marker Felt", "Geeza Pro", Arial'

type Point = [number, number]
export type Graphic = {
  kind: typeof kinds[number]; start: number; end: number
  x: number; y: number; width: number; height?: number; rotate: number
  text?: string; color: keyof typeof inks; paper: keyof typeof papers; stroke: number
  enter: typeof enters[number]; exit: typeof exits[number]; strokes?: Point[][]
}

/** Given to the model, so it stays beside the rules it describes. */
export const graphicsGuide = [
  'For requested motion graphics, animated text or a paper-and-ink look, add top-level "graphics", drawn in array order above the video and below titles and captions. Example: "graphics":[{"kind":"wipe","start":1.7,"end":2.5,"paper":"kraft","enter":"from-left"},{"kind":"card","text":"Day one","start":2.6,"end":5,"x":0.5,"y":0.3,"width":0.7,"rotate":-3,"enter":"from-top","exit":"to-right"},{"kind":"circle","start":3.2,"end":5,"x":0.5,"y":0.3,"width":0.5,"height":0.1,"color":"red"}].',
  `Graphic kinds: page (full-frame paper sheet that hides the video, optional text), card (torn paper with text), text (handwriting on the video), wipe (paper sheets cross the frame, at most ${LIMIT.wipe} s, and hide a cut placed at their midpoint), arrow (points right, use rotate), circle, underline, box, cross, check, burst, and sketch (your own ink drawing: "strokes" is 1 to ${LIMIT.strokes} lines of 2 to ${LIMIT.points} [x,y] points from 0 to 1 inside its width and height, drawn in order).`,
  `Optional settings: x and y (centre, 0 to 1 of the frame), width and height (0.02 to 1 of the frame), rotate (-180 to 180), color (${Object.keys(inks).join(', ')}), paper (${Object.keys(papers).join(', ')}), stroke (ink width 2 to 40), enter (${enters.join(', ')}), exit (${exits.join(', ')}). draw writes the ink on. Text is sized to fill its box, so give cards and text a height when other marks must line up with them. Start and end are seconds on the finished timeline, 0.3 to ${LIMIT.seconds} s apart. Max ${LIMIT.graphics} graphics, ${LIMIT.text} characters each. Compose original scenes by layering kinds. In this look use cards or text for headlines instead of title overlays. Keep faces, captions (y 0.7 to 0.82) and the frame edges clear.`,
].join('\n')

// Unknown fields are refused: ignoring a requested effect would look like success.
export function fields(value: unknown, allowed: string[], label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new FileError(400, `${label} is not valid`)
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new FileError(400, `${label} can only have: ${allowed.join(', ')}`)
  return value as Record<string, unknown>
}

export function amount(value: unknown, low: number, high: number, label: string, fallback?: number) {
  if (value === undefined && fallback !== undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) {
    throw new FileError(400, `${label} must be from ${low} to ${high}`)
  }
  return value
}

function choice<T extends string>(value: unknown, options: readonly T[], label: string, fallback: T): T {
  if (value === undefined) return fallback
  if (!options.includes(value as T)) throw new FileError(400, `${label} must be one of: ${options.join(', ')}`)
  return value as T
}

export function checkedGraphics(value: unknown, total: number): Graphic[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > LIMIT.graphics) throw new FileError(400, `Use at most ${LIMIT.graphics} graphics`)
  return value.map((item, index) => {
    const label = `Graphic ${index + 1}`
    const raw = fields(item, ['kind', 'start', 'end', 'x', 'y', 'width', 'height', 'rotate', 'text', 'color', 'paper', 'stroke', 'enter', 'exit', 'strokes'], label)
    if (raw.kind === undefined) throw new FileError(400, `${label} needs a kind`)
    const kind = choice(raw.kind, kinds, `${label} kind`, 'card')
    const start = amount(raw.start, 0, total, `${label} start`)
    const end = amount(raw.end, 0, total + 0.001, `${label} end`)
    const longest = kind === 'wipe' ? LIMIT.wipe : LIMIT.seconds
    if (end - start < 0.299 || end - start > longest + 0.001) throw new FileError(400, `${label} must last 0.3 to ${longest} s`)
    const { text } = raw
    const written = kind === 'card' || kind === 'text' || kind === 'page'
    if (text === undefined ? kind === 'card' || kind === 'text'
      : !written || typeof text !== 'string' || !text.trim() || text.length > LIMIT.text) {
      throw new FileError(400, `${label}: cards and text need up to ${LIMIT.text} characters. Marks and wipes have none`)
    }
    if ((kind === 'sketch') !== (raw.strokes !== undefined)) throw new FileError(400, `${label}: strokes belong to a sketch`)
    const paper = choice(raw.paper, Object.keys(papers) as Graphic['paper'][], `${label} paper`, 'cream')
    const color = choice(raw.color, Object.keys(inks) as Graphic['color'][], `${label} color`, paper === 'ink' ? 'white' : 'ink')
    if ((kind === 'card' || kind === 'page') && color === paper) throw new FileError(400, `${label}: use different ink and paper colors`)
    const enter = choice(raw.enter, enters, `${label} enter`, kind === 'card' ? 'pop' : kind === 'page' || kind === 'wipe' ? 'from-left' : 'draw')
    if (kind === 'wipe' && (!enter.startsWith('from-') || raw.exit !== undefined && raw.exit !== 'none')) {
      throw new FileError(400, `${label}: a wipe enters from a side and has no exit`)
    }
    return {
      kind, start, end,
      x: amount(raw.x, 0, 1, `${label} x`, 0.5), y: amount(raw.y, 0, 1, `${label} y`, 0.5),
      width: amount(raw.width, 0.02, 1, `${label} width`, written ? 0.8 : 0.35),
      ...(raw.height === undefined ? {} : { height: amount(raw.height, 0.02, 1, `${label} height`) }),
      rotate: amount(raw.rotate, -180, 180, `${label} rotate`, 0),
      ...(text === undefined ? {} : { text: text as string }),
      color, paper, stroke: amount(raw.stroke, 2, 40, `${label} stroke`, 12),
      enter, exit: choice(raw.exit, exits, `${label} exit`, 'none'),
      ...(raw.strokes === undefined ? {} : { strokes: checkedStrokes(raw.strokes, label) }),
    }
  })
}

function checkedStrokes(value: unknown, label: string): Point[][] {
  if (!Array.isArray(value) || !value.length || value.length > LIMIT.strokes
    || value.some(line => !Array.isArray(line) || line.length < 2 || line.length > LIMIT.points
      || line.some(point => !Array.isArray(point) || point.length !== 2 || point.some(n => typeof n !== 'number' || !(n >= 0 && n <= 1))))) {
    throw new FileError(400, `${label}: strokes need 1 to ${LIMIT.strokes} lines of 2 to ${LIMIT.points} [x,y] points from 0 to 1`)
  }
  return value as Point[][]
}

/** Draws the graphics as transparent stills and returns the concat list that times them. */
export async function graphicsList(work: string, graphics: Graphic[], width: number, height: number, fps: number, frames: number, signal: AbortSignal) {
  const { createCanvas } = await import('@napi-rs/canvas')
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d') as unknown as Context
  const spans = graphics.map(({ start, end }) => [Math.round(start * fps), Math.min(frames, Math.round(end * fps))] as const)
  const ticks = new Set([0])
  for (const [first, last] of spans) {
    ticks.add(first)
    for (let at = Math.ceil(first / STEP) * STEP; at < last; at += STEP) ticks.add(at)
    ticks.add(last)
  }
  // Holds repeat a few drawings, so each distinct picture is only drawn and stored once.
  const drawn = new Map<string, string>()
  const shots: { at: number; name: string }[] = []
  for (const at of [...ticks].filter(tick => tick < frames).sort((a, b) => a - b)) {
    signal.throwIfAborted()
    const boil = Math.floor(at / BOIL) % 3
    const states = graphics.flatMap((graphic, index) => {
      const [first, last] = spans[index]
      return at < first || at >= last ? [] : [{ index, ...progress(graphic, at - first, last - first, fps) }]
    })
    const key = states.length ? JSON.stringify([boil, states]) : ''
    let name = drawn.get(key)
    if (!name) {
      drawn.set(key, name = `ink-${drawn.size}.png`)
      ctx.clearRect(0, 0, width, height)
      for (const { index, enter, exit } of states) draw(ctx, graphics[index], index, enter, exit, boil, width, height)
      await writeFile(join(work, name), await canvas.encode('png'))
    }
    if (shots.at(-1)?.name !== name) shots.push({ at, name })
  }
  // Rounding down from the start of the draft keeps a long list from drifting a frame late.
  const time = (frame: number) => Math.floor(frame * 1e6 / fps)
  const list = join(work, 'graphics.txt')
  await writeFile(list, shots.map(({ at, name }, index) => `file ${name}\noption framerate ${fps}\n`
    + (index + 1 < shots.length ? `duration ${((time(shots[index + 1].at) - time(at)) / 1e6).toFixed(6)}\n` : '')).join(''))
  return list
}

function progress({ kind, enter, exit }: Graphic, at: number, length: number, fps: number) {
  if (kind === 'wipe') return { enter: at / Math.max(1, length - 1), exit: 0 }
  const arriving = enter === 'none' ? 0 : Math.min(length * 0.45, fps * (enter === 'draw' ? 0.9 : 0.4))
  const leaving = exit === 'none' ? 0 : Math.min(length * 0.35, fps * 0.35)
  return {
    enter: arriving ? Math.min(1, (at + 1) / arriving) : 1,
    exit: leaving ? Math.max(0, (at + 1 - (length - leaving)) / leaving) : 0,
  }
}

// The canvas types need no DOM library this way.
type Context = import('@napi-rs/canvas').SKRSContext2D

function random(seed: number) {
  let state = seed * 2654435761 >>> 0
  return () => {
    state = state + 0x6d2b79f5 >>> 0
    let mixed = Math.imul(state ^ state >>> 15, state | 1)
    mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7, mixed | 61)
    return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296
  }
}

const settle = (p: number) => 1 - (1 - p) ** 3
const spring = (p: number) => 1 + 2.2 * (p - 1) ** 3 + 1.2 * (p - 1) ** 2

function draw(ctx: Context, graphic: Graphic, index: number, enter: number, exit: number, boil: number, width: number, height: number) {
  const unit = Math.min(width, height) / 1080
  const seed = index * 97 + 11
  ctx.save()
  if (graphic.kind === 'wipe') wipe(ctx, graphic, enter, seed, unit, width, height)
  else {
    const page = graphic.kind === 'page'
    const centre: Point = page ? [width / 2, height / 2] : [graphic.x * width, graphic.y * height]
    const wobble = random(seed + 1000 * (boil + 1))
    const angle = page ? 0 : graphic.rotate * Math.PI / 180 + (wobble() - 0.5) * 0.008
    const text = graphic.text === undefined ? undefined : fitted(ctx, graphic, unit, width, height)
    const w = page ? width * 1.04 : graphic.width * width
    const h = page ? height * 1.04 : graphic.height ? graphic.height * height
      : text ? text.lines.length * text.size * 1.15 + (graphic.kind === 'card' ? 80 * unit : 0)
        : Math.min(w * (graphic.kind === 'underline' ? 0.12 : graphic.kind === 'arrow' ? 0.45 : graphic.kind === 'circle' ? 0.6 : 1), height * 0.6)
    // Far enough that a rotated box has left the frame.
    const reach = Math.hypot(w, h) / 2 + 40 * unit
    const away = (side: string): Point => side === 'left' ? [-centre[0] - reach, 0] : side === 'right' ? [width - centre[0] + reach, 0]
      : side === 'top' ? [0, -centre[1] - reach] : [0, height - centre[1] + reach]
    let [dx, dy] = [0, 0]
    let [sx, sy] = [1, 1]
    const move = (name: string, visible: number, arriving: boolean) => {
      if (/^(from|to)-/.test(name)) {
        const [ax, ay] = away(name.slice(name.indexOf('-') + 1))
        dx += ax * (1 - visible)
        dy += ay * (1 - visible)
      } else if (name === 'pop') {
        const scale = Math.max(0.01, arriving ? spring(visible) : visible)
        sx *= scale
        sy *= scale
      } else if (name === 'fold') sy *= Math.max(0.01, visible)
    }
    if (enter < 1) move(graphic.enter, settle(enter), true)
    if (exit > 0) move(graphic.exit, 1 - exit ** 2, false)
    ctx.translate(centre[0] + dx, centre[1] + dy)
    ctx.rotate(angle)
    ctx.scale(sx, sy)
    if (page || graphic.kind === 'card') sheet(ctx, -w / 2, -h / 2, w, h, papers[graphic.paper], seed, unit)
    const shown = graphic.enter === 'draw' ? enter : 1
    if (text) write(ctx, text, graphic, shown, unit)
    else if (!page) {
      for (const [line, part] of partial(shapes(graphic).map(line => line.map(([x, y]): Point => [x * w, y * h])), shown)) {
        inkLine(ctx, part, inks[graphic.color], graphic.stroke * unit, seed + line * 13 + boil * 1009, unit)
      }
    }
  }
  ctx.restore()
}

function sheet(ctx: Context, x: number, y: number, w: number, h: number, color: string, seed: number, unit: number) {
  const next = random(seed)
  const step = 13 * unit
  const torn = (inset: number, rough: number) => {
    const points: Point[] = []
    const side = (from: Point, to: Point) => {
      const count = Math.max(2, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / step))
      for (let at = 0; at < count; at++) {
        points.push([from[0] + (to[0] - from[0]) * at / count + (next() - 0.5) * rough, from[1] + (to[1] - from[1]) * at / count + (next() - 0.5) * rough])
      }
    }
    const [l, t, r, b] = [x + inset, y + inset, x + w - inset, y + h - inset]
    side([l, t], [r, t]); side([r, t], [r, b]); side([r, b], [l, b]); side([l, b], [l, t])
    ctx.beginPath()
    points.forEach(([px, py], index) => index ? ctx.lineTo(px, py) : ctx.moveTo(px, py))
    ctx.closePath()
  }
  ctx.save()
  // The pale core of torn paper shows around the printed face.
  torn(0, 9 * unit)
  ctx.shadowColor = 'rgba(20, 14, 8, 0.45)'
  ctx.shadowBlur = 22 * unit
  ctx.shadowOffsetY = 10 * unit
  ctx.fillStyle = '#fffdf7'
  ctx.fill()
  ctx.shadowColor = 'transparent'
  torn(6 * unit, 7 * unit)
  ctx.fillStyle = color
  ctx.fill()
  ctx.clip()
  ctx.lineCap = 'round'
  // Fibres instead of per-pixel grain, which would make each still megabytes large.
  for (let left = Math.min(900, Math.round(w * h / (3200 * unit * unit))); left > 0; left--) {
    const [fx, fy, turn, size] = [x + next() * w, y + next() * h, next() * Math.PI, (4 + next() * 16) * unit]
    ctx.strokeStyle = next() < 0.55 ? 'rgba(70, 45, 20, 0.13)' : 'rgba(255, 255, 255, 0.3)'
    ctx.lineWidth = (0.8 + next() * 1.6) * unit
    ctx.beginPath()
    ctx.moveTo(fx, fy)
    ctx.quadraticCurveTo(fx + size * Math.cos(turn) / 2 + size / 4, fy + size * Math.sin(turn) / 2, fx + size * Math.cos(turn), fy + size * Math.sin(turn))
    ctx.stroke()
  }
  ctx.restore()
}

function wipe(ctx: Context, { enter, paper }: Graphic, at: number, seed: number, unit: number, width: number, height: number) {
  const across = enter === 'from-left' || enter === 'from-right'
  const [length, breadth] = across ? [width, height] : [height, width]
  const backwards = enter === 'from-right' || enter === 'from-bottom'
  // Both sheets cover the whole frame around the midpoint.
  for (const [size, color, offset] of [[1.6, papers[paper === 'ink' ? 'cream' : 'ink'], 0], [1.36, papers[paper], 7]] as const) {
    const eased = at + Math.sin(2 * Math.PI * at) / (4 * Math.PI)
    let from = (0.5 - size / 2 + (eased - 0.5) * 2.7) * length
    if (backwards) from = length - from - size * length
    const [x, y, w, h] = [from, -0.03 * breadth, size * length, 1.06 * breadth]
    if (across) sheet(ctx, x, y, w, h, color, seed + offset, unit)
    else sheet(ctx, y, x, h, w, color, seed + offset, unit)
  }
}

function fitted(ctx: Context, graphic: Graphic, unit: number, width: number, height: number) {
  const card = graphic.kind === 'card'
  const room = graphic.width * width - (card ? 90 * unit : 0)
  const tall = graphic.height ? graphic.height * height - (card ? 60 * unit : 0) : height * 0.5
  const words = graphic.text!.trim().split(/\s+/)
  const least = 30 * unit
  for (let size = 150 * unit; ; size -= 5 * unit) {
    size = Math.max(least, size)
    ctx.font = `${size}px ${FONT}`
    const lines = ['']
    for (const word of words) {
      const next = `${lines.at(-1)} ${word}`.trim()
      if (lines.at(-1) && ctx.measureText(next).width > room) lines.push(word)
      else lines[lines.length - 1] = next
    }
    const fits = lines.length <= 5 && lines.length * size * 1.15 <= tall && lines.every(line => ctx.measureText(line).width <= room)
    if (fits || size <= least) return { size, lines, room: Math.max(room, 1) }
  }
}

function write(ctx: Context, { size, lines, room }: ReturnType<typeof fitted>, graphic: Graphic, shown: number, unit: number) {
  ctx.font = `${size}px ${FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  ctx.fillStyle = inks[graphic.color]
  // Handwriting straight on footage keeps a cut-out edge so it stays readable.
  ctx.strokeStyle = graphic.color === 'white' || graphic.color === 'yellow' ? inks.ink : inks.white
  ctx.lineWidth = size / 5
  lines.forEach((line, index) => {
    const part = Math.min(1, Math.max(0, shown * lines.length - index))
    if (!part) return
    const y = (index - (lines.length - 1) / 2) * size * 1.15
    const wide = Math.min(room, ctx.measureText(line).width) + size / 2
    ctx.save()
    if (part < 1) {
      const rtl = /^[^\p{L}]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(line)
      ctx.beginPath()
      ctx.rect(rtl ? wide / 2 - wide * part : -wide / 2, y - size, wide * part, size * 2)
      ctx.clip()
    }
    if (graphic.kind === 'text') ctx.strokeText(line, 0, y, room)
    ctx.fillText(line, 0, y + unit, room)
    ctx.restore()
  })
}

/** Lines inside a box from -0.5 to 0.5. */
function shapes({ kind, strokes }: Graphic): Point[][] {
  const turn = (count: number, from: number, to: number, radius: (t: number) => number) => Array.from({ length: count }, (_, index): Point => {
    const t = index / (count - 1)
    const angle = from + (to - from) * t
    return [Math.cos(angle) * radius(t), Math.sin(angle) * radius(t)]
  })
  switch (kind) {
    case 'arrow': return [[[-0.5, 0.25], [-0.2, -0.12], [0.15, -0.15], [0.48, 0.08]], [[0.22, 0.3], [0.48, 0.08]], [[0.36, -0.36], [0.48, 0.08]]]
    case 'circle': return [turn(28, -2.2, 4.7, t => 0.46 + t * 0.04)]
    case 'underline': return [[[-0.5, 0], [-0.15, -0.3], [0.2, -0.1], [0.5, -0.35]], [[0.4, 0.2], [0, 0.15], [-0.3, 0.45]]]
    case 'box': return [[[-0.5, -0.48], [0, -0.5], [0.5, -0.47]], [[0.49, -0.5], [0.5, 0.5]], [[0.5, 0.48], [0, 0.5], [-0.5, 0.47]], [[-0.49, 0.5], [-0.5, -0.5]]]
    case 'cross': return [[[-0.45, -0.45], [0, 0.03], [0.45, 0.45]], [[0.45, -0.45], [0, -0.03], [-0.45, 0.45]]]
    case 'check': return [[[-0.45, 0.05], [-0.15, 0.42]], [[-0.15, 0.42], [0.1, -0.1], [0.48, -0.45]]]
    case 'burst': return Array.from({ length: 11 }, (_, index) => {
      const angle = index * 2 * Math.PI / 11
      const far = index % 2 ? 0.4 : 0.5
      return [[Math.cos(angle) * 0.24, Math.sin(angle) * 0.24], [Math.cos(angle) * far, Math.sin(angle) * far]]
    })
    default: return strokes!.map(line => line.map(([x, y]): Point => [x - 0.5, y - 0.5]))
  }
}

/** Smooths the lines, then keeps the first `shown` part of their total length in drawing order. */
function partial(lines: Point[][], shown: number): [number, Point[]][] {
  const smooth = lines.map(line => line.length === 2 ? Array.from({ length: 9 }, (_, i): Point => [
    line[0][0] + (line[1][0] - line[0][0]) * i / 8, line[0][1] + (line[1][1] - line[0][1]) * i / 8,
  ]) : [...line.slice(1).flatMap((_, index) => {
    const [a, b, c, d] = [line[Math.max(0, index - 1)], line[index], line[index + 1], line[Math.min(line.length - 1, index + 2)]]
    return Array.from({ length: 8 }, (_, i): Point => {
      const t = i / 8
      const at = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t ** 2 + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t ** 3)
      return [at(0), at(1)]
    })
  }), line.at(-1)!])
  const gap = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1])
  const lengths = smooth.map(line => line.slice(1).reduce((sum, point, index) => sum + gap(line[index], point), 0))
  let left = lengths.reduce((sum, length) => sum + length, 0) * shown
  const kept: [number, Point[]][] = []
  for (const [index, line] of smooth.entries()) {
    if (left <= 0) break
    const part = [line[0]]
    for (const point of line.slice(1)) {
      const last = part.at(-1)!
      const length = gap(last, point)
      if (length >= left) {
        const t = length ? left / length : 0
        part.push([last[0] + (point[0] - last[0]) * t, last[1] + (point[1] - last[1]) * t])
        left = 0
        break
      }
      part.push(point)
      left -= length
    }
    kept.push([index, part])
  }
  return kept
}

function inkLine(ctx: Context, points: Point[], color: string, weight: number, seed: number, unit: number) {
  const next = random(seed)
  ctx.strokeStyle = color
  ctx.lineCap = 'round'
  let [dx, dy, press] = [0, 0, 0.85]
  const shaky = points.map(([x, y]): Point => {
    dx = dx * 0.7 + (next() - 0.5) * 3 * unit
    dy = dy * 0.7 + (next() - 0.5) * 3 * unit
    return [x + dx, y + dy]
  })
  // Pressure changes along the line like a brush pen.
  for (let index = 1; index < shaky.length; index++) {
    press = Math.min(1.25, Math.max(0.6, press + (next() - 0.5) * 0.3))
    ctx.lineWidth = weight * press
    ctx.beginPath()
    ctx.moveTo(...shaky[index - 1])
    ctx.lineTo(...shaky[index])
    ctx.stroke()
  }
}
