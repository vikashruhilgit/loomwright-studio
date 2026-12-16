# D103: moot kernel cards withdrawn at the 03:15Z wake, replayed on a copy of the store (2026-12-16)

**What it shows.** Run `automate-2026-12-09-005520` had two moot kernel cards pending after the owner's Retry on run-login card #202. With D103, the kernel pass that queues #202's wake also withdraws both, each by its own rule, and audits each withdrawal.

## The live case (owner's store, read only)

| Event | At (UTC) | What |
|---|---|---|
| 126628–30 | 02:41:51.176 | `lane_watchdog` step `card`: #200 "Lane L20 is stuck (held_for_load): wake the coordinator?" (no wake: `coordinator_failed:auth`) |
| 126632–5 | 02:41:52.088 | Step …3a7796 (lane-wait) exited 0; `run_step_loop` `no_progress`, 2 repeats: #201 |
| 126676–8 | 03:04:48.173 | `run_login_expired` for 651: #202 |
| 126699 | 03:15:13.803 | `approval_decided` #202, `once`, by owner (app) |
| 126701–2 | 03:15:22.394 | `coordinator_wake` `by: run_login_card` (queue 15074); `run_login_settled` `retried` |
| 126756 | 03:16:53.736 | Coordinator 653 armed a new `lane-wait` (step …91f9db) |

At 08:52 local, #200 and #201 were still `pending` in the store.

## Reproduced first

`kernel/test/d103-kernel-cards-recheck.test.ts`, the live shape, run against main's `src` (before the fix): after the Retry pass, #200 read `{status: "pending", decided_by: null}`, so the test failed at the first card assertion. With the fix, all 9 tests pass.

## The replay

`kernel/test/d103-kernel-cards-replay-live.test.ts`, opt-in with `D103_LIVE_DB` pointing at a `.backup` copy of the store (taken 2026-12-16 08:52 local) and a copy of `run-steps/`. The test rolls the copy back to just before event 126699: #200, #201 and #202 pending, coordinator 651. It makes the owner's Retry as the app made it (`decideApproval`, by owner, 03:15:13.803Z). It then runs the kernel's step check at the live retry moment (03:15:22.394Z), and once more at 03:16:00Z. No process, script or model runs.

```
cards after the Retry's pass: #200 denied (kernel), #201 denied (kernel), #202 approved (owner)
events from the cut:
  126699 approval_decided  #202 once by owner (client app)
  126701 coordinator_wake  by run_login_card, approval 202, queue 15074   (the same id and queue as live)
  126702 run_login_settled retried, runs [lane_run 2 woke queue 15074]
  126703 approval_decided  #200 deny by kernel, withdrawn_question "lane_watchdog_moot: coordinator_wake: event 126701 (run_login_card)"
  126704 lane_watchdog_settled  #200 outcome wake_came, why "coordinator_wake: event 126701 (run_login_card)"
  126705 approval_decided  #201 deny by kernel, withdrawn_question "step_loop_broken: owner_decision: event 126699 (#202 run-login, once)"
  126706 run_step_loop_settled  #201 outcome withdrawn, why "owner_decision: event 126699 (#202 run-login, once)"
second pass (03:16:00Z): no new event; one coordinator wake in all
```

Run it:

```bash
sqlite3 -readonly ~/.loomwright-studio/studio.db ".backup <scratch>/studio.db" && cp -R ~/.loomwright-studio/run-steps <scratch>/
cd kernel && D103_LIVE_DB=<scratch>/studio.db npx vitest run test/d103-kernel-cards-replay-live.test.ts
```

## Not covered

- The fix is not installed, so the owner's live #200 and #201 stay pending until the kernel with D103 runs its first pass. That pass withdraws them by the same rules (the wake event 126701 and the decision 126699 are in the ledger).
- The coordinator-wake pass also calls the re-check. The replay drives only the step check, because the wake pass needs Loomwright's `lane-status` script, and the step check is the pass that queued the live retry.
