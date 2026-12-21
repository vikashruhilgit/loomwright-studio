# D71a: Discard attempt refuses when it would lose work the owner can't see

## Status: pending

**As the** owner discarding an abandoned `/automate` attempt from Tasks,
**I want** Discard attempt to refuse when the branch or its worktree holds work that exists only on this Mac (uncommitted files, or commits that are not on the remote branch the card shows), and to tell me what that work is,
**so that** throwing away an attempt I've given up on never also throws away edits or commits I didn't know were there.

## Acceptance Criteria

**Happy path:**
- [ ] Given an attempt branch whose local tip equals its remote branch tip, whose worktree (if any) is clean, and which has no open PR, when the owner runs Discard attempt, then it deletes as it does today (an unmerged attempt can still be discarded).
- [ ] Given an attempt branch whose worktree has uncommitted or untracked changes, when Discard attempt is planned, then it is refused and the refusal names how many files and the first few paths.
- [ ] Given an attempt branch with commits that are not on its remote branch (including a branch with no remote branch at all, D71 "no upstream counts as unsaved"), when Discard attempt is planned, then it is refused and the refusal names how many commits and the newest one's subject.

**Edge cases:**
- [ ] Given the check passed when the card was shown, when the worktree or branch changes before the owner confirms, then the check runs again right before the delete and refuses on the new state (D71: the check runs twice).
- [ ] Given every existing refusal (base branch, `main`, `origin/HEAD`'s branch, a checked-out branch, `pr_named`, `pr_at_tip`, `not_run_file_branch`, a tip that moved since the plan), then each still refuses exactly as today.

**Error scenarios:**
- [ ] Given the check can't run (a git command fails, the worktree path is unreadable, the remote can't be read), then Discard attempt is refused with that reason — fail closed, never deleted.

**UI:**
- [ ] Given a refusal from this check, then the Discard attempt card shows it in the card's existing refusal text, with no new UI element. If showing it needs a new element, that element gets a mockup the owner approves first (D9), in a separate story.

## Non-goals
- Janitor-delegated delete rows (Cleanup tab, `actJanitor`): their no-loss check belongs to Loomwright's janitor `act` (proposal §2) and stays there.
- Applying D71's "PR merged only" rule to Discard attempt (the owner kept discard for unmerged attempts).
- Disk cleanups (D133 already declares its D71 checks) and storage rows (report-only).

## Owner decisions
- 2026-12-21 (/product-owner session): gate Studio's own delete rows; Discard attempt keeps working on unmerged branches but refuses when it would lose unsaved work (uncommitted files, or commits pushed nowhere), and its card shows the evidence. Janitor rows stay with the Loomwright check. This narrows D71 for Discard attempt and needs a D-number (next free: D170) recorded in DECISIONS.md in the same PR.

## Priority: MVP
**Rationale:** OPEN_QUESTIONS lists D71 as not built; Discard attempt is the one Studio-owned delete of git work, and today it doesn't look for local-only commits or uncommitted files.

## Assumptions
- "Remote branch the card shows" is the `origin/<branch>` that `deleteRemoteBranch` would delete; commits reachable from another remote ref still count as saved.
- The D133 disk-clean checks (`kernel/src/health/disk/clean.ts`) are the pattern to follow: a check at the ask and again at the act.

## Dependencies
- Depends on: none
- Blocks: none

## Risks
- A stale remote-tracking ref could make a pushed branch look unpushed; the check should fetch the one branch or read `ls-remote` and fail closed if it can't.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm test` passes, including new cases in `kernel/test/automate-discard.test.ts` on a real temp git checkout with a bare `origin` (dirty worktree, local-only commits, no remote branch, clean-and-pushed, state change between plan and act, git failure).
2. **Static — app tests and types:** `cd app && npm test` and `npm run typecheck` pass (`DiscardAttempt.test.tsx` shows the refusal text).
3. **Running system — a real refusal:** on the installed app, Discard attempt on an attempt branch with one local-only commit is refused with that commit named, and the branch still exists afterwards.

## Depends on
none

## Touches
kernel/src/gui/discard-attempt.ts
kernel/src/loomwright/attempt-branch.ts
kernel/src/automate/discard-guard.ts
kernel/test/automate-discard.test.ts
app/src/screens/tasks/DiscardAttempt.tsx
app/src/screens/tasks/DiscardAttempt.test.tsx
app/src/api/contract.ts
docs/DECISIONS.md
docs/OPEN_QUESTIONS.md
