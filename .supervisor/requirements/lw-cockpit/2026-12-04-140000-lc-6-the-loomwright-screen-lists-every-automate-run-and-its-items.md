# lc-6 — The Loomwright screen lists every /automate run and its items

**As the** owner,
**I want** one tab on a workspace's Loomwright screen that lists every `/automate` run, live and finished, with each run's items, their PRs and their jobs,
**so that** I can see what Loomwright did in this project, and what it is doing now, without reading run files by hand.

## Why
On 2026-12-04 the owner opened the Backlog tab to see the project's work and asked "are these all jobs or what?". It isn't a jobs list. The Backlog tab lists requirement files and the state each one's stamp says (lc-3, AC2). The Runs tab shows only what is live now (`running`: run ids, lanes, kernel sessions) and each cockpit action's last run (`RunsTab.tsx`). Nothing in Studio lists past `/automate` runs. This checkout holds 202 run files under `.supervisor/automate/`, for example `automate-2026-12-03-162227` (lc-1..lc-4: 4 items, 3 waves, PRs #348/#351/#353/#354/#356/#357/#358). The kernel already reads run files fail-closed (`kernel/src/automate/run-state.ts`, phase 8 item 09), but only to answer whether one is live.

## Acceptance criteria
1. Given a saved workspace whose checkout has run files, when the owner opens its Loomwright screen, then an **Automate runs** tab lists one row per run file (found by its `# Automate Run:` title, never by name; sidecars are never rows), newest first. Each row shows the run id, its title and source (prompt, folder or backlog doc), `## Status` (running, paused or done, plus `pause_reason` when paused), `--parallel N` when the run had lanes, its item count with how many are checked off, and its first and last `## Progress` timestamps.
2. Opening a row shows its `## Queue` in order. For each item it shows the requirement path, its check-off (`- [ ]`, `- [x]`, or `- [x] … # skipped:` / `# abandoned:` with the reason), and each PR the run's `## Progress` or `## Current` names for it (lane PR, and wave PR where there is one), each a link. The live item from `## Current` is marked, with its status and branch.
3. Each item also shows the Launch Pad job brief the run made for it when the run's files record one. A run whose files record no brief for an item says "no job recorded", never guesses one from `.supervisor/jobs/` by name. (Which file links an item to its brief in 18.3.0 is an open question below. Launch Pad settles it by reading the run's sidecars, not by asking the owner.)
4. Reading is the kernel's, read-only and fail-closed like `run-state.ts`. A run file that is unreadable, too large (`MAX_RUN_FILE_BYTES`) or malformed shows as one row that says so, and never hides the other runs. Every value from a run file is untrusted data, cut to one line, and never run or interpolated. The list is bounded: the newest 50 runs show, with a "show older" step. The workspace read does not slow down with hundreds of run files: the list is its own route, not a field of `GET /loomwright/workspaces/:id`.
5. The tab is on the strip (`PROJECT_TABS`) beside Runs, deep-linkable as `#/loomwright/<id>/automate-runs[?run=<run_id>]`, and keyboard-navigable like the other tabs. Its words say "run" and "item", never "job" for an item: the Backlog tab's question showed the words were being mixed up. Its look follows the approved design system (`docs/DESIGN.md`). A mockup comes before polish, as D54 asked for lc-3.

## Non-goals
- Changing, resuming, archiving or merging a run from this tab. It is read only. Actions stay on the Actions area and Loomwright's own gates.
- Re-deriving an item's state the way `/backlog` does. This tab shows what the run file says; the Backlog tab stays the state authority.
- Fixing the Backlog tab's merged-but-unstamped gap. That is a Loomwright change (`backlog.sh` keys) plus stamping 28g–28k, tracked separately.

## Owner decisions
- (open) Whether the existing Runs tab ("Live now" plus action runs) folds into this tab as its top section, or stays separate. The PO default is to keep it separate: Runs is live state, and Automate runs is history.
- (open) Where an item's job brief is recorded in 18.3.0 run files (AC3). If nothing records it, AC3 shows "no job recorded" everywhere, and a Loomwright change to record it is filed instead.

## Priority: MVP
The owner's first question on the screen was "what has Loomwright done here", and no tab answers it.

## Validation (must pass before merge)
1. **Static, kernel and app tests:** `cd kernel && npm ci && npm test` and `cd app && npm ci && npm test`. These include:
   - a fixture checkout with a done parallel run, a paused run, a sidecar, an oversized run file and a malformed one;
   - mutation checks that a sidecar never becomes a row and an unreadable file never hides the others.
2. **Running system, the installed app:** open the loomwright-studio workspace's Automate runs tab. Expected:
   - `automate-2026-12-03-162227` shows `done`, `--parallel 2` and 4/4 items, with lc-1..lc-4's lane and wave PRs as listed above;
   - an item of a paused or skipped run shows its reason.

   Record screenshots under `docs/evidence/`.

## Depends on
none

## Touches
kernel/src/automate/run-state.ts
kernel/src/console/loomwright.ts
kernel/test/automate-run-state.test.ts
kernel/test/console-loomwright-runs.test.ts
kernel/test/fixtures/automate-runs/
app/src/api/contract.ts
app/src/screens/loomwright/ProjectTabs.tsx
app/src/screens/loomwright/route.ts
app/src/screens/loomwright/model.ts
app/src/screens/loomwright/AutomateRunsTab.tsx
app/src/screens/loomwright/AutomateRunsTab.test.tsx
app/src/screens/loomwright/loomwright.css
docs/architecture/loomwright-cockpit.md
docs/evidence/lc-6-automate-runs-tab.md

## Status: pending

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-04T11:16:11Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/368
