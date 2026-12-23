# Glyph OS

A personal workspace where people can message their agents, turn selected conversations into projects and review the work together. The measure of progress is how much attention a finished result requires from its owner, at a quality they accept.

**Local prototype in development.** Agent replies are simulated. No account connections, paid requests or remote deployment. This repository is private. No distribution license has been selected.

- [Product contract](PRODUCT.md) defines the experience and what can wait.
- [Architecture](docs/architecture.md) maps ownership, dependencies, recovery and workspace compatibility.
- [Testing plan](docs/testing.md) maps promises to failures we intend to catch.
- [Reuse decisions](docs/reuse.md) records candidates and the evidence required before adoption.
- [Engineering workflow](docs/workflow.md) describes ownership, model selection and review.
- [Work board](docs/board.md) is the current status and next proposed assignment.

## Try the Mac prototype

Use Apple silicon macOS 14+, Node 26 at `/opt/homebrew/bin/node` or `/usr/local/bin/node`, Xcode command line tools and stable Rust with Cargo. Run `npm ci --ignore-scripts`, then `npm run build:mac`. Open `dist/Glyph OS.app` or copy it into your Applications folder. The ad hoc signature is for local testing. Node must remain installed. The first build downloads locked dependencies.

Send a message to Doug. Open **+ Project** on a message, review the selected context, then create a project. Close the tab and reopen the project in the sidebar. The plus button beside the company name starts an unnamed chat. Model choices change demo labels only. Try synthetic content only.

Closing the window keeps the host running. Quit with Command-Q. Reopen from the Dock to restore a hidden window. Data is local to `~/Library/Application Support/local.glyph.os`. The saved port preserves browser drafts and settings. If it stays busy, quit the conflicting process and reopen. For a separate trial use `GLYPH_TEST_DATA` with a new absolute directory when invoking the executable directly. Avoid editing the same draft on multiple clients. The last saved edit wins.

Before an upgrade, quit and copy the entire data folder and previous app together. Roll back by quitting and restoring the matching pair. Keep the newer data intact separately. A database from a newer schema is rejected. The mobile export has no authenticated connection yet.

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

Use Node 26 (tested with 26.14.0) and npm 11.21.3. Run `npm ci --ignore-scripts` from the repository root. `npm run lint` checks strict TypeScript, forbidden imports and cycles. `npm run check` also runs the documentation checks and host tests. `npm run test:journey` exports the web client and runs isolated browser scenarios with an installed Google Chrome. Tests must use temporary data, separate from the Mac app.


Run `node scripts/check.mjs` with Node 26 from the repository root. It checks local Markdown file links, the README index of guides under `docs/` and the journey register, including nonignored new files. It skips anchors and external URLs. Run `.githooks/pre-commit` for the staged snapshot and Git whitespace checks. For staged source changes the hook also runs lint on the working tree. A clean checkout is the final integration check.

To enable automatic checks in a fresh clone, inspect `git config --get core.hooksPath` and existing hooks first. If unused, run `git config --local core.hooksPath .githooks`. To remove that setting, run `git config --local --unset core.hooksPath`. [Local Git hooks](https://git-scm.com/docs/githooks) can be bypassed. Repeat the checks in CI when a remote exists.

Start a new coding session with [AGENTS.md](AGENTS.md). A working prototype, an integration verified against a real account and an owner-approved workflow are different milestones.
