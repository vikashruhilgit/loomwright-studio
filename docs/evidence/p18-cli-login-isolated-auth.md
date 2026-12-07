# p18: an isolated session on the Mac's stored CLI login (lq8, D60)

**Question.** Can a fully isolated Agent SDK session (`settingSources: []`, Loomwright by path, nothing else of the owner's) authenticate on the Mac's stored CLI login when its env carries no credential, as the `cli-login` run provider builds it? Does a `claude -p` child of that session (a Loomwright lane) see no key? D27's probe 4 (2026-09-29) found `settingSources: []` failing with "OAuth session expired and could not be refreshed" while `['user']` worked.

**Run.** 2026-12-07, `probes/p18-cli-login-isolated-auth.mjs`, `@anthropic-ai/claude-agent-sdk` 0.3.284, CLI 2.1.333, Loomwright 18.11.0 by path. It was started from a clean env (`env -i HOME PATH USER LW_PATH`), so no host auth or credential variable was present. The stored login read `loggedIn: true`, `authMethod: claude.ai`, with an access token valid until 2026-12-16 (`claude auth status`).

**Result.**

```
{"label":"isolated session on the stored login","settingSources":[],"apiKeySource":"none","result":{"is_error":false,"subtype":"success","text":"ok"}}
{"label":"a Bash child sees no key","settingSources":[],"apiKeySource":"none","result":{"is_error":false,"subtype":"success","text":"no-key"}}
```

Both succeed. The isolated session authenticates on the stored login, and its Bash child inherits no key, so a lane it starts uses the same login.

**Related probes, same day.**
- **A key in the env wins and never falls back.** In a clean env, `claude -p` with `ANTHROPIC_API_KEY` set uses it (`apiKeySource: "ANTHROPIC_API_KEY"`). A fake key fails `401 Invalid API key`, with no fallback to the login.
- **A Bash child inherits the parent's `ANTHROPIC_API_KEY`.** `printenv` from a `claude -p` Bash call printed it, and `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` was unset. This is why the run provider must carry no key.

**What it does not show (NEEDS VERIFICATION).** Whether an isolated session can refresh an expired access token. Probe 4's failure was a refresh failure, and this run had a valid token. Re-run p18 after `loginExpiresAt` passes, before any normal CLI use refreshes it. Until then, a run on `cli-login` may fail auth once the token expires and nothing else has refreshed it. It would end `failed:auth`, and the provider's health (`claude auth status`) would still read `ok`.
