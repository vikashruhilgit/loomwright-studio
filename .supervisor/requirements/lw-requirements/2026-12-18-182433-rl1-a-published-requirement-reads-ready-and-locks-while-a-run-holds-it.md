# rl1: A published requirement reads Ready, and it can't be replaced while a run holds it

## Status: pending

**As the** owner of a Loomwright project in Studio,
**I want** each requirement on the Requirements tab to show whether it is a Draft or Ready, and the tab to refuse replacing a
requirement that a run has queued or is working on,
**so that** I accept exactly the text that runs, and a queued or parked run never picks up text it didn't plan against.

## Acceptance Criteria

**Happy path:**
- [ ] Given a requirement file that is in the checkout but not on the meta branch (or differs from the meta copy by blob id),
  when the Requirements tab loads, then its row reads **Draft** and offers no Run.
- [ ] Given a requirement published to the meta branch that no unfinished run file lists unchecked and no kernel-queued run's
  plan names, when the tab loads, then its row reads **Ready**.
- [ ] Given a requirement that an unfinished run file lists unchecked in `## Queue`, or that a kernel-queued `automate_run`'s
  plan names, when a D135 conversation's `meta-publish` card would push that path, then the card says the requirement is locked
  and which run holds it, and Allow is refused. Other paths in the same publish are not affected, or the whole publish is
  refused with that reason: whichever form the kernel's held-step check can do safely, as long as the locked file is never
  pushed.
- [ ] Given a locked requirement, when the owner opens Discuss, then the conversation starts and the thread says the lock holds
  until that run is Done or Retired.
- [ ] Given the run that held it ends Done or Retired, when the tab reloads, then the lock is gone and a publish of that path is
  allowed again.
- [ ] The accepted D153 row is added to `docs/DECISIONS.md` in this PR, from `_DECISION-D153-requirement-list-draft.md` as the
  owner approved it.

**Edge cases:**
- [ ] Given a run file the kernel can't read, when the lock is checked, then it fails closed: the publish is refused with
  "run state can't be read".
- [ ] Given a requirement listed in two runs, then the lock holds until neither still has it unchecked.

**Error scenarios:**
- [ ] Given a session caller, when it calls any route that lifts or bypasses the lock, then the kernel refuses it (the lock
  has no owner override route at all).

## Non-goals
- Any Loomwright change.
- A Studio-side editor for requirement text (Loomwright's `/product-owner` writes it, D135).
- Row run states past Queued (rl3).

## Owner decisions
- 2026-12-08: the Update lock holds from Queued until Done or Retired, not only while a run is live.
- 2026-12-18: accepting a requirement is the D135 publish card. Ready means published.

## Priority: MVP
**Rationale:** Without Ready and the lock, a run can start on unaccepted text, or switch to new text mid-plan.

## Assumptions
- D135's publish card is the one place the meta branch is written from Studio, so guarding it covers every replacement
  Studio makes. A replacement made outside Studio (a terminal push) is not guarded.
- "Queued" as rl2 writes it is a kernel-queued `automate_run` event whose plan names the file (`kernel/src/automate/run-queue.ts`).

## Dependencies
- Depends on: none.
- Blocks: rl2, rl3, rl4.

## Risks
- `meta-publish` takes its paths from a temp file (`--paths-from`). If the held step's payload doesn't name the paths, the
  check has to read that file before the card is decided. Reading it is fine, but the file must be matched against the bytes
  that actually run.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm test`, with new cases for Draft and Ready, a lock from a queued run file, a lock
   from a kernel-queued run, release on Done and on Retired, fail-closed on an unreadable run file, and a two-run lock.
2. **Static — app tests:** `cd app && npm test` covers the Draft and Ready labels and the locked card text.
3. **Running system — the lock refuses a live publish:** in `studio-sandbox`, queue a run for a published requirement, ask a
   conversation to republish it, and screenshot the refused card; after Retire, the same publish is allowed.

## Depends on
none

## Touches
docs/DECISIONS.md
kernel/src/loomwright/requirements.ts
kernel/src/loomwright/requirement-threads.ts
kernel/src/console/requirements.ts
kernel/test/d135-requirements.test.ts
app/src/screens/loomwright/RequirementsTab.tsx
app/src/screens/loomwright/RequirementThread.tsx
app/src/screens/loomwright/RequirementsTab.test.tsx
