# Working in Glyph OS

Read [the product contract](PRODUCT.md) and [current assignment](docs/board.md) first. Load only the relevant sections of [architecture](docs/architecture.md), [workflow](docs/workflow.md), [testing](docs/testing.md) and [reuse](docs/reuse.md). Direct owner instructions govern the task. Surface conflicts before changing a product promise.

1. Check the checkout, revision and existing edits. Respect other contributors' work. Take one bounded assignment and name its protected journeys before editing.
2. The architect maintains contracts, dependency rules, migrations policy, shared test expectations and the board. Builders propose changes to these separately from their implementation. Keep shared files under a single writer.
3. The server authorizes each action. Domain rules own transitions. UI, providers and agents cannot declare success or approval. Preserve existing data and exact revision links through retries and upgrades.
4. Use synthetic fixtures and a deterministic adapter by default. Keep real business data, transcripts, media, credentials and machine-specific paths outside Git. No live sign-in, billing fallback, production mutation, publishing or deployment from a development brief.
5. Prefer proven, replaceable components. Inspect the exact source, license, dependency tree and tests before adoption. Never copy an entire application to acquire one behavior.
6. Protect existing journeys. Do not delete assertions, skip tests, relax timeouts or regenerate expectations to make a failure disappear. Explain any proposed change in behavior and obtain review.
7. Return the diff scope, exact commands and results, missing evidence, remaining risks and next step. Distinguish observed results from proposals. Leave a clean handoff for a fresh session.

## Keep changes small

- Prefer precise names and direct control flow. Leave obvious code uncommented. Use a short comment for a surprising constraint, compatibility trap or reason a tempting simplification loses data. Preserve license notices. Keep long rationale in the relevant decision document.
- Follow the existing path first. Introduce a helper when two callers need the same rule or an actual external boundary needs isolation. Avoid speculative configuration, wrappers and unrelated cleanup.
- Identify one observable failure the change could cause. Use the cheapest existing check that catches it. Add coverage only for an uncovered risk. Avoid mirrored tests across layers, implementation snapshots and call-count assertions unless the count is the promise.
- Follow the [repository map](README.md#repository-map). At [closeout](docs/workflow.md#retire-work-in-the-same-change), fold decisions into their owning guide, retire replaced paths and account for remaining temporary work.
- Run `node scripts/check.mjs` before handoff. Report changed behavior, checks actually run and any unverified path. Stop once the brief is met. Load evidence from older sessions only for an unresolved question.

See [check commands](README.md#check-this-checkout). Use `npm run check` for host or contract changes. Run the affected journey for cross-client behavior. Never claim an unexercised path passed.
