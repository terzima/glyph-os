# Working in Glyph OS

Read [the product contract](PRODUCT.md) and [current assignment](docs/board.md) first. Load only the relevant sections of [architecture](docs/architecture.md), [workflow](docs/workflow.md), [testing](docs/testing.md) and [reuse](docs/reuse.md). Direct owner instructions govern the task. Surface conflicts before changing a product promise.

1. Check the checkout, revision and existing edits. Respect other contributors' work. Take one bounded assignment and name its protected journeys before editing.
2. The architect maintains contracts, dependency rules, migrations policy, shared test expectations and the board. Builders propose changes to these separately from their implementation. Keep shared files under a single writer.
3. The server authorizes each action. Domain rules own transitions. UI, providers and agents cannot declare success or approval. Preserve existing data and exact revision links through retries and upgrades.
4. Use synthetic fixtures and a deterministic adapter by default. Keep real business data, transcripts, media, credentials and machine-specific paths outside Git. No live sign-in, billing fallback, production mutation, publishing or deployment from a development brief.
5. Prefer proven, replaceable components. Inspect the exact source, license, dependency tree and tests before adoption. Never copy an entire application to acquire one behavior.
6. Protect existing journeys. Do not delete assertions, skip tests, relax timeouts or regenerate expectations to make a failure disappear. Explain any proposed change in behavior and obtain review.
7. Return the diff scope, exact commands and results, missing evidence, remaining risks and next step. Distinguish observed results from proposals. Leave a clean handoff for a fresh session.

No application commands exist at foundation stage. Do not invent passing checks or infer permission to implement from a proposed assignment.
