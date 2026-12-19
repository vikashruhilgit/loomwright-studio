# lq9: Add a plan's items to the running run (D157)

## Status: parked

**Parked until** the Loomwright PR that ships `automate-queue-add` merges (owner, 2026-12-19: "Don't build the Studio UI yet").
Unpark with `## Status: pending` once that release is installed.


**As the** owner of a Loomwright project in Studio,
**I want** an **Add to the running run** control beside **Queue after it** on a plan, while a parallel run is live in that checkout,
**so that** the live run's free lanes take that plan's items, instead of the plan waiting for the whole run to finish.

## Acceptance Criteria

**Happy path:**
- [ ] Given a live `--parallel N` run (N > 1, `running`) in the workspace's checkout, and an install that declares
  `automate-queue-add`, when the owner opens a plan row on Automate runs (or the Queue tab's plan list), then the row offers
  **Queue after it**, which is today's Start, and **Add to the running run <run_id>**.
- [ ] Given the owner clicks Add, then a confirm step lists the items that will be sent (the plan's not-done items, in plan
  order), the live run, its lanes in use, `K of N`, and its limit. One owner click sends it.
- [ ] Given Loomwright answers `added`, then the row reads "Added k items to <run_id>". Each item shows Loomwright's `fill`
  word: "can start at the next fill", or "waits: <Loomwright's reason>". The run's lanes and Queue reads refresh.
- [ ] Given the Queue tab card of that run, then each added row shows an **Added <date>** badge, read from the run's
  `queue-add:` Progress lines. The Automate runs row's lane summary counts the new items like any other.

**Owner only:**
- [ ] Given a request carrying the session marker (`x-studio-session`) to the queue-add route, then it is refused
  `403 session_refused` before routing, its body unread. A kernel test pins it.
- [ ] Given a scan of tools, `studio` subcommands and charters, then none names the route or the action. A scan test pins
  this, as for D55.
- [ ] Given the project's Automate mode set to Ask or Auto, then Add is still the owner's own click every time. It never goes
  through an approval card that the Manager could answer.

**Fallback and refusals:**
- [ ] Given an install whose contract doesn't declare `automate-queue-add`, then Add is absent, and the row says "This
  Loomwright can't add to a live run yet: Queue after it."
- [ ] Given a sequential run, a wave run, or a run that isn't `running` (paused, held, parked), then Add is absent, and the row
  says why in plain words. Queue after it stays.
- [ ] Given Loomwright refuses some items (`refused`), then each is listed with Loomwright's words, and an unknown code is shown
  escaped, never guessed. Nothing is retried. Because Loomwright's add is all or nothing per call, the row offers "Add the
  other k items", which sends only the items that weren't refused.
- [ ] Given `run_busy`, then the row says "The run is busy for a moment: try again." There is no automatic retry loop.
- [ ] Given the answer reports items past the run's limit, then the row says so in Loomwright's words. Studio doesn't raise
  the limit.

**Edge cases:**
- [ ] Given the live run finishes between the page read and the click, then Loomwright's `run_not_live` is shown, and the row
  offers Queue after it.
- [ ] Given a meta-branch checkout (branch mode), then Loomwright's "push it to the metadata branch first" refusal is shown as
  is.

## Non-goals
- Adding to a run in another checkout, or to a finished run.
- Reordering or removing rows of a live run.
- Any Studio write to a run file, or any lane start.

## Priority: MVP
**Rationale:** Free lanes on the live run sit empty while plans wait (D55).

## Dependencies
- Depends on: the Loomwright requirement `a-live-run-takes-more-items-while-it-has-free-lanes`, released with the action
  declared in `capabilities.json`.
- Related: `lw-requirements` rl2. Adding a single requirement from the Requirements tab is the same route with one item;
  owner, 2026-12-19: later, not in this change.

## Risks
- The owner may expect a lane to start. When the added items share the run's hotspot files, they wait. The per-item `fill`
  reason has to be on screen, not behind a disclosure.
- Studio's `coordinator-wake.ts` mirrors `lane-wait`'s events. The new `queue <k> added` event must be added there in the same
  Studio change, or the kernel never wakes a coordinator for it, and it's a reason the coordinator's live session doesn't
  stand down.

## Validation
1. Kernel: route tests for the 403, the argument shape (no `--force-unlock`, no flag beyond the contract's `args`), the contract
   detection both ways, and the Progress-line reader for **Added**.
2. App: tests for the control present and absent (each reason), the confirm step, added and refused rendering, and partial
   retry.
3. e2e: the plan row with a live parallel run, light and dark screenshots.
4. Live case: on the owner's next parallel run, add one plan, and paste the run's `fill:` lines before and after, and the
   `queue-add:` line, into the PR.

## Owner decisions
- 2026-12-19: option A (Loomwright adds the items; Studio only offers it). The drafted defaults are accepted: items past the
  limit are added with a warning; wave and sequential runs are refused; an item in another unfinished run is refused; a busy
  run answers "try again" after Loomwright's 60 s wait. A single requirement from the Requirements tab comes later.

## Depends on
none

## Touches
kernel/src/console/loomwright.ts
kernel/src/api/server.ts
kernel/src/loomwright/cockpit-contract.ts
kernel/src/loomwright/coordinator-wake.ts
app/src/screens/loomwright/PageStart.tsx
app/src/screens/loomwright/AutomateRunsTab.tsx
app/src/screens/loomwright/QueueRuns.tsx
app/src/api/contract.ts
docs/architecture/automate.md
