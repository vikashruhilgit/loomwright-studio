# The integrations-mcp-oauth "window expires" test passes under full-suite load

## Status: done
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/334

**As** the owner of Loomwright Studio,
**I want** the MCP OAuth window-expiry test to pass whatever the machine's load,
**so that** a red full `npm test` always means a real regression in the sign-in window, not a slow scheduler.

## Why

The test "closes the listener when the window expires, and the outcome says so" (`kernel/test/integrations-mcp-oauth.test.ts:259` on main `48131571`) failed under load in test-health 060000's recorded runs (PR #331, `docs/evidence/kernel-load-flakes.md`):

| Runs | Load | Failed | Failure |
|---|---|---|---|
| 20 loaded full-suite runs on base `48131571` | 24 `yes > /dev/null` processes, 12-CPU Apple M4 Pro | **3 / 20** | `Error: open refused: window_expired` at `integrations-mcp-oauth.test.ts:91:25` (`openOk`) |
| 20 loaded full-suite runs on PR #331's first head `c91201c3` (no change to this file) | same | **0 / 20** | — |
| 12 loaded full-suite runs on PR #331 head `7a141ec9` (no change to this file) | same | **1 / 12** (run 10) | `Error: open refused: window_expired` at `openOk test/integrations-mcp-oauth.test.ts:91:25` |

The failure is in `openOk`, before the test's own assertions: `open()` itself returned `window_expired`.

The candidate mechanism, read from the code but not yet confirmed by a trace: the test opens with `oauth({ windowMs: 40 })`, a 40 ms real-time window. `open()` in `kernel/src/integrations/mcp/oauth.ts` arms the expiry timer (`setTimeout(…, windowMs)`, line 305 on main) before it awaits the discovery and registration requests to the fake server. Under load, those round trips can take longer than 40 ms, so the window expires while it is still being opened, and `open()` returns the refusal. So the test races its own timer against its own setup.

## Acceptance Criteria

- [ ] AC1. **Reproduce first.** Show the failure under full-suite load (24 `yes` processes, killed by PID afterwards) on the base commit, with its output and line, in `docs/evidence/kernel-mcp-oauth-window-load.md`, before any change. If it can't be reproduced in at least 20 loaded full-suite runs, record that with the run count and change nothing.
- [ ] AC2. **Cause named.** The evidence file confirms or refutes the candidate above (for example, by timing how long `open()`'s network steps take under load against the 40 ms window) and names the line.
- [ ] AC3. **Fixed at the cause.** The test still proves that an expired window closes the listener and settles `window_expired`, but its expiry no longer races the open: for example, it expires the window only after `open()` has returned (a controllable timer or clock the module already takes, or a window that starts counting where the code says it should). No `retry`, `skip`, vitest retry setting, or longer blanket timeout. A larger `windowMs` alone is a timeout, not a fix, unless AC2 sizes it from a measured bound and says why the race can't be removed. Every assertion is kept.
- [ ] AC4. **Proven by repetition.** After the fix, the test passes in at least 10 consecutive loaded full-suite runs, with the counts recorded.
- [ ] AC5. No file under `kernel/src/` changes unless AC2 shows the cause is in it (for example, if the window should not count down before the listener exists); any such change is named in the PR with its own test.

## Non-goals
- Other flakes (the conformance sweep timeout has its own item, test-health 080000).
- Changing the 10-minute production window (`MCP_WINDOW_MS`).

## Priority: Medium
**Rationale:** an intermittent red in an auth-adjacent test costs a re-run and an explanation each time, and it trains reviewers to ignore red in the same file.

## Validation (must pass before merge)
1. **Static:** `cd kernel && npm ci && npm test`, plus the AC1 and AC4 loaded runs recorded in `docs/evidence/kernel-mcp-oauth-window-load.md`; `bash scripts/check-docs.sh`.

## Depends on
none

## Touches
kernel/test/integrations-mcp-oauth.test.ts
docs/evidence/kernel-mcp-oauth-window-load.md

<!-- loomwright:requirement-closeout -->
## Status: done_with_escalation
- **Completed:** 2026-11-29T08:44:11Z
- **Brief:** .supervisor/jobs/done/2026-11-29-mcp-oauth-window-expiry-test-under-load.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/334
- **Owed:** watch for recurrence: the window-expiry test was not reproduced in 20 loaded full suites at 969cfd5a and was not fixed (AC1 no-reproduction branch); if it fails again, refile with that output and docs/evidence/kernel-mcp-oauth-window-load.md

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-11-29T08:44:11Z
- **Brief:** .supervisor/jobs/done/2026-11-29-mcp-oauth-window-expiry-test-under-load.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/334
