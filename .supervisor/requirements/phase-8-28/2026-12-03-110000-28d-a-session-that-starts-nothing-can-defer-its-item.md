# 28d — A session that starts nothing can defer its item, so the next poll wakes it again

**As the** owner,
**I want** a playbook session that deliberately does nothing for an item (for example because a run is already live) to be able to say so,
**so that** the item is woken again on a later poll instead of being counted as handled and skipped forever.

## Why
Phase 8 exit walk, 2026-12-03 (kernel `f8cd33c9`, Loomwright 18.3.0, crew `p8-26-1`), walk step 1. Playbooks 21 (GitHub) and 22 (ClickUp) woke sessions 273 and 274 for issue #49 and ClickUp 86bd84urv. Both read `kernel_automate_state` = `live` (see 28c), started nothing as the playbook says, and told the owner "the next poll can retry". It can't. Both runs (3675, 3676) ended `done` because the session completed, and the 05:14 poll skipped #49 as `skipped_duplicate` (`poll_item_skipped`, dedupe key `{"playbook.id":21,"item.id":"github:…#49"}`). Both sessions also tried `kernel_request_stop` with a handoff note and were denied `tool_not_allowed`: it isn't in the crew charter. Even if it were granted, a requested stop also ends the run `done` (`attachEnding`, `kernel/src/playbooks/runs.ts`).

Mechanism: a run ends `done` whenever its session completes (`attachEnding`), and `doneWithKey` counts every `done` run with the same dedupe key. No session outcome means "I did nothing for this item; wake it again".

## Owner decisions
- 2026-12-03: "Defer tool": a kernel tool a playbook session can call. The run ends `deferred`, the dedupe check ignores it, and the next poll wakes the item again. Which playbooks use it, and when, stays the playbook's policy (invariant 1).
- 2026-12-03: what was 28e (`kernel_request_stop` denied in crew sessions) folds into this item. That denial is correct, because the charter doesn't grant it, and the defer tool is the real need.

## Acceptance criteria
- [ ] A kernel tool `kernel_run_defer` (inputs: a short `reason`, optional `idempotency_key`), callable only from a session that belongs to a playbook run with an item, records one `run_deferred` event for the session and answers what the kernel will do. Called from any other session, it is refused with a named reason.
- [ ] When that session ends `completed` (or `stopped` after its own stop request), its `playbook_runs` row ends `deferred`, not `done`. A `deferred` run is never counted by the dedupe check, so the next poll queues the same item again. A deferred run that ended any other way stays `failed`, as today.
- [ ] Repeat deferral is bounded by mechanism, not by a built-in policy. The run records how many times this item was deferred under this playbook, and the poll's queue event carries it. Nothing caps it in the kernel.
- [ ] The tool belongs to the `automate_tickets` job, so a charter with that job is flagged by charter readiness as missing it until the owner approves a charter change that adds it. It is never granted implicitly.
- [ ] `kernel_automate_state`'s description says to call `kernel_run_defer` when it answers `live`, and Wright's guide (`brain/guide.ts`) says the same where it says "start nothing while a run is live".
- [ ] Tasks / the run history shows a deferred run as deferred, with its reason.
- [ ] Tests: deferred run → next poll queues the item again (no `poll_item_skipped`); a plain completed run still dedupes; a defer from a non-playbook session is refused; the charter-readiness gap is flagged.

## Non-goals
- Retrying on a timer of the kernel's choosing: the poll's own schedule is the retry.
- Changing what `done` means for any other run.

## Priority: MVP
Without it, every live-run collision silently consumes the ticket (phase 8 walk step 1).

### Assumptions
- Defect evidence: observed (runs 3675–3680, events 51781–51836, sessions 273/274 output).

## Validation (must pass before merge)
1. `cd kernel && npm test` (and the app's tests if Tasks changes).
2. Running system: after reinstall and the charter change, a ticket session that finds a live run calls `kernel_run_defer`; its run reads `deferred`; the next poll queues the item again.

## Depends on
none (28c is what makes the run stop reading live; this item stands alone)

## Touches
kernel/src/playbooks/runs.ts
kernel/src/automate/runner.ts
kernel/src/features/catalogue.ts
kernel/src/brain/guide.ts
kernel/test/playbook-runs.test.ts
docs/architecture/automate.md


<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-03T10:44:48Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/345
