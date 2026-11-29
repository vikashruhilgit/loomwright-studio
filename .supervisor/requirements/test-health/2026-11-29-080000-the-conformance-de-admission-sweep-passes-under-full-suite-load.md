# The conformance "de-admitting any element" sweep passes under full-suite load

## Status: done
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/333

**As** the owner of Loomwright Studio,
**I want** `loomwright-conformance.test.ts`'s de-admission sweep to finish inside its time limit when the whole kernel suite runs under load,
**so that** a loaded full `npm test` can go green at all, and a red one means a real regression.

## Why

The test "de-admitting any element a kind's entries rely on fails the conformance check" (`kernel/test/loomwright-conformance.test.ts:857` on main `48131571`) timed out in every loaded full-suite run that test-health 060000 recorded (PR #331, `docs/evidence/kernel-load-flakes.md`):

| Runs | Load | Failed | Failure |
|---|---|---|---|
| 20 loaded full-suite runs on base `48131571` | 24 `yes > /dev/null` processes, 12-CPU Apple M4 Pro | **20 / 20** | `Test timed out in 5000ms.` |
| 20 loaded full-suite runs on PR #331's first head `c91201c3` (no change to this file) | same | **20 / 20** | same |
| 1 unloaded full-suite run on base | none | **1 / 1** | same |
| 12 loaded full-suite runs on PR #331 head `7a141ec9` (no change to this file) | same | **12 / 12** | same, at `loomwright-conformance.test.ts:857:3`, 5262 to 7032 ms at failure |
| 5 unloaded full-suite runs on `7a141ec9` | none | **0 / 5** | — |

Required `ci` (ubuntu-latest) is green, so it fails only on slower or loaded machines. It is the one test that kept every loaded full suite red after 060000's fix.

What the test does (read, not yet measured): for each of 4 run kinds × 3 policy fields × every name in that field, it re-runs `conformanceFailures(...)` over all of that kind's entries with the one element removed. The candidate cause, not confirmed: the total work is a product of those sizes and grows with every policy entry added, so it crosses vitest's 5000 ms default once the machine is slow or busy.

## Acceptance Criteria

- [ ] AC1. **Measure first.** Record the test's duration unloaded and under the same load (24 `yes` processes, killed by PID afterwards) in at least 10 runs each, plus the number of `conformanceFailures` calls it makes and the time per call, in `docs/evidence/kernel-conformance-sweep-load.md`, before any change.
- [ ] AC2. **Cause named.** The evidence file says where the time goes (for example repeated work per call that does not depend on the removed element), with the line that shows it. "Slow machine" is not a cause.
- [ ] AC3. **Fixed at the cause.** The test does the same checks with less repeated work (for example computing what does not depend on the removed element once), or the code under test does, without `retry`, `skip`, a vitest retry setting, or a longer suite-wide timeout. A per-test timeout is allowed only if it is sized from AC1's measured loaded duration and the evidence file says why the work can't shrink. Every assertion is kept, and the sweep still covers every kind, field and name it covers today.
- [ ] AC4. **Proven by repetition.** After the fix, the test passes in at least 10 consecutive loaded full-suite runs, with its durations recorded.
- [ ] AC5. No file under `kernel/src/` changes unless AC2 shows the cause is in it; any such change is named in the PR with its own test.

## Non-goals
- Other flakes (the integrations-mcp-oauth "window expires" test has its own item, test-health 080100).
- Changing the vitest pool or worker count for the whole suite.

## Priority: Medium
**Rationale:** while this times out, no loaded full-suite run can pass, so every load proof (like 060000's AC4) has to explain it away.

## Validation (must pass before merge)
1. **Static:** `cd kernel && npm ci && npm test`, plus the AC1 and AC4 loaded runs recorded in `docs/evidence/kernel-conformance-sweep-load.md`; `bash scripts/check-docs.sh`.

## Depends on
none

## Touches
kernel/test/loomwright-conformance.test.ts
docs/evidence/kernel-conformance-sweep-load.md

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-11-29T07:26:31Z
- **Brief:** .supervisor/jobs/done/2026-11-29-conformance-de-admission-sweep-under-load.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/333
