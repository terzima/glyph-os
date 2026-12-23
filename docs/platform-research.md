# How small can the first host be?

23 December 2026 · Research recommendation, pending qualification. Five Claude reviews covered extensions, remote hosts, storage, clients and an independent challenge to both proposed architectures. The architect checked selected source paths and local tooling. No application, provider or device benchmark was run.

**Recommendation.** Ship one always-on TypeScript host and a replaceable web client. Start with one installation per business. Give the host a local database and a directory of immutable files. Serve the built client from the same origin. Keep durable work independent of tabs, requests and frontend framework lifecycles. Revisit the stack in [proposal 001](architecture.md) before assigning [F01](board.md).

The original proposal assumes Postgres, React, Fastify and a separate worker. The later microkernel idea assumes an SDK and a plugin ecosystem. Neither set of assumptions is required to prove that one person can move from a DM to a project and pick it up on another device.

## What belongs where

| Change | Expected edits | What stays intact |
| --- | --- | --- |
| Rename the company | Installation settings for display name, icon, theme and enabled views | Stable installation ID, storage paths, resource IDs and links |
| Replace model picker | One client component and its binding | Host supplies compatible account/provider/model choices and validates selection. A disabled or missing choice cannot silently switch billing |
| Retire Lola | Retire the identity, pause dependent schedules, choose finish or cancel for active work | Preserve attribution snapshots. General chat, files, project history and other agents remain usable |
| Disable video review | Remove its route, actions and listeners. Provide a library fallback | Exported files, editable sources, timestamped comments and approvals remain addressable by revision |
| Replace navigation | Change the rendering of routes and actions | An unchanged view opens the same resource in a tab or on a phone |
| Replace the UI framework | Rebuild the shell and framework-specific views or provide a bridge | Commands, records, model adapters and authorization remain usable through the same HTTP contract |

Disabling, removing software and deleting user data are separate operations. Never cascade deletion from an optional feature to shared records. A feature that owns specialized data must document export and migration before removal.

## Borrow three mechanisms

- [VS Code's registry](https://github.com/microsoft/vscode/blob/0e3dfbd50ef918fb52d110366810d1571981da05/src/vs/workbench/services/extensions/common/extensionsRegistry.ts#L104-L160) tracks contributions. Its [UI boundary](https://code.visualstudio.com/api/extension-capabilities/overview) protects shell internals. Adopt stable action IDs and let the shell choose placement. An extension inside VS Code would leave the owner dependent on the editor's shell for the phone inbox.
- [Obsidian API types](https://github.com/obsidianmd/obsidian-api/blob/3dd534d82a0bba0cc383657c95d83fa351646d72/obsidian.d.ts) expose view registration and lifecycle cleanup. Every mounted view should release subscriptions when closed. Put business records in the host. Treat plugin-local data as disposable settings.
- [Raycast manifests](https://developers.raycast.com/information/manifest) identify commands separately from their presentation. Let a command run without opening a panel. Avoid creating a custom rendering language.

For the first optional view use a static list in the client with a stable ID, supported resource kind, named actions and a lazy view import. Give the view a resource reference and narrow client functions. No direct DB, shell DOM selectors or private router imports. Enforce the rules with import checks and server authorization. Bundled code is trusted. Types and manifests cannot isolate hostile code. Wait for two distinct real views before extracting a public SDK. Defer hot loading, marketplace, generic event bus and cross-framework component compatibility.

Evidence covers VS Code source, Obsidian API definitions and Raycast documentation. It does not establish the internals of either proprietary host or grant rights to redistribute the products. No upstream code was copied. Use the [reuse review](reuse.md) before adopting any package.

## Storage and launch recovery

The client reviewer favored the familiar Postgres baseline. The storage and independent reviews found a single local writer plausible. Test SQLite first because it removes a service for every self-hosting owner. Run the database on local host storage, even if media lives elsewhere. No shared database file over a network. [SQLite WAL](https://sqlite.org/wal.html) permits one writer at a time. Keep transactions short and batch stream updates. Bound busy waits and measure event-loop stalls. Use durable sync settings and test the real storage path.

Local check only: Node v26.14.0 reported SQLite 3.54.1 through an in-memory query. Verify the packaged driver independently and require the upstream WAL-reset fix, e.g. 3.51.3 or newer. These observations are not release pins.

1. Atomically commit the project change and durable queued run. Keep the command ID, input fingerprint and original response after completion. Reject reuse with different inputs.
2. A host-owned dispatch loop claims the row in a short transaction and records a unique attempt and launch intent before remote I/O. Use a separate process for blocking media work. No broker required for the first experiment.
3. Persist the receipt. Only the current attempt can publish results. An expired lease does not prove the external work stopped. [Liteque's claim and finalize code](https://github.com/karakeep-app/liteque/blob/9376f070d8957ef220fcce2e03055c1d06b1e4c8/src/queue.ts#L88-L229) illustrates guarded claims, expired-job reclamation and deletion on success. Its queue row alone cannot protect a paid run.
4. On uncertain launch, reconcile by receipt lookup or a documented provider idempotency guarantee within its valid window. Otherwise mark the run unresolved and block automatic relaunch. A database switch cannot solve this ambiguity.
5. Take a [consistent database snapshot](https://sqlite.org/backup.html), retain all referenced immutable bytes through backup, verify hashes during isolated restore and resume with dispatch paused until reconciled.

Choose Postgres if measured write contention persists, multiple machines need direct database writes, or [point-in-time recovery](https://www.postgresql.org/docs/current/continuous-archiving.html) becomes an operating requirement. A second phone alone is no reason to change databases.

## Frontend and packaging

Prefer a static Vite client against the host API. Give Svelte the first comparison. React has a concrete reuse advantage if embedding [Remotion Player](https://www.remotion.dev/docs/player/player) or [assistant-ui React](https://github.com/assistant-ui/assistant-ui/blob/main/packages/react/package.json) immediately. Native MP4 review needs neither. [SvelteKit's Node adapter](https://svelte.dev/docs/kit/adapter-node) is viable if it replaces HTTP infrastructure. Avoid two server frameworks and keep job ownership out of page handlers.

Use private HTTPS and an authenticated session. [Microphone capture](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia) needs a secure context and user permission. Test editable in-app dictation after media playback, interrupted recording, draft recovery and protected range seeking on a real iPhone in Safari and Home Screen mode. Keyboard dictation is a fallback only. Consider [Tauri](https://v2.tauri.app/concept/architecture/) for a proven native need if system webviews pass. Consider [Electron](https://www.electronjs.org/docs/latest/) if bundled Chromium or existing desktop tooling justifies its footprint. Neither wrapper is required for uninterrupted host work.

## What would change the recommendation?

These are proposed qualification experiments, separate from the research. Use synthetic fixtures, no real billing, no remote accounts and no production data.

1. **Break the launch path.** Run a fake provider with its own persistent acceptance log. Kill the host after claim, after intent, after remote acceptance and before receipt commit. Restart and resend the same command concurrently from two clients. Require one external acceptance when the first call succeeded, and no silent loss. Repeat without lookup or idempotency support. Visible uncertainty is correct. Inject late completion after cancellation. No stale result may overwrite the visible outcome.
2. **Try to remove features.** Start the same build under two names and separate data directories. Retire an agent, disable a review app and replace the model picker. Open the same project from a minimal second client using only public operations. Verify attribution, file hashes, authorization and working general chat. Re-enable the app and check original links. Any schema edit needed merely to change the brand or shell fails the test.
3. **Stress the database.** Exercise real SQLite with overlapping runs, drafts and streams, then restore mid-work from a consistent backup. Record write latency, busy errors, event-loop stalls, file integrity and restore results. Set the latency budget before running. Separate contention from dispatch bugs. Repeat with Postgres only if SQLite fails an operating requirement.
4. **Compare client cost.** Use the same API and acceptance cases for Svelte and React. Limit the comparison to chat streaming, switching pickers, editable dictation and revision-specific media review. Compare compressed initial JS, dependencies, files touched for a change, time, agent usage and device behavior. Stop if one fails a mandatory journey. Avoid maintaining two production clients.

Start with the recovery and removal checks. Defer application marketplace, generalized SDK, cross-host synchronization, native installers and hosted relay until a specific owner workflow requires them.

## Devices and host ownership

[Paseo](https://github.com/getpaseo/paseo/blob/08c954682e78ac5fcce37b780a02a376973bc9f2/SECURITY.md) documents a daemon serving multiple clients over direct or relayed WebSockets. [T3 remote access](https://github.com/pingdotgg/t3code/blob/adf6f4d11ae2c6dfd182823dd9a4199c2464df2f/docs/user/remote-access.md) distinguishes desktop lifetime from an independent background service. A [T3 browser regression](https://github.com/pingdotgg/t3code/blob/adf6f4d11ae2c6dfd182823dd9a4199c2464df2f/scripts/scenarios/reconnect-survives-config-stream-failing-while-interrupted.e2e.ts) injects a failing subscription during interruption. Borrow the fault scenario.

Keep the Mac Mini awake and run one host independent of the UI. Use direct private connectivity and owner authentication. Send commands over HTTP. Start with a single stream of change notifications per client and fetch authoritative snapshots on connection or gaps. Reconnect must restore visible state after phone sleep without replaying the original send. Buffer notifications during the snapshot and apply only newer revisions. A host outage should show disconnected status and preserve drafts. Run recovery is distinct from reconnecting the viewer.

Test disconnect after submit, two simultaneous screens, host restart during generation, switching between Wi-Fi and cellular, and a stale device returning after access revocation. Verify model/account compatibility on the server again at dispatch. Keep provider credentials and full tool access off every client.

### Reconnect without repeating work

The fifth review identified two useful boundaries in the upstream code.

- [Paseo's reducer](https://github.com/getpaseo/paseo/blob/08c954682e78ac5fcce37b780a02a376973bc9f2/packages/app/src/timeline/session-stream-reducers.ts#L355-L380) distinguishes duplicates, gaps and changed history. Its [timeline protocol](https://github.com/getpaseo/paseo/blob/08c954682e78ac5fcce37b780a02a376973bc9f2/docs/timeline-sync.md) ties the epoch to stored history and fetches missing pages.
- [T3's connection runtime](https://github.com/pingdotgg/t3code/blob/adf6f4d11ae2c6dfd182823dd9a4199c2464df2f/docs/internals/09_connection-runtime.md) separates resubscribing from resending commands. Its [server](https://github.com/pingdotgg/t3code/blob/adf6f4d11ae2c6dfd182823dd9a4199c2464df2f/apps/server/src/ws.ts#L1645-L1826) supports snapshot recovery alongside replay.

For F01 use one connection owner per client and a fresh authorized snapshot on foreground or gaps. Subscribe before reading the snapshot. If its resource changed while loading, refresh again. Treat notifications as invalidations. Add retained event replay only if measurements justify it. If caching revisions, scope them to a history ID and rotate it during restore before accepting connections. An older backup can otherwise appear stale to a newer client.

A missing response leaves a command unresolved. Query its receipt by stable ID. A duplicate request with identical inputs returns the existing outcome. Never infer a new launch from a dropped connection. If an older backup lacks the receipt, keep dispatch paused for reconciliation. A model or account change applies to a future run and cannot silently move an active session.

Extend J01/J02 with a commit between subscription and snapshot, stale and duplicate notifications, restore behind a cached client, simultaneous stop and approval decisions, and live device revocation. Assert convergence, valid state transitions and independent launch counts. These cases remain unexecuted.

## Architect's conclusion

Qualify one TypeScript host with SQLite, private HTTPS and a web client. Keep the original React/Vite baseline unless the bounded Svelte comparison demonstrates lower maintenance cost on the same journeys. Use a static app list and a replaceable picker. Delay a desktop wrapper, independent SDK and hosted relay. The first irreversible choices to avoid are plugin-owned records and provider sessions standing in for business identity.
