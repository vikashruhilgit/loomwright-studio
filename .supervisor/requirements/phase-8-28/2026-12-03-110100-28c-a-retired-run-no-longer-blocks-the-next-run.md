# 28c — A retired run no longer blocks the next run

**As the** owner,
**I want** Retire on a stranded or paused `/automate` run to close that run for Loomwright as well as for Studio,
**so that** the next ticket run can start, and no `/automate` start ever tries to resume the run I retired.

## Why
Phase 8 exit walk, 2026-12-03 (kernel `f8cd33c9`, Loomwright 18.3.0), walk step 1. On 2026-12-02 the owner's Retire (via me, on their word) recorded `automate_run_retired` for run `20261124-133823` (event 51521). On 2026-12-03 both ticket sessions (273, 274) read `kernel_automate_state` = `{"state":"live","run_id":"20261124-133823"}` and started nothing.

Mechanism: 27b's retire is the kernel's memory only (`kernel/src/automate/retired-runs.ts`; by design the kernel never edits Loomwright's run file). The run file in the sandbox still reads `## Status: running`. `summarizeRuns` (`kernel/src/automate/run-state.ts:278-297`), which both `kernel_automate_state` and the backlog launch's single-drain check (`launch.ts:754`) use, never consults `retiredRunIds`. Beyond the kernel, Loomwright's own start (`skills/automate-loop/resume.md` §4) globs every run file not stamped done. With one incomplete run it asks `AUT-RESUME` (Continue / Start new / Archive), and its auto tier can answer Continue. In a session that can't ask, it fails closed with `resume_requires_flag_non_interactive`. So even with the kernel fixed, a retired run would block or be resumed. 27b's own acceptance ("a supported way to retire… so no file is moved by hand") was met for the carry rule only.

## Owner decisions
- 2026-12-03: "Loomwright helper". Loomwright gets a sanctioned helper that archives an incomplete run file (what its own `Archive` answer does today, which the model carries out by hand: `automate-next-step.sh` `ns_resume_choice archive`). Studio's Retire calls that helper through the contract, so Studio still never edits Loomwright's run files.

## Acceptance criteria
- [ ] (Loomwright, separate repo) A documented helper, for example `automate-helpers.sh archive-run <automate_dir> <run_id>`, archives one incomplete run file so `resume-glob` no longer lists it. It refuses while the run lock has a live holder, is idempotent, and is listed in `capabilities.json`.
- [ ] Studio's Retire calls that helper (resolved from the active install's contract) for the run being retired, after the same checks Retire makes today, and records the helper's outcome on the `automate_run_retired` event. If the contract has no such helper, Retire says plainly that the run file is still open for Loomwright, and that the next run will be blocked until it is archived.
- [ ] `summarizeRuns` (and therefore `kernel_automate_state` and the backlog launch) does not count a retired run as `live`, as defence in depth while a run file is not yet archived.
- [ ] Tests: retire → state `idle` and a backlog launch proceeds; the helper missing from the contract → named warning; the helper refusing on a held lock → Retire refused.

## Non-goals
- The kernel moving or editing a run file itself.

## Priority: MVP
Blocks phase 8 walk step 1.

### Assumptions
- Defect evidence: observed (events 51521, 51781–51836; session 273/274 tool results; the sandbox run file reads `## Status: running`).
- That Loomwright would ask `AUT-RESUME` or fail closed for the retired run comes from reading `resume.md` §4 and `automate-next-step.sh` (18.3.0). It was not observed in this walk, because the kernel refused first.

## Validation (must pass before merge)
1. `cd kernel && npm test`.
2. Running system: Retire a stranded run, then `kernel_automate_state` reads `idle`, and the next ticket run starts and reaches `/automate` intake without an `AUT-RESUME` ask.

## Depends on
The Loomwright helper release, for the Retire half. The `summarizeRuns` half does not depend on it.

## Touches
kernel/src/automate/run-state.ts
kernel/src/automate/runner.ts
kernel/src/automate/launch.ts
kernel/src/gui/paused-runs.ts
kernel/src/loomwright/contract.ts
kernel/test/automate-run-state.test.ts
docs/architecture/automate.md


<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-03T10:44:44Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/344
