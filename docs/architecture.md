# Architecture proposal · 001

Status: initial proposal. See [experiment findings](experiments.md) for the current stack recommendation, including SQLite in place of Postgres for F01. Product behaviors are in [PRODUCT.md](../PRODUCT.md). Record later material changes with reason, rejected alternative, data impact and rollback.

See the [platform research](platform-research.md) for alternatives under evaluation. No stack has been adopted.

## One product, explicit owners

Start with a pnpm TypeScript workspace, React/Vite web client, Fastify API, PostgreSQL with Drizzle migrations and a separate durable worker process. Prove tooling compatibility before pinning. The first deployment target is a private Mac Mini with external storage. Keep Linux viable through portable adapters and configuration. No service per feature.

| Owner | Writes | Consumers use |
| --- | --- | --- |
| Identity and skills | Agent IDs, instruction revisions, package provenance, assignments | Exact authorized revisions |
| Connections | Account bindings, capabilities, credential references | Host-side adapter operations |
| Conversations and projects | Messages, work links, brief revisions, archive state | Authorized commands and projections |
| Execution | Run snapshots, attempts, events, delegation, usage | Receipts, progress and costs |
| Library and review | File identities, immutable versions, comments, decisions | Authorized reads and revision links |
| Knowledge | Evidence, scope, supersession, provenance | Filtered context with source references |
| Automations | Schedules, pause state, occurrence IDs | Same dispatch commands as manual work |

Domain functions receive immutable facts, clock values and IDs. Return transitions and intended effects. Application services validate inputs, authorize the actor and persist changes. Infrastructure implements ports. UI owns drafts and layout, observes server snapshots and sends commands. No provider or database imports in domain modules. Reject dependency cycles, cross-module private imports and browser imports of host code in CI, including a failing fixture for each rule.

## Example · promote a conversation

1. Preview a proposed project name, selected messages, artifact revisions and instructions. A suggestion creates no project. Decline stays in chat.
2. Submit a command ID, source conversation and expected revisions. Check ownership of every reference. In one transaction create or link the project, new work thread, brief v1, provenance links and an idempotent response. A stale selection produces a readable conflict. Retry after lost response returns the same IDs.
3. Open the project by ID. Other devices can load it independently. Starting paid work is a distinct command. The direct conversation remains usable.
4. Finish by recording the outcome, registered outputs, unresolved issues and proposed learning. Archive only after persistence. Undoing a preference preserves history and excludes it from future context.

## Shared core, optional workbenches

A tab points to a stable resource ID and view type. A project can contain many resources. An analytics view can also open independently. Store disposable tab order, split sizes and focus separately from project data.

Start with reviewed modules compiled into the app. Each declares a stable type, version, supported resources, requested capabilities, entry view and fallback. Host supplies navigation, authorized data access, commands and design tokens. Server enforces every request. A module cannot grant itself permissions. Trusted in-process code is not a sandbox. Defer third-party execution until isolation, signing, data access and updates have a separate design.

Example: document view loads a revision and submits Markdown with expected base. Video view reads a permitted ranged stream and submits a timestamp against a revision. Both work full screen or beside chat. Neither module owns agent accounts. Disable one and its records, downloads and links remain accessible in the library. Invalid layout data resets the view only. Prove this with two real modules before publishing a plugin API.

Keep business configuration, media, personal identities, installed skills and secrets out of the redistributable core. Supply generic fixtures. A future owner should be able to choose modules and connect their own accounts without forking domain rules. Public release requires a license decision, privacy review and dependency notices.

## Execution and recovery

Snapshot agent, skills, brief, baseline, selected context, harness, account, auth mode and requested model. Record observed model separately. Show mismatches or unknowns. Never switch billing silently. An adapter reports capabilities including cancellation and resume. Provider session IDs stay scoped to their account. An agent's skills confer no execution rights.

Commit queued run and dispatch intent atomically. Use an outbox unless a queue proves equivalent on the chosen Postgres version. No external call in a transaction. Deduplicate registration and launch by scoped command ID. Fence late events by attempt. Distinguish queued, starting, running, succeeded, failed, canceled and reconciliation required. After a crash with uncertain launch, recover a receipt or show ambiguity. A missing lookup result, expired lease or dead worker alone cannot prove absence. Require a documented idempotency guarantee within its valid window or definitive absence with no delayed submission before retrying. Never blindly relaunch. Registering a file, completing execution and approving a revision are separate events.

Use a searchable catalog with stable IDs, human-readable logical names, immutable storage keys and content fingerprints. Keep bytes outside Postgres. Start with local storage, test migration to object storage later. Authorize streaming and downloads by resource, never arbitrary paths. Back up catalog and bytes together and rehearse isolated restore. Exclude provider credentials.

## Shared knowledge

Resolve permissions before retrieval. Include the current brief, protected constraints, selected editable baseline, explicit delta, rejected changes and relevant sources. Preserve authorship and revision on handoff. A child receives only the allowed subset and a bounded objective. Indexes are disposable. Do not turn raw conversations into shared facts. Test whether retrieval misses known examples before adding semantic infrastructure.

Use private HTTPS plus authenticated owner sessions, request protections and authorization on commands, streams and files. Never grant arbitrary host access via prompts, plugins or MCP. Scope callbacks, tool grants and audit records. Review host paths, secret handling, retention and reconnect behavior before connecting real accounts.
