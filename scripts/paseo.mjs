import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

process.umask(0o077)
let stopping = false
let child
function stop() {
  stopping = true
  child?.kill('SIGTERM')
}
for (const signal of ['SIGTERM', 'SIGINT', 'disconnect']) process.on(signal, stop)
const root = join(homedir(), '.local/share/glyph-os/paseo')
const service = join(root, 'service')
const binding = join(root, 'connection.json')
const packages = join(root, 'node_modules/@getpaseo')
for (const name of ['client', 'server']) {
  const pkg = await readFile(join(packages, name, 'package.json'), 'utf8').catch(() => '{}')
  if (JSON.parse(pkg).version !== '0.22.4') throw Error('Install Paseo 0.22.4 first. See README.')
}

await mkdir(service, {recursive: true})
const socket = createServer()
socket.listen(0, '127.0.0.1')
await once(socket, 'listening')
const {port} = socket.address()
socket.close()
const password = randomBytes(32).toString('hex')
const config = join(service, 'config.json')
const options = {
  version: 1, features: {dictation: {enabled: false}, voiceMode: {enabled: false}},
  daemon: {listen: '127.0.0.1:' + port, relay: {enabled: false}, tools: {enabled: false}}
}
const { HOME, TMPDIR, USER, SHELL, LANG } = process.env
// Finder omits both the user CLI directory and Homebrew.
const PATH = [join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':')
await writeFile(binding, JSON.stringify({port, password}), {flag: 'wx'})
try {
  await writeFile(config, JSON.stringify(options), {flag: 'wx'})
  try {
    child = spawn(process.execPath, [join(packages, 'server/dist/scripts/supervisor-entrypoint.js')], {
      cwd: service, stdio: 'inherit',
      env: { PATH, HOME, TMPDIR, USER, SHELL, LANG, PASEO_HOME: service, PASEO_PASSWORD: password, PASEO_RELAY_ENABLED: 'false' }
    })
    if (stopping || (process.send && !process.connected)) stop()
    const [code] = await once(child, 'exit')
    process.exitCode = code ?? 1
    if (process.connected) process.disconnect()
  } finally {
    await unlink(config)
  }
} finally {
  await unlink(binding)
}
