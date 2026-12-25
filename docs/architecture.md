# Current architecture direction

**F01 implementation target.** The [board](board.md) controls scope. The [product contract](../PRODUCT.md) controls behavior. Use the [repository map](../README.md#repository-map) for file placement.

## One product, explicit owners

One independently running Node/TypeScript host owns one business. Keep SQLite local to that host behind a single writer. Persist work before dispatch. The personal host accepts only live requests. Automated test fixtures can explicitly enable a fake provider. Add a separate process or database service only for a demonstrated need. For the local demo the Mac shell manages host lifetime. A closed window and a full quit are distinct. A paired device can connect while the Mac app runs. An optional per-user launch agent runs the same host across desktop quits. The desktop attaches through a private readiness file under the existing supervisor lock. A Linux server does not require a Linux desktop app.

Keep commands, returned records and errors small and serializable. The same commands serve the UI and later authorized automation. Keep retry identity, draft recovery and model rules in shared TypeScript without UI imports. Desktop persists pending commands before transmission. Paired clients isolate pending commands in memory to avoid carrying them between hosts. Retry with their original scoped ID and reject changes to the associated payload. Reconcile external effects independently.

Try Expo for native mobile and a shared Inbox through React Native Web inside Tauri on Mac. Use desktop-specific controls for rich editing. Put microphone, file and notification access behind narrow platform functions only when needed. Keep an independent fake host for UI tests. No framework types, database handles or provider session objects in workspace contracts.

| Owner | Writes | Consumers use |
| --- | --- | --- |
| Identity and skills | Agent IDs, instruction revisions, package provenance, assignments | Exact authorized revisions |
| Connections | Account bindings, capabilities, credential references | Host-side adapter operations |
| Conversations and projects | Messages, work links, brief revisions, archive state | Authorized commands and projections |
| Execution | Run snapshots, attempts, events, delegation, usage | Receipts, progress and costs |
| Library and review | File identities, immutable versions, comments, decisions | Authorized reads and revision links |
| Knowledge | Evidence, scope, supersession, provenance | Filtered context with source references |
| Automations | Schedules, pause state, occurrence IDs | Same dispatch commands as manual work |

Domain functions receive immutable facts, clock values and IDs. Return transitions and intended effects. Application services validate inputs, authorize the actor and persist changes. Infrastructure implements ports. The client retains drafts independently of mounted views. UI owns layout, observes server snapshots and sends commands. No provider or database imports in domain modules. Reject dependency cycles, cross-module private imports and browser imports of host code in CI, including a failing fixture for each rule.

## Recovery across devices

Use one connection owner per client. Subscribe before fetching an authorized snapshot. Refresh on foreground, a gap or an intervening update. Separate [resubscription from command retry](https://github.com/pingdotgg/t3code/blob/adf6f4d11ae2c6dfd182823dd9a4199c2464df2f/docs/internals/09_connection-runtime.md). Rotate the history ID after restoring a backup and pause dispatch until missing receipts are reconciled. Scope caches to the owner and history.

A synthetic dropped reply produced one project with a stable ID and two with a new ID. A stale provider lookup also caused a duplicate launch. A single SQLite writer reduced measured draft p95 from over 220 ms to about 24 ms on one Mac. Repeat crash and restore tests on this writer before live use.

## Example · promote a conversation

1. Preview a proposed project name, selected messages, artifact revisions and instructions. A suggestion creates no project. Decline stays in chat.
2. Submit a command ID, source conversation and expected revisions. Check ownership of every reference. In one transaction create or link the project, new work thread, brief v1, provenance links and an idempotent response. A stale selection produces a readable conflict. Retry after lost response returns the same IDs.
3. Open the project by ID. Other devices can load it independently. Starting paid work is a distinct command. The direct conversation remains usable.
4. Finish by recording the outcome, registered outputs, unresolved issues and proposed learning. Archive only after persistence. Undoing a preference preserves history and excludes it from future context.

## Shared core, optional workbenches

A tab points to a stable resource ID and view type. A project can contain many resources. An analytics view can also open independently. Store disposable tab order, split sizes and focus separately from project data.

Start with reviewed modules compiled into the app. Each declares a stable type, version, supported resources, requested capabilities, entry view and fallback. Host supplies navigation, authorized data access, commands and design tokens. Server enforces every request. A module cannot grant itself permissions. Trusted in-process code is not a sandbox. Defer third-party execution until isolation, signing, data access and updates have a separate design.

Example: document view loads a revision and submits Markdown with expected base. Video view reads a permitted ranged stream and submits a timestamp against a revision. Both work full screen or beside chat. Neither module owns agent accounts. Disable one and its records, downloads and links remain accessible in the library. Invalid layout data resets the view only. Prove this with two real modules before publishing a plugin API.

Before declaring a contract stable, run an unchanged consumer against a redesigned shell. Verify old IDs, outcomes, unsupported capability handling, removal and reinstall. Favor additive fields. For breaking changes document migration, compatibility period and data recovery. Framework-specific views can require porting. Keep the public surface small and promise compatibility only for tested contracts.

Two independently authored browser fixtures exercised the same frozen picker and review panel across a sidebar and a mobile tab bar with an open shadow root. Switching shells, omitting and restoring the view preserved selection and revision-specific notes. The test detected an incorrect selected model. This verifies a small trusted DOM contract with in-memory state only. Repeat against the actual installed app before publishing an API.

Keep business configuration, media, personal identities, installed skills and secrets out of the redistributable core. Supply generic fixtures. A future owner should be able to choose modules and connect their own accounts without forking domain rules. Public release requires a license decision, privacy review and dependency notices.

## Project tools

The Mac trial uses ordinary local files. The authenticated host looks up the project from its ID, derives its folder from the immutable creation title and ID, and checks each requested filename. Only the user can import, inspect and insert results. FFprobe receives one open descriptor and a restricted format and protocol list. No shell commands or storage paths come from model output. Reuse established adapters before introducing a new extension protocol.

A separate shared library binds one owner-chosen folder by identity. The agent prompt and Tools sheet share names and descriptions from the contract. The host checks grants independently. Consultations receive no tool catalog. The client sends exact file revisions with either an explicit action or automatic selection. In automatic mode the host filters the registry by agent grants and file types. Only the draft handler can interpret a marked edit plan, using the same renderer and revision checks as explicit editing. An ordinary answer causes no render. The host validates the binding, type, count and revisions before preparing context and checks again before model submission and output. Document reading and draft editing use the same run, cancellation, model selection and usage accounting as chat. Only the video tool interprets a constrained edit list and renders local files. The host reports the saved output. A successful render carries no editorial approval. No agent identity is required. These are trusted built-in tools. For optional MCP tools, only the host reads the local allowlist. Each grant gives one agent one named tool, separately enabled for paired devices. Manual tools require owner review before insertion. Automatic calls need both the agent toggle and an explicit automatic grant. The host checks the paired flag using the authenticated request route, checks the grant again before each call, and limits a turn to three lookups. Automatic chats use isolated model requests without web search or raw command access. The client cannot choose the executable. The server runs as the owner and its read-only hint is a declaration, not isolation.

## Paired owner access

Owner opt-in starts a separate loopback listener through a private Tailscale Serve process. Remembered devices enable restart at login. The listener checks the expected HTTPS authority and browser origin. A one-use random invitation in the URL fragment is exchanged for a distinct bearer session. Temporary sessions stay in memory. For remembered native devices the host persists token hashes and identifying metadata, with per-device revocation. Only the desktop manages invitations, starts provider sign-in and opens Mac dialogs. Glyph Remote loads the host UI and stores access in the MacBook login Keychain. Native clients keep unsynced text per pairing and require review on recovery. State requests validate the whole serialized snapshot with an ETag so external profile edits count. Unchanged reads save network transfer but still cost host work.

Remote video links are separate from desktop links. Each read checks that the issuing session is still active. Revocation blocks subsequent requests. It cannot recall bytes already delivered or cancel accepted commands. Phone access is single-owner. Team roles and isolation between businesses remain out of scope.

## Collaboration and approvals

An owner can request one specialist consultation per live Claude or Codex chat turn on Direct or Paseo. Both calls share cancellation. The host checks the selected profile version and constructs a separate prompt without the lead’s history, project brief or tools. A specialist can receive a subset of the lead’s current workspace and project decisions and preferences. Each selected ID and version must match the authorized set. The lead’s existing revision checks cover those references through launch. The owner can inspect the advice attached to the lead’s reply. Completed usage is combined once, with unknown components left unknown.

In ordinary Paseo turns the lead can request a bounded batch through the same structured tool loop as Library and MCP. The host validates the full batch against named grants before launching isolated agents through the SDK. Each has its own attempt ID. The lead can request two distinct specialists total. Each can use one read from a separately delegated automatic MCP grant. Recheck tool version and host configuration before the read. No child receives the lead’s grants or delegation catalog. The same cancellation signal reaches all attempts. Persist observed assignments and excerpts on the parent reply. Interruption may leave an unconfirmed child, never replay it automatically. The main usage total folds child totals in once.

Finishing writes a versioned outcome and a conversation boundary. The host checks the last message and project version and rejects context changes while work is active. A fresh start keeps the earlier transcript readable and limits prompt construction to later messages.

Approvals are append-only by project and kind. Only current approved text and cut references go into new prompts. Cut revisions link to the earlier file and revision for usage totals. Sending sampled stills requires explicit selection each time and direct Codex. The host verifies the Library inputs before sampling and again before dispatch.

## Reviewed memory

Owner searches read Markdown under the bound Library’s Knowledge folder, or call an explicitly granted Basic Memory project through the existing MCP client. Project-bound grants accept only query text and the server supplies the project and result limit. Search results are untrusted excerpts. A saved excerpt starts as a proposal with an editable source line. No external index controls instruction activation or revocation.

The host appends revisions in SQLite, checks the expected version on writes and indexes current text with FTS5. Reply-derived entries retain a source message ID and start as proposals. Scope controls prompt inclusion. The owner can search all current entries from paired devices. Markdown export includes the full revision history on demand. A separate portable snapshot supports a previewed transactional restore. Missing source messages, missing scope targets and divergent revisions block affected entries. The FTS5 index is regenerated from SQLite.

Preview and dispatch share the selection rule for active workspace, agent and project preferences and decisions plus one explicitly attached fact. Messages record revision references. Replay stops at an exchange with a reference absent from the new selection. The host rechecks queued references before launch.

Project asset links live with the thread. Each edit checks the collection version. Library access still validates the folder and exact file revisions at use. The prompt includes roles and counts, with filenames gated by inventory access. Project titles may derive from private messages and stay out of the prompt. Changing supplied context invalidates session reuse.

## Project execution boundaries

The host derives project paths from the thread. No client or model may provide a native working directory. A host-only per-agent grant and the reviewed per-send mode are both required. Paired devices can use an already granted Workspace mode. Full access is host-only. Native turns bypass automatic lookups and session reuse. No native work is replayed on startup. A successful provider reply proves only that it replied.

Ordinary chat uses the existing bounded tool loop. Grants for new Markdown files, project media and proposed preferences are independent. The media catalog exposes numbered sources and references and delegates validation and rendering to the Library implementation. A saved asset selection version enters the reviewed prompt. Drafts use create-only writes. Memory proposals use the originating owner message and remain inactive until reviewed.

## Execution and recovery

Ordinary Paseo chats checkpoint the daemon workspace and agent identifiers immediately before sending. A restarted writer subscribes to the existing turn and checks its provider, model, workspace and client message ID. It requires a live completion event and matching final text. Missing evidence leaves the reply unconfirmed. This path never resends a prompt. Tool runs and consultations have multiple steps and stay outside this recovery path.

For the Mac trial, the host rebuilds the chat prompt and compares it verbatim at acceptance. Review is optional. A stale send fails. Selected file context is prepared separately on the host. Include the agent’s current instructions and skill text, the project brief, up to six complete live exchanges within 24,000 characters from this thread (same engine and provider by default, no history or cross-connection only on explicit selection), and the new request. Keep the submitted prompt in memory for one immediate delivery attempt. On a lost response, restart or delay beyond ten seconds, recover by original command ID. The writer either returns the committed receipt or reserves the ID against late delivery and the client restores the draft. An independent guard watches the writer connection and stops the live CLI process group if the writer disappears. A queued live request lost on restart is canceled. A launched request without evidence stays unknown until dismissed. Never relaunch it automatically. Token counts come from the CLI when available. Provider defaults and paid extra usage are outside the host’s control.

An agent import copies explicitly reviewed text into a new directory. Its ID derives from the command ID and name so retrying after a crash can recognize a matching staged profile. Tool access belongs to the local database. A version check rejects delayed changes and unfinished work blocks access changes. Both DMs and projects use the thread’s agent at send time. Owner-only chats keep direct selection. Local grants cover Library actions and optional direct Codex web search. They never travel with profile files. Search is disabled for file and specialist turns.

Paseo keeps an idle chat handle per thread for up to 15 minutes in the running host. Reuse requires the exact ordered reply IDs still in the reviewed history window and a matching model and instruction hash (including memory, approvals and tool context). The daemon must report the same idle, unarchived workspace and update time. A matching follow-up sends only the new request. A clean start sends the full reviewed prompt. Explicit history overrides, attachments, one-turn facts and consultations get isolated calls. Live text is provisional until the daemon confirms completion. A host restart discards handles and never resends an uncertain request. The personal host launches the separately installed service only when its setup marker exists. A consultation uses two isolated calls on the same engine with separate attempt IDs. The lead receives only the bounded advice excerpt. The host retains the project, transcript, tool selection and usage record. The direct process guard cannot guarantee remote cancellation in a separate daemon. Never retry or switch engines implicitly.

A playback link grants local bearer access to one library revision for up to two hours. Keep it out of prompts and logs. Revision requests must match an artifact from this thread, including the input order. The host checks the draft, edit list and sources before model work and before rendering. A revised cut gets new files.

Longer term, snapshot agent, skills, brief, baseline, selected context, harness, account, auth mode and requested model. Record observed model separately. Show mismatches or unknowns. Never switch billing silently. An adapter reports capabilities including cancellation and resume. Provider session IDs stay scoped to their account. An agent's skills confer no execution rights.

Commit queued run and dispatch intent atomically. Use the same SQLite transaction for the outbox. No external call in a transaction. Deduplicate registration and launch by scoped command ID. A creation receipt confirms acceptance only. Record evidence of turn start and terminal outcome separately. A closed session without a verified outcome requires reconciliation. Fence late events by attempt. Distinguish queued, starting, running, succeeded, failed, canceled and reconciliation required. After a crash with uncertain launch, recover a receipt or show ambiguity. A missing lookup result, expired lease or dead worker alone cannot prove absence. Require a documented idempotency guarantee within its valid window or definitive absence with no delayed submission before retrying. Never blindly relaunch. Registering a file, completing execution and approving a revision are separate events.

Use a searchable catalog with stable IDs, human-readable logical names, immutable storage keys and content fingerprints. Keep bytes outside the database. Start with local storage, test migration to object storage later. Authorize streaming and downloads by resource, never arbitrary paths. Back up catalog and bytes together and rehearse isolated restore. Exclude provider credentials.

## Shared knowledge

Resolve permissions before retrieval. Include the current brief, protected constraints, selected editable baseline, explicit delta, rejected changes and relevant sources. Preserve authorship and revision on handoff. A child receives only the allowed subset and a bounded objective. Indexes are disposable. Do not turn raw conversations into shared facts. Test whether retrieval misses known examples before adding semantic infrastructure.

Use private HTTPS plus authenticated owner sessions, request protections and authorization on commands, streams and files. Never grant arbitrary host access via prompts, plugins or MCP. Scope callbacks, tool grants and audit records. Review host paths, secret handling, retention and reconnect behavior before connecting real accounts.
