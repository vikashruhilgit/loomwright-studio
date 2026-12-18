# Requirement list per project — plan doc (index document, not an implementable item)

## Status: done (index document — nothing to implement)

## Why now
D135 shipped the Requirements tab, where the owner writes and publishes requirements with `/product-owner`. The run half of the
plan was never built: rows have no state past the board's word, there's no way to run one requirement, nothing stops a
requirement being replaced while a run holds it, and nothing shows that one requirement is in two runs. A requirement queued in
two runs is built twice today, because Loomwright's picker takes the first unchecked queue row (`automate-next-step.sh`
`ns_next_item`). Decision draft: `_DECISION-D153-requirement-list-draft.md` (this folder).

## Owner decisions
none recorded

## Order
| Item | Delivers | Depends on | Can run in parallel with |
|---|---|---|---|
| rl1 | Draft/Ready on each row, the Update lock, the D153 row in DECISIONS.md | none | none |
| rl2 | Run on a Ready row: a one-item plan through the project's queue | rl1 | none |
| rl3 | Row states, job and PR from `backlog --json`, with row actions | rl2, the Loomwright `backlog --json` keys release | none |
| rl4 | The also-in-another-run mark on rows and run queues | rl3 | none |

## Run
/automate --backlog .supervisor/requirements/lw-requirements/_BACKLOG-2026-12-18-182433-requirement-list.md
Safe mode, no `--auto-merge`, no `--parallel`: every item edits `app/src/screens/loomwright/RequirementsTab.tsx` and the D135
kernel tests, so the set is serial (`plan-waves --explain`: four waves of one). Start only after the owner approves the D153
draft. Run rl3 and rl4 only once the Loomwright release with `run_item_status`, `run_pause_reason` and `job` is installed; rl4's
"Skipped: done in …" entry also needs the Loomwright pick-time skip.

## Considered and not queued
- Rebuilding the D135 product-owner session as its own run policy (story 1 of the 2026-12-08 plan): D135 already starts it as a
  kernel-owned session with the publish card as acceptance, so only the Ready label and the lock were left (rl1).
- Studio checking off a done item in another run's queue: that writes Loomwright's run file (invariant 4); Loomwright does it.
- One plan at a time per requirement: rejected in D153 rule 5 for first-merge-wins.

## Revisit when
The Loomwright `backlog --json` keys ship under different names, or the pick-time skip is rejected in Loomwright.

## Checklist
- [ ] .supervisor/requirements/lw-requirements/2026-12-18-182433-rl1-a-published-requirement-reads-ready-and-locks-while-a-run-holds-it.md
- [ ] .supervisor/requirements/lw-requirements/2026-12-18-182433-rl2-a-ready-requirement-runs-alone-through-the-projects-queue.md
- [ ] .supervisor/requirements/lw-requirements/2026-12-18-182433-rl3-each-requirement-row-shows-its-run-state-job-and-pr-with-its-actions.md
- [ ] .supervisor/requirements/lw-requirements/2026-12-18-182433-rl4-a-requirement-in-more-than-one-run-shows-where-else.md
