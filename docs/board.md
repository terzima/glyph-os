# Work board

| ID | State | Scope |
| --- | --- | --- |
| F00 | Foundation checks ready | [Agent rules](../AGENTS.md), [workflow](workflow.md), journey register and local commit checks. No app yet. |
| Q01 | Five disposable experiments completed | [Evidence and remaining gates](experiments.md). No production acceptance. |
| Q02 | [Client trials](clients.md) reviewed | Combined shell and real device experience remain unverified. |
| F01 | Proposed, unassigned | One durable Inbox-to-Work journey with synthetic data. |

## F01 · First build brief

**Outcome.** From an agent DM, decline or accept a handoff. Open a project in a new tab, start a fake task and recover the same result after refresh. A second device can open the same project. No real agent or business data.

**First owner trial.** Start with an installable Mac demo of the shared Expo Inbox inside Tauri, connected to a separate local host. Use a second isolated client to exercise reconnect. Preserve the phone layout and native bundle. If a real integration blocker appears, reproduce it with the same UI in Electron before switching. A phone-sized browser is provisional evidence. Record iPhone acceptance separately.

**Before coding.** Confirm the [module boundaries](architecture.md), pin compatible tools, isolate fixtures and document rollback. One Opus builder owns this slice. Use one shared client, host and small command contract. Add TypeScript, import-boundary and journey checks with the first application files. Repeat single-writer crash checks before connecting a live provider.

**Boundaries.** One synthetic identity, one skill revision, one brief, one fake provider with selectable models. Use server authorization, persisted events and a durable dispatch intent. No production sign-in, live tools, hosted CI, public deployment, real file import, schedule or plugin loader.

**Acceptance.** Demonstrate [J01 and J02](testing.md), including an intentionally dropped response and a late worker event. Check phone and desktop layouts, real database persistence, duplicate command rejection and a deliberate failing test control. Supply one documented clean bootstrap and test path. Run the first isolated Bombadil experiment after the deterministic journey is reliable. Independent reviewer reruns the journey. No passing claim for unexercised paths.

**Later.** Add archive and fresh-context continuity, then real capability checks, asset review and restoration. Inventory existing portable identity sources, provenance and missing skills before any live import. Keep original sources untouched. Validate supported sign-in and billing independently of developer agent access.
