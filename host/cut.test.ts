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
  const { audioCheck, ...saved } = JSON.parse(readFileSync(join(folder, edits), 'utf8'))
  assert.match(audioCheck, /^Audio check: /)
  assert.deepEqual(saved, {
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
  const contrast = await renderCut(folder, ['hdr.mov'], {
    aspect: 'landscape', hlgLook: 'contrast', clips: [{ source: 1, start: 0, end: 1 }],
  }, signal)
  assert.ok(pixel(contrast.name, 0.5, 956, 536)[0] < red)
  assert.equal(JSON.parse(readFileSync(join(folder, contrast.name.replace('.mp4', '.json')), 'utf8')).hlgLook, 'contrast')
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

test('optional loudness target applies to the exported mix', { skip }, async () => {
  const plan = { aspect: 'landscape', clips: [{ source: 1, start: 0, end: 1 }] }
  await assert.rejects(renderCut(folder, ['wide.mov'], { ...plan, targetLufs: 0 }, signal), { status: 400 })
  const result = await renderCut(folder, ['wide.mov'], { ...plan, targetLufs: -16 }, signal)
  assert.ok(Math.abs(Number(result.audioCheck.match(/(-[0-9.]+) LUFS/)?.[1]) + 16) < 1, result.audioCheck)
})

test('timed text appears and clears on the output timeline', { skip }, async () => {
  const overlays = [
    { kind: 'title', text: 'Title & <text>', start: 0.2, end: 0.6 },
    { kind: 'caption', text: 'Spoken words', start: 0.4, end: 0.8 },
  ]
  const plan = { aspect: 'vertical', clips: [{ source: 1, start: 0, end: 1 }], overlays }
  ffmpeg('-i', 'wide.mov', '-vn', '-c:a', 'pcm_s16le', 'bed.wav')
  const { name } = await renderCut(folder, ['flat.mp4'], { ...plan, musicVolume: 0.2 }, signal, ['bed.wav'])
  assert.ok(peak(name, 0.1, 0.4) > 100, 'the silent video picked up the attached track')
  await assert.rejects(renderCut(folder, ['wide.mov'], { ...plan, musicVolume: 0.2 }, signal), { status: 400 })
  const visible = (at: number, y: number) => ffmpeg('-ss', String(at), '-i', name, '-frames:v', '1',
    '-vf', 'crop=900:160:90:' + y, '-pix_fmt', 'gray', '-f', 'rawvideo', '-').some(v => v > 200)
  assert.deepEqual([0.1, 0.5, 0.9].map(at => [visible(at, 280), visible(at, 1400)]),
    [[false, false], [true, true], [false, false]])
  assert.deepEqual(JSON.parse(readFileSync(join(folder, name.replace('.mp4', '.json')), 'utf8')).overlays, overlays)
  await assert.rejects(renderCut(folder, ['wide.mov'], { ...plan, overlays: [...overlays, overlays[0]] }, signal), { status: 400 })
})

for (const noise of [8, 24]) test(`high quality keeps more detail with and without titles at noise level ${noise}`, { skip }, async () => {
  ffmpeg('-f', 'lavfi', '-i', `testsrc2=s=1080x1080:r=30:d=1,noise=alls=${noise}:allf=t:all_seed=1,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', `detail-${noise}.mp4`)
  const base = { aspect: 'square', clips: [{ source: 1, start: 0, end: 1 }] }
  // Mean squared luma error over the lower part of the frame, which the title leaves clear.
  const lower = (file: string) => ffmpeg('-i', file, '-vf', 'crop=1080:600:0:480,format=gray', '-f', 'rawvideo', '-')
  const expected = lower(`detail-${noise}.mp4`)
  const error = (name: string) => {
    const actual = lower(name)
    assert.equal(actual.length, expected.length)
    return actual.reduce((sum, value, index) => sum + (value - expected[index]) ** 2, 0) / actual.length
  }
  const saved = (name: string) => JSON.parse(readFileSync(join(folder, name.replace('.mp4', '.json')), 'utf8')).quality
  for (const extra of [{}, { overlays: [{ kind: 'title', text: 'Sharp', start: 0, end: 1 }] }]) {
    const normal = await renderCut(folder, [`detail-${noise}.mp4`], { ...base, ...extra }, signal)
    const high = await renderCut(folder, [`detail-${noise}.mp4`], { ...base, ...extra, quality: 'high' }, signal)
    const [before, after] = [error(normal.name), error(high.name)]
    assert.ok(after < before * 0.8, `error ${after} is not clearly below ${before}`)
    assert.deepEqual([saved(normal.name), saved(high.name)], [undefined, 'high'])
    assert.match(high.videoCheck, /high quality/)
    const { video } = streams(high.name)
    assert.deepEqual([video.width, video.height, video.nb_frames, video.pix_fmt], [1080, 1080, '30', 'yuv420p'])
    assert.ok(video.level <= 40, `level ${video.level}`)
  }
  for (const quality of ['max', 'normal', true]) await assert.rejects(renderCut(folder, [`detail-${noise}.mp4`], { ...base, quality }, signal), { status: 400 })
})

test('ink graphics move over the picture under the captions, and sound cues land on time', { skip }, async () => {
  ffmpeg('-f', 'lavfi', '-i', 'color=lime:s=540x960:r=30:d=3', ...x264, 'green.mp4')
  ffmpeg('-f', 'lavfi', '-i', 'sine=600:d=0.2,volume=6', 'hit.wav')
  ffmpeg('-f', 'lavfi', '-i', 'sine=200:d=4', 'low.mp3')
  const graphics = [
    { kind: 'card', text: '<b>Hello</b>', start: 0.5, end: 1.2, y: 0.3, height: 0.2, enter: 'from-left', exit: 'to-right' },
    { kind: 'sketch', start: 0.5, end: 1.2, x: 0.5, y: 0.6, width: 0.8, height: 0.1, stroke: 40, color: 'red', enter: 'draw', strokes: [[[0, 0.5], [1, 0.5]]] },
    { kind: 'wipe', start: 1.4, end: 2, paper: 'blue' },
    { kind: 'page', start: 2.2, end: 3, paper: 'red', enter: 'none' },
  ]
  const sounds = [{ sound: 1, at: 0.5, volume: 1 }, { sound: 1, at: 1.7, volume: 0.5 }, { sound: 2, at: 1.7, from: 1, duration: 0.6, volume: 1, fadeOut: 0.2 }]
  const plan = { aspect: 'vertical', clips: [{ source: 1, start: 0, end: 3 }], graphics, sounds, overlays: [{ kind: 'caption', text: 'MMMMMM', start: 2.2, end: 3 }] }
  const result = await renderCut(folder, ['green.mp4'], plan, signal, ['hit.wav', 'low.mp3'])
  const { name } = result
  assert.match(result.audioCheck, /^Audio check: .*LUFS/)
  assert.equal(streams(name).video.nb_frames, '90')

  const green = [0, 255, 0]
  const at = (time: number, x: number, y: number) => pixel(name, time, x, y)
  near(at(0.4, 536, 1150), green)
  // The ink reaches the left end of the line before the right end.
  const inked = (time: number, x: number) => Math.max(...[1130, 1140, 1150, 1160].map(y => at(time, x, y)[0])) > 120
  assert.deepEqual([inked(0.63, 160), inked(0.63, 900), inked(1.1, 900)], [true, false, true])
  near(at(0.95, 140, 430), [243, 234, 214])
  near(at(1.3, 140, 430), green)
  for (const [x, y] of [[10, 10], [1060, 10], [536, 956], [10, 1900], [1060, 1900]]) near(at(1.7, x, y), [84, 132, 173])
  near(at(2.1, 536, 956), green)
  near(at(2.6, 536, 300), [207, 84, 67])
  const caption = ffmpeg('-ss', '2.6', '-i', name, '-frames:v', '1', '-vf', 'crop=600:100:240:1430', '-pix_fmt', 'gray', '-f', 'rawvideo', '-')
  assert.ok(caption.some(value => value > 230), 'the caption stays above the page')

  assert.ok(peak(name, 0, 0.45) < 50)
  assert.ok(peak(name, 0.52, 0.15) > 5000)
  assert.ok(peak(name, 0.8, 0.8) < 50)
  assert.ok(peak(name, 1.72, 0.15) > peak(name, 1.95, 0.1) && peak(name, 1.95, 0.1) > 1000, 'two layers play together, then one')
  assert.ok(peak(name, 2.4, 0.5) < 50)

  const edits = JSON.parse(readFileSync(join(folder, name.replace('.mp4', '.json')), 'utf8'))
  assert.equal(edits.audioCheck, result.audioCheck)
  assert.deepEqual(edits.sounds.map((sound: any) => [sound.file, sound.at, sound.from, sound.duration, sound.volume, sound.fadeOut]),
    [['hit.wav', 0.5, 0, 0.2, 1, 0], ['hit.wav', 1.7, 0, 0.2, 0.5, 0], ['low.mp3', 1.7, 1, 0.6, 1, 0.2]])
  // The saved settings are themselves a valid plan, which is what a revision sends back.
  const { graphics: saved } = edits
  const again = await renderCut(folder, ['green.mp4'], { ...plan, sounds: [], graphics: saved }, signal)
  assert.deepEqual(JSON.parse(readFileSync(join(folder, again.name.replace('.mp4', '.json')), 'utf8')).graphics, saved)
})

test('refuses graphics and sound cues it cannot honor', { skip }, async () => {
  writeFileSync(join(folder, 'fake.mp3'), 'not audio')
  const files = readdirSync(folder).sort()
  const base = { aspect: 'square', clips: [{ source: 1, start: 0, end: 1 }] }
  const refuse = (extra: object, code: number, message: RegExp) =>
    assert.rejects(renderCut(folder, ['flat.mp4'], { ...base, ...extra }, signal, ['hit.wav', 'fake.mp3']), status(code, message), JSON.stringify(extra).slice(0, 200))
  const mark = { kind: 'circle', start: 0, end: 0.5 }
  for (const change of [{ kind: 'html' }, { kind: 'toString' }, { kind: undefined }, { start: -1 }, { end: 0.1 }, { end: 2 }, { x: 1.5 }, { width: NaN }, { rotate: '9' },
    { color: '#fff' }, { paper: 'constructor' }, { enter: 'spin' }, { text: 'Hi' }, { script: 'alert(1)' }, { strokes: [[[0, 0], [1, 1]]] },
    { kind: 'card' }, { kind: 'card', text: 'x'.repeat(91) }, { kind: 'card', text: 'Hi', color: 'white', paper: 'white' }, { kind: 'wipe', enter: 'pop' },
    { kind: 'sketch' }, { kind: 'sketch', strokes: [[[0, 0]]] }, { kind: 'sketch', strokes: [[[0, 0], [2, 0]]] }]) {
    await refuse({ graphics: [{ ...mark, ...change }] }, 400, /^Graphic 1/)
  }
  await refuse({ graphics: Array(41).fill(mark) }, 400, /at most 40/)
  for (const change of [{ sound: 0 }, { sound: 3 }, { sound: 'hit.wav' }, { at: -1 }, { at: 1.5 }, { at: 1 }, { from: 5 }, { duration: 3 }, { volume: 2 }, { url: 'x' }]) {
    await refuse({ sounds: [{ sound: 1, at: 0, ...change }] }, 400, /^Sound cue 1/)
  }
  await refuse({ sounds: Array(61).fill({ sound: 1, at: 0 }) }, 400, /at most 60/)
  await refuse({ sounds: [{ sound: 2, at: 0 }] }, 422, /^Sound cue 1/)
  await refuse({ musicVolume: 0.2, musicSound: 3 }, 400, /^Music/)
  assert.deepEqual(readdirSync(folder).sort(), files)
})
