import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { FileError } from './files.ts'
import { timedWords, NoSpeech, SpeechError } from './transcribe.ts'

const browser = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const renderer = () => join(homedir(), '.local/share/glyph-os/remotion/render.mjs')
export function captionsAvailable() {
  try {
    accessSync(browser, constants.X_OK)
    accessSync(renderer(), constants.R_OK)
    return true
  } catch { return false }
}

type Word = {start:number; end:number; text:string}
type Clip = {file:string; start:number; end:number; frames:number}
type State = {title?:string; words?:string[]; active?:number}

export function captionFrames(clips: Clip[], byFile: Map<string,Word[]>, titles: Word[], fps:number) {
  const events = new Map<number, State>()
  let offset = 0
  let count = 0
  for (const clip of clips) {
    const frame = (seconds:number) => offset + Math.round(Math.min(clip.frames, Math.max(0,(seconds-clip.start)*fps)))
    const words = (byFile.get(clip.file) ?? [])
      .filter(w=>w.text.trim() && w.start<clip.end && (w.end>clip.start || w.start===clip.start))
      .map(w=>({text:w.text.trim(),start:frame(w.start),end:frame(w.end)}))
      .filter(w=>w.start<offset+clip.frames)
    for (let i=0; i<words.length;) {
      const group = [words[i++]!]
      while (i<words.length && group.length<5) {
        const last = group.at(-1)!, next = words[i]!
        if (next.start-last.end>fps*0.45 || /[.!?؟]$/u.test(last.text) ||
            [...group,next].map(w=>w.text).join(' ').length>30) break
        group.push(next)
        i++
      }
      const phrase = group.map(w=>w.text)
      for (const [active,w] of group.entries()) {
        if (++count>2400) throw new FileError(422,'Use a shorter edit for highlighted captions.')
        events.set(w.start,{words:phrase,active})
        const next = group[active+1]
        const end = Math.min(Math.max(w.start+1,w.end), (next ?? words[i])?.start ?? Infinity)
        if (end>w.start) events.set(end,next ? {words:phrase,active:-1} : {})
      }
    }
    offset += clip.frames
  }
  if (!count) throw new FileError(422,'No timed speech in the selected ranges. Choose a speaking clip or use plain captions.')
  const times = new Set([0,...events.keys()])
  for (const t of titles) {
    times.add(Math.round(t.start*fps))
    times.add(Math.round(t.end*fps))
  }
  // A clear event at the exclusive end can add an extra frame to the FFmpeg output.
  const frames = [...times].filter(frame=>frame<offset).sort((a,b)=>a-b)
  let current: State = {}
  const states = frames.map(frame=>{
    current = events.get(frame) ?? current
    const title = titles.find(t=>frame>=Math.round(t.start*fps) && frame<Math.round(t.end*fps))
    return title ? {...current,title:title.text} : current
  })
  return {frames,states}
}

export async function wordOverlays(folder:string, work:string, clips:Clip[], titles:Word[],
  width:number, height:number, fps:number, signal:AbortSignal) {
  if (!captionsAvailable()) throw new FileError(503,'Highlighted captions require the Remotion setup and Google Chrome on the Mac.')
  const byFile = new Map<string,Word[]>()
  for (const {file} of clips) {
    if (byFile.has(file)) continue
    try { byFile.set(file,await timedWords(folder,file,signal)) }
    catch (e) {
      if (e instanceof NoSpeech) { byFile.set(file,[]); continue }
      if (e instanceof SpeechError) throw new FileError(e.status,e.message)
      throw e
    }
  }
  const {frames,states} = captionFrames(clips,byFile,titles,fps)
  await writeFile(join(work,'input.json'),JSON.stringify({width,height,fps,states}),{mode:0o600})
  signal.throwIfAborted()
  const failed = new FileError(422,'Remotion could not render highlighted captions. Check Chrome and the local caption setup.')
  await new Promise<void>((resolve,reject)=>{
    const child = spawn(process.execPath,[renderer()],{cwd:work,detached:true,stdio:'ignore',
      env:{HOME:homedir(),PATH:'/usr/bin:/bin:/opt/homebrew/bin',GLYPH_BROWSER:browser}})
    let fallback: NodeJS.Timeout | undefined
    const stop = () => {
      // Give Remotion time to close Chrome, which runs in its own process group.
      if (!child.kill('SIGTERM')) return
      fallback = setTimeout(() => {
        try { if (child.pid) process.kill(-child.pid,'SIGKILL') } catch { /* already exited */ }
      }, 3000).unref()
    }
    signal.addEventListener('abort',stop,{once:true})
    child.on('error',()=>reject(failed))
    child.on('close',code=>{
      clearTimeout(fallback)
      signal.removeEventListener('abort',stop)
      if (signal.aborted) reject(signal.reason)
      else if (code !== 0) reject(failed)
      else resolve()
    })
  })
  const list = frames.map((frame,i)=>'file text-'+i+'.png\noption framerate '+fps+'\n'+
    (i+1<frames.length ? 'duration '+((frames[i+1]!-frame)/fps).toFixed(6)+'\n' : '')).join('')
  const path = join(work,'text.txt')
  await writeFile(path,list)
  return path
}
