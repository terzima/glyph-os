import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// A stand-in for the SDK root. The real SDK, daemon and CLIs are exercised by a separate disposable fixture.
const sdk = `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
const file = name => new URL('../../../../' + name, import.meta.url)
const log = (call, value) => appendFileSync(file('calls.jsonl'), JSON.stringify({ call, value }) + '\\n')
export function createPaseoClient(config) {
  const plan = JSON.parse(readFileSync(file('plan.json'), 'utf8'))
  let status = 'idle', listener, endpoint
  const agent = {
    async refresh() { log('refresh') },
    current() { return plan.snapshot && { ...plan.snapshot, workspaceId: JSON.parse(readFileSync(file('workspace.json'), 'utf8')) } },
    timeline: { subscribe(handler) { listener = handler; log('subscribe'); return { ready: Promise.resolve() } } },
    async send(text, options) {
      log('send', text)
      if (options.images) log('images', options.images)
      if (plan.assign && endpoint) {
        const response = await fetch(endpoint,{method:'POST', headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
          body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'delegate',arguments:plan.assign}})})
        const result = await response.text()
        log('tool result',result)
        if (!result.includes('Hello')) throw new Error('No assignment')
      }
      for (const tool of [plan.tool ?? []].flat()) {
        const response = await fetch(JSON.parse(readFileSync(file('endpoint.json'), 'utf8')),{method:'POST', headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
          body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:tool})})
        log('tool result',await response.text())
      }
      for (const event of plan.events ?? []) {
        if (plan.pause && event.type === 'turn_completed') await new Promise(resolve => setTimeout(resolve, plan.pause))
        listener({ event })
      }
      if (plan.drop) status = 'disconnected'
    },
    async waitForFinish() { return { ...plan.finish, final: agent.current() } },
    async archive() { log('archive agent') },
  }
  return {
    async connect() { log('connect', config); if (plan.refuse) throw new Error('secret detail'); status = 'connected' },
    async close() { log('close'); status = 'disposed' },
    getConnectionState: () => ({ status }),
    config: { get: async () => ({ config: { tools: { enabled: plan.tools ?? false } } }) },
    providers: { async snapshot() {
      log('snapshot')
      if (!plan.catalogs) throw new Error('secret detail')
      return { entries: plan.catalogs.length > 1 ? plan.catalogs.shift() : plan.catalogs[0] }
    } },
    agents: { ref: () => agent },
    workspaces: {
      async create(options) {
        writeFileSync(file('workspace.json'), JSON.stringify(options.workspaceId))
        log('workspace', options)
        return { agents: { async create(options) { log('agent', options); endpoint = options.config.mcpServers?.glyph.url; if (endpoint) writeFileSync(file('endpoint.json'), JSON.stringify(endpoint)); return agent } } }
      },
      async archive(id, options) { log('archive workspace', { id, options }); if (plan.stuck) throw new Error('gone'); return { archivedAt: 'now' } },
    },
  }
}
`
export type Plan = { pause?: number; tool?: object; assign?: object; catalogs?: object[][]; snapshot?: object; events?: object[]; finish?: object; tools?: boolean; refuse?: boolean; drop?: boolean; stuck?: boolean }

export function installPaseoFixture(home: string, plan: Plan, connection: unknown = { port: 6767, password: 'synthetic' }, version = '0.22.4') {
  const root = join(home, '.local/share/glyph-os/paseo')
  const client = join(root, 'node_modules/@getpaseo/client')
  mkdirSync(join(client, 'dist'), { recursive: true })
  writeFileSync(join(client, 'package.json'), JSON.stringify({ name: '@getpaseo/client', version, type: 'module', exports: { '.': { default: './dist/index.js' } } }))
  writeFileSync(join(client, 'dist/index.js'), sdk)
  writeFileSync(join(root, 'connection.json'), JSON.stringify(connection))
  // The stand-in resolves these from its own real path.
  writeFileSync(join(root, 'plan.json'), JSON.stringify(plan))
  writeFileSync(join(root, 'calls.jsonl'), '')
  return root
}
