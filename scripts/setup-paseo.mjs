import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { clear, livePid, lock, root } from './paseo.mjs'

process.umask(0o077)
mkdirSync(root, { recursive: true })
// Held until this process exits, so a host started meanwhile waits for the install.
if (!await lock(false).held || await livePid()) throw Error('Stop the local Paseo service before setup.')
await clear()
execFileSync('npm', ['install', '--prefix', root, '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact',
  '@getpaseo/client@0.22.4', '@getpaseo/server@0.22.4'], { stdio: 'inherit' })
writeFileSync(join(root, 'managed'), '0.22.4\n')
console.log('Paseo installed. Restart the Glyph host, then choose Paseo in Model & usage.')
