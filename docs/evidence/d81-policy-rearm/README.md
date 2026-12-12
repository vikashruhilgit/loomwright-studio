# D81 live-case probe: the run that the kernel's own policy left waiting

These files support D81 (`docs/DECISIONS.md`). They show how the kernel's D81 code classifies the live parallel run `automate-2026-12-09-005520` on `vikashruhilgit/loomwright`, as of 2026-12-12.

The live store was never opened. It was read only through `sqlite3 -readonly ~/.loomwright-studio/studio.db ".backup '<scratch>/data/studio.db'"`. The probe then ran against that copy, and nothing under `~/studio-work/` was written. The probe does not run Loomwright's `lane-status`. It takes the lane states from the keys the kernel already holds as current for the run (`seenKeys`), so the classification uses exactly the kernel's view.

## What happened (from the store)

| When (UTC) | Event | What |
|---|---|---|
| 03:41:33 | 111921 `coordinator_wake` | The run was woken for `state L8 ready_for_release` (queue 13634). This started coordinator session 499. |
| 03:44:12 | 111967 `tool_decision` deny | `bash_shell_metacharacter`: `cd <L9 lane> && … git merge --no-ff 4c768c29 …` |
| 03:44:17 | 111970 `tool_decision` deny | `checkout_confinement`: `git -C <L9 lane> merge --no-ff 4c768c29 -m "…"` |
| 03:44:26 | 111988 `session_status` | Session 499 ended `completed` (`result_success`). The lanes were left where they were. |
| 03:45:17 | 112019 `run_question_escalated` | The Manager escalated with `approval_id: null`, so the owner had no card. |
| 04:36:36 | (`ps -o lstart= -p 3001`) | The kernel built from main 77f02c46 (with #448) started. |
| 04:37 | (no event) | Nothing woke the run. Every current key (`state L7 scope_hold`, `state L8 ready_for_release`, `state L9 scope_hold`) was already seen, so each pass read `nothing_new`. The "held — nothing to resume (answer)" line came from Loomwright's lane `scan` (D67, last recorded at 03:04:47, event 111776, and deduped since). That scan resumes lanes, never a coordinator. |
| 04:46:39 | session 505 | The owner's manual Resume (queue row with no `source_ref`). |
| 04:50:07 | 112267 `tool_decision` deny | Session 507, a later resume of the run, was refused the same merge with `checkout_confinement` under the new kernel. #448 did not cover this command. That is a separate gap; see below. |

## Results

`as-of-0437Z.json` is the snapshot cut back to 04:37:00Z, which is the store the watcher saw. To make the cut:

- delete the events after the cut and the sessions after 504;
- set `lane_runs.coordinator_session` back to 499;
- drop and recreate the append-only triggers around the cut, on the copy only.

| `kernel_started_at` | Classification |
|---|---|
| 03:40:00Z (the kernel that refused 499) | Not re-armed. |
| 04:36:36Z (pid 3001) | Re-armed for session 499. Denials: `Bash: bash_shell_metacharacter` and `Bash: checkout_confinement`. Keys: the three lane keys. Both merged-wave keys stay with Loomwright's resumer. |

`applyWake` on the copy then queued **one** resume (`woke: true`), and a second pass read `nothing_new`.

`now.json` is the snapshot as of 04:54:46Z. Session 507 is the run's newest kernel run session; the lane watch never linked it, and the linked coordinator is 505.

| `kernel_started_at` | Classification |
|---|---|
| 04:36:36Z (pid 3001) | Not re-armed. 507 was refused by the kernel that runs now, so a wake would be refused again. |
| A later start (06:00Z) | Re-armed once for session 507, then deduped. |

## Re-run

From `kernel/`, run:

```bash
npx tsx ../docs/evidence/d81-policy-rearm/live-probe.ts <scratch>/data <start ISO>[,<start ISO>…]
```

Pass the start times as one comma-separated argument. The probe classifies the run against each start time, and applies the last one twice to the snapshot.

## Separate gap seen here (not fixed by D81)

Under pid 3001, with #448 installed, session 507's `git -C /Users/vikashruhil/studio-work/loomwright-lanes/automate-2026-12-09-005520/L9 merge --no-ff 4c768c292911fbd5ee4943a42817d3334a0ae73d -m "Merge lane L8 PR #1166 — serialized before L9 (scope re-gate)"` was still denied with `checkout_confinement` (event 112267). So `coordinatorLaneMerge` (`kernel/src/loomwright/lane-integration-gate.ts`) did not admit this live shape. D81 wakes the run only after a kernel restart. Until a policy fix that admits this command is installed, a re-armed coordinator meets the same refusal.
