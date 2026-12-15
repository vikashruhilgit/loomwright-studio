# Probe p20: a resume after an unfinished background task, and the kernel's input close (2026-12-15)

D94, run automate-2026-12-09-005520. The owner's "Reply to the run" (event 123007, queue 14702) started coordinator
session 605, a continuation of session 602's CLI conversation (`636d9351…`). Session 602 had started `wave-build` in the
background (task `b4zcgplkx`). Its input was held for that task until the kernel's ceiling released it
(`session_input_released`, `ceiling`, 2026-12-15T02:27:20Z), and the CLI ended with the task unfinished.

## What the live session showed

- Session 605's output: `init` (tool_count 214), a `result` success with 0 tokens 2 ms later, a second `init` (251),
  then two Bash calls of the run's own 18.20.0 scripts (`automate-next-step.sh --resume …`, `automate-helpers.sh
  lane-status …`), each with an `is_error` result reading the CLI's own refusal: "The user doesn't want to take this
  action right now. STOP what you are doing and wait…". There was no `tool_decision` event for either call.
- The CLI's transcript (`~/.claude/projects/-Users-vikashruhil-studio-work-loomwright/636d9351….jsonl`, read only): at
  03:18:10.208Z a user entry `<task-notification>` for `b4zcgplkx`, status `stopped`, "Background shell command didn't
  finish before the previous session ended". The owner's reply came at 03:18:10.303Z as the next turn.
- Session 602, in the same checkout 16 hours earlier, ran the same scripts through the gate (`bash_prefix_allowed`).
  So the policy and the missing cockpit pin for 18.20.0 were not the cause. The gate was never asked.

## What was run

`probes/p20-resume-background-notification.mjs`, on the CLI the kernel ships (`@anthropic-ai/claude-agent-sdk`
0.3.284), through `query()` with a streaming input, as `SessionManager` drives it. Model `claude-haiku-4-5`, normal
login, `settingSources: []`, scratch cwd. A PreToolUse hook (the gate's stand-in) logs and allows every call.

- **Seed**: the prompt starts `sleep 300` with `run_in_background`, then replies STARTED. The input closes at the first
  result while the task is still live.
- **Resume**: a new `query()` resumes the seed's session with one user message that carries a `uuid` and asks for
  `echo PROBE_OK` through Bash. Mode `first` closes the input at the stream's first result (the kernel before D94).
  Mode `own` closes it at the first result whose `user_message_uuid(s)` names the prompt's uuid.

## Result

Both modes streamed the same opening: `system/task_notification` (`stopped`), `system/init`, then a `result`
`success` with `num_turns: 0`, usage 0, `result: ""`, `user_message_uuid: null`, `user_message_uuids: null`,
`queued_turn_count: 0`, `result_index: 0`. A second `system/init` then started the prompt's turn.

| Mode | Hook calls in the resume | The prompt's Bash `tool_result` | The prompt's result |
|---|---|---|---|
| `first` | none | `is_error`, "The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed." | `num_turns: 2`, `user_message_uuid` = the prompt's uuid, `result_index: 1` |
| `own` | one (`echo PROBE_OK`) | `PROBE_OK` | `num_turns: 2`, `user_message_uuid` = the prompt's uuid, `result_index: 1` |

So mode `first` reproduces session 605 exactly. With its input closed, the CLI cannot send the PreToolUse hook request
to the host, and it refuses the call itself. `queued_turn_count` reads 0 on the delivery result even though the prompt's
turn follows, so it cannot tell the two apart. `user_message_uuid` can: the delivery result names no user message, and
the prompt's result names the prompt's uuid.

Re-run after an SDK upgrade: `cd probes && npm install && node p20-resume-background-notification.mjs first|own`.
