# Discard focus flake, wa-g, wa-h, 23s-2, the e2e clock and the pulse token — plan doc (index document, not an implementable item)

## Status: done (index document — nothing to implement)

## Why now
Dispatched on 2026-11-29 (orca task `task_57e45389e34b`): ship the ready requirement items below through ONE `/loomwright:automate` run in safe mode, in the owner's order.

## Order
| # | Item | Depends on |
|---|---|---|
| 1 | test-health 040000 — the DiscardAttempt focus test is deterministic (first, so every later PR's `app` check is trustworthy) | none |
| 2 | wa-g — new crew charters leave the guide's rules to the crew guide | none |
| 3 | wa-h — a crew member's "Running sessions" hint counts only its own sessions | none |
| 4 | 23s-2 — the run card disables Discard while a Discard of that checkout runs | none |
| 5 | test-health 040100 — every e2e spec that checks the calendar day passes at any time of day | none |
| 6 | test-health 050000 — the `duration-pulse` design token says what the app draws now | none |

## Run
`/loomwright:automate --backlog .supervisor/requirements/_BACKLOG-2026-11-29-060000-discard-flake-wa-g-wa-h-23s-2-e2e-clock-and-pulse-token.md --limit 6`, safe mode: no `--auto-merge`, no `--parallel`. Every PR parks `awaiting_merge`; the owner merges.

## Considered and not queued
- **phase-8 item 23r** (`phase-8-23/2026-11-18-020000-r-a-resumed-run-item-goes-through-the-supervisor.md`): stamped abandoned 2026-11-29. The owner chose candidate 1, fixed upstream in loomwright#958, which the installed Loomwright 18.1.2 carries; no Studio work remains.

## Checklist
- [ ] .supervisor/requirements/test-health/2026-11-29-040000-the-discard-attempt-focus-test-is-deterministic.md
- [ ] .supervisor/requirements/wright-aware/2026-11-28-130000-wa-g-new-crew-charters-leave-the-guide-rules-to-the-crew-guide.md
- [ ] .supervisor/requirements/wright-aware/2026-11-28-140000-wa-h-a-crew-members-running-sessions-hint-counts-only-its-own-sessions.md
- [ ] .supervisor/requirements/phase-8-23/2026-11-29-020000-s2-the-run-card-disables-discard-while-a-discard-runs.md
- [ ] .supervisor/requirements/test-health/2026-11-29-040100-the-e2e-fixtures-pass-at-any-time-of-day.md
- [ ] .supervisor/requirements/test-health/2026-11-29-050000-the-duration-pulse-token-matches-what-the-app-draws.md
