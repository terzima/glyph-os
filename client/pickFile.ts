// Native build. The web build uses pickFile.web.ts; both export the same names.
import { getDocumentAsync } from 'expo-document-picker'
import { Directory, File, Paths, UploadType } from 'expo-file-system'
import { launchImageLibraryAsync } from 'expo-image-picker'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { Interrupted, type DeviceFile } from './connection'

export type PickedFile = {
  name: string
  body: Blob | DeviceFile
  /** Deletes the app's temporary copy. The original in Files or Photos stays. */
  release?(): void
}
export type PickFile = (accept: string) => Promise<PickedFile | null>

const AWAKE = 'glyph-upload'
/** Copies made for the app that are still needed. */
const held = new Set<string>()

/** Never pass an Expo File as a Blob body: React Native would read all of it into memory. */
function deviceFile(uri: string, name: string): PickedFile {
  const file = new File(uri)
  // On Android a content: address is the owner's original, and deleting it would delete their file.
  // Only the two places the pickers put copies count: the app cache, and the Files inbox on iOS.
  const copy = file.uri.startsWith(Paths.cache.uri.replace(/\/$/, '') + '/') || /^file:.*\/tmp\/[^/]+-Inbox\/[^/]+$/.test(file.uri)
  if (copy) held.add(uri)
  const release = () => {
    if (!held.delete(uri)) return
    try { file.delete() } catch { /* The system clears temporary files later. */ }
  }
  const { size } = file
  if (!size) {
    release()
    throw new Error(`${name} is empty or isn’t stored on this device yet. Download it first, then choose it again.`)
  }
  return {
    name,
    release,
    body: {
      size,
      async send(url, headers, { signal, onProgress }) {
        if (!file.exists) throw new Error(`${name} is no longer available on this device. Choose it again.`)
        // Auto-lock would suspend the app and cut the upload off.
        await activateKeepAwakeAsync(AWAKE).catch(() => {})
        try {
          return await file.upload(url, {
            headers, signal, httpMethod: 'POST', uploadType: UploadType.BINARY_CONTENT,
            // A background session repeats a broken POST by itself and can outlive the app.
            sessionType: 'foreground',
            onProgress: ({ bytesSent, totalBytes }) => onProgress?.(bytesSent, totalBytes),
          })
        } catch {
          throw new Interrupted()
        } finally {
          await deactivateKeepAwake(AWAKE).catch(() => {})
        }
      },
    },
  }
}

/** Opens Files. The type filter hides subtitles on some devices, so the caller checks the name instead. */
export const pickFile: PickFile | null = async () => {
  const { assets } = await getDocumentAsync({ type: '*/*', copyToCacheDirectory: false, multiple: false })
    .catch(() => { throw new Error('Could not open that file. Check that it is downloaded, then try again.') })
  const asset = assets?.[0]
  return asset ? deviceFile(asset.uri, asset.name) : null
}

/** Opens Photos for one video. The system picker shares only that video, so no library permission is needed. */
export const pickVideo: PickFile | null = async () => {
  if (!held.size) {
    // Closing the app during an upload leaves its copy behind.
    try {
      const leftovers = new Directory(Paths.cache, 'ImagePicker')
      if (leftovers.exists) leftovers.delete()
    } catch { /* The system clears caches later. */ }
  }
  const { assets } = await launchImageLibraryAsync({ mediaTypes: ['videos'] })
    .catch(() => { throw new Error('Could not copy that video from Photos. Check free space, and open it in Photos first if it is still in iCloud.') })
  const asset = assets?.[0]
  if (!asset) return null
  const ext = Paths.extname(asset.uri)
  const name = asset.fileName || `Video ${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}`
  return deviceFile(asset.uri, Paths.extname(name) ? name : name + ext)
}
