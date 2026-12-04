# lc-6 evidence: the Automate runs tab

Requirement: `.supervisor/requirements/lw-cockpit/2026-12-04-140000-lc-6-the-loomwright-screen-lists-every-automate-run-and-its-items.md` (on `loomwright-meta`). Built directly in a session on 2026-12-04, not through `/automate`. No step spent Claude tokens or touched a `vendsy/*` repo.

## Validation 1: static

- `cd kernel && npm test`: 179 files passed, 1 skipped; 6097 tests passed, 27 skipped (rerun after both fixes below). It includes `kernel/test/automate-run-history.test.ts`, which now has 13 tests after the two fixes below.
- `cd app && npm test`: 126 files, 3762 tests passed.
- Both typechecks clean. `scripts/check-docs.sh`: OK.
- Mutation checks on `kernel/src/automate/run-history.ts`. Each one failed a test and was then reverted:
  - dropping the run-title check makes sidecars rows;
  - throwing on an oversized file instead of returning its problem row;
  - ordering by name instead of by the id's date and time.

## Validation 2: the running system

Kernel and app were built from this branch, the service reinstalled (`studio service install`) and the app packaged and relaunched.

**Real run files, read by the installed build's reader:**
- On this repo's own checkout (202 run files): all 202 read, 0 problem rows, in 0.23 s for one 200-run page.
  - Of 339 items, 326 got PRs and 322 got a brief.
  - `automate-2026-12-03-162227` reads `done`, `--parallel 2`, 4 of 4.
  - lc-1 → PR #348 plus wave PR #351; lc-2 → #353 plus wave #354; lc-3 → #356; lc-4 → #357 plus wave #358.
  - Each lc item shows its brief, e.g. `.supervisor/jobs/done/2026-12-03-lc-1-loomwright-cockpit-contract-seams.md`.
- On the studio-sandbox workspace: 7 runs.

**In the app** (studio-sandbox workspace, Automate runs tab):
- `1-run-list.jpg`: "7 runs · showing 1 to 7, newest first".
  - The paused run `2026-12-03-230008-studio-tickets` is first, with "Paused: claim_unreadable".
  - Each run shows its source, items checked off and times.
- `2-paused-run-open.jpg`: the paused run opened. Its live item reads "Now: running on feature/add-horn-sh" with "PR #59" as a link. Both items read "No job recorded": their run files and requirement files record no brief.
- The PR link was not clicked in the walk, because it would open the owner's browser. Its two halves are tested:
  - the tab calls `openExternal` with the URL (`AutomateRunsTab.test.tsx`);
  - the app's link allowlist admits exactly `https://github.com/<owner>/<repo>/pull/<n>` (`electron/open-external.test.ts`, 17 cases).

## Found live, and fixed before this PR

1. **Order across id formats.** Run ids here come in three shapes: `automate-2026-11-17-001`, `20261203-163153`, `2026-12-03-230008-studio-tickets`. Sorting by name put the oldest `automate-…` run first and the newest, paused run last.
   - Fix: runs now sort by the date and time in the id (`timeKey`). Ids with no date go last.
   - `1-run-list.jpg` was taken after this fix.
2. **Times out of order.** The run `20261203-180000` opens its `## Progress` with two `18:00:00Z` lines, then continues from `16:59:08Z`. The tab read "23:30, 3 Dec to 22:34, 3 Dec".
   - Fix: it now shows the earliest and latest times, not the first and last lines.
   - `1-run-list.jpg` was taken before this fix, so its second and third rows still show the old times. The kernel serving the app now has the fix (reinstalled after it).

## Limits and open points

- **The loomwright-studio workspace shows no runs.** Studio's clone of this repo (`~/studio-work/loomwright-studio`) has no `.supervisor/automate/`: in branch mode its 808 run files live on `loomwright-meta`.
  - They aren't pulled into the clone here. Two old lane files there still read `running`:
    - `automate-2026-10-20-112616-L2`
    - `automate-2026-11-01-042119-L9`
  - So the kernel would treat that workspace as having a live run, and single drain would refuse its exclusive actions. Those two stale files are a separate cleanup.
- **AC2's "each a link" needed the app's link allowlist widened** to GitHub PR pages (`app/electron/open-external.ts`), one strict shape. Nothing else opens.
- **Owner decisions in the requirement:** the Runs tab stays separate (the PO default; this PR keeps it). The job-link question is settled: Loomwright's close-out writes `- **Brief:**` into the item's done stamp, and only that is read.
- **D54 polish gate:** no hi-fi mockup was made first. The tab uses only existing tokens and components, like lc-3. Light mode and keyboard were not walked in the app; the tab's controls are buttons and links, with `aria-expanded` on each run.
