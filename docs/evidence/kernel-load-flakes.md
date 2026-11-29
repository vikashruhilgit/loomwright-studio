# Evidence: the forged-worktree-entry tests lost their entry to git's own background maintenance; the 25c replay did not fail

Two kernel tests were reported failing in full-suite runs and passing alone (wa-f, PR #321; the first again in PR #327):

- `kernel/test/run-confinement.test.ts`: "drops a worktree git flags prunable: a forged `.git/worktrees/<x>` entry is no root (review iteration 1)" (the forged-entry test)
- `kernel/test/automate-launch.test.ts`: "25c (AC7): each observed denial, replayed through the real policy and gate, is admitted; …" (the 25c replay)

A third test failed the same way in the first round's loaded runs (`automate-launch.test.ts:1361`, "25c review iteration 2"). The owner ruled that this change also fixes it, and guards every test repository against the race. That second round is [Round 2](#round-2-the-same-race-in-automate-launchs-gitcheckout-and-a-run-wide-guard-ac4-as-ruled) below.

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

The first round's fix was in `kernel/test/run-confinement.test.ts` only. Its `beforeEach` turns automatic maintenance off in the test's repository before the first commit, so no git process runs in the background while a test forges an entry:

```ts
  git(co, "config", "maintenance.auto", "false");
```

This removes the race: nothing but the test's own synchronous git calls touches `.git/worktrees/`. The same line also covers the sibling test (`:480`) and every other commit or merge in the file, since they all share this `beforeEach` repository.

- I re-ran the traced file with the fix (unloaded, all 83 tests passed): 86 `git commit` processes, **0** maintenance processes and **0** `worktree prune` processes, against 86, 86 and 1 on base.
- In a scratch repository with `HOME` relocated, repo-level `maintenance.auto false` started no maintenance on `git commit` or `git merge --no-ff`, and a forged entry made right after both survived.

What the first round did not change (Round 2 below changes `automate-launch.test.ts` and `kernel/vitest.config.ts`, as the owner ruled):

- No line of either test body changes, and every `expect(...)` of the forged-entry test stays, including `expect(git(co, "worktree", "list", "--porcelain")).toContain(\`worktree ${victim}\`)`, `expect(confinementRoots(co)).toEqual([co])` and the two `toEqual(DENY)` gate checks.
- No retry, `.skip`, timeout or vitest setting is added, and `kernel/vitest.config.ts` is unchanged.
- No file under `kernel/src/` changes. AC2 names no source line, so `run-state-checkout.ts` keeps its fail-closed `runGit`/`lookupGit` path as it is.
- `kernel/test/automate-launch.test.ts` is unchanged: the 25c replay was not reproduced (AC1).

## After the first round's fix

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

In the first round, `gitCheckout` (also the 25c replay's fixture) was left unchanged, as the requirement's non-goal on other flakes said. The owner then ruled that this change fixes it too. That is Round 2.

## Round 2: the same race in automate-launch's `gitCheckout`, and a run-wide guard (AC4, as ruled)

The owner's ruling on the third row above: remove the race from `gitCheckout` in this change, and make sure it can't come back in any test repository, not just these two files. AC4 now reads: **the forged-entry test, its sibling and `automate-launch.test.ts:1361` are green in every loaded run.** The conformance timeout and the mcp-oauth "window expires" failure stay out of this change. Their counts are below so they can be filed as separate items.

### What changed

| File | Change |
|---|---|
| `kernel/test/setup-git-no-background-maintenance.ts` (new) | A run-wide setup file. Once per test process, it builds a git template directory and exports `GIT_TEMPLATE_DIR` to it. The template is a copy of what a plain `git init` makes on this machine (`hooks/`, `info/exclude`, `description`), plus a `config` holding only `[maintenance] auto = false`. |
| `kernel/vitest.config.ts` | `setupFiles` lists the new file after `setup-no-real-notifier.ts`. |
| `kernel/test/automate-launch.test.ts` | `git("config", "maintenance.auto", "false")` after the identity lines in `gitCheckout` (the fixture of `:1361` and the 25c replay), and in the "review iteration 4" test's own repository. No test body or assertion changes. |
| `kernel/test/run-confinement.test.ts` | Unchanged since round 1. |

No retry, `.skip`, vitest retry setting or longer timeout is added, every assertion stays, and no file under `kernel/src/` changes.

### Why `GIT_TEMPLATE_DIR` and not a `GIT_CONFIG_*` variable

`git init` and `git clone` copy the template into the new `.git`, and that includes its `config` file. I checked this with git 2.55.0 in a scratch directory. With the template exported, `git init`, `git init --bare` and `git clone` each gave a repository whose `git config maintenance.auto` printed `false`, and a `git commit` there traced 0 maintenance processes. A plain `git init` gave neither. Once the line is in a repository's own `.git/config`, every git process run in that repository reads it, whatever environment that process gets.

I didn't use the other ways to set config for the whole test process, because each one can be shown to collide with code or tests here:

- **`GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n`, or `GIT_CONFIG_PARAMETERS`.** `githubSessionEnv` (`kernel/src/sessions/github-session-auth.ts`) sets `GIT_CONFIG_COUNT=2` with keys 0 and 1 for a write-granted session, which would overwrite a process-wide key 0. `isKernelSessionEnvVar` (`kernel/src/sessions/kernel-env.ts`) claims every `GIT_CONFIG_` name as the kernel's own. The session manager's base env defaults to `process.env` (`manager.ts`, `options.baseEnv ?? process.env`). And `sessions-github-session-auth.test.ts` asserts that a draft, dry-run, chat or ungranted session's env has *no* name starting with `GIT_CONFIG_`. A process-wide variable from that family would leak into that env and fail that assertion.
- **`GIT_CONFIG_GLOBAL`.** `writeTargetInGitConfig` (`kernel/src/loomwright/run-state-checkout.ts`) reads it from `process.env` by default and adds it to the paths it refuses, so exporting it changes what the code under test decides. Several tests also set it to `/dev/null` for their children, which would drop the setting there.
- **`GIT_CONFIG_SYSTEM`.** It starts with the same `GIT_CONFIG_` prefix, and the probes' `GIT_CONFIG_NOSYSTEM=1` would ignore it.

No file in `kernel/src/` or `kernel/test/` reads `GIT_TEMPLATE_DIR` (grep: no match before this change). The phase-8 probe asserts the exact `GIT_*` names of `probeEnv`, which is built from an allow-list and never inherits it. The setup file builds one template per test process, each under its own `mkdtemp` directory, so parallel workers never share or race on it. It is removed when the process exits. If `git` isn't on `PATH`, the setup leaves the env as it was.

**Honest limits.** The template only takes effect when `git init` or `git clone` creates the `.git/config`. Two kinds of repository are not covered:

1. **A repository a child creates with an env built from an allow-list**, since no `GIT_TEMPLATE_DIR` reaches it.
2. **A `git init` over a `.git/config` that a fixture already wrote by hand.** git re-initialises the repository and keeps that file. This is the case for `:1361`. `automate-launch.test.ts`'s rig makes each workspace with `makeCheckout` (`kernel/test/fixtures/loomwright-run-files/harness.ts`), which writes `.git/config` with an `origin` remote. `gitCheckout`'s `git init` then re-initialises it, so the template's config never lands. I found this from a trace: the first traced suite run with the setup file still showed 3 maintenance processes, all in the "review iteration 4" test's `ws-mason`, whose `.git/config` printed with no `[maintenance]` section after its `git init`.

So the two lines in `automate-launch.test.ts` are **load-bearing, not belt-and-braces**: the run-wide setup doesn't reach those repositories. The round-1 line in `run-confinement.test.ts` is **belt-and-braces**: its `beforeEach` runs a fresh `git init` on a new `mkdtemp` directory, which the template covers. It stays so the file is safe when run under another config.

### The whole suite, traced (GIT_TRACE2)

Two unloaded full runs with `GIT_TRACE2_EVENT=<dir>` (one event file per git process that inherits the env), on the final tree. The first used a scratch config with only `setup-no-real-notifier.ts` (so the three explicit lines were still on). The second used the real `kernel/vitest.config.ts`. Both passed: 5661 tests, 23 skipped.

| | Without the setup file | With it (final) |
|---|---|---|
| git processes traced | 3526 | 3527 |
| `git init` | 190 | 354 (164 more: one probe `git init` per test file, made by the setup) |
| `git commit` | 210 | 210 |
| `git maintenance` processes | **163** | **0** |
| `git worktree prune` | 0 | 0 |

Without the setup file, the maintenance processes were in the repositories of `automate-discard.test.ts` (118), `automate-declared-checks.test.ts` (22 + 9), `phase-4-exit-live.test.ts` (4), `phase-4-exit.test.ts` (2) and 8 with no repository recorded. With the setup file there were none, so every repository whose git processes the trace can see is covered. The trace can't see children run with an allow-list env, because `GIT_TRACE2_EVENT` doesn't reach them either. Those are listed under "not covered" below.

### Every git fixture in `kernel/test` (the 31 files that match `"init"`, `"commit"`, `"clone"`, `git init` or `git commit`)

**Covered by the run-wide template** (a fresh `git init` or `clone` whose env inherits `process.env`; 0 maintenance in the final trace):

- `automate-declared-checks.test.ts`
- `automate-discard.test.ts`
- `automate-resume.test.ts` (`git init` only)
- `required-checks.test.ts` (`git init` only; it writes `.git/info/exclude`, which the copied template keeps)
- `console-workspaces.test.ts` (`init` and `remote add`; its `GIT_CONFIG_GLOBAL=/dev/null` doesn't affect the template)
- `phase-4-exit.test.ts`
- `phase-4-exit-live.test.ts`
- `run-confinement.test.ts` (it also keeps its own line)

**Covered by an explicit line:** `automate-launch.test.ts` (`gitCheckout` and "review iteration 4" re-initialise a `makeCheckout` config).

**Not covered, and outside this requirement's Touches. Left for a follow-up, not changed:**

- `phase-8-walk-order-probe.test.ts` and `phase-8-triage-fix-probe.test.ts`: their repositories are made by children given `probeEnv` (`kernel/test/fixtures/loomwright-probe.ts`), an allow-list. Both ran here (the install is present). Neither forges a `.git/worktrees` entry. A fix would need care: the walk-order probe asserts `probeEnv`'s exact `GIT_*` names.
- `loomwright-past-the-rail-probe.test.ts`: its sandbox repositories get its own `probeEnv` (`ENV_KEEP` allow-list). They are made only in the `STUDIO_LIVE=1` describe block.
- `phase-8-26a-comment-probe.test.ts`: it clones a real GitHub repository with `daemonEnv()`, under `STUDIO_LIVE=1` only.
- `kernel/test/fixtures/loomwright-run-files/harness.ts` `makeCheckout`: a later `git init` over its hand-written `.git/config` gets no template config. Only `automate-launch.test.ts` commits in such a checkout today, and it sets the line itself. Adding `[maintenance]\n\tauto = false` to that hand-written config would close the gap for any future caller.

**Fixed in this PR after review:** `docs/architecture/notifications.md` said `kernel/vitest.config.ts` "runs one setup file". It now names both, in order.

**No git repository at all** (the match is a word in a string, a stream-JSON `subtype: "init"`, a bash prefix or an argument list): `agents-charter-needs`, `agents-charter-readiness`, `brain-studio-tools`, `budget-admission`, `console-foundation`, `console-output`, `job-needs`, `loomwright-conformance`, `phase-6-exit-live`, `phase-8-exit-live`, `playbooks-dry-run-needs`, `sessions`, `sessions-policy` and `sessions-process-group` (`.test.ts`), plus `session-fakes.ts`, `fixtures/crash-harness.mjs`, `fixtures/loomwright-18.1.2-instructions.json` and `fixtures/loomwright-probe.ts` (the helper of the probes above).

### Loaded runs after Round 2

Same machine and load as above: 24 `yes > /dev/null` processes started by a bash script before the loop (PIDs 52916 to 52950, recorded) and killed by PID in an `EXIT` trap, so they die even on failure (afterwards, `ps` found none). Then **12 consecutive** loaded full-suite runs, `npm test -- --reporter=default --reporter=json --outputFile.json=run-$i.json`, with per-test status read from each JSON report. Each run took 72 to 76 s. The tree was the final one except for one line added afterwards: `mkdirSync(template)` before the copy in the setup file. That line only matters when `git init` makes no template files to copy. On this machine the template it builds is the same, and the traced unloaded run after it gave the same counts (3527 processes, 354 `init`, 210 `commit`, 0 maintenance).

| Test (base line) | Passed / 12 consecutive loaded runs | Duration |
|---|---|---|
| forged-entry test (`run-confinement.test.ts:465`) | **12 / 12** | 329 to 521 ms |
| its sibling (`run-confinement.test.ts:480`) | **12 / 12** | 328 to 610 ms |
| 25c replay (`automate-launch.test.ts:1227`) | **12 / 12** | 1634 to 2370 ms |
| 25c review iteration 2 (`automate-launch.test.ts:1361`) | **12 / 12** | 1051 to 1479 ms |

**AC4 as ruled is met:** all three named tests, and the 25c replay, passed in every run.

**Out of scope, per-run counts for their follow-ups.** Every loaded run still exits 1, and only for these:

| Test | Failed / 12 | Failure line |
|---|---|---|
| `loomwright-conformance.test.ts:857` "no row hides a de-admitted script, prefix or tool (review iteration 3) > de-admitting any element a kind's entries rely on fails the conformance check" | **12 / 12** (5262 to 7032 ms at failure) | `Error: Test timed out in 5000ms.` at `test/loomwright-conformance.test.ts:857:3` |
| `integrations-mcp-oauth.test.ts` "the loopback listener (AC6) > closes the listener when the window expires, and the outcome says so" | **1 / 12** (run 10) | `Error: open refused: window_expired` at `openOk test/integrations-mcp-oauth.test.ts:91:25` |

No other test failed in any of the 12 runs. Unloaded, the full suite passed (exit 0) in all five of this round's runs (the last one on the final tree), including `loomwright-conformance.test.ts:857`. So its timeout depends on load and isn't constant: it also timed out in one unloaded base run in round 1.

## Validation

Run from `kernel/` unless marked otherwise.

| Command | Result |
|---|---|
| `npm ci` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm test` (unloaded, final tree) | exit 0: 164 files passed, 1 skipped; 5661 tests passed, 23 skipped |
| `npm test` with `GIT_TRACE2_EVENT`, with and without the setup file | 163 maintenance processes without it, **0** with it (table above) |
| `npm test` × 12 consecutive, under the load above | the four tests above green in every run; exit 1 in every run from the conformance timeout only (plus mcp-oauth in run 10) |
| Round 1: `npm test` × 20 under the same load | `run-confinement.test.ts` and the 25c replay green in every run; `:1361` failed in run 1 (fixed in Round 2) |
| `bash scripts/check-docs.sh` (repo root) | exit 0 |
