# The Discard attempt focus tests pass on every run

## Status: ready

**As** the owner of Loomwright Studio,
**I want** `app/src/screens/tasks/DiscardAttempt.test.tsx`'s focus tests to give the same result on every run,
**so that** a red `app` check means a real problem, not a race in the test.

## Why

- The `Test (app)` step (`npm test`, vitest under jsdom) failed in this file on two runs whose changes do not touch it. Both failures are focus assertions in `describe("Keep it, and the button being off")`:
  - 2026-11-28, run 46178723952 on #322 (23s): `focus is never dropped: each stage change moves it to the control that replaced the pressed one`.
  - 2026-11-28, #323's first `app` run (run 46184755564, attempt 1), a test-only e2e fix: `Keep it sends nothing and closes the confirm, focus back on Discard attempt`, with `AssertionError: expected <body><div>…(1)</div></body> to be <button …(5)>…(1)</button>`. Focus was on `body`, not the expected button.
- The same file passed 5/5 locally (macOS) and passed on the re-run of the #323 job, so the failure is intermittent.
- The root cause is not known yet. Both tests assert `document.activeElement` straight after an action. The confirm opens through an async plan read (`waitFor` on `discard-attempt-confirm`). If focus moves in an effect or after a re-render, a synchronous `expect` can run before it lands, and focus is still on `body`. This is a hypothesis to confirm, not a finding. Rule: a defect claim becomes a fix only after a failing test or an observed run. The CI runs above are the observed failures. The mechanism still has to be reproduced.

## Acceptance Criteria

- [ ] AC1. The root cause is reproduced and named: a run that fails the same way, for example under CPU load, with `--sequence.shuffle`, or with a forced delay. The PR says which mechanism (effect timing, the async plan read, test ordering or leaked state, jsdom focus) and shows the failing output.
- [ ] AC2. The fix removes the race at its source. If the test is wrong, it waits for the focus the screen promises. If the component is wrong, the screen moves focus in a way the test can rely on. It is never a retry, a longer timeout, or a skipped test.
- [ ] AC3. The file passes 20 times in a row under CI-like conditions. Use `npx vitest run src/screens/tasks/DiscardAttempt.test.tsx` in a loop, plus the whole `npm test` at least 3 times, ideally with the same reproduction pressure as AC1. The run counts go in the PR.
- [ ] AC4. The owner's focus behaviour is unchanged: each stage change still moves focus to the control that replaced the pressed one, and Keep it still returns focus to Discard attempt. Any component change keeps the existing assertions or makes them stronger.

## Non-goals
- Changing the Discard attempt flow or its copy.
- Any kernel change.

## Priority: Medium
**Rationale:** it turns unrelated PRs' `app` check red, the same cost as the schedules flake (#323).

## Validation (must pass before merge)
1. **Static:** `cd app && npm ci && npm run typecheck && npm test && npm run build && npm run e2e`, plus AC3's repeated runs.

## Depends on
none

## Touches
app/src/screens/tasks/DiscardAttempt.test.tsx
app/src/screens/tasks/DiscardAttempt.tsx
