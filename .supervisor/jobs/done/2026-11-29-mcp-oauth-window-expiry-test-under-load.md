# Supervisor Job: The integrations-mcp-oauth "window expires" test passes under full-suite load

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 1 (the source requirement sits under the gitignored `.supervisor/` tree, so it is not tracked by git: provenance unverified)
- **Source requirement:** .supervisor/requirements/test-health/2026-11-29-080100-the-mcp-oauth-window-expiry-test-passes-under-full-suite-load.md
- **Base commit:** 969cfd5a6305523cae96cef8d8bc0ba087cf3702

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Strict TypeScript + vitest (`kernel/package.json` `"test": "vitest run"`, vitest ^5); vitest fake timers already used in the kernel tests (`vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })` in `kernel/test/api-feed.test.ts`) |
| 2 | Dependency Availability | GO | No new dependency |
| 3 | Architecture Fit | GO | Test-only change plus one evidence file, the same shape as PR #333 (`docs/evidence/kernel-conformance-sweep-load.md` + one test file) |
| 4 | Scope vs Supervisor Capability | GO | One test, one evidence file, one worker |
| 5 | Hard Blockers | GO | None. The loaded-run recipe is already recorded in `docs/evidence/kernel-load-flakes.md` |

**Overall Verdict:** GO

## Task
**Goal:** Make the test "closes the listener when the window expires, and the outcome says so" (`kernel/test/integrations-mcp-oauth.test.ts`) pass whatever the machine's load, by removing the race between its 40 ms real-time expiry timer and its own `open()`, after reproducing and naming the cause.

**Problem Statement:**
The owner of Loomwright Studio needs a red full `npm test` to mean a real regression in the MCP sign-in window, not a slow scheduler.
Currently the test opens with `oauth({ windowMs: 40 })`. `open()` in `kernel/src/integrations/mcp/oauth.ts` arms `win.timer = setTimeout(…, windowMs)` before it awaits the listener bind, discovery and registration round trips to the fake server. Under load those can take longer than 40 ms, so the window expires mid-open, `open()` returns `window_expired`, and `openOk` throws `open refused: window_expired` (3/20 and 1/12 loaded runs in `docs/evidence/kernel-load-flakes.md`). This costs a re-run and an explanation each time and trains reviewers to ignore red in this file.
Success looks like: the failure reproduced and its cause measured, the test's expiry no longer racing the open, every assertion kept, and ≥10 consecutive loaded full-suite runs green for this test.

## Acceptance Criteria
- [ ] AC1 (reproduce first). Given base commit `969cfd5a` and no change to any file, when the full kernel suite (`cd kernel && npm test -- --reporter=default --reporter=json --outputFile.json="$RUNS/run-$i.json"`, where `$RUNS` is a scratch directory outside the repo, e.g. `RUNS=$(mktemp -d)`; the run reports and logs are never committed, only their per-run status is copied into the evidence file) is run in a loop under load (24 `yes > /dev/null` processes, PIDs recorded and killed by PID in an `EXIT` trap, then `ps` checked for none), then a committed evidence file `docs/evidence/kernel-mcp-oauth-window-load.md` contains the run count, the per-run status of this test read from the JSON reports, and the failing output with its line (`open refused: window_expired` at `openOk`), recorded before any change. If 20 loaded full-suite runs show no failure, the file records that with the run count and nothing else changes (AC3/AC4 are then not done, and the PR says so). The PR body links to the file.
- [ ] AC2 (cause named). Given the reproduction, when `open()`'s steps are timed under the same load (for example, a temporary local instrumentation or a test-side timestamp around `open()` and the fake server's request log, never committed into `kernel/src/`), then `docs/evidence/kernel-mcp-oauth-window-load.md` contains the measured durations against the 40 ms window and states whether the candidate mechanism (expiry timer armed before the awaited network steps, `win.timer = setTimeout(` in `kernel/src/integrations/mcp/oauth.ts`) is confirmed or refuted, naming the line. Confirming the candidate (the test's 40 ms window racing `open()`'s own network steps) is a test-side race that AC3 fixes; it does not trigger AC5's stop. The early arming is deliberate in the source (the comment above it: `Taken before anything is awaited: a second connect, even one racing this, finds the window.`) and is correct for the 10-minute production window.
- [ ] AC3 (fixed at the cause). Given the cause from AC2, when the test is changed, then it still proves that an expired window closes the listener and settles `window_expired` (the three assertions `expect(await opened.done).toEqual({ ok: false, reason: "window_expired" })`, `expect(o.isOpen()).toBe(false)` and `expect(await accepts(port)).toBe(false)` all kept), and its expiry happens only after `open()` has returned: for example, `vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })` before the open and `vi.advanceTimersByTime(windowMs)` (or the async variant) after it, restored with `vi.useRealTimers()`. No `retry`, `skip`, vitest retry setting, or longer blanket timeout. A larger `windowMs` alone is not accepted unless the evidence file sizes it from a measured bound and says why the race cannot be removed. The evidence file names the chosen mechanism and why it removes the race.
- [ ] AC4 (proven by repetition). Given the fix, when the same loaded loop runs at least 10 consecutive full-suite runs, then `docs/evidence/kernel-mcp-oauth-window-load.md` records the per-run status of this test (green in every run) and any other test that failed, with counts; and an unloaded `cd kernel && npm test` exit status is recorded there too.
- [ ] AC5 (no source change). Given AC2's finding, when the change is made, then no file under `kernel/src/` changes. Only if the evidence shows the source behaviour is wrong for the production window (`MCP_WINDOW_MS`), not merely too short for a 40 ms test window, the worker records that finding and the line in `docs/evidence/kernel-mcp-oauth-window-load.md` and stops and reports without changing `kernel/src/`: such a change is outside the requirement's Touches and needs the owner's decision and its own test in a follow-up.

**Validation (from the requirement, must pass before merge):** `cd kernel && npm ci && npm test`, the AC1 and AC4 loaded runs recorded in `docs/evidence/kernel-mcp-oauth-window-load.md`, and `bash scripts/check-docs.sh` (relative links in the new evidence file must resolve).

## Owner conditions (LP-SAVE-NOTE, 2026-11-29)
> Recorded verbatim from the owner's "Save and exit" answer at Launch Pad Phase 6. They bind the worker alongside the Acceptance Criteria.
- Owner conditions: the evidence must cite oauth.ts:297/302 as well as :303 (LOW note 2). The test must still prove the window really expires, so no fake-timer setup may let an expired sign-in pass.

## Touched-file invariants

> Grounded at base `969cfd5a6305523cae96cef8d8bc0ba087cf3702`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`kernel/test/integrations-mcp-oauth.test.ts`** — keep: the shared teardown that cancels every window and closes the fake, `for (const w of windows.splice(0)) w.cancel("jira");` and `vi.restoreAllMocks();` (fake timers, if used, must also be undone, `vi.useRealTimers()`, in that `afterEach` or a `finally`, so no later test in the file inherits a fake `setTimeout`); keep the test title `closes the listener when the window expires, and the outcome says so` verbatim (the evidence files cite it); keep the three assertions of that test unchanged. reuse: the file's own helpers `oauth(`, `openOk(`, `accepts(` and `server(` instead of new ones. mirror: the source's timer contract in `kernel/src/integrations/mcp/oauth.ts`, `win.timer = setTimeout(() => {` followed by `win.timer.unref();`: any fake timer must return an object with `unref()`, and the module calls global `setTimeout` (no `node:timers` import), so vitest's global fake reaches it; `guardedFetch` in `kernel/src/integrations/mcp/client.ts` uses `AbortSignal.timeout(timeoutMs)`, which global fake `setTimeout` does not replace, so the fetch deadlines keep real time. Every other test in the file keeps real timers and its current behaviour (e.g. `treats a window past its life as closed even before its timer fires` uses `env.advance(11 * 60 * 1000)`, the injected clock, not timers). pinned by: no test greps this file's text.

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `kernel/test/integrations-mcp-oauth.test.ts` — "closes the listener when the window expires, and the outcome says so" | flip `if (win.committed) return;` → `if (true) return;` in `kernel/src/integrations/mcp/oauth.ts` |
| `kernel/test/integrations-mcp-oauth.test.ts` — "closes the listener when the window expires, and the outcome says so" | flip `}, windowMs);` → `}, windowMs * 1000);` in `kernel/src/integrations/mcp/oauth.ts` |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Reproduce, name and remove the window-expiry race in the MCP OAuth test | AC1, AC2, AC3, AC4, AC5 | 1 modify, 1 create | `skills/unit-testing/SKILL.md` | LAUNCHABLE |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| kernel test | `kernel/test/integrations-mcp-oauth.test.ts` (697 — the one test under repair already lives here; the change edits that test and adds no new responsibility or helper) | — | HIGH |
| evidence | — | `docs/evidence/kernel-mcp-oauth-window-load.md` | HIGH |

> **Validator-owned surfaces:** `scripts/check-docs.sh` checks that relative markdown links under `docs/` resolve; the only surface it scans that this change touches is the new evidence file itself, already in the map.

`kernel/src/integrations/mcp/oauth.ts` (552) is read, not modified (AC5); it is not in the map or the lanes.

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "docs/evidence/kernel-mcp-oauth-window-load.md"}
  - {kind: "symbol", path: "kernel/test/integrations-mcp-oauth.test.ts", name: "closes the listener when the window expires, and the outcome says so"}
requires: []
lanes:
  - "kernel/test/integrations-mcp-oauth.test.ts"
  - "docs/evidence/kernel-mcp-oauth-window-load.md"
external_requires:
  - "macOS `yes` for the CPU load, and a loaded loop of 30+ full kernel suite runs (about 75-100 s each)"
```

## Parallelism Analysis

### Dependency Graph
```
Subtask 1 (independent)
```

### File Overlap Matrix

| Group A | Group B | Overlapping Files | Serialize? |
|---------|---------|-------------------|------------|
| Subtask 1 | — | none | NO |

### Batch Plan
- **Batch 1:** Subtask 1
- **Recommended workers:** 1
- **Estimated batches:** 1

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md` |

### Cited-line premise check

| ref | resolves | premise | deciding line | as of |
|-----|----------|---------|----------------|-------|
| `kernel/test/integrations-mcp-oauth.test.ts:259` | yes | HOLDS | `it("closes the listener when the window expires, and the outcome says so", async () => {` | tip 4 minutes ago, fetched <1h |
| `integrations-mcp-oauth.test.ts:91` | yes (unique suffix → `kernel/test/integrations-mcp-oauth.test.ts`) | HOLDS | ``if (!opened.ok) throw new Error(`open refused: ${opened.error}`);`` | tip 4 minutes ago, fetched <1h |
| `test/integrations-mcp-oauth.test.ts:91` | yes (unique suffix → `kernel/test/integrations-mcp-oauth.test.ts`) | HOLDS | ``if (!opened.ok) throw new Error(`open refused: ${opened.error}`);`` | tip 4 minutes ago, fetched <1h |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| The flake does not reproduce in 20 loaded runs on the new base (the conformance sweep fix in #333 changed suite load) | MEDIUM | AC1's branch: record the run count and change nothing; the PR says AC3/AC4 were not attempted |
| Fake `setTimeout` installed before `open()` also captures timers the open path needs (Node's HTTP server or the MCP SDK's discovery calling global `setTimeout`), so `open()` hangs | MEDIUM | Fake only `setTimeout`/`clearTimeout`; if `open()` stalls, advance with the async variant or restrict faking to the window's timer; the evidence file records what was tried |
| The evidence shows the source behaviour is wrong for the production window, not just for the 40 ms test window | MEDIUM | AC5: record the finding in the evidence file, stop and report without changing `kernel/src/`; the change would be outside the requirement's Touches and needs an owner decision and its own test |
| Fake timers leak into later tests in the file | LOW | `vi.useRealTimers()` in teardown (Touched-file invariants) |
| The loaded loop leaves `yes` processes running | LOW | PIDs recorded and killed in an `EXIT` trap, `ps` checked afterwards (AC1 extends the kill-by-PID recipe in `docs/evidence/kernel-load-flakes.md` with the trap and the `ps` check) |
| Other unrelated tests fail under load and the suite exits 1 | LOW | Record them with counts as out of scope, as `docs/evidence/kernel-load-flakes.md` did |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-29-mcp-oauth-window-expiry-test-under-load.md
```

## Outcome
- **Status:** completed_with_escalation
- **Completed:** 2026-11-29T08:31:39Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/334
- **Branch:** feature/mcp-oauth-window-expiry-test-under-load
- **Files changed:** 1
- **Heal loop ran:** true
- **Heal decision:** ESCALATED
- **Heal iterations:** 3
- **Heal reason:** max_iterations_reached
- **Heal remaining issues:** 1
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** AC1 did not reproduce: 0 failures in 20 loaded full-suite runs at 969cfd5a. Under AC1's no-reproduction branch only docs/evidence/kernel-mcp-oauth-window-load.md was added. AC2–AC4 were not attempted, and kernel/ is unchanged. Each of the three heal rounds raised one MEDIUM evidence-accuracy finding, and each was fixed (90ad5abb, a3d43558, 0b6dc02f). The round-3 fix (row 6 tree = 70591517) was not re-reviewed, so the run escalated on max iterations. One LOW nit was left unfixed.

## Not verified
- **CI ubuntu-latest run of the kernel suite** — no local runtime for CI; only macOS loaded and unloaded runs observed (subtask 1)
- **whether the window_expired race still fires at a lower rate on this tree** — not reproduced in 20 loaded runs; open() step timing (AC2) not attempted under AC1's stop branch (subtask 1)
