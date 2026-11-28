# Evidence: the Discard attempt focus tests failed intermittently; now they wait for the focus the card promises

Three unrelated PRs went red in CI's `Test (app)` step on the focus assertions in `app/src/screens/tasks/DiscardAttempt.test.tsx`'s `describe("Keep it, and the button being off")`. This file records the reproduction, the mechanism, the fix, the counts and the pin mutations.

All local runs below were on 2026-11-29, macOS (Darwin 25.6.0, 12 logical CPUs), Node v24.11.1, after `cd app && npm ci`. The versions involved: React and react-dom 19.3.1, scheduler 0.28.0, `@testing-library/react` 16.3.3, `@testing-library/dom` 10.4.2, vitest 5.0.5 and jsdom 30.1.3. CI runs on `ubuntu-latest`. The local pressure simulates CI's timing; it is not CI.

## The CI failures

Read from each run's failed log (`gh run view <id> --attempt 1 --log-failed`):

| PR | Run, attempt 1 | Failing assertion |
|---|---|---|
| #322 (head `37c844b2`, the PR that added this test) | 46178723952 | `DiscardAttempt.test.tsx:210:23`: `expected 'BODY' to be 'discard-attempt-close'` |
| #323 | 46184755564 | `DiscardAttempt.test.tsx:174:36`: `expected <body><div>…(1)</div></body> to be <button …(5)>…(1)</button>` |
| #324 | 46191215769 | `DiscardAttempt.test.tsx:187:23`: `expected 'BODY' to be 'discard-attempt-cancel'` |

The #322 line is 210 because the file was one line shorter in that PR. In the base file it is line 211, the assertion right after the `discard-attempt-result` wait.

## Reproduction (AC1)

Base: `08c9b15c`, with no change to either file.

Pressure: 24 `yes > /dev/null` processes (twice the CPU count), started before the loop and killed after it.

```sh
for i in $(seq 1 24); do yes > /dev/null & done   # the pressure; killed after the loop
cd app
for i in $(seq 1 20); do npx vitest run src/screens/tasks/DiscardAttempt.test.tsx > run-$i.txt 2>&1; echo "run $i rc=$?"; done
```

Result: **1 failure in 20 runs** (run 15), with the same shape as CI:

```
 FAIL  src/screens/tasks/DiscardAttempt.test.tsx > Keep it, and the button being off > focus is never dropped: each stage change moves it to the control that replaced the pressed one
AssertionError: expected 'BODY' to be 'discard-attempt-close' // Object.is equality
Expected: "discard-attempt-close"
Received: "BODY"
 ❯ src/screens/tasks/DiscardAttempt.test.tsx:211:23
    210|     await waitFor(() => expect(screen.getByTestId("discard-attempt-res…
    211|     expect(focused()).toBe("discard-attempt-close");
```

The AC5 loop below (same pressure) reproduced each of the three CI failure points:

- line 211 (`'BODY'` vs `'discard-attempt-close'`)
- line 187 (`'BODY'` vs `'discard-attempt-cancel'`, on `08c9b15c`)
- line 174 (`<body>` vs the Keep it `<button>`, on `81991d40`)

Without pressure only two runs were tried, and both passed; that is not a rate. `--sequence.shuffle` and a forced delay were not needed, so neither was used.

## The mechanism: the focus effect runs in a later task than the commit `waitFor` saw

The card moves focus in a passive effect (`useEffect`, keyed on `[view, planReads, askRemote]`). After an async stage change (the plan read's `setStage`, or the POST's), the test's `waitFor` can resolve between the commit that draws the new view and that effect. A synchronous focus assertion then reads `<body>`: the pressed control was unmounted, and nothing has focused its replacement yet.

The two halves of the race:

1. **The effect always runs in a later macrotask.** The update lands while `waitFor` has the act environment off (`@testing-library/react`'s `asyncWrapper` calls `setReactActEnvironment(false)`). So React renders it in a Scheduler task, which jsdom under Node runs on `setImmediate`. At the end of the commit, react-dom calls `requestPaint()`, which sets the Scheduler's `needsPaint`, and `shouldYieldToHost()` returns true while `needsPaint` is set. The passive-effect callback (`scheduleCallback(NormalPriority, … flushPassiveEffects …)`) therefore runs in the *next* `setImmediate`, never in the commit's own task.
2. **`waitFor` resolves on a `setTimeout(0)` queued in between.** The commit's DOM mutation wakes `waitFor`'s MutationObserver in that task's microtasks. The callback (`getByTestId("discard-attempt-confirm")` and the others) now passes. `asyncWrapper` then resolves the `await` through `setTimeout(0)`. Node runs its timers phase before its check phase, so whenever that timer is already due when the next loop turn starts, the test's next line runs before the effect. CPU pressure, which preempts the process between the two, makes that likelier.

I confirmed this with a trace that was added temporarily and has since been removed (the component and the test were restored from a base copy, and `git status` showed both clean). A `useLayoutEffect` logged each commit and set a flag that a `queueMicrotask` cleared. The focus effect logged whether that flag was still set, meaning whether it ran in the commit's own macrotask. The test logged each focus assertion. These were 60 runs under the same pressure.

- Every async stage change's effect logged `sameMacrotaskAsCommit=false`: the effects for the confirm after the plan read and for the result after the POST. Effects after a `fireEvent` logged `true`. Over the 60 runs: 299 `false`, 539 `true`.
- On a passing run the effect comes before the assertion:

  ```
  commit view=confirm t=1338.05
  effect view=confirm sameMacrotaskAsCommit=false active=BODY t=1338.72
  assert L187 active=discard-attempt-cancel t=1339.08
  ```

- On the failing run (run 30) the assertion ran before the effect, and focus was on `<body>`, not on another control:

  ```
  commit view=done t=1639.67
  assert L211 active=BODY t=1640.25
  ```

So the cause is effect timing after the async plan read or POST. It is not test ordering or state leaked from another test (the failing run's trace starts clean and focus is on `<body>`, not on a stale element), and it is not a jsdom focus quirk (the effect, once it runs, focuses the right control). The component does what React documents: a passive effect runs after paint. The defect was the test's assumption that "the new view is in the DOM" means "its effect has run".

Limit: I did not instrument Node's event loop itself. The timers-before-check ordering is Node's documented loop order, and it agrees with the traces.

## The fix (AC2, AC4)

The fix is in `app/src/screens/tasks/DiscardAttempt.test.tsx` only. The component is unchanged, so the owner sees the same focus behaviour at the same moments.

The four focus assertions that follow an async stage change now wait for the focus the card promises, using the pattern already in `app/src/screens/settings/WorkspacesSection.test.tsx` and `app/src/screens/chat/thread.test.tsx`:

| Assertion (base line) | After | Now |
|---|---|---|
| 174 | `await openConfirm()` | `await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("discard-attempt-cancel")))` |
| 187 | `await openConfirm()` | `await waitFor(() => expect(focused()).toBe("discard-attempt-cancel"))` |
| 205 | the `discard-attempt-note` wait (`plan_changed` re-read) | `await waitFor(() => expect(focused()).toBe("discard-attempt-cancel"))` |
| 211 | the `discard-attempt-result` wait | `await waitFor(() => expect(focused()).toBe("discard-attempt-close"))` |

The other six focus assertions in the file (Keep it on origin, the checkbox, Discard attempt after the remote confirm's Keep it, after Keep it and after Close) each follow a `fireEvent`. RTL wraps that in `act()`, which flushes passive effects before it returns, so they stay synchronous and unchanged.

All 10 focus assertions keep their targets. The diff adds no retry, no longer timeout (`waitFor`'s default), no `.skip`, `.todo` or `it.fails`, and no vitest `retry`. A comment above `openConfirm()` explains why.

## After the fix (AC3)

Same pressure (24 `yes` processes) and the same loop as the reproduction:

| Command | Result |
|---|---|
| `npx vitest run src/screens/tasks/DiscardAttempt.test.tsx` × 20 (the AC3 loop) | **20/20 passed** |
| the same × 80 more | 80/80 passed (100/100 in total) |
| `npm test` × 3 | **3/3 passed**, each with 113 files and 3515 tests (33.9–37.0 s) |

Twenty clean runs alone would be weak evidence at the base rate. The unfixed, uninstrumented runs failed 6 times in 120 (5 %: 4/70 on `08c9b15c` and 2/50 on `81991d40`), and at that rate 20 runs with no failure would still happen by luck about a third of the time (0.95^20 ≈ 0.36). The extra 80 bring that to 0.95^100 ≈ 0.006.

## Before and after #324 (AC5)

The owner asked whether #324's StatusDot two-ring mark and its chat focus guards raise the flake rate. I ran the AC3 loop on both commits before applying the fix, under the same 24-process pressure. The two runs were interleaved, one run on each commit in turn, so that drift in system load hits both equally. `81991d40` was a detached `git worktree add --detach … 81991d40` with its own `npm ci`, removed afterwards.

| Commit | Failures / runs | Where |
|---|---|---|
| `81991d40` (main before #324) | **2 / 50** | line 211 once, line 174 once |
| `08c9b15c` (main after #324) | **3 / 50** | line 211 twice, line 187 once |

The first loop on `08c9b15c` (the reproduction above) gave a further 1 / 20, for 4 / 70 in total.

What they show: **no sign that #324 raises the rate, and too few runs to tell a small difference.** 2/50 against 3/50 is well within chance; a Fisher exact test gives p = 1.0. Three things independently point the same way:

- **The isolated run loads the same code on both commits.** #324 changes nothing under `app/src/screens/tasks/` and does not change `app/package-lock.json`. Nothing this test file imports reaches StatusDot or `screens/chat`: a walk of its relative imports (17 modules, transitively) finds no file under either.
- **The flake predates #324 in CI.** #322 and #323 failed on it on trees without #324.
- **Neither commit changes the mechanism.** The race sits between React's passive-effect task and RTL's `waitFor` timer.

Not measured: whether #324's roughly 450 added chat test lines raise contention in the full `npm test`, where they run in parallel workers. That would at most change how often the race is lost, not whether it exists, and with the fix the race no longer decides the outcome.

## Pin mutations

Each waiting or synchronous focus assertion must still go red when the focus move it guards is removed. Each mutant was applied to `app/src/screens/tasks/DiscardAttempt.tsx` (never the test), the fixed test file was run once (no pressure needed), and the component was restored from a base copy afterwards (`cmp` identical to base).

| Mutant (in the component) | Result |
|---|---|
| M1: `view === "confirm" ? keepRef` → `view === "confirm" ? yesRef` | red: `:178` (Keep it test, waiting) and `:191` `expected 'discard-attempt-confirm-yes' to be 'discard-attempt-cancel'` (waiting) |
| M2: `view === "done" ? closeRef` → `view === "done" ? openRef` | red: `:215` `expected 'BODY' to be 'discard-attempt-close'` (waiting) |
| M3: `closeRef : openRef).current?.focus()` → `closeRef : keepRef).current?.focus()` | red: `:182` (Keep it test) and `:202` `expected 'BODY' to be 'discard-attempt-open'` |
| M4: `(askRemote ? remoteNoRef : remoteBoxRef)` → `(askRemote ? remoteYesRef : remoteBoxRef)` | red: `:196` `expected 'discard-remote-confirm-yes' to be 'discard-remote-confirm-no'` |
| M5 (added, because a test stops at its first failure, so M1 never reaches the re-read): `(view === "confirm" && planReads !== wasR)` → `(view === "confirm" && false)` | red: `:209` `expected 'discard-attempt-confirm-yes' to be 'discard-attempt-cancel'` (the waiting assertion after the `plan_changed` re-read) |

Line numbers in this table are in the fixed file. Every waiting assertion goes red on its mutant, so none is a weakened pin.

## Validation

Run on the fixed tree with no pressure, from `app/`:

| Command | Result |
|---|---|
| `npm ci` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm test` | exit 0: 113 files, 3515 tests passed |
| `npm run build` | exit 0 (Vite's existing chunk-size warning only) |
| `npm run e2e` | exit 0: 366 passed (5.6 min). The run rewrote 30 tracked screenshots under `docs/evidence/phase-5-polish/` and `phase-6-polish/` (those specs write there by design); they were restored to HEAD and are not part of this change |
