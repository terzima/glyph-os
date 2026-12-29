import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

console.log('Optional Remotion renderer uses separate terms. Check eligibility before use at https://www.remotion.dev/license')
const root = join(homedir(), '.local/share/glyph-os')
const target = join(root, 'remotion')
mkdirSync(root, { recursive: true, mode: 0o700 })
const stage = mkdtempSync(join(root, '.caption-'))
try {
  for (const file of ['package.json','package-lock.json','composition.jsx','render.mjs']) {
    copyFileSync(new URL('./remotion/' + file, import.meta.url), join(stage,file))
  }
  execFileSync('npm',['ci','--ignore-scripts','--prefer-offline','--no-audit','--no-fund'],{cwd:stage,stdio:'inherit'})
  execFileSync(process.execPath,['--input-type=module','-e',"await import('@remotion/renderer');await import('@remotion/bundler')"],{cwd:stage})
  const previous = stage + '-previous'
  if (existsSync(target)) renameSync(target, previous)
  try { renameSync(stage, target) } catch (error) {
    if (existsSync(previous)) renameSync(previous, target)
    throw error
  }
  if (existsSync(previous)) console.log('Previous install preserved at', previous)
  console.log('Installed the local caption renderer in',target)
} finally { rmSync(stage,{recursive:true,force:true}) }
