# 23s evidence: a failed run attempt can be discarded from Studio

Requirement: `.supervisor/requirements/phase-8-23/2026-11-18-030000-s-a-failed-run-attempt-can-be-discarded-from-studio.md`. Code: `kernel/src/gui/discard-attempt.ts` (the routes), `kernel/src/loomwright/attempt-branch.ts` (git), `kernel/src/loomwright/attempt-leftovers.ts` (janitor, `state.md`), `withdrawForDiscard` in `kernel/src/approvals/replace.ts`. Design: [automate: Discard attempt](../architecture/automate.md#the-kernel-launched-run-d44), [approvals: withdraw on discard](../architecture/approvals.md#withdraw-on-discard).

Date: 2026-11-28. Branch `feature/23s-discard-failed-run-attempt`, base `f646e731`.

## Exit check → the test that pins it

The source requirement's exit check is: "From a run card in a state like 23r's, one Discard leaves:" the three lines below. Every test named here is in `kernel/test/automate-discard.test.ts`.

| Exit check line | Pinned by |
|---|---|
| no attempt branch, local or remote | "23r fixture: discard then resume reaches the automate-run spawn with no attempt branch" (`refs/heads/feature/cheer-sh` is gone from the checkout and from the bare `origin`); "remote: true deletes exactly the plan's remote branch, after the local one; …" |
| no pending approval from that attempt, with no session started by withdrawing it | "withdrawing queues no continuation and starts no session" (approval held by superseded session 226: denied, no `event_queue` row, the loop starts nothing); "withdrawn rows carry decided_by kernel and withdrawn_for_discard"; the 23r fixture (no pending approval, `loop.tick()` starts nothing between the discard and the resume) |
| the next Resume reaching the driver's `run` spawn on a clean checkout | the 23r fixture: the Resume answers 200 and the fake spawner records one start, `/loomwright:automate --resume automate-2026-11-17-001 --inline-phases` in the checkout; `git status --porcelain --untracked-files=no` is empty; the run file and `state.md` are byte for byte unchanged |

"Clean checkout" is built as "no tracked change"; untracked paths are shown (`untracked_not_removed`) and never removed. That narrowing is the owner's to accept at the live check ([OPEN_QUESTIONS](../OPEN_QUESTIONS.md)).

## The owner's conditions (LP-SAVE-NOTE answer, 2026-11-28), each with its test

1. **Only the attempt's own recorded branch is ever deleted: never the base, `main` or default branch, nor any branch with an open PR.** "the base branch, main and a branch checked out in a worktree are refused, never deleted" (`main` by name, the stored repo policy's default branch, `origin/HEAD`'s branch, a lane worktree's branch, the checked-out branch); "a branch the run file names a PR for is refused (Studio can't tell that PR is closed), never deleted" (`pr_named`); "a name git does not take as a branch name, or one that reads as an option, is refused"; "state.md's branch is never deleted: only the run file's branch is the attempt's; a different one that exists is shown refused not_run_file_branch while its run is open" (review iteration 1: a `state.md` may be another Supervisor session's and names no PR); "a branch a PR's head points at (refs/pull/<n>/head on origin, at its local or origin tip) is refused pr_at_tip, never deleted, from either source" (the review's reproduction: a `state.md` naming `feature/manual-pr` with `refs/pull/9/head` at its tip on the bare origin is no longer deleted, locally or on origin); "a fork PR's head at the branch's local tip is refused pr_at_tip although origin has no such branch, and remote: true keeps it" (review iteration 2: `refs/pull/5/head` is the local tip and origin has no branch of that name, so only the local tip catches it); "unreadable PR heads refuse the branch (pr_heads_unreadable, fail closed); a checkout with no origin remote has no PR to check".
2. **The remote delete happens only after its own separate owner confirm, never as a side effect.** "remote: false pushes nothing"; "remote: true deletes exactly the plan's remote branch, after the local one; a failed push is that step's failed outcome and the local steps stand". The card's second confirm: `app/src/screens/tasks/DiscardAttempt.test.tsx` "the remote delete needs its own second confirm" (see [The app's card](#the-apps-card)).
3. **Every delete and every janitor act writes an audit event.** "one Discard does exactly the plan, and records every delete and janitor act in one automate_attempt_discarded event"; "act runs exactly the listed ids, and a refused line is failed" (each row's outcome is in the event's `leftovers`). The audit log's sentences: `app/src/screens/budget/audit-sentences.test.ts` "automate_attempt_discarded and loomwright_finding_filed have sentences".
4. **No agent session can trigger a discard (owner route only).** "no agent session can trigger a discard: owner routes only, no tool, none unauthenticated" (the part has no tool, neither route is unauthenticated, and no shipped tool name contains "discard"); `kernel/test/gui-foundation.test.ts` "holds no tools, … in any part: gui parts serve routes only".
5. **The MEDIUM note: invariant entries for `audit-sentences.test.ts` and `ApprovalsScreen.test.tsx`.** For `audit-sentences.test.ts` (this subtask): `const CALLS = "(?:appendEvent|recordSafely|settleGroup)";` and `expect(kinds.size).toBeGreaterThan(60);` are unchanged, `RUN_TIME_KINDS` is still `[]`, and only one test case was appended. The writers use the scanned form (`export const ATTEMPT_DISCARDED_EVENT = "automate_attempt_discarded";` and `export const FINDING_FILED_EVENT = "loomwright_finding_filed";` passed to `appendEvent`). For `ApprovalsScreen.test.tsx` (the app subtask): every existing denied case is unchanged and one case was appended, "a withdrawn-for-discard approval says Withdrawn, not Denied; an owner's denial still says Denied". `if (a.status === "denied") return "denied";` is kept for every other denial.

## Pin mutations (each applied, run and restored)

Each prescribed literal was applied to the code under test and the named pin run with `npx vitest run <file> -t "<name>"`. All 14 went red, and all were green again once restored:

| Mutation | Pin | Result |
|---|---|---|
| `withdrawForDiscard(` → a `decideApproval(…, "deny")` loop (reviewer row) | "withdrawing queues no continuation and starts no session" | red |
| `withdrawn_for_discard: runId` → `null` (`replace.ts`) | "withdrawn rows carry decided_by kernel and withdrawn_for_discard" | red |
| `launch.run.run_id === runId` → `true` | "an approval of another run in the same checkout is neither listed nor withdrawn" | red |
| delete the `plan_changed` line | "a changed plan answers plan_changed and does nothing" | red |
| `const pushRemote = body.remote === true` → `= true` | "remote: false pushes nothing" | red |
| delete `if (block !== null) return …` | "live, queued and unreadable runs are refused 409 …" | red |
| delete `if (name === base \|\| name === "main") return "base_branch";` | "the base branch, main and a branch checked out in a worktree are refused, never deleted" | red |
| `DISCARD_ACTIONS` += `sweep-apply`, `worktree-prune` | "a whole-set janitor row is shown under unsupported, never acted" | red |
| `janitor: refused ` → `janitor: rejected ` | "act runs exactly the listed ids, and a refused line is failed" | red |
| `FAILED_ACT_MARKERS` → `[]` | "an act line reading config-restore: failed comes out failed, not done" | red |
| `"janitor_no_action"` → `"hidden"` | "a matching janitor row with action none is shown as janitor_no_action" | red |
| `["branch", "-D", name]` → `["branch", "--list", name]` | "23r fixture: …" | red |
| `pausedRunsPart, discardAttemptPart]` → `pausedRunsPart]` | `gui-foundation.test.ts` "names its eight parts …" | red |
| `automate_attempt_discarded: (p) =>` → `…_x: (p) =>` | `audit-sentences.test.ts` "automate_attempt_discarded and loomwright_finding_filed have sentences" | red |

The first run found the base-branch pin masked. Git 2.55's `fetch` sets `refs/remotes/origin/HEAD`, so `main` was also refused through the `origin/HEAD` rule. The test now drops `origin/HEAD` and checks out another branch, so `main` is refused by the base rule alone.

## A launch during a Discard is deferred, never consumed (review iteration 2)

While a Discard clears a checkout, the event loop's `automate-run` launch for it throws an `AdmissionRefusedError` with reason `discard_running` (`deferForDiscard` in `kernel/src/automate/launch.ts`), at both of its checks: before any effect, and again right before the start call (a Discard that began while the launch awaited the owner's comment read). The loop releases the step and parks the event, unconsumed, until `DISCARD_RECHECK_MS` (15 s) from then, so it never retries hot. The Discard's end wakes the rows it parked (`wakeDiscardDeferred` in `kernel/src/gui/discard-attempt.ts`, as `releasePause` wakes a pause's), and the redelivery runs the step once. The mark is in memory, so after a kernel restart a parked row simply runs at its `not_before`. Earlier the launch was stored `skipped: discard_running`, which voided an approval of another run's session decided during the Discard: the approval stayed approved and its continuation never ran.

Pinned in `kernel/test/automate-discard.test.ts`: "while a Discard runs, a second Discard, a Resume and a Reply of that checkout answer 409 discard_running" (the queued launch is parked with its step released, a second tick during the Discard does not redeliver it, and it starts exactly once after); "an approval of another run's session decided during a Discard is not voided: its continuation runs exactly once, after the Discard"; "a launch deferred by a Discard the kernel's restart ended (the mark is in memory, nothing woke it) runs once at its not_before"; "a Discard that begins while a launch awaits the owner's comment read defers that launch too; it starts once after". Removing the second check, or `await localTip(checkout, name)` from the PR-tip check, turns the last test, or the fork-PR test above, red (each applied, run and restored).

One consequence: a launch for the run being discarded that was queued before the Discard's transaction is no longer consumed underneath it, so the Discard's own re-check refuses it 409 `resume_queued` (AC4), as for any queued run.

## The real janitor run (non-stubbed, non-TTY, a temp checkout)

The kernel was built into a scratch dir (`node scripts/build.mjs --out-dir <scratch>/kbuild`). A node script then imported the built `attempt-leftovers.js` and called `readJanitor`, `sortJanitorRows` and `actJanitor` with the **real** runner (`execFile("bash", [script, …])`). The script was the real Loomwright 18.1.2 `janitor-report.sh`, run against a fresh checkout under `os.tmpdir()` (`/private/var/folders/…/T/studio-23s-kernel-janitor-*/studio-sandbox`), never this repository's `.supervisor/`. Stdin was `/dev/null` and stdout a file: `process.stdin.isTTY` and `process.stdout.isTTY` were both `false`. Node was v24.11.1 and `CI` was unset.

The checkout held this run's `automate-2026-11-17-001.config-backup.json` with no run file, plus a paused run `automate-2026-11-18-001` with its own backup, a running `state.md` and an untracked `scratch.txt`.

| What | Observed |
|---|---|
| `--json` read | `ok`, 19 rows, **36 266 ms** |
| rows naming the run or `feature/cheer-sh` | one leftover: `cfgbak-5f753d94` "config backup of run automate-2026-11-17-001", `config-restore`; the other run's backup row was not matched |
| `act --confirm --root <checkout> cfgbak-5f753d94`, then the fresh `--json` re-read | **69 208 ms** together; outcome `done` (the re-read no longer listed the row) |
| after act | `.supervisor/config.json` restored byte for byte (`{"original":true}`), this run's backup removed, the other run's backup kept |
| `readSupervisorState` | `{status: "running", branch: "feature/add-cheer-sh", session_id: "studio-resume-002"}`, open |
| `untrackedOutsideSupervisor` | `["scratch.txt"]` |

The same run with `CI=1`: `--json` read `ok` (34 079 ms), and act printed its report-only line and acted on nothing in 15 ms. The outcome was `skipped`, and the config and backup were unchanged.

An earlier direct probe (the same shape, run with `execFileSync` from node) saw act print `janitor: act cfgbak-874013cb — config-restore: restored <config> from <backup> (backup removed)`, then `janitor: summary — 18 row(s), 1 actionable (reap=1)`. The report took 37 689 ms and the act 36 895 ms. Those times are why the janitor calls are asynchronous with a 120 s timeout: a synchronous call would stop the kernel daemon serving every other session for that long.

## Test runs

```text
cd kernel && npx vitest run test/automate-discard.test.ts
      Tests  34 passed (34)
cd app && npx vitest run src/screens/budget/audit-sentences.test.ts
      Tests  16 passed (16)
cd kernel && npx tsc -p tsconfig.json --noEmit
      rc 0
cd kernel && npm test
 Test Files  164 passed | 1 skipped (165)
      Tests  5648 passed | 23 skipped (5671)
```

One earlier full run, before any of this change, failed once in `run-confinement.test.ts` ("drops a worktree git flags prunable", ENOENT writing a forged `.git/worktrees/evil/HEAD`). That test is not touched here, and it passed on both later full runs.

## The app's card

Code: `app/src/screens/tasks/DiscardAttempt.tsx` (the plan read, the itemised confirm, the separate remote confirm, the outcome list), mounted by `ParkedRunCard.tsx` when `TasksScreen.tsx` wires `onDiscard` (the same optional way as `onRetire`). The types are in `app/src/api/contract.ts` (`DiscardPlan`, `DiscardPlanResponse`, `DiscardBody`, `DiscardResponse`, and `Approval.withdrawn_for_discard`). The withdrawn wording is in `app/src/screens/approvals/ApprovalsScreen.tsx` (`decisionWord`, `decisionSentence`).

### AC6 → the test that pins it

Tests are in `app/src/screens/tasks/DiscardAttempt.test.tsx` unless named otherwise.

| AC6 line | Pinned by |
|---|---|
| pressing "Discard attempt" fetches the plan and lists each local branch, approval id, janitor row, unsupported item and refused branch as text | "pressing Discard attempt reads the plan and lists each local branch, approval id, janitor row, unsupported item and refused branch; nothing is sent"; "the plan read is GET …/discard-plan with the run id a param and the query exactly {agent, checkout}; …" |
| run-file and janitor text is shown as data, escaped | "run-file and janitor text is shown escaped, as text: no control or bidi character and no element from it"; "an unknown unsupported code is shown escaped, never guessed"; "stepText escapes an unknown step and outcome" |
| the remote branch has its own unchecked "Also delete `<b>` on origin" control, and pressing it opens a second confirm before `remote: true` is sent | "the remote delete needs its own second confirm" (unchecked at first; checking opens the second confirm and turns the Discard off while it is open; "Keep it on origin" leaves it unchecked; without the second confirm the POST carries `remote: false`; only after "Delete on origin" does it carry `remote: true`); "unchecking after the second confirm, or Keep it, clears the remote choice"; "no remote branch: no remote control at all" |
| "Keep it" sends nothing | "Keep it sends nothing and closes the confirm, focus back on Discard attempt" |
| the result lists each step's outcome | "lists each step's outcome, a failure included, escaped" |
| a 409 `plan_changed` re-reads the plan | "a 409 plan_changed reads the plan again, says nothing was done, and asks for a fresh confirm (the remote choice cleared)" |
| the card is for a run that is not live or queued | "off (kernel away, or the run live or queued): the button is disabled and reads no plan"; "a plan that is blocked says why and keeps the confirm off"; on the card: "no onDiscard: no Discard attempt; with it: the button, off while the run is live or queued or the kernel is away" |
| the POST is exactly `{agent, checkout, plan_id, remote}` | "the Discard is POST …/discard with exactly {agent, checkout, plan_id, remote}; a throw is a failed call" |
| Approvals shows a withdrawn approval as "Withdrawn: its attempt was discarded", not "Denied" | `app/src/screens/approvals/ApprovalsScreen.test.tsx` "a withdrawn-for-discard approval says Withdrawn, not Denied; an owner's denial still says Denied" (the list row and the outcome both say "withdrawn"; an owner's denial still says "Denied by owner") |

The audit-log sentences are the kernel subtask's (above).

### The app's pin mutations (each applied, run and restored)

| Mutation | Pin | Result |
|---|---|---|
| `remote: remoteConfirmed` → `remote: true` (`DiscardAttempt.tsx`) | "the remote delete needs its own second confirm" | red |
| delete `if (a.withdrawn_for_discard !== undefined) return "withdrawn";` (`ApprovalsScreen.tsx`) | "a withdrawn-for-discard approval says Withdrawn, not Denied; …" | red |

Both were green again once restored.

### The call's deadline

The main process gave every call one 10 s deadline (`REQUEST_TIMEOUT_MS`). The real janitor run above took 36 s for the report, and 69 s for act and the re-read. So a 10 s deadline would show "couldn't reach the kernel" for both the plan read and the Discard while the kernel went on. `app/electron/kernel-connection.ts` now gives exactly these two routes `LONG_REQUEST_TIMEOUT_MS` (600 s, above the sum of the kernel's own timeouts: three janitor calls at 120 s each, `ls-remote` at 30 s, and the git calls at 10 s each). Every other call keeps 10 s. This is pinned by `app/electron/kernel-connection.test.ts` "the Discard plan and the Discard (23s) get the long deadline; every other call keeps the short one". If the connection is lost or the deadline passes anyway, the card never says nothing was done: "Couldn't reach the kernel, so Studio can't tell what was discarded. Press Discard attempt again to see what is left."

### App test runs

```text
cd app && npm run typecheck
      rc 0
cd app && npx vitest run src/screens/tasks/DiscardAttempt.test.tsx
      Tests  19 passed (19)
cd app && npx vitest run src/screens/approvals/ApprovalsScreen.test.tsx
      Tests  84 passed (84)
cd app && npx vitest run electron/kernel-connection.test.ts
      Tests  15 passed (15)
cd app && npx vitest run src/screens/tasks src/screens/approvals src/screens/budget
 Test Files  20 passed (20)
      Tests  645 passed (645)
cd app && npm test
 Test Files  112 passed (112)
      Tests  3477 passed (3477)
cd kernel && npx vitest run test/console-contract.test.ts test/gui-foundation.test.ts
 Test Files  2 passed (2)
      Tests  27 passed (27)
```

`kernel/test/console-contract.test.ts` lists the contract's two new routes (`GET /automate/paused-runs/:run_id/discard-plan`, `POST /automate/paused-runs/:run_id/discard`, origin `p8-item-23`). It also checks that the shipped composition serves them.

Not observed here: the card in the running Electron app against a real kernel (no e2e spec was added), and the real remote delete. Both are part of the owner's live exit check ([OPEN_QUESTIONS](../OPEN_QUESTIONS.md)).
