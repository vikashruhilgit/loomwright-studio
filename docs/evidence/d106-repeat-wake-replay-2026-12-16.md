# D106: a re-read merge wakes nothing, and the escalation card waits for news, replayed on a copy of the store (2026-12-16)

**What it shows.** In run `automate-2026-12-09-005520`, one merge of wave PR #1206 woke two coordinators. The second one's start withdrew the owner's escalation card #195, 48.5 s after the Manager raised it. With D106, the second wake never happens, and the card stays the owner's until a newer card for the same run supersedes it.

## The live case (owner's store, read only)

| Event | At (UTC) | What |
|---|---|---|
| 125039 | 13:29:45.434 | `coordinator_wake` via `loomwright_auto_resume`, keys `state L16 merged`, `state L17 merged`, `wave …/1206 merged`, queue 14925: coordinator 629 |
| 125085 | 13:30:44.571 | 629 runs `fleet-closeout`, and L16's trail push to loomwright-meta is refused by the meta scrub (Loomwright's bug, its own card) |
| 125088, 125105 | 13:31:36.719, 13:33:15.141 | `coordinator_wake_cleared`: lane-status no longer lists L16 merged, then L17 merged and the wave merged |
| 125126 | 13:34:34.581 | 629 `completed` |
| 125140 | 13:35:02.437 | lane-status lists `wave …/1206 merged` again. The key reads fresh, the kernel fires `wave_closed` again (`resumed the coordinator (pid 31277)`), and queue 14928 starts coordinator 631 |
| 125158–9 | 13:35:19.531 | Manager 630 (`cannot_answer`, the 50-answer cap D100 later dropped) raises card #195 for 629's stop |
| 125173 | 13:36:06.639 | 631 starts |
| 125176–7 | 13:36:07.988 | `approval_decided` #195 deny, by `kernel`, `withdrawn_question: run_moved_on: session 631` |
| 125251–2 | 13:38:20.422 | 631 hits the same stop, and Manager 632 raises #196 |
| 125378 | 15:04:38.719 | The owner approves #196 |

## Reproduced first

The pre-fix kernel (`src` at `0cdeb291`) was run against the replay below and against the unit tests:

```
[d106-replay] gap 1 at 13:35:02Z: [{"lane_run":2,"woke":true,"queue_id":14928,"keys":["wave https://github.com/vikashruhilgit/loomwright/pull/1206 merged"]}]; script calls: [["lane-status"],["fire"]]
progressBetween(629's end 125126, 631's start 125173) = "lane_event: event 125140 (wave …/1206 merged)"
[d106-replay] gap 2 at 13:36:07.988Z: [{"approval_id":195,"outcome":"withdrawn"}]
```

It queues the same queue id as live (14928) and withdraws #195 at the live moment. All three replay tests fail. The new unit tests fail too: the coordinator-wake re-read test, and four of the five D106 escalation tests in `manager-grounded-decisions.test.ts`.

## The replay

`kernel/test/d106-repeat-wake-replay-live.test.ts` is opt-in, with `D106_LIVE_DB` pointing at a `.backup` copy of the store (taken 2026-12-16 09:39 local, events up to 126975). No process, Loomwright script or model runs. lane-status and `fire` are stubs that answer what the live kernel read, and every call is recorded.

1. **Gap 1, the wake.** The copy is cut at 125140, with coordinator 629. lane-status answers L1–L17 removed, L18 abandoned and #1206 merged. A control asserts that `wakeBlock` holds nothing, so the merge is the only thing that could wake. The result is `{"woke":false,"why":"nothing_new","keys":[]}`. The only script call is `lane-status`: no `fire`, no `coordinator_wake`.
2. **Gap 1, the chain.** On the whole copy, `progressBetween` from 629's end (125126) to 631's start (125173) is `undefined`, so the repeated wake is not progress. The first wake (125039) is still news: `lane_event: event 125039 (…)`.
3. **Gap 2, the card.** The copy is cut at 125176 with #195 pending, and settled at 13:36:07.988Z. Result: `[]`, and #195 stays `pending`. Then the whole copy is taken, with the withdrawal (125176–7) dropped and #195 reopened. #195 is withdrawn with `why: superseded: card #196`, so the owner sees one card, the current one.

With the fix, all three pass.

## Tests

- `kernel/test/coordinator-wake.test.ts`: a merged wave that leaves lane-status and comes back fires nothing and wakes nothing, while a re-entered state key still wakes. A repeated-merge wake is not progress, and a new key is.
- `kernel/test/manager-grounded-decisions.test.ts` (D106 block): the live race leaves the card pending. The owner's Resume withdraws it, naming the news. A lane event never woken for before withdraws it. A newer stop's card supersedes it. Approve after a no-news session still sends the recommendation.
- Kernel suite: `npm test` passed with all 7357 tests but 3. Those 3 (`agents-charter-readiness-never`, `automate-launch` 25c, `loomwright-conformance`) are slow tests that timed out under the machine's load, and they pass when run alone (132/132). App suite: 4213/4213.
