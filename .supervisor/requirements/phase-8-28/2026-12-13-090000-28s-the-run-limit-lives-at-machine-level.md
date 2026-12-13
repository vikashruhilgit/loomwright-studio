# 28s — The run limit is set where the machine's settings live, not inside a project

## Status: pending

**As the** owner,
**I want** the "Runs at once" limit shown and set in one machine-level place,
**so that** I don't open one project to change a setting that applies to every project.

## Why
- **Observed, 2026-12-13 (phase 8 D74 walk):** to let studio-sandbox's resumed run start beside Loomwright run `automate-2026-12-09-005520`, the owner had to open the *loomwright* workspace's Run settings tab and set "Runs at once" to 2 (event 115804 `automate_run_limit_set {runs_at_once:2}`). The owner asked: "if its accross all project then why its in a project?"
- The limit is one file for the machine, `config/run-limit.json` (D55, `kernel/src/automate/run-queue.ts` `RUN_LIMIT_FILE`). The only control is in each workspace's Run settings tab (`app/src/screens/loomwright/ProjectSettings.tsx`, added by lq5 #380), so every project's tab edits the same value, and the main Settings screen has none. The Queue tab's read-out (`RunQueue.tsx`) links to that per-project tab.
- The Loomwright page already has a machine-level section above the workspace list, "Watch this machine" (one watcher per machine, whatever the number of projects). That is the pattern to follow.

## Acceptance Criteria
- [ ] The run limit is set in exactly one machine-level place: the Loomwright page's machine section (beside "Watch this machine"), or Settings. Its text says it applies to every project.
- [ ] No project's Run settings tab edits the limit. A project's Queue tab keeps a one-line read-out of the current value ("Runs at once across projects: N" / "not set, so one at a time") that links to the machine-level control.
- [ ] Unchanged: the route (`PUT /automate/run-queue/limit`, owner only, refused to a kernel-started session), the file, D55's unset-is-one-at-a-time, and the 1–32 range.
- [ ] App tests cover: the control in its new place, its absence from Run settings, and the read-out's link.

## Non-goals
- A per-project limit (each checkout already runs one at a time; nothing has needed a lower per-project cap).
- Changing D55's semantics or default.

## Validation (must pass before merge)
1. The app's tests and typecheck; `cd kernel && npm test` if anything kernel-side moves.
2. In the installed app: set the limit from its new place; every project's Queue tab shows the new value; no Run settings tab shows an input.

## Owner decisions
- 2026-12-13: "Yes, file it" (move the run limit to a machine-level spot), after the walk's run-limit raise.
