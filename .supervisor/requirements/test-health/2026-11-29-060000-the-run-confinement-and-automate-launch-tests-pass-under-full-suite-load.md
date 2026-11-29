# The run-confinement "forged worktree entry" and automate-launch "25c" tests pass under full-suite load

## Status: done
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/331

**As** the owner of Loomwright Studio,
**I want** the kernel suite's two load-only failures found at their root and fixed,
**so that** a red full `npm test` always means a real regression and no run has to explain a failure away as "passes alone".

## Why

Two kernel tests fail only when the whole suite runs, and pass when run alone.

| Test | Where | Seen |
|---|---|---|
| "drops a worktree git flags prunable: a forged `.git/worktrees/<x>` entry is no root (review iteration 1)" | `kernel/test/run-confinement.test.ts:465` | Failed in wa-f's full-suite run (run automate-2026-11-28-074140, PR #321); passed alone. Dismissed again as a "pre-existing run-confinement flake" in wa-h's Phase 4.5 round 2 (PR #327, 2026-11-29). |
| "25c (AC7): each observed denial, replayed through the real policy and gate, is admitted; …" | `kernel/test/automate-launch.test.ts:1227` | Failed in the same wa-f full-suite run; passed alone. |

Neither test is proven flaky by a recorded failing output yet: the evidence is two reported failures and the reviewers' notes. Both files make a per-file temp root with `mkdtempSync(join(tmpdir(), "studio-…-"))` (`run-confinement.test.ts:353`, `automate-launch.test.ts:86`), so a temp-dir name clash between the two files is not the obvious cause. The candidates to check, none confirmed:
- a shared path outside the per-file temp root (a fixed name under `tmpdir()`, `$HOME`, the git global config, or a fixed port);
- a `git worktree` or `git` subprocess race under load (index lock, `worktree prune`, a timeout reached when many forks run at once);
- a test timeout shorter than the work takes under load (the `kernel/vitest.config.ts` pool and timeout settings).

## Acceptance Criteria

- [ ] AC1. **Reproduce first.** Each test is shown failing under full-suite load (for example, `npm test` repeated with extra CPU load, as the DiscardAttempt item did with `yes` processes) on the base commit, and the failing output (assertion or timeout, with its line) goes in `docs/evidence/kernel-load-flakes.md` before any fix. A test that cannot be reproduced in at least 20 loaded full-suite runs is recorded as not reproduced, with its run count, and is not changed.
- [ ] AC2. **Root cause named.** For each reproduced test, the evidence file names the mechanism (which shared resource or which timing) and the line that shows it. "Passes alone" is not a cause.
- [ ] AC3. **Fixed at the cause.** The fix removes the shared resource or the race (for example, a path under the test's own temp root, a serialized or awaited git step, or a timeout sized from measured load) without `retry`, `skip`, a vitest retry setting, or a longer blanket timeout across the suite. Every assertion each test makes is kept.
- [ ] AC4. **Proven by repetition.** After the fix, the full kernel suite passes in at least 10 consecutive loaded runs with both tests green each time; the counts and the load used are in the evidence file.
- [ ] AC5. No kernel source under `kernel/src/` changes unless AC2 shows the cause is in it; any such change is named in the PR with its own test.

## Non-goals
- Fixing other flakes not named here (file them separately).
- Changing the vitest pool or worker count for the whole suite, unless AC2 shows that is the cause and AC4 proves it.

## Priority: Medium
**Rationale:** every run that meets these failures has to argue they are unrelated, which hides a real regression on the day one lands in the same files.

## Validation (must pass before merge)
1. **Static:** `cd kernel && npm ci && npm test`, plus the AC1 and AC4 loaded repeat runs, recorded in `docs/evidence/kernel-load-flakes.md`; `bash scripts/check-docs.sh`.

## Depends on
none

## Touches
kernel/test/run-confinement.test.ts
kernel/test/automate-launch.test.ts
kernel/vitest.config.ts
docs/evidence/kernel-load-flakes.md

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-11-29T04:44:01Z
- **Brief:** .supervisor/jobs/done/2026-11-29-fix-kernel-load-flakes.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/331
