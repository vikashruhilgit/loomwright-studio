# Probe p21: a kernel-style session gets Glob and Grep only when `allowedTools` names them (2026-12-15)

D96, event 122534 (run automate-2026-12-09-005520, 2026-12-14). Manager session 601 was asked to answer coordinator
600's defer-or-drop question for L18. Its policy allowed Read, Glob and Grep, but the session called only Read on paths
it already knew. It could not find the requirement file whose `## Status: pending` line answered the question, and
escalated `cannot_answer`. The kernel launches every session with `settingSources: []` and no `tools` or
`allowedTools` option, and gates each call in its PreToolUse hook.

## What was run

`probes/p21-search-tools-allowed-tools.mjs`, on the SDK the kernel pins (`@anthropic-ai/claude-agent-sdk` 0.3.284,
CLI `2.1.284` as `system/init` reports it), macOS 26 (Darwin 25.6.0), Node v24.11.1. Three `query()` sessions
with `settingSources: []`, `permissionMode: "default"`, a scratch cwd, differing only in `allowedTools`. Each
records the `system/init` tool list and aborts. `system/init` arrives before any model call.

**No credential was used.** `ANTHROPIC_API_KEY` was an invalid stub, every other auth variable was removed from the
env, and `CLAUDE_CONFIG_DIR` was a fresh empty temp dir, so the CLI could not read the owner's login. No model call
was made.

```bash
cd probes && npm install && node p21-search-tools-allowed-tools.mjs > out.json
```

## Result

| Variant | `allowedTools` | Tools in `system/init` | Glob | Grep | Read | Bash |
|---|---|---|---|---|---|---|
| none | (absent) | 24 | no | no | yes | yes |
| search | `["Glob", "Grep"]` | 26 | yes | yes | yes | yes |
| read | `["Read"]` | 24 | no | no | yes | yes |

The two extra tools in `search` are exactly `Glob` and `Grep`; no tool is lost. The `none` list was: `Bash`, `CronCreate`, `CronDelete`, `CronList`, `DesignSync`, `Edit`, `EnterWorktree`, `ExitWorktree`, `ListAgents`, `Monitor`, `NotebookEdit`, `PushNotification`, `Read`, `ReportFindings`, `ScheduleWakeup`, `SendMessage`, `Skill`, `Task`, `TaskStop`, `ToolSearch`, `WebFetch`, `WebSearch`, `Workflow`, `Write`.

So on this CLI Glob and Grep are not offered by default, and naming another tool does not bring them back: only
naming them does. Why the CLI leaves them out is not recorded here. This is the mechanism behind
122534, and why D96 passes `allowedTools` with exactly the Glob and Grep the session's own policy allows
(`searchToolOptIn`, `kernel/src/sessions/read-scope.ts`). `allowedTools` only pre-approves the tools the CLI
asks about. The kernel's PreToolUse gate still decides every call, so the read scope and the role policy still apply.

## Limits

- One run per variant, on one machine and one CLI version. Re-run after an SDK upgrade; a later CLI may offer them
  again or drop others.
- The probe reads what the CLI offers, not what a model then does with it. The live replay of 122534 (read-only,
  time-cut) is in PR #478.
