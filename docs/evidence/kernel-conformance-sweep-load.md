# Evidence: the conformance de-admission sweep repeated its policy-independent work in each of its 308 calls; it now does that work once and passes under full-suite load

The test is `kernel/test/loomwright-conformance.test.ts`: "de-admitting any element a kind's entries rely on fails the conformance check" (the sweep, at base line 857). It timed out at vitest's 5000 ms default in all 52 loaded full-suite runs in [kernel-load-flakes.md](kernel-load-flakes.md) (20 + 20 in round 1, 12 in round 2), and once unloaded. CI on `ubuntu-latest` was green.

This file records the measurement at base, where the time goes, the fix, and the loaded runs after it.

| | Base `48be488d` | After the fix |
|---|---|---|
| Sweep alone, unloaded (10 runs) | 1260 to 1403 ms | 507 to 547 ms |
| Sweep alone, 24-process load (10 runs) | 3635 to 4137 ms | 1563 to 2338 ms |
| Sweep in a loaded full `npm test` (10 runs) | 5188 to 7136 ms, **timed out 10 / 10** | 2729 to 3285 ms, **passed 10 / 10**, and the suite was green in all 10 |

## Machine

All runs were on 2026-11-29 on one machine: an Apple M4 Pro with 12 logical CPUs (`sysctl -n hw.ncpu`; 8 performance and 4 efficiency cores) and 24 GiB of memory, macOS 26.6.2 (Darwin 25.6.0), Node v24.11.1, vitest 5.0.3 (`npx vitest --version`). Dependencies came from `npm ci` in `kernel/`. CI runs on `ubuntu-latest`. The local load simulates contention; it is not CI.

## Measurement at base (AC1)

Base: `48be488d`, with no change to any file.

Load: 24 `yes > /dev/null` processes (twice the CPU count), started before each loop and killed by PID after it. After every loop, `kill -0` on each recorded PID found none alive, and `ps aux | grep -c "[y]es$"` printed 0.

```sh
pids=(); for i in $(seq 1 24); do yes > /dev/null & pids+=($!); done   # loaded loops only
cd kernel
for i in $(seq 1 10); do
  # the sweep alone:
  npx vitest run test/loomwright-conformance.test.ts -t "de-admitting any element" \
    --reporter=default --reporter=json --outputFile.json=run-$i.json > run-$i.txt 2>&1
  # or the full suite:
  npm test -- --reporter=default --reporter=json --outputFile.json=run-$i.json > run-$i.txt 2>&1
done
for p in "${pids[@]}"; do kill "$p"; done
```

The sweep's duration is the `duration` of its entry in the JSON report. The sweep is synchronous (it has no `await`), so vitest can only fail it after it returns. A timed-out run's duration is therefore the sweep's whole run time; the values vary above 5000 ms instead of stopping there.

| Run | Alone, unloaded | Alone, loaded | Loaded full suite: sweep | Loaded full suite: other failing tests |
|---|---|---|---|---|
| 1 | 1403 ms | 3838 ms | 7136 ms, timed out | `integrations-mcp-oauth.test.ts` "once the sign-in is being stored a cancel no longer ends the window, and the connect completes" (`expected false to be true`) |
| 2 | 1325 ms | 3845 ms | 6215 ms, timed out | none |
| 3 | 1280 ms | 3996 ms | 6516 ms, timed out | none |
| 4 | 1283 ms | 3635 ms | 6553 ms, timed out | none |
| 5 | 1287 ms | 4137 ms | 6404 ms, timed out | none |
| 6 | 1260 ms | 3760 ms | 7007 ms, timed out | none |
| 7 | 1288 ms | 3902 ms | 5188 ms, timed out | none |
| 8 | 1292 ms | 3920 ms | 5855 ms, timed out | none |
| 9 | 1267 ms | 4044 ms | 6377 ms, timed out | none |
| 10 | 1271 ms | 3875 ms | 6894 ms, timed out | `cli.test.ts` "a timeout says the session may or may not be abandoned; the daemon then skips the abandon the CLI gave up on" (`Test timed out in 5000ms.`) |

Medians: 1285 ms alone and unloaded, 3889 ms alone under load, 6460 ms in a loaded full suite. Every loaded full run exited 1. Each took 73 to 114 s of wall time.

**The sweep makes 308 `conformanceFailures` calls.** For each of the 4 kinds it makes 1 baseline call, then 1 call per element of the kind's policy, with that element removed:

| Kind | Entries | Scripts | Bash prefixes | Tools | Calls | Time per call (unloaded) |
|---|---|---|---|---|---|---|
| `backlog` | 1527 | 43 | 44 | 11 | 99 | 9.15 ms |
| `review_pr` | 220 | 15 | 44 | 11 | 71 | 1.37 ms |
| `merge_parked` | 294 | 13 | 44 | 11 | 69 | 1.93 ms |
| `merge_parked_trusted` | 294 | 13 | 44 | 11 | 69 | 1.85 ms |
| all | | | | | **308** | **4.10 ms** (1264 ms in calls; sweep 1268 ms) |

Per-call times come from the uninstrumented probe below: a wrapper that times each `conformanceFailures` call and nothing else.

## Where the time goes (AC2)

**Method.** A temporary copy of the test file wrapped each helper in an inclusive timer and call counter. It was deleted after use and is not committed. The wrapped helpers were `decide`, `decideToolUse`, `bashCommandFor`, `rowMatches`, `calledScript`, `shellParts`, `literalCommand`, `fillPlaceholders` and `admittedPolicy`. The timers ran only inside the sweep, and a recursive call was counted but not timed twice. The copy also recorded each step's `base.n - allowed.n`, its failure count and a sha256 of its failure lines (below). The timers add overhead: the instrumented sweep took 1563 ms, against 1268 ms for the same copy without them.

| Work (base) | Depends on the removed element? | Calls | Inclusive time |
|---|---|---|---|
| `decide` | yes, through `decideToolUse` | 219,906 | 804 ms |
| of which `decideToolUse(policy, …)` | **yes**: the decision under the call's policy | 210,765 | 581 ms |
| of which `bashCommandFor(entry.text, root, scripts)` | **no** | 137,308 | 202 ms |
| `rowMatches` (with its `calledScript` and `new RegExp`) | **no** (given the entry, kind and deny reason) | 4,282,212 | 369 ms |
| `calledScript` (every caller, mostly `rowMatches`) | **no** | 725,114 | 134 ms |
| `admittedPolicy` → `loomwrightScriptPaths` (a `statSync` and a `realpath` per script) | **yes**: the admitted scripts | 308 | 118 ms |
| `literalCommand` | **no** | 13,387 | 38 ms |
| `shellParts` | **no** | 10,733 | 13 ms |
| `fillPlaceholders` (the test file's own calls) | **no** | 9,523 | 4 ms |

**The cause: each of the 308 calls redid, for every entry, work that no policy changes.** The calls differ only in the policy they pass. The command each entry runs, the literal parts of a composed entry, and the rows an (entry, kind, deny reason) matches are the same in every call. At base these took about 630 ms of the 1558 ms spent in calls, about 40 %. The calls also repeated identical decisions: inside one call, entries with the same type and text were each decided again under the same policy (part 2 of the fix). These are the lines, at base:

```ts
// decide, line 272: every Bash entry's command is rebuilt in every call
      return decideToolUse(policy, "Bash", { command: bashCommandFor(entry.text, root, scripts) });
// conformanceFailures' check, line 478: every denial is matched against all 73 rows, in every call
    const hits = rows.filter((r) => rowMatches(r, e, kind, reason, scripts));
// rowMatches, lines 293 and 297: a called-script scan and a regex compile per (row, entry), in every call
  if (m.scripts !== undefined && !m.scripts.includes(calledScript(entry, scripts) ?? "")) return false;
  if (m.text !== undefined && !new RegExp(m.text).test(entry.text)) return false;
// conformanceFailures, lines 497 to 501: every metacharacter-denied entry is re-split, in every call
      for (const part of shellParts(fillPlaceholders(e.text))) {
        const text = literalCommand(part, scripts);
        …
        const p: RawEntry = { ...e, type: calledScript({ ...e, text }, scripts) === undefined ? "command" : "script", text };
// the sweep, line 867: one full conformanceFailures per de-admitted element
          const failures = conformanceFailures(entries, root, scripts, RUN_EXCLUSIONS, undefined, { policies: { [kind]: withoutElement(kind, field, name) }, allowed });
```

`rowMatches` alone ran 4.28 million times: 73 rows for each of about 58,700 denial checks across the 308 calls.

**Why only under load.** The CPU work is the same in every run; load only gives the sweep's worker less of a CPU. Alone and unloaded the sweep takes about 1.3 s. A full suite runs the other test files' workers beside it, and the 24 `yes` processes add more. On 12 logical CPUs, 4 of them efficiency cores, the sweep then ran 4 to 5.6 times slower than alone and unloaded, which put it past 5000 ms every time. "Slow machine" is not the cause. The test spent about 40 % of its CPU time recomputing values that did not change between its calls.

**What stays.** `decideToolUse` and `admittedPolicy` read the policy, so they are the checks themselves. Both stay once per call.

## The fix (AC3)

The change is in `kernel/test/loomwright-conformance.test.ts` only, in two parts.

**1. A memo across calls for the policy-independent work.** The new `ConformanceMemo` (`conformanceMemo(root, scripts, rows)`) holds three values. `commands` is each entry text's `bashCommandFor`. `parts` is, per entry, the deduplicated literal parts `shellParts` → `literalCommand` → `calledScript` produce. `hits` is, per entry, kind and deny reason, the rows `rowMatches` admits. `conformanceFailures` takes it through a new optional `ConformanceOptions.memo`. With no memo (every caller except the sweep) it makes a fresh one for that call, so `staleExclusions`, the driver-row tests and every other caller compute the same values as before, in the same call. It refuses a memo made for a different `root`, script set or row set, and it never stores a decision. The sweep makes one memo and passes it to its 304 de-admission calls. Its baseline assertion, `expect(conformanceFailures(entries, root, scripts, RUN_EXCLUSIONS, undefined, { allowed: base })).toEqual([]);`, is unchanged and runs without the memo, as a fresh-memo cross-check of `base.n`.

**2. Within one call, an identical decision is made once.** Inside one `conformanceFailures` call the policy for a kind is fixed, and `decide` reads only an entry's type and text. Its `decideToolUse` is pure: `policy.ts`, `run-confinement.ts` and `shell-words.ts` make no file-system call, and the only file-system code in `loomwright-scripts.ts` is `loomwrightScriptPaths`, which `admittedPolicy` calls, not `decideToolUse`. So entries with the same type and text get the same decision; only 607 of `backlog`'s 1527 entries have a distinct type and text. The call keeps a local map, by kind, then type and text. The map is created inside the call and dropped when it returns. It is never put in the memo, so a decision can never be reused under another policy.

Part 1 alone brought the sweep from 1268 ms to 682 ms unloaded, as timed in one run of the uninstrumented probe copy (its `sweepMs`; the same probe gave the 1268 ms at base). Under load it passed all 10 loaded full runs, at 3410 to 4927 ms. Run 6 took 4927 ms, 73 ms under the limit, which is too close to count as fixed. Part 2 brought that probe copy to 554 ms, a further 128 ms; run as the committed test, the final code's sweep took 507 to 547 ms over the 10 unloaded runs in the table at the top. The runs below are of that final code. On the final code the instrumented probe counted `decideToolUse` 90,203 calls (338 ms), `rowMatches` 210,606 (23 ms), `bashCommandFor` 1,534 (6 ms) and `admittedPolicy` 308 (118 ms). Uninstrumented, a call takes 1.78 ms on average, against 4.10 ms at base.

The work left is the checks themselves: one decision per distinct entry per call under that call's policy, plus `admittedPolicy` per call. Shrinking it further would mean checking less.

What did not change:

- The sweep still iterates every kind in `KINDS`, every field in `FIELDS` and every name in `POLICIES[kind][field]`. It keeps both `expect(...)`s and the `hidden` message. The one-row rule `if (hits.length === 1) return;` is unchanged.
- There is no `retry`, no `.skip`, no vitest retry setting, no per-test timeout and no suite timeout. `kernel/vitest.config.ts` is unchanged.
- `ConformanceOptions` keeps `policies`, `allowed` and `onAllowed` as they were; `memo` is new and optional.
- Fixture mode is unchanged: `root` is still the temp dir `beforeAll` builds.

**Same checks: each step's counts are identical before and after.** Each of the 304 (kind, field, name) steps recorded `base.n`, `base.n - allowed.n`, `failures.length` and a sha256 of the failure lines, at base and on the final code. The two lists are identical: each list's sha256 is `d2b9d36a3b6aadb4d87c0918be5f4286ec16fdb2fc72d340243ddcbb6aa0333d`. Of the 304 steps, 169 de-admit an element some entry relies on (`base.n - allowed.n` > 0). Each of those 169 still has at least one failure, which is what keeps `hidden` empty. The listing, `name=<base.n - allowed.n>/<failures>`, before and after alike:

```
backlog (base.n = 1149) loomwrightScripts: automate-dismissed.sh=7/7 automate-helpers.sh=48/42 automate-next-step.sh=18/18 classify-risk.sh=10/10 fix-floor.sh=9/9 guard-lane-wait-armed.sh=0/0 lane-policy.sh=5/5 meta-sync.sh=4/4 progress-line-match.sh=1/1 read-token-ledger.sh=9/9 resolve-base-branch.sh=14/14 review-heal-next-step.sh=4/4 rules-gate-verdict.sh=9/9 run-lock.sh=29/29 supervisor-next-step.sh=12/12 launch-pad-phase.sh=23/23 gate-auto.sh=12/12 phase45-ci-read.sh=0/0 reconcile-jobs.sh=5/5 automate-lanes.sh=2/2 build-state.sh=18/18 emit-progress-event.sh=16/16 check-children-settled.sh=4/4 guard-finalize-publish.sh=6/6 reconcile-resume-state.sh=4/4 heal-review-scope.sh=10/10 checkpoint.sh=3/3 worktree-audit.sh=2/2 worktree-salvage.sh=7/7 release-refold.sh=6/6 verify-provides.sh=18/18 exec-acceptance-hash.sh=4/4 module-shape-facts.sh=2/2 read-lessons.sh=2/2 read-orientation.sh=2/2 read-postmortem.sh=2/2 read-project-memory.sh=4/4 read-rules.sh=11/11 read-system-contract.sh=5/5 twin-graph.sh=3/3 build-repo-map.sh=2/2 build-context-digest.sh=0/0 build-insights.sh=9/9
backlog (base.n = 1149) allowedBashPrefixes: git status=8/8 git diff=11/11 git log=14/14 git show=4/4 git add=4/4 git commit=7/7 git checkout=13/13 git switch=0/0 git branch=18/20 git fetch=10/10 git push=8/8 git rev-parse=11/11 git worktree=21/21 git stash=0/0 git merge-base=1/1 git ls-files=1/1 git ls-tree=2/2 git ls-remote=0/0 git remote -v=0/0 git merge=7/7 git rm=0/0 git mv=0/0 gh pr=61/61 gh issue=0/0 gh api=3/3 gh repo view=1/1 gh auth status=3/3 gh run view=0/0 ls=9/9 cat=1/1 pwd=0/0 date=4/4 mkdir=12/12 test=9/9 wc=3/3 head=0/0 tail=0/0 grep=11/9 sleep=0/0 jq=2/2 od=0/0 rm=0/0 mv=0/1 chmod=0/0
backlog (base.n = 1149) allowedTools: Skill=325/325 Read=37/37 Write=18/18 Edit=17/17 Glob=16/16 Grep=14/14 Bash=17/17 Agent=44/44 AskUserQuestion=28/28 TaskOutput=13/13 Monitor=0/0
review_pr (base.n = 165) loomwrightScripts: automate-helpers.sh=2/2 ci-run-probe.sh=4/4 classify-bot-review.sh=4/4 drain-gh-read.sh=3/3 drain-rounds.sh=6/6 drain-subfloor-decision.sh=3/3 fix-floor.sh=3/3 guard-arm.sh=1/1 notify-desktop.sh=2/2 pr-postmortem-gather.sh=2/2 review-heal-next-step.sh=4/4 rules-gate-verdict.sh=3/3 wait-for-checks.sh=7/7 wrap-external-text.sh=2/2 release-refold.sh=2/2
review_pr (base.n = 165) allowedBashPrefixes: git status=3/3 git diff=4/4 git log=1/1 git show=0/0 git add=0/0 git commit=1/1 git checkout=3/3 git switch=0/0 git branch=0/0 git fetch=2/2 git push=4/4 git rev-parse=0/0 git worktree=0/0 git stash=0/0 git merge-base=0/0 git ls-files=0/0 git ls-tree=0/0 git ls-remote=0/0 git remote -v=0/0 git merge=0/0 git rm=0/0 git mv=0/0 gh pr=11/11 gh issue=0/0 gh api=2/2 gh repo view=0/0 gh auth status=0/0 gh run view=0/0 ls=0/0 cat=0/0 pwd=0/0 date=0/0 mkdir=3/3 test=1/1 wc=0/0 head=0/0 tail=0/0 grep=0/0 sleep=0/0 jq=0/0 od=0/0 rm=0/0 mv=0/0 chmod=0/0
review_pr (base.n = 165) allowedTools: Skill=46/46 Read=3/3 Write=4/4 Edit=4/4 Glob=3/3 Grep=2/2 Bash=3/3 Agent=16/16 AskUserQuestion=0/0 TaskOutput=1/1 Monitor=0/0
merge_parked (base.n = 227) loomwrightScripts: automate-dismissed.sh=6/6 automate-helpers.sh=29/25 automate-next-step.sh=9/9 classify-risk.sh=7/7 fix-floor.sh=1/1 guard-lane-wait-armed.sh=0/0 lane-policy.sh=4/4 meta-sync.sh=0/0 progress-line-match.sh=0/0 read-token-ledger.sh=4/4 resolve-base-branch.sh=3/3 rules-gate-verdict.sh=5/5 run-lock.sh=11/11
merge_parked (base.n = 227) allowedBashPrefixes: git status=1/1 git diff=0/0 git log=1/1 git show=0/0 git add=0/0 git commit=0/0 git checkout=3/3 git switch=0/0 git branch=3/3 git fetch=0/0 git push=0/0 git rev-parse=2/2 git worktree=2/2 git stash=0/0 git merge-base=0/0 git ls-files=0/0 git ls-tree=0/0 git ls-remote=0/0 git remote -v=0/0 git merge=0/0 git rm=0/0 git mv=0/0 gh pr=27/27 gh issue=0/0 gh api=1/1 gh repo view=0/0 gh auth status=0/0 gh run view=0/0 ls=0/0 cat=0/0 pwd=0/0 date=0/0 mkdir=2/2 test=0/0 wc=0/0 head=0/0 tail=0/0 grep=2/1 sleep=0/0 jq=1/1 od=0/0 rm=0/0 mv=0/0 chmod=0/0
merge_parked (base.n = 227) allowedTools: Skill=92/92 Read=2/2 Write=1/1 Edit=1/1 Glob=0/0 Grep=0/0 Bash=1/1 Agent=3/3 AskUserQuestion=3/3 TaskOutput=0/0 Monitor=0/0
merge_parked_trusted (base.n = 227) loomwrightScripts: automate-dismissed.sh=6/6 automate-helpers.sh=29/25 automate-next-step.sh=9/9 classify-risk.sh=7/7 fix-floor.sh=1/1 guard-lane-wait-armed.sh=0/0 lane-policy.sh=4/4 meta-sync.sh=0/0 progress-line-match.sh=0/0 read-token-ledger.sh=4/4 resolve-base-branch.sh=3/3 rules-gate-verdict.sh=5/5 run-lock.sh=11/11
merge_parked_trusted (base.n = 227) allowedBashPrefixes: git status=1/1 git diff=0/0 git log=1/1 git show=0/0 git add=0/0 git commit=0/0 git checkout=3/3 git switch=0/0 git branch=3/3 git fetch=0/0 git push=0/0 git rev-parse=2/2 git worktree=2/2 git stash=0/0 git merge-base=0/0 git ls-files=0/0 git ls-tree=0/0 git ls-remote=0/0 git remote -v=0/0 git merge=0/0 git rm=0/0 git mv=0/0 gh pr=27/27 gh issue=0/0 gh api=1/1 gh repo view=0/0 gh auth status=0/0 gh run view=0/0 ls=0/0 cat=0/0 pwd=0/0 date=0/0 mkdir=2/2 test=0/0 wc=0/0 head=0/0 tail=0/0 grep=2/1 sleep=0/0 jq=1/1 od=0/0 rm=0/0 mv=0/0 chmod=0/0
merge_parked_trusted (base.n = 227) allowedTools: Skill=92/92 Read=2/2 Write=1/1 Edit=1/1 Glob=0/0 Grep=0/0 Bash=1/1 Agent=3/3 AskUserQuestion=3/3 TaskOutput=0/0 Monitor=0/0
```

**The sweep still catches a hidden de-admission (pin mutation).** I flipped the one-row rule in `check`, `if (hits.length === 1) return;`, to `if (hits.length >= 0) return;`, so that every denial counts as absorbed. On the final code the sweep then failed with `AssertionError: expected [ …(169) ] to deeply equal []`: one `hidden` line for each of the 169 steps above, for example "backlog: without loomwrightScripts \`automate-helpers.sh\`, 48 admitted decision(s) become denials every one of which a row absorbs". The same mutation on the part-1-only code gave the same 169. I reverted the mutation and checked the file was byte-identical to the fixed copy.

**A memo changes no result, and a new test checks each memo key.** A new test in the same `describe`, "a shared memo gives every call a fresh call's results, across a de-admission, and is refused for other inputs", runs `conformanceFailures` over the `backlog` fixture entries. Those entries also carry the `resume` kind, so each one is decided under two kinds. It compares the failures, the `used` row set, `allowed.n` and every `onAllowed` call across these runs: a fresh memo; a shared memo; that shared memo for a call de-admitting `gh pr` (backlog) and `automate-helpers.sh` (resume); the shared memo again; then the shared memo for three backlog de-admissions, `git branch`, `mv` (both Bash prefixes) and `automate-next-step.sh` (a script), and the shared memo once more. Each de-admission's results must equal a fresh call's under the same policy. It also checks that the memo is refused for another script set, root or row set. Review iteration 1 added the three backlog de-admissions: the first version took 73 ms alone (299 to 496 ms in the loaded runs below, which ran that version), and the current one takes 172 to 174 ms unloaded (3 runs). An earlier, temporary version ran over every fixture entry with `HOME` set to a `mktemp -d` dir, with the same result.

Why the test is needed: the sweep alone does not catch the failure the brief warns about, a decision reused under another policy. I moved the per-call decision map into the shared memo (`const decisions = ((memo as any).__d ??= new Map()) …`). The sweep then still **passed**: every de-admission call got the base decisions back, so `allowed.n` never fell below `base.n` and nothing reached `hidden`. The new test failed on the same mutation. I reverted the mutation and checked the file was byte-identical to the fixed copy.

**Each memo key, mutated (review iteration 1).** The first version of the memo test compared one de-admission, and in it no denied entry changed its deny reason, so it could not catch a `hits` memo keyed without the reason: with the key changed to `${kind}`, the memo test and the sweep both passed, while 2 of the 304 sweep steps (backlog without `git branch`, and without `mv`) differed from a fresh call. Each mutation below was made in a temporary edit of the test file, run against the memo test and the sweep, and reverted; the file was then byte-identical to the committed copy (`cmp`).

| Mutation | Memo test | Sweep |
|---|---|---|
| `hits` key without the deny reason (`${kind}`) | fails | passes |
| `hits` key without the kind (`${reason}`) | fails | passes |
| `commands` key without the text (one key for every text) | fails | fails |
| the refusal check without `root` | fails | passes |
| the refusal check without the script set | fails | passes |
| the refusal check without the row set | fails | passes |
| the per-call decision map kept in the memo (above) | fails | passes |

Before the three backlog de-admissions were added, the first two rows passed the memo test. `git branch` and `mv` move a still-denied entry to another deny reason; `automate-next-step.sh` makes an entry that carries a second kind newly denied under backlog for a reason the other kind already had, which is what a key without the kind confuses (a probe over all fixture entries found that same mutation diverging from a fresh call in 16 of 402 single-element de-admissions, all of them backlog or resume scripts).

The `parts` and `hits` memos are keyed by the entry object. Keying either by the entry's text alone (dropping file, line, type and kinds) changes no result on this fixture: in a probe of all fixture entries, every one of 402 single-element de-admissions across the five kinds gave the same failures, `used` rows and `allowed.n` with a shared memo as with a fresh one, and a whole-fixture call equals the same entries checked one per call. So no equality test over the real fixture can catch that mutation; today no row matches one entry and not another entry with the same text, kind and deny reason, and a future row that does would need a test of its own.

## Proof under load (AC4)

The final code, the same 24-process load and the same commands as AC1, run 10 times in a row:

| Run | Sweep | Full suite | Failing tests |
|---|---|---|---|
| 1 | 2878 ms, passed | green (5663 passed, 0 failed) | none |
| 2 | 2918 ms, passed | green | none |
| 3 | 3186 ms, passed | green | none |
| 4 | 2887 ms, passed | green | none |
| 5 | 2729 ms, passed | green | none |
| 6 | 3197 ms, passed | green | none |
| 7 | 3149 ms, passed | green | none |
| 8 | 2887 ms, passed | green | none |
| 9 | 3285 ms, passed | green | none |
| 10 | 2813 ms, passed | green | none |

**The sweep passed in 10 / 10 loaded full-suite runs** (median 2903 ms, slowest 3285 ms, 66 % of the 5000 ms default), against 0 / 10 at base. The full suite exited 0 in all 10 runs. Each loaded run took 70 to 75 s. After the loop, no load process was alive.

**An earlier round of 10, before the memo test was added.** The same code without that one test ran the same loop. The sweep passed 10 / 10, at 2851, 3342, 2958, 2874, 3060, 2901, 2813, 2834, 2685 and 2813 ms. The suite was green in 8 runs. Runs 2 and 7 exited 1 on `integrations-mcp-oauth.test.ts` "closes the listener when the window expires, and the outcome says so" (`Error: open refused: window_expired`). That test has its own item (test-health 080100) and is not changed here.

Unloaded, the full suite on the final code was green, 5663 passed and 0 failed, with the sweep at 1120 ms. An unloaded run before the memo test was also green, with the sweep at 742 ms. `npx tsc -p tsconfig.json --noEmit` was clean, and `bash scripts/check-docs.sh` printed `check-docs: OK`.

## Source files (AC5)

No file under `kernel/src/` changes. The cause is in the test's own loop, which repeated its policy-independent work per call. The code under test (`decideToolUse`, `bashCommandFor`, `loomwrightScriptPaths`) is unchanged and is still called as before: `decideToolUse` once per distinct entry per call, `admittedPolicy` once per kind per call.

## Honest limits

- The load is local contention on one machine, not CI. The slowest loaded pass across both final rounds, 3342 ms, leaves 33 % margin under the 5000 ms default. A machine more than about 1.5 times slower under load than this one could still time the sweep out. The remaining 507 to 547 ms (unloaded, the table at the top) is the decisions and script admissions themselves.
- The time breakdown is from instrumented runs (1563 ms against 1268 ms uninstrumented). The proportions are what the timers measured, not a sampling profile.
- "`decideToolUse` is pure" rests on reading its call path's imports and file-system calls (above), plus each step's identical failure-line hashes before and after. It is not proven for every branch.
