import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { Server, createMcpHandler } from '@modelcontextprotocol/server'
import { toNodeHandler } from '@modelcontextprotocol/node'
import { FileError } from './files.ts'

type Serve = (req: IncomingMessage, res: ServerResponse) => void
/** What this turn offers. A session endpoint serves it instead of url when the agent outlives the turn. */
export type TurnTools = {
  serve: Serve
  /** Names, targets and arguments. An agent created with other tools must not continue. */
  key: string
  descriptions: Record<string, string>
  /** This turn returned content that a later turn could pass to a specialist. */
  sealed(): boolean
}
export type Connection = { url: string; names: string[]; tools?: TurnTools }
type Entry = { id: string; label: string; example: unknown; specialists?: unknown }
type Args = Record<string, unknown>

function schema(id: string) {
  const text = {type:'string'}
  const indexes = {type:'array', items:{type:'integer', minimum:1}}
  const shape = <T extends object>(properties: T, required = Object.keys(properties)) =>
    ({type:'object' as const, properties, required, additionalProperties:false})
  if (id === 'memory/propose') return shape({text, scope:{type:'string',enum:['agent','project','workspace']}, review:{type:'boolean'}}, ['text'])
  if (id === 'project/save') return shape({name:text, text})
  if (id === 'delegate') return shape({tasks:{type:'array',items:shape({agent:text,brief:text})}})
  if (id === 'project/review') return shape({detail:{type:'string',enum:['title','captions']},draft:{type:'string',description:'Exact listed draft filename. Omit for latest.'},
    times:{type:'array',minItems:1,maxItems:3,items:{type:'number',minimum:0}}},[])
  if (id === 'project/render') return shape({plan:{type:'object',properties:{targetLufs:{type:'number',minimum:-24,maximum:-14},quality:{type:'string',enum:['high']},aspect:text,clips:{type:'array',items:{type:'object'}}},required:['aspect','clips'],additionalProperties:true}})
  if (id.startsWith('project/')) return shape({sources:indexes, references:indexes}, id === 'project/cut' ? ['sources'] : [])
  if (id.startsWith('mcp/')) return {type:'object' as const,properties:{},additionalProperties:true}
  return shape({query:text})
}

const refuse = (res: ServerResponse) => { res.writeHead(404).end() }

// Loopback only, behind an unguessable path. Browsers and other host names are refused.
async function listen(serve: Serve, signal?: AbortSignal) {
  const path = '/' + randomBytes(32).toString('hex')
  const http = createServer((req, res) => {
    if (req.headers.origin !== undefined || req.headers.host !== '127.0.0.1:' + req.socket.localPort || req.url !== path) return refuse(res)
    serve(req, res)
  })
  const close = () => {
    http.close()
    http.closeAllConnections()
  }
  try {
    http.listen(0, '127.0.0.1')
    await once(http, 'listening', { signal })
    const address = http.address()
    if (!address || typeof address === 'string') throw new FileError(503, 'Could not start agent tools.')
    return { http, url: 'http://127.0.0.1:' + address.port + path, close }
  } catch (error) {
    close()
    throw error
  }
}

export type SessionEndpoint = { url: string; bind(serve: Serve): () => void; close(): void }

/** One agent's fixed address. It holds no tools of its own: outside a bound turn every request is refused. */
export async function openSessionEndpoint(): Promise<SessionEndpoint> {
  let current: Serve | undefined
  let closed = false
  const { http, url, close } = await listen((req, res) => current ? current(req, res) : refuse(res))
  http.unref() // An idle chat must not keep the host running.
  return {
    url,
    bind(serve) {
      if (closed || current) throw new FileError(409, 'Agent tools are not available.')
      current = serve
      return () => {
        if (current !== serve) return
        current = undefined
        http.closeAllConnections()
      }
    },
    close() {
      closed = true
      current = undefined
      close()
    },
  }
}

// Automatic tools refuse delegation once these ran, but only within the turn.
const seals = (id: string) => id === 'chat/recall' || (id.startsWith('project/') && id !== 'project/save')

// A fresh endpoint per turn keeps workspace and grants out of the model's arguments.
export async function withTurnMcp<T>(catalog: Entry[], signal: AbortSignal, limit: number,
  invoke: (id:string, args:Args) => Promise<string | {text:string; images:Buffer[]}>, run: (connection:Connection) => Promise<T>) {
  signal.throwIfAborted()
  const entries = catalog.map(({id, label, example, specialists}, i) => ({
    id, name: id.startsWith('mcp/') ? 'lookup_' + i : id.replace('/', '_'),
    description: label.replace(' Ends this message.', '') + ' Example: ' + JSON.stringify(example) +
      (specialists ? ' Specialists: ' + JSON.stringify(specialists) : ''),
    inputSchema: schema(id),
  }))
  let remaining = limit
  let pending: Promise<unknown> = Promise.resolve()
  let closed = false
  let sealed = false
  const delegates = entries.some(entry => entry.id === 'delegate')
  const handler = createMcpHandler(() => {
    const server = new Server({name:'glyph', version:'1.0.0'}, {capabilities:{tools:{}}})
    server.setRequestHandler('tools/list', async () => ({tools:entries.map(({id, ...tool}) => tool)}))
    server.setRequestHandler('tools/call', async ({params}) => {
      const entry = entries.find(t => t.name === params.name)
      const args = params.arguments ?? {}
      const job = pending.then(async () => {
        if (closed || signal.aborted) throw new FileError(409,'Turn closed.')
        if (!entry || JSON.stringify(args).length > 16384) throw new FileError(403,'Invalid tool request.')
        if (remaining-- <= 0) throw new FileError(409,'Tool limit reached. Answer with the results already provided.')
        if (delegates && seals(entry.id)) sealed = true
        return invoke(entry.id, args)
      })
      pending = job.catch(() => {})
      try {
        const result = await job
        const content = typeof result === 'string' ? [{type:'text' as const, text:result}] : [
          {type:'text' as const,text:result.text},
          ...result.images.map(image => ({type:'image' as const,mimeType:image[0]===0x89?'image/png':'image/jpeg',data:image.toString('base64')})),
        ]
        return {content}
      }
      catch (error) {
        return {isError:true, content:[{type:'text' as const,text:error instanceof FileError ? error.message : 'The tool did not confirm a result.'}]}
      }
    })
    return server
  })
  const handle = toNodeHandler(handler, {maxRequestBodySize:65536})
  const serve: Serve = (req, res) => {
    if (closed || signal.aborted) return refuse(res)
    void handle(req, res).catch(() => res.destroy())
  }
  let close: (() => void) | undefined
  try {
    const listener = await listen(serve, signal)
    close = listener.close
    return await run({url:listener.url, names:entries.map(t=>t.name), tools:{
      serve, sealed: () => sealed,
      key: JSON.stringify(entries.map(({id, name, inputSchema}) => [id, name, inputSchema])),
      descriptions: Object.fromEntries(entries.map(({name, description}) => [name, description])),
    }})
  } finally {
    closed = true
    close?.()
    await pending
    await handler.close()
  }
}
