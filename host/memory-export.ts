// Writes every memory revision to one new Markdown file in the Library's Brain folder, only when the owner asks.
import { randomUUID } from 'node:crypto'
import { lstat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import type { Memory } from '../contracts/index.ts'
import { FileError, identify, ProjectFiles } from './files.ts'
import type { Library } from './library.ts'

const groups = [
  ['Current', 'In effect when exported.'],
  ['Proposed', 'Suggested, not in effect when exported.'],
  ['Revoked', 'Withdrawn. Kept as history only.'],
] as const

export async function exportMemory(library: Library, revisions: Memory[]): Promise<string> {
  const now = new Date().toISOString()
  return saveToBrain(library, 'Memory', now, render(revisions, now))
}

export async function saveToBrain(library: Library, prefix: string, now: string, document: string): Promise<string> {
  const { folder } = await library.resolve((await library.info()).id)
  const brain = join(folder, 'Brain')
  try {
    await mkdir(brain, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
    if (!(await lstat(brain)).isDirectory()) {
      throw new FileError(409, 'A link or file is where the Brain folder belongs')
    }
    const name = `${prefix}-${now.slice(0, 19).replaceAll(':', '-')}Z-${randomUUID().slice(0, 8)}.md`
    await new ProjectFiles(brain, await identify(brain)).put('', name, (async function* () { yield Buffer.from(document) })())
    return join(brain, name)
  } catch (error) {
    throw error instanceof FileError ? error : new FileError(500, 'The memory export could not be saved')
  }
}

function render(revisions: Memory[], now: string) {
  const memories = [...Map.groupBy(revisions, memory => memory.id).values()].map(all => {
    const history = all.toSorted((a, b) => b.version - a.version)
    // The highest version alone decides, as in the current_memory view.
    const state = { active: 'Current', proposed: 'Proposed', revoked: 'Revoked' }[history[0].status]
    return { state, text: [
      `### Memory ${code(history[0].id)}`,
      ...history.map((memory, index) => [
        `#### Version ${memory.version} (${index ? 'Prior' : state})`,
        [
          `- Status: ${memory.status}`,
          `- Kind: ${memory.kind}`,
          `- Scope: ${memory.scope}${memory.target === null ? '' : ` ${code(memory.target)}`}`,
          `- Source: ${memory.sourceId ? code(memory.sourceId) : 'not recorded'}`,
          `- Updated: ${new Date(memory.updatedAt).toISOString()}`,
        ].join('\n'),
        block(memory.text),
      ].join('\n\n')),
    ].join('\n\n') }
  })
  return [
    '# Glyph OS memory',
    `Exported ${now}. Memories: ${memories.length}. Revisions: ${revisions.length}. Newest version first.`,
    ...groups.flatMap(([state, note]) => {
      const found = memories.filter(memory => memory.state === state)
      return found.length ? [`## ${state}`, note, ...found.map(memory => memory.text)] : []
    }),
  ].join('\n\n') + '\n'
}

// Delimiters longer than any run inside keep saved text from posing as headings, links or other revisions.
const ticks = (text: string, least: number) =>
  '`'.repeat(Math.max(least, ...(text.match(/`+/g) ?? []).map(run => run.length + 1)))

export function block(text: string) {
  const fence = ticks(text, 3)
  return `${fence}text\n${text}\n${fence}`
}

export function code(value: string) {
  const line = JSON.stringify(value).slice(1, -1).replaceAll('\\"', '"')
  const mark = ticks(line, 1)
  return mark.length > 1 ? `${mark} ${line} ${mark}` : mark + line + mark
}
