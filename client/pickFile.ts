// Native build. The web build uses pickFile.web.ts; both export the same names.
export type PickedFile = { name: string; body: Blob }
export type PickFile = (accept: string) => Promise<PickedFile | null>

/** Phones have no file picker yet, so the app says so instead of offering a dead button. */
export const pickFile: PickFile | null = null
