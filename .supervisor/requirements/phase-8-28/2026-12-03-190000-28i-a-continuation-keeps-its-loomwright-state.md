# 28i — An approval's continuation keeps the run's Loomwright state

**As the** owner,
**I want** a run session that goes on after I decide its approval to see the same Loomwright state the held session had,
**so that** the approved step (a push, a PR) runs, and isn't refused by Loomwright's own guards.

## Why
2026-12-03, phase 8 re-walk, issue #55, run `20261203-172835`. Run session 283 did the item's work. At FINALIZE it ran `git push -u origin feature/add-bell2-sh-that-prints-ring`, and the rail held that as approval 73. The owner approved once. The kernel continued the conversation as session 284 (`continueFrom: 283`, the same SDK session id). Loomwright's `guard-finalize-publish.sh` then denied the push: `automate_run_unrun … state.md names session '20261203-172835' on 'main'; the session seen at the spawn was 's-20261124-133823'`. Nothing was pushed and no PR was opened.
- Cause: the kernel gives every session row its own host-mode state dir, `loomwright-state/session-<sessions.id>` (`#makeLoomwrightStateDir`). Session 283's dir held the run's live `state.md` (`- branch: feature/add-bell2-sh-that-prints-ring`), its logs and its `finalize-gate`. Session 284 got a new, empty `session-284`. So the guard read the repo's seed `.supervisor/state.md` (`- branch: main`), and its rule (state.md's session branch must equal the publish branch) denied the push.
- Defect evidence: observed (session 284's output; `find loomwright-state/session-283` lists `state.md` and logs, `session-284` is empty; the guard rule is `run_spawn_gate` in Loomwright 18.3.0's `scripts/guard-finalize-publish.sh`, lines 1585-1638).

## Owner decisions
- 2026-12-03: "Yes, file and fix".

## Design
- The host state dir is the SDK conversation's, not the row's: `session-<root>`, where `<root>` is the first `sessions` row with the same `sdk_session_id`. A fresh session is its own root. A continuation and every resume attempt use the root's dir. One CLI per conversation (`#continuableRow`) keeps two live sessions off one dir.

## Acceptance criteria
- [ ] A continuation, and a continuation of it, run with the first session's `LOOMWRIGHT_HOST_STATE_DIR` and see the files it left there.
- [ ] A resume of a continuation uses the first session's dir.
- [ ] Separate conversations keep separate dirs.

## Validation (must pass before merge)
1. `cd kernel && npm test`.
2. Running system: the next run whose push is held and approved pushes and opens its PR (no `automate_run_unrun`).

## Not covered
Run `20261203-172835` itself: session 284 asked for nothing, so no approval will continue it, and a Resume starts a new conversation. Retire it, and re-walk with a fresh ticket.

## Touches
kernel/src/sessions/manager.ts
kernel/test/sessions-continuation-state-dir.test.ts
kernel/test/sessions.test.ts
docs/architecture/loomwright.md

## Status: pending

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-04T09:32:30Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/349
