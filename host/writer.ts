// Worker thread. The only code that opens the database.
import { join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { homedir } from 'node:os'
import { Profiles, ProfileError } from './profiles.ts'
import { personal, Runtime } from './runtime.ts'
import type { Memory } from '../contracts/index.ts'
import { CommandError, Store } from './store.ts'

export type Request = { seq: number; type: 'memory-import'; revisions: Memory[]; plan?: string } | { seq: number; type: 'memory'; query?: string; memoryId?: string } | { seq: number; type: 'project'; id: string } | { seq: number; type: 'state' } | { seq: number; type: 'command'; body: unknown; remote: boolean } | { type: 'close' }
export type Reply = { seq: number; status: number; body: unknown }

const port = parentPort!
const directory = workerData as string
const profiles = new Profiles(personal(directory) ? join(homedir(), 'Glyph OS', 'Agents') : join(directory, 'agents'), directory)
const fixture = process.env.GLYPH_TEST_FIXTURE === '1'
const store = new Store(join(directory, 'glyph.sqlite'), new Runtime(directory, fixture), Date.now, profiles, fixture)

// The index is a copy of saved memory, so a damaged one never outlives a restart or stops the host.
try { store.rebuildMemorySearch() } catch (error) { console.error(error) }

let timer: NodeJS.Timeout | undefined
function pump() {
  clearTimeout(timer)
  const delay = store.pump()
  if (delay !== null) timer = setTimeout(pump, delay)
}

function handle(request: Exclude<Request, { type: 'close' }>): Reply {
  try {
    if (request.type === 'memory') return {seq:request.seq, status:200,
      body: request.memoryId ? store.memoryHistory(request.memoryId) : request.query === undefined ? store.memory(true) : store.searchMemory(request.query)}
    if (request.type === 'memory-import') return { seq: request.seq, status: 200,
      body: request.plan === undefined ? store.previewMemory(request.revisions) : store.restoreMemory(request.revisions, request.plan) }
    const body = request.type === 'project' ? store.projectFolder(request.id)
      : request.type === 'state' ? store.snapshot() : store.execute(request.body, request.remote)
    return { seq: request.seq, status: 200, body }
  } catch (error) {
    if (error instanceof CommandError || error instanceof ProfileError) return { seq: request.seq, status: error.status, body: { error: error.message } }
    console.error(error)
    return { seq: request.seq, status: 500, body: { error: 'The host could not save this. Try again.' } }
  }
}

port.on('message', (request: Request) => {
  if (request.type === 'close') {
    clearTimeout(timer)
    store.close()
    port.close()
    return
  }
  port.postMessage(handle(request))
  if (request.type === 'command') pump()
})

pump()
port.postMessage('ready')
