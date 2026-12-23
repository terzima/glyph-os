# Architect and builder workflow

## Division of work

The lead architect owns product interpretation, cross-module contracts, the dependency graph, acceptance criteria, design decisions and integration review. Claude agents do implementation and scoped research. A builder can propose a contract change with evidence and migration impact. The architect resolves it before dependent changes land.

| Claude model | Initial assignment policy |
| --- | --- |
| Opus 5.6 | Default builder. Cross-module work, recovery, migrations, hard failures and consequential reviews. |
| Sonnet 5.6 | Bounded integrations, library comparison, routine UI and tests against settled contracts. |
| Haiku 5.5 | Mechanical inventories, path and link checks, fixture classification with deterministic verification. |
| Fable 5.2 | Rare second opinion on a specific unresolved design or persistent defect after a documented Opus attempt. State the uncertainty and expected value first. |

These are assignment hypotheses. Compare accepted results, rework, elapsed time and reported usage on comparable briefs before changing defaults. No automatic escalation or provider substitution. Keep account choice separate from model choice. Provider availability does not prove a billing route.

## One change at a time per owner

1. Check the current board and baseline revision. Run the smallest existing smoke check. Record baseline failures. Architect assigns an outcome, owned files, forbidden effects, linked journeys, allowed dependencies and evidence. Give each concurrent writer a separate branch and checkout. Avoid overlapping files and shared DB state.
2. For risky changes have a separate reviewer derive failure cases from the brief before seeing the solution. Implement one usable increment. Keep runtime validation at boundaries and domain decisions testable without browser, DB or provider.
3. For a defect or changed guarantee, show a failure before a fix, or deliberately break the promised behavior on a disposable copy. Restore it and run the mapped checks. Independent review starts from the brief and diff, verifies code and exercises the resulting application. A builder summary is a lead. A test that merely repeats a constant from production is weak evidence.
4. The architect checks cited lines and results, adjudicates findings and updates the board. A fresh session receives the accepted revision, exact remaining delta, evidence, rejected paths and next test. Keep raw transcripts out.
5. Report owner decisions with one recommendation, tradeoff and cost to reverse. Reserve human acceptance for the actual observed experience. No one gains deploy or merge authority by completing a brief.

## Retire work in the same change

The board holds active work and the next assignment. Use an issue or ignored `.local/` for temporary planning. When work closes, move the surviving rule, reason and condition for revisiting it into the relevant guide in the [repository map](../README.md). Remove the completed brief and superseded instructions. Git retains prior versions. A new guide needs a distinct recurring reader and an entry in the README.

| Replacing | Closeout evidence |
| --- | --- |
| View, feature flag or compatibility path | Search imports, registrations, links, jobs, fixtures and dependencies. Exercise removal and an old saved reference. Keep the fallback for supported data. |
| Test or viewer used for review | Keep a test for each distinct failure. Show its replacement catches that failure before retiring redundant cases with review. Keep a viewer only if a recurring task needs it. |
| Trial, generated report or build | Preserve the decision and smallest reproduction for unresolved failures. Clean only disposable outputs created by this task after checking for active users. |
| Temporary migration support | Record owner, removal trigger and verification on the board. Keep migrations needed by supported upgrades and restores. |

Review the diff for leftovers before handoff. Report what was retired or why a temporary path remains. Never remove user files, saved work, other contributors' changes, legal notices or unique evidence as routine cleanup. A supported public contract needs a migration plan before retirement.

## Enforcement

Today the pre-commit hook runs the [foundation checks](../README.md#check-this-checkout). Keep local checks offline. Comments, scope and test value belong in review. With the first application code add one repository command for type checking, lint and affected deterministic tests. Enforce forbidden imports in both directions between host and UI and keep rendering libraries out of shared logic. Prove each boundary with a forbidden import on a disposable copy. Run affected integration journeys before merge. Add CI when there is a remote. Never depend on a hook alone.

Before a new tool runs, inspect its bootstrap and install behavior. The Tauri iOS experiment invoked Homebrew even with target installation skipped. For disposable trials use an isolated environment without host package-manager access or skip the mutating step and record the gap.

## Why these checks

Glyph at 7c6303cb8 used docs/work/architect-handover.md and docs/work/README.md for contract ownership, bounded briefs and independent review. Its tools/lint_shared_architecture.py and tools/testing/coverage-registry.json show how to enforce module boundaries and retain journeys. Preserve those outcomes with TypeScript tooling. Its in-memory Store reconciles work before processing one-shot effects. In Glyph OS persist intent before dispatch because a worker or host may crash.

[Anthropic's long-running agent report](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) describes premature completion and lost progress. Its [application harness study](https://www.anthropic.com/engineering/harness-design-long-running-apps) illustrates why evaluation quality and overhead both matter. These case studies motivate small assignments and independent evidence. They do not establish a universal model ranking or justify an expensive extra agent on every typo.
