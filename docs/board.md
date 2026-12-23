# Work board

## M0–1 · Mac prototype ready for owner trial

The [architecture](architecture.md) and [reuse register](reuse.md) own decisions. [Build and trial instructions](../README.md#try-the-mac-prototype). One local business, simulated replies, no connected accounts or remote devices.

- Verified host recovery, cancellation, command retries, scoped handoff and port reuse. Two isolated Chrome clients exercised the same project after a lost reply. Packaged WebKit connected to the host. Mobile bundles exported only.
- Owner trial covers Mac focus and keyboard, long editable drafts, closing and reopening from the Dock, and whether creating Work from a DM feels natural. Confirm the interface before expanding it.
- Before real agents, verify upgrade and restore, define task usage receipts, qualify one provider's account, model and permission behavior, and repeat the interrupted-launch cases. Before remote editing, replace last-write-wins draft behavior with conflict recovery. Preserve the original independent agent installations.

## After owner trial

1. **M2** — qualify one real adapter and account, then a second. Verify permission, billing, interruption and evidence before real work.
2. **M3** — import one independent agent with explicit skills and connection grants. Keep existing agents untouched.
3. **M4** — bounded context, delegation, usage, reversible shared knowledge and archive.
4. **M5** — authenticated remote access and physical iPhone, iPad and Android acceptance. Add specialist workspaces in order of actual use.
