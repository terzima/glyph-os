// Devices the owner chose to remember. Holds token hashes only, so the file cannot be used to connect.
import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export type Remembered = { id: string; hash: string; name: string; paired: number }

/** Throws unless the whole file is valid. A damaged record must not grant access. */
export function loadRemembered(path: string): Remembered[] {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const { version, devices } = JSON.parse(text)
  if (version !== 1 || !Array.isArray(devices) || !devices.every(valid)
    || new Set(devices.map(device => device.id)).size !== devices.length
    || new Set(devices.map(device => device.hash)).size !== devices.length) throw new Error('Invalid remembered devices')
  return devices.map(({ id, hash, name, paired }) => ({ id, hash, name, paired }))
}

// Synchronous, so pairing and revocation cannot overwrite each other.
export function saveRemembered(path: string, devices: Remembered[]) {
  const folder = dirname(path)
  if (devices.length) {
    const temporary = join(folder, `.phones-${randomUUID()}.tmp`)
    try {
      const file = openSync(temporary, 'wx', 0o600)
      try {
        writeFileSync(file, JSON.stringify({ version: 1, devices }))
        fsyncSync(file)
      } finally {
        closeSync(file)
      }
      renameSync(temporary, path)
    } finally {
      rmSync(temporary, { force: true })
    }
  } else rmSync(path, { force: true })
  // Without this a power loss could bring back a revoked device.
  const directory = openSync(folder, 'r')
  try { fsyncSync(directory) } finally { closeSync(directory) }
}

const valid = (value: any) => typeof value?.id === 'string' && /^[\w-]{1,64}$/.test(value.id)
  && typeof value.hash === 'string' && /^[0-9a-f]{64}$/.test(value.hash)
  && typeof value.name === 'string' && value.name.length > 0 && value.name.length <= 80
  && Number.isSafeInteger(value.paired)
