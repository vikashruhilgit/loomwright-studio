# D109: the owner's no on watchdog card #204 broke the D108 hold, replayed (2026-12-16)

Run `automate-2026-12-09-005520`, on a `.backup` copy of the owner's `studio.db` (taken with `sqlite3 -readonly`). Nothing was written to the live data dir or the checkout. The installed kernel was `main` 19cd9e22, started 05:40:25.894Z with D100–D108.

## The live sequence (from the ledger)

| Event | Time (Z) | What |
|---|---|---|
| 127093 | 04:29:05.461 | The owner denies step-loop card #203 ("Leave it"; chain `no_progress`, `automate-lanes.sh lane-wait`). From 05:40Z the D108 kernel holds the run on it. |
| 127328 | 07:05:28.422 | The owner denies watchdog card #204 ("Lane L20 is stuck (held_for_load): wake the coordinator?"), raised at 04:44:57Z by the pre-D108 kernel and still pending. |
| 127329 | 07:05:41.186 | `lane_watchdog_settled` #204, outcome `left`. Nothing queued. |
| 127330 | 07:05:53.717 | `coordinator_wake_rearmed` (D81): session 657, denials `Bash/Monitor: bash_shell_metacharacter`, keys `state L20 held_for_load`. |
| 127331 / 127332 | 07:05:53.801 | `coordinator_wake`, queue 15150. Coordinator 659 starts at 07:05:54 and runs a paid no-op (ended 07:07:23). |

## Why the hold broke

`kernel/src/sessions/kernel-cards.ts` `ownerDecisionProgress` (D103) returned a progress reason for the owner's decision on any kernel-held card of the run. Its one exception was a no on a step-loop card. `step-loop.ts` `progressBetween` counts `approval_decided` through it, so from #203's ask to now it read `owner_decision: event 127328 (#204 lane-watchdog, deny)`. `stepLoopBroken` returned that reason, `stepLoopHold` returned undefined for #203, and `coordinator-wake.ts` `applyWake` ran `policyRearm`.

## Replay

`kernel/test/d108-step-loop-hold-replay-live.test.ts`, third case, run as `D108_LIVE_DB=<copy> npx vitest run test/d108-step-loop-hold-replay-live.test.ts --disableConsoleIntercept`. The copy is rolled back to just before event 127330, with #203 left denied by the owner and the linked coordinator 657 (completed). `applyWake` runs at 07:05:53.717Z with `kernelStartedAt` 05:40:25.894Z on the lanes recorded at event 126525.

Before the fix (`main` 19cd9e22), as live:

```
[d109-replay] #204 denied (as live) at 2026-12-16T07:05:53.717Z: hold #undefined (broken by: owner_decision: event 127328 (#204 lane-watchdog, deny)); {"lane_run":2,"woke":true,"queue_id":15150,"keys":["state L20 held_for_load"]}; re-arms 1, wakes 1, queued 1
```

With the fix:

```
[d109-replay] #204 denied (as live) at 2026-12-16T07:05:53.717Z: hold #203 (broken by: undefined); {"lane_run":2,"woke":false,"why":"nothing_new","keys":[]}; re-arms 0, wakes 0, queued 0
[d109-replay] control (#204 a yes): hold undefined (broken by: owner_decision: event 127328 (#204 lane-watchdog, once)); {"lane_run":2,"woke":true,"queue_id":15150,"keys":["state L20 held_for_load"]}; re-arm [{"lane_run":2,"parent_run_id":"automate-2026-12-09-005520","session":657,"denials":["Bash: bash_shell_metacharacter","Monitor: bash_shell_metacharacter"],"keys":["state L20 held_for_load"],"kernel_started_at":"2026-12-16T05:40:25.894Z"}]; wake [{"lane_run":2,"parent_run_id":"automate-2026-12-09-005520","checkout":"<temp>/loomwright","keys":["state L20 held_for_load"],"queue_id":15150,"joined":false}]
```

With the fix, #203 holds, nothing is re-armed or queued, so 659 would not have started. The control turns #204's answer into the owner's yes (event 127328's `decision` and the row; nothing else). The same pass then reproduces the live re-arm of 657 with the same denials and keys, and the wake with queue 15150. The owner's No is the only difference.

## Reproduced before the fix

With `kernel/src` reverted to 19cd9e22, five tests fail: the D103 progress test (now expecting a watchdog no not to be progress), the new per-source no/yes test in `d103-kernel-cards-recheck.test.ts`, and the three new D109 hold tests in `d108-step-loop-hold.test.ts` (the owner's no on a lane-watchdog, run-stall or run-login card keeps the hold, and `applyWake` re-arms nothing). Their control (a yes on the same watchdog card lifts the hold and D81 re-arms) passes on both.
