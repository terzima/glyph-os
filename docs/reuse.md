# Reuse register

No software has been adopted, vendored or installed. Entries are research leads. Verify the shipped version, transitive dependencies, assets and license terms before bringing any code into the repository.

| Behavior | First candidate | Decision test |
| --- | --- | --- |
| Tabs and adaptable panes | Own routes and resource IDs. Compare CSS and [react-resizable-panels](https://github.com/bvaughn/react-resizable-panels). Consider [Dockview](https://github.com/dockview/dockview) only for real docking requirements. | Keyboard resize, touch, focus return, full-screen editing and recovery with missing modules. Compare paid feature boundaries and bundle impact. |
| Chat controls | Try [assistant-ui external store](https://www.assistant-ui.com/docs/runtimes/custom/external-store) with server-owned state. | Preserve streaming, draft recovery, local attachments, exact model choice and handoff without duplicating thread ownership. |
| Markdown | Trial [CodeMirror](https://codemirror.net/) and [react-markdown](https://github.com/remarkjs/react-markdown) against a textarea and safe preview. | No incidental diff on frontmatter, lists, Unicode or tables. Reject unsafe links and raw active content. Recover drafts after conflicts. |
| Video | Native playback over private ranged reads. Evaluate [Remotion Player](https://www.remotion.dev/docs/player/) only when composition previews are needed. | Real mobile seek, timestamp fidelity and playback of exported files. Verify composition parity and licensing separately. |
| Provider protocol | Compare [official Codex app-server](https://developers.openai.com/codex/app-server/) with [T3 adapter](https://github.com/pingdotgg/t3code/blob/214f9a50535e1df9db641f13f71f8239c59ae17a/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts). | T3 imports orchestration, managed runtime and usage machinery. Test normalized events, account isolation, restart, usage and model mismatch before extracting helpers. Verify Claude separately. |
| Agent setup and skills | Study [Paperclip](https://github.com/paperclipai/paperclip) AgentSkillsTab and compatible SKILL.md packaging. | Its UI references company APIs and query state. Prefer isolated utilities. Inventory existing skill owner and import mappings before creating another editable catalog. |
| Durable jobs | Compare [pg-boss](https://github.com/timgit/pg-boss) to an outbox with pinned Postgres. | Demonstrate atomic intent, retry fencing, migration and ambiguous launch recovery. |
| Testing | Playwright, Bombadil and [fast-check](https://fast-check.dev/) | Prove each catches a distinct failure. Reuse upstream runners, maintain local domain properties. |

## Before adoption

Record behavior, alternatives, upstream URL, version or commit, paths, SPDX and copyright, notices, transitive and asset review, owner, local patches, update and replacement procedure. Prefer public packages and lockfiles. Preserve notices and a pristine snapshot for vendored code. Review unclear, reciprocal or paid terms before adoption. Measure load cost, offline behavior, testability, maintenance and removal in an isolated synthetic experiment. Reject hidden account, router, storage or business ownership. Record rejected options with reasons to revisit.
