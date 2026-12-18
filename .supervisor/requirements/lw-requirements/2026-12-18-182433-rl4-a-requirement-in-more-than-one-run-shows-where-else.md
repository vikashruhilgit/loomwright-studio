# rl4: A requirement in more than one run shows where else it is

## Status: pending

**As the** owner of a Loomwright project in Studio,
**I want** a mark on any requirement that is in more than one run, on its row and on the item in each run's queue, that shows on
hover which runs have it and in what state, and opens a run on click,
**so that** I can see at a glance that the same work is in another run, and where, before it gets built twice.

## Acceptance Criteria

**Happy path:**
- [ ] Given a requirement listed in two or more run files (unfinished or finished) or kernel-queued runs, when the Requirements
  tab loads, then its row shows an **also in another run** mark with a count.
- [ ] Given the same requirement, when the owner opens a run's page, then that item in its queue shows the same mark, listing
  the other runs.
- [ ] Given the mark, when the owner hovers or focuses it, then it lists each run: run id, the item's state in that run
  (Queued, Running, Waiting for merge, Paused, Done, Skipped, Stopped), and the project.
- [ ] Given that list, when the owner clicks a run, then the run's page opens
  (`#/loomwright/<workspace>/automate-runs?run=<run_id>`).
- [ ] Given Loomwright marked the item skipped because another run finished it (Loomwright requirement
  `backlog-for-clients/2026-12-18-182433-a-run-never-builds-an-item-another-run-already-finished.md`), then that run's entry
  reads **Skipped: done in <run>, PR #N**.

**Edge cases:**
- [ ] Given a requirement in only one run, then no mark shows.
- [ ] Given an install without the pick-time skip, then a requirement already done in run A still reads Queued in run B, and the
  mark's entry for run A reads **Done (PR #N)**, so the owner can Retire it by hand.
- [ ] Given keyboard-only use, then the mark is focusable, its list opens on focus, and each run is a link.

**Error scenarios:**
- [ ] Given a run file the kernel can't read, then that run is listed as "state unknown", never left out.

## Non-goals
- Closing the item in the other run from Studio (Loomwright does that, invariant 4).
- A mark across different projects' checkouts (one project's runs only).

## Owner decisions
- 2026-12-18: when one run finishes a requirement, it closes in the other run; both places show it is in another run with a
  clickable mark naming what and where.
- 2026-12-18: a requirement may be in several plans, and the first merge wins (D153 rule 5).

## Priority: MVP
**Rationale:** The owner asked for it directly. Without it, a double build is invisible until the second PR opens.

## Assumptions
- Run files and their `## Queue` are already read by `kernel/src/automate/run-history.ts` (`collectRuns`, `readBacklogPlans`),
  so the mark needs no new source; reading is not writing (invariant 4).
- The app has a tooltip or popover pattern from the design system that can hold links.

## Dependencies
- Depends on: rl3.
- Blocks: none.

## Risks
- A hover-only list hides links from touch and keyboard users; the AC requires focus to open it.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm test` covers the per-requirement run list from fixture run files: two runs, one
   run, an unreadable run, a skipped-done entry, and the no-skip fallback.
2. **Static — e2e:** `app/e2e/loomwright-requirements.spec.ts` shows the mark on a row, opens its list on hover and on focus, and
   follows a run link to the run's page.
3. **Running system — two runs, one requirement:** in `studio-sandbox`, queue one requirement in two plans, screenshot the mark
   and its list on the row and on both run pages.

## Depends on
2026-12-18-182433-rl3-each-requirement-row-shows-its-run-state-job-and-pr-with-its-actions.md

## Touches
kernel/src/automate/run-history.ts
kernel/src/loomwright/requirements.ts
kernel/test/d135-requirements.test.ts
app/src/screens/loomwright/RequirementsTab.tsx
app/src/screens/loomwright/AutomateRunsTab.tsx
app/src/screens/loomwright/RequirementsTab.test.tsx
app/e2e/loomwright-requirements.spec.ts
