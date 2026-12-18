# rl3: Each requirement row shows its run state, job and PR, with its run actions

## Status: pending

**As the** owner of a Loomwright project in Studio,
**I want** each requirement row to show Running, Waiting for merge, Paused, Stopped or Done from Loomwright itself, with the job
and PR, and Stop, Resume, Reply and Retire on the row,
**so that** I see one correct row per requirement and can act on it without going to the run's page.

## Acceptance Criteria

**Happy path:**
- [ ] Given an install with the `backlog --json` per-item keys (`run_item_status`, `run_pause_reason`, `job`), when the tab
  loads, then each row's state comes from that one read, run from the active install's exact path: `running` reads
  **Running**; `awaiting_merge` reads **Waiting for merge**; a paused status with the lock held reads **Paused** with the
  reason; `escalated`, `failed` or retired reads **Stopped**; an item whose board state is `done` reads **Done**.
- [ ] Given a row whose `job` is set, then the row shows the job (brief) as soon as Launch Pad saved it, and keeps showing it
  after Done.
- [ ] Given a Done row, then it shows the merged PR and the job.
- [ ] Given a Running, Paused or Waiting-for-merge row, then it offers the actions the run's page offers for that state (Stop,
  Resume, Reply to a pending question, Retire), through the same kernel routes and the same confirm steps, never new ones.
- [ ] Given `backlog --json` covers a state, then `kernel/src/automate/run-history.ts` no longer derives that state for the
  list: one source, Loomwright's.

**Edge cases:**
- [ ] Given an install older than the release with these keys (gated on the active install's version: its capabilities or
  Studio's pin table), then Running, Waiting for merge and Paused read **In a run** with a link to the run, the job reads
  "shown from Loomwright <version>", and nothing is guessed.
- [ ] Given `backlog --json` fails or times out, then rows keep their last read, marked stale with the time.
- [ ] Given a requirement file's `## Status:` line says done while the board says otherwise, then the row follows the board.

**Error scenarios:**
- [ ] Given a session caller, when it calls a row action, then the kernel refuses it, exactly as on the run's page.

## Non-goals
- Any Loomwright change (the keys come from Loomwright's `backlog-for-clients` requirement).
- Merging from the row (the page never merges).

## Owner decisions
- 2026-12-08: Draft, Ready and Queued are Studio's own; every other state comes from `backlog --json`, never from `## Status:`.
- 2026-12-08: Done means the PR merged, not just the run ended.
- 2026-12-18: write this now, gated on the Loomwright version, saying what an older install shows (PO-ASSUME: Proceed anyway).

## Priority: MVP
**Rationale:** This is the list's whole point: one correct row per requirement.

## Assumptions
- The Loomwright release ships the keys exactly as its requirement names them; if names change, this story follows them.
- Stop, Resume, Reply and Retire already exist on the run's page and Queue tab, so the row reuses them.

## Dependencies
- Depends on: rl2; Loomwright requirement `backlog-for-clients/2026-12-08-092517-backlog-json-tells-a-client-each-items-run-state-and-job.md` (released).
- Blocks: rl4.

## Risks
- The Loomwright release slips: the older-install path is then what the owner sees, so it must be honest and useful by itself.
- Removing run-history derivations can break the Backlog and Runs tabs that share them, so only the list's use switches.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm test` maps every `run_item_status` and `run_pause_reason` value to its row
   state, covers the older-install fallback, the stale read, and `## Status:` being ignored.
2. **Static — e2e:** `app/e2e/loomwright-requirements.spec.ts` gains rows in each state from a fixture `backlog --json`, the job
   and PR on Done, and a row action reaching its confirm step (launched only through `app/e2e/electron-harness.ts`).
3. **Running system — a live row through to Done:** in `studio-sandbox` on the Loomwright release with the keys, one requirement
   goes Queued → Running → Waiting for merge → Done (after the owner's merge) on the row, with screenshots of each.

## Depends on
2026-12-18-182433-rl2-a-ready-requirement-runs-alone-through-the-projects-queue.md

## Touches
kernel/src/loomwright/requirements.ts
kernel/src/automate/run-history.ts
kernel/src/console/requirements.ts
kernel/test/d135-requirements.test.ts
app/src/screens/loomwright/RequirementsTab.tsx
app/src/screens/loomwright/requirements-api.ts
app/src/screens/loomwright/RequirementsTab.test.tsx
app/e2e/loomwright-requirements.spec.ts
