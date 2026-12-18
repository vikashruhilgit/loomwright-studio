# Probe 23: `supportedModels()` from an idle session (D143)

**Question.** Can a model picker be filled from the Agent SDK without sending a prompt (so no usage), and does the list depend on the credential?

**Run.** 2026-12-18, SDK 0.3.284 (bundled CLI), `probes/p23-supported-models-idle.mjs`, under `env -i` (isolated like a kernel session, `settingSources: []`). The prompt is a stream that never yields, so no turn runs.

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

## Kill -9 mid-listing (2026-12-18, review of #529)

The lister's SDK session is not a `SessionManager` session, so no row records its CLI child for the next start's
orphan reap. Checked whether that child can outlive the kernel: a Node parent opened the same idle session the lister
opens (`settingSources: []`, a fake API key, no turn), waited 2 s for the CLI child to start, then took `kill -9`.
In three runs out of three the child (`pgrep -P <parent>`) was gone within 1.2 s: its stdin closes with the parent
and it exits by itself. So a kernel killed while it lists models leaves no process behind, and invariant 2 holds
without tracking the listing as a session. The listing runs no turn and holds no lock or file a reap would need to clear.

## `initializationResult().models` carries the full rows (2026-12-18, review of #531)

The kernel builds its rows from `initializationResult().models` (`kernel/src/detect/models.ts`). Before this check,
the probe had logged only that list's count, and took its fields from a separate `supportedModels()` call. With
`PROBE_WAIT_INIT=1` the probe now logs `initializationResult().models`' own `value`, `resolvedModel`, `displayName` and
`supportedEffortLevels`, and compares them with `supportedModels()`'s, field for field
(`initFieldsEqualSupported`).

| Run | Rows | Equal field for field | Rows with effort levels | Turn messages |
|---|---|---|---|---|
| Fake key (`PROBE_FAKE_KEY=1`) | 5 | true | 4 of 5 (Haiku has none) | 0 |
| Stored login | 5 | true | 4 of 5 | 0 |

Both lists also carry the same keys: `value`, `resolvedModel`, `displayName`, `description`,
`supportedEffortLevels`, `supportsEffort`, `supportsAdaptiveThinking`, `supportsAutoMode` and `supportsFastMode`. So
the Effort picker gets the same levels whichever call it reads. The count of 5 here, against 11 earlier on the same
login, is the variation recorded above, which `ModelCache` absorbs by keeping the longest list.
