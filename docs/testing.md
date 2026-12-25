# Testing plan and protected journeys

**Coverage register.** Host and browser checks cover parts of J01, J02, J03, J05, J06, J07 and J08. Two browser clients exercise approval, finish, archive and fresh context. J08 covers manual consultation, bounded Paseo delegation, rejected batches, cancellation and combined usage. Scheduling remains planned. J04 still needs a protected edit fixture. The script editor journey reloads before saving. The MCP journey uses an isolated local server. Native uploads and draft recovery substitute the Expo device APIs. For MacBook pairing run `cargo build --manifest-path desktop/Cargo.toml --features smoke --bin glyph-remote` then `node desktop/smoke-remote.mjs desktop/target/debug/glyph-remote dist/web` after building the web export. This uses WebKit, a disposable Keychain entry and a simulated network. The browser dictation check uses a simulated recorder and transcript. The phone journey runs real host APIs with a synthetic Tailscale process and browser proxy. Real TLS, OS permissions, native playback, backgrounding and wake recovery need physical devices. When tests exist, bind each ID to executable cases and require CI to reject missing, skipped or duplicate mappings. Keep one source for status in the [board](board.md).

| ID | User promise and stimulus | Required evidence |
| --- | --- | --- |
| J01 | Decline promotion, then accept once with only one selected message and revision. Retry after losing the response. | Two browser contexts see one project and one new thread. Original DM still accepts replies. Inspect stored links, actual fake input and absence of unrelated text. |
| J02 | Send once, double-tap, refresh during streaming, restart worker after remote acceptance. | One launch receipt or explicit reconciliation. No automatic second launch. Inject stale completion after cancel. Simulate an accepted launch missing from a temporarily stale provider lookup. Require one external acceptance and visible uncertainty until authoritative evidence arrives. Also interrupt after agent creation but before the provider receives the prompt. Return a completed creation receipt and a closed session. Require no success claim and no blind retry. Verify stored events, status and usage. |
| J03 | Close tab, reopen project elsewhere, finish work, start fresh. | Saved outcome and revision links survive restart. New session retains constraints without importing the old transcript. Closing only a tab never archives. |
| J04 | Revise a single section in a fresh session. An unrelated section must survive. | Synthetic two-section fixture, earlier preferred baseline and rejected newer version. Compare protected bytes and exact requested model. Report model mismatch. Judge creative quality separately. |
| J05 | Two editors save the same base. Comment at seven seconds on v1, then register v2. | No silent overwrite. Recover the losing draft. Comment and approval still target v1. Verify private seeking on physical iPhone. |
| J06 | Wrong owner requests another project, file range, stream or tool call. Remove a learned preference. | Deny unauthorized reads and effects at the server. Superseded preference absent from next input. Test with distinct synthetic principals. |
| J07 | Upgrade data, disable a workbench and corrupt its saved layout. Restore into an isolated host. | Library, projects and exact bytes survive. No dependence on temporary paths, provider secrets or optional view code. |
| J08 | Pause a schedule, retry one occurrence and delegate two tasks. | No new scheduled start while paused. One receipt per occurrence. Sum distinct child usage once. Missing costs remain unknown. |

## Choose the smallest useful test

The register lists promises. It is not a quota of suites to run on every edit. Extend an existing scenario first. A new test must catch a named regression that the selected checks miss. [Test behavior](https://testing.googleblog.com/2013/08/testing-on-toilet-test-behavior-not.html) at its lowest reliable layer.

| Change | Default evidence | Escalate when |
| --- | --- | --- |
| Prose or formatting | Foundation lint and inspect the diff | An executable example or configuration changed |
| Local UI | Affected interaction or visual check | Focus, responsive layout or input crosses platforms |
| Business rule | Focused transition or regression test | Persistence, authorization or concurrency owns the failure |
| Storage, provider or contract | Real boundary with fake external effects | Repeat affected journeys and recovery cases for changed guarantees |
| Release or broad migration | Protected journeys, migration and restore as applicable | Physical checks for device-specific promises |

For F01 use one two-client handoff journey. Inject lost acknowledgements and stale worker events at the host where launch receipts are observable. Avoid a browser test for every retry permutation. Treat a single unnecessary second launch as failure even if the UI looks correct. Run model evaluations and Bombadil separately from commit checks. Retain useful minimized failures. Remove redundant coverage only with review and equivalent evidence.

## Test layers

1. Available fast checks for affected code include types, runtime schemas, dependency graph and pure transition tests with injected time. Generate action sequences for cancellation, retry, concurrent edits and supersession. Keep a small reference model separate from production reducers.
2. Real database integration (SQLite for the proposed F01): migrate empty and previous schemas, race commands, interrupt dispatch, rotate attempts and assert durable rows after restart. Use an isolated database, deterministic fake runtime and temporary artifact directory per suite. Fake modes include slow chunks, malformed input, duplicate events, lost acknowledgement, incompatible model and failure.
3. [Playwright journeys](https://playwright.dev/docs/best-practices) exercise the running client, API, worker and database. Use accessible controls, isolated contexts and visible outcomes. Assert persisted state independently. Mock external services only. No fixed sleeps. Check Chromium and WebKit, narrow touch layout and desktop. Real phone dictation, backgrounding and media need physical acceptance.
4. [Bombadil](https://antithesishq.github.io/bombadil/browser/1-introduction.html) explores unexpected action sequences. Use it alongside deterministic tests. A successful campaign cannot establish coverage on its own.
5. Agent behavior evaluation: record exactly what the fake receives. For authorized model trials compare the same fixtures over repeated runs, report omissions, unsupported claims, correct escalation, tool scope, cost and owner judgment. A plausible transcript cannot substitute for a file, receipt or successful restore.

## Bombadil

An isolated 12-second Bombadil 0.9.0 trial in Chrome 159 reached one acceptance, 86 tab closes and 49 reopen actions among 699 captured states. One source message produced one project. A disposable copy with a duplicated project in the state response triggered the uniqueness violation. This narrow check used synthetic custom clicks. It does not cover all the properties below.

Pin and verify an exact release, browser and CLI help. Use a disposable local app, blocked external egress, synthetic owner, resettable DB and storage, no real provider keys, no host tools. Start serially. A fresh browser profile alone cannot reset backend effects. Follow the [upstream fuzzing guide](https://github.com/antithesishq/bombadil/blob/7e3056c32f31b85a186230ad52d779778df79b29/lib/bombadil-cli/src/skills/fuzzing.md).

- Exercise open DM, select messages, decline, accept, double-submit, close, navigate back and reload. Seed two distinct threads and a unique marker per artifact. Allow only the intended origins and action set.
- Check always: a displayed artifact belongs to the current project, a declined suggestion leaves the DM available, and one promotion ID never appears twice in open work. Check within a bounded interval on a healthy fixture: pending handoff resolves to success or a visible error. Bound below run duration. Count trigger hits and completed checks. Zero triggers or pending at timeout is inconclusive.
- Break one guard in a disposable build, for example return a second project on retry. Demonstrate a failing deterministic case and a reachable property violation. Revert the mutation. Validate server-only invariants including launch counts directly in integration tests.
- Begin with a short local campaign. Record duration, trial count, actions reached, unresolved checks, seed data, build SHA, versions, spec, options and redacted trace. Reset backend before best-effort replay. Minimize failures and commit a deterministic regression at the lowest effective layer. Keep traces out of Git.
- Expand to longer scheduled campaigns only after measuring signal and runtime. Treat a confirmed product violation as a defect. Distinguish infrastructure and specification failures. Pin a reproduction before changing tool versions.

## Evidence format

For each journey report build, platform, fixtures, exact command, expected and observed result, negative control, artifact location, limitations and reviewer. Separate implementation, deterministic pass, exploratory evidence, live verification and human acceptance. Failed checks remain visible after retries.
