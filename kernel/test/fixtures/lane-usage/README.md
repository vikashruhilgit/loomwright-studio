# Lane usage fixture

`L34-supervisor.stream.jsonl` is lane L34's supervisor phase log from run automate-2026-12-17-202218 (2026-12-25, CLI
2.1.355, session `4de1cd6e`), cut down to what `readStream` (`kernel/src/automate/lane-usage.ts`) reads: the
`SessionStart` hook lines, both `system/init` lines, every assistant message's id, model and usage (one line per
message, its largest counts), and both `result` lines' uuid and model usage. The `task_notification` just before the
second `init` is kept, to show what caused it. No prompt, reply, tool call or path is in it; the numbers are verbatim.

What it holds: ONE process with two `system/init` lines. A background subagent finished, and the CLI began a new turn
with a second `init` and no `result` before it. The `result` at the end covers both turns: 5,253,185 counted tokens, which
is also the session's transcript total. Reading the second `init` as a new process added a 3,392,403-token partial on top.
