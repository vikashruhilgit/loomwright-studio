# The answer-relay coordinator is linked to its run at start (2026-12-12, D82)

## The defect
Run `automate-2026-12-09-005520`, read-only from `~/.loomwright-studio/studio.db`:

| session | what | launch (`runLaunchOf`) | linked in `lane_runs`? |
|---|---|---|---|
| 505 | the owner's Resume, 04:46:39Z to 04:48:03Z | `resume` of the run (queue 13653) | yes: row 2 names 505 |
| 506 | the project Manager, auto mode, answers 505's question (`kernel_run_question_answer`) | none (a Manager session) | no |
| 507 | the kernel carries the answer back, 04:49:42Z to 04:50:13Z | `continue`, `of: resume`, same run id, continues 505 (queue 13655) | **no** |

507 then ran exactly the shape #448 admits, and it was refused:

| event | command | decision |
|---|---|---|
| 112267 | `git -C …/loomwright-lanes/automate-2026-12-09-005520/L9 merge --no-ff 4c768c29… -m "Merge lane L8 PR #1166 — serialized before L9 (scope re-gate)"` | deny `checkout_confinement` |

The Manager then escalated it to the owner (event 112284).

## Root cause
The lane-integration gate (`kernel/src/loomwright/lane-integration-gate.ts`) admits the merge only for a session that
coordinates the run: a `resume` launch of that run, or the session `lane_runs.coordinator_session` names. 507 was neither:
- its launch's kind is `continue`. A continuation runs as the kind it continues (`of`) and keeps that kind's policy, but
  the gate read only `kind === "resume"`;
- nothing linked it. Only the lane watch wrote `lane_runs`, on a 15 s timer, and its `parallelOwnerCommand` returned
  nothing for a `continue` launch, so it never linked a continuation. The row still named 505.

So the defect is in who writes the link, not in the gate. Every other coordinator-scoped mechanism reads the same row (the
lane answer, note and card, the D63 wake, auto-resume's env, the lane watch's stop), so all of them still named 505 too.

The lane-sampler pin (#446, `kernel/src/loomwright/lane-sampler-pin.ts`) does **not** share this dependency. It reads the
policy's `loomwrightRunId`, and a continuation keeps its launch kind's policy. A `resume` continuation is pinned to its run
id at launch (`promptOf`), and a new run's call is pinned by the gate to the checkout's one running parallel run, with no
`lane_runs` read. The new test checks 507's start policy: the sampler is admitted for its own run and refused for another.

## The fix
`kernel/src/loomwright/coordinator-link.ts` `linkCoordinator` is now the one writer of the link. A newer session replaces
the link and reopens a settled row. An older session never replaces a newer one.
- **At start.** `automate/launch.ts` `startRun` links every parallel coordinator it starts, right after the start
  returns. The session's first tool call reaches the gate from an I/O callback, which cannot run before that synchronous
  write. Every kernel coordinator start goes through `startRun`: the owner's Resume, the D63 wake, and a continuation
  carrying an owner reply, a Manager answer or an approval decision. Each is linked to its resumed run id, and to every
  run the session it continues was linked to. That covers a continuation of a new backlog run, whose id Loomwright made
  after the launch. A failed write is one `coordinator_link_failed` event and never fails the step.
- **On the timer.** The lane watch keeps linking a new backlog run once Loomwright has made its id (`linkLaneRuns`), now
  through the same function. It reads a continuation as the kind it continues.
- **The gate.** It reads the link through `linkedRunsOf`, which accepts the raw or the resolved checkout spelling. Its
  fallback, a resume's own run, holds only until a link names another session.
- **Auto-resume** starts no kernel session: Loomwright's `scan` relaunches lanes, not the coordinator. There is nothing
  to link there.

The gate is not widened. A session of another run, the Manager's own session, an unlinked session and a settled link are
all still refused.

## Live acceptance (read-only harness)
`coordinator-relay-link/live-112267.harness.ts` opens the live store with `readonly: true`. It reads event 112267,
sessions 505 to 507, run `automate-2026-12-09-005520`'s `lane_runs` row and the recorded launches of 505 and 507. It
decides the command with this branch's gate twice: against the live store as it stands, then against a scratch store
(a fresh temp data dir) into which those rows are copied and the start's link is replayed (`runsAtStart` →
`linkCoordinator`, as `startRun` does). The lane table and L9's git objects are read from the live disk, read-only. Run
with a vitest config whose `include` names the harness, from `kernel/`:
`npx vitest run --root .. --config <config>`. Output, 2026-12-12 (paths shortened):

```json
{
  "event_112267": { "session": 507, "recorded": "checkout_confinement", "command": "git -C …/L9 merge --no-ff 4c768c29… -m \"…\"" },
  "live_lane_runs_row": { "id": 2, "parent_run_id": "automate-2026-12-09-005520", "coordinator_session": 505, "settled_at": null },
  "launch_505": { "agent": "lw-manager", "kind": "resume", "run_id": "automate-2026-12-09-005520" },
  "launch_507": { "agent": "lw-manager", "kind": "continue", "of": "resume", "run_id": "automate-2026-12-09-005520", "continues": 505 },
  "before": { "session_507": "not a lane merge of this session (deny)", "session_505": { "kind": "ok" } },
  "runs_at_start_507": [{ "parentRunId": "automate-2026-12-09-005520", "ownerCommand": "/loomwright:automate --resume automate-2026-12-09-005520" }],
  "linked_coordinator_after": 507,
  "policy_112267": { "decision": "allow", "reason": "bash_prefix_allowed" },
  "after": {
    "session_507": { "kind": "ok", "gitCwd": "/Users/vikashruhil/studio-work/loomwright-lanes/automate-2026-12-09-005520/L9" },
    "session_505": "not a lane merge of this session (deny)",
    "session_506_manager": "not a lane merge of this session (deny)",
    "unlinked_999": "not a lane merge of this session (deny)"
  }
}
```

Both 505 and 507 map to run `automate-2026-12-09-005520`: 505 through its `resume` launch and the live link, 507
through its `continue`-of-`resume` launch, which names the same run id and continues 505. `before` reproduces the live
refusal on the live link. `after` admits 507 and refuses the superseded 505, the Manager's 506 and an unlinked session.

## What still waits for the live system
After install, the next relay or Resume of a parallel run is linked at its start (its `lane_runs` row names the new
session at once, not after the 15 s watch). Its printed lane-integration merge is then admitted. Nothing here installs,
restarts or writes the live kernel or `~/studio-work/`.
