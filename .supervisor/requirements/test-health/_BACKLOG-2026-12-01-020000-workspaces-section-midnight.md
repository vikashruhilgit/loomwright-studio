# WorkspacesSection midnight test — plan doc (index document, not an implementable item)

## Status: done (index document — nothing to implement)

## Why now
Dispatched on 2026-11-30 (orca task `task_369281ef321e`): PR #338's drain saw `app/src/screens/settings/WorkspacesSection.test.tsx`'s `minutesAgo(1)` fixture fail across local midnight (pre-existing). The owner approved a test-health item that pins the clock the #323 / #329 way, run after 23c (#339, merged).

## Order
| # | Item | Depends on |
|---|---|---|
| 1 | test-health 2026-12-01-010000 — the workspaces section unit test passes across local midnight | none |

## Run
`/loomwright:automate --backlog .supervisor/requirements/test-health/_BACKLOG-2026-12-01-020000-workspaces-section-midnight.md --limit 1`, safe mode: no `--auto-merge`, no `--parallel`. The PR parks `awaiting_merge`; the owner merges.

## Checklist
- [ ] .supervisor/requirements/test-health/2026-12-01-010000-the-workspaces-section-unit-test-passes-across-midnight.md
