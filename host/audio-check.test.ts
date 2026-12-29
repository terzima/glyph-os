import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkJoins } from './audio-check.ts'

test('a word crossing a removed range is flagged once on the output timeline, continuous splits are safe', () => {
  const words = new Map([['A.mov', [{start: 3, end: 4}]]])
  const a = {file:'A.mov', start:2, end:3.5, frames:45}
  const b = {file:'A.mov', start:3.7, end:5, frames:39}
  assert.equal(checkJoins([a,b],30,words), 'Possible cut words at 1.50 s.')
  assert.match(checkJoins([a,{...b,start:a.end}],30,words), /^No cuts/)
  assert.match(checkJoins([a],30,new Map()), /unavailable/)
})
