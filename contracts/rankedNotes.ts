export function rankedNotes(raw: string, project: string) {
  const { results } = JSON.parse(raw)
  if (!Array.isArray(results)) throw Error('Unexpected Basic Memory response.')
  return results.slice(0, 5).flatMap(hit => {
    const body = hit?.matched_chunk || hit?.content
    if (typeof body !== 'string' || !body.trim() || typeof hit.file_path !== 'string') return []
    return [{ path: project + '/' + hit.file_path.slice(0, 350), text: body.slice(0, 1700) }]
  })
}
