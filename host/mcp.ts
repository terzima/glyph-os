// Read tools from MCP servers the owner has set up in <data>/mcp.json. No request can change that file or choose a command.
import { constants, open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { FileError } from './files.ts'

/** One agent, one server command, one tool. `env` can hold secrets and never leaves the host. */
type Grant = {
  project?: string
  delegated: boolean; automatic: boolean; paired: boolean; id: string; agent: string; label: string; tool: string
  command: string; args: string[]; env: Record<string, string>
  example: Record<string, unknown>
}

const CALL_MS = 30_000
const MAX_FILE = 64 * 1024
const MAX_ARGS = 16 * 1024
const MAX_TEXT = 64_000
let calling = false
let recalling = false

const invalid = (reason: string) => new FileError(409, `Check mcp.json on the Mac. ${reason}`)
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parse(source: string): Grant[] {
  let file: unknown
  try { file = JSON.parse(source) } catch { throw invalid('It isn’t valid JSON.') }
  if (!record(file) || Object.keys(file).join() !== 'tools' || !Array.isArray(file.tools)) throw invalid('It needs one "tools" list.')
  const grants = file.tools.map((entry: unknown, index): Grant => {
    const { delegated = false, project, automatic = false, paired = false, id, agent, label, tool, command, args = [], env = {}, example = {}, ...unknown } = record(entry) ? entry : {}
    if (typeof delegated !== 'boolean' || typeof automatic !== 'boolean' || typeof paired !== 'boolean' || !text(id) || !text(agent) || !text(label) || !text(tool) || !text(command) || !isAbsolute(command)
      || !Array.isArray(args) || !args.every(arg => typeof arg === 'string')
      || !record(env) || !Object.values(env).every(value => typeof value === 'string')
      || !record(example) || Object.keys(unknown).length) throw invalid(`Tool ${index + 1} has a missing or unknown setting.`)
    if (project !== undefined && (tool !== 'bm_search' || !text(project) || project.trim() !== project)) {
      throw invalid('Use project only with bm_search and specify one project name.')
    }
    return { delegated, project, automatic, paired, id, agent, label, tool, command, args, env: env as Grant['env'], example }
  })
  if (new Set(grants.map(({ id }) => id)).size !== grants.length) throw invalid('Each tool needs its own id.')
  return grants
}

// Read on every request, so removing a grant applies to the next call.
async function grants(directory: string, agent: string, remote: boolean): Promise<Grant[]> {
  let handle
  try {
    handle = await open(join(directory, 'mcp.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw invalid('It can’t be opened.')
  }
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o077) throw invalid('Only your account may have access to it (chmod 600).')
    if (info.size > MAX_FILE) throw invalid('It is too large.')
    return parse(await handle.readFile('utf8')).filter(grant => grant.agent === agent && (!remote || grant.paired))
  } finally {
    await handle.close()
  }
}

/** What the sheet may show. Commands, arguments and environment stay on the host. */
export async function mcpTools(directory: string, agent: string, remote = false, delegated = false) {
  return (await grants(directory, agent, remote)).filter(g => !delegated || g.delegated).map(({ id, label, tool, example, automatic, project }) => ({
    id, label, tool, ...(project ? { project, example: { query: 'search terms' } } : { example }), ...(automatic ? { automatic } : {}) }))
}

/** Starts the granted server, makes one call and stops it. Failures are never retried. */
export async function callMcpTool(directory: string, agent: string, id: unknown, args: unknown, signal: AbortSignal, remote = false, automatic = false, delegated = false): Promise<string> {
  const grant = (await grants(directory, agent, remote)).find(grant => grant.id === id)
  if (!grant || (delegated && !grant.delegated) || (automatic && !grant.automatic)) throw new FileError(403, 'This agent doesn’t have that tool.')
  if (!record(args)) throw new FileError(400, 'Arguments must be a JSON object.')
  if (JSON.stringify(args).length > MAX_ARGS) throw new FileError(413, 'These arguments are too long.')
  let parameters = args
  if (grant.project) {
    if (Object.keys(args).length !== 1 || !text(args.query) || args.query.length > 500) {
      throw new FileError(400, 'Provide only a search query of up to 500 characters.')
    }
    parameters = projectSearch(grant.project, args.query)
  }
  if (calling) throw new FileError(409, 'Another tool is still running. Try again when it finishes.')
  calling = true
  try {
    return await run(grant, parameters, signal)
  } finally {
    calling = false
  }
}

const projectSearch = (project: string, query: string) => ({ project, query, page_size: 5, output_format: 'json' })

// Exactly what scripts/brain.py installs. Other servers may send a query off this Mac.
const localBrain = ({ tool, command, args }: Grant) => tool === 'bm_search' && args.length === 2 && args[1] === 'serve'
  && isAbsolute(args[0]!) && basename(args[0]!) === 'brain.py' && command === join(dirname(args[0]!), 'venv/bin/python')

/** Host-initiated search of the shared brain. Undefined when it isn't granted or one is already running. */
export async function searchBrain(directory: string, agent: string, remote: boolean, query: string, signal: AbortSignal) {
  const grant = (await grants(directory, agent, remote)).find(grant => grant.automatic && grant.project && localBrain(grant))
  // Its own lock, so a slow background search never makes a requested tool call fail as busy.
  if (!grant?.project || recalling) return
  recalling = true
  try {
    return { project: grant.project, raw: await run(grant, projectSearch(grant.project, query), signal) }
  } finally {
    recalling = false
  }
}

async function run(grant: Grant, args: Record<string, unknown>, caller: AbortSignal) {
  // Loaded on demand so the host still starts if the package is missing.
  const sdk = await Promise.all([import('@modelcontextprotocol/client'), import('@modelcontextprotocol/client/stdio')]).catch(() => {
    throw new FileError(422, 'This build doesn’t include MCP support.')
  })
  const [{ Client }, { StdioClientTransport }] = sdk
  const signal = AbortSignal.any([caller, AbortSignal.timeout(CALL_MS)])
  // No client capabilities: the server can’t ask Glyph for model calls, files or input.
  const client = new Client({ name: 'glyph-os', version: '1' })
  const transport = new StdioClientTransport({
    command: grant.command, args: grant.args, env: grant.env, cwd: tmpdir(), stderr: 'ignore', maxBufferSize: 1024 * 1024,
  })
  let reply
  try {
    signal.throwIfAborted()
    await client.connect(transport, { signal })
    const tool = (await client.listTools(undefined, { signal })).tools.find(({ name }) => name === grant.tool)
    if (!tool) throw new FileError(422, 'The server no longer offers this tool.')
    // A mistaken grant must not run something that changes data.
    if (tool.annotations?.readOnlyHint !== true) throw new FileError(403, 'The server doesn’t mark this tool as read-only, so it wasn’t run.')
    reply = await client.callTool({ name: grant.tool, arguments: args }, { signal })
  } catch (error) {
    if (error instanceof FileError) throw error
    caller.throwIfAborted()
    // Server errors can quote commands or credentials, so they aren’t passed on.
    throw new FileError(422, signal.aborted ? 'The tool took too long and was stopped.'
      : 'The tool could not complete this request. Check the arguments, then the server settings in mcp.json on the Mac.')
  } finally {
    await transport.close()
  }
  const parts = reply.content.flatMap(part => part.type === 'text' ? [part.text] : [])
  let result = parts.length || reply.structuredContent === undefined ? parts.join('\n\n') : JSON.stringify(reply.structuredContent, null, 2)
  // Tools sometimes echo a credential in a URL or an error.
  for (const secret of Object.values(grant.env)) if (secret.length >= 8) result = result.replaceAll(secret, '•••')
  if (reply.isError) throw new FileError(422, 'The tool reported a problem. ' + result.slice(0, 500))
  if (!result.trim()) throw new FileError(422, 'The tool returned no text.')
  if (result.length > MAX_TEXT) throw new FileError(422, 'The result is too long. Ask for less.')
  return result
}
