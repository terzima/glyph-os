// The CLI has its own process group for cancellation. IPC closes if the writer dies.
import { rmSync } from 'node:fs'
import { basename } from 'node:path'
const folder = process.cwd()
const group = Number(process.argv[2])
if (!process.send || !Number.isSafeInteger(group) || group <= 1) process.exit(1)
process.on('disconnect', () => {
  try { process.kill(-group, 'SIGKILL') } catch { /* Already exited. */ }
  if (/^glyph-cli-[a-zA-Z0-9]{6}$/.test(basename(folder))) rmSync(folder, { recursive: true, force: true })
})
process.send('ready')
