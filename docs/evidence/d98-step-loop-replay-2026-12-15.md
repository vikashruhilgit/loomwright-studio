# D98 replay: the wave-build wake loop (2026-12-15)

**Run:** `automate-2026-12-09-005520`, project `~/studio-work/loomwright`, Loomwright 18.20.0 then 18.21.0.
**Source:** the owner's `~/.loomwright-studio/studio.db`, read only (`sqlite3 -readonly … ".backup <scratch>/studio.db"`, plus `cp -R ~/.loomwright-studio/run-steps <scratch>/`). Nothing under `~/.loomwright-studio/` or `~/studio-work/` was written. The replay runs on a temp copy of that backup, with a temp checkout that holds only a copy of the run file.
**Test:** `kernel/test/d98-step-loop-replay-live.test.ts`. It is skipped unless `D98_LIVE_DB` names a backup copy, and it refuses a path under `~/.loomwright-studio`. The CI test, `kernel/test/d98-step-loop.test.ts`, carries the same three ends (sessions, exit codes, last lines) on a fresh store.

```bash
cd kernel && D98_LIVE_DB=/path/to/backup/studio.db npx vitest run test/d98-step-loop-replay-live.test.ts --silent=false
```

## What happened (the owner's store, read only)

| When (UTC) | Record | What it shows |
|---|---|---|
| 07:47:10 | event 123516, `coordinator_wake` `by: watchdog` | The D87 watchdog wakes the coordinator for L16 `awaiting_merge`. Session 607 starts. |
| 07:48:33 | 123577 `run_step_started` (607) | 607 backgrounds `automate-wave.sh wave-build`; the kernel runs it as a D95 step. |
| 07:48:38 | 123584 `run_step_ended` exit 1 | "wave-build: refused — local branch wave/…-w1 already exists (a STOPPED build? …)". |
| 07:48:55 | 123606 `coordinator_wake` `by: run_step` | 607 ended saying the kernel runs the build and will wake it. The step's end wakes session 609. |
| 07:50:41 → 07:50:59 | 123651, 123671 exit 2, 123673 | 609 runs wave-build again: "STOPPED — conflict merging L17 (PR #1195) in loomwright/docs/LANE_GATES.md". Its end wakes 611. |
| 07:52:59 → 07:53:07 | 123746, 123768 exit 1, 123770 | 611 runs it again: "-w1 holds a stopped build's conflict pack … integrate it". Its end wakes 613. |
| 07:54:09 → 07:55:11 | session 613 | 613 runs no step. It ends telling the owner to merge the lane PRs and type `/automate --resume`. |
| 08:15:13 | 123897–123902 | The watchdog asks about L16 (card #194) and wakes the coordinator for L17. Session 615 integrates the conflict pack and starts `wave-build … --wave-branch …-w1 --resolved` (step `…081709306Z-3dd619`). |
| 09:16:40 | 124144–124145 | The owner leaves watchdog card #194 (`deny`, `left`). No wake follows. |
| 09:19:19 | 124156 exit 2, 124158 | After about an hour, 615's build STOPS: local CI failed 2 of 269 (a G7 `check-gate-headers` failure on intake.md:26, and a timing flake). Its end wakes session 617. |
| 09:20:21 → 09:20:37 | 124197, 124213 exit 2, 124215 | 617 ignores the STOP and runs a plain `wave-build`: "STOPPED — conflict merging L17 (PR #1195) …". Its end wakes 619. |
| 09:24:04 | 124319 | 619 starts a sixth `wave-build` (still running when the backup was taken at 09:24:42). |

No lane, PR or owner event was recorded between 07:48:38 and 07:53:07: the only `coordinator_wake` events are the three `by: run_step` wakes, with `keys: []`. Between 07:53:07 and 09:20:37 the only events about the run are the watchdog's 08:15 wake and card (a timer) and the owner's Leave it on that card. A no queues nothing, so it is not progress either.

Cost (`sessions.model_usage_json`, summed `costUSD`): coordinators 607 $1.61, 609 $1.41, 611 $0.81, 613 $0.53, 615 $1.38, 617 $1.37, 619 $2.01; the Manager's stop wakes 608 $0.17, 610 $0.06, 612 $0.06, 614 $0.06, 616 $0.18, 618 $0.17, 620 $0.06.

## Replay: the same events through D98

The backup is a second one, taken at 09:24:42Z. The copy is rolled back to just before event 123584. Every later event the live kernel recorded up to 09:24:42Z is put back in order, except the ones the kernel derives itself (`run_step_ended`, `run_step_settled`, and the `by: run_step` wakes). At each moment the live kernel settled a step (07:48:55, 07:50:59, 07:53:07, 09:19:19, 09:20:37), the kernel under test runs its step check, and any wake it queued is then delivered. The watchdog's 08:15 wake and card, and the owner's 09:16 Leave it, are replayed as recorded. 619's step had no exit file in the backup, so its group reads alive.

```text
[d98-replay] outcomes: …4ca78f woke, …4a3a02 woke,
  …e0e289 looped "step_loop: automate-wave.sh wave-build failed 3 times in a row",
  …3dd619 looped "… failed 4 times in a row",
  …4f7dba looped "… failed 5 times in a row"
[d98-replay] run_step wakes: 2; cards: [{"status":"pending"}]
run_step_loop: repeats 2 card "raised"; repeats 3 card "pending"; repeats 4 card "pending"
```

The card's display (paths shortened here):

```text
Run: automate-2026-12-09-005520 in <checkout>
The kernel ran `automate-wave.sh wave-build` for the run's coordinator 3 times in a row, and it failed each time, with no new lane, PR or owner event in between. Each failure woke a new coordinator, so the kernel has stopped waking it.
1. Session 607's step exited 1 at 2026-12-15T07:48:55.027Z: wave-build: refused — local branch wave/automate-2026-12-09-005520-w1 already exists (a STOPPED build? …) …
2. Session 609's step exited 2 at 2026-12-15T07:50:59.046Z: wave-build: STOPPED — conflict merging L17 (PR #1195) in loomwright/docs/LANE_GATES.md — integrate it: …
3. Session 611's step exited 1 at 2026-12-15T07:53:07.916Z: wave-build: refused — wave/automate-2026-12-09-005520-w1 holds a stopped build's conflict pack (…) — integrate it …
Session 607's report, in its own words (Studio hasn't checked it):
The kernel is running `wave-build` for wave 6 as its own detached step … The kernel will wake the coordinator when it ends. …
Approve (Resume it): the kernel queues one resume of the run's coordinator. Do first whatever the lines above ask a person to do.
Deny (Leave it): the run stays as it is, on the Tasks page, and nothing more is asked about this step. To retire the run, use Retire on its card there.
```

The loop breaks at the ceiling. The first end woke 609 and the first repeat woke 611, as live. The second repeat (611's step) wakes nothing, so session 613 and its Manager wake 614 never start, and the owner gets one card. The watchdog's wake at 08:15 is a timer, not news. It leaves the card standing, and no second card is raised.

**The second shape counts too.** 615's step ran for about an hour with a different command line (`--wave-branch … --resolved`), and it STOPPED on local CI rather than on a conflict. It is still the same step (`automate-wave.sh wave-build`), it still failed (exit 2), and nothing that counts as progress came between. So its end is the third repeat: it wakes nothing, and the card already pending is named again rather than raised again. Live, that end woke 617; with D98, 617, 619 and their Manager wakes (618, 620) never start. 617's step is replayed anyway, as the record has it, and is the fourth repeat. The CI test `d98-step-loop.test.ts` carries the same shape on a fresh store.

Coordinators that would not have started: 613, 617 and 619, $3.91. Their Manager wakes 614, 618 and 620 cost $0.29. 615 still starts, from the watchdog's wake: that is the owner's period, not a step's end.

The card id in the replay (194) is reused, because the copy drops the approvals made after the cut. The report quoted is 607's, not 611's, because of how the copy is cut. `latestRunSessionOf` links a session to the run through its launch's queue row, and the copy drops every queue row queued after the cut. So the newest session it finds is 607 (queue 14793). In the live kernel those rows exist, and the newest coordinator's own words are shown.

## Limits

- A coordinator that changes something between tries (it edits the conflict pack) and fails again on the same step is counted as looping, because the kernel can't see a file edit. Approve resumes it in one click.
- The watchdog's period wake (D87) still fires while the card stands, once a period. That is the owner's own policy. In the live case it woke session 615, which integrated the conflict, and whose build then failed local CI. That failure is a repeat, so it woke nothing more.
