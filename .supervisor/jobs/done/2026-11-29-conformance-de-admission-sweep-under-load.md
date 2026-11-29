# Supervisor Job: The conformance "de-admitting any element" sweep passes under full-suite load

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/test-health/2026-11-29-080000-the-conformance-de-admission-sweep-passes-under-full-suite-load.md
- **Base commit:** 48be488d5f5789d3af3898cdf161b37dcf587a46

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Strict TypeScript + vitest kernel suite (`kernel/`), the stack the test already uses |
| 2 | Dependency Availability | GO | No new dependency; load is `yes > /dev/null`, timing via vitest's JSON reporter (as `docs/evidence/kernel-load-flakes.md` already did) |
| 3 | Architecture Fit | GO | Test-only change in `kernel/test/`; no kernel mechanism or policy changes |
| 4 | Scope vs Supervisor Capability | GO | 1 modify + 1 create; single-agent default, no split reason fires |
| 5 | Hard Blockers | GO | None; the AC1/AC4 loaded runs need a local machine (~75-90 s per loaded full run, ≥ 20 such runs plus ≥ 20 single-test runs) |

**Overall Verdict:** GO

## Task
**Goal:** Make the conformance sweep "de-admitting any element a kind's entries rely on fails the conformance check" finish well inside its time limit in a loaded full `npm test`, by removing repeated work at its measured cause, with every assertion and the full kind × field × name coverage kept.

**Problem Statement:**
The owner of Loomwright Studio needs a loaded full kernel `npm test` to be able to go green, because a red one must mean a real regression.
Currently, the sweep at `kernel/test/loomwright-conformance.test.ts` (the `it("de-admitting any element a kind's entries rely on fails the conformance check"` block) times out at vitest's 5000 ms default in every loaded full-suite run recorded (44 / 44 across three heads, 5262 to 7032 ms at failure) and once unloaded; required `ci` on ubuntu-latest is green. This keeps every load proof red and forces it to be explained away.
Success looks like: the cause measured and named in a committed evidence file, the sweep doing the same checks with less repeated work, and ≥ 10 consecutive loaded full-suite runs passing with durations recorded.

**What the code does (read at base, not yet measured — the worker must measure before changing anything):** for each of 4 kinds (`["backlog", "review_pr", "merge_parked", "merge_parked_trusted"]`) × 3 fields (`loomwrightScripts`, `allowedBashPrefixes`, `allowedTools`) × every name in `POLICIES[kind][field]`, the sweep calls `conformanceFailures(entries, …, { policies: { [kind]: withoutElement(kind, field, name) }, allowed })` over all of that kind's entries (fixture `kernel/test/fixtures/loomwright-18.1.2-instructions.json`: 1527 entries for `backlog`, 220 for `review_pr`, 294 for each merge kind). Each call, per entry, re-runs work that does not depend on the removed element: `bashCommandFor(entry.text, root, scripts)` inside `decide`, `shellParts(fillPlaceholders(e.text))` and `literalCommand(part, scripts)` for every metacharacter-denied entry, `calledScript` per part, `rowMatches` over every row with `new RegExp(m.text)` compiled per (row, entry), and `admittedPolicy` → `loomwrightScriptPaths(root, …)` (a `statSync` per admitted script) once per call. These are candidates for AC2, not conclusions.

## Acceptance Criteria
- [ ] AC1 (measure first). Given base `48be488d` with no file changed, when the sweep is timed in ≥ 10 unloaded runs and ≥ 10 runs under 24 `yes > /dev/null` processes (started before the loop, each killed by PID after it), then a committed evidence file `docs/evidence/kernel-conformance-sweep-load.md` contains the commands, the machine (CPU count, Node, vitest versions), each run's sweep duration, the number of `conformanceFailures` calls the sweep makes, and the time per call — recorded before any change to the test — and the PR body links to it.
- [ ] AC2 (cause named). Given AC1's measurements, when the time per call is broken down (for example by timing `decide`, `shellParts`/`literalCommand`, `rowMatches` and `admittedPolicy` separately inside the sweep, or a CPU profile), then `docs/evidence/kernel-conformance-sweep-load.md` says where the time goes — naming the repeated work that does not depend on the removed element — and quotes the line(s) of `kernel/test/loomwright-conformance.test.ts` (or of the code under test) that show it; "slow machine" is not accepted as a cause.
- [ ] AC3 (fixed at the cause). Given the cause from AC2, when the fix lands, then the sweep does the same checks with less repeated work (for example computing per-entry results that do not depend on the removed element once per kind, outside the field × name loop), with no `retry`, no `skip`, no vitest retry setting and no longer suite-wide timeout; a per-test timeout appears only if it is sized from AC1's loaded duration and the evidence file says why the work cannot shrink; every existing `expect(...)` in the sweep is kept, and the sweep still iterates every kind in `KINDS`, every field in `FIELDS` and every name in `POLICIES[kind][field]`, with the same `hidden` message format.
- [ ] AC4 (proven by repetition). Given the fix, when the full kernel suite (`cd kernel && npm test`) runs ≥ 10 consecutive times under the same 24-process load, then the sweep passes in every run and `docs/evidence/kernel-conformance-sweep-load.md` records each run's sweep duration and the full-suite result of each run (any other failing test named, not hidden).
- [ ] AC5 (src untouched unless shown). Given AC2's cause, when the PR is opened, then no file under `kernel/src/` is changed unless AC2 places the cause there; any such change is named in `docs/evidence/kernel-conformance-sweep-load.md` and carries its own test.

## Validation (must pass before merge)
1. **Static:** `cd kernel && npm ci && npm test`, plus the AC1 and AC4 loaded runs recorded in `docs/evidence/kernel-conformance-sweep-load.md`; `bash scripts/check-docs.sh`.

## Non-goals
- Other flakes (the integrations-mcp-oauth "window expires" test has its own item, test-health 080100).
- Changing the vitest pool or worker count for the whole suite.

## Touched-file invariants

> Grounded at base `48be488d`. The worker re-checks these entries before hand-back.

- **`kernel/test/loomwright-conformance.test.ts`** — keep: the sweep's coverage loops `for (const kind of KINDS)`, `for (const field of FIELDS)`, `for (const name of POLICIES[kind][field] ?? [])`; the baseline assertion `expect(conformanceFailures(entries, root, scripts, RUN_EXCLUSIONS, undefined, { allowed: base })).toEqual([]);`; the hidden check `if (allowed.n < base.n && failures.length === 0) hidden.push(` and its final `expect(hidden).toEqual([]);`; the one-row rule in `check` (`if (hits.length === 1) return;`), which also defines what a "failure" is for every other test in the file. reuse: the file's own `withoutElement(kind, field, name)` and `admittedPolicy(kind, root, opts.policies?.[kind])` — any per-entry cache must produce exactly what `decide`, `shellParts`, `literalCommand` and `rowMatches` produce today. mirror: `conformanceFailures` is also driven by `staleExclusions` (via `onAllowed`) and by the driver-row tests (via `policies`); a change to its signature or behaviour must keep those callers' results identical (the `ConformanceOptions` interface: `readonly policies?`, `readonly allowed?: { n: number }`, `readonly onAllowed?`). Fixture mode stays the default: `beforeAll` builds `root` from `src.scripts` in a temp dir; the sweep must not read the real install. pinned by: the sweep itself and the file's other `conformanceFailures(` / `staleExclusions(` tests.

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `kernel/test/loomwright-conformance.test.ts` — the sweep "de-admitting any element a kind's entries rely on fails the conformance check" (restructured, must still catch a de-admission every denial of which a row absorbs) | flip `if (hits.length === 1) return;` → `if (hits.length >= 0) return;` in `kernel/test/loomwright-conformance.test.ts` |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Measure, name the cause, remove the sweep's repeated work, prove under load | all | 1 modify, 1 create | `skills/unit-testing/SKILL.md` | LAUNCHABLE |

### File Impact Map

| Action | Path | Confidence | Notes |
|---|---|---|---|
| MODIFY | `kernel/test/loomwright-conformance.test.ts` (900) | HIGH | Home for the fix: the sweep and the file-private helpers it re-runs live here; the change restructures the sweep in place (a per-kind precompute beside it), no new responsibility, so appending is right (900 — the single home of `conformanceFailures` and its sweep) |
| CREATE | `docs/evidence/kernel-conformance-sweep-load.md` | HIGH | AC1, AC2, AC4 (and AC5 if triggered) evidence |

```yaml
# Subtask 1 — measure, fix and prove the conformance sweep (LAUNCHABLE)
provides:
  - {kind: "file", path: "docs/evidence/kernel-conformance-sweep-load.md"}
  - {kind: "symbol", path: "kernel/test/loomwright-conformance.test.ts", name: "de-admitting any element a kind's entries rely on fails the conformance check"}
requires: []
lanes:
  - "kernel/test/loomwright-conformance.test.ts"
  - "docs/evidence/kernel-conformance-sweep-load.md"
external_requires:
  - "a local macOS machine for the loaded runs (24 `yes > /dev/null` processes, killed by PID afterwards)"
```

## Parallelism Analysis

single-agent (no fan-out)

### Batch Plan
- **Recommended workers:** 1

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md` |

### Cited-line premise check

| ref | resolves | premise | deciding line | as of |
|-----|----------|---------|----------------|-------|
| `kernel/test/loomwright-conformance.test.ts:857` | yes | HOLDS | `it("de-admitting any element a kind's entries rely on fails the conformance check", () => {` | base `48be488d` |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| The measured cause lies outside the two Touches files (for example in `kernel/test/fixtures/loomwright-instructions/extract.ts`'s `bashCommandFor`/`splitWords`, or in `kernel/src/sessions/policy.ts` `decideToolUse`) | MEDIUM | Prefer hoisting the call out of the field × name loop in the test file (the call's input does not depend on the removed element), which fixes it without editing the callee; if a callee must change, say so in the evidence file and stop for a scope decision rather than editing outside Touches silently (AC5) |
| A cache changes behaviour: a result that does depend on the policy (the `decide` verdict, `admittedPolicy`) gets reused across de-admissions, so the sweep goes green by checking less | HIGH | Cache only policy-independent values (filled text, shell parts, literal commands, called script, compiled row regexes); keep `decide(…, policy, …)` per call; run the Pin mutations row and confirm the sweep turns red; compare the per-kind/field/name `base.n - allowed.n` counts before and after the fix in the evidence file |
| Other tests (`staleExclusions`, driver-row tests) share `conformanceFailures`; a signature change breaks them | MEDIUM | Keep `ConformanceOptions` and the function's results unchanged for existing callers; run the whole file and the full suite |
| Loaded runs are slow (~75-90 s each) and noisy; another flake (integrations-mcp-oauth "window expires", test-health 080100) may fail a loaded run | LOW | AC4 is about this test; record any other failing test by name per run, do not fix it here (non-goal) |
| Prior churn on this file: 3 postmortem entries, 5 self-heal rounds (`self_heal_churn`) — Prior churn (Phase 3) | MEDIUM | Keep the diff narrow to the sweep and its helpers; run the full file before hand-back |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-29-conformance-de-admission-sweep-under-load.md
```

## Plan Review
- **Decision:** PASS (attempt 1/3), requirement_fit: fulfils
- **Notes (LOW, below the MEDIUM fix floor — not refined):**
  - Task: the Problem Statement's "44 / 44" loaded runs should read 52 / 52 (20 + 20 + 12, per the source requirement and `docs/evidence/kernel-load-flakes.md`).
  - AC1: make AC1's ≥ 10 loaded runs full-suite runs (comparable with AC4), single-test runs as well if wanted; recording each kind/field/name `base.n - allowed.n` count before and after the fix (identical) is the strongest proof the sweep keeps the same checks.

## Outcome
- **Status:** completed
- **Completed:** 2026-11-29T07:21:03Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/333
- **Branch:** feature/conformance-de-admission-sweep-under-load
- **Files changed:** 2
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 1
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** Measured the conformance de-admission sweep at base (timed out 10/10 loaded full suites, 5188-7136 ms), named the cause (policy-independent per-entry work redone in each of 308 conformanceFailures calls, ~40%), added a cross-call per-entry memo (never a decision) plus per-call decision dedupe; 10/10 loaded full suites green (sweep 2729-3285 ms), identical per-step counts, pin mutation red. Heal round 1 strengthened the shared-memo test (MEDIUM); one LOW evidence-wording finding dismissed.

## Not verified
- **CI ubuntu-latest run of the changed test file** — no CI run from the worker; only local macOS loaded and unloaded runs (subtask 1)
- **PR body link to docs/evidence/kernel-conformance-sweep-load.md (AC1)** — the Supervisor creates the PR (subtask 1)
