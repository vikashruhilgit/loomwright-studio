# Two Manager answers to one decision (D83)

Read-only `sqlite3 -readonly ~/.loomwright-studio/studio.db`, 2026-12-12, run `automate-2026-12-09-005520`, workspace 3.

| Event | At | Session | Kind | Lane | Answer |
|---|---|---|---|---|---|
| 112242 | 04:48:39.920Z | 506 (answering coordinator 505's stop) | `run_stop_question` | L7, L9 named | "L7 and L9 decisions: 1. Drift: continue anyway for both. …" |
| 112415 | 05:40:31.294Z | 510 (answering card #138 from coordinator 509) | `AUT-DRIFT` | L9 | "Revise" |

Both are on L9's requirement drift `unrecorded..c37343b20225`: 505's question says "Its requirement also drifted (unrecorded..c37343b20225)" for L9, and card #138's question says "Its requirement changed since the brief was saved (unrecorded..c37343b20225)". Card #138 was approved `once` by `lw-manager` at 05:40:31.294Z. No approval card was raised for 506's answer: it was a turn-ending question, continued by the kernel in session 507.

**The new matcher on the live rows.** `priorAnswers` was run read-only against the store with card #138's header and question, over the answers before event 112415. The question's lanes read as L7, L8 and L9. It returns one prior: event 112242, `run_stop_question` on L1, L3, L4, L6, L7, L8 and L9, "L7 and L9 decisions: 1. Drift: continue anyway for both". Under D83, 510's wake would have listed 506's answer. Its "Revise" would then have needed `prior_answers: [{id: 112242, stance: "differs", why}]`, and the kernel would have held it for the owner instead of deciding card #138.
