# Supervisor Job: The Discard attempt focus tests pass on every run

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/test-health/2026-11-29-040000-the-discard-attempt-focus-test-is-deterministic.md
- **Base commit:** 08c9b15c17f899fe54868fe98522d0d23b4d8757

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | React 19 + vitest 5 under jsdom 30 + @testing-library/react 16 (`app/package.json`); the fix stays inside that stack |
| 2 | Dependency Availability | GO | No new dependency; `waitFor` is already imported by the test file, and the app's own tests already wait for focus this way (`app/src/screens/settings/WorkspacesSection.test.tsx:349`, `app/src/screens/chat/thread.test.tsx:857`) |
| 3 | Architecture Fit | GO | Test-only (or a focus-timing change inside one component); no kernel change (a non-goal) |
| 4 | Scope vs Supervisor Capability | GO | 2 files modified + 1 evidence file created: single-agent |
| 5 | Hard Blockers | CAUTION | AC1/AC3 and the owner's #324 comparison put their evidence in the PR; per the evidence rule it goes in a committed `docs/evidence/discard-attempt-focus-flake.md`, outside the requirement's two `## Touches` paths (`automate-lanes.sh scope-outside` → `outside 1`; asked once at Launch Pad Phase 6, `LP-SCOPE`). CI runs `ubuntu-latest`; the worker reproduces on macOS, so "CI-like" pressure is simulated, not CI itself |

**Overall Verdict:** CAUTION

## Task
**Goal:** Find, reproduce and remove at its source the race that makes `app/src/screens/tasks/DiscardAttempt.test.tsx`'s focus assertions in `describe("Keep it, and the button being off")` fail intermittently, without changing what the owner sees or where focus goes.

**Problem Statement:**
The owner of Loomwright Studio needs the `app` check's `Test (app)` step to fail only on real problems, because three unrelated PRs (#322 run 46178723952, #323 run 46184755564 attempt 1, #324 run 46191215769 attempt 1) went red on these focus assertions while touching nothing under `app/src/screens/tasks/`.
Currently both failing tests assert `document.activeElement` synchronously right after `await openConfirm()` (and, in the stage-change test, right after a `waitFor` on `discard-attempt-note` / `discard-attempt-result`). `openConfirm()` resolves as soon as `discard-attempt-confirm` is in the DOM, but `DiscardAttempt.tsx` moves focus in a `useEffect` (passive effect) keyed on `[view, planReads, askRemote]`, after the async plan read's `setStage` commits. If the `waitFor` check runs between the commit and the passive-effect flush, focus is still on `body` (`expected 'BODY' to be 'discard-attempt-cancel'`). This is the leading hypothesis only; the requirement's rule is that it becomes a fix only after it is reproduced.
Success looks like: a reproduced, named mechanism; a fix at the source (test waits for the promised focus, or the component lands focus in the same commit); 20/20 isolated runs and 3/3 full `npm test` runs under the same pressure; and the before/after-#324 counts, all recorded in a committed evidence file.

## Acceptance Criteria
- [ ] AC1. Given main at the brief's base commit, when the worker runs `npx vitest run src/screens/tasks/DiscardAttempt.test.tsx` (from `app/`) under a reproduction pressure (for example parallel CPU load such as several `yes > /dev/null` processes, `--sequence.shuffle`, or a forced delay temporarily inserted between the plan read's commit and the focus effect — reverted before commit), then at least one run fails with the same shape as CI (`document.activeElement` is `body` at one of the post-`openConfirm()` / post-`waitFor` focus assertions), and a committed evidence file `docs/evidence/discard-attempt-focus-flake.md` names the mechanism (effect timing, the async plan read, test ordering or leaked state, or jsdom focus), shows the exact command, the pressure used and the failing output, and the PR body links to it.
- [ ] AC2. Given the reproduced mechanism, when the fix is applied, then it removes the race at its source: either every focus assertion that follows an async stage change waits for the focus the screen promises (e.g. `await waitFor(() => expect(focused()).toBe("discard-attempt-cancel"))`, the pattern already used in `app/src/screens/settings/WorkspacesSection.test.tsx`), or `DiscardAttempt.tsx` moves focus in the same commit as the view change (e.g. a layout effect) so a synchronous assertion is reliable. The diff adds no retry, no longer timeout, no `.skip`/`.todo`/`it.fails`, and no vitest `retry` option.
- [ ] AC3. Given the fix, when the worker runs the file alone 20 times in a row (`npx vitest run src/screens/tasks/DiscardAttempt.test.tsx`, in a loop from `app/`) under the same reproduction pressure as AC1, and the whole `npm test` at least 3 times, then every run passes, and `docs/evidence/discard-attempt-focus-flake.md` records the loop command, the pressure and the pass counts (N/20, N/3), and the PR body links to it.
- [ ] AC4. Given the owner's focus behaviour, when the fix lands, then each stage change still moves focus to the control that replaced the pressed one (Keep it on open, Keep it on origin / the checkbox for the remote confirm, Keep it after a `plan_changed` re-read, Close on the result, Discard attempt after Keep it or Close) and Keep it still returns focus to Discard attempt; every existing focus assertion in the file is kept (made waiting or left as is), none is removed or weakened, and any component change keeps the effect's guard that never moves focus away from where the owner put it.
- [ ] AC5 (owner addition, 2026-11-28). Given main before #324 (`81991d40`) and main after #324 (`08c9b15c`, this brief's base), when the worker runs the AC3 isolated loop on each under the same reproduction pressure **before applying the fix** (e.g. a detached `git worktree add --detach <dir> 81991d40` plus `npm ci` in its `app/`, removed afterwards), then `docs/evidence/discard-attempt-focus-flake.md` records both failure counts (failures / runs on each commit) and states plainly what they show about whether #324's StatusDot two-ring mark and chat focus guards raise the flake rate (including "too few runs to tell" when that is the honest reading), and the PR body links to it.

## Scope widening
- docs/evidence/discard-attempt-focus-flake.md
- accepted: LP-SCOPE 2026-11-29

## Touched-file invariants

> Grounded at base `08c9b15c17f899fe54868fe98522d0d23b4d8757`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`app/src/screens/tasks/DiscardAttempt.tsx`** (only if the mechanism points at the component) — keep: the guard that focus moves only when it was dropped or is still on one of the card's own controls: `if (active !== null && active !== document.body && !ours) return;`; keep: the view-change-wins ordering `if (view !== was || (view === "confirm" && planReads !== wasR))` before the remote-confirm branch `else if (askRemote !== wasA) (askRemote ? remoteNoRef : remoteBoxRef).current?.focus();`; keep: the re-read counter `setPlanReads((n) => n + 1);` that makes a `plan_changed` re-read a fresh confirm; keep: every kernel string through `printable` as a text child (header comment: `It passes through \`printable\` and is a text child only.`); keep: copy and flow unchanged (non-goal). Mounted by `app/src/screens/tasks/ParkedRunCard.tsx` (`import { DiscardAttempt } from "./DiscardAttempt";`), whose tests in this file (`describe("on the Parked run card"`) must stay green. Pinned by: `app/src/screens/tasks/DiscardAttempt.test.tsx` via its test ids (`discard-attempt-cancel`, `discard-attempt-open`, `discard-attempt-close`, `discard-remote-confirm-no`, `discard-remote-toggle`).
- **`app/src/screens/tasks/DiscardAttempt.test.tsx`** — keep: the file's `// @vitest-environment jsdom` first line and its `afterEach(() => {` + `cleanup();`; reuse: its own `openConfirm()` helper (`async function openConfirm(): Promise<void> {`) and `focused` reader (`const focused = (): string | undefined =>`) rather than a new mechanism, and `waitFor` from `@testing-library/react` (already imported: `import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";`); keep: both focus tests' names verbatim (`Keep it sends nothing and closes the confirm, focus back on Discard attempt`, `focus is never dropped: each stage change moves it to the control that replaced the pressed one`) and every `expect(focused()).toBe(` / `expect(document.activeElement).toBe(` target; run by CI's `Test (app)` step (`.github/workflows/ci.yml`: `run: npm test`, which is `vitest run src electron scripts`).

## Pin mutations

Each changed focus assertion (made waiting, or left synchronous after a component fix) must still go red when the focus move it guards is removed. Each mutation edits the component, never the test, is applied in a scratch copy, and is reverted. A waiting assertion that stays green on its mutant is a weakened pin (AC4) and is BLOCKING.

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `app/src/screens/tasks/DiscardAttempt.test.tsx` — `discard-attempt-cancel` after `openConfirm()` (both focus tests) and after the `plan_changed` re-read | flip `view === "confirm" ? keepRef` → `view === "confirm" ? yesRef` in `app/src/screens/tasks/DiscardAttempt.tsx` |
| `app/src/screens/tasks/DiscardAttempt.test.tsx` — `discard-attempt-close` after the `discard-attempt-result` wait | flip `view === "done" ? closeRef` → `view === "done" ? openRef` in `app/src/screens/tasks/DiscardAttempt.tsx` |
| `app/src/screens/tasks/DiscardAttempt.test.tsx` — `discard-attempt-open` after Keep it and after Close | flip `closeRef : openRef).current?.focus()` → `closeRef : keepRef).current?.focus()` in `app/src/screens/tasks/DiscardAttempt.tsx` |
| `app/src/screens/tasks/DiscardAttempt.test.tsx` — `discard-remote-confirm-no` after checking the remote toggle | flip `(askRemote ? remoteNoRef : remoteBoxRef)` → `(askRemote ? remoteYesRef : remoteBoxRef)` in `app/src/screens/tasks/DiscardAttempt.tsx` |

If the fix changes the component so that a mutated literal no longer exists (e.g. the effect is rewritten), the worker rewrites the row against the new code in the same one-line form, and records each mutant's red result in `docs/evidence/discard-attempt-focus-flake.md`.

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Reproduce, name and remove the Discard attempt focus race; record the counts | all | 2 modify (component only if the mechanism needs it), 1 create | `skills/unit-testing/SKILL.md`, `skills/frontend-ui/SKILL.md` | LAUNCHABLE |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| tasks screen tests | `app/src/screens/tasks/DiscardAttempt.test.tsx` (412) | — | HIGH |
| tasks screen component | `app/src/screens/tasks/DiscardAttempt.tsx` (425) — only if the reproduced mechanism is the component's effect timing | — | MEDIUM |
| evidence | — | `docs/evidence/discard-attempt-focus-flake.md` | HIGH |

**Module layout:** both MODIFY paths are under the 500-line threshold. No new module: a focus-wait, if any, lives in the test file beside `openConfirm()` (the file's own helper home); a component change stays in `DiscardAttempt`'s existing focus effect (the single owner of the card's focus). No helper is copied from a sibling file.

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "docs/evidence/discard-attempt-focus-flake.md"}
  - {kind: "file", path: "app/src/screens/tasks/DiscardAttempt.test.tsx"}
  - {kind: "symbol", path: "app/src/screens/tasks/DiscardAttempt.test.tsx", name: "focus is never dropped: each stage change moves it to the control that replaced the pressed one"}
  - {kind: "symbol", path: "app/src/screens/tasks/DiscardAttempt.test.tsx", name: "Keep it sends nothing and closes the confirm, focus back on Discard attempt"}
requires: []
lanes:
  - "app/src/screens/tasks/DiscardAttempt.test.tsx"
  - "app/src/screens/tasks/DiscardAttempt.tsx"
  - "docs/evidence/discard-attempt-focus-flake.md"
external_requires:
  - "Node + npm for `npm ci` in app/ (and in a detached worktree of 81991d40 for AC5)"
```

## Parallelism Analysis

single-agent (no fan-out)

### Batch Plan
- **Recommended workers:** 1

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md`, `skills/frontend-ui/SKILL.md` |

### Cited-line premise check

| ref | resolves | premise | deciding line | as of |
|-----|----------|---------|----------------|-------|
| `DiscardAttempt.test.tsx:187` | yes (suffix → `app/src/screens/tasks/DiscardAttempt.test.tsx`) | HOLDS | `expect(focused()).toBe("discard-attempt-cancel");` right after `await openConfirm();` | tip 12 minutes ago, fetched <1h |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| Feasibility (Phase 2.5): evidence must live in `docs/evidence/discard-attempt-focus-flake.md`, outside the requirement's Touches | MEDIUM | Asked once at Launch Pad Phase 6 (`LP-SCOPE`); the file is evidence only (Markdown, no code), listed in the subtask's `lanes:` |
| Feasibility (Phase 2.5): CI is `ubuntu-latest`, the worker is on macOS; local pressure may not reproduce the CI timing | MEDIUM | Try more than one pressure (CPU load, `--sequence.shuffle`, a temporary forced delay); if only the forced delay reproduces it, say so in the evidence file and why that delay models the CI ordering. Never claim a reproduction that did not fail |
| The hypothesis (passive effect after `waitFor` resolves) is wrong, e.g. leaked focus from a previous test or a jsdom focus quirk | MEDIUM | AC1 requires the mechanism to be shown, not assumed; the fix follows the reproduced mechanism. A reproduction that fails differently from CI does not count |
| A "fix" that only waits longer (bigger `waitFor` timeout, retry) hides the race | HIGH | AC2 forbids it; the waiting form must wait for the promised focus target, not for time |
| Changing the component's effect to a layout effect alters when focus moves for the owner (e.g. moves it away from where they put it) | MEDIUM | AC4 + the touched-file invariant: keep the `ours`/`document.body` guard and the view-change-wins ordering; all existing focus assertions stay |
| Other tests in the file share the same post-`openConfirm()` synchronous-focus shape (e.g. line 205 after `discard-attempt-note`, 211 after `discard-attempt-result`) | LOW | Fix every focus assertion that follows an async stage change, not only the two lines seen failing in CI |
| AC5's before/after counts are small samples and may not separate the two commits | LOW | Report the counts and say "too few runs to tell" when that is the honest reading |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Validation (from the source requirement — must pass before merge)
1. **Static:** `cd app && npm ci && npm run typecheck && npm test && npm run build && npm run e2e`, plus AC3's repeated runs.

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-29-discard-attempt-focus-test-deterministic.md
```

## Outcome
- **Status:** completed
- **Completed:** 2026-11-28T22:39:17Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/325
- **Branch:** feature/discard-attempt-focus-test-deterministic
- **Files changed:** 2
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 0
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** Reproduced the Discard attempt focus flake (BODY at lines 174, 187 and 211 under 24 yes processes) and named the mechanism: the passive focus effect runs in a later Scheduler task than the commit waitFor observed. The four post-async focus assertions now wait for their promised targets (test-only; component unchanged). 100/100 isolated and 3/3 full npm test passes under load. AC5: 2/50 before #324 vs 3/50 after, too few runs to tell. Phase 4.5 review PASS with 0 findings; required CI green.

## Not verified
- **CI ubuntu-latest Test (app) step** — stability measured on macOS under simulated CPU pressure (24 yes processes), not on CI itself (subtask 1)
- **Full npm test flake rate before vs after #324** — not measured; AC5 compares the isolated loop only (2/50 vs 3/50) (subtask 1)
