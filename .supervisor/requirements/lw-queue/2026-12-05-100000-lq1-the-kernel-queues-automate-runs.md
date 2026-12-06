# lq1 — The kernel queues `/automate` runs: one per checkout, first-in, owner-reordered, never preempted

## Status: pending

**As the** owner,
**I want** every `/automate` run I start (or a ticket playbook starts) to wait its turn in one queue instead of being refused when its checkout is busy,
**so that** I can start several runs, decide which goes next, and have them run one per repo while different repos run side by side.

## Why
- Today a second run on a busy checkout is dropped, not queued: `handleAutomateRun` returns a stored skip (`run_live: …`, `run_session_live: session N`) at `kernel/src/automate/launch.ts:777`, `:781`, `:789`, and a skip is a done step that never runs again (`skip` at `:682`). The cockpit's `automate` command is likewise refused `run_live` (`kernel/src/loomwright/actions.ts` header, AC10; `exclusive: true` at `kernel/src/loomwright/cockpit-contract.ts:430`).
- What `event_queue.priority` (migration 13) is: the loop's dispatch order across ALL event kinds (messages, wake-ups, runs) in three levels, `high`/`normal`/`low` then id (`nextPendingRow`, `kernel/src/loop/queue.ts`; `docs/architecture/queue.md` §Order). It decides which pending event the loop handles next in a tick, not which run waits for a checkout. It fits "run next" only coarsely (one `high` level, shared with every other event kind) and cannot express an arbitrary order, and the owner refused numeric priority levels. Finding: the queue itself should reuse `event_queue` (a queued run IS a pending `automate_run` message event, so there is no second queue), but the run order needs its own owner-set position; `priority` is left for dispatch. See Proposed decision.
- Owner, 2026-12-04/05: "i can start multiple automate they can get into queue, also there will be a way to assign priority … which one will run next."

## Acceptance Criteria
- [ ] Given a checkout whose Loomwright run state reads live, unreadable, or held by a parked run, or with a live kernel run session, when a run launch (`backlog` or `resume`, from a ticket playbook or a manual start) is handled, then it is not skipped: its event stays `pending`, recorded once as queued (`event_parked` reason `run_queued`, or an equivalent the plan names), and it starts when the checkout frees. A `continue` (D47) and a `merge_parked` launch for the run that holds the checkout are not queued behind other runs (they are that run's own steps).
- [ ] Order: within the queue, runs start first-in (enqueue order) by default. The owner can move a queued run to any position or "run next" through an owner-only route; no route or kernel tool lets a session change the order (invariant 3), the LW Manager's included: a crew member may only file a "run next" suggestion the owner sees and accepts or ignores (the suggestion tool is lq3's). No numeric priority levels exist. Ticket-playbook runs (D44) and manual starts share the one order.
- [ ] Never preempt: a reorder only changes what starts next. A running run, or one parked holding its checkout, is never stopped, paused or bypassed by the queue.
- [ ] Concurrency: at most one run per checkout at a time (Loomwright single drain, D46's lock rule unchanged, never `--force-unlock`, invariant 4). Runs in different checkouts start side by side up to an owner-set limit of runs at once, stored as an inspectable setting with an owner-only route. While unset, the kernel starts one run at a time, and every read answers the limit as `unset` so the owner sees it is not yet his choice (owner decision 2026-12-05).
- [ ] A parked run that holds its checkout (paused, lock held) is reported as blocking that checkout's queue, with the run id and why, until the owner resumes, retires or merges it.
- [ ] Pause all (owner's or the away setting's, D51) holds the queue: no queued run starts while paused, and the release lets them start in order. D51 is unchanged.
- [ ] Budgets: every queued run is admitted by the session manager when it starts (tokens per day and sessions at once, D24); an admission refusal parks it in place, keeping its position, as today.
- [ ] A read route answers the queue per checkout and overall: running, queued (position, source: playbook or manual, what it runs), blocked-by-parked-run, and the limit with its set/unset state. Run-file text is data, shown cleaned (invariant 3).
- [ ] A run that stops on Loomwright's one-item-per-session stop is not finished: when a kernel run session ends with `stop: "same_session"` (Loomwright 18.7.1 `scripts/automate-next-step.sh:1835`, message "… Start a NEW Claude Code session and run /automate --resume there to pick <next item> …"), the kernel queues one `resume` launch of that run (lq1's queue, every Resume check applied) instead of recording the run as done. Once per stop; it survives a restart without a second resume.
- [ ] Removing a queued run (owner-only) marks its event done with reason `dequeued_by_owner`; nothing else removes one.
- [ ] A kernel restart keeps every queued run and its position (the state is on disk, invariant 2).

## Non-goals
- Numeric priority levels, priority per playbook for runs, or a starvation guard.
- Changing `event_queue.priority`'s meaning for other events, or D51's away setting.
- Any app UI (lq5).
- `--parallel` lanes (D40 still forbids them in kernel sessions).

## Owner decisions
- 2026-12-05: Concurrency is parallel across repos: one `/automate` run per repo checkout at a time (Loomwright single drain, D46 run lock; never work around it, invariant 4); different repos run side by side up to an owner-set limit of runs at once. The kernel ships no default limit (invariant 1).
- 2026-12-05: Ordering is first-in by default, plus owner reorder / "run next". No numeric priority levels. Ticket-playbook runs (D44) and manual starts share ONE queue/order. Reuse `event_queue.priority` where it fits rather than inventing a second queue.
- 2026-12-05: Never preempt: priority only decides what starts next; a running run finishes or parks first.
- 2026-12-05: Run limit while unset: one at a time.
- 2026-12-05: Limits (tokens, sessions at once) are per crew member (D24); each queued run is admitted against the crew member it is attributed to.
- 2026-12-05: The LW Manager may propose "run next" but never reorders the queue; the order is the owner's.
- 2026-12-05: The away setting (D51) stays as is (off by default); a Pause all from it also holds the queue.
- 2026-12-05 ("Yes, update it"): until Loomwright's `after_merge: continue` exists, a run that stops with "start a NEW session … /automate --resume" is queued by lq1 as a resume, not treated as finished.
- 2026-12-06 ("Approve, drop same_session"): D55 approved and recorded in `docs/DECISIONS.md`, without the `same_session` clause. Loomwright 18.7.1-18.9.1 never makes that stop under `--inline-phases` (`ns_same_session_check` returns early on `ns_fresh`, `scripts/automate-next-step.sh`; `skills/automate-loop/SKILL.md`: "no check under `--inline-phases`"), and every kernel run uses `--inline-phases`, so the AC "a run that stops on Loomwright's one-item-per-session stop … the kernel queues one `resume`" is closed as cannot-occur, not built. Revisit if kernel runs drop `--inline-phases`. This supersedes the 2026-12-05 ("Yes, update it") line above for lq1.
- 2026-12-06: lq1 and lq2 ship as two stacked PRs (lq1 against `main`, lq2 on lq1's branch).

## Proposed decision (approved 2026-12-06 as D55, less the `same_session` clause; see Owner decisions)
**D55 (proposed): the kernel queues `/automate` runs on `event_queue`; the order is an owner-set position, not `priority`.** A run launch that cannot start because its checkout is busy stays a pending `automate_run` event (parked `run_queued`), not a stored skip. A run that stops `same_session` is queued as its own `resume`. Order is enqueue order unless the owner sets a position (a new nullable column or small table, one migration, append-only); `priority` stays the loop's dispatch order for all events. Runs across checkouts start up to the owner's limit; unset ⇒ one at a time (owner, 2026-12-05). Only the owner changes the order. Supersedes, for run launches only, the stored `run_live` / `run_session_live` skip in `launch.ts` and the cockpit `automate` command's `run_live` refusal. Alternatives: (a) `priority = 'high'` as "run next" (no arbitrary reorder; reorders against every other event kind); (b) a separate run-queue table (a second queue beside `event_queue`, which the owner asked to avoid).

## Assumptions
- New files in Touches (verified absent): `kernel/src/automate/run-queue.ts`, `kernel/src/gui/run-queue.ts`, `kernel/src/store/migrations/030_automate_run_queue.ts` (029 is the latest migration), `kernel/test/automate-run-queue.test.ts`. Every other path exists.
- A kernel run launch already re-checks every condition when its event is handled (`handleAutomateRun`), so a parked-then-redelivered launch is safe to run late.
- `event_parked` with a `not_before` (or a wake on checkout free) is the existing park mechanism (`docs/architecture/queue.md`, `docs/architecture/pause.md` release wake).
- Depends on Loomwright (index §"Depends on Loomwright", f): the `same_session` resume rule stands until Loomwright's profile `after_merge: continue` exists; when it does, the plan re-checks whether that stop still happens. The stop's exact shape was read in the 18.7.1 install, not seen on a live kernel run; the plan pins it with a fixture copied from that line.

## Risks
- A run queued behind a parked run waits until the owner acts; the read route must make that obvious or the queue looks stuck.
- Starting a queued run hours later uses the playbook version / model at launch, not at enqueue; the existing `pausedPlaybook` rule applies.

## Validation (must pass before merge)
1. **Static — kernel suite:** `cd kernel && npm test`, with new tests for: a busy checkout queues instead of skipping; FIFO; owner reorder and run-next; two checkouts start side by side under limit 2 and one at a time while unset; no preemption; a parked run blocks only its checkout; Pause all holds the queue; restart keeps positions; no session route or tool changes the order; a `same_session` stop queues one `resume`, not a done run.
2. **Running system — two repos, three runs:** on the owner's kernel, start two runs on studio-sandbox and one on a second checkout with the limit set to 2: the second sandbox run reads queued behind the first, the other checkout's run starts at once, and the queued run starts by itself when the first ends or parks and is resumed. With a two-item backlog, the run's first session stops `same_session` after item 1 and the kernel queues its resume, which picks item 2 in a new session.

## Depends on
none

## Touches
kernel/src/automate/launch.ts
kernel/src/automate/run-state.ts
kernel/src/automate/run-queue.ts
kernel/src/loop/queue.ts
kernel/src/loop/loop.ts
kernel/src/loomwright/actions.ts
kernel/src/gui/run-queue.ts
kernel/src/gui/index.ts
kernel/src/store/migrations/030_automate_run_queue.ts
kernel/src/store/migrations/index.ts
kernel/test/automate-run-queue.test.ts
kernel/test/automate-launch.test.ts
kernel/test/loop-queue-priority.test.ts
app/src/api/contract.ts
docs/architecture/queue.md
docs/architecture/automate.md
