# Probe: a background task when the kernel closes a session's input (2026-12-10)

Bug 7, run automate-2026-12-09-005520: coordinator session 429 started `wave-build` in the background, ended its turn,
and the kernel closed the SDK input on that first `result`. The task's output file read `[killed]`.

## What was run

The CLI the kernel ships (`@anthropic-ai/claude-agent-sdk` 0.3.284, its darwin-arm64 binary), through the SDK's
`query()` with a streaming input, as `SessionManager` drives it. Model `claude-haiku-4-5`, tool `Bash` only. The prompt
asked for exactly one background command, `sleep 25 && echo ok > <marker>`, then the end of the turn.

- **A**: close the input on the first `result` (the kernel's behaviour before the fix).
- **B**: on a `result`, close the input only when the last `system/background_tasks_changed` listed no live
  (non-ambient) task; otherwise keep it open and close it when that message lists none.

## Output (seconds since start)

A:
```
11.3 system background_tasks_changed [{"task_id":"bf6n6lwhg","task_type":"local_bash","description":"Background task: sleep 25 seconds then write ok to done-A.txt"}]
11.3 system task_started "bf6n6lwhg"
14.0 result 1 success STARTED
14.0 closing input on first result
19.2 system background_tasks_changed []
19.2 system task_updated {"status":"killed","end_time":1796910783306}
19.2 system task_notification "stopped"
19.7 stream ended; marker exists: false
```

B:
```
5.6 system background_tasks_changed [{"task_id":"bcnp2scd9","task_type":"local_bash","description":"sleep 25 && echo ok > <scratch>/probe-dir/done-B.txt"}]
5.6 system task_started "bcnp2scd9"
8.2 result 1 success STARTED
8.2 result with 1 live task(s): keep input open
30.6 system background_tasks_changed []
30.6 closing input (no live tasks)
30.6 system task_updated {"status":"completed","end_time":1796910814714}
30.6 system task_notification "completed"
34.1 result 2 success Task completed successfully. The background command finished with exit code 0, a
34.1 closing input (result, no live tasks)
34.7 stream ended; marker exists: true
```

## Reading

- **A**: 5 s after the input closed, the CLI killed the background shell (`task_updated status: killed`,
  `task_notification stopped`) and exited. The marker was never written. This is the live `[killed]`.
- **B**: the input stayed open while the task ran; when it ended, the CLI reported an empty set, delivered the task's
  notification as a new turn (a second `result`, 3.5 s after the input closed) and then exited. The marker was written.
- The binary's wind-down text matches: `print wind-down: killing background shell <id> ("<description>") after 5000ms
  grace`. `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` (default 600 000) is read only once the input is closed, so it is no
  substitute here: holding the input is what keeps a background shell alive.

## Probe 2: the notification turn calls a tool

Same CLI. Tool calls go through a `PreToolUse` hook that allows them, as the kernel's gate does, and the prompt asks the
model to Read the marker when it hears the command finished.

- **B**: close the input as soon as `background_tasks_changed` lists none.
- **C**: close it at the first `result` after that (the notification turn's).

B:
```
2.7 hook PreToolUse Bash
4.1 bg 1
4.1 tool_result ok "Command running in background with ID: bhno2pb8n. Output is being written to: /private/tmp/claude-501/-private-tmp-clau
7.7 result success STARTED
7.7 held
19.2 bg 0
19.2 closing input: set empty
21.1 tool_result ERROR "The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to p
23.7 result success I received a notification that the background command completed successfully (exit code 0). However,
24.2 stream ended
```

C:
```
2.7 hook PreToolUse Bash
8.2 bg 1
8.2 tool_result ok "Command running in background with ID: btyufttxv. Output is being written to: /private/tmp/claude-501/-private-tmp-clau
10.7 result success STARTED
10.7 held
23.3 bg 0
24.9 hook PreToolUse Read
25.0 tool_result ok "1\tok\n2\t"
27.2 result success ok
27.2 closing input: result, set empty
27.6 stream ended
```

In B, the notification turn's Read was refused with "The user doesn't want to take this action right now. STOP what you are
doing…", and the hook was never called. That is session 431's refusal of its Read and `gate-auto.sh list`
(no `tool_decision` event for either). In C, the Read went through the hook and returned the marker. So the input must
stay open through the notification turn, not only while the work runs.

The fix (`kernel/src/sessions/manager.ts`, `#closeOrHoldInput`) does C, with a 60 s grace when no turn starts after the
work ends, and the kernel's own ceiling on the hold.
