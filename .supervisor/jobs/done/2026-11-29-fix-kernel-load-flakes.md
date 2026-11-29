# Supervisor Job: Find and fix the root cause of the two kernel tests that fail only under full-suite load (run-confinement "forged worktree entry" and automate-launch "25c")

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 1 (the source requirement sits under the gitignored `.supervisor/`, so git cannot vouch for its provenance)
- **Source requirement:** .supervisor/requirements/test-health/2026-11-29-060000-the-run-confinement-and-automate-launch-tests-pass-under-full-suite-load.md
- **Base commit:** 48131571a814e9edf1a92c43463f325d68880835

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Kernel is strict TypeScript on vitest 5 (`kernel/package.json` `"test": "vitest run"`); no new stack. |
| 2 | Dependency Availability | GO | No new dependency. Load is generated with `yes > /dev/null` processes, as `docs/evidence/discard-attempt-focus-flake.md` did. |
| 3 | Architecture Fit | GO | Test-only change plus a committed evidence file, matching the repo's `docs/evidence/` convention. |
| 4 | Scope vs Supervisor Capability | GO | 3 modify + 1 create, single worker. |
| 5 | Hard Blockers | CAUTION | Reproduction is probabilistic: a test may not fail in 20 loaded runs (AC1 then says record and do not change it). And the cause may sit in kernel source (`lookupGit` in `kernel/src/loomwright/run-state-checkout.ts` runs git with `timeout: 10_000` and fails closed), which is outside the requirement's Touches. |

**Overall Verdict:** CAUTION

## Task
**Goal:** Reproduce the two kernel tests that fail only under full-suite load, name each one's mechanism with the line that shows it, and fix it at the cause, so a red `npm test` in `kernel/` always means a real regression.

**Problem Statement:**
The Studio owner needs the kernel suite's two load-only failures fixed at their root, because every run that hits them has to argue they are unrelated.
Currently, "drops a worktree git flags prunable: a forged `.git/worktrees/<x>` entry is no root (review iteration 1)" (`kernel/test/run-confinement.test.ts`) and "25c (AC7): each observed denial, replayed through the real policy and gate, is admitted; …" (`kernel/test/automate-launch.test.ts`) failed in wa-f's full-suite run (PR #321) and passed alone. The first was waved off again as a "pre-existing flake" in PR #327. This hides a real regression on the day one lands in these files.
Success looks like: a committed evidence file with each test's reproduced failure output and named mechanism, a fix at that mechanism (no retry, skip or suite-wide timeout bump, every assertion kept), and at least 10 consecutive loaded full-suite runs with both tests green.

Analysis notes for the worker (unconfirmed leads, not causes):
- Neither test sets its own timeout, and `kernel/vitest.config.ts` sets none, so vitest's default per-test timeout applies. The forged-entry test runs several synchronous `git` subprocesses (`beforeEach` does `init`, two `config`, `add`, `commit`; the test does `rev-parse`, `worktree list`, then `confinementRoots`, which runs `git worktree list --porcelain -z` and `git rev-parse --git-common-dir`). The 25c test boots a kernel rig, launches a run, makes a git checkout with a worktree and replays about 40 gate calls.
- In `kernel/src/loomwright/run-state-checkout.ts`, `runGit` (which `lookupGit` calls) sets `timeout: 10_000`; `confinementRepo` catches the throw (`} catch {` then `return undefined;`), so `confinementRoots(co)` is `undefined` and `expect(confinementRoots(co)).toEqual([co])` fails on `undefined`, not as a vitest timeout. If that is the mechanism, quote those lines in AC2.
- Both files make a per-file temp root under `tmpdir()`. Check for anything shared outside it: the real `$HOME` git global config (the test's `home` dir is not passed to git as `HOME`), fixed paths or ports.

## Acceptance Criteria
- [ ] AC1. Given base commit `48131571`, when `cd kernel && npm test` is run repeatedly under extra CPU load (for example N `yes > /dev/null` processes, N recorded), then a committed evidence file `docs/evidence/kernel-load-flakes.md` contains, for each of the two tests, the failing output (assertion or timeout, with its file:line) captured before any fix, the command, the load and the run count. A test not reproduced in at least 20 loaded full-suite runs is recorded there as not reproduced with its run count, and that test is not changed. The PR body links to the evidence file.
- [ ] AC2. Given a reproduced failure, when its mechanism is investigated, then `docs/evidence/kernel-load-flakes.md` names the shared resource or the timing that causes it and quotes the line (test or source) that shows it. "Passes alone" is not accepted as a cause.
- [ ] AC3. Given the named cause, when the fix lands, then it removes the shared resource or the race (for example a path under the test's own temp root, an awaited or serialized git step, or a per-test timeout sized from the measured loaded duration recorded in the evidence file), and the diff adds no `retry`, no `.skip`/`it.skip`, no vitest `retry` setting and no suite-wide `testTimeout`/`hookTimeout` increase in `kernel/vitest.config.ts`; every `expect(...)` each of the two tests made at the base commit is still present.
- [ ] AC4. Given the fix, when the full kernel suite (`cd kernel && npm test`) is run at least 10 consecutive times under the same load as AC1, then every run passes with both tests green, and `docs/evidence/kernel-load-flakes.md` records the run count, the pass count and the load used; and `bash scripts/check-docs.sh` exits 0 with the new evidence file in place.
- [ ] AC5. Given the change, when the diff is inspected, then no file under `kernel/src/` changes unless the evidence file's AC2 section shows the cause is in it. The only planned source file is `kernel/src/loomwright/run-state-checkout.ts`, and it changes only if AC2 names it. Any such change keeps the fail-closed contract (a git error or timeout still yields `undefined` / a refusal, never a root), is named in the PR body and in the evidence file, and comes with its own new test in `kernel/test/run-confinement.test.ts` that fails on the base code and passes after. AC3 and AC4 apply to both reproduced tests whether the cause is test-side or source-side; AC1's not-reproduced case is the only exemption.

**Evidence rule:** every AC's evidence lives in the committed `docs/evidence/kernel-load-flakes.md` (Markdown, never `*.log`); the PR body links to it under `## Evidence`.

## Scope widening
- kernel/src/loomwright/run-state-checkout.ts
- accepted: LP-SCOPE 2026-11-29
- owner condition (verbatim, LP-SCOPE answer): "change kernel/src/loomwright/run-state-checkout.ts only if the loaded reproduction proves the cause is there. If it is runGit 10s timeout, do not just raise the timeout (that is the banned blanket timeout). Fix the fail-closed path or the contention itself, keep fail-closed safety (an unreadable state must never read as no run), and pin it with its own test."

## Touched-file invariants

> Grounded at base `48131571a814e9edf1a92c43463f325d68880835`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`kernel/test/run-confinement.test.ts`** (810 lines) — keep: the per-test temp root and its removal, `tmp = realpathSync(mkdtempSync(join(tmpdir(), "studio-run-confinement-")));` and `rmSync(tmp, { recursive: true, force: true });`; keep every assertion of the forged-entry test, including `expect(git(co, "worktree", "list", "--porcelain")).toContain(\`worktree ${victim}\`);`, `expect(confinementRoots(co)).toEqual([co]);` and the two `toEqual(DENY)` gate checks; reuse: the file's own `git` helper, `const git = (cwd: string, ...args: string[]): string => execFileSync("git"`, rather than a new subprocess wrapper; mirror: `confinementRoots` is exported from `kernel/src/loomwright/run-state-checkout.ts` (`export function confinementRoots(checkout: unknown)`), whose `lookupGit` runs git with `timeout: 10_000` and fails closed; the test must keep asserting that fail-closed contract, not loosen it; pinned by: `kernel/test/sessions-policy.test.ts` names the file in a comment only (`run-confinement.test.ts`), no text pin. The file is typechecked (`kernel/tsconfig.json` `"include": ["src", "test"]`), so the edit must pass `npm run typecheck`.
- **`kernel/test/automate-launch.test.ts`** (1539 lines) — keep: the per-test temp root `tmp = mkdtempSync(join(tmpdir(), "studio-automate-launch-"));` and the teardown that stops every kernel, `for (const k of kernels.splice(0)) await k.stop();`; keep every `admitted` row and every stays-denied row of the 25c test and its final `expect(decisions(r, l.runId).filter((p) => p.tool === "Monitor"))` check; reuse: the file's shared wait constant `const WAIT = { timeout: 15_000, interval: 10 };` and its `rig()`/`launch()`/`installScripts(r)` helpers; the 25c test quotes recorded live commands containing absolute home paths, which must stay as they are (do not rewrite them and do not copy them into the evidence file: write `/Users/<name>/` there); pinned by: `kernel/test/sessions-policy.test.ts` names the file in a comment only (`automate-launch.test.ts`). Typechecked like the file above.
- **`kernel/vitest.config.ts`** (2 lines) — keep: `setupFiles: ["./test/setup-no-real-notifier.ts"]` (the run-wide guard `kernel/test/setup-no-real-notifier.ts` says it is "wired by `kernel/vitest.config.ts`"); the config must not gain a `retry` setting or a suite-wide timeout increase (AC3), and the pool or worker count changes only if AC2 shows that is the cause and AC4 proves it (requirement non-goal).
- **`kernel/src/loomwright/run-state-checkout.ts`** (562 lines; conditional, AC5) — keep: the fail-closed contract in `confinementRepo`, `} catch {` then `return undefined;`, so a git error or timeout never yields a root; keep `safe.bareRepository=explicit` in `lookupGit` (`return runGit(cwd, ["-c", "safe.bareRepository=explicit", ...args]);`), the guard against a session-written implicit bare repository; reuse: `runGit` stays the module's one process call (`/** \`git -C <cwd> <args>\`: the module's one process call, every use a fixed argument shape. */`), so any timeout change happens there or in its options, not as a second `execFileSync`; a timeout value, if changed, is sized from the measured loaded duration recorded in the evidence file; mirror: every function in the module that calls `lookupGit` shares the change, including `refTracksRunState`, `confinementRoots`, `isLocalBranch` and `committedReads` (`export function confinementRoots(checkout: unknown)`), and their importers `kernel/src/sessions/run-confinement.ts`, `kernel/src/sessions/manager.ts`, `kernel/src/automate/launch.ts`; fired by: the run-session gate on every Bash/file tool call; pinned by: `kernel/test/run-confinement.test.ts` (`confinementRoots(co)`) and the 25c gate replay in `kernel/test/automate-launch.test.ts` (through the session gate), plus `kernel/test/automate-declared-checks.test.ts` and `kernel/test/phase-8-26a-comment-probe.test.ts`, which import from this module and must stay green.

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `kernel/test/run-confinement.test.ts` — the new AC5 test (conditional: only when `kernel/src/loomwright/run-state-checkout.ts` changes) | revert the one AC2-named fix line in `kernel/src/loomwright/run-state-checkout.ts` to its base-commit text; the new test must turn red (applied by the reviewer, not machine-applicable until the line is known) |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Reproduce, name the cause, fix and prove the two load-only kernel test failures | all | 4 modify (only those AC2 implicates), 1 create | `skills/unit-testing/SKILL.md` | LAUNCHABLE |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| kernel tests | `kernel/test/run-confinement.test.ts` (810 — the failing test lives here; the fix edits that test in place, no new responsibility) | — | MEDIUM (only if AC1 reproduces it) |
| kernel tests | `kernel/test/automate-launch.test.ts` (1539 — the failing test lives here; the fix edits that test in place, no new responsibility) | — | MEDIUM (only if AC1 reproduces it) |
| kernel config | `kernel/vitest.config.ts` (2 — only if AC2 names a config-level cause) | — | LOW |
| kernel source (conditional, AC5) | `kernel/src/loomwright/run-state-checkout.ts` (562 — only if AC2 names it; the fix edits the existing git-lookup path in place, the module's single authority for its git calls) | — | LOW |
| evidence | — | `docs/evidence/kernel-load-flakes.md` | HIGH |

> **Validator-owned surfaces:** `bash scripts/check-docs.sh` scans every `docs/**/*.md` for relative links that must resolve, so any relative link in the new `docs/evidence/kernel-load-flakes.md` must point at an existing file.

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "docs/evidence/kernel-load-flakes.md"}
requires: []
lanes:
  - "docs/evidence/kernel-load-flakes.md"
  - "kernel/test/run-confinement.test.ts"
  - "kernel/test/automate-launch.test.ts"
  - "kernel/vitest.config.ts"
  - "kernel/src/loomwright/run-state-checkout.ts"
external_requires:
  - "yes(1) for CPU load during the repeated runs"
  - "git CLI (the tests run real git subprocesses)"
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
| `kernel/test/run-confinement.test.ts:465` | yes | HOLDS | `it("drops a worktree git flags prunable: a forged \`.git/worktrees/<x>\` entry is no root (review iteration 1)", () => {` | tip 11 minutes ago, fetched <1h |
| `kernel/test/automate-launch.test.ts:1227` | yes | HOLDS | `it("25c (AC7): each observed denial, replayed through the real policy and gate, is admitted; …", async () => {` | tip 11 minutes ago, fetched <1h |
| `kernel/test/run-confinement.test.ts:353` | yes | HOLDS | `tmp = realpathSync(mkdtempSync(join(tmpdir(), "studio-run-confinement-")));` | tip 11 minutes ago, fetched <1h |
| `kernel/test/automate-launch.test.ts:86` | yes | HOLDS | `tmp = mkdtempSync(join(tmpdir(), "studio-automate-launch-"));` | tip 11 minutes ago, fetched <1h |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| Prior churn (postmortem ledger): both test files had prior review churn (automate-launch 7 entries, run-confinement 2), recurring classes `self_heal_churn` and `drain_churn`, with a `self_heal_miss` in prior rounds | HIGH | Keep the diff narrow to the named cause; Phase 4.5 should check every base assertion of the two tests is still present (AC3) rather than trusting a green run. |
| Feasibility (Phase 2.5): a test may not reproduce in 20 loaded runs | MEDIUM | AC1's branch: record it as not reproduced with its run count and leave that test unchanged. Scale the load (for example 2x the CPU count of `yes` processes) and record it. |
| Feasibility (Phase 2.5): the cause may be in kernel source (the `runGit` `timeout: 10_000` / `confinementRepo` fail-closed path in `kernel/src/loomwright/run-state-checkout.ts`), which is outside the requirement's Touches | MEDIUM | AC5: `kernel/src/loomwright/run-state-checkout.ts` is a conditional lane, changed only when AC2 names it, keeping the fail-closed contract, with its own new test and a Pin mutations row. Phase 6 records the Touches widening for that one path. A test-side cause (for example the test's own git work exceeding vitest's default per-test timeout) needs no source change. |
| The fix is a disguised blanket timeout (a large per-test timeout with no measurement) | MEDIUM | AC3: any per-test timeout is sized from the measured loaded duration recorded in the evidence file. |
| Loaded runs on macOS differ from CI (`ubuntu-latest`) | LOW | Record the machine, CPU count, Node and vitest versions in the evidence file, as `docs/evidence/discard-attempt-focus-flake.md` does. |
| The 25c test contains recorded absolute home paths; copying them into the evidence file or brief trail trips the home-path scrub | LOW | Quote failing output with home paths rewritten to `/Users/<name>/`. |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-29-fix-kernel-load-flakes.md
```

## Outcome
- **Status:** completed_with_escalation
- **Completed:** 2026-11-29T03:55:34Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/331
- **Branch:** feature/fix-kernel-load-flakes
- **Files changed:** 2
- **Heal loop ran:** true
- **Heal decision:** ESCALATED
- **Heal iterations:** 0
- **Heal reason:** needs_human
- **Heal remaining issues:** 1
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** Forged-entry flake reproduced (2/20 loaded base runs, sibling :480 6/20). Cause: git commit's detached `git maintenance run --auto` worktree-prune deletes the forged .git/worktrees entry. Fixed with maintenance.auto=false in run-confinement beforeEach (both tests 20/20 green loaded). 25c not reproduced in 40 loaded runs, left unchanged. Escalated: AC4 (every loaded full-suite run passes) is not met because out-of-lane tests (loomwright-conformance.test.ts:857 timeout, automate-launch.test.ts:1361) fail under load, so the owner must make the scope decision.

## Not verified
- **CI ubuntu-latest kernel suite** — only local macOS runs were made (subtask 1)
- **25c (AC7) wa-f failure** — no recorded output exists and it did not reproduce in 40 loaded runs (subtask 1)
