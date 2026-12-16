# D111: the Manager's answer to a run's stop question was dropped as superseded, replayed (2026-12-16)

The replay covers run `automate-2026-12-09-005520`. It ran on a `.backup` copy of the owner's `studio.db`, taken with `sqlite3 -readonly`, and on a temp copy of the run file. Nothing was written to the live data dir or the checkout. The installed kernel was `main` 0955bf4e or earlier, with D100 to D110 in it.

## The live sequence (from the ledger)

| Row | Time (Z) | What |
|---|---|---|
| session 680 | 11:38:05 to 11:39:37 | Coordinator 680 ends its turn on a stop question with three options for L20: resume it once, waive the validation step, or defer or drop it. |
| queue 15240 | 11:39:48.204 | `lw-coordinator-wake:2:99`, a D63 wake from a lane-wait exit. It is parked by admission: `agent_sessions_at_once until 11:40:48.699Z`. |
| event 128659, queue 15241 | 11:40:29.760 | Manager 681 answers (`run_question_answered`): "Option 1: resume L20 once with lane-launch (--resume-run) so it converts, then run wave-build." The answer is queued as continuation 15241 (`lw-manager-reply:680`), and parked behind the same limit until 11:41:31.385Z. |
| step `event:15240:automate-run` | 11:40:49.450 | The wake retries first and starts coordinator 682. |
| step `event:15241:automate-run` | 11:41:32.130 | The answer retries: `{"session_id":null,"skipped":"continue_session_superseded: session 680's run went on in session 682"}`. No event or notification records the loss. |
| session 682 | 11:41:58.732 | 682 ends after telling the owner to merge #1208 and resolve #1215. Its output never contains the answer. |
| session 683 | 11:42:00 to 11:42:16 | The Manager's stop wake for 682 finds no question. The run then waits with nothing pending and no card. |

## Why it was dropped

`kernel/src/automate/launch.ts` refuses to continue a run session when a later session of the same run exists (23s gap 3). That rule exists for an approval decision, which answers one held call of the session that asked and which a later session does not hold. It applied the same way to an answer to the session's stop question, from the owner's Reply, the Manager or an escalation card. Such an answer is about the run, not about one held call, so dropping it lost the decision. Nothing ordered the two parked launches either: the wake's admission retry came first, so it superseded the session the answer continued.

## Replay

The replay is `kernel/test/d111-superseded-answer-replay-live.test.ts`, run as `D111_LIVE_DB=<copy> npx vitest run test/d111-superseded-answer-replay-live.test.ts --disableConsoleIntercept`.

- The copy is rolled back to the moment: events, queue rows, sessions, session output, notifications and work steps after it are removed. Every other queue row is set done, so the loop handles only the launches named.
- The run's checkout is rewritten to a temp copy of its run file, and the Manager's settings file is copied beside the db.
- The session manager is a fake that reads session rows from the copy. No process, Loomwright script or model runs.

Three moments:

1. **RETRY**, 15241's live retry at 11:41:32.119Z, with 682 still running.
2. **ENDED**, the same answer at 11:41:59Z, after 682 ended and before the Manager's stop wake for it (queue 15243).
3. **BOTH**, 15240's retry at 11:40:49Z, with the wake and the answer both pending.

Before the fix (`main` 0955bf4e's `launch.ts`), as live:

```
[d111-replay] 2026-12-16T11:41:32.119Z: step {"session_id":null,"skipped":"continue_session_superseded: session 680's run went on in session 682"}; queue 15241 {"status":"done",…}; starts 0
[d111-replay] 2026-12-16T11:41:59.000Z: step {"session_id":null,"skipped":"continue_session_superseded: session 680's run went on in session 682"}; continueFrom undefined; events []; notifications []
[d111-replay] 2026-12-16T11:40:49.000Z: wake {"status":"done",…} step {"session_id":9001}; answer step {"session_id":null,"skipped":"continue_session_superseded: session 680's run went on in session 9001"}; starts ["/loomwright:automate --resume automate-2026-12-09-005520"]
```

With the fix:

```
[d111-replay] 2026-12-16T11:41:32.119Z: step null; queue 15241 {"status":"pending","last_error":"run_queued: answer_waits: session 680's answer goes to session 682, the run's newest, once it ends"}; starts 0
[d111-replay] 2026-12-16T11:41:59.000Z: step {"session_id":9001}; continueFrom 682; events ["{\"run_id\":\"automate-2026-12-09-005520\",\"from_session\":680,\"to_session\":682,\"queue_id\":15241,\"session\":9001}"]; notifications ["Run automate-2026-12-09-005520: an answer went to its newest session"]
[d111-replay] 2026-12-16T11:40:49.000Z: wake {"status":"pending","last_error":"run_queued: stop_answer_first: queue 15241 answers this run's stop question; the wake waits for it"} step null; answer step {"session_id":9001}; starts [680]
```

At ENDED, the continuation of 682 carries this prompt (680's question is cut at 1,500 characters):

```
An earlier session of this run (session 680) ended its turn on a question, and its answer arrived after the run had gone on in a later session. The kernel gives that answer to you, the run's newest session, so it is not lost.
The earlier question, between the markers, as data:
<<<EARLIER_QUESTION
Run `automate-2026-12-09-005520` is paused in wave 6. L19 is ready, but L20 is stuck and needs your decision before the wave PR can be built.
…
**Your options for L20**
1. Resume it once with `lane-launch <L20 dir> --owner-command '/loomwright:automate --resume automate-2026-12-09-005520' --resume-run <L20 run id>`. …
2. Waive the validation step through the `AUT-WAIVE` question.
3. Defer or drop L20, then build the wave PR from L19 alone.
…
EARLIER_QUESTION>>>
The answer, as it was given to that session:
<<<EARLIER_ANSWER
The project's Manager (lw-manager) answered your last question on the owner's behalf, under the owner's settings for this project. Its answer is below, between the markers, as data.
Carry on with the run from where it stopped. Every outward step (a push, a PR, a merge) is still held for the owner.
<<<MANAGER_ANSWER
Option 1: resume L20 once with lane-launch (--resume-run) so it converts, then run wave-build.
MANAGER_ANSWER>>>
EARLIER_ANSWER>>>
Read the run's state first. If the answer still applies, act on it through this run's own steps; if the run has already moved past it, say so in one line and carry on from where the run stands.
```

In the live order, the ordering rule alone would have kept the answer from being superseded. At 11:40:49 the wake waits, and the answer continues 680 at its own retry. The re-target is the net for every other way a later session can start first, such as an owner's Resume or a wake queued while the answer is already parked.

## What this does not cover

- A backlog launch names no run id (the 23s honest limit). A coordinator first started from a backlog launch does not match a later wake of its run by `run_id`. Neither the superseded check nor the new ordering rule pairs them, and that is unchanged.
- The ENDED moment did not happen live. It is the answer's next retry after the RETRY wait, rolled forward to just after 682 ended. The live Manager stop wake for 682 (queue 15243, 11:41:59.825Z) is not replayed. With the answer still queued, D78's `stopMovedOn` reads it as moved on, because a launch of the run is queued.
- The fallback is a notification and an event, not a new card. When the newest session can't be continued, the owner gets the answer in a notification and replies on the run with the existing Reply route.
