# rl2: A Ready requirement runs on its own through the project's queue

## Status: pending

**As the** owner of a Loomwright project in Studio,
**I want** a Run button on a Ready requirement that starts it as a one-item `/automate` run through the project's existing queue,
**so that** I can run one requirement without writing a plan, and Stop, Resume, Reply, Retire and merge-check all work on it
the same as on any other run.

## Acceptance Criteria

**Happy path:**
- [ ] Given a Ready row, when the owner clicks Run and confirms, then the kernel writes a one-line `_BACKLOG` plan naming that
  requirement, using the same writer the ticket path uses (`kernel/src/automate/tickets-to-items.ts`), and queues
  `/automate --backlog <plan> --inline-phases` through the existing run queue (D55), never `--parallel` (D60: one item) and
  never `--auto-merge`.
- [ ] Given that start, when the tab reloads, then the row reads **Queued** until Loomwright's run file claims the item.
- [ ] Given another run holds the project's checkout, when the owner clicks Run, then the new run waits in the queue, and the
  row says it waits behind that run.
- [ ] Given a run parked `awaiting_merge` (lock released), when the owner runs another requirement, then it starts beside it.

**Edge cases:**
- [ ] Given a Draft row, then it has no Run, and the kernel refuses a Run request for a path that isn't published.
- [ ] Given a requirement that is already queued or running in another run, when the owner clicks Run, then the confirm step
  says so and names that run (D153 rule 5: allowed, first merge wins).
- [ ] Given the kill switch is engaged, then Run is refused with that reason.

**Error scenarios:**
- [ ] Given a kernel-started session, when it calls the Run route, then the kernel refuses it (owner-only, as D135's routes).
- [ ] Given the plan can't be written (checkout unreadable, path outside `.supervisor/requirements/`), then nothing is queued
  and the row says why.

## Non-goals
- A free-text args box.
- Running from a bare `/autonomous` (D153 rule 3).
- Changing the ticket path (ticket ids keep today's path and the same queue).
- Merging.

## Owner decisions
- 2026-12-08: one start command for both cases, `/automate --backlog <plan>`, with one requirement as a one-item plan.
- 2026-12-08: parallel only with two or more open items (D60), and one queue per project (D55).

## Priority: MVP
**Rationale:** It is the core of the list: describe, accept, then run.

## Assumptions
- The ticket-path writer can write a plan for an existing requirement path without a ticket. If it can't, a sibling writer in
  the same module renders the same `_BACKLOG` shape.

## Dependencies
- Depends on: rl1 (Ready state).
- Blocks: rl3.

## Risks
- Plan files pile up in `.supervisor/requirements/`. They need one folder the Backlog tab already lists.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm test` covers the one-line plan, the invocation shape (no `--parallel`, no
   `--auto-merge`), queue wait, starting beside an `awaiting_merge` park, and refusals for Draft, kill switch and session callers.
2. **Static — app tests:** `cd app && npm test` covers Run on Ready only and the confirm text when the requirement is already in
   another run.
3. **Running system — one live run:** in `studio-sandbox`, Run a Ready requirement, see Queued, then a real run reach a PR; the
   run file and plan path are pasted in the PR.

## Depends on
2026-12-18-182433-rl1-a-published-requirement-reads-ready-and-locks-while-a-run-holds-it.md

## Touches
kernel/src/automate/tickets-to-items.ts
kernel/src/automate/launch.ts
kernel/src/automate/run-queue.ts
kernel/src/console/requirements.ts
kernel/test/d135-requirements.test.ts
app/src/screens/loomwright/RequirementsTab.tsx
app/src/screens/loomwright/requirements-api.ts
app/src/screens/loomwright/RequirementsTab.test.tsx
