import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { startServe } from './serve.ts'

const secret = () => randomBytes(32).toString('base64url')

export class Phones {
  private server?: ReturnType<typeof createServer>
  private service?: Awaited<ReturnType<typeof startServe>>
  private invitation?: { code: string; expires: number }
  private sessions = new Set<string>()

  status() {
    return { enabled: !!this.service, paired: this.sessions.size }
  }

  async invite(serve: typeof startServe, handler: RequestListener) {
    if (!this.service) {
      if (this.server) throw Error('Already starting')
      const server = createServer(handler)
      this.server = server
      const closed = () => { if (this.server === server) this.stop() }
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
    const code = secret()
    const expires = Date.now() + 120_000
    this.invitation = { code, expires }
    return { ...this.status(), link: this.service.origin + '/#pair=' + code, expires }
  }

  accepts(host?: string, from?: string) {
    return !!this.service && 'https://' + host === this.service.origin && (!from || from === this.service.origin)
  }

  exchange(code: unknown) {
    if (!this.invitation || this.invitation.expires <= Date.now() || this.invitation.code !== code) return null
    this.invitation = undefined
    const token = secret()
    this.sessions.add('Bearer ' + token)
    return token
  }

  authorized(header?: string) {
    return !!header && this.sessions.has(header)
  }

  forget(header: string) {
    this.sessions.delete(header)
  }

  stop() {
    this.invitation = undefined
    this.sessions.clear()
    const server = this.server
    this.server = undefined
    server?.close()
    server?.closeAllConnections()
    this.service?.stop()
    this.service = undefined
  }
}
