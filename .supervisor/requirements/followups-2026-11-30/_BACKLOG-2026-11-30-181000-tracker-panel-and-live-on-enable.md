# Tracker panel kind-keying and Live on the enable card — plan doc (index document, not an implementable item)

## Status: done (index document — nothing to implement)

## Why now
Dispatched on 2026-11-30 (orca task `task_369281ef321e`), after run automate-2026-11-30-155321 (PRs #335, #336, #337, all merged). Tony approved promoting the MEDIUM TrackerPanel kind-keying bug that #337's review reproduced, and chose option A for phase-8-23 c (Draft or Live on the one enable approval card, Draft preselected, the dry run still before anything goes live).

## Order
| # | Item | Depends on |
|---|---|---|
| 1 | followups 180000 — the tracker panel shows only the chosen tracker's row (app; small, isolated) | none |
| 2 | phase-8-23 c — live mode is reachable without a second round: Draft/Live on the enable card (kernel + app + DECISIONS) | none |

Both edit `app/src/screens/approvals/ApprovalsScreen.tsx`, so they run in this order, one PR at a time.

## Run
`/loomwright:automate --backlog .supervisor/requirements/followups-2026-11-30/_BACKLOG-2026-11-30-181000-tracker-panel-and-live-on-enable.md --limit 2`, safe mode: no `--auto-merge`, no `--parallel`. Every PR parks `awaiting_merge`; the owner merges.

## Checklist
- [ ] .supervisor/requirements/followups-2026-11-30/2026-11-30-180000-the-tracker-panel-shows-only-the-chosen-trackers-row.md
- [ ] .supervisor/requirements/phase-8-23/2026-11-16-224200-c-live-mode-is-reachable-without-a-second-round.md
