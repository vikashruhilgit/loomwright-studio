# D153 draft: each project's requirement list — describe, accept, queue, run

## Status: draft — for the owner to approve

This is a decision draft, not a work item. It extends D53, D55, D56, D57, D60 and D135. It was planned as "D61", but D61 is
the Ready check (#389), so it takes the next free number. D58/D59 stay reserved for parked drafts. Once the owner approves it,
story rl1's PR adds it to `docs/DECISIONS.md` as an accepted row, with any changes the owner makes here.

## Decision

**Each Loomwright project's Requirements tab (D135) is also its requirement list. Each row is one requirement with one state, a
published requirement can be run on its own through the project's one queue, a requirement can't be replaced while a run holds
it, and a requirement in more than one run is shown in each of them.**

1. **Writing and accepting.** The owner describes the work, and Loomwright's `/product-owner` writes the requirement in a D135
   conversation. The owner accepts it by allowing that conversation's `meta-publish` card. A requirement that isn't published
   (the checkout's draft) can't run. The project's Manager (D56) runs work and never writes a requirement.
2. **Changing a requirement.** It goes the same way: `/product-owner` writes new text, and the owner's publish card replaces the
   file. **The Update lock:** from Queued until Done or Retired, the kernel refuses that publish for that file, and the row
   says why. That covers the whole stretch, not only while a run is live: a queued run would pick up the new text without
   telling the owner, and a parked run would resume against text it never planned. Discuss stays open: a conversation may
   draft new text, but it can't publish it while the lock holds.
3. **Running one requirement.** There is one start for both cases: `/automate --backlog <plan> --inline-phases`. One
   requirement runs as a one-item plan, written by the same writer the ticket path uses (`kernel/src/automate/tickets-to-items.ts`),
   never as a bare `/autonomous --requirement … --single-iteration`. The kernel finds runs only through run files and the run
   lock (`kernel/src/automate/run-state.ts`). A bare `/autonomous` writes no run file, so Stop, Resume, Reply, Retire, the
   `awaiting_merge` park and merge-check would have nothing to act on, and its default background PR review would break single
   drain. Parallel runs only with two or more open items (D60, unchanged). There is one queue per project (D55, unchanged): a
   second start waits, and a run parked `awaiting_merge` has released the lock, so another may start beside it.
4. **Row states.** Draft (not published), Ready (published), Queued (the kernel's queued run names it), Running, Waiting for
   merge, Paused (parked, lock held), Stopped (escalated, failed or retired), Done (its PR merged, not just its run ended).
   Draft, Ready and Queued are Studio's own. The rest come from Loomwright's `automate-helpers.sh backlog --json`, run from the
   active install's exact path (`run_item_status`, `run_pause_reason`, `job`). They never come from a requirement file's
   `## Status:` line, which isn't updated on merge. Studio stops re-deriving those states in
   `kernel/src/automate/run-history.ts` wherever `backlog --json` covers them. The job shows on the row as soon as Launch Pad
   saved it, and Done shows the PR and the job.
5. **A requirement in more than one plan.** It may be in several, and the first merge wins. Loomwright, never Studio, then
   closes it in the others: before a run picks an item, it checks whether the item is already done elsewhere and, if so, marks
   it skipped with the run and PR that did it (Loomwright requirement
   `backlog-for-clients/2026-12-18-182433-a-run-never-builds-an-item-another-run-already-finished.md`). The Update lock holds
   while any run still has it queued. Each row in more than one run shows an **also in another run** mark, on the
   requirement row and on the item in each run's queue. Hovering it lists every run that has the requirement, with the item's
   state in that run, and the project. Clicking a run there opens that run's page.
6. **Older Loomwright.** Where the active install doesn't have a key, the row says what it can't show rather than guessing:
   Running, Waiting for merge and Paused read as **In a run** with the run's link, the job reads "shown from Loomwright
   <version>", and a requirement already done elsewhere stays queued in the other run, with the mark naming the run that did
   it.
7. **Unchanged.** Ticket ids (GitHub, Jira, ClickUp) keep today's kernel path and the same queue. There is no free-text args
   box. The page never merges (invariant 4).

## Why

Owner, 2026-12-08 (the plan), amended 2026-12-18: when one requirement is done in one run it should close in the other, and both
places should show it is in another run, with a clickable mark naming what and where. Loomwright owns run files and item state
(invariant 4, D53), so the close happens in Loomwright, and Studio shows it.

## Rejected

- A bare `/autonomous` for one requirement: there's no run file, so there's nothing to stop, resume or retire, and its PR
  review breaks single drain.
- A lock that holds only while a run is live: it would let queued and parked runs silently get text they never planned
  against.
- One plan at a time per requirement: it blocks the owner from re-queuing work in a new plan, and the first-merge-wins close
  covers the risk.
- Studio checking off another run's queue item: that writes Loomwright's run file (invariant 4).
- Reading `## Status:` from the requirement file: it isn't stamped on merge.

## Honest limits

- If two runs are building the same requirement at the same moment, there can be two PRs. The Loomwright requirement pauses
  the second one at pick time, but a run already past its pick isn't caught.
- Rows that need the new keys depend on a Loomwright release that hasn't shipped yet (checked 2026-12-18: the installed
  18.28.0 has no `run_item_status`).
