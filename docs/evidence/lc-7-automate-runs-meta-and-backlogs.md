# lc-7 evidence: Automate runs reads the meta branch and lists every backlog

Requirement: `.supervisor/requirements/lw-cockpit/2026-12-04-160000-lc-7-automate-runs-reads-the-meta-branch-and-lists-every-backlog.md` (on `loomwright-meta`). Built directly in a session on 2026-12-04. No step spent Claude tokens or touched a `vendsy/*` repo.

## Validation 1: static

- `cd kernel && npm test`: 182 files passed, 1 skipped; 6125 tests passed, 27 skipped.
  - It includes the new `kernel/test/automate-run-history-meta.test.ts` (10 tests). Each test uses a real git repo: a `main` checkout naming `loomwright-meta` in its `.gitignore`, and that branch, read at `refs/remotes/origin/loomwright-meta`, holding run files, a sidecar, a stale `running` lane file, requirement files and three plan docs.
- `cd app && npm test`: 128 files, 3778 tests passed, including 7 new Automate runs tab tests.
- Both typechecks clean. `scripts/check-docs.sh`: OK.
- Mutation checks, each failing a test and then reverted:
  - letting the meta copy of a run shadow nothing (both copies show);
  - re-reading every meta blob on each read (the cache test fails).
- Never live: `readRunState` / `summarizeRuns` on the fixture reads `idle` while the meta branch holds a `running` run file (test "never makes the workspace live").

## Validation 2: the running system

The kernel was built from this branch and the service reinstalled. Then the installed build read Studio's own clone of this repo (`~/studio-work/loomwright-studio`), which has no `.supervisor/automate/` of its own:
- **Meta branch:** `loomwright-meta` at `60ab8b4b` (`refs/remotes/origin/loomwright-meta`), 808 run-folder files and 64 plan docs listed in 63 ms. All 808 blobs were read in one `cat-file --batch` in 21 ms; 202 of them are run files.
- **The page:** 202 runs, 0 problem rows. 191 ms for the first read and 78 ms for a repeat (cached).
- **`automate-2026-12-03-162227`:** reads `done` from `meta`, with lane and wave PRs per item: lc-1 348+351, lc-2 353+354, lc-3 356, lc-4 357+358. Each brief comes from the meta branch's requirement files.
- **Plan docs the owner named:**
  - `phase-8-28/_BACKLOG-…-28l-generic-claim.md`: 1 item, no run. With the board's `open` for 28l, the tab reads "Never run · 1 still to do".
  - `auth-switch/_BACKLOG-…-switch-auth-provider-in-the-app.md`: 5 items, no run file names it. The board reads its items done or abandoned, so "Nothing left to do".
  - `wright-aware/_BACKLOG-…-wright-knows-studio-and-learns.md`: 6 items. Run `automate-2026-11-28-074140` re-queued some of them.
- **Live state** of the workspace after the read: `idle`. The two stale lane files on the meta branch (`automate-2026-10-20-112616-L2`, `automate-2026-11-01-042119-L9`) show as "Running (not live here)" and leave single drain alone.

**In the app (owner switched Spaces, 2026-12-04 ~17:20).** The loomwright-studio workspace's Automate runs tab read:
- "202 runs · showing 1 to 50, newest first";
- "Includes runs read from loomwright-meta at 60ab8b4b (as last fetched)";
- Backlogs first, with 28l marked "Never run · 1 still to do · 1 open".

The first walk also showed two wrong rows, fixed below (3 and 4). After the fixes, the installed kernel and the workspace's cached board give "2 of 64 with work still to do · 1 never run":
- 28l: never run, 1 open;
- phase-8-22: 1 item still `proposed`, 4 runs.

The final relaunch's fresh window exposed no accessibility tree to click, so that last state was computed from the installed kernel's answer and the board body, with the tab's own rule. It was not re-screenshotted.

## Found in the build, fixed before this PR

**Every plan doc is stamped as an index.** Loomwright's Product Owner stamps every plan doc `## Status: done (index document — nothing to implement)`, 28l's included. The first cut used that stamp to say "never needs running" and so hid 28l. The stamp is the doc's own (the doc is no work item) and says nothing about its items, so it no longer affects "Never run". lc-7's AC3 is amended on `loomwright-meta` to say so.

3. **Bare checklist names.** Older plan docs (auth-switch's, phase-8-20's) list bare `<file>.md` names beside the plan instead of full paths. They read "Never run · 5 not on the board" until relative entries were resolved: a bare name beside the plan doc, `<folder>/<file>.md` under `.supervisor/requirements/`, `..` dropped.
4. **Moved items.** A plan whose items were moved (github-app's superseded plan lists paths whose files now live in `superseded/`) has no board rows. Each plan item now carries the newest run's check-off (`run_check`). With no board row, an item a run checked off (`done`/`skipped`/`abandoned`) counts as settled, and only then does the plan's own mark decide.

## Limits

- **Never fetched.** The meta branch is read as last fetched. Loomwright's own runs pull it on entry, but nothing in Studio fetches it, so a run pushed from elsewhere shows after the next fetch.
- **Plan doc runs come only from run files.** A run is matched to a plan doc only when its `## Source` names the doc or its Queue names one of the doc's items. Runs whose files are gone (the original auth-switch and wright-aware runs left none) can't be shown.
- **D54 polish gate:** no mockup first, as with lc-3 and lc-6.
