// D124: one supervisor of a parallel `/automate` run's coordinator wakes. Each state transition has exactly one owner,
// and every wake carries its reason.
//
// Before D124 six parts of the kernel each queued a resume of a run's coordinator through `queueCoordinatorWake`, each
// with its own gates. Two of them could act on the same transition, and nothing stopped that:
//
// | Where (file) | What triggers it | `by` on the wake |
// |---|---|---|
// | `./coordinator-wake.ts` `applyWake` | the lane watch: a lane or wave key that `lane-status --json` reads (D63), a merged wave or per-PR lane under Loomwright's resume claim (D69, D118), a D81 re-arm after a kernel restart | none |
// | `../sessions/run-steps.ts` `settle` | a kernel run step ends: wave-build, lane-wait, ... (D95, D110, D114) | `run_step` |
// | `./lane-watchdog.ts` `watchLanes` | a lane's wait that nothing acted on for the owner's period (D87, D113) | `watchdog` |
// | `./lane-watchdog.ts` `settleWatchdogCards` | the owner's yes on a watchdog card | `watchdog_card` |
// | `./run-stall.ts` `settleStallCards` | the owner's yes on a stall card (D91) | `run_stall_card` |
// | `../sessions/step-loop.ts` `settleStepLoopCards` | the owner's yes on a step-loop card (D98, D101, D108) | `step_loop_card` |
// | `../sessions/run-login.ts` `retryRuns` | the owner's Retry, or a working login, on a run-login card (D102) | `run_login_card` |
// | `./run-refill.ts` `watchRunRefill` | a per-PR run with a free lane and an item `lane-fill --starts` says can start now, its coordinator ended (D159) | `refill_watch` |
// | `./actions.ts` `joinLiveRun` | the owner's start added items to a live run and Loomwright's `queue_added` fire resumed its coordinator under its claim, with the kernel as host launcher (D170) | `queue_add` |
// | `./lane-parallel.ts` `changeLaneParallel` | the owner raised a live per-PR run's lane count and Loomwright's `parallel_raised` fire resumed its coordinator under its claim, with the kernel as host launcher (D175) | `lane_parallel` |
// | `./update-wake.ts` `watchUpdateWake` | a newer Loomwright was installed while a lane of the run was already stuck (D209) | `loomwright_update` |
//
// Outside the kernel's wakes, the owner's Resume and Reply (`../gui/paused-runs.ts`, `../automate/escalation-card.ts`)
// and the update hold's resume (`./update-hold.ts`) queue their own launches. They are the owner's or the hold's, not a
// transition the kernel watches, and they stay where they are. Loomwright's own merge watcher resumes through its claim
// (D118's residual).
//
// The doubles found (live and in the tests of D124):
// - A lane enters a coordinator state (`scope_hold`, `stalled`, ...). Two owners reported it: the lane watch's key, and
//   the end of the `lane-wait` step the coordinator had armed, which exits as soon as a lane changes. Whichever woke
//   first, the other waited while that coordinator was live, then woke a second one for the same lane event. D101's
//   `no_progress` chain was the symptom: well lane-wait ends that "woke 3 coordinators in a row with nothing moving".
// - A watchdog or stall card the owner approved after a wake had already come. D103 withdraws a PENDING card once a
//   wake comes, but the settle reads the decided cards first, so a yes given after that wake queued a second one.
// - The lane watchdog's wake one second after a wave-build exited (D113, the duplicate rebuild): a timer standing in
//   for the step's own end-wake.
//
// The owners (`WAKE_OWNERS`), one per transition:
// - **A lane or wave event** belongs to the lane watch. A `lane-wait` step that ends well with only lane states, idle or
//   timeout in its output is a report of lane events, so it defers to the lane watch (`settled: lane_event`) and wakes
//   nothing itself. The lane watch reads the same `lane-status --json` every `LANE_WATCH_MS`, and its seen ledger already
//   wakes once per event (D63, D106). A `relaunch` or `deliver` row, a question, or an unknown line is news lane-status
//   does not show, so that end keeps its own wake.
// - **A kernel step's end** belongs to the step check. Only its wake carries the step's result (D114's note).
// - **The owner's yes on a kernel card** belongs to that card's settle. A watchdog or stall card's yes is covered once
//   a wake came after the card was asked (D103's own premise, `wakeSince`), so it wakes nothing more.
// - **"Nothing acted for N minutes"** belongs to the lane watchdog, and only as the backstop: it yields to anything
//   else that acts or is coming (`backstopYield`: a queued launch, a live run session, a held run lock, a kernel step
//   not yet seen to end, D113).
// - **A free lane with items that can start now** (D159) belongs to the refill watch, and only after the coordinator ended
//   (`wakeBlock`). It does not yield to an open `lane-wait` step: that step waits for lane events, never a free slot. Its
//   transition is the set of items, so an unchanged set wakes once.
// - **A Loomwright update installed while a lane was stuck** (D209) belongs to the update wake, once per version and run.
//   The lane's own events stay the lane watch's: this one is about the install, and names no lane key.
// - **The owner's start that joined a live run** (D170) belongs to the start. Loomwright's own `queue_added` fire decides
//   the resume (it probes the run lock and takes its claim); the kernel is only its host launcher, one wake per start
//   (`queue-add <cockpit run>`), and it is the owner's own action, so D162's limit never holds it.
// - **The owner's raise of a live run's lane count** (D175) belongs to the Lanes page's Change, as D170's start: its
//   `parallel_raised` fire decides the resume, one wake per press (`lane-parallel <event at>`), never held by D162.
// - **The owner's Continue on a stalled lane** (D123) belongs to the Lanes page's route. Each click is its own
//   transition (`continue <event>`), so it is never a duplicate of a lane state the lane watch already saw. A coordinator
//   whose process died mid-turn is a lane-watch key (`coordinator <id> killed`), so the lane watch owns that wake.
//
// `requestWake` is the one door. In order: the owner check (a part asking for a transition it does not own is a
// programming error and throws); the dedupe (`transition` already woken for, `duplicate`); the join (a launch of the
// run is queued: it carries this transition too, `joined`); the cover (a card's yes after a wake came, `covered`); then
// the one `queueCoordinatorWake`. Every record it writes carries `owner`, `transition` and `reasons`: the kernel's own
// words for why, which the woken coordinator reads in its run note (`wakeReasonNote`, D118). The callers keep their
// own blocks (`wakeBlock`, D102's and D108's holds, Manual mode, the kill switch), because each reacts to a block in its
// own way: the lane watch records nothing, a step's end waits or tells the owner, the watchdog asks a card.
//
// `by` stays as it was on every wake (a lane-watch wake has none), because D98/D101's chains read a wake with keys and
// no `by` as news, and D103 names a wake by its `by`.

import { readActiveRunState } from "../automate/retired-runs.js";
import { liveRunSessions } from "../automate/run-queue.js";
import { appendEvent } from "../loop/internal.js";
import { resolvedPath } from "../protected-paths.js";
import { openRunStepsOf } from "../sessions/run-steps.js";
import { askedEventOf, wakeSince } from "../sessions/kernel-cards.js";
import type { Store } from "../store/store.js";
import { COORDINATOR_WAKE_EVENT, queueCoordinatorWake, queuedLaunchOf } from "./coordinator-wake.js";
import type { LaneRunRow } from "./lane-watch.js";
import { holdRepeatWake } from "./wake-stop.js";

/** Who may wake a run's coordinator, each for its own transition. */
export type WakeOwner = "lane_watch" | "run_step" | "watchdog" | "watchdog_card" | "run_stall_card" | "step_loop_card" | "run_login_card" | "owner_continue" | "refill_watch" | "queue_add" | "lane_parallel" | "loomwright_update";

/** The transitions, each with its one owner, what it is, and whether a wake that came after it covers it. */
export const WAKE_OWNERS: Readonly<Record<WakeOwner, { readonly transition: string; readonly covered_by_later_wake: boolean }>> = Object.freeze({
  lane_watch: { transition: "a lane or wave event lane-status reports (D63), a merged PR under Loomwright's claim (D69, D118), a re-arm (D81)", covered_by_later_wake: false },
  run_step: { transition: "a kernel run step's end (D95), with its result (D114)", covered_by_later_wake: false },
  watchdog: { transition: "nothing acted on a lane's wait for the owner's period (D87): the backstop", covered_by_later_wake: false },
  watchdog_card: { transition: "the owner's yes on a watchdog card", covered_by_later_wake: true },
  run_stall_card: { transition: "the owner's yes on a stall card (D91)", covered_by_later_wake: true },
  step_loop_card: { transition: "the owner's yes on a step-loop card (D98)", covered_by_later_wake: false },
  run_login_card: { transition: "the owner's Retry on a run-login card (D102)", covered_by_later_wake: false },
  owner_continue: { transition: "the owner's Continue on a stalled lane (D123), one per click", covered_by_later_wake: false },
  refill_watch: { transition: "a per-PR run's free lane with items Loomwright's planner can start now, its coordinator ended (D159), once per set of items", covered_by_later_wake: false },
  queue_add: { transition: "the owner's start added items to a live run and Loomwright's queue_added fire resumed its coordinator (D170), once per start", covered_by_later_wake: false },
  lane_parallel: { transition: "the owner raised a live run's lane count and Loomwright's parallel_raised fire resumed its coordinator (D175), once per press", covered_by_later_wake: false },
  loomwright_update: { transition: "a newer Loomwright was installed while a lane of the run was already stuck (D209), once per version and run", covered_by_later_wake: false },
});

/** The `by` each owner's wake records (unchanged by D124); the lane watch's wakes have none. */
const BY: Readonly<Record<WakeOwner, string | undefined>> = Object.freeze({
  lane_watch: undefined,
  run_step: "run_step",
  watchdog: "watchdog",
  watchdog_card: "watchdog_card",
  run_stall_card: "run_stall_card",
  step_loop_card: "step_loop_card",
  run_login_card: "run_login_card",
  owner_continue: "owner_continue",
  refill_watch: "refill_watch",
  queue_add: "queue_add",
  lane_parallel: "lane_parallel",
  loomwright_update: "loomwright_update",
});

/** D162: the wake owners that carry the owner's own decision (Continue, or a yes or Retry on a card): never held. */
export const OWNER_DECIDED_WAKES: ReadonlySet<WakeOwner> = new Set<WakeOwner>(["owner_continue", "queue_add", "lane_parallel", "watchdog_card", "run_stall_card", "step_loop_card", "run_login_card"]);

/** A step kind whose well end only reports lane events, which the lane watch owns. */
export const LANE_EVENT_STEP_KINDS: readonly string[] = Object.freeze(["automate-lanes.sh lane-wait"]);

/** The settle of a step end left to the lane watch (`../sessions/run-steps.ts`). */
export const LANE_EVENT_SETTLED = "lane_event";

/** One wake request. */
export interface WakeRequest {
  readonly owner: WakeOwner;
  /**
   * The transition's own key, unique within the run: `step <id>`, `wait <id>`, `card <id>`. A transition already woken
   * for is a duplicate. The lane watch's keys are its transitions (its seen ledger keeps them once), so it passes none.
   */
  readonly transition?: string;
  /** The lane and wave keys the wake carries (the lane watch's), else none. */
  readonly keys?: readonly string[];
  /** The kernel's own words for why: at least one. */
  readonly reasons: readonly string[];
  readonly now: Date;
  /** More fields of the wake's record (`step`, `wait`, `approval_id`, `via`, ...). */
  readonly extra?: Readonly<Record<string, unknown>>;
  /** D114: the step whose end this is. */
  readonly wakeStep?: string;
  /** D123: carried to the resume as is: the dead coordinator's session, or the owner's Continue event. */
  readonly opts?: { readonly wakeRecovery?: number; readonly wakeContinue?: number };
  /** For a card's yes: the card, so a wake after it was asked covers it. */
  readonly card?: { readonly id: number; readonly requested_at: string };
}

export type WakeAnswer =
  | { readonly woke: true; readonly queue_id: number }
  | { readonly woke: false; readonly why: "duplicate"; readonly event: number }
  | { readonly woke: false; readonly why: "joined"; readonly queue_id: number }
  | { readonly woke: false; readonly why: "covered"; readonly by: string }
  | { readonly woke: false; readonly why: "no_kernel_launch" }
  /** D162: the owner's limit held a key that keeps waking the coordinator with the run unchanged. */
  | { readonly woke: false; readonly why: "repeat_held"; readonly key: string; readonly event: number };

/** The first wake event of linked run `laneRun` that names `transition`, or `undefined`. Reads only. */
export function wokenFor(store: Store, laneRun: number, transition: string): number | undefined {
  return store
    .prepare<[string, number, string], number>("SELECT id FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.transition') = ? ORDER BY id LIMIT 1")
    .pluck()
    .get(COORDINATOR_WAKE_EVENT, laneRun, transition);
}

/**
 * Ask for one wake of `run`'s coordinator for one transition. The answer says what happened: woken, a duplicate, joined
 * to a launch already queued, covered by a wake that already came, or no kernel launch to copy. Writes only through
 * `appendEvent` and `queueCoordinatorWake`. Call it inside a transaction. The caller has already checked its blocks.
 */
export function requestWake(store: Store, run: LaneRunRow, req: WakeRequest): WakeAnswer {
  const own = WAKE_OWNERS[req.owner];
  if (own === undefined) throw new TypeError(`wake owner ${String(req.owner)} owns no transition`);
  if (req.reasons.length === 0) throw new TypeError(`a ${req.owner} wake must carry its reason`);
  if (req.owner === "lane_watch" ? req.transition !== undefined : req.transition === undefined) throw new TypeError(`a ${req.owner} wake ${req.owner === "lane_watch" ? "passes its keys, not a transition" : "names its transition"}`);
  if (own.covered_by_later_wake !== (req.card !== undefined)) throw new TypeError(`a ${req.owner} wake ${own.covered_by_later_wake ? "names its card" : "names no card"}`);
  const at = req.now.toISOString();
  const by = BY[req.owner];
  const keys = [...(req.keys ?? [])];
  const record = {
    lane_run: run.id,
    parent_run_id: run.parent_run_id,
    checkout: run.checkout,
    keys,
    owner: req.owner,
    ...(by === undefined ? {} : { by }),
    ...(req.transition === undefined ? {} : { transition: req.transition }),
    reasons: req.reasons.map((r) => r.slice(0, 300)).slice(0, 20),
    ...req.extra,
  };
  const ref = { sessionId: run.coordinator_session, taskId: null };
  if (req.transition !== undefined) {
    const prior = wokenFor(store, run.id, req.transition);
    if (prior !== undefined) return { woke: false, why: "duplicate", event: prior };
  }
  const queued = queuedLaunchOf(store, run.parent_run_id, run.checkout);
  if (queued !== undefined) {
    // A resume of this run is already waiting: its session reconciles every lane at start, so it carries this too, and
    // its run note reads this record's reasons beside its own.
    appendEvent(store, COORDINATOR_WAKE_EVENT, ref, { ...record, queue_id: queued, joined: true }, at);
    return { woke: false, why: "joined", queue_id: queued };
  }
  if (req.card !== undefined) {
    // D103's premise for a pending card, kept for a decided one: a wake that came after the card was asked is what the
    // owner's yes asked for. The settle reads decided cards before D103 re-checks pending ones, so this is the one place.
    const asked = askedEventOf(store, req.card.id);
    const came = asked === undefined ? undefined : wakeSince(store, run, asked, req.card.requested_at);
    if (came !== undefined) {
      appendEvent(store, COORDINATOR_WAKE_EVENT, ref, { ...record, covered: came, joined: true }, at);
      return { woke: false, why: "covered", by: came };
    }
  }
  // D162: the owner's one limit for every owner's wake. The owner's own wake (Continue, or a decision on any card) is
  // never held: it goes by the owner, not by whether the request names a card.
  if (!OWNER_DECIDED_WAKES.has(req.owner)) {
    const held = holdRepeatWake(store, run, keys, req.owner, req.now);
    if (held !== undefined) return { woke: false, why: "repeat_held", key: held.key, event: held.event };
  }
  const q = queueCoordinatorWake(store, run, keys, req.now, Object.fromEntries(Object.entries(record).filter(([k]) => !["lane_run", "parent_run_id", "checkout", "keys"].includes(k))), { ...req.opts, ...(req.wakeStep === undefined ? {} : { wakeStep: req.wakeStep }) });
  return q === undefined ? { woke: false, why: "no_kernel_launch" } : { woke: true, queue_id: q };
}

/**
 * The backstop rule (D87, D113): what acts on `run` or is coming, so the lane watchdog yields to it, or `undefined`.
 * A queued launch of the run, a live run session in its checkout, its run lock held, or a kernel run step of the run
 * not yet seen to end by the kernel's ledger, live or not (D113: that step's own end-wake covers the run, and a gone
 * group is recorded by the next step check). Reads only.
 */
export function backstopYield(store: Store, run: LaneRunRow): string | undefined {
  const queued = queuedLaunchOf(store, run.parent_run_id, run.checkout);
  if (queued !== undefined) return `resume_queued: queue ${queued}`;
  const want = resolvedPath(run.checkout);
  const live = liveRunSessions(store).find((s) => s.checkout === want);
  if (live !== undefined) return `run_session_live: session ${live.id}`;
  const state = readActiveRunState(store, run.checkout);
  if (state.ok && state.lock.held) return "run_lock_held";
  const step = openRunStepsOf(store, run.checkout, run.parent_run_id, () => true)[0];
  if (step !== undefined) return `kernel_step_live: step ${step.step}`;
  return undefined;
}
