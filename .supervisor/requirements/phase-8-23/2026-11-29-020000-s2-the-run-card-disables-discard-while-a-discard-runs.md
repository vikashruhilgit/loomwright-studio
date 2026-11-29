# 23s-2 — The run card disables Discard while a Discard of that checkout runs

## Status: done
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/328

**As** the owner of Loomwright Studio,
**I want** a run card's Discard attempt button to be off while a Discard of that checkout is still running,
**so that** I am not offered a second Discard that the kernel will only refuse.

## Why

- 23s (PR #322) added "Discard attempt" on a parked or stranded run card. While a Discard runs, the kernel holds an in-memory per-checkout mark (`kernel/src/automate/discard-guard.ts`, `beginDiscard` / `discardRunningIn`), and a second Discard, a Resume or a Reply is refused 409 `discard_running`.
- The board's list, `GET /automate/paused-runs` (`kernel/src/gui/paused-runs.ts`, where each run's `blocked` comes from `blockOf(…)`, line 247 on PR #322's head `1c05ac68`), does not report `discard_running`. So the card's Discard button stays enabled while that checkout's own earlier Discard is still in its slow git and janitor steps. The POST is still refused and the card words the 409, so this is a rough edge, not a safety gap.
- Found by the review bot on PR #322 (LOW, below the fix floor). The owner (via the coordinator, 2026-11-29) asked for it as a follow-up item for the next run.

## Owner decisions

- 2026-11-29: report `discard_running` in `GET /automate/paused-runs`, so the Discard button disables while a discard runs.

## Acceptance Criteria

- [ ] AC1. Given a Discard of checkout C is running (the `discard-guard` mark is held for C), when the board reads `GET /automate/paused-runs`, then every run in checkout C reads `blocked: "discard_running"`; runs in other checkouts are unchanged.
- [ ] AC2. Given that `blocked` value, then the run card's Discard attempt button is disabled, and so are Resume and Reply. The card says in plain words that a Discard of this checkout is running (no raw code).
- [ ] AC3. Given the Discard ends (the mark is released, including on failure), then the next read of `GET /automate/paused-runs` no longer reports `discard_running` for C.
- [ ] AC4. The POST routes keep their own server-side checks: the 409 `discard_running` refusal stays, so the list field is a convenience, never the guard.
- [ ] AC5. `blocked`'s precedence with the existing values (`lock_settling` and the others) is stated in the code and docs, and the app's contract type (`app/src/api/contract.ts`) lists the new value.

**Tests:**
- [ ] AC6. A kernel test holds the mark for one checkout and asserts AC1 and AC3; an app test renders a card with `blocked: "discard_running"` and asserts AC2. Each new pin is shown to fail when the change is reverted.

## Non-goals
- Making the in-memory mark durable across a kernel restart (23s documents why it is safe to lose).
- Any change to what a Discard deletes.

## Priority: Low
**Rationale:** the kernel already refuses the second Discard; this only stops the card offering it.

## Validation (must pass before merge)
1. **Static:** `cd kernel && npm ci && npm test`; `cd app && npm run typecheck && npm test`; `bash scripts/check-docs.sh`.

## Depends on
none

## Touches
kernel/src/gui/paused-runs.ts
kernel/src/automate/discard-guard.ts
kernel/test/automate-discard.test.ts
app/src/api/contract.ts
app/src/screens/tasks/ParkedRunCard.tsx
app/src/screens/tasks/DiscardAttempt.tsx
app/src/screens/tasks/DiscardAttempt.test.tsx
docs/architecture/automate.md

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-11-29T00:49:22Z
- **Brief:** .supervisor/jobs/done/2026-11-29-23s-2-discard-running-blocks-card.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/328
