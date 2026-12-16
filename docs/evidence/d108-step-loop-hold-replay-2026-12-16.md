# D108: the watchdog's wake past step-loop card #203, replayed (2026-12-16)

Run `automate-2026-12-09-005520`, on a read-only `.backup` copy of the owner's `studio.db`. Nothing was written to the live data dir or the checkout.

## The live sequence (from the ledger)

| Event | Time (Z) | What |
|---|---|---|
| 126986 | 04:09:44.290 | The lane-wait step `…b7e2b7` exits 0 ("lane-wait: relaunch — admission allows each HELD lane…"). |
| 126987 / 126989 | 04:09:44.291 | Card #203 is raised: `run_step_loop`, chain `no_progress`, repeats 2, links `…91f9db`, `rearm:126851`, `…b7e2b7`. |
| 127001–127003 | 04:15:32.565 | With #203 pending, `lane_watchdog` takes the `wake` step for wait 125484 ("nothing acted on L20 (held_for_load) for 20 min"). `coordinator_wake` (`by: watchdog`, keys `state L20 held_for_load`) queues 15102. |
| — | 04:15:34 | Coordinator 657 starts and is linked to lane run 2. It arms lane-wait `…baba28` and changes nothing. |
| 127093 | 04:29:05 | The owner denies #203 ("Leave it"). |
| 127112 | 04:31:45 | `…baba28`'s end is `looped` under #203 (repeats 3). |

## Why the watchdog woke

`lane-watchdog.ts` `pendingCardOf` counted only two kinds of card: a card of the lane itself (`lane_run` + `lane`), or a card of one of the coordinator's sessions. A step-loop card is held by the kernel and has no `lane`, so the watchdog saw no card in front of anyone. `wakeBlock` didn't know about step-loop cards either.

## Replay

`kernel/test/d108-step-loop-hold-replay-live.test.ts`, run as `D108_LIVE_DB=<copy> npx vitest run test/d108-step-loop-hold-replay-live.test.ts --silent=false`. It sets up the copy like this:

- rolled back to just before event 127001
- #203 pending again
- the linked coordinator is 655
- the watchdog's pass runs at 04:15:32.565Z, on the lanes recorded at event 126525

```
[d108-replay] hold: #203; watchdog steps at 2026-12-16T04:15:32.565Z: []; coordinator wakes queued: 0
[d108-replay] control (#203 withdrawn): [{"lane_run":2,"key":"state L20 held_for_load","step":"wake","why":"nothing acted on L20 (held_for_load) for 20 min","queue_id":15102}]
```

With the fix, nothing is queued, so 657 would not have started. The control withdraws #203 by kernel decision. The same pass then reproduces the live wake word for word, down to queue id 15102. The hold is the only difference.

## Reproduced before the fix

`kernel/test/d108-step-loop-hold.test.ts` was run with the four gate sites reverted and `stepLoopHold` kept. The four sites are `lane-watchdog.ts`, `run-stall.ts`, `coordinator-wake.ts` and `run-steps.ts`. Three of the seven tests failed:

- the watchdog wakes past the pending card
- it wakes past the owner's no, and the stall net answers something other than `step_loop_hold`
- another step's end wakes instead of settling `held`

With the gates in place, all seven pass.
