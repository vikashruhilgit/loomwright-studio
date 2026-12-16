# D101 replay: the lane-wait wakes that moved nothing (2026-12-15)

**Run:** `automate-2026-12-09-005520`, project `~/studio-work/loomwright`, Loomwright 18.22.0.
**Source:** the owner's `~/.loomwright-studio/studio.db`, read only (`sqlite3 -readonly … ".backup <scratch>/studio.db"`, plus `cp -R ~/.loomwright-studio/run-steps <scratch>/`), taken 2026-12-16 07:06 local. Nothing under `~/.loomwright-studio/` or `~/studio-work/` was written. The replay runs on a temp copy of that backup, with a temp checkout that holds only a copy of the run file.
**Test:** `kernel/test/d101-no-progress-replay-live.test.ts`. It is skipped unless `D101_LIVE_DB` names a backup copy, and it refuses a path under `~/.loomwright-studio`. The CI tests are `kernel/test/d101-no-progress-wakes.test.ts` (the live shape on a fresh store) and `kernel/test/coordinator-wake.test.ts` (the re-arm gate).

```bash
cd kernel && D101_LIVE_DB=/path/to/backup/studio.db npx vitest run test/d101-no-progress-replay-live.test.ts --reporter=verbose
```

## What happened (the owner's store, read only)

| When (UTC) | Record | What it shows |
|---|---|---|
| 16:49:36 | 125851 `lane_answered` (owner, L19 LP-SCOPE "Extend Touches"), 125854 `coordinator_wake_cleared` | The owner's answer: the last progress event of the stretch. |
| 16:49:42 | 125857 `run_step_started` (640) | Session 640 arms `automate-lanes.sh lane-wait` (step `…5b8876`). The kernel runs it as a D95 step. 640 ends. |
| 17:18:55 | kernel start | A Studio install restarts the kernel while 640's lane-wait is still running. |
| 17:18:58 | 125908 `coordinator_wake_rearmed`, 125910 `coordinator_wake` | D81 re-arms 640's turn: one call was refused (`bash_shell_metacharacter`, a `--session-id "$(uuidgen …)"` that 640 re-ran without the substitution at once). The re-arm re-delivers `state L20 held_for_load`, first woken for at 15:11 (session 636). Session 643 starts. |
| 17:20:01 | 125960 `run_step_started` (643) | 643 reads the run (lane-info, meta-entry, `automate-next-step.sh --resume`, lane-status) and arms a second lane-wait (`…c46c73`) next to 640's. |
| 17:28:08 | 125998 `run_step_ended` exit 0, 126000 `coordinator_wake` `by: run_step` | "lane-wait: relaunch — admission allows each HELD lane above now: run its lane-launch …". The end wakes session 645. |
| 17:30:37 | 126058 (645) | 645 does the same reads and arms a third lane-wait (`…bf0615`). It runs no `lane-launch`. |
| 17:38:33 | 126101 exit 0, 126103 | 640's own lane-wait exits 0 with the same relaunch line. The end wakes session 647. |
| 17:41:09 | 126174 (647) | 647 reads, runs `closeout-others`, and arms lane-wait `…aaf35c`. It runs no `lane-launch`. |
| 18:06:31 | 126265, 126267 | The next restart re-arms 647's turn the same way (one refused `grep … ; grep …`). Session 649 starts and arms `…3a7796`. |

No coordinator ran `lane-launch` (each session's Bash `tool_decision` events). From 17:18:58 on, no lane, wave, PR or owner event about the run was recorded. Costs (`sessions.model_usage_json`, summed `costUSD`): coordinators 640 $1.57, 643 $1.38, 645 $0.52, 647 $0.65, 649 $0.86; the Manager's stop wakes 644, 646, 648 and 650 cost $0.17–0.18 each.

**D98 does not count this.** `stepLoopOf` begins a chain only at a failed end (`isFailedEnd`), and every one of these ends exited 0, so each end woke a coordinator. The re-arm's wake (125910, keys and no `by`) also read as a "lane event" in `progressBetween`, which would have broken any chain across it.

**Still running on 2026-12-16 ~07:10 local:** lane-waits `…bf0615`, `…aaf35c` and `…3a7796` of this run, three at once (`ps -g <pgid>`). None was touched. Each one's end will wake a coordinator under the installed kernel.

## Replay 1: the step loop, as the events came

The copy is rolled back to just before c46c73's end (125998). The live events after that are put back in order, except the ones the kernel derives itself. The kernel under test then checks steps at the two live settle moments. Each step's exit file stays hidden until its live end.

```
outcomes: c46c73 → woke (queue 14990); 5b8876 → looped, "step_loop: automate-lanes.sh lane-wait woke 3 coordinators in a row with nothing moving"
run_step wakes: [c46c73]; cards: [{status: pending, chain: no_progress}]
1. After a kernel restart, the kernel woke the coordinator again at 17:18:58.839Z … (a re-arm of session 640's turn …)
2. Session 643's step exited 0 at 17:28:08.560Z: lane-wait: relaunch — …
3. Session 640's step exited 0 at 17:38:33.499Z: lane-wait: relaunch — …
```

The chain runs from the owner's 16:49:36 answer: the re-arm's wake, then 643's end, then 640's end. That is three wakes with nothing moving, so the third is held. Session 647 and its Manager wake (648) would not have started, and 649 would not have either (next replay). The owner gets one card.

## Replay 2: the restart re-arm

The copy is rolled back to just before each live re-arm. D81's `policyRearm` is then asked as the kernel that started at that moment asked it.

```
17:18:55 with 5b8876 open:            null (no re-arm)
17:18:55 with 5b8876 ended:           {session: 640, denials: [Bash: bash_shell_metacharacter], keys: [state L20 held_for_load]}
18:06:28 with bf0615 and aaf35c open: null
18:06:28 with both ended:             {session: 647, …}
```

The only difference between the two answers is the open step. With the gate, 643 (and the c46c73 step it armed) and 649 would not have started. 640's own lane-wait end at 17:38 would then be the first wake after the owner's answer.
