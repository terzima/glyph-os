# Work board

The [architecture](architecture.md) and [reuse register](reuse.md) own decisions. F01 is in progress. The architect owns contracts, tooling and integration. Claude builders have separate host, client and desktop scopes.

## F01 · First build brief

**Outcome.** From an agent DM, decline or accept a handoff. Open a project in a new tab, start a fake task and recover the same result after refresh. A second device can open the same project. No real agent or business data.

**First owner trial.** Start with an installable Mac demo of the shared Expo Inbox inside Tauri, connected to a separate local host. Use a second isolated client to exercise reconnect. Preserve the phone layout and native bundle. Verify a draft and its caret survive layout changes, and the draft survives relaunch. Test real keyboard and window focus on the Mac. If a real integration blocker appears, reproduce it with the same UI in Electron before switching. A phone-sized browser is provisional evidence. Record iPhone acceptance separately.

**Before coding.** Confirm the [module boundaries](architecture.md), pin compatible tools, isolate fixtures and document rollback. Use the settled contract in `contracts/index.ts`. Use one shared client, host and small command contract. Add TypeScript, import-boundary and journey checks with the first application files. Repeat single-writer crash checks before connecting a live provider.

**Boundaries.** Synthetic Doug, Lola, Felix and Stella profiles, one brief per promotion and a simulated runtime with selectable model labels. Use server authorization, persisted events and a durable dispatch intent. No production sign-in, live tools, hosted CI, public deployment, real file import, schedule or plugin loader.

**Acceptance.** Demonstrate [J01 and J02](testing.md), including an intentionally dropped response and a late worker event. Check phone and desktop layouts, real database persistence, duplicate command rejection and a deliberate failing test control. Supply one documented clean bootstrap and test path. Run the first isolated Bombadil experiment after the deterministic journey is reliable. Independent reviewer reruns the journey. No passing claim for unexercised paths.

**Later.** Add archive and fresh-context continuity, then real capability checks, asset review and restoration. Inventory existing portable identity sources, provenance and missing skills before any live import. Keep original sources untouched. Validate supported sign-in and billing independently of developer agent access.


## After owner trial

1. **M0–1 now** — reproducible checks, local Mac Inbox, named and general chat, Work handoff and recovery.
2. **M2** — qualify one real adapter and account, then a second. Verify permission, billing, interruption and evidence before real work.
3. **M3** — import one independent agent with explicit skills and connection grants. Keep existing agents untouched.
4. **M4** — bounded context, delegation, usage, reversible shared knowledge and archive.
5. **M5** — authenticated remote access and physical iPhone, iPad and Android acceptance. Add specialist workspaces in order of actual use.
