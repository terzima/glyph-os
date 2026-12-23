# Glyph OS

A personal workspace where people can message their agents, turn selected conversations into projects and review the work together. The measure of progress is how much attention a finished result requires from its owner, at a quality they accept.

**Foundation only.** There is no runnable app, provider connection or deployment yet. This repository is private. No distribution license has been selected.

- [Product contract](PRODUCT.md) defines the experience and what can wait.
- [Current direction](docs/architecture.md) consolidates the [early experiments](docs/experiments.md) and [installed client trials](docs/clients.md).
- [Platform research](docs/platform-research.md) compares smaller alternatives and defines the experiments needed to choose a stack.
- [Testing plan](docs/testing.md) maps promises to failures we intend to catch.
- [Reuse decisions](docs/reuse.md) records candidates and the evidence required before adoption.
- [Engineering workflow](docs/workflow.md) describes ownership, model selection and review.
- [Work board](docs/board.md) is the current status and next proposed assignment.

## Check this checkout

Run `node scripts/check.mjs` with Node 26 from the repository root. It checks local Markdown file links and the journey register, including nonignored new files. It skips anchors and external URLs. Run `.githooks/pre-commit` for the staged snapshot and Git whitespace checks. These checks do not run the application.

To enable automatic checks in a fresh clone, inspect `git config --get core.hooksPath` and existing hooks first. If unused, run `git config --local core.hooksPath .githooks`. To remove that setting, run `git config --local --unset core.hooksPath`. [Local Git hooks](https://git-scm.com/docs/githooks) can be bypassed. Repeat the checks in CI when a remote exists.

Start a new coding session with [AGENTS.md](AGENTS.md). A working prototype, an integration verified against a real account and an owner-approved workflow are different milestones.
