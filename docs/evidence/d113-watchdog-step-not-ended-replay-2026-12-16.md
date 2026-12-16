# D113: the watchdog's wake beside an exited, unrecorded wave-build, replayed (2026-12-16)

This replay covers run `automate-2026-12-09-005520`. It ran on a `.backup` copy of the owner's `studio.db`, taken with `sqlite3 -readonly`. Nothing was written to the live data dir or the checkout. The step check read the step's `exit` and `output.log` from the live data dir, and that was a read only.

## The live sequence (from the ledger)

| Event | Time (Z) | What |
|---|---|---|
| 128925 | 12:05:45.377 | Coordinator 686 starts wave 7's wave-build as kernel step `20261216T120545377Z-78f8ea` (pgid 68038). |
| (file) | 13:14:01 | The step writes its exit status (`run-steps/step-…78f8ea/exit`, mtime 18:44:01 IST). Its group is gone. |
| 129207–129209 | 13:14:02.402 | The watchdog takes its `wake` step for wait 128591 ("nothing acted on L19 (awaiting_merge) for 61 min"). `coordinator_wake` (`by: watchdog`) queues 15270. |
| 129210 | 13:14:03.794 | Coordinator 692 starts. |
| 129215 | 13:14:10.007 | The step check records the end: `exited`, code 2, "wave-build: STOPPED — local CI failed". |
| — | 13:15:15 | 692 never saw the STOPPED. It starts a new wave-build, `…131515065Z-adcf58`. |
| 129281 | 13:15:28.181 | The old step's end-wake had waited for 692 to end. It now settles `woke` (queue 15272). |

## Why the watchdog woke

The step was not "still running" at 13:14:02. It had exited one second earlier, and the kernel had not yet recorded its end. The step check runs every `RUN_STEP_CHECK_MS` (15 s). `comingFor` in `lane-watchdog.ts` asked `openRunStepsOf` for steps that are running now, and that read drops a step whose process group is gone. For those few seconds the step was neither running nor ended, so the watchdog read nothing coming. The step's own end-wake, the one wake that carries the STOPPED, was still owed.

A second window of the same kind was in `checkRunSteps`. It recorded the end, then awaited D110's lane-inbox read, then settled. For as long as that read took, another pass could see the step ended with its wake not yet queued.

## Replay

The replay is `kernel/test/d113-watchdog-step-settling-replay-live.test.ts`, run as `D113_LIVE_DB=<copy> npx vitest run test/d113-watchdog-step-settling-replay-live.test.ts --silent=false`. The copy is:

- rolled back to just before event 129207
- linked to coordinator 690, the run's coordinator before 692
- given the lanes recorded at event 128908 (L19 and L20 `awaiting_merge`)
- run against the watchdog's pass at 13:14:02.402Z

Group 68038 is gone in the replay, as it was at 13:14:02. The default setting applies (no `config/lane-watchdog.json`): 20 minutes, `wake_or_card`.

On `main` (8878f6ba, the fix reverted), it wakes as live, with the same queue id:

```
[d113-replay] at 2026-12-16T13:14:02.402Z: group 68038 alive: false; running steps: []; steps not seen to end: ["20261216T120545377Z-78f8ea"]
[d113-replay] watchdog steps at 2026-12-16T13:14:02.402Z: [{"lane_run":2,"key":"state L19 awaiting_merge","step":"wake","why":"nothing acted on L19 (awaiting_merge) for 61 min","queue_id":15270}]; coordinator wakes: 1
```

With the fix, it holds. The step check at 13:14:10.007Z then records the end and settles it in the same pass, so the run's one coordinator wake is the step's own (`by: run_step`). A watchdog pass right after it also holds, since that wake is queued:

```
[d113-replay] at 2026-12-16T13:14:02.402Z: group 68038 alive: false; running steps: []; steps not seen to end: ["20261216T120545377Z-78f8ea"]
[d113-replay] watchdog steps at 2026-12-16T13:14:02.402Z: []; coordinator wakes: 0
[d113-replay] step check at 2026-12-16T13:14:10.007Z: [{"step":"20261216T120545377Z-78f8ea","ended":"exited","settled":"woke","queue_id":15270}]; watchdog after: []; coordinator wakes: [{"lane_run":2,…,"keys":[],"queue_id":15270,"joined":false,"by":"run_step","step":"20261216T120545377Z-78f8ea","outcome":"exited"}]
```

The coordinator this wake starts is the one that reads the STOPPED. Live, the step's wake waited for 692 and went to a session that had already started the second build.

For the control, the same moment and read are used with the step's `run_step_started` removed from the copy. It wakes for L19 word for word as live:

```
[d113-replay] control (no step) at 2026-12-16T13:14:02.402Z: [{"lane_run":2,"key":"state L19 awaiting_merge","step":"wake","why":"nothing acted on L19 (awaiting_merge) for 61 min","queue_id":15270}]
```

## Reproduced before the fix

`kernel/test/d113-watchdog-step-settling.test.ts` has five tests.

- **Both source changes reverted:** two fail. These are the gone-group, unrecorded-end hold and the hold during the relay read.
- **Only the `run-steps.ts` reorder reverted:** the relay-read test still fails. Each half is needed.
- **Passing before and after:** the re-check, where a stall still fires once the end is recorded and its settle told the owner, and the two controls (no step; a step of another run or checkout).

## Not covered

- `resumeComing` (the Manager's "is the run stalled" read) and D91's `stallBlock` still read steps that are running now. During the same window of up to 15 s they can read a just-exited step as nothing coming. Neither wakes a coordinator for a lane run: `resumeComing` informs the Manager, and the stall net leaves a run with lane waits to the watchdog. They were left as they are.
- The fix is not yet installed, so the live kernel still has the gap.
