# D100 replay: cards #195–#199 without the answer cap (2026-12-15)

**Run:** `automate-2026-12-09-005520`, project `~/studio-work/loomwright` (workspace 3).
**Source:** the owner's `~/.loomwright-studio/studio.db`, read only (`sqlite3 -readonly … ".backup <scratch>/studio.db"`, plus a copy of `config/agents/lw-manager.json`). Nothing under `~/.loomwright-studio/` or `~/studio-work/` was written. The replay runs on a temp copy of that backup. Its temp checkout holds only a copy of the run file.
**Test:** `kernel/test/d100-manager-cap-replay-live.test.ts`. It is skipped unless `D100_LIVE_DB` names a backup copy, and it refuses a path under `~/.loomwright-studio`. The CI tests carry the same cases on a fresh store:

- `automate-question-routing.test.ts`, "D100: a blocked question is offered again once the block clears"
- `manager-lane-questions.test.ts`, the 51-answer and re-offer cases
- `manager-wake-beside-coordinator.test.ts`, the copy that folds into the lane's card
- `store.test.ts`, migration 40

```bash
cd kernel && D100_LIVE_DB=/path/to/backup/studio.db npx vitest run test/d100-manager-cap-replay-live.test.ts --silent=false
```

## What happened (the owner's store, read only)

| When (UTC) | Record | What it shows |
|---|---|---|
| 12-09 01:43 | `question_settings_set` | The owner typed 50 (the form's maximum) into "Most answers per run". Before D64, an empty cap meant "answers nothing". Two minutes later the owner said: "i dont want any cap". |
| 12-10 15:43:18 | event 102582 | The owner turned on auto mode. The form still showed the stored 50, so the save kept `answer_cap: 50`. D64 had changed what an empty cap means, but it never migrated the stored value. |
| 12-14 17:01:48 | answer 122649 | This was the run's 50th Manager answer. After it, `answerRunQuestion` refused every answer with `cap_reached`. |
| 12-15 13:34:35 | queue `lw-manager-stop:629` | Stop 629 woke the Manager. Its answer was refused by the cap, and it escalated as **#195** (event 125159: "The owner's cap of 50 answers for this run…"). |
| 13:37:44 | queue `lw-manager-stop:631` | The same thing happened for stop 631, which escalated as **#196** (event 125252). |
| 15:41:23 | **#197**, event 125596 | Lane L19 asked LP-SAVE-NOTE. The lane wake's sweep skipped it because the cap was spent, so no Manager wake happened. |
| 15:42:38 | **#198** (session 638) | The coordinator relayed the same question on its rail. It was a second card with its own notification (417). It closed `already_answered` only after the owner answered #197 at 16:05. |
| 16:08:52 | **#199** (session 640), LP-SCOPE | The Manager was woken, its answer was refused by the cap, and it escalated (event 125799: "The kernel refused my answer: the owner's cap of 50 answers for this run is reached"). |
| 16:48:33 | `question_settings_set` `answer_cap: null` | The owner cleared the cap. No wake re-offered #199: its wake ref had already been used, and nothing records why an answer was refused. The owner answered #199 by hand at 16:49. |

## Replay: the same moments through D100

For each moment, the copy is rolled back. Every event, queued wake, approval and session after that moment is removed, and anything decided or ended later is put back to pending or running. The settings are restored to the owner's 12-10 save (auto mode on, cap 50), and the store is then opened, so migration 40 runs as it will on the owner's machine. No model, process or Loomwright script runs. Each Manager answer is given the way the Manager gives it, citing a line of the run file. When D96's grounding gate asks the Manager to place its earlier answers in this run (`prior_answers_unacknowledged`), it names them and answers again.

```text
[d100-replay] answers in automate-2026-12-09-005520 before 13:34Z: 50
[d100-replay] D96 asked for prior_answers [121139,121202,121282,122157,122440,122467]; answering again with them
[d100-replay] #195 stop 629: {"ok":true,"answered":"stop_question","session_id":629,"queue_id":14928,"run_id":"automate-2026-12-09-005520"}
[d100-replay] D96 asked for prior_answers [120635,120725,121139,121202,121282,122118,122157,122440,122467,122649]; answering again with them
[d100-replay] #196 stop 631: {"ok":true,"answered":"stop_question","session_id":631,"queue_id":14930,"run_id":"automate-2026-12-09-005520"}
[d100-replay] pending cards listed at 2026-12-15T15:42:39.000Z: [197]
[d100-replay] #199: {"ok":true,"answered":"card","approval_id":199,"run_id":"automate-2026-12-09-005520"}
 ✓ migration 40 drops the stored cap of 50 and records it; auto mode and the kinds stay
 ✓ #195: stop 629 wakes the Manager once (as live), and its answer is accepted (live: refused cap_reached, escalated as #195)
 ✓ #196: stop 631 wakes the Manager once (as live), and its answer is accepted (live: refused cap_reached, escalated as #196)
 ✓ #197: lane L19's LP-SAVE-NOTE wakes the Manager (live: the cap kept it from waking at all)
 ✓ #198: coordinator 638's copy of L19's question folds into #197: one card, no notification, no wake of its own
 ✓ #199: coordinator 640's LP-SCOPE card wakes the Manager once, and Extend Touches is accepted (live: refused cap_reached)
 Tests  6 passed (6)
```

- **#195, #196, #199:** each was offered to the Manager once, and its answer was accepted. Nothing counts answers any more. Without the cap, the gate the Manager meets is D96's grounding gate, which is unchanged.
- **#197:** the lane wake is queued (`lw-manager-lane:2:L19:toolu_01NzxxhXpXhcBqCcEeA9g1LQ`).
- **#198:** `foldedLaneTwins` maps 198 to 197. The approvals list shows only #197, and no wake is queued for #198. When the copy is created, the kernel records `folded_into: 197` and sends no notification. That path is unit-tested, because #198 already exists in the backup.
- **Migration 40:** it drops the column and records `question_settings_cap_removed {workspace_id: 3, answer_cap: 50, decision: "D100"}`. The kinds, auto mode and `set_at` are unchanged.

## Gap 2 (re-offer) and why the replay does not show it for #199

Without the cap, #199 is never refused, so no block is recorded and no re-offer is needed. The re-offer covers the other refusals that can clear later: a kind the owner had not allowed (`kind_not_allowed`), `answers_nothing`, `catalog_unreadable`, a code that is not a gate, and `run_unknown`. The kernel now records each one as a `run_question_blocked` event. When the block no longer applies, the next sweep queues `<base wake ref>#reoffer:<block id>`, with a line telling the Manager why the question is back. Each block the kernel saw apply and then clear gives at most one re-offer, and a question blocked again after its re-offer is recorded and offered again. CI tests cover cards, stops and lane questions, including a scope hold.
