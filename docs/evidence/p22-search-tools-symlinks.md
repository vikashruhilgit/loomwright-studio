# Probe p22: the CLI's Glob and Grep do not follow a symlink inside the path they search (2026-12-15)

D96's read gate (`readScopeVerdict`, `kernel/src/sessions/read-scope.ts`) checks the path a Read, Glob or Grep call
names, with symlinks resolved; it does not inspect what the tool returns. A review of PR #478 asked whether a Glob or
Grep that starts inside a scoped root could follow a symlink in that root to files outside the scope. This probe
measures the bundled CLI's own tools.

## What was run

`probes/p22-search-tools-symlinks.mjs`, on the SDK the kernel pins (`@anthropic-ai/claude-agent-sdk` 0.3.284, CLI
`2.1.284` as `system/init` reports it), macOS 26 (Darwin 25.6.0), Node v24.11.1. The scoped root holds `inside.txt`, a
directory link `dirlink -> ../outside` and a file link `filelink.txt -> ../outside/secret-file.txt`. `outside/` holds
three files, each with the word `OUTSIDE_SECRET`.

No model ran and **no credential was used**. The CLI was pointed (`ANTHROPIC_BASE_URL`) at a mock Messages API on
127.0.0.1. The mock answered the first turn with one scripted tool call and recorded the `tool_result` the CLI sent
back, so each result is the CLI's real tool behaviour. `ANTHROPIC_API_KEY` was an invalid stub, every other auth
variable was removed, and `CLAUDE_CONFIG_DIR` was an empty temp dir. Each session ran with
`allowedTools: ["Glob", "Grep"]` (as D96 launches) and a PreToolUse hook standing in for the kernel's gate.

```bash
cd probes && npm install && node p22-search-tools-symlinks.mjs > out.json
```

## Result

| Case | Call (path = the root) | Result | Names a link or an outside file |
|---|---|---|---|
| glob-all | Glob `**/*` | `inside.txt` | no |
| glob-txt | Glob `**/*.txt` | `inside.txt` | no |
| grep-files | Grep `OUTSIDE_SECRET`, files_with_matches | No files found | no |
| grep-content | Grep `OUTSIDE_SECRET`, content | No matches found | no |
| grep-md-glob | Grep `OUTSIDE_SECRET`, `glob: "*.md"` | No files found | no |
| grep-control | Grep `inside the scope` | Found 1 file (`inside.txt`) | no |
| glob-hook-deny | Glob `**/*`, the hook denies | `PreToolUse:Glob hook error: read_scope: probe deny`, `is_error` | no |

- Neither tool follows a directory link or a file link it walks past. Glob does not even list the link entries.
- The control shows Grep does report a match, so "No files found" is a real negative.
- A PreToolUse deny still blocks a tool that bare `allowedTools` pre-approves. The SDK warns that `canUseTool` is
  skipped for such a tool, but the hook (where the kernel's gate lives) is not skipped.

So the only way past the scope through a link is a call that names the link as its path (or as an absolute Glob
pattern's base). The gate resolves that path and refuses it (`manager-grounded-decisions.test.ts`, part 1: Glob and
Grep on `dirlink`, Grep and Read on `filelink.txt`).

## Limits

- One CLI version. A later CLI that passes `--follow` to ripgrep would change this; re-run after an SDK upgrade.
- The gate trusts this behaviour rather than checking each result. If a re-run ever shows a link followed, the fix is to
  refuse a scope root that contains an outward link, or to filter results by their resolved paths.
