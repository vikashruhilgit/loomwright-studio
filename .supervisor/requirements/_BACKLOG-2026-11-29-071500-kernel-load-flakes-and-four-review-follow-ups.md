# Kernel load flakes and four review follow-ups — plan doc (index document, not an implementable item)

## Status: done (index document — nothing to implement)

## Why now
Dispatched on 2026-11-29 (orca task `task_5e0138559582`), run 3: ship the item held from run 2, then one follow-up bundle the owner approved, through ONE `/loomwright:automate` run in safe mode.

## Order
| # | Item | Depends on |
|---|---|---|
| 1 | test-health 060000 — the run-confinement "forged worktree entry" and automate-launch "25c" tests pass under full-suite load (reproduce first, name the mechanism, fix at the cause, 10 loaded passes) | none |
| 2 | test-health 070000 — follow-up bundle of four dismissed-finding drafts (wa-h fallback test, 23s-2 doc nits, stale e2e comment, Chat 1 e2e vs reveal guard), written by `followup-bundle` | none |

## Run
`/loomwright:automate --backlog .supervisor/requirements/_BACKLOG-2026-11-29-071500-kernel-load-flakes-and-four-review-follow-ups.md --limit 2`, safe mode: no `--auto-merge`, no `--parallel`. Every PR parks `awaiting_merge`; the owner merges.

## Considered and not queued
- Every other `proposed/` draft: not promoted (the owner promoted only these four).

## Checklist
- [ ] .supervisor/requirements/test-health/2026-11-29-060000-the-run-confinement-and-automate-launch-tests-pass-under-full-suite-load.md
- [ ] .supervisor/requirements/test-health/2026-11-29-070000-four-review-follow-ups-from-runs-1-and-2.md
