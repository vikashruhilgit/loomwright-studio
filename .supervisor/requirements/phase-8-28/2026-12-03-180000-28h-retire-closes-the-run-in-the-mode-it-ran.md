# 28h — Retire closes the run in the phase mode it ran in

**As the** owner,
**I want** Retire to take a run to `## Status: done` for Loomwright, not park it,
**so that** a retired run never comes back as an unfinished run the next `/automate` offers to continue.

## Why
2026-12-03, first live Retire (28c), run `20261203-163153` in `studio-sandbox`. The close abandoned both items (`queue-checkoff … abandoned`), then ran `automate-next-step.sh --resume <dir> --run <id> --session-id studio-retire-<id>`. That resume parked the run `phase_relay_unavailable` (`phase-check: unavailable — no claude on PATH`) instead of terminating it. The `automate_run_retired` event recorded `close: {outcome: parked, pause_reason: phase_relay_unavailable}`.
- Cause: the close's `--resume` carries no `--inline-phases`. A run persists its inline mode only once its driver gets past its first call (`flag_inline_phases` in `<run>.next-step.json`). This run's first PICK stopped before that (28g's `claim_holder_not_in_session`), so the resume defaulted to fresh phases. Fresh phases run `phase-check` first, which needs `claude` on `PATH`, and the kernel service's `PATH` (`/opt/homebrew/bin:<node>/bin:/usr/bin:/bin:/usr/sbin:/sbin`) has no `~/.local/bin`. Every Studio run is launched `--inline-phases` (`automateInvocation`), so the close should resume in that mode.
- Evidence (observed): the same resume, with the service's exact `PATH`, plus `--inline-phases` and `LOOMWRIGHT_CLAIM_HOLDER` set to the run's recorded `- claim_holder:`, answered `{"do":"done","step":"terminate","status":"done","remaining":0}`. The run file reads `## Status: done`, and the trail was meta-pushed (branch mode).

## Owner decisions
- 2026-12-03: "retired it, continue". The owner's Retire on this run was finished by hand with the command above, so the walk could go on.

## Acceptance criteria
- [ ] The close's `--resume` passes `--inline-phases`.
- [ ] The close's environment carries `LOOMWRIGHT_CLAIM_HOLDER`: the run file's recorded `- claim_holder:` when `isClaimHolder` accepts it, otherwise the repo's `studioClaimHolder` (28g).
- [ ] A run whose first PICK stopped before anything was persisted retires to `## Status: done`.

## Validation (must pass before merge)
1. `cd kernel && npm test`.
2. Running system: the next Retire records `close.outcome: done`.

## Touches
kernel/src/loomwright/run-close.ts
kernel/test/ (the run-close tests)
docs/architecture/automate.md

## Status: pending

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-04T09:32:26Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/350
