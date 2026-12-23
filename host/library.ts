// One local folder the owner selects for reusable files, shared by every tool and agent.
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { access, constants, link, mkdir, open, readFile, realpath, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

import type { ProjectFile } from '../contracts/index.ts'
import { FileError, identify, ProjectFiles } from './files.ts'

type Binding = { folder: string; identity: string }

const run = promisify(execFile)
const CHOOSE_MS = 10 * 60_000
const chooser = [
  'try', 'activate', 'end try',
  'POSIX path of (choose folder with prompt "Choose your Glyph OS library folder")',
].flatMap(line => ['-e', line])

export class Library {
  private directory: string
  private personal: boolean
  private choosing = false

  constructor(directory: string, personal: boolean) {
    this.directory = directory
    this.personal = personal
  }

  /** Creates and binds the default folder on first use only. A bound folder that is missing stays missing. */
  async info(): Promise<{ folder: string; available: boolean; id: string; files: ProjectFile[] }> {
    let binding: Binding | undefined
    try {
      binding = await this.binding()
      const files = await new ProjectFiles(binding.folder, binding.identity).list('')
      return { folder: binding.folder, available: true, id: idOf(binding), files }
    } catch (error) {
      if (!(error instanceof FileError)) throw error
      return { folder: binding?.folder ?? '', available: false, id: binding ? idOf(binding) : '', files: [] }
    }
  }

  /** The path comes only from the macOS folder chooser. Canceling keeps the current folder. */
  async choose(): Promise<void> {
    this.requireMac()
    if (this.choosing) throw new FileError(409, 'The folder chooser is already open')
    this.choosing = true
    try {
      const { stdout } = await run('/usr/bin/osascript', chooser, { timeout: CHOOSE_MS })
      await this.bind(stdout.replace(/\n$/, ''))
    } catch (error) {
      if (error instanceof FileError) throw error
      if (/\(-128\)/.test((error as { stderr?: string }).stderr ?? '')) return
      throw new FileError(500, 'The folder could not be chosen')
    } finally {
      this.choosing = false
    }
  }

  /** Opens the folder in Finder, or shows one listed file there. */
  async reveal(id: string, name?: string): Promise<void> {
    const { folder, files } = await this.resolve(id)
    if (name !== undefined && !(await files.list('')).some(file => file.name === name)) {
      throw new FileError(404, 'This file does not exist')
    }
    this.requireMac()
    // Naming Finder keeps a folder that looks like an app from being launched.
    await run('/usr/bin/open', name === undefined ? ['-a', 'Finder', folder] : ['-R', join(folder, name)])
      .catch(() => { throw new FileError(500, 'Finder could not be opened') })
  }

  /** `files` addresses the folder as '' and checks it again on every operation. */
  async resolve(id: string): Promise<{ folder: string; files: ProjectFiles }> {
    const binding = await this.binding()
    if (id !== idOf(binding)) throw new FileError(409, 'The library folder has changed. Refresh and try again.')
    if (await identify(binding.folder) !== binding.identity) {
      throw new FileError(409, 'The library folder was replaced. Reconnect its drive or choose the folder again.')
    }
    return { folder: binding.folder, files: new ProjectFiles(binding.folder, binding.identity) }
  }

  async put(id: string, name: string, body: AsyncIterable<Uint8Array>): Promise<ProjectFile> {
    return (await this.resolve(id)).files.put('', name, body)
  }

  private requireMac() {
    if (!this.personal || process.platform !== 'darwin') {
      throw new FileError(403, 'This is only available in the installed Mac app')
    }
  }

  private async bind(chosen: string) {
    let folder: string
    try {
      folder = await realpath(chosen)
      await access(folder, constants.R_OK | constants.W_OK)
    } catch {
      throw new FileError(409, 'Glyph OS cannot read and write in this folder. Choose another one.')
    }
    await this.save({ folder, identity: await identify(folder) }, true)
  }

  private async binding(): Promise<Binding> {
    const saved = await this.load()
    if (saved) return saved
    try {
      const parent = this.personal ? join(homedir(), 'Glyph OS') : this.directory
      await mkdir(join(parent, 'Library'), { recursive: true, mode: 0o700 })
      const folder = join(await realpath(parent), 'Library')
      await this.save({ folder, identity: await identify(folder) }, false)
    } catch (error) {
      throw error instanceof FileError ? error : new FileError(500, 'The library folder could not be created')
    }
    // Another request may have saved a folder first.
    return await this.load() ?? unreadable()
  }

  private async load(): Promise<Binding | undefined> {
    let text: string
    try {
      text = await readFile(this.path(), 'utf8')
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : unreadable()
    }
    try {
      const { folder, identity } = JSON.parse(text)
      if (typeof folder === 'string' && isAbsolute(folder) && typeof identity === 'string') return { folder, identity }
    } catch {
      // Falls through: a damaged record must not lead back to the default folder.
    }
    return unreadable()
  }

  private async save(binding: Binding, replace: boolean) {
    const temporary = join(this.directory, `.library-${randomUUID()}.tmp`)
    try {
      const file = await open(temporary, 'wx', 0o600)
      try {
        await file.writeFile(JSON.stringify(binding))
        await file.sync()
      } finally {
        await file.close()
      }
      if (replace) await rename(temporary, this.path())
      else await link(temporary, this.path()).catch(error => { if (error.code !== 'EEXIST') throw error })
    } finally {
      await rm(temporary, { force: true }).catch(() => {})
    }
  }

  private path() {
    return join(this.directory, 'library.json')
  }
}

const idOf = ({ folder, identity }: Binding) =>
  createHash('sha256').update(JSON.stringify([folder, identity])).digest('hex').slice(0, 32)

function unreadable(): never {
  throw new FileError(409, 'The saved library folder could not be read. Choose the folder again.')
}
