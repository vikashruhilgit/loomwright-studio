# Probe 19: `supportedModels()` from an idle session (D143)

**Question.** Can a model picker be filled from the Agent SDK without sending a prompt (so no usage), and does the list depend on the credential?

**Run.** 2026-12-18, SDK 0.3.284 (bundled CLI), `probes/p19-supported-models-idle.mjs`, under `env -i` (isolated like a kernel session, `settingSources: []`). The prompt is a stream that never yields, so no turn runs.

| Credential | `PROBE_WAIT_INIT` | Runs | Models listed | Time | Turn messages |
|---|---|---|---|---|---|
| The Mac's stored login | 0 | 4 | 12, 5, 11, 11 | 0.2–1.7 s | 0 |
| The Mac's stored login | 1 (`initializationResult()` first) | 3 | 11, 11, 11 | ≈0.2 s | 0 |
| A fake API key of the right shape | 0 | 1 | 5 | 0.5 s | 0 |

The rows give `value` (what a session's `model` option takes: `default`, `opus`, `sonnet`, `haiku`, or a full id such as `claude-fable-5-1`), `resolvedModel` (the wire id), `displayName` and `supportedEffortLevels` (`low`…`max`; absent for Haiku 4.5, which has no effort levels).

**Findings.**
- It answers from an idle session in about 0.2 s, and no assistant or result message arrives: **filling a picker spends no usage.**
- The fake key got the 5-row generic list without any error, so the short list is a local fallback. The stored login usually gets the account's longer list (11 or 12 rows), but not always: one early run got 5. Awaiting `initializationResult()` first gave 11 every time.
- **So the kernel waits for `initializationResult()`, keeps the longest list it has seen per auth provider (with the time it read it), and offers Other… for anything missing.**

**NEEDS VERIFICATION.** Why the stored login's list varied between 11 and 12, and whether the longer list comes from a server call made at start (it costs no tokens either way).
