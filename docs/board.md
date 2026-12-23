# Work board

| ID | State | Scope |
| --- | --- | --- |
| F00 | Documents prepared | Initial product, architecture, workflow, reuse and testing proposals. No execution infrastructure. |
| Q01 | Five disposable experiments completed | [Evidence and remaining gates](experiments.md). No production acceptance. |
| F01 | Proposed, unassigned | One durable Inbox-to-Work journey with synthetic data. |

## F01 · First build brief

**Outcome.** From an agent DM, decline or accept a handoff. Open a project in a new tab, start a fake task and recover the same result after refresh. A second device can open the same project. No real agent or business data.

**Current recommendation.** Follow the [experiment findings](experiments.md). For F01 use one host, React/Vite, a dedicated SQLite writer and a fake runtime. Repeat crash tests on that writer and cover stale lookup and repeated stream prefixes before any live use.

**Before coding.** Verify Node, pnpm, browser and SQLite versions and compatibility. Record tool pins, test isolation and schema rollback. Architect reviews the module map and J01/J02 failure cases. Assign one Opus builder the workspace manifests, web, API, worker, domain, contracts, infrastructure, migration and test paths. Split independent follow-ups only after the contracts settle.

**Boundaries.** One synthetic identity, one skill revision, one brief, one fake provider with selectable models. Use server authorization, persisted events and a durable dispatch intent. No production sign-in, live tools, hosted CI, public deployment, real file import, schedule or plugin loader.

**Acceptance.** Demonstrate [J01 and J02](testing.md), including an intentionally dropped response and a late worker event. Check phone and desktop layouts, real database persistence, duplicate command rejection and a deliberate failing test control. Supply one documented clean bootstrap and test path. Include a small isolated Bombadil campaign with trigger evidence or record precisely why that experiment is pending. Independent reviewer reruns the journey. No passing claim for unexercised paths.

**Later.** Add archive and fresh-context continuity, then real capability checks, asset review and restoration. Inventory existing portable identity sources, provenance and missing skills before any live import. Keep original sources untouched. Validate supported sign-in and billing independently of developer agent access.
