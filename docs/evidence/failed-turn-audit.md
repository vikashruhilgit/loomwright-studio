# Sessions that failed, ended silent or were cut short: what each reader showed (2026-12-28)

**Question.** When a session ends badly, does anything in the kernel still show it as done? Decision: [D266](../decisions/D266.md).

**Method.** `kernel/test/silent-sessions.test.ts` drives the real session manager over a fake CLI stream, through every reader of a session's end. No model call and no real session. Silent means no words, or only white space. Cut short means a `success` result with `stop_reason` `max_tokens` or `refusal`.

| Run | Kernel source | Failed | Passed |
|---|---|---|---|
| Before | `7948ca5b` | 32 | 22 |
| After | with D266 | 0 | 54 |

## What was real

| Reader | Turn failed | Silent, before | Cut short, before | Now |
|---|---|---|---|---|
| Session | `failed`: no gap | `completed` | `completed` | cut short is `failed`, `result_cut_short`; silent stays `completed`, each reader judges it |
| Resume whose first result is cut short | not probed | not probed | `completed`, not tried again | `failed`, not tried again, credential accepted |
| Chat reply | `failed`: no gap | `replied` | `replied` with the partial text | `failed`, in plain words |
| Delegation | told once that it failed: no gap | told "(empty reply)" | told the partial text | told once that it failed |
| Dry run | `failed`: no gap | `done`, could be turned on | `done`, could be turned on | `failed`, can't be turned on; silent with a call recorded is `done`, as before |
| Playbook run | `failed`: no gap | `done`, item never tried again | `done` | `failed`; silent that did something is `done` with a note |
| Loomwright command | `failed`: no gap | `done`, "the session completed" | `done` | `failed`, says why |
| Requirement turn | `failed`: no gap | `done`, no reply | `done` | `failed`, says why; files listed, the owner can reply |

So a turn that failed outright was handled everywhere already: those cases stay as regression tests, with no change in behaviour. The same goes for every other `stop_reason` (none, `end_turn`, `stop_sequence`, `tool_use`, `pause_turn`, `model_context_window_exceeded`, an unknown one). A later empty result also erased a session's earlier words; it no longer does.

One effect of the fix needed its own: a run's coordinator that is cut short now ends `failed`, and a failed coordinator is not woken. It is woken as before (`kernel/test/coordinator-wake.test.ts`).

## What the SDK says

Agent SDK 0.3.284. `SDKResultSuccess` has `stop_reason: string | null`. The [agent loop page](https://code.claude.com/docs/en/agent-sdk/agent-loop) says to check `is_error` and `stop_reason` on a `success` result to see whether the task was finished, and names `end_turn`, `max_tokens` and `refusal` as common values.

## How often it happened

The installed Studio's records, read only, counts only: none of 852 chat replies, 33 dry runs and 16 finished commands was silent. 1,262 of 1,289 completed sessions have recorded output, and all of those end in words. The records don't keep `stop_reason`, so cut-short ones can't be counted.

No prompt of the kernel's asks a session to say nothing, and none of 25 playbooks was found to.

## Not proven

- Nobody has seen a real session end silent or cut short here. That the CLI sends `success` with `max_tokens` or `refusal` is what the docs imply, not something observed.
- A playbook that only reads and is told to say nothing would now fail its dry run. None exists today.
