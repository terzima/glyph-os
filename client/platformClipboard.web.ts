/** Rejects when the browser blocks clipboard access. */
export async function copyText(text: string) {
  await navigator.clipboard.writeText(text)
}
