# Glyph OS

A personal workspace where people can message their agents, turn selected conversations into projects and review the work together. The measure of progress is how much attention a finished result requires from its owner, at a quality they accept.

**Local prototype in development.** New chats can use any agent or no agent. Choose a live model before sending. Older simulated replies stay labeled in history. Private phone access is opt-in. Glyph OS is licensed under [Apache 2.0](LICENSE). Dependencies and optional tools retain their own licenses. See [third-party notices and checks](docs/reuse.md#license-checks).

- [Product contract](PRODUCT.md) defines the experience and what can wait.
- [Architecture](docs/architecture.md) maps ownership, dependencies, recovery and workspace compatibility.
- [Testing plan](docs/testing.md) maps promises to failures we intend to catch.
- [Reuse decisions](docs/reuse.md) records candidates and the evidence required before adoption.
- [Engineering workflow](docs/workflow.md) describes ownership, model selection and review.
- [Work board](docs/board.md) is the current status and next proposed assignment.

## Marketing workspace

Choose **Marketing** in the desktop sidebar or **Workspaces** from Chats on a phone. **New video** opens a project conversation with the selected agent. **Add existing** groups an existing project without moving its files. Removing it from Marketing returns it to Projects.

**Download MP4** in chat or the download arrow next to an MP4 in Library requests the exact file revision using the same checked bytes as playback. Mac apps save to Downloads. Installed mobile clients hand the temporary file link to the system browser. New draft replies include video dimensions, orientation, frame rate and video bitrate when available.

Use **Add footage** in Video review, select clips or references and choose **Save to project**. **Comment here** pauses playback and adds the filename and time to your unsent message. Open **Review draft** for detailed notes and approval. On wider screens **Hide chat** expands the viewer and **Show chat** restores the conversation. A new timestamp comment brings chat back. Live activity stays visible while the agent works. The sidebar button remembers your preference on that device.

## Try the Mac prototype

Use Apple silicon macOS 14+, Node 26 at `/opt/homebrew/bin/node` or `/usr/local/bin/node`, Xcode command line tools and stable Rust with Cargo. Run `npm ci --ignore-scripts`, then `npm run build:mac`. Open `dist/Glyph OS.app`. To keep a single installation elsewhere, symlink `.local/mac-output` to the preferred existing directory before building. Quit Glyph OS before updating. Reuse that directory for every build. A disconnected drive or conflicting `GLYPH_OUT` stops the build. The ad hoc signature is for local testing. Node must remain installed. The first build downloads locked dependencies.

1. Open a DM or use the plus button for a separate chat. Select an agent or **No agent**, then tap **Choose model** or the model under the composer. Pick a connected CLI or use **Sign in** and finish in Terminal and your browser. Return to **Connections** and refresh. Existing compatible sessions are detected. A missing CLI needs separate installation.
2. Expand a connected provider under **Model & usage**. Choose a specific model, enter an ID, or use the provider default. The last sent selection persists per thread. Send directly or use **More** to review the chat text and change history for one send. History defaults to the same engine and provider, even when you switch models. **None** omits previous exchanges. **All connections** includes recent live exchanges across engines and providers for this request. Historical simulated replies and other threads stay out. A selected project brief is always included. The CLI may add its own instructions. Only enter information you want that provider to handle.
3. Open **Settings** to change the local workspace name or **Add agent** to create a new profile and conversation. Click the agent avatar to edit the profile. Each agent lives in `~/Glyph OS/Agents/<id>/` with `agent.json`, `AGENTS.md` and `skills/<id>/SKILL.md`. Edit those files directly or copy the folder to another tool. For example, run `cd "$HOME/Glyph OS/Agents/doug" && codex` to use that directory’s instructions. Other tools may need a mapping for skills or metadata. Files in `automations/` are listed only. Back up the folders separately.
4. Choose **Start project** in the conversation header. Select the messages you want, edit the brief, and accept. Creating a project sends nothing. Open the project and send a follow-up to work on the brief.
5. Open **Files** in a project. Choose **New script** or edit an existing Markdown document. Saving an edit creates a new version. After a restart, reopen the same file or New script to recover local text on the host or a paired native device. Import text or subtitles up to 64 KiB or a recording up to 512 MiB. **Details** uses local FFprobe to inspect technical properties only. Review the result and insert it into a draft if useful. **Save a reply** creates a new Markdown file. Files live in `~/Glyph OS/Projects/` under the project title and ID. Back up this folder separately. Keep the folder name intact.

6. Open **Library** in any conversation. **Choose folder** binds an existing folder on this Mac or a mounted drive. The default is `~/Glyph OS/Library`. Switching folders leaves files in place. Add files by dropping them into Library, choosing them in Finder, or placing them directly in that folder and pressing **Refresh**. Only supported files at the top level appear. Imports copy files and refuse duplicate names. The media upload limit is 8 GiB per file.
7. Pick **Read documents** or **Make a draft**, select inputs in order and choose **Use in next message**. Send directions to a live model. Documents include their names and text. Video sends format, timings and available speech, including matching subtitle text. For one message, **More → Share sample frames** sends up to 24 stills to the selected Claude or Codex connection. Changing provider or switching between direct and Paseo requires choosing again. Paseo can retain images on the host Mac. The full video and its audio stay local. Fast action between samples can be missed. The selection clears on send. Previous replies may still be in conversation history.
8. For titles and captions, attach your clips and ask for the wording or speech captions. For a backing track and timed sound cues, include up to eight MP3, WAV or M4A files you have rights to use. Ask for paper-and-ink cards, wipes or ink marks with timing and placement. The local audio report measures integrated loudness and true peak and flags cuts inside recognized words when cached timings exist. Listen to the joins before approving. Drafts require FFmpeg and FFprobe in a Homebrew bin folder. Optional local faster-whisper uses `~/.local/share/glyph-os/speech/env/bin/python` and `~/.local/share/glyph-os/speech/model` (a local model directory). Recognition covers up to the first 15 minutes per clip. Check timings. Give explicit times for silent footage. Use **Review draft** to watch the new MP4. Choose **Comment here** at the issue, add a note and choose **Prepare revision**. Check the message and send to make a separate cut from the original inputs. **Show in Finder** also works for external playback. Keep its JSON edit list and any generated SRT subtitles with the originals.

In a project, select sources and inspiration references in **Library** and choose **Save to project**. Up to 16 revision links follow the project across devices. Select them again under **Project assets** to attach them. Review changed versions under **Manage**. Removing links leaves the originals alone. Search filters filenames.

**Activity → Usage** groups work by task or model over 7 days, 30 days or all time. Specialist costs are included once. **Model & usage** covers the current thread. One project per deliverable keeps its costs together. Estimates are stored at reply time. Claude supplies an estimate when available. For supported Codex models we apply [standard API text rates](https://developers.openai.com/api/docs/pricing/) dated 2026-12-23 to measured tokens using the reported model or the selected ID. Unknown prices are excluded with coverage shown. These figures exclude external work and are not a bill.

### Review and hand off work

Tap the microphone beside Send to start dictation. Tap it again to stop and append the transcript to your draft. Pause and resume are available while recording. Your Mac transcribes up to ten minutes per recording using the same local speech setup as video. Edit the text in the composer and send when ready. A video transcription already running can delay dictation. Temporary recordings are removed after processing, but a forced shutdown can leave a private temporary file.

Open **Handover / finish** to carry a project into a fresh session. Ask for a summary of decisions, files and next steps in chat, then choose **Use last reply** or write your own. Review the text before saving. **Save handover and start fresh** keeps the project open and includes the handover on every connection you choose, including after restart. Earlier messages stay readable. Reopen the same panel to export a saved handover as a standalone Markdown file in Project Files. Export creates a copy. Editing the copy does not change future prompts.

**Finish and archive** saves your written outcome and archives a project. Reopen with **Start fresh** to carry forward the outcome, brief, approved versions and applicable memory while excluding the previous discussion. You can bring back earlier context. Archiving without finishing also lets you resume with the original context. Closing a tab changes only that device’s view.

In a project, approve the saved version in the document editor or the playing cut in **Review draft**. Each project holds one current document and one current cut. Approving another version replaces that baseline and keeps the record. Fresh prompts include approved text and cut metadata. Open the approved cut to revise from its exact edit list. Review shows usage for the linked successful cuts, excluding other chat, unlinked work and failed attempts.

For a second opinion, choose **Consult** in an agent chat using Claude or Codex on either engine. Check the named specialist and model before sending. Both calls stay on the chosen engine. A saved Direct consultation preference takes priority in Direct chats. Otherwise the specialist uses their last Claude or Codex DM model on that engine when available, then the current model. In Paseo, **Choose a different specialist model** overrides that choice for a single consultation. The specialist gets their profile and your question. Select **Share** beside individual active workspace or project instructions to include them. Agent-only instructions and facts stay with the lead. The lead gets up to 16,000 characters of their advice. There is no further delegation or Library access on that turn. **View advice** shows what the lead received. Completed consultations include both calls in usage when reported. Interrupted calls can still consume quota.

### Highlight spoken words

On the host Mac, install Google Chrome and local Whisper alongside FFmpeg. Review the [Remotion license](https://www.remotion.dev/license) before installing this optional renderer. Run `npm run remotion:setup` from the checkout to install or refresh it under `~/.local/share/glyph-os/remotion`. Plain drafts work without it.

With **Make a draft** enabled, select the speaking clip or use saved project media. Ask for yellow word highlights on a dark background and specify any opening title. The host times speech locally, renders transparent caption states with Remotion and saves the style in the edit list. Review the wording before publishing. A matching sibling SRT can correct individual words. Ambiguous rewrites require review. Each source must fit within 15 minutes and the draft within 10 minutes and 2,400 words.

Ask for a **high-quality export** to reduce compression for the final cut. This usually takes longer and creates a larger file. The output dimensions stay the same. Text and graphics use lossless temporary video on the Library drive before the final encode. Leave extra room for these files. In the desktop viewer choose **Actual size** to inspect edges and scroll around the frame, then **Fit video** to return at the same time.

With **Compare draft frames**, ask to inspect the title or captions at a specific draft time. The detail view sends a 720 × 384 crop of the center of that text area at native resolution alongside a scaled source overview. The combined PNG avoids another JPEG encode. The model may still resize its input.

To adjust quiet speech, ask for a loudness target between −24 and −14 LUFS. This applies to the final mix, including any background audio. The measured level in the render report can differ from the target. Omitting a target preserves the existing mix.

### Work from ordinary chat

Use **Settings → Permissions** to open an agent’s tools. The same controls are under the agent avatar. Settings also groups device preferences, agents, provider connections, storage and usage. A granted tool is available to the model, including on a paired device. Grant access only to trusted agents and material.

1. Turn on **Project media** and the specific Library capabilities you want, such as **Make a draft** and **Analyze footage**. In a project, select sources and optional references in Library and use **Save to project**. Ask for an edit in chat. The host checks the saved revisions before using them. The working files stay in the Library. Review the returned draft before accepting it.
2. **Save new Markdown drafts** lets an agent create a new file under project Files. Existing filenames are protected. **Suggest preferences for your review** saves a proposal linked to the request. Review it in Memory and activate it to use it in later chats.
3. Each of these permissions is optional. Automatic tools can continue an eligible Paseo chat, disable direct web search for that turn and may incur multiple model calls. The model chooses when to invoke them. They can write within their grants without another confirmation. Disable grants when working with untrusted content.

For visual review, enable **Project media** and **Compare draft frames** for a trusted agent. Use a Paseo model in project Chat. The agent can send up to three labeled draft/source JPEG pairs per check to that model, including on a paired device. The provider and Paseo may retain them. This applies to the newest cut or a named draft in this project whose original revisions are still saved. A new render can be checked in the same turn. For a specific check, give the agent the times in the draft. The host records the filename and pair count. These are sampled SDR views, so an agent cannot certify HDR playback, every frame, or the appearance on a particular screen.

For lifted midtones on iPhone HLG footage, ask for the contrast look. The edit option `hlgLook: "contrast"` applies perceptual tone mapping and lowers midtones before adding titles and captions. It leaves SDR and PQ clips alone.

### Persistent agent workspaces

On the host Mac, use **Agent → Tools → Mac access → Full access everywhere** to enable both projects and personal conversations for one agent. You can also grant either scope separately. Full access runs commands with your Mac account’s permissions. It defaults on for eligible local Paseo messages until revoked. Use the **Full Mac access** button above the composer to switch it off or on for that conversation. This override is stored locally. Clearing app storage resets it.

**More** offers a different mode for a single send, history settings and an optional prompt preview. Attachments, consultations, paired devices and direct connections never inherit full access. Native runs start fresh with provider tools alongside the agent’s enabled Glyph tools. For a reviewable draft, save the footage as project sources and ask for an edit. Files created by a shell command alone are not automatically registered as drafts. Personal runs use the agent folder under ~/Glyph OS/Workspaces.

### Native execution in a project

Native project runs use the project Files directory. Saved project media can stay selected. Stop active work before changing permissions. Check files after cancellation or interruption before retrying.

- **Workspace** requests provider sandboxing for project writes and restricts shell networking. It can modify existing files. It does not guarantee privacy of local reads. Codex workspace runs are refused with certain existing rules or integrations that can bypass write restrictions.
- **Full access** requires a local agent grant on the host. Commands can affect anything the signed-in Mac user can access. Use only with trusted prompts, history and project contents. Revoking access cannot undo changes or guarantee termination of background processes.
- The daemon denies additional permission requests. There is no mid-turn approval dialog. Glyph tools use a per-message MCP connection. Workspace restrictions apply to native commands. Independently granted Glyph tools can read shared notes or write drafts to the selected Library. Open project Files to view outputs from native commands.

### Delegate through Paseo

Open the lead’s avatar → **Tools → Paseo · automatic delegation**. Enable each person they may ask. Choose a Paseo model for the lead. In an ordinary chat, try “Ask Lola for two opening lines and Felix for a measurement plan. Bring me one recommendation.” The lead decides whether to delegate. To require a particular specialist use **Consult** instead. Attachments and manual consultations run separately.

The lead can send up to two specialists a brief, once each, in parallel or sequentially. Briefs can include information from the conversation. Each specialist gets their profile and skills, uses their default Paseo model if set and otherwise follows the lead. They receive no automatic transcript, file access, memory or further delegation. To authorize a read, enable Automatic MCP on the specialist and set both `"automatic":true` and `"delegated":true` on that specialist’s MCP entry. Paired access also needs `"paired":true`. This allows the result to inform the lead’s answer. Only one MCP call can run at a time on this host.

Automatic delegation starts isolated sessions. A turn can use four lead calls and two calls per specialist including one lookup each. Specialist responses sent back to the lead are limited to 6,000 characters each. Inspect **Details** for assignments, results and available usage. The main total includes specialists. **Activity** in the sidebar shows active work, recent replies and failures. Stop there to cancel the whole turn. If interrupted, verify the outcome in Paseo before trying again.

Use **Files → Save a reply** in a project to keep an individual answer as Markdown, or **Memory → From a message** to propose a lasting note. Copy preserves original Markdown. On Mac, external links are copied for opening in a browser.

### Optional background host

For a Mac that stays awake and logged in, put the built app in Applications, quit it, then run `node scripts/launch-agent.mjs install` from this checkout as the owner. Use `status` to check loading, `print` to inspect the job and `uninstall` to return to standalone mode. The login agent runs the host independently. Command-Q then quits only the desktop UI. If the host restarts, quit and reopen the desktop to reconnect. This does not keep a sleeping Mac awake or replay interrupted model requests.

### Connect a phone

1. Keep the Mac awake with Glyph running. Connect both devices to the same trusted [Tailscale network](https://tailscale.com/kb/1312/serve). Private HTTPS must already be available and port 9443 unused. No public Funnel is required.
2. In Mac **Settings → Phone access**, choose **Enable and pair**. Scan the QR code with your phone camera and tap **Connect** in the browser. An installed native client accepts the full link instead. Each link expires after two minutes or one use. Creating a new link replaces the previous invitation.
3. Open an agent from Chats. Both devices work against the same host. Sign-ins, choosing the Library folder and Finder stay on the Mac. In the native app, add one file or video at a time from Files or Photos. Keep the app open until the transfer finishes. Check for a completed import before retrying after an interruption. With a saved pairing, the native app offers unsynced text for review after restart. It never resends it automatically. Files can be included in device backups. Storage failures and closing browser tabs can lose drafts. Wait for confirmation before closing.
4. Use **Turn off and revoke all** on the Mac to end all phone access, including outstanding invitations. For individual devices use their revoke control. A remembered device can reconnect after the host restarts. Disconnecting from a phone while offline clears that device’s saved access and local drafts only. Already dispatched work can finish.

Treat the link like a password. A paired device acts as the owner and can read private history, change agents, use tools and incur provider charges. Pair only your own devices. Browser sessions last for that tab. Native credentials use device storage. Access is temporary unless you use **Pair and remember** and paste the link into an installed app. This also enables private access on subsequent host starts. If revocation fails to save, retry before restarting the host.

For a standalone iPhone or iPad build, use a Mac with Node 26, full Xcode, CocoaPods and a signing team. In the source folder run `npm ci --ignore-scripts`, then `bash scripts/ios-release.sh check` and `bash scripts/ios-release.sh prepare`. Follow the printed steps to select a team in Xcode and install a Release build on each connected device. Android development requires its local SDK and `npx expo run:android --device`. Generated projects are disposable. Native bundles alone cannot be installed.

Native development uses Expo. With the appropriate local SDK and signing setup, run `npx expo run:ios --device` or `npx expo run:android --device` in a development checkout. Generated projects and exported bundles alone do not install the app.

### Connect a MacBook

Use **Glyph Remote.app** on an Apple silicon MacBook. Build it with `bash desktop/build-remote.sh` or copy the ad hoc signed app from the Mini. On the Mini enable phone access, choose **Pair and remember** and paste the fresh link into Remote. It uses the Mini’s workspace and login Keychain on the MacBook. Close the window to hide it. Quitting can lose unconfirmed text. To remove access, revoke the MacBook on the Mini.

### Shared memory

In **Agent → Tools → Memory**, choose **Auto-save** to let an agent activate its own preferences during ordinary chat and project turns. Ask it to remember a rule. Check the confirmation and review, edit or revoke it in **Memory**. Choosing **Suggest preferences** instead requires activation and leaves existing entries intact. Explicit tool runs, attachments and delegated turns do not offer this save tool. Use **Memory** directly on those turns. Saving a preference changes future prompts for that agent. It does not write to shared Markdown or grant tools.

Enable **Recall earlier chats** in an agent’s Tools to let it look up a previous exchange by a distinctive phrase such as “Cut B”. In ordinary chat the agent can request up to five matching exchanges per lookup from its own recent conversations. The default keeps the same provider and route. **More → All connections** permits other connections for this turn. **None** disables lookup. Attachments and specialist consultations use separate paths. Ask in ordinary chat first or use saved project media.

For a lasting rule across agents, choose **Memory → From a message**. Search all chats by phrase or title, select a source, choose **Everywhere** and save a decision or preference for review. Search itself stays local. Only activated entries become shared memory.

Open **Memory** in a conversation. Add a note directly or select a reply, trim it and activate the proposal after review. Active preferences and decisions follow the workspace, agent or project you choose, even with chat history off. For a fact, choose **Use in next message**. Only one fact can travel with a message.

**Edit → Earlier versions** lets you reuse old text while keeping the current scope and status. Revoking an entry stops automatic inclusion. History replay stops at an exchange that relied on a now-excluded revision. Existing chats, briefs and copies already sent to providers remain intact. Paired devices have owner access to search entries across scopes, including revoked ones.

Choose a Library folder on the Mac, then use **Memory → Export all versions** to write a new Markdown archive under `Brain/`. It includes proposed and revoked versions too. The host keeps the working records in SQLite. The export is for reading. For transfer use **Save snapshot**, copy the unedited `Memory-snapshot-*.md` to the destination Library’s `Brain/` folder, then **Restore snapshot** and review the preview. Existing conflicts and missing targets are protected. Notes tied to absent replies, agents or projects may be blocked. This transfers memory only. Snapshot restore is manual.

Glyph also keeps readable Markdown copies up to date. **Project status.md** in each project records the brief, sources, references, approvals, decisions, handover and outstanding checklist items reported by the agent. **Learned preferences.md** stays in the individual agent’s folder. With Basic Memory configured, **Glyph OS decisions and preferences.md** in the shared notes folder contains only active company-wide preferences and decisions. No transcripts, proposals or facts are exported in these automatic copies. Changes to copies do not update Glyph. Rename an edited copy to allow refresh. Any copies you keep retain their contents after revocation.

An agent with Save preferences can remember an explicit request for itself. Inferred preferences and proposals for the current project or the whole company wait for your review in **Memory**. Activating a company decision makes it available across projects and agents.

#### Bring notes into Memory

**Agent avatar → Tools → Search Knowledge** allows automatic searches of Library/Knowledge during ordinary chats. A search shares up to five matching excerpts with the provider. It excludes Brain and does not activate new memory. Automatic Library search also shares saved project source and reference names. With that permission off, the project context shows counts only. Use **More** to inspect the prompt. Agents receive a short guide to the app and the current conversation. They have no screen access.

**Memory → From notes** searches the **Knowledge** subfolder of the Library you selected. Put Markdown notes there, including nested folders. An empty search lists up to 20 notes. Search matches a phrase in the filename or body. Paired owner devices can read this folder. Use a dedicated folder with notes you intend to share. Glyph skips hidden files, links and files over 256 KiB. Each scan stops at 5,000 entries, eight levels or 32 MiB.

**Review excerpt** copies a passage with an editable source line. Trim the text, choose a scope and save a proposal. Activate it when ready. A changed or deleted file won’t update the saved copy. Revoke or edit the copy in Memory. Keep archives under **Brain** separate from searchable notes.

#### Set up a portable shared brain

Choose a dedicated folder for Markdown that all participating agents may search. Keep private conversations, secrets, agent profiles, retired notes and memory exports outside it. The Mac host needs Python 3 and uv. Start Glyph OS once so its data folder exists. From the checkout run

```sh
npm run brain:setup -- --notes "$HOME/Company/Shared Brain" \
  --runtime "$HOME/Company/Basic Memory" \
  --host "$HOME/Library/Application Support/local.glyph.os" \
  --paired doug lola felix stella
```

Replace the paths and agent IDs for your installation. Omit `--paired` for Mac-only access. Use a new runtime directory. Setup installs Basic Memory 1.1.0 and downloads the BGE small English model. The search process runs locally. On each lookup it checks the shared folder and reindexes changed copies before searching. It ignores hidden paths and symlinks. Keep each Markdown file below 256 KiB and the collection below 32 MiB. For large imports run setup again before searching so indexing has time to finish.

- **Memory → From notes → Shared brain** searches manually. Review any excerpt before turning it into an instruction. Updates to the file do not alter activated copies.
- **Agent → Tools → Automatic MCP** allows a model to request excerpts during chat and native execution. With an approved Basic Memory connection, a single-agent message can also retrieve up to three matching excerpts automatically (4,500 characters total, up to five seconds of waiting). The lookup runs after submission. Choose **None** to skip the automatic search for that message. Check all approved MCP tools first. This switch affects every automatic grant for that agent and takes precedence over direct web search. Attachments and specialist turns follow separate access rules.
- Edit Markdown directly. Searches use the live folder on the next request. Removing a file does not retract excerpts already used in conversations. Remove the relevant `brain-…` grant from the private host `mcp.json` to revoke access.
- Back up the notes. To move to another machine, copy the notes and rerun setup with a fresh runtime and new paths. To change search engines, replace the search grant and its result adapter. Original Markdown needs no conversion. The index and model cache are disposable. Glyph’s chat history and reviewed memory remain in the host database and have their own backup procedures.

For optional ranked search, use an existing [Basic Memory local project](https://docs.basicmemory.com/local/cli-basics) with the Mac’s MCP setup described below. Tested with Basic Memory 1.1.0. Add an entry like this to the existing tools list, substituting your executable path, local project and agent ID.

```json
{"id":"brand-notes","agent":"lola","label":"Search brand notes","tool":"bm_search","project":"brand","command":"/absolute/path/to/basic-memory","args":["mcp"]}
```

Open that agent’s chat, choose **Memory → From notes**, enter a query and press **Basic Memory · brand**. Glyph requests five results for that project. The project can live outside the Library. Keep Basic Memory’s index current and review excerpts for stale information. Its first local setup can require a model download. Basic Memory may add metadata when indexing, so use a copy for originals that must stay unchanged.

The grant above allows manual searches on the Mac. For phone access add `"paired":true`. For agent lookups also add `"automatic":true` and enable **Automatic MCP** for the agent. Automatic results go directly to the model as unverified context. They never activate a preference by themselves. Removing the grant stops future searches and leaves reviewed copies intact.

### Bring an agent from another workspace

In **Settings → Import agent folder**, choose a trusted directory with a top-level `AGENTS.md`. Review the instructions, name, role and individual skills, then import. Glyph copies only the reviewed instructions, name, role, emoji and selected `skills/<id>/SKILL.md` texts. The original stays in place. Referenced scripts, other settings, automation files and credentials in unrelated fields are skipped. Check the text itself for secrets and unexpected instructions. Every selected skill goes into this agent’s live prompts.

Open the agent’s avatar → **Tools**. New and imported agents start with Library tools off. Enable each tool separately. Changes take effect immediately across that agent’s chats and projects. Existing agents retain their previous tools on upgrade. Each request still requires choosing files. These controls govern Glyph Library actions only. They cannot restrict provider software or revoke information previously shared.

### Agent tools and preferences

Set default and consultation models in the agent profile. The default applies before the first message. A specialist can receive a separate question while the lead keeps the original request. In **Make a draft**, search by filename and select inspiration separately. Reference clips can inform the model but never become source footage.

Press **+** in chat, attach documents or footage and ask in your own words. An agent with editing permission can answer a question or request a new cut in the same model turn. Use **Keep in this chat** to reuse the selection on this device until removed, reloaded or the model, project version or permissions change. Each turn resends document text or video timing and available transcripts, which counts toward context. Automatic attachments exclude images. Use **Remove** to detach now. Unpinning keeps the selection for one more turn.

Under **Tools → Manage agent tools**, optionally enable **Web search · direct Codex** for that agent. Ordinary direct Codex chat can send queries to the internet. File turns and specialist consultations keep search disabled. No tool permission transfers with an imported profile.

For explicit editing or sharing optional frames, open **Tools → Make a draft**, choose footage and optional references, and press **Use in next message**. Describe the edit and send to a live model. Glyph runs the local media tools on selected inputs for that turn. To discuss clips before rendering, enable **Analyze footage** under **Tools → Manage agent tools**. Analysis sends timing, format and available transcripts only. It cannot judge the visuals. Specialist consultations have no Library access.

### Share a tool

For reusable instructions, share a self-contained `SKILL.md`. For a custom read-only integration, distribute a local MCP server with installation instructions and a sample grant like the one below. Keep credentials, agent IDs and machine paths local to each installation. Removing the grant disables the next call. File-writing actions such as a render still require a built-in host implementation with explicit inputs and output checks.

**Automatic tools** are optional per agent under **Tools → Manage agent tools**. Library search shares up to 40 matching filenames and sizes per lookup, excluding file contents. To let an agent run a trusted MCP tool from ordinary chat, enable Automatic MCP and set `"automatic":true` on that tool’s grant. Provide a safe example of arguments. Tool labels, examples and results go to the selected model. Manual grants stay manual. Automatic chats use isolated calls with web search off, up to three lookups and four model requests. Attachments and specialist consultations use separate permission checks.

**Tools** still lets you run one MCP tool manually at a time. On the host create `~/Library/Application Support/local.glyph.os/mcp.json` with mode 600. For example, replace the paths and names with a trusted local server and an agent folder ID.

```json
{"tools":[{"id":"calendar","agent":"doug","label":"Read calendar","tool":"list_events","command":"/opt/homebrew/bin/node","args":["/absolute/path/server.mjs"]}]}
```

Only local stdio servers supporting the 2025 handshake work here. Grants are host-only unless you add `"paired":true` to the entry. Each call starts a local program with your account permissions. Its read-only declaration is required and relies on the server telling the truth. Use limited credentials in `env`, never in the visible `example`. Check results before inserting them into a message.

### Optional local Paseo connection

Direct connections need no Paseo installation. For Paseo, run the following once from this checkout on the host Mac while Glyph is stopped. It installs the pinned SDK and server under `~/.local/share/glyph-os/paseo` and enables automatic startup with the personal Glyph host.

```sh
npm run paseo:setup
```

Start the host and open **Model & usage**. Select **Paseo**, choose Codex or Claude, pick or enter an exact model ID and press **Use through Paseo**. Selecting Paseo asks its daemon for available models. If discovery is incomplete, the picker labels suggestions from Direct. The choice still runs through Paseo. Service readiness does not confirm model or account availability. Paseo controls accounts, billing and retained request history. Check its settings before sending. Paseo’s own agent management tools and relay stay disabled. In ordinary Paseo chat, Claude and Codex receive a temporary MCP server with the current agent’s granted Glyph tools. A project edit uses one call to inspect saved sources and one to render. The model gets each result directly. Glyph also keeps the confirmed draft and preference receipts in chat. Use Chat under Context & access if the agent defaults to Workspace or Full access. Those modes, explicit attachments and consultations use separate routes. Automatic tool turns use a fresh session. Direct retains the earlier tool protocol.

Paseo 0.22.4 needs Claude Code 2.1.326 or newer for external MCP. Codex runs read-only in ordinary chat, but its built-in shell and local MCP configuration cannot be fully excluded. A read may occur before Glyph rejects an unexpected tool event. Only use this with a trusted local setup. Stopping or disconnecting may leave work running. Check before repeating a request.

In Paseo chat and workspace runs, agents are asked for a checklist only on multipart jobs. Expand the action count after a reply to see the plan and the steps. Ticks reflect the agent’s stated progress. A later tick can close earlier items in an ordered plan. Always check the draft or tool result before approval.

Look for **New session** or **Session continued** beside a Paseo reply. Compatible chat and automatic tool turns can continue for eight hours of inactivity while the host stays running. The harness can keep messages and tool results beyond the context preview and compact them as needed. Glyph shows context size and compaction events when reported. The window measures working context. Usage counts processing across calls.

Changes to the model, access, active memory or project state can start a new session. Attachments, one-time facts, consultations, native execution and nondefault history run separately. **More → None** omits earlier messages and disables recall for that request. It keeps active instructions, project handover and approvals. When a new session needs history, Glyph sends up to six eligible exchanges within 24,000 characters. In projects with recall enabled, Glyph can also include up to three older request excerpts and up to five outstanding items from the last eligible reply. This is selective retrieval, not a complete summary. Save a handover before switching if the details matter.

Return to **Direct** and choose a model to switch back. The service removes its connection and configuration files when the host stops normally. To disable startup, quit the host and remove only the `managed` marker in the Paseo installation folder. On relaunch Glyph waits for a running service and recovers stale launcher files. It saves unrecognized settings separately. Preserve any history you need.

### Personal account limits

The app invokes [Codex](https://developers.openai.com/codex/auth), [Claude Code](https://code.claude.com/docs/en/headless) and optionally [Antigravity CLI](https://antigravity.google/docs/cli/headless/) on this Mac. Lookups check `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` and `~/.local/share/glyph-os/bin`. Sign-in runs the provider’s own CLI. This affects other tools sharing that CLI login. Glyph stores no OAuth secrets. No API-key fallback is offered. Provider-side paid extras or overages can still apply.

Google users should select a personal account. The [quota check](https://antigravity.google/docs/cli/commands/usage/) excludes API-key mode and cannot establish the exact plan. Global Google hooks block chat. Local CLI customizations, history and provider retention policies may apply. Use trusted installations. This build is for personal evaluation. Review [Claude Code terms](https://code.claude.com/docs/en/legal-and-compliance) and other provider restrictions before distribution.

Closing the window keeps the host running. Quit with Command-Q. Reopen from the Dock to restore a hidden window. Data is local to `~/Library/Application Support/local.glyph.os`. The saved port preserves browser drafts and settings. If it stays busy, quit the conflicting process and reopen. For a separate trial use `GLYPH_TEST_DATA` with a new absolute directory when invoking the executable directly. Avoid editing the same draft on multiple clients. The last saved edit wins.

Before upgrading an existing database Glyph saves a local `glyph.sqlite.v<old-version>-*.backup` in the data folder. It contains private conversations. Before an upgrade, quit, uninstall the optional login agent and copy the entire data folder and previous app together. Copy your Agents, Projects and external Library separately. Reinstall the login agent after replacing the app. Roll back by quitting, uninstalling the login agent and restoring the matching pair. Keep the newer data intact separately. A database from a newer schema is rejected. Restoring old data can restore remembered devices. Remove phones.json from the restored copy before startup to require new pairing.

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
