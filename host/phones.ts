import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { rmSync } from 'node:fs'
import { createServer, type RequestListener, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { loadRemembered, saveRemembered, type Remembered } from './phone-store.ts'
import type { startServe } from './serve.ts'

type Serve = typeof startServe
type Session = Remembered & {
  remembered: boolean
  /** Revoked, but the saved record could not be updated yet. Never authorized. */
  blocked: boolean
  seen?: number
  open: Set<ServerResponse>
}

export class PhoneError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const secret = () => randomBytes(32).toString('base64url')
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex')
const RETRY_MS = [2000, 5000, 15_000, 30_000, 60_000]

/** The name comes from the device, so it must not be able to disguise the owner's list. */
const nameOf = (value: unknown) => typeof value === 'string'
  ? Array.from(value.replace(/[\p{C}\p{Z}]+/gu, ' ').trim()).slice(0, 40).join('').trim() : ''

export class Phones {
  private server?: ReturnType<typeof createServer>
  private service?: Awaited<ReturnType<Serve>>
  private starting?: Promise<void>
  private invitation?: { code: string; expires: number; remember: boolean }
  private sessions = new Map<string, Session>()
  private path?: string
  private unreadable = false
  private generation = 0

  /** Without a directory every session is temporary. */
  constructor(directory?: string) {
    if (!directory) return
    this.path = join(directory, 'phones.json')
    try {
      for (const device of loadRemembered(this.path)) {
        this.sessions.set(device.hash, { ...device, remembered: true, blocked: false, open: new Set() })
      }
    } catch {
      this.unreadable = true
    }
  }

  status() {
    const sessions = [...this.sessions.values()]
    return {
      enabled: !!this.service,
      paired: sessions.filter(session => !session.blocked).length,
      unreadable: this.unreadable,
      devices: sessions.map(({ id, name, paired, seen, remembered, blocked }) => ({ id, name, paired, seen, remembered, blocked })),
    }
  }

  /** The owner's requests from the Mac. An empty body keeps the original meaning of each method. */
  async manage(method: string | undefined, text: string, serve: Serve, handler: RequestListener) {
    let body: { remember?: unknown; resume?: unknown; id?: unknown } | undefined
    try { body = text ? JSON.parse(text) : undefined } catch { throw new PhoneError(400, 'Invalid JSON') }
    if (text && (!body || typeof body !== 'object')) throw new PhoneError(400, 'Invalid request')
    if (method === 'POST') {
      if (body?.resume !== true) return this.invite(serve, handler, body?.remember === true)
      if (!this.hasRemembered()) throw new PhoneError(409, 'There are no remembered devices.')
      await this.start(serve, handler)
    } else if (method === 'DELETE') {
      // Only an empty body revokes everything, so a malformed request cannot.
      if (!body) this.revokeAll()
      else if (typeof body.id === 'string') this.revoke(body.id)
      else throw new PhoneError(400, 'Choose a device.')
    } else if (method !== 'GET') throw new PhoneError(405, 'Method not allowed')
    return this.status()
  }

  async invite(serve: Serve, handler: RequestListener, remember = false) {
    if (remember && (!this.path || this.unreadable)) {
      throw new PhoneError(409, 'Saved devices can’t be read. Turn off and revoke all first.')
    }
    await this.start(serve, handler)
    if (!this.service) throw Error('Stopped')
    const code = secret()
    const expires = Date.now() + 120_000
    this.invitation = { code, expires, remember }
    return { ...this.status(), link: this.service.origin + '/#pair=' + code, expires, remember }
  }

  /** Called when the host opens. Does nothing unless the owner has remembered a device. */
  async resume(serve: Serve, handler: RequestListener, waits = RETRY_MS) {
    const generation = this.generation
    for (let attempt = 0; this.generation === generation && this.hasRemembered(); attempt++) {
      try {
        return await this.start(serve, handler)
      } catch (error) {
        if (this.generation !== generation) return
        if (!waits.length) throw error
        // Tailscale may still be starting, or releasing the previous host's port.
        await sleep(waits[Math.min(attempt, waits.length - 1)], undefined, { ref: false })
      }
    }
  }

  get ready() { return !!this.service }

  accepts(host?: string, from?: string) {
    return !!this.service && 'https://' + host === this.service.origin && (!from || from === this.service.origin)
  }

  /** `device` is the name a native app gives itself. Without one the session is always temporary. */
  exchange(code: unknown, device?: unknown) {
    if (!this.invitation || this.invitation.expires <= Date.now() || this.invitation.code !== code) return null
    const token = secret()
    const hash = hashOf(token)
    const name = nameOf(device)
    const remembered = this.invitation.remember && !!name
    this.sessions.set(hash, {
      id: randomUUID(), hash, name: name || 'Temporary session', paired: Date.now(), remembered, blocked: false, open: new Set(),
    })
    if (remembered) {
      try {
        this.persist()
      } catch (error) {
        this.sessions.delete(hash)
        throw error
      }
    }
    this.invitation = undefined
    return token
  }

  authorized(header?: string) {
    const session = this.find(header)
    if (!this.service || !session || session.blocked) return false
    session.seen = Date.now()
    return true
  }

  /** Lets revocation cut off a request that is still running, such as an upload. */
  track(header: string, response: ServerResponse) {
    const open = this.find(header)?.open
    if (!open) return
    open.add(response)
    response.once('close', () => open.delete(response))
  }

  forget(header: string) {
    const session = this.find(header)
    if (session) this.end([session])
  }

  revoke(id: string) {
    const session = [...this.sessions.values()].find(session => session.id === id)
    if (session) this.end([session])
  }

  revokeAll() {
    this.stop()
    // Always clears the file, which is also how the owner recovers from an unreadable one.
    this.end([...this.sessions.values()], !!this.path)
  }

  /** Ends access and temporary sessions. Remembered devices stay saved for the next start. */
  stop() {
    this.generation++
    this.close()
  }

  private find(header?: string) {
    const token = /^Bearer ([\w-]{43})$/.exec(header ?? '')?.[1]
    return token ? this.sessions.get(hashOf(token)) : undefined
  }

  private hasRemembered() {
    return [...this.sessions.values()].some(session => session.remembered && !session.blocked)
  }

  private start(serve: Serve, handler: RequestListener) {
    if (this.service) return Promise.resolve()
    if (this.starting) return this.starting
    const starting = this.open(serve, handler).finally(() => {
      if (this.starting === starting) this.starting = undefined
    })
    this.starting = starting
    return starting
  }

  private async open(serve: Serve, handler: RequestListener) {
    const server = createServer({ requestTimeout: 0, headersTimeout: 60000 }, handler)
    this.server = server
    const closed = () => {
      if (this.server !== server) return
      const restart = this.service && this.hasRemembered()
      this.close()
      if (!restart) return
      const generation = this.generation
      setTimeout(() => {
        if (generation !== this.generation || this.service) return
        void this.resume(serve, handler).catch(() => console.error('Could not restore private access.'))
      }, RETRY_MS[0]).unref()
    }
    try {
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const service = await serve((server.address() as AddressInfo).port, closed)
      if (this.server !== server) {
        service.stop()
        throw Error('Stopped')
      }
      this.service = service
    } catch (error) {
      closed()
      throw error
    }
  }

  private close() {
    this.invitation = undefined
    this.starting = undefined
    for (const [hash, session] of this.sessions) if (!session.remembered) this.sessions.delete(hash)
    const server = this.server
    this.server = undefined
    server?.close()
    server?.closeAllConnections()
    this.service?.stop()
    this.service = undefined
  }

  private end(sessions: Session[], save = sessions.some(session => session.remembered)) {
    // Access ends before anything that can fail.
    for (const session of sessions) {
      session.blocked = true
      if (!session.remembered) this.sessions.delete(session.hash)
      for (const response of session.open) response.destroy()
    }
    if (!save) return
    try {
      this.persist()
    } catch {
      // Losing every saved device is safer than a revoked one returning after a restart.
      try { rmSync(this.path!, { force: true }) } catch { /* The error below asks the owner to retry. */ }
      throw new PhoneError(500, 'Access is blocked now, but the change could not be saved. Try again before quitting Glyph.')
    }
  }

  private persist() {
    const sessions = [...this.sessions.values()]
    saveRemembered(this.path!, sessions.filter(session => session.remembered && !session.blocked)
      .map(({ id, hash, name, paired }) => ({ id, hash, name, paired })))
    this.unreadable = false
    for (const session of sessions) if (session.blocked) this.sessions.delete(session.hash)
  }
}
