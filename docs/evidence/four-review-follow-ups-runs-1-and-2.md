# Evidence: five review findings from automate runs 1 and 2, closed

Automate runs 1 and 2 (PRs #324, #327, #328 and #330) left five low-severity review findings dismissed: a gap in a test pin, a doc comment or an evidence note. This file records, per finding, what was checked on `main`, whether it still reproduced, the fix, and for each new pin the mutation applied and its red result. The finding text came from review comments and is treated as data. Each finding is numbered as in its requirement file and carries an 8-hex key: the /automate dismissed-finding key from the run's dismissed-decisions ledger, not a commit sha. All five fixes land in one commit, `38229fcf`, the first of this PR.

Recorded 2026-11-29 on macOS (Darwin 25.6.0), Node v24.11.1, on branch `feature/four-review-follow-ups-from-runs-1-and-2` at base `782578bf`. All five findings still reproduced at base, and all five are fixed.

## Finding 1 (key fbdb01e9): the wa-h non-number own count has no test

**Checked at base.** `kernel/src/brain/studio-view.ts:373`:

```
          ownMayBeBeyond = own === undefined || typeof own.sessions_running !== "number" || all.length < own.sessions_running;
```

At base, `git show 782578bf:kernel/test/brain-studio-view.test.ts | grep -n 'sessions_running\|budget-audit'` finds nothing. No test reaches the `typeof own.sessions_running !== "number"` branch, because the real `GET /budget/usage` always answers a number. **Reproduced.**

**Fix.** `kernel/test/brain-studio-view.test.ts` (`kernel/src/brain/studio-view.ts` is unchanged):

- A third hoisted fault, `faults.nullRunningFor`, is reset in the shared `beforeEach` next to `faults.approvals` and `faults.schedule`.
- A `vi.mock("../src/gui/budget-audit.js", …)` follows the `schedules.js` idiom. It spreads `actual` and wraps each `budgetAuditRoutes` handler. While the fault is unset it passes the real answer through. While it is set, it answers that agent's `limits` row (`scope: "agent"`, matching `id`) on `/budget/usage` with `sessions_running: null`. `/audit` always passes through.
- The header comment now says "Three sources are made to fail" and names the third.
- There is a new test in the `the Running sessions hint past a full page (wa-h)` describe: "a full page whose own limits row has a non-number running count keeps the may-be-more line, though every own session is listed (fail-safe)". It uses AC1's setup (mason with one running session, scout filling the page) with `faults.nullRunningFor = "mason"`, and expects the group to end with `… the source answered its own limit, so there may be more not shown`. The test can't pass vacuously: if the mock never applied, mason's count would be 1, as in AC1, and the line would be absent.

**Pin mutation.** In `kernel/src/brain/studio-view.ts`, `own === undefined || typeof own.sessions_running !== "number" || all.length` was changed to `own === undefined || all.length`. Then `cd kernel && npm test -- brain-studio-view` gave **1 failed | 24 passed (25)**: the new test, `Expected: "… the source answered its own limit, so there may be more not shown"`, `Received: "- #501 mason, running, started 2026-11-28 09:30 +00:00: Session #501"`. After the revert, `git diff --stat kernel/src/brain/studio-view.ts` is empty.

## Finding 2 (key da49ea22): the `BLOCKS` table misses `discard_running` and `continuation_queued`

**Checked at base.** `app/src/screens/tasks/ParkedRunCard.test.tsx:116` was `const BLOCKS: readonly [PausedRunBlock, string][] = [`, with 7 rows: `run_live`, `no_kernel_run`, `resume_queued`, `playbook_not_live`, `agent_not_active`, `kill_switch_engaged` and `lock_settling`. `PausedRunBlock` (`app/src/api/contract.ts:1987`) has 9 values, and the table had no row for `discard_running` or `continuation_queued`. Nothing at the type level tied the table to the union. **Reproduced.**

**Fix.** The rows are now an object literal, `BLOCK_ROWS = { … } satisfies Record<PausedRunBlock, string>`, with one row for each of the 9 values. The new rows are `discard_running: "A discard in this workspace is already running"` and `continuation_queued: "Your reply or decision is queued; the run carries on from it next"`. `BLOCKS = Object.entries(BLOCK_ROWS) as [PausedRunBlock, string][]` feeds the unchanged `it.each(BLOCKS)("is disabled when blocked by %s, and says why in plain words", …)`. It now runs 9 cases, all passing, and `lock_settling` keeps `"Waiting for the stopped run's lock to clear"`.

**Pin mutations** (each reverted; afterwards `cmp` against the saved copy matched):

| Mutation | Command | Result |
|---|---|---|
| `discard_running: DISCARD_RUNNING_TEXT,` → `discard_running: "x",` in `ParkedRunCard.tsx` | `cd app && npx vitest run src/screens/tasks/ParkedRunCard src/screens/tasks/DiscardAttempt` | 4 failed \| 62 passed (66): `is disabled when blocked by discard_running`, both `says a 409 discard_running in the Discard's own words` pins (these now read `BLOCK_WORDS`, see finding 3 (key 2d119bc2)), and `DiscardAttempt.test.tsx`'s `while a Discard of the checkout runs (blocked: discard_running)` |
| `continuation_queued: "Your reply or decision is queued; the run carries on from it next",` → `continuation_queued: "x",` in `ParkedRunCard.tsx` | same | 1 failed \| 65 passed (66): `is disabled when blocked by continuation_queued` |
| `\| "kill_switch_engaged" \| "lock_settling";` → `\| "kill_switch_engaged" \| "lock_settling" \| "x_probe";` in `contract.ts` | `cd app && npm run typecheck` | exit 1, with `src/screens/tasks/ParkedRunCard.test.tsx(127,5): error TS2741: Property 'x_probe' is missing in type '{ discard_running: string; …; lock_settling: string; }' but required in type 'Record<PausedRunBlock, string>'.` Production's own `src/screens/tasks/ParkedRunCard.tsx(127,3)` error also appeared. The test file's error is the one this pin needs |

## Finding 3 (key 2d119bc2): the contract lists `discard_running` separately, and `refusedText` special-cases it

**Checked at base.** In `app/src/api/contract.ts:2032-2033` (`PausedRunResumeBody`), the 409 refusal is `` `PausedRunBlock` or `` and then `` `discard_running` (the owner's Discard of a run in that checkout is clearing it, 23s). `` At `:2043` (`PausedRunReplyBody`) it reads `` 409 a `PausedRunBlock` (bar `lock_settling`), `discard_running` (23s), `no_run_session` or `not_kernel_run`. `` Both list `discard_running` as a separate refusal, yet it is the first `PausedRunBlock` member (`:1987`). `app/src/screens/tasks/ParkedRunCard.tsx:135-136` had:

```
function refusedText(code: string): string {
  return code === "discard_running" ? DISCARD_RUNNING_TEXT : blockText(code);
```

That special case repeats what `BLOCK_WORDS` already holds (`discard_running: DISCARD_RUNNING_TEXT,`). **Reproduced.**

**Fix.**

- `contract.ts`, doc comments only. Resume is now refused with 409 with a `PausedRunBlock` (`discard_running` among them while the owner's Discard of a run in that checkout is clearing it, 23s). Reply is refused with 409 with a `PausedRunBlock` (bar `lock_settling`; `discard_running` among them while a Discard of a run in that checkout is clearing it, 23s), `no_run_session` or `not_kernel_run`. These match the kernel (`kernel/src/gui/paused-runs.ts:335-340`). `PausedRunBlock`, `CONTRACT_ROUTES` and `SessionOutputKind` are untouched.
- `ParkedRunCard.tsx`: `refusedText` is removed, and `resumeErrorText` and `replyErrorText`'s 409 path call `blockText(code)` directly. `DISCARD_RUNNING_TEXT` stays exported (`DiscardAttempt.tsx` imports it), and `BLOCK_WORDS` still reads it at module load.

**Pins.** The existing `says a 409 discard_running in the Discard's own words, never the raw code` and `says a 409 discard_running in the Discard's own words and keeps the draft` pass unchanged. They now depend on `BLOCK_WORDS`, which the first finding 2 (key da49ea22) mutation shows (both go red). At base, `refusedText`'s bypass would have kept them green on that mutation.

## Finding 4 (key d69eeaaa): the e2e comment still says the dot breathes

**Checked at base.** `app/e2e/components.primitives.spec.ts:462`: `  // Non-vacuous: without the preference the dot breathes.` PR #324 replaced the breathing dot with the two-ring working mark (`app/src/components/StatusDot/StatusDot.tsx`: "`working` is two rings sliding through each other"). **Reproduced.**

**Fix.** The comment now reads `  // Non-vacuous: without the preference the two-ring working mark animates (its rings slide through each other).` The title `AC9: under reduced motion the working dot is static` and both `animationName` assertions are unchanged. The spec passed in the e2e run below (8 passed in `components.primitives.spec.ts`).

## Finding 5 (key c71d159f): the e2e row ran before the final reveal-effect guard

**Checked at base.** `docs/evidence/chat-working-mark-and-reply-link.md:44`: "The unit rows were last run against the final tree. The e2e row ran before a final guard was added to the reveal effect in `Thread.tsx`." The AC14 e2e row and its mutation had never been run against the merged tree. **Reproduced.**

**Re-run.** At base `782578bf` plus this branch: `git log --oneline 08c9b15c..HEAD -- app/src/screens/chat/Thread.tsx app/src/screens/chat/CharterAsk.tsx` is empty, and this branch's diff touches neither file.

| Step | Command | Result |
|---|---|---|
| 1. Build | `cd app && npm run build` | exit 0 |
| 2. Green | `cd app && npx playwright test e2e/chat-charter-card.spec.ts --workers=1` | exit 0: 4 passed, including `AC14: after Ask or change the card offers Go to the reply, …; Wright answered · View once it is replied` |
| 3. Mutation | in `app/src/screens/chat/CharterAsk.tsx`'s `ReplyState`, `if (row?.status === "replied") {` → `if (false as boolean) {` (the answered line is never rendered), then `npm run build` (exit 0) and the same playwright command | exit 1: 1 failed \| 3 passed, AC14 failed with `Expected: "Wright answered · View"`, `Received: "Go to the reply"` |
| 4. Revert | `CharterAsk.tsx` restored from the saved copy; `git diff --stat app/src/screens/chat/CharterAsk.tsx` is empty; `npm run build` exit 0 | — |
| 5. Green again | `cd app && npx playwright test e2e/chat-charter-card.spec.ts e2e/components.primitives.spec.ts --workers=1` | exit 0: 12 passed (4 + 8) |

**Fix.** The `## Pin mutations` note in `chat-working-mark-and-reply-link.md` now says that the e2e row and its AC14 mutation were re-run at base `782578bf` plus this branch, which touches neither `Thread.tsx` nor `CharterAsk.tsx`. It also says the unit rows stand as last run against the PR's final tree, after its review iteration 2. Every table row and `## Validation 3` are untouched.

**Unit-row provenance.** The note names no commit for the unit rows. PR #324 was squash-merged as `08c9b15c`, and its review-iteration commits are not in this branch's history. `2ab2c4d9`, the commit Validation 1 names, exists locally but is not an ancestor of `HEAD` (`git merge-base --is-ancestor 2ab2c4d9 HEAD` fails). The claim therefore rests only on that evidence file's own Validation 1 re-run notes: "After review iteration 2: 113 files, 3515 tests passed" (`npm test`), and for `thread.test.tsx`, "After review iteration 2: 81 passed (7 more, each pinning a new guard, listed under Pin mutations)". The unit mutation rows were not re-run here.

## Commands run

| Command | Result |
|---|---|
| `cd kernel && npm test -- brain-studio-view` | exit 0: 1 file, 25 passed (25) |
| `cd kernel && npm run typecheck` (`tsc -p tsconfig.json`, includes `test/`) | exit 0 |
| `cd app && npm test -- ParkedRunCard DiscardAttempt` | exit 0: 113 files, 3518 passed (3518). The script is `vitest run src electron scripts`, so the extra filters widen the run rather than narrow it, and the whole app suite ran |
| `cd app && npx vitest run src/screens/tasks/ParkedRunCard src/screens/tasks/DiscardAttempt` | exit 0: 2 files, 66 passed (66); the 9 `is disabled when blocked by …` cases all pass |
| `cd app && npm run typecheck` | exit 0 |
| AC5 e2e runs | see finding 5 (key c71d159f) above: green, red on the mutation, green after the revert |
| `bash scripts/check-docs.sh` | exit 0: `check-docs: OK` |
