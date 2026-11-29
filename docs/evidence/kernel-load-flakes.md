# Evidence: the forged-worktree-entry tests lost their entry to git's own background maintenance; the 25c replay did not fail

Two kernel tests were reported failing in full-suite runs and passing alone (wa-f, PR #321; the first again in PR #327):

- `kernel/test/run-confinement.test.ts`: "drops a worktree git flags prunable: a forged `.git/worktrees/<x>` entry is no root (review iteration 1)" (the forged-entry test)
- `kernel/test/automate-launch.test.ts`: "25c (AC7): each observed denial, replayed through the real policy and gate, is admitted; …" (the 25c replay)

This file records the reproduction, the mechanism, the fix and the counts.

All runs below were on 2026-11-29 on one machine: an Apple M4 Pro with 12 logical CPUs (`sysctl -n hw.ncpu`) and 24 GiB of memory, macOS (Darwin 25.6.0), Node v24.11.1, vitest 5.0.3 and git 2.55.0 (Homebrew). The git global config sets nothing about maintenance or gc (only `filter.lfs.*` and `pull.rebase`). CI runs on `ubuntu-latest`. The local load simulates contention; it is not CI.

## Reproduction (AC1)

Base: `48131571`, with no change to any file.

Load: 24 `yes > /dev/null` processes (twice the CPU count), started before the loop and killed by PID after it.

```sh
for i in $(seq 1 24); do yes > /dev/null & done   # the load; each PID killed after the loop
cd kernel
for i in $(seq 1 20); do
  npm test -- --reporter=default --reporter=json --outputFile.json=run-$i.json > run-$i.txt 2>&1
  echo "run $i rc=$?"
done
```

The JSON report gave each test's status and duration per run. Each loaded run took 72 to 87 s.

| Test (base line) | Failed / loaded full-suite runs | Duration when it passed |
|---|---|---|
| forged-entry test (`run-confinement.test.ts:465`) | **2 / 20** (runs 1 and 15) | 277 to 581 ms |
| its sibling, "drops a forged entry naming an EXISTING directory … (review iteration 2)" (`run-confinement.test.ts:480`) | **6 / 20** (runs 1, 7, 9, 13, 14 and 19) | 467 to 791 ms |
| 25c replay (`automate-launch.test.ts:1227`) | **0 / 20**: not reproduced | 1862 to 3104 ms (the default per-test timeout is 5000 ms) |

`run-confinement.test.ts` failed in 7 of the 20 runs. The forged-entry test failed the same way in one unloaded full run before the loop, and once more in 13 loaded runs of `run-confinement.test.ts` alone (the traced run below).

Every failure of either forged-entry test was the same ENOENT on the same statement. Here is the forged-entry test in loaded run 1 (the temp-dir prefix is shortened to `$TMPDIR/`):

```
 FAIL  test/run-confinement.test.ts > checkoutConfinement: the session gate's check (25c) > drops a worktree git flags prunable: a forged `.git/worktrees/<x>` entry is no root (review iteration 1)
Error: ENOENT: no such file or directory, open '$TMPDIR/studio-run-confinement-xVMjkx/co/.git/worktrees/evil/HEAD'
 ❯ test/run-confinement.test.ts:471:5
    469|     mkdirSync(forged, { recursive: true });
    470|     writeFileSync(join(forged, "gitdir"), `${join(victim, ".git")}\n`);
    471|     writeFileSync(join(forged, "HEAD"), `${git(co, "rev-parse", "HEAD"…
       |     ^
    472|     writeFileSync(join(forged, "commondir"), "../..\n");
```

The sibling failed at `run-confinement.test.ts:486:5`, its own copy of the same statement, with the same `ENOENT … /co/.git/worktrees/evil/HEAD`. Neither test ever failed on an assertion or a timeout. The directory the test had just made (line 469) and written into (line 470) was gone by line 471.

The 25c replay passed in all 20 loaded base runs, and in all 20 loaded runs after the fix (below; `automate-launch.test.ts` is unchanged in both sets), which makes **0 failures in 40 loaded full-suite runs**. Its slowest pass took 3104 ms, about 62 % of the 5000 ms default. **The 25c replay is recorded as not reproduced, and it is not changed.** I found no mechanism for its wa-f failure: its checkout gets a real worktree from `git worktree add` and no forged entry. I have no output from the wa-f run, so I can't say what it failed on.

## The mechanism: `git commit` starts a detached `git maintenance run --auto`, and its worktree-prune task deletes the entry the test is forging (AC2)

`beforeEach` makes the test's repository with a commit:

```ts
  git(co, "commit", "-qm", "init");
```

In git 2.55, `git commit` ends by starting `git maintenance run --auto --quiet --detach`. That process forks into the background and returns, so `git commit`, and with it `beforeEach`, finishes while maintenance is still running. Its `--auto` tasks include `worktree-prune`, which runs `git worktree prune --expire 3.months.ago` once it counts a prunable worktree. A `.git/worktrees/evil` whose `gitdir` names a missing `victim/.git` is prunable ("gitdir file points to non-existent location"), and an entry with no `gitdir` yet is prunable too (`git worktree prune -n -v` on a bare `mkdir` of the entry prints `Removing worktrees/evil: gitdir file does not exist`). That is the state the test is in between line 469 and the `commondir` write at line 472. `git(co, "rev-parse", "HEAD")`, run as the argument of line 471, adds a process spawn to that window.

The git manual says the task runs "when the number of prunable worktrees exceeds the value", with a default of 1. Against git 2.55.0 here, one prunable entry was enough to trigger it. I checked that in the probe below and in the trace.

**The trace of a failing run.** `run-confinement.test.ts` was run alone under the same 24-process load with `GIT_TRACE2_EVENT=<dir>` (one event file per git process), stopping at the first failure. Runs 1 to 12 passed; run 13 failed with the ENOENT above at `:471:5` (`studio-run-confinement-sHt7mp`). The git processes in that test's repository, in time order (UTC, 2026-11-29 03:13):

| Time | Process | Event |
|---|---|---|
| 10.353706 | `git -C …/co commit -qm init` (`beforeEach`) | start |
| 10.359153 | the commit | child_start `git maintenance run --auto --quiet --detach` |
| 10.368900 | the maintenance process | exit 0 (the foreground half; the detached half carries on) |
| 10.369765 | the commit | exit 0: `beforeEach` returns, and the test starts forging the entry |
| 10.371871 | the detached maintenance | region_enter `worktree-prune`, child_start `git worktree prune --expire 3.months.ago` |
| 10.379261 to 10.381257 | `git worktree prune` | start, exit 0 |
| 10.396012 | `git -C …/co rev-parse HEAD` (the argument of line 471) | start; the HEAD write after it gets ENOENT |

That whole run (all 83 tests) traced 86 `git commit` processes and 86 detached maintenance processes. One of them ran `worktree prune`, and it was the one in the failing test's repository.

**The same effect outside the suite.** In a `mktemp -d` scratch repository, I made a commit with `-c maintenance.auto=false`, then forged the same entry (`gitdir` naming a missing path, `HEAD`, `commondir`). `git worktree list --porcelain` listed it as `prunable gitdir file points to non-existent location`. A plain `git maintenance run --auto --quiet` then entered the `worktree-prune` region (the only maintenance task it ran) and the entry was deleted. A commit run with `maintenance.auto=false` started no maintenance process.

**Why only under load.** The race is between the detached maintenance getting scheduled and the test finishing its four writes. With CPUs saturated, the background process is more often scheduled into that window. The same race lost once in an unloaded full run.

**What it is not.** It is not the test's timeout: both tests failed in about 200 ms, against the 5000 ms default. It is not `runGit`'s `timeout: 10_000` in `kernel/src/loomwright/run-state-checkout.ts`: the failure is a test-side ENOENT before `confinementRoots` is called, and `confinementRoots` was never `undefined`. It is not state shared between the two test files: the repository is under the test's own `mkdtempSync` root, and the deleter is git's own process, run in that repository.

## The fix (AC3, AC5)

The fix is in `kernel/test/run-confinement.test.ts` only. Its `beforeEach` turns automatic maintenance off in the test's repository before the first commit, so no git process runs in the background while a test forges an entry:

```ts
  git(co, "config", "maintenance.auto", "false");
```

This removes the race: nothing but the test's own synchronous git calls touches `.git/worktrees/`. The same line also covers the sibling test (`:480`) and every other commit or merge in the file, since they all share this `beforeEach` repository.

- I re-ran the traced file with the fix (unloaded, all 83 tests passed): 86 `git commit` processes, **0** maintenance processes and **0** `worktree prune` processes, against 86, 86 and 1 on base.
- In a scratch repository with `HOME` relocated, repo-level `maintenance.auto false` started no maintenance on `git commit` or `git merge --no-ff`, and a forged entry made right after both survived.

What the diff does not change:

- No line of either test body changes, and every `expect(...)` of the forged-entry test stays, including `expect(git(co, "worktree", "list", "--porcelain")).toContain(\`worktree ${victim}\`)`, `expect(confinementRoots(co)).toEqual([co])` and the two `toEqual(DENY)` gate checks.
- No retry, `.skip`, timeout or vitest setting is added, and `kernel/vitest.config.ts` is unchanged.
- No file under `kernel/src/` changes. AC2 names no source line, so `run-state-checkout.ts` keeps its fail-closed `runGit`/`lookupGit` path as it is.
- `kernel/test/automate-launch.test.ts` is unchanged: the 25c replay was not reproduced (AC1).

## After the fix (AC4)

Same load (24 `yes` processes, killed by PID afterwards) and the same 20-run loop as the reproduction, on the fixed tree. Each run took 75 to 99 s.

| Test | Passed / loaded full-suite runs | Duration |
|---|---|---|
| forged-entry test | **20 / 20** | 294 to 703 ms |
| its sibling (review iteration 2) | **20 / 20** | 445 to 880 ms |
| 25c replay (unchanged) | **20 / 20** | 1889 to 2653 ms |

`run-confinement.test.ts` had no failure in any of the 20 runs, against 7 / 20 on base. At the base rate, 20 clean runs by luck would happen with probability 0.65^20 ≈ 0.0002. For the forged-entry test alone (2 / 20 on base) that is 0.9^20 ≈ 0.12, which is weak by itself. The stronger evidence is the trace above: with the fix, no background maintenance process starts, so the deleter does not exist.

**The full suite still exits 1 in every loaded run, for reasons outside this change.** Both tests named here were green in all 20 runs, but these other tests failed:

| Test | Base: failed / 20 | Fixed: failed / 20 | Failure |
|---|---|---|---|
| `loomwright-conformance.test.ts:857` "de-admitting any element a kind's entries rely on fails the conformance check" | 20 | 20 | `Test timed out in 5000ms.` It also timed out in the one unloaded base run. |
| `integrations-mcp-oauth.test.ts` "closes the listener when the window expires, and the outcome says so" | 3 | 0 | `Error: open refused: window_expired` at `:91:25` |
| `automate-launch.test.ts:1361` "25c review iteration 2: a merged `docs -> .git` symlink forges no root, …" | 0 | 1 (run 1) | `ENOENT … /ws-mason/.git/worktrees/evil/HEAD` at `:1391:5` |

The last row has the same signature as the forged-entry failures. That test forges `.git/worktrees/evil` in a checkout made by `gitCheckout`. In a traced run of that test alone, its `git commit -qm init`, `git commit -qm docs` and `git merge -q pr --no-ff -m x` each started a detached `git maintenance run --auto`. That run passed and ran no prune, so I did not trace the failure itself.

`gitCheckout` is also the 25c replay's fixture. The 25c replay was not reproduced, so this change leaves `automate-launch.test.ts` as it is (AC1 and the requirement's non-goal on other flakes). The candidate follow-up fix is the same line in `gitCheckout` (`git("config", "maintenance.auto", "false")` before its commit), left to a separate item.

## Validation

Run on the fixed tree, from `kernel/`:

| Command | Result |
|---|---|
| `npx vitest run test/run-confinement.test.ts` (unloaded) | exit 0: 83 tests passed |
| `npm run typecheck` | exit 0 |
| `npm test` × 20 under the load above | `run-confinement.test.ts` and the 25c replay green in every run; the exit status is 1 in every run from the conformance timeout above |
| `bash scripts/check-docs.sh` (repo root) | exit 0 |
