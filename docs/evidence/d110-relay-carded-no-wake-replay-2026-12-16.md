# D110: a lane-wait relay that Studio cards woke a coordinator for nothing, replayed (2026-12-16)

The replay covers run `automate-2026-12-09-005520`. It ran on a `.backup` copy of the owner's `studio.db`, taken with `sqlite3 -readonly`, and on a copy of the step's `output.log`. Nothing was written to the live data dir or the checkout. The installed kernel was `main` dd0b54c4 or earlier, with D100 to D109 in it.

## The live sequence (from the ledger)

| Event | Time (Z) | What |
|---|---|---|
| 127794 | 07:35:05.502 | Coordinator 667 backgrounds `automate-lanes.sh lane-wait`. The kernel runs it as step `20261216T073505502Z-31c750`. |
| 127863 | 08:56:07.291 | `run_step_ended`, `exited` 0. The output is two lines: `lane-wait: question L20 toolu_013unnWHVxmYcZF3HLYumoP2 asked 2026-12-16T08:55:49Z — …` and `lane-wait: relay — show each question to the owner verbatim …`. |
| 127864–127866 | 08:56:07 | `coordinator_wake` (`keys: []`, `by: run_step`), queue 15181, then `run_step_settled` `woke`. Coordinator 670 starts at 08:56:07.778Z. |
| 127870 / 127872 | 08:56:07.806 | In the same tick, the lane-question pass raises card #208 for the same question (`lane_question_notified`, header LP-SAVE-NOTE, options "Save and exit" / "Discard"). |
| 127874 | 08:56:09 | The Manager's lane wake is queued (`lw-manager-lane:2:L20:toolu_013unn…`). Manager session 671 starts. |
| 127902 | 08:56:38.643 | The Manager answers L20 (`lane_answered`, "Save and exit", via studio-manager). #208 closes as answered elsewhere (127936/127937). |
| — | 08:57:12 | Coordinator 670 ends after only restating the run's status. |

Steps ending at coordinators 663 (#205/#206) and 667 (#207) had the same shape: a relay-only output, a `woke` settle, and a card for the same question.

## Why it woke

`kernel/src/sessions/run-steps.ts` `settle` queued a D63 coordinator wake for every well-ended step that passed its gates. Nothing in that path read whether the step's only news was a lane question. D63 says the owner's lane question never wakes a coordinator, because Studio relays it, but the run-step path (D95) never applied that. The step check also runs before the lane-question pass on a tick, so when the wake was queued, the question had no card yet.

## Replay

The replay is `kernel/test/d110-relay-carded-replay-live.test.ts`, run as `D110_LIVE_DB=<copy> npx vitest run test/d110-relay-carded-replay-live.test.ts --disableConsoleIntercept`.

- The copy is rolled back to just before event 127863, so the ledger holds the step open with its exit file (0) and its copied output.
- The linked coordinator is 667 (completed).
- L20's inbox (`lane-status --inbox --json`) is stubbed from the question as the kernel recorded it at 127872.
- `checkRunSteps` runs at 08:56:07.291Z.

Before the fix (`main` dd0b54c4), as live:

```
[d110-replay] as live at 2026-12-16T08:56:07.291Z: [{"step":"20261216T073505502Z-31c750","ended":"exited","settled":"woke","queue_id":15181}]; … wakes 1; settled [{"step":"20261216T073505502Z-31c750","settled":"woke","queue_id":15181}]; queued 1
```

With the fix:

```
[d110-replay] as live at 2026-12-16T08:56:07.291Z: [{"step":"20261216T073505502Z-31c750","ended":"exited","settled":"carded","why":"lane_questions_carded: L20 toolu_013unnWHVxmYcZF3HLYumoP2"}]; ended [{"step":"20261216T073505502Z-31c750","run_id":"automate-2026-12-09-005520","checkout":"<temp>/loomwright","outcome":"exited","code":0,"last_line":"lane-wait: relay — show each question to the owner verbatim (…), deliver only the owner's answer with lane-answer, then re-arm lane-wait"}]; wakes 0; settled [{"step":"20261216T073505502Z-31c750","settled":"carded","run_id":"automate-2026-12-09-005520","questions":[{"lane":"L20","tool_use_id":"toolu_013unnWHVxmYcZF3HLYumoP2"}]}]; queued 0
[d110-replay] control (one option, no card possible): [{"step":"20261216T073505502Z-31c750","ended":"exited","settled":"woke","queue_id":15181}]; wakes [{"lane_run":2,"parent_run_id":"automate-2026-12-09-005520","checkout":"<temp>/loomwright","keys":[],"queue_id":15181,"joined":false,"by":"run_step","step":"20261216T073505502Z-31c750","outcome":"exited"}]; settled [{"step":"20261216T073505502Z-31c750","settled":"woke","queue_id":15181}]; queued 1
```

With the fix, the step settles `carded`, with no `coordinator_wake` and nothing queued, so 670 would not have started. The decision reads L20's pending question from the inbox, not from events already written, so the live ordering, where the card came after the step check, gives the same answer. The control gives the question a single option, so Studio cannot card it (`laneCardPayload` is undefined). The same pass then reproduces the live wake: queue 15181, `keys: []`, `by: run_step`. The question's cardability is the only difference.

## Reproduced before the fix

With `kernel/src/sessions/run-steps.ts` reverted to dd0b54c4, two cases of `kernel/test/d110-relay-carded.test.ts` fail: the live order (a cardable question in the inbox, no card yet) and a question already carded (#208). Both wake. Their controls pass on both versions: an uncardable question, one of two uncardable, a gone question, an unreadable inbox, no install, a relay beside a `state`/`act` line, and a scope hold.
