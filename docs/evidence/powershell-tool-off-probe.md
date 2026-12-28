# Evidence: the PowerShell tool is off in every session (`CLAUDE_CODE_USE_POWERSHELL_TOOL`, `disallowedTools`)

For [D238](../decisions/D238.md): PowerShell is never a session's tool. Every launch sets `CLAUDE_CODE_USE_POWERSHELL_TOOL=0` (`kernel/src/sessions/kernel-env.ts`) and names `PowerShell` in `disallowedTools` (`kernel/src/sessions/manager.ts`).

**Run 2026-12-28 on macOS, with the CLI bundled in `@anthropic-ai/claude-agent-sdk` 0.3.284 (2.1.284).** No model and no key: the CLI ran with `-p`, an empty home folder and a made-up key, against a stand-in server on this Mac that recorded the tools of the first request and answered with an error. A stand-in `pwsh` was on `PATH`. `disallowedTools` was passed as the CLI's own `--disallowedTools`.

| `CLAUDE_CODE_USE_POWERSHELL_TOOL` | `disallowedTools` | Tools offered | PowerShell offered |
|---|---|---|---|
| not set | none | 20 | no |
| `1` | none | 21 | **yes** |
| `0` | none | 20 | no |
| `1` | `PowerShell` | 20 | no |
| `0` | `PowerShell` | 20 | no |

So on a Mac the tool is off unless asked for, and `disallowedTools` removes it even then.

**Not shown:** a Windows PC, where the tool may be on by default, so the `0` row matters most there. The gate doesn't depend on either switch: it refuses a tool of that name whatever the policy (`kernel/test/sessions-policy-windows.test.ts`).
