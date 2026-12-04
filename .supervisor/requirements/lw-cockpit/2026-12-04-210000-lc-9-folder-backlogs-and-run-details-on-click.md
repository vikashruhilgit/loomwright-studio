# lc-9 — Folder backlogs, and a run's details on click

**As the** owner,
**I want** every requirement folder waiting to be run to show under Backlogs, like a plan doc, and to see everything about a run when I click it,
**so that** a `/automate --folder` source like `archive-approved` is never invisible, and I can read a run's whole story without opening its file.

## Why
On 2026-12-04, after lc-8 (#370), the owner looked for `/loomwright:automate --folder .supervisor/requirements/archive-approved --parallel 3 --limit 15` in the Loomwright workspace and found it nowhere.
- It has never run, and lc-7's Backlogs lists only `_BACKLOG*.md` plan docs. Loomwright's meta branch has 36 requirement folders with no plan doc, `archive-approved` (15 items) among them.
- Clicking a run (lc-6) shows only its items. Its source, config, live item, and the timeline of what happened (its `## Progress` lines) can only be read in the run file.

A folder list needs item states. In Studio's Loomwright clone, the backlog report reads only the working tree, which holds one requirements folder; the rest live on the meta branch. So without more evidence every old folder would read "never run". Each item's own done stamp (`## Status: done …`, written at close-out) is that evidence.

## Acceptance criteria
1. **Folders show under Backlogs.**
   - Every folder under `.supervisor/requirements/` (checkout and meta branch) that holds requirement files (`*.md` not starting with `_`) and no `_BACKLOG*.md` shows under Backlogs as a folder backlog, with its items.
   - `proposed/` is never one: it holds Loomwright's undecided drafts.
   - A run that worked on a folder backlog is one whose `## Source` is `folder <that folder>`, or whose Queue names one of its items.
2. **An item's evidence, in order:**
   1. The backlog report's state.
   2. Else the newest run's check-off.
   3. Else the item file's own status. Its last `## Status:` line: `done…` is settled; `done_with_escalation — ABANDONED` is abandoned, also settled; `pending`, `ready` or none is open.
   4. Else the plan's check mark.
   The kernel reads each item's status from the checkout, else the meta branch, batched and cached by blob id.
3. **A folder with open items and no run reads "Never run · N still to do"**, like a plan doc. `archive-approved` in the Loomwright workspace reads "Never run · 15 still to do".
4. **Clicking a run shows all of it** in place: its items (as today), and:
   - its source;
   - origin (checkout, or meta branch and commit);
   - `--parallel`;
   - its `## Run Config` lines;
   - its `## Current` block (live item, status, branch, PR, pause reason, ready sha);
   - its whole `## Progress` timeline, each line with its time, in file order.
   The details come from a new route, `GET /loomwright/workspaces/:id/automate-runs/:run_id`, read when the run is opened. It answers `404 not_found` for an id with no run file, and `400 invalid_input` for an id that isn't a run id. Every value is untrusted text, cut to one line; the timeline keeps at most 1000 lines and says when it is cut.
5. Read only, fail closed, as lc-6 and lc-7. A run's details never change what `run-state.ts` reads.

## Non-goals
- Starting a run from a folder backlog.
- Showing sidecar files (supervisor or review results) in the details.

## Owner decisions
- (decided 2026-12-04) Details open on click, not behind a separate icon.

## Priority: MVP
The owner looked for a queued folder run and couldn't find it.

## Validation (must pass before merge)
1. **Static:** `cd kernel && npm test` and `cd app && npm test`. These include:
   - folder backlogs from checkout and meta, with `proposed/` skipped;
   - item status read from the meta branch;
   - the evidence order;
   - the run-detail route: found, 404, 400, the cut timeline.
2. **Running system:**
   - In the Loomwright workspace's Automate runs tab, Backlogs shows `archive-approved` as "Never run · 15 still to do". Old settled folders don't show among those with work to do.
   - Clicking `automate-2026-12-03-162227` in loomwright-studio shows its Progress timeline with the wave PR lines.

## Depends on
lw-cockpit/2026-12-04-190000-lc-8-search-on-every-loomwright-list.md

## Touches
kernel/src/automate/run-history.ts
kernel/src/console/loomwright.ts
kernel/test/automate-run-history.test.ts
kernel/test/automate-run-history-meta.test.ts
kernel/test/console-contract.test.ts
kernel/test/console-foundation.test.ts
kernel/test/loomwright-catalogue.test.ts
app/src/api/contract.ts
app/src/screens/loomwright/AutomateRunsTab.tsx
app/src/screens/loomwright/AutomateRunsTab.test.tsx
app/src/screens/loomwright/cockpit-api.ts
app/src/screens/loomwright/model.ts
app/src/screens/loomwright/loomwright.css
docs/architecture/loomwright-cockpit.md
docs/ARCHITECTURE.md
docs/evidence/lc-9-folder-backlogs-and-run-details.md

## Status: pending

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-04T14:09:32Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/371
