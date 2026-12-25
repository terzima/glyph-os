import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { captionFrames, captionsAvailable } from './captions.ts'
import { renderCut } from './cut.ts'

test('word highlights follow trimmed and repeated clips, including title changes and silence', () => {
  const clip = {file:'a',start:5,end:6,frames:30}
  const words = [{text:'before',start:2,end:3},{text:'one',start:4.9,end:5.4},{text:'two',start:5.5,end:5.9}]
  const {frames,states} = captionFrames([clip,clip],new Map([['a',words]]),[{text:'Hook',start:0,end:0.2}],30)
  assert.deepEqual(frames,[0,6,12,15,27,30,42,45,57])
  assert.deepEqual(states[0],{words:['one','two'],active:0,title:'Hook'})
  assert.deepEqual(states[1],states[5])
  assert.equal(states[2]?.active,-1)
  assert.equal(states[3]?.active,1)
  assert.deepEqual(states[4],{})
  const last = captionFrames([clip],new Map([['a',[{start:5,end:6,text:'Last'}]]]),[],30)
  assert.deepEqual(last.frames,[0])
  assert.throws(()=>captionFrames([clip],new Map(),[],30),/No timed speech/)
})

test('Remotion moves the yellow highlight on the decoded draft and clears it after speech', {skip:!captionsAvailable(),timeout:60000},async t=>{
  const folder=mkdtempSync(join(tmpdir(),'glyph highlighted-'))
  const env = {...process.env}
  t.after(()=>{
    for (const key of ['GLYPH_WHISPER_MODEL','GLYPH_WHISPER_PYTHON','GLYPH_WHISPER_WORDS']) {
      if (env[key]) process.env[key]=env[key]
      else delete process.env[key]
    }
    rmSync(folder,{recursive:true,force:true})
  })
  const model = join(folder,'model')
  mkdirSync(model)
  for (const name of ['model.bin','config.json','tokenizer.json']) writeFileSync(join(model,name),'')
  process.env.GLYPH_WHISPER_MODEL=model
  process.env.GLYPH_WHISPER_WORDS=join(folder,'words')
  process.env.GLYPH_WHISPER_PYTHON=join(folder,'recognizer')
  const segments=[[0,1,'First Next',[[0,0.5,'First'],[0.5,1,' Next']]]]
  writeFileSync(process.env.GLYPH_WHISPER_PYTHON,`#!/bin/sh\necho '${JSON.stringify({segments})}'\n`,{mode:0o700})
  const ffmpeg=(...args:string[])=>execFileSync('ffmpeg',['-v','error',...args],{cwd:folder})
  ffmpeg('-f','lavfi','-i','color=white:s=160x240:r=30:d=1.5','-c:v','libx264','clip.mp4')
  const plan={aspect:'vertical',captionStyle:'yellow-word',clips:[{source:1,start:0,end:1.5}],overlays:[{kind:'title',start:0,end:0.8,text:'A test hook'}]}
  const signal = new AbortController().signal
  await assert.rejects(renderCut(folder,['clip.mp4'],{...plan,overlays:[{kind:'caption',text:'duplicate',start:0,end:1}]},signal),/plain captions/)
  const {name}=await renderCut(folder,['clip.mp4'],plan,new AbortController().signal)
  const check=(at:string,crop='crop=720:200:180:1340')=>{
    const rgb=ffmpeg('-ss',at,'-i',name,'-frames:v','1','-vf',crop,'-f','rawvideo','-pix_fmt','rgb24','-')
    let dark=0, left=0, right=0
    for(let i=0;i<rgb.length;i+=3){
      if(rgb[i]<75 && rgb[i+1]<75) dark++
      if(rgb[i]>190 && rgb[i+1]>145 && rgb[i+2]<115) {
        if (i/3%720<360) left++
        else right++
      }
    }
    return {dark,left,right}
  }
  const first=check('0.2'), next=check('0.7')
  assert.ok(first.dark>5000 && next.dark>5000 && first.left>500 && next.right>500,JSON.stringify({first,next}))
  assert.ok(first.right<100 && next.left<100)
  assert.equal(check('1.3').dark,0)
  const hook = (at:string) => check(at,'crop=720:200:180:264').dark
  assert.ok(hook('0.2')>5000)
  assert.equal(hook('0.9'),0)
  assert.equal(JSON.parse(readFileSync(join(folder,name.replace('.mp4','.json')),'utf8')).captionStyle,'yellow-word')
})
