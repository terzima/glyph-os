import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { renderCut, sampleFrames } from './cut.ts'

const bin = ['/opt/homebrew/bin', '/usr/local/bin'].find(path => existsSync(`${path}/ffmpeg`) && existsSync(`${path}/ffprobe`))
const skip = bin ? false : 'ffmpeg is not installed'
const signal = new AbortController().signal
const status = (status: number, message = /./) => ({ name: 'Error', status, message })
let folder = ''

const ffmpeg = (...args: string[]) => execFileSync(`${bin}/ffmpeg`, ['-nostdin', '-v', 'error', '-y', ...args], { cwd: folder, maxBuffer: 1 << 28 })
const x264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']

function streams(name: string) {
  const report = JSON.parse(execFileSync(`${bin}/ffprobe`, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', name], { cwd: folder, encoding: 'utf8' }))
  const find = (type: string) => report.streams.find((stream: any) => stream.codec_type === type)
  return { video: find('video'), audio: find('audio'), format: report.format }
}

// The average colour of an 8x8 patch as [red, green, blue].
function pixel(name: string, at: number, x: number, y: number) {
  return [...ffmpeg('-ss', String(at), '-i', name, '-frames:v', '1', '-vf', `crop=8:8:${x}:${y},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-')]
}

function near(actual: number[], expected: number[]) {
  assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) <= 24), `${actual} is not close to ${expected}`)
}

function peak(name: string, start: number, seconds: number) {
  const samples = ffmpeg('-i', name, '-map', '0:a:0', '-af', `atrim=${start}:${start + seconds}`, '-f', 's16le', '-ac', '1', '-')
  let highest = 0
  for (let at = 0; at + 1 < samples.length; at += 2) highest = Math.max(highest, Math.abs(samples.readInt16LE(at)))
  return highest
}

before(() => {
  if (!bin) return
  folder = mkdtempSync(join(tmpdir(), 'glyph cut-'))
  // One second each of red, green and blue, with a tone.
  ffmpeg('-f', 'lavfi', '-i', 'color=red:s=640x360:r=25:d=1', '-f', 'lavfi', '-i', 'color=lime:s=640x360:r=25:d=1',
    '-f', 'lavfi', '-i', 'color=blue:s=640x360:r=25:d=1', '-f', 'lavfi', '-i', 'sine=440:d=3:r=44100',
    '-filter_complex', '[0][1][2]concat=n=3', '-map', '3:a', ...x264, '-metadata', 'location=+12.3456-065.4321/', 'wide.mov')
  // Stored 640x360 with a rotation flag, as phones do: red on the left turns into red on top or bottom.
  ffmpeg('-f', 'lavfi', '-i', 'color=red:s=320x360:r=30:d=1', '-f', 'lavfi', '-i', 'color=blue:s=320x360:r=30:d=1',
    '-filter_complex', '[0][1]hstack', ...x264, 'flat.mp4')
  ffmpeg('-display_rotation', '-90', '-i', 'flat.mp4', '-c', 'copy', "it's a phone.mp4")
})
after(() => { if (folder) rmSync(folder, { recursive: true }) })

test('trims, orders, fits and publishes with an edit list', { skip }, async () => {
  const originals = readdirSync(folder).map(name => [name, readFileSync(join(folder, name))] as const)
  const sources = ['wide.mov', "it's a phone.mp4"]
  const clips = [{ source: 1, start: 1.2, end: 1.8 }, { source: 2, start: 0, end: 1 }, { source: 1, start: 0, end: 0.5 }]
  const { name, duration } = await renderCut(folder, sources, { aspect: 'vertical', clips }, signal)
  assert.match(name, /^Draft-\d{4}-\d\d-\d\d-[0-9a-f]{8}\.mp4$/)
  assert.equal(duration, 2.1)

  const { video, audio, format } = streams(name)
  assert.deepEqual([video.codec_name, video.width, video.height, video.pix_fmt, video.nb_frames], ['h264', 1080, 1920, 'yuv420p', '63'])
  assert.equal(audio.codec_name, 'aac')
  assert.ok(Math.abs(Number(format.duration) - 2.1) < 0.05)
  assert.ok(!JSON.stringify(format).includes('12.3456'), 'location metadata is dropped')

  // The landscape source is centred between bars, and the phone clip stands upright and fills the frame.
  near(pixel(name, 0.3, 536, 956), [0, 255, 0])
  near(pixel(name, 0.3, 536, 300), [0, 0, 0])
  near(pixel(name, 1.1, 536, 100), [255, 0, 0])
  near(pixel(name, 1.1, 536, 1800), [0, 0, 255])
  near(pixel(name, 1.9, 536, 956), [255, 0, 0])
  assert.ok(peak(name, 0.1, 0.4) > 1000)
  assert.ok(peak(name, 0.7, 0.8) < 50, 'the clip without sound is silent')
  assert.ok(peak(name, 1.7, 0.3) > 1000)

  const edits = name.replace('.mp4', '.json')
  assert.deepEqual(JSON.parse(readFileSync(join(folder, edits), 'utf8')), {
    version: 1, output: name, aspect: 'vertical', width: 1080, height: 1920, fps: 30, duration: 2.1,
    clips: [
      { file: 'wide.mov', start: 1.2, end: 1.8, at: 0 },
      { file: "it's a phone.mp4", start: 0, end: 1, at: 0.6 },
      { file: 'wide.mov', start: 0, end: 0.5, at: 1.6 },
    ],
  })
  for (const [file, content] of originals) assert.ok(content.equals(readFileSync(join(folder, file))), file)
  assert.deepEqual(readdirSync(folder).sort(), [...originals.map(([file]) => file), name, edits].sort())

  const again = await renderCut(folder, ['wide.mov'], { aspect: 'square', clips: [{ source: 1, start: 2.5, end: 3.05 }] }, signal)
  assert.notEqual(again.name, name)
  assert.equal(again.duration, 0.5)
  assert.deepEqual([streams(again.name).video.width, streams(again.name).video.height], [1080, 1080])
})

test('cuts inside a long unchanged frame and converts HDR', { skip }, async () => {
  // A screen recording: red from 0 s, green from 0.5 s, then nothing new until blue at 4 s.
  ffmpeg('-f', 'lavfi', '-i', 'color=red:s=320x180:r=2:d=0.5', '-f', 'lavfi', '-i', 'color=lime:s=320x180:r=2:d=0.5',
    '-f', 'lavfi', '-i', 'color=blue:s=320x180:r=2:d=1',
    '-filter_complex', "[0][1][2]concat=n=3,setpts='if(gte(N,2),4+(N-2)/2,N/2)/TB'", '-fps_mode', 'vfr', ...x264, 'screen.mp4')
  // Mid grey as HLG BT.2020, which is what phones record.
  ffmpeg('-f', 'lavfi', '-i', 'color=0x808080:s=320x180:r=30:d=1,format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc:range=tv',
    '-c:v', 'libx265', '-x265-params', 'log-level=none', '-tag:v', 'hvc1', 'hdr.mov')
  const { name } = await renderCut(folder, ['screen.mp4', 'hdr.mov'], {
    aspect: 'landscape', clips: [{ source: 1, start: 2, end: 3 }, { source: 2, start: 0, end: 1 }],
  }, signal)
  near(pixel(name, 0, 956, 536), [0, 255, 0])
  near(pixel(name, 0.9, 956, 536), [0, 255, 0])
  const [red, green, blue] = pixel(name, 1.5, 956, 536)
  assert.ok(Math.max(red, green, blue) - Math.min(red, green, blue) < 8 && red > 60 && red < 220, `${[red, green, blue]}`)
  assert.equal(streams(name).video.color_transfer, 'bt709')
})

test('samples small stills that match their timestamps', { skip }, async () => {
  const files = readdirSync(folder).sort()
  const frames = await sampleFrames(folder, ['wide.mov', "it's a phone.mp4", 'screen.mp4'], signal)
  assert.deepEqual(frames.slice(0, 8).map(({ source, at }) => [source, at]),
    [[1, 0.25], [1, 0.75], [1, 1.25], [1, 1.75], [1, 2.25], [1, 2.75], [2, 0.25], [2, 0.75]])
  const see = (index: number, x: number, y: number) => {
    writeFileSync(join(folder, 'still.jpg'), frames[index].image)
    try { return pixel('still.jpg', 0, x, y) } finally { rmSync(join(folder, 'still.jpg')) }
  }
  for (const [index, colour] of [[0, [255, 0, 0]], [3, [0, 255, 0]], [5, [0, 0, 255]]] as const) near(see(index, 380, 200), [...colour])
  // The phone clip stands upright.
  near(see(6, 200, 40), [255, 0, 0])
  near(see(6, 200, 700), [0, 0, 255])
  // The screen recording shows the frame that was still on screen, not the next one.
  for (const [index, { source, at }] of frames.entries()) if (source === 3 && at > 1.1 && at < 3.9) near(see(index, 380, 200), [0, 255, 0])
  assert.ok(frames.some(({ source, at }) => source === 3 && at > 1.1 && at < 3.9))

  const many = await sampleFrames(folder, Array(12).fill('wide.mov'), signal)
  assert.equal(many.length, 24)
  assert.ok(many.every(({ image }) => image.length <= 512 * 1024))
  assert.deepEqual(readdirSync(folder).sort(), files, 'nothing is written beside the originals')
  await assert.rejects(sampleFrames(folder, ['wide.mov'], AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(sampleFrames(folder, Array(25).fill('wide.mov'), signal), status(400))
})

test('refuses unsafe or impossible plans without leaving files', { skip }, async () => {
  writeFileSync(join(folder, 'list.mp4'), "ffconcat version 1.0\nfile 'wide.mov'\n")
  symlinkSync('wide.mov', join(folder, 'link.mov'))
  execFileSync('/usr/bin/mkfifo', [join(folder, 'pipe.mov')])
  ffmpeg('-i', 'wide.mov', '-c', 'copy', '-movflags', '+faststart', 'cut off.mov')
  truncateSync(join(folder, 'cut off.mov'), Math.floor(statSync(join(folder, 'cut off.mov')).size / 2))
  const files = readdirSync(folder).sort()
  const clip = { source: 1, start: 0, end: 1 }
  const refuse = (plan: unknown, code: number, message?: RegExp, sources = ['wide.mov']) =>
    assert.rejects(renderCut(folder, sources, plan, signal), status(code, message), JSON.stringify(plan))

  for (const plan of [null, [], {}, { aspect: 'toString', clips: [clip] }, { aspect: 'square', clips: [] },
    { aspect: 'square', clips: Array(101).fill(clip) }, { aspect: 'square', clips: [clip], captions: ['Hi'] },
    { aspect: 'square', clips: Array(61).fill({ ...clip, end: 10 }) }]) await refuse(plan, 400)
  for (const change of [{ source: 0 }, { source: 2 }, { source: 1.5 }, { source: '1' }, { start: -1 }, { start: '0' }, { end: NaN },
    { end: Infinity }, { end: 0.05 }, { end: 3.5 }, { start: 5, end: 6 }, { filter: 'negate' }]) {
    await refuse({ aspect: 'square', clips: [{ ...clip, ...change }] }, 400, /^Clip 1/)
  }
  const only = { aspect: 'square', clips: [clip] }
  for (const name of ['../wide.mov', '/wide.mov', 'a/wide.mov', '.wide.mov', 'http://x/wide.mov']) await refuse(only, 400, undefined, [name])
  await refuse(only, 415, undefined, ['list.m3u8'])
  await refuse(only, 404, undefined, ['missing.mov'])
  await refuse(only, 409, undefined, ['link.mov'])
  await refuse(only, 409, undefined, ['pipe.mov'])
  await refuse(only, 422, undefined, ['list.mp4'])
  await refuse({ aspect: 'square', clips: [{ ...clip, end: 3 }] }, 422, /damaged/, ['cut off.mov'])
  for (const [name, code] of [['../wide.mov', 400], ['list.m3u8', 415], ['missing.mov', 404], ['link.mov', 409], ['pipe.mov', 409], ['list.mp4', 422], ['cut off.mov', 422]] as const) {
    await assert.rejects(sampleFrames(folder, [name], signal), status(code), name)
  }
  assert.deepEqual(readdirSync(folder).sort(), files)
})

test('cancelling stops the encoder and removes partial work', { skip }, async () => {
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=60', ...x264, 'long.mp4')
  const files = readdirSync(folder).sort()
  const plan = { aspect: 'landscape', clips: [{ source: 1, start: 0, end: 60 }] }
  await assert.rejects(renderCut(folder, ['long.mp4'], plan, AbortSignal.abort()), { name: 'AbortError' })

  const controller = new AbortController()
  const pending = renderCut(folder, ['long.mp4'], plan, controller.signal)
  pending.catch(() => {})
  const partial = () => readdirSync(folder).find(name => name.startsWith('.glyph-'))
  const deadline = Date.now() + 10_000
  while (!partial() || !existsSync(join(folder, partial()!, '0.mov'))) {
    assert.ok(Date.now() < deadline, 'the encoder never started')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  const work = partial()!
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(readdirSync(folder).sort(), files)
  assert.ok(!execFileSync('/bin/ps', ['-axo', 'args='], { encoding: 'utf8' }).includes(work))
})

test('timed text appears and clears on the output timeline', { skip }, async () => {
  const overlays = [
    { kind: 'title', text: 'Title & <text>', start: 0.2, end: 0.6 },
    { kind: 'caption', text: 'Spoken words', start: 0.4, end: 0.8 },
  ]
  const plan = { aspect: 'vertical', clips: [{ source: 1, start: 0, end: 1 }], overlays }
  ffmpeg('-i', 'wide.mov', '-vn', '-c:a', 'pcm_s16le', 'bed.wav')
  const { name } = await renderCut(folder, ['flat.mp4'], { ...plan, musicVolume: 0.2 }, signal, 'bed.wav')
  assert.ok(peak(name, 0.1, 0.4) > 100, 'the silent video picked up the attached track')
  await assert.rejects(renderCut(folder, ['wide.mov'], { ...plan, musicVolume: 0.2 }, signal), { status: 400 })
  const visible = (at: number, y: number) => ffmpeg('-ss', String(at), '-i', name, '-frames:v', '1',
    '-vf', 'crop=900:160:90:' + y, '-pix_fmt', 'gray', '-f', 'rawvideo', '-').some(v => v > 200)
  assert.deepEqual([0.1, 0.5, 0.9].map(at => [visible(at, 280), visible(at, 1400)]),
    [[false, false], [true, true], [false, false]])
  assert.deepEqual(JSON.parse(readFileSync(join(folder, name.replace('.mp4', '.json')), 'utf8')).overlays, overlays)
  await assert.rejects(renderCut(folder, ['wide.mov'], { ...plan, overlays: [...overlays, overlays[0]] }, signal), { status: 400 })
})
