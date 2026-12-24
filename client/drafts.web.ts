import { Drafts } from './draftStore'

/** A paired browser tab keeps unsynced text in memory only. */
export const pairingDrafts = () => new Drafts()
