import { execFile, spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, promisify } from 'node:util'

const HTTPS_PORT = 9443 // Funnel only accepts 443, 8443 and 10000.
const START_MS = 15_000
const POLL_MS = 200

type Config = {
  TCP?: Record<string, object>
  Web?: Record<string, { Handlers?: object }>
  AllowFunnel?: Record<string, boolean>
  Foreground?: Record<string, Config>
}

function executable() {
  const file = [
    join(homedir(), '.local/bin/tailscale'), '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  ].find(path => {
    try {
      accessSync(path, constants.X_OK)
      return true
    } catch {
      return false
    }
  })
  if (!file) throw new Error('Tailscale is not installed')
  return file
}

// Without TAILSCALE_BE_CLI the Mac app's binary may open the app instead.
const environment = () => ({
  HOME: homedir(), PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', TAILSCALE_BE_CLI: '1',
})

const claims = (config: Config) => config.TCP?.[HTTPS_PORT] !== undefined
  || [config.Web, config.AllowFunnel].some(hosts => Object.keys(hosts ?? {}).some(host => host.endsWith(`:${HTTPS_PORT}`)))

function answers(host: string, signal: AbortSignal) {
  return new Promise<boolean>((resolve, reject) => {
    const socket = connect({ host, port: HTTPS_PORT, signal })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', (error: NodeJS.ErrnoException) => error.code === 'ECONNREFUSED' ? resolve(false) : reject(error))
  })
}

// Shares a loopback listener with the tailnet for as long as this process keeps the foreground CLI alive.
// onExit reports a loss after startup. It is not called for stop() or a rejected start.
export async function startServe(port: number, onExit: () => void): Promise<{ origin: string; stop: () => void }> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid loopback port')
  const file = executable()
  const startup = new AbortController()
  const { signal } = startup
  const timer = setTimeout(() => startup.abort(new Error('Tailscale did not respond in time')), START_MS)
  const read = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(file, args, { env: environment(), signal, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 })
    return JSON.parse(stdout)
  }
  // Null when nothing was ever served. Foreground sessions sit beside the saved configuration.
  const configs = async () => {
    const saved: Config = await read('serve', 'status', '--json') ?? {}
    return [saved, ...Object.values(saved.Foreground ?? {})].filter(claims)
  }
  let stop = () => {}
  let ready = false
  try {
    const status = await read('status', '--json', '--peers=false')
    if (status?.BackendState !== 'Running') throw new Error('Tailscale is not running')
    const dns = String(status.Self?.DNSName ?? '').replace(/\.$/, '')
    // Without a certificate name, serve would ask the owner to change tailnet settings.
    if (!/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(dns) || !status.CertDomains?.includes(dns)) {
      throw new Error('Tailscale has no trusted HTTPS name for this Mac')
    }
    const address = status.Self.TailscaleIPs?.[0]
    if (!address) throw new Error('Tailscale has no address for this Mac')
    if ((await configs()).length || await answers(address, signal)) {
      throw new Error(`Port ${HTTPS_PORT} is already in use on this Mac`)
    }

    const target = `http://127.0.0.1:${port}`
    signal.throwIfAborted()
    const child = spawn(file, ['serve', `--https=${HTTPS_PORT}`, target], { env: environment(), detached: true, stdio: 'ignore' })
    let ended = false
    const kill = () => {
      // Tailscale drops a foreground mapping when its CLI disconnects, however it ends.
      try {
        if (child.pid && !ended) process.kill(-child.pid, 'SIGKILL')
      } catch {
        // The group has already exited.
      }
    }
    stop = () => { ready = false; kill() }
    // Ends the mapping if this process dies without calling stop.
    const guard = child.pid ? spawn(process.execPath, [fileURLToPath(new URL('./guard.ts', import.meta.url)), String(child.pid)],
      { env: environment(), detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }) : undefined
    let guarded = false
    guard?.once('message', () => { guarded = true })
    guard?.on('error', kill)
    guard?.on('exit', kill)
    const exited = () => {
      if (ended) return
      kill()
      ended = true
      guard?.kill()
      startup.abort(new Error('Tailscale Serve stopped before it was ready'))
      if (ready) onExit()
    }
    child.on('error', exited)
    child.on('exit', exited)

    const expected: Config = { TCP: { [HTTPS_PORT]: { HTTPS: true } }, Web: { [`${dns}:${HTTPS_PORT}`]: { Handlers: { '/': { Proxy: target } } } } }
    for (;;) {
      const found = await configs()
      signal.throwIfAborted()
      // A foreground session holds only its own mapping, so anything extra is not ours.
      if (found.length && (found.length > 1 || !isDeepStrictEqual(found[0], expected))) {
        throw new Error('Tailscale Serve did not create the expected private mapping')
      }
      if (found.length && guarded) break
      await sleep(POLL_MS, undefined, { signal })
    }
    ready = true
    return { origin: `https://${dns}:${HTTPS_PORT}`, stop }
  } catch (error) {
    stop()
    throw signal.aborted ? signal.reason : error
  } finally {
    clearTimeout(timer)
  }
}
