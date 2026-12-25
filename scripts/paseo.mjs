import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { openSync } from 'node:fs'
import { mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export const root = join(homedir(), '.local/share/glyph-os/paseo')
const service = join(root, 'service')
const binding = join(root, 'connection.json')
const config = join(service, 'config.json')
const pidFile = join(service, 'paseo.pid')
const packages = join(root, 'node_modules/@getpaseo')

const bindingText = (port, password) => JSON.stringify({port, password})
const configText = port => JSON.stringify({
  version: 1, features: {dictation: {enabled: false}, voiceMode: {enabled: false}},
  daemon: {listen: '127.0.0.1:' + port, relay: {enabled: false}, tools: {enabled: false}}
})

// The kernel drops this lock when its last holder dies, including by SIGKILL. Never delete the file:
// a waiter could then lock a different one. lockf locks the open file it inherits, so the lock outlives it.
export function lock(wait) {
  const fd = openSync(join(root, 'launcher.lock'), 'a', 0o600)
  const helper = spawn('/usr/bin/lockf', ['-s', ...(wait ? [] : ['-t', '0']), '3'], {stdio: ['ignore', 'ignore', 'ignore', fd]})
  const held = once(helper, 'exit').then(([code, signal]) => {
    if (code === 0) return true
    if (code === 75 || signal) return false // EX_TEMPFAIL: held elsewhere.
    throw Error('Could not lock the Paseo folder.')
  })
  return {fd, helper, held}
}

async function command(pid) {
  return new Promise((resolve, reject) => execFile('/bin/ps', ['-ww', '-o', 'command=', '-p', String(pid)], (error, out) => {
    if (error && error.code !== 1) reject(error)
    else resolve(out)
  }))
}

// The daemon runs in its own process group and can briefly outlive the launcher and supervisor.
// Checks the command too, because a dead service's process ID may belong to something else by now.
export async function livePid() {
  for (const path of [pidFile, join(service, 'worker-owner-endpoint.json')]) {
    let pid
    for (let tries = 0; ; tries++) {
      const text = await readFile(path, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return ''
        throw error
      })
      if (!text) break
      try { pid = JSON.parse(text).pid } catch {}
      if (Number.isInteger(pid) && pid > 0) break
      if (tries === 10) throw Error(`Cannot read ${path}. Nothing was changed.`)
      await sleep(50)
    }
    if (pid && /^Paseo (Supervisor|Daemon)|@getpaseo\/server/.test(await command(pid))) return pid
  }
}

async function retire(path, ours) {
  const text = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return
    throw error
  })
  if (text === undefined) return
  let known = false
  try { known = ours(JSON.parse(text)) === text } catch {}
  if (known) return unlink(path)
  const saved = `${path}.saved-${Date.now()}-${randomBytes(3).toString('hex')}`
  await rename(path, saved)
  console.error(`Kept an unrecognized Paseo file as ${saved}`)
}

// Call only while holding the lock, once no service process is left.
export async function clear() {
  await retire(binding, ({port, password}) => /^[0-9a-f]{64}$/.test(password) ? bindingText(port, password) : '')
  await retire(config, ({daemon}) => configText(Number(daemon.listen.split(':')[1])))
  // Paseo trusts any live process with this ID, even an unrelated one.
  await rm(pidFile, {force: true})
}

async function main() {
  process.umask(0o077)
  let stopping = false
  let child
  function stop() {
    stopping = true
    child?.kill('SIGTERM')
  }
  for (const signal of ['SIGTERM', 'SIGINT', 'disconnect']) process.on(signal, stop)
  if (process.send && !process.connected) return

  await mkdir(service, {recursive: true})
  const {fd, helper, held} = lock(true)
  child = helper
  const notice = setTimeout(() => console.error('Waiting for the previous Paseo service to stop.'), 5_000)
  try {
    if (!await held) {
      if (!stopping) throw Error('Could not lock the Paseo folder.')
      return
    }
    child = undefined
    while (!stopping && await livePid()) await sleep(250)
  } finally {
    clearTimeout(notice)
  }
  if (stopping) return

  for (const name of ['client', 'server']) {
    const pkg = await readFile(join(packages, name, 'package.json'), 'utf8').catch(() => '{}')
    if (JSON.parse(pkg).version !== '0.22.4') throw Error('Install Paseo 0.22.4 first. See README.')
  }
  await clear()
  const socket = createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const {port} = socket.address()
  socket.close()
  const password = randomBytes(32).toString('hex')
  const { HOME, TMPDIR, USER, SHELL, LANG } = process.env
  // Finder omits both the user CLI directory and Homebrew.
  const PATH = [join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':')
  try {
    await writeFile(config, configText(port), {flag: 'wx'})
    await writeFile(binding, bindingText(port, password), {flag: 'wx'})
    if (stopping) return
    child = spawn(process.execPath, [join(packages, 'server/dist/scripts/supervisor-entrypoint.js')], {
      // The supervisor shares the lock, so losing only this launcher cannot expose a running service.
      cwd: service, stdio: ['inherit', 'inherit', 'inherit', fd],
      env: { PATH, HOME, TMPDIR, USER, SHELL, LANG, PASEO_HOME: service, PASEO_PASSWORD: password, PASEO_RELAY_ENABLED: 'false' }
    })
    const [code] = await once(child, 'exit')
    process.exitCode = code ?? 1
  } finally {
    await clear()
  }
}

if (import.meta.main) {
  try {
    await main()
  } finally {
    if (process.connected) process.disconnect()
  }
}
