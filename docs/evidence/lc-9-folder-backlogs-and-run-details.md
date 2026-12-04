# lc-9 evidence: folder backlogs, and a run's details on click

Requirement: `.supervisor/requirements/lw-cockpit/2026-12-04-210000-lc-9-folder-backlogs-and-run-details-on-click.md` (on `loomwright-meta`). Built directly in a session on 2026-12-04, on top of lc-8 (#370). No step spent Claude tokens or touched a `vendsy/*` repo.

## Validation 1: static

- `cd kernel && npm test`: 182 files passed, 1 skipped; 6135 tests passed, 27 skipped. New tests:
  - `itemStatusOf`: done, `done_with_escalation`, ABANDONED, open, nothing;
  - a folder backlog from the meta branch, with `proposed/` and `_` files skipped and its items' own status read there;
  - a folder tied to its `folder` run;
  - `readRunDetail`: from meta with config and timeline; the checkout's copy winning; 1005 Progress lines cut to the newest 1000 with `progress_cut: 5`; `not_found` for a missing run or a sidecar's name; `invalid_input` for `../etc/passwd`;
  - the route answering 200, 404 and 400.
- `cd app && npm test`: 129 files, 3789 tests passed. New tests:
  - opening a run reads its details (where from, config, timeline, the cut note) only once opened;
  - a folder row reads "Folder: archive-approved · Never run";
  - the evidence order: board, then a run's done check-off, then the item's own stamp. A `skipped` check-off falls through.
- One bug caught by the new tests before it shipped: `^done\b` doesn't match `done_with_escalation`, because `_` is a word character. The pattern is now `^done(?:\b|_)`.
- Typechecks clean. `scripts/check-docs.sh`: OK. `docs/ARCHITECTURE.md` now counts thirteen cockpit routes and thirty-four console routes.

## Validation 2: the running system

The kernel was built from this branch and the service reinstalled. The installed build's reader, joined with each workspace's cached board exactly as the tab does:
- **Loomwright** (`~/studio-work/loomwright`): 72 backlogs (42 folders), 290 ms.
  - 22 with work still to do, including **`archive-approved`: folder, Never run, 15 to do**.
  - Every backlog the owner named reads Never run: right-sized routing, generic-claim-budget, selvedge app-aware checks, lane-resume-and-closeout-gaps, and archive-approved.
  - Old folders mostly read settled, from their items' own done stamps. The clone's board covers one folder, so without those stamps all 42 would have read "Never run".
- **loomwright-studio:** 71 backlogs (7 folders), 249 ms, 3 with work: 28l (never run), phase-8-22, and the folder phase-8-23.
- **Run details:** `automate-2026-12-03-162227` reads from `loomwright-meta` with 3 config lines and 19 Progress steps, including its 3 `wave built` lines.

**Not walked in the app.** A freshly relaunched Studio window takes no background clicks (see the lc-7 and lc-8 evidence). Owner step: Loomwright workspace → Automate runs. Backlogs should show "Folder: archive-approved · Never run · 15 still to do". Clicking any run should show its timeline under its items.

## Limits

- A folder backlog's items are its direct `*.md` files (not starting with `_`). A folder that holds plan docs in its subfolders is judged per folder.
- An item that is genuinely unstamped, never checked off by a run and absent from the board reads as still to do. Some of Loomwright's older folders hold such items, for example `automate-followups` (6) and `parallel-automate` (5).
- The timeline keeps the newest 1000 Progress lines.

## Erratum (2026-12-04, PR #372)

The "22 with work still to do" count above was too high. Studio's item reader then knew only `done`, `pending`, `ready` and `brief-shipped`. It counted `parked` items, `00-*` overviews and `operator-run/` hand-run tasks as still to do, which also explains the `automate-followups` (6) and `parallel-automate` (5) counts under Limits. With the reader matched to Loomwright's `item-state` (#372: 18.7.1, which also ignores status lines quoted in code fences), the same meta branch reads 9 with work. `archive-approved` still reads 15 to do. The `*/operator-run` folders are no longer listed. #372 also stops counting board states `parked`, `proposed` and `follow_up` as still to do. A `follow_up` is a dismissed-finding draft under `proposed/` that `/automate` can't run until `followup-bundle` makes it a requirement, so it is counted by name instead.
