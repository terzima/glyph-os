# Glyph OS

A personal workspace where people can message their agents, turn selected conversations into projects and review the work together. The measure of progress is how much attention a finished result requires from its owner, at a quality they accept.

**Local prototype in development.** The Mac app starts in demo mode. Select a connection to send live messages. Private phone access is opt-in. This repository is private. No distribution license has been selected.

- [Product contract](PRODUCT.md) defines the experience and what can wait.
- [Architecture](docs/architecture.md) maps ownership, dependencies, recovery and workspace compatibility.
- [Testing plan](docs/testing.md) maps promises to failures we intend to catch.
- [Reuse decisions](docs/reuse.md) records candidates and the evidence required before adoption.
- [Engineering workflow](docs/workflow.md) describes ownership, model selection and review.
- [Work board](docs/board.md) is the current status and next proposed assignment.

## Try the Mac prototype

Use Apple silicon macOS 14+, Node 26 at `/opt/homebrew/bin/node` or `/usr/local/bin/node`, Xcode command line tools and stable Rust with Cargo. Run `npm ci --ignore-scripts`, then `npm run build:mac`. Open `dist/Glyph OS.app` or copy it into your Applications folder. The ad hoc signature is for local testing. Node must remain installed. The first build downloads locked dependencies.

1. Open a DM or use the plus button for a chat without an agent. Tap **Simulated** or the model under the composer. Pick a connected CLI or use **Sign in** and finish in Terminal and your browser. Return to **Connections** and refresh. Existing compatible sessions are detected. A missing CLI needs separate installation.
2. Expand a connected provider under **Model & usage**. Choose a specific model, enter an ID, or use the provider default. The last sent selection persists per thread. Send directly or use **Context** to review the chat text and change history for one send. History defaults to the same engine and provider, even when you switch models. **None** omits previous exchanges. **All connections** includes recent live exchanges across engines and providers for this request. Demo exchanges and other threads stay out. A selected project brief is always included. The CLI may add its own instructions. Only enter information you want that provider to handle.
3. Open **Settings** to change the local workspace name or **Add agent** to create a new profile and conversation. Click the agent avatar to edit the profile. Each agent lives in `~/Glyph OS/Agents/<id>/` with `agent.json`, `AGENTS.md` and `skills/<id>/SKILL.md`. Edit those files directly or copy the folder to another tool. For example, run `cd "$HOME/Glyph OS/Agents/doug" && codex` to use that directory’s instructions. Other tools may need a mapping for skills or metadata. Files in `automations/` are listed only. Back up the folders separately.
4. Choose **Start project** in the conversation header. Select the messages you want, edit the brief, and accept. Creating a project sends nothing. Open the project and send a follow-up to work on the brief.
5. Open **Files** in a project. Choose **New script** or edit an existing Markdown document. Saving an edit creates a new version. Import text or subtitles up to 64 KiB or a recording up to 512 MiB. **Details** uses local FFprobe to inspect technical properties only. Review the result and insert it into a draft if useful. **Save a reply** creates a new Markdown file. Files live in `~/Glyph OS/Projects/` under the project title and ID. Back up this folder separately. Keep the folder name intact.

6. Open **Library** in any conversation. **Choose folder** binds an existing folder on this Mac or a mounted drive. The default is `~/Glyph OS/Library`. Switching folders leaves files in place. Add files by dropping them into Library, choosing them in Finder, or placing them directly in that folder and pressing **Refresh**. Only supported files at the top level appear. Imports copy files and refuse duplicate names. The media upload limit is 8 GiB per file.
7. Pick **Read documents** or **Make a draft**, select inputs in order and choose **Use in next message**. Send directions to a live model. Documents include their names and text. Video sends format, timings and available speech, including matching subtitle text. The model cannot see the picture. The selection clears on send. Previous replies may still be in conversation history.
8. Drafts require FFmpeg and FFprobe in a Homebrew bin folder. Optional local faster-whisper uses `~/.local/share/glyph-os/speech/env/bin/python` and `~/.local/share/glyph-os/speech/model` (a local model directory). Recognition covers up to the first 15 minutes per clip. Check timings. Give explicit times for silent footage. Use **Review draft** to watch the new MP4. Choose **Comment here** at the issue, add a note and choose **Prepare revision**. Check the message and send to make a separate cut from the original inputs. **Show in Finder** also works for external playback. Keep its JSON edit list and any generated SRT subtitles with the originals.

**Model & usage** totals completed live replies in the current thread. One project per deliverable keeps its costs together. Estimates are stored at reply time. Claude supplies an estimate when available. For supported Codex models we apply [standard API text rates](https://developers.openai.com/api/docs/pricing/) dated 2026-12-23 to measured tokens using the reported model or the selected ID. Unknown prices are excluded with coverage shown. These figures exclude external work and are not a bill.

### Connect a phone

1. Keep the Mac awake with Glyph running. Connect both devices to the same trusted [Tailscale network](https://tailscale.com/kb/1312/serve). Private HTTPS must already be available and port 9443 unused. No public Funnel is required.
2. In Mac **Settings → Phone access**, choose **Enable and pair**. Scan the QR code with your phone camera and tap **Connect** in the browser. An installed native client accepts the full link instead. Each link expires after two minutes or one use. Creating a new link replaces the previous invitation.
3. Open an agent from Chats. Both devices work against the same host. Sign-ins, choosing the Library folder and Finder stay on the Mac. Use the browser for phone uploads. Unsynced phone edits and sends are memory-only. Wait for confirmation before closing.
4. Use **Turn off and revoke all** on the Mac to end all phone access, including outstanding invitations. Quitting Glyph also ends it. Disconnecting from a phone while offline clears that device’s saved access only. Already dispatched work can finish.

Treat the link like a password. A paired device acts as the owner and can read private history, change agents, use tools and incur provider charges. Pair only your own devices. Browser sessions last for that tab. Native credentials use device storage. Access is temporary and requires a new pairing after Mac host restart.

Native development uses Expo. With the appropriate local SDK and signing setup, run `npx expo run:ios --device` or `npx expo run:android --device` in a development checkout. Generated projects and exported bundles alone do not install the app.

### Shared memory

Open **Memory** in a conversation. Add a note directly or select a reply, trim it and activate the proposal after review. Active preferences and decisions follow the workspace, agent or project you choose, even with chat history off. For a fact, choose **Use in next message**. Only one fact can travel with a message.

**Edit → Earlier versions** lets you reuse old text while keeping the current scope and status. Revoking an entry stops automatic inclusion. History replay stops at an exchange that relied on a now-excluded revision. Existing chats, briefs and copies already sent to providers remain intact. Paired devices have owner access to search entries across scopes, including revoked ones.

Choose a Library folder on the Mac, then use **Memory → Export all versions** to write a new Markdown archive under `Brain/`. It includes proposed and revoked versions too. The host keeps the working records in SQLite. The export is a snapshot with no automatic sync or import.

### Bring an agent from another workspace

In **Settings → Import agent folder**, choose a trusted directory with a top-level `AGENTS.md`. Review the instructions, name, role and individual skills, then import. Glyph copies only the reviewed instructions, name, role, emoji and selected `skills/<id>/SKILL.md` texts. The original stays in place. Referenced scripts, other settings, automation files and credentials in unrelated fields are skipped. Check the text itself for secrets and unexpected instructions. Every selected skill goes into this agent’s live prompts.

Open the agent’s avatar → **Tools**. New and imported agents start with Library tools off. Enable each tool separately. Changes take effect immediately across that agent’s chats and projects. Existing agents retain their previous tools on upgrade. Each request still requires choosing files. These controls govern Glyph Library actions only. They cannot restrict provider software or revoke information previously shared.

### Optional local Paseo connection

Direct connections need no Paseo installation. To try the separate service from this checkout, install once and run the foreground launcher on the Mac.

```sh
npm install --prefix "$HOME/.local/share/glyph-os/paseo" --ignore-scripts --no-audit --no-fund --save-exact @getpaseo/client@0.22.4 @getpaseo/server@0.22.4
node scripts/paseo.mjs
```

Reopen **Model & usage**, select **Paseo**, choose Codex or Claude and enter an exact model ID. Paseo controls accounts, billing and retained request history. Check its settings before sending. Tools and relay are disabled in the dedicated service. Codex can still read local files before a tool attempt fails the turn. Only use this with a trusted local setup. Stopping or disconnecting may leave work running. Check before repeating a request.

Return to **Direct** and choose a model to switch back. Stop the launcher with Control-C. It removes its connection and configuration files on normal shutdown. After a crash, check that the service is stopped before moving aside stale `connection.json` and `service/config.json` in the installation folder. Preserve any history you need.

### Personal account limits

The app invokes [Codex](https://developers.openai.com/codex/auth), [Claude Code](https://code.claude.com/docs/en/headless) and optionally [Antigravity CLI](https://antigravity.google/docs/cli/headless/) on this Mac. Lookups check `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` and `~/.local/share/glyph-os/bin`. Sign-in runs the provider’s own CLI. This affects other tools sharing that CLI login. Glyph stores no OAuth secrets. No API-key fallback is offered. Provider-side paid extras or overages can still apply.

Google users should select a personal account. The [quota check](https://antigravity.google/docs/cli/commands/usage/) excludes API-key mode and cannot establish the exact plan. Global Google hooks block chat. Local CLI customizations, history and provider retention policies may apply. Use trusted installations. This build is for personal evaluation. Review [Claude Code terms](https://code.claude.com/docs/en/legal-and-compliance) and other provider restrictions before distribution.

Closing the window keeps the host running. Quit with Command-Q. Reopen from the Dock to restore a hidden window. Data is local to `~/Library/Application Support/local.glyph.os`. The saved port preserves browser drafts and settings. If it stays busy, quit the conflicting process and reopen. For a separate trial use `GLYPH_TEST_DATA` with a new absolute directory when invoking the executable directly. Avoid editing the same draft on multiple clients. The last saved edit wins.

Before upgrading an existing database Glyph saves a local `glyph.sqlite.v<old-version>-*.backup` in the data folder. It contains private conversations. Before an upgrade, quit and copy the entire data folder and previous app together. Roll back by quitting and restoring the matching pair. Keep the newer data intact separately. A database from a newer schema is rejected. Phone pairings expire when the host exits.

## Repository map

Create each directory with its first working feature. Keep related behavior and its tests together.

| Location | Responsibility |
| --- | --- |
| `host/<feature>/` | Authorize commands, enforce business rules and persist outcomes. Keep database migrations under `host/migrations/`. |
| `client/<feature>/` | Shared device behavior and screens. Keep rendering imports out of state and recovery logic. Platform-specific files live beside the feature. |
| `contracts/` | Only records and messages exchanged across the host boundary. |
| `desktop/` | Mac wrapper and operating system integration. |
| `tests/journeys/` | Only tests spanning multiple features or processes. |
| `scripts/` | Repeatable repository checks and supported tooling. |

Give a new workspace one feature name across these locations. Keep private helpers local until a second consumer needs the same behavior. [Close out the work](docs/workflow.md#retire-work-in-the-same-change) before adding another plan or tool.

## Check this checkout

Run `npm test` for the full local host and browser checks. Use Node 26 (tested with 26.14.0) and npm 11.21.3. Run `npm ci --ignore-scripts` from the repository root. `npm run lint` checks strict TypeScript, forbidden imports and cycles. `npm run check` also runs the documentation checks and host tests. `npm run test:journey` exports the web client and runs isolated browser scenarios with an installed Google Chrome. Tests must use temporary data, separate from the Mac app.


Run `node scripts/check.mjs` with Node 26 from the repository root. It checks local Markdown file links, the README index of guides under `docs/` and the journey register, including nonignored new files. It skips anchors and external URLs. Run `.githooks/pre-commit` for the staged snapshot and Git whitespace checks. For staged source changes the hook also runs lint on the working tree. A clean checkout is the final integration check.

To enable automatic checks in a fresh clone, inspect `git config --get core.hooksPath` and existing hooks first. If unused, run `git config --local core.hooksPath .githooks`. To remove that setting, run `git config --local --unset core.hooksPath`. [Local Git hooks](https://git-scm.com/docs/githooks) can be bypassed. Repeat the checks in CI when a remote exists.

Start a new coding session with [AGENTS.md](AGENTS.md). A working prototype, an integration verified against a real account and an owner-approved workflow are different milestones.
