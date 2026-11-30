# Triage promotions, 2026-11-30 — plan doc (index document, not an implementable item)

## Status: done (index document — nothing to implement)

## Why now
Dispatched on 2026-11-30 (orca task `task_369281ef321e`): triage the 9 `## Status: proposed` items and the follow-up drafts filed by runs automate-2026-11-28-074140, -2026-11-28-214929, -2026-11-29-022324 and -2026-11-29-054155 against main `86a787d7`, then ship what was promoted. Promoted: one real bug (a lesson appended twice), one preview the owner approves on that is not the fire's key, and one panel that can hang with no way out.

## Order
| # | Item | Depends on |
|---|---|---|
| 1 | triage 010000 — an allowed lesson is appended once, whichever session repeats it (wa-f follow-up, key 92a80e71; kernel) | none |
| 2 | triage 020000 — the dry run's dedupe preview is the fire-time key (promoted from proposed/ 2026-10-17; kernel) | none |
| 3 | phase-8-23 d — the charter card's tracker panel never hangs: a deadline and Retry (app) | none |

The three touch disjoint files; the order puts the bug first.

## Run
`/loomwright:automate --backlog .supervisor/requirements/triage-2026-11-30/_BACKLOG-2026-11-30-030000-triage-promotions.md --limit 3`, safe mode: no `--auto-merge`, no `--parallel`. Every PR parks `awaiting_merge`; the owner merges.

## Considered and not queued
- Left as they are: phase-8-22 c (waits on a Jira connection), phase-8-23 c (needs the owner's choice of design), phase-8-23 m (needs a live run's denials to order), proposed/2026-10-17 dry_run/held_refused union (type tidy-up, no user effect), and four LOW follow-up summaries (wa-b, wa-c, wa-e, wa-g).

## Checklist
- [ ] .supervisor/requirements/triage-2026-11-30/2026-11-30-010000-an-allowed-lesson-is-appended-once.md
- [ ] .supervisor/requirements/triage-2026-11-30/2026-11-30-020000-the-dry-run-dedupe-preview-is-the-fire-time-key.md
- [ ] .supervisor/requirements/phase-8-23/2026-11-16-224300-d-the-charter-cards-tracker-panel-hangs-on-first-open.md
