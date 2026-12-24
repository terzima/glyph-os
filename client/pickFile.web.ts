import type { PickFile } from './pickFile'

const ID = 'glyph-file-picker'

/** Call directly from a press: browsers only open the picker during a user gesture. */
export const pickFile: PickFile | null = (accept) => new Promise((resolve) => {
  // Older WebKit has no cancel event, so a dismissed picker can leave its input behind.
  document.getElementById(ID)?.remove()
  const input = document.createElement('input')
  input.id = ID
  input.type = 'file'
  input.accept = accept
  input.hidden = true
  const finish = () => {
    const file = input.files?.[0]
    input.remove()
    resolve(file ? { name: file.name, body: file } : null)
  }
  input.addEventListener('change', finish)
  input.addEventListener('cancel', finish)
  document.body.appendChild(input)
  input.click()
})

/** Browsers offer Photos inside their own file picker. */
export const pickVideo: PickFile | null = null
