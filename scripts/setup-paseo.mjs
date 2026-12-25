import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

process.umask(0o077)
const root = join(homedir(), '.local/share/glyph-os/paseo')
mkdirSync(root, { recursive: true })
if (existsSync(join(root, 'connection.json'))) throw Error('Stop the local Paseo service before setup.')
execFileSync('npm', ['install', '--prefix', root, '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact',
  '@getpaseo/client@0.22.4', '@getpaseo/server@0.22.4'], { stdio: 'inherit' })
writeFileSync(join(root, 'managed'), '0.22.4\n')
console.log('Paseo installed. Restart the Glyph host, then choose Paseo in Model & usage.')
