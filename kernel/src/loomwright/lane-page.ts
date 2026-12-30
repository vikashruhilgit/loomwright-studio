// The Lanes page: one kernel-started parallel `/automate` run, one block per lane. Everything here is a read of what
// already exists, joined per lane; nothing is derived twice:
//
// - where each lane stands: the kernel's own `readLanesOf` (`./lanes.ts`), the same read that keeps a run with lanes in
//   flight from reading stranded and the Tasks card's lane summary (`LaneCounts`);
// - Loomwright's own view of each lane: `lane-status <parent> --json` by exact install path (its step timeline, start
//   and end times, item, branch, PR, CI slot, reason) and the run's waves (`waves`, `next_wave`), as Loomwright reports
//   them;
// - tokens: the kernel's count from the lanes' stream logs (`lane_usage`, `../automate/lane-usage.ts`);
// - held time: the `scope_hold` → `scope re-gate released` spans in the lane's own run file's `## Progress`
//   (`laneHoldsOf`), so its elapsed time can leave out the hours it waited behind another lane (Serialize);
// - recent progress: the end of the lane's newest stream log (`./lane-log.ts`), the logs the lane watch reads;
// - CI: the PR's CI state the kernel's PR tracker last read (`pr_tracks`), only when it tracks that PR; no GitHub read here;
// - D174: whether a lane parked for the merge has a moved PR (`./lane-recheck.ts`): the page's one GitHub read, `gh` for
//   only such a lane, reused for 30 s;
// - pending questions: `lane-status --inbox --json`, a scope hold with the Queue tab's own scope view (`questionViews`),
//   answered through the existing `POST …/lanes/answer`;
// - D179: why a lane that left the run without landing ended and what became of its item: the lane object's `end`
//   (`./lane-end.ts`), when the install reports it;
// - D184: which `abandoned` lanes were only put off, and the lane trying each item again (`./lane-tries.ts`), read from
//   `end`, else from the run file, so a failed or settled read still says it.
//
// The only write is `stopLaneRoute`'s, the owner's Stop on one lane: Loomwright's `lane-remove <lane> --stop` through
// the existing `stopLane` (never a kill; the lane stays resumable when Loomwright refuses), with one `lane_stop_owner`
// event. Not a `lane_stop`: the lane watch reads a `lane_stop` on the coordinator as "this run's lanes were stopped" and
// would then skip stopping the rest when the owner later stops the run.
// The API server refuses it to a kernel-started session (`isLaneStopWrite`). Everything read from Loomwright is data
// (invariant 3).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolvedPath } from "../protected-paths.js";
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { laneUsageOf } from "../automate/lane-usage.js";
import { isRunId } from "../automate/run-state.js";
import { firstLine, isLaneDirOf, isLaneName, laneInbox, laneMayRun, laneScriptOf, parentRunFileOf, parseLaneStatus, psShared, readLaneTable, readLanesOf, realStopDeps, runScript, shownLaneState, stopLane } from "./lanes.js";
import type { LaneCounts, LaneKernelState, LaneStopOutcome, LaneTableRow, PsRead, ScriptRun, StopLaneDeps } from "./lanes.js";
import { laneProgress } from "./lane-log.js";
import type { LaneLogLine } from "./lane-log.js";
import type { LaneRunRow } from "./lane-watch.js";
import { answersScopeQuestion, questionViews } from "./lane-view.js";
import { laneNotesOf, laneTellState, ownerNoteSupport, sentNotes } from "./lane-note.js";
import { guardOffOf, resumeNamedBy } from "./lane-guard-off.js";
import { laneNetworkOf, networkRetryOf } from "./lane-network-retry.js";
import type { LaneNetworkView, NetworkRetryView } from "./lane-network-retry.js";
import { cachedPrHead, readParkedHead, recheckLastOf, recheckViewOf } from "./lane-recheck.js";
import { laneParallelLastOf, laneParallelViewOf, runCountOf } from "./lane-parallel.js";
import type { LaneParallelLast, LanesAtOnceView } from "./lane-parallel.js";
import type { LaneRecheckLast, LaneRecheckView, PrHeadRead } from "./lane-recheck.js";
import type { GuardOffView } from "./lane-guard-off.js";
import type { LaneOwnerNote, LaneTellState, OwnerNoteSupport } from "./lane-note.js";
import type { LaneQuestionView, LaneViewDeps } from "./lane-view.js";
import { CONTINUABLE_LANE_STATES, LANE_CONTINUE_EVENT, continueLane } from "./coordinator-recovery.js";
import type { ContinueDeps, ContinueOutcome } from "./coordinator-recovery.js";
import { parseWakeDoc, queuedLaunchOf } from "./coordinator-wake.js";
import { laneFillOf } from "./lane-fill.js";
import type { LaneFill } from "./lane-fill.js";
export { laneFillOf } from "./lane-fill.js";
export type { LaneFill, LaneFillSlot } from "./lane-fill.js";
import type { WakeDoc } from "./coordinator-wake.js";
import { LANE_OWNER_STOPPED_STATE, ownerStopSince, placeOwnerStop, releaseOwnerStop, withOwnerStop, withOwnerStopReleased } from "./lane-owner-stop.js";
import type { HoldResult, OwnerStopTarget } from "./lane-owner-stop.js";
import { laneWaitPurpose } from "./lane-watchdog.js";
import { laneAsleepOf, laneAtWork, laneLastStart, slowedOf } from "./slowed.js";
import type { LaneAsleep, Slowed } from "./slowed.js";
import { sleepsSince } from "../loop/system-wake.js";
import { requestWake } from "./wake-supervisor.js";
import { liveRunSessions } from "../automate/run-queue.js";
import { isSlotHold } from "../automate/lane-slots.js";
import { openRunStepsOf } from "../sessions/run-steps.js";
import { lanePoolOf } from "./lane-pool.js";
import type { LanePoolView } from "./lane-pool.js";
import { readRunFile } from "./run-close.js";
import { withoutGateOptout } from "./gate-optout-env.js";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { laneEndOf } from "./lane-end.js";
import type { LaneEnd } from "./lane-end.js";
import { countsWithTries, readLaneTries } from "./lane-tries.js";
import type { LanePutOff } from "./lane-tries.js";
export type { LaneEnd, LaneEndBlocker, LaneEndOutcome, LaneItemFate } from "./lane-end.js";

/** The event the owner's Stop on one lane records (never `lane_stop`: see the module comment). */
export const LANE_STOP_OWNER_EVENT = "lane_stop_owner";

/** Whether `method path` is the owner's Stop or (D123) Continue on one lane: refused to a marked session by the API server. */
export function isLaneStopWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/loomwright\/workspaces\/[^/]+\/lanes\/(?:stop|continue)$/.test(path);
}

/** One step of a lane's timeline, as Loomwright reports it. */
export interface LaneStep {
  readonly id: string;
  readonly name: string;
  /** Loomwright's word: `done`, `active`, `waiting`, `held`, `trouble`, `pending`. */
  readonly state: string;
  readonly started_at: string | null;
  readonly ended_at: string | null;
}

/** The wave a lane belongs to: a built wave (its PR and state) or the wave being worked now. */
export interface LaneWave {
  readonly wave: number | null;
  /** `open` / `merged` for a built wave (Loomwright's word), `working` for the wave being worked now. */
  readonly state: string | null;
  readonly pr: string | null;
  readonly branch: string | null;
}

/**
 * D118: who acts next on a lane, from Loomwright's state word alone (its `lane-wait` quiet and wake sets, D63): the lane
 * itself or Loomwright (`loomwright`), the run's coordinator, which the kernel wakes for it (`coordinator`), the owner
 * (`owner`), or nobody (`none`, finished). `null` for a state Studio does not know: nothing is guessed.
 */
export interface LaneNext {
  readonly who: "loomwright" | "coordinator" | "owner" | "none";
  readonly words: string;
}


/** One span a lane was held before its Supervisor phase (`scope_hold`), to its release; `to` is null while it is still held. */
export interface LaneHold {
  readonly from: string;
  readonly to: string | null;
}

/** One lane block on the Lanes page. */
export interface LaneDetail {
  readonly lane: string;
  /** The kernel's own read (`readLanesOf`), or `null` when the table names no such lane. */
  readonly kernel_state: LaneKernelState | null;
  /** Loomwright's `lane-status` state word (finer: `scope_hold`, `died`, `ready_for_release`, …), or `null` unread. */
  readonly state: string | null;
  readonly reason: string | null;
  readonly item: string | null;
  readonly branch: string | null;
  readonly pr: string | null;
  readonly pr_state: string | null;
  /** The kernel's PR tracker's CI read of `pr` (`green`, `pending`, `failing`, `none`), `null` when it doesn't track it. */
  readonly ci: string | null;
  /** Loomwright's CI-slot word (`holding`, `waiting`, `none`, `unknown`) and the queue position when waiting. */
  readonly ci_slot: { readonly state: string; readonly position: number | null } | null;
  readonly started_at: string | null;
  readonly ended_at: string | null;
  readonly steps: readonly LaneStep[];
  readonly wave: LaneWave | null;
  /** D118: who acts next on this lane, or null when Loomwright's state is unread or one Studio does not know. */
  readonly next: LaneNext | null;
  /**
   * The spans the lane was held (`laneHoldsOf`), oldest first, read from its own run file; `null` when that file can't
   * be read, so its elapsed time is shown whole, never split on a guess.
   */
  readonly holds: readonly LaneHold[] | null;
  readonly counted_tokens: number;
  readonly partial: boolean;
  readonly progress: readonly LaneLogLine[];
  readonly questions: readonly LaneQuestionView[];
  /** Whether the owner can tell this lane something now ("Tell this lane", `./lane-note.ts`), or why not. */
  readonly tell: LaneTellState;
  /** The owner's notes to this lane as Loomwright lists them, oldest first; null when it can't read them; absent when it reports none. */
  readonly notes?: readonly LaneOwnerNote[] | null;
  /** D123: set only for a lane Loomwright reads `stalled` or `died`: whether the owner's Continue acts now. */
  readonly continue: LaneContinueView | null;
  /**
   * D149: what the lane waits for on purpose, in the kernel's words, when the stuck-lane watchdog leaves it alone (a
   * Serialize hold behind a live lane, a merge park with its merge watcher running); null otherwise or unread.
   */
  readonly waiting_for: string | null;
  /** D156: the lane's newest relaunch with the test-integrity guard off (the owner's choice, once), or null when none. */
  readonly guard_off: GuardOffView | null;
  /**
   * D163: a lane whose drain stopped because GitHub could not be reached (Loomwright's `escalation_cause: network`), and
   * where its own retries stand; null for every other lane and on a Loomwright that reports neither field.
   */
  readonly network: LaneNetworkView | null;
  /** D163: the lane's newest owner Retry of such a park, or null when none. */
  readonly network_retry: NetworkRetryView | null;
  /**
   * D174: set only for a lane parked for the owner's merge whose PR head moved on GitHub since it parked (the head it
   * parked on, the head now): the owner's "Re-check this PR" runs Loomwright's re-drain. Null whenever any fact is unread.
   */
  readonly recheck: LaneRecheckView | null;
  /** D174: the lane's newest owner Re-check and its outcome, or null when none. */
  readonly recheck_last: LaneRecheckLast | null;
  /**
   * D179: why a lane that left the run without landing ended, and what became of its item (Loomwright's `end`,
   * `./lane-end.ts`); null for every other lane and on a Loomwright that does not report it (18.34.0 and older).
   */
  readonly end: LaneEnd | null;
  /**
   * D184: set only for a lane that was put off, not lost: what its item does now (a later lane has it, it waits, it was
   * checked off, or the run is over) and why it was put off, in plain words (`./lane-tries.ts`). Null for every other
   * lane, a dropped one and one whose reason can't be read included.
   */
  readonly put_off: LanePutOff | null;
  /** The owner's Stop on this lane: running now, or why nothing runs it; null otherwise (`ownerStopOf`). */
  readonly owner_stop: LaneOwnerStop | null;
  /**
   * D222: how much of the recent stretch the Mac slept through, only for a lane at work it slowed, and not once the
   * owner's Stop on it is in flight (`./slowed.ts`).
   */
  readonly slowed: Slowed | null;
  /** D222: how long the Mac was asleep between the lane's start and its end, or now; null when either is unread. */
  readonly asleep: LaneAsleep | null;
}

/**
 * The owner's Stop on one lane, as the page shows it. `stopping`: this kernel is carrying it out now, since `at`.
 * `stopped`: nothing runs the lane because the owner stopped it at `at`; `detail` is what Loomwright said. It says who
 * ended the lane; `held`, whether it stays stopped until they continue it (D208). A stop Loomwright did not hold may
 * still be started again by the run's coordinator.
 */
export interface LaneOwnerStop {
  readonly state: "stopping" | "stopped";
  readonly at: string;
  readonly detail: string;
  readonly held: boolean;
}

/** The Stops this kernel is carrying out now, `<lane run id>:<lane>` to when each was asked. A restart ends them. */
const stopsInFlight = new WeakMap<Store, Map<string, string>>();
/** The work of those stops, by the same key. */
const stopWork = new WeakMap<Store, Map<string, Promise<unknown>>>();

/** Loomwright's words for a lane whose process ended before its work did: what a stop leaves behind. */
const ENDED_EARLY: ReadonlySet<string> = new Set(["stalled", "died", "drain_died", "failed", "gone"]);

/** Each lane's newest owner Stop of lane run `laneRun` that reached its process, with the launch it ended. */
function ownerStopsOf(store: Store, laneRun: number): Map<string, { readonly at: string; readonly pidStart: string; readonly detail: string }> {
  const rows = store
    .prepare<[string, number], { payload_json: string | null; at: string }>(
      "SELECT payload_json, at FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC",
    )
    .all(LANE_STOP_OWNER_EVENT, laneRun);
  const out = new Map<string, { at: string; pidStart: string; detail: string }>();
  for (const row of rows) {
    const p = rec(JSON.parse(row.payload_json ?? "null") as unknown);
    if (typeof p.lane !== "string" || out.has(p.lane)) continue;
    // `not_running` ended by itself before the Stop, and `failed` was never signalled: neither is the owner's doing.
    if ((p.outcome !== "stopped" && p.outcome !== "term_sent") || typeof p.pid_start !== "string") continue;
    out.set(p.lane, { at: row.at, pidStart: p.pid_start, detail: typeof p.detail === "string" ? p.detail : "" });
  }
  return out;
}

/**
 * Whether the owner's Stop is why nothing runs `lane`. The stop names the launch it ended by the start time Loomwright
 * recorded for it; a lane launched again since has another, so a later crash of its own never reads as the owner's. Pure.
 */
function ownerStopOf(input: { readonly inFlight: string | undefined; readonly heldSince: string | undefined; readonly stop: { readonly at: string; readonly pidStart: string; readonly detail: string } | undefined; readonly pidStart: string | null; readonly kernelState: string | null; readonly state: string | null }): LaneOwnerStop | null {
  if (input.inFlight !== undefined) return { state: "stopping", at: input.inFlight, detail: "", held: false };
  const { stop } = input;
  if (input.heldSince !== undefined) return { state: "stopped", at: input.heldSince, detail: stop?.detail ?? "", held: true };
  if (stop === undefined || stop.pidStart !== input.pidStart || input.kernelState !== "stopped") return null;
  if (input.state !== null && !ENDED_EARLY.has(input.state)) return null;
  return { state: "stopped", at: stop.at, detail: stop.detail, held: false };
}


/** The Lanes page of one run. */
export interface LanePageView {
  readonly lane_run: number;
  readonly parent_run_id: string;
  readonly coordinator_session: number;
  readonly agent: string;
  readonly settled: boolean;
  readonly counts: LaneCounts | null;
  /** Loomwright's `generated_at` of the read, and the run's start. */
  readonly generated_at: string | null;
  readonly run_started_at: string | null;
  readonly lanes: readonly LaneDetail[];
  /** D118: `per_pr` when Loomwright reads `wave_mode: off` (each lane's PR merges on its own), `wave` otherwise; null unread. */
  readonly mode: "wave" | "per_pr" | null;
  /** D118: Loomwright's last lane fill (`lane-status --json` `fill`), or null when it reports none (an older install, no fill yet). */
  readonly fill: LaneFill | null;
  /**
   * D173: the pool as it stands now: lanes running from the live lane states, the record's slots that still hold, and
   * every unchecked Queue item grouped in plain words. Null when lane-status did not read, or the run is settled.
   */
  readonly pool: LanePoolView | null;
  /** Why Loomwright's lane state or inbox could not be read now (the kernel's own reads still show). */
  readonly read_error: string | null;
  /**
   * Whether `readLanesOf` read where each lane stands now. False when its read failed (the table, a lane's inbox, or
   * `ps` itself, which fails under heavy load): every `kernel_state` is then null, never a guessed "stopped".
   */
  readonly lane_states_read: boolean;
  /**
   * D175: the run's lanes at once as Loomwright reads it now (`lane-status --json` `parallel`) and whether the owner's
   * Change is offered (Loomwright's `automate-lane-parallel`), with why not. Null when the count is unread.
   */
  readonly lanes_at_once: LanesAtOnceView | null;
  /** D175: the owner's newest Change of the count and its outcome, or null when none. */
  readonly lanes_at_once_last: LaneParallelLast | null;
}

/** Text from Loomwright, one line, bounded; `-`, empty or not a string reads `null`. */
function text(value: unknown, max = 300): string | null {
  if (typeof value !== "string") return null;
  const t = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return t === "" || t === "-" ? null : t.slice(0, max);
}

const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const intOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

/** Loomwright's per-lane detail beyond `LaneRow`, read from one `lane-status --json` lane object. Pure. */
interface LoomwrightLane {
  readonly lane: string;
  readonly state: string | null;
  readonly reason: string | null;
  readonly item: string | null;
  readonly branch: string | null;
  readonly pr: string | null;
  readonly pr_state: string | null;
  readonly ci_slot: LaneDetail["ci_slot"];
  readonly started_at: string | null;
  readonly ended_at: string | null;
  readonly steps: readonly LaneStep[];
  /** D119: the lane's own `hold` on its row is the kernel's slot hold (`isSlotHold`), not Loomwright's load hold. */
  readonly slot_held: boolean;
  /** Whether the owner stopped the lane and it waits for their Continue (`withOwnerStop`). */
  readonly owner_stopped: boolean;
  /** D163: `laneNetworkOf` of the lane object. */
  readonly network: LaneNetworkView | null;
  /** D179: `laneEndOf` of the lane object's `end`. */
  readonly end: LaneEnd | null;
  /** `laneNotesOf` of the lane object. */
  readonly notes: readonly LaneOwnerNote[] | null | undefined;
}

/** The parts of a `lane-status --json` document the page shows. Pure; `undefined` when it does not parse. */
export function parseLaneStatusDetail(out: string): { readonly generated_at: string | null; readonly run_started_at: string | null; readonly mode: "wave" | "per_pr"; readonly fill: LaneFill | null; readonly lanes: LoomwrightLane[]; readonly waves: { readonly wave: number | null; readonly state: string | null; readonly pr: string | null; readonly branch: string | null; readonly lanes: readonly string[] }[]; readonly next_wave: { readonly wave: number | null; readonly lanes: readonly string[] } | null } | undefined {
  const rows = parseLaneStatus(out);
  if (rows === undefined) return undefined;
  let doc: Record<string, unknown>;
  try {
    doc = rec(JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? ""));
  } catch {
    return undefined;
  }
  const raw = Array.isArray(doc.lanes) ? (doc.lanes as unknown[]).map(rec) : [];
  const lanes: LoomwrightLane[] = rows.map((row) => {
    const r = raw.find((x) => x.lane === row.lane) ?? {};
    const tl = rec(r.timeline);
    const steps = Array.isArray(tl.steps)
      ? (tl.steps as unknown[]).slice(0, 12).map((s) => {
          const o = rec(s);
          return { id: text(o.id, 40) ?? "", name: text(o.name, 40) ?? "", state: text(o.state, 20) ?? "pending", started_at: text(o.started_at, 40), ended_at: text(o.ended_at, 40) };
        })
      : [];
    const ci = rec(r.ci_slot);
    return {
      lane: row.lane,
      state: row.state,
      reason: row.reason,
      item: row.item,
      branch: text(r.branch, 200),
      pr: row.pr,
      pr_state: text(r.pr_state, 60),
      ci_slot: typeof ci.state === "string" ? { state: text(ci.state, 20) ?? "unknown", position: intOrNull(ci.position) } : null,
      started_at: text(r.started_at, 40),
      ended_at: text(r.ended_at, 40),
      steps: steps.filter((s) => s.name !== ""),
      slot_held: isSlotHold(r.hold),
      owner_stopped: withOwnerStop(row.state, r.hold) === LANE_OWNER_STOPPED_STATE,
      network: laneNetworkOf(r),
      end: laneEndOf(r.end),
      notes: laneNotesOf(r),
    };
  });
  const lanesOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => isLaneName(x)) : []);
  const waves = Array.isArray(doc.waves)
    ? (doc.waves as unknown[]).slice(0, 50).map((w) => {
        const o = rec(w);
        return { wave: intOrNull(o.wave), state: text(o.state, 20), pr: text(o.pr, 300), branch: text(o.branch, 200), lanes: lanesOf(o.lanes) };
      })
    : [];
  const nw = rec(doc.next_wave);
  const nextWave = Array.isArray(nw.lanes) ? { wave: intOrNull(nw.wave), lanes: lanesOf(nw.lanes) } : null;
  // Loomwright numbers a built wave from its branch's `w<n>` suffix, and the wave being worked now one past the last
  // numbered one. A rebuilt wave's branch ends `w<n>-r<k>` (`wave/<run>-w1-r2`, seen 2026-12-12 on 18.17.0), which its
  // read leaves unnumbered, so every built wave reads null and the wave being worked now reads 1. The number is in
  // the branch Loomwright reports: read it there; when a built wave's branch names none, the next wave is left
  // unnumbered rather than counted.
  const numbered = waves.map((w) => (w.wave === null ? { ...w, wave: waveOfBranch(w.branch) } : w));
  const nums = numbered.map((w) => w.wave);
  const next =
    nextWave === null || !waves.some((w) => w.wave === null)
      ? nextWave
      : { ...nextWave, wave: nums.every((n): n is number => n !== null) ? Math.max(0, ...nums) + 1 : null };
  return {
    generated_at: text(doc.generated_at, 40),
    run_started_at: text(doc.run_started_at, 40),
    // Loomwright's own rule (`_lanes_wave_mode`): only `off` is per-PR; absent or anything else is wave mode.
    mode: doc.wave_mode === "off" ? "per_pr" : "wave",
    fill: laneFillOf(doc.fill),
    lanes,
    waves: numbered,
    next_wave: next,
  };
}

/**
 * D118: who acts next on a lane in Loomwright state `state`, in a run of `mode`. Mirrors D63's sets: the states
 * Loomwright's lane works through, the ones the kernel wakes the coordinator for, the owner's, and the finished. Pure.
 * D119: `slotHeld` is whether the lane's own hold is the kernel's slot hold (the owner's lanes-at-once limit), which
 * Loomwright also reads `held_for_load`; the actor stays `loomwright` (the lane starts by itself, nobody must act, and
 * a new `who` would widen the app's contract) and only the words name the real reason.
 */
export function laneNextOf(state: string | null, mode: "wave" | "per_pr" | null, slotHeld = false): LaneNext | null {
  switch (state) {
    case LANE_OWNER_STOPPED_STATE:
      return { who: "owner", words: "You: it stays stopped until you continue it" };
    case "created":
    case "running":
      return { who: "loomwright", words: "The lane: it is working" };
    case "answer_pending":
      return { who: "loomwright", words: "Loomwright: it hands the lane its answer once it can start it again, and the lane goes on" };
    case "held_for_load":
      return slotHeld
        ? { who: "loomwright", words: "Studio: it starts the lane when a lane slot frees (your lanes at once, all runs)" }
        : { who: "loomwright", words: "Loomwright: it starts the lane when the machine has room" };
    case "awaiting_input":
      return { who: "owner", words: "You: answer its question" };
    case "awaiting_merge":
      return { who: "owner", words: "You: review and merge its PR" };
    case "awaiting_go":
      return { who: "owner", words: "You: say go" };
    case "scope_hold":
      return { who: "coordinator", words: "Loomwright's coordinator: it decides whether the lane may go on" };
    case "ready_for_release":
      return { who: "coordinator", words: "Loomwright's coordinator: it builds the wave PR once the wave's lanes are ready" };
    case "merged":
    // D168: `done` is a lane still on the table whose run file reads done (closed out after its merge): the
    // coordinator's next `fleet-closeout` removes it. Only `removed` and `abandoned` are finished for good.
    case "done":
      return mode === "per_pr"
        ? { who: "coordinator", words: "Loomwright's coordinator: it closes the lane out and fills the free slot" }
        : { who: "coordinator", words: "Loomwright's coordinator: it closes the lane out" };
    case "stalled":
    case "died":
    case "drain_died":
    case "failed":
    case "escalated":
    case "rate_limit":
    case "lost_to_reset":
    case "gone":
      return { who: "coordinator", words: "Loomwright's coordinator: it looks at the lane on its next turn, and asks you if it needs you" };
    case "removed":
    case "abandoned":
      return { who: "none", words: "Nobody: the lane is finished" };
    default:
      return null;
  }
}

/** Who acts next on a lane the owner stopped or is stopping, or one that ended early and can be continued now; null for any other. Pure. */
function ownerStopNextOf(stop: LaneOwnerStop | null, cont: LaneContinueView | null): LaneNext | null {
  if (stop === null && cont?.state !== "ready") return null;
  if (stop?.state === "stopping") return { who: "loomwright", words: "Nobody: it is stopping" };
  // `laneNextOf` says it: only the owner.
  if (stop?.held === true) return null;
  if (cont?.state === "coming") return { who: "coordinator", words: "The run's coordinator: it is busy with the run" };
  return { who: "owner", words: "You, or the run's coordinator: either may continue it" };
}

/** D184: who has a put-off lane's item now: its newer try, or Loomwright, which starts it again. Null for any other. Pure. */
function putOffNextOf(putOff: LanePutOff | undefined): LaneNext | null {
  if (putOff?.item === "retried") return { who: "loomwright", words: `${putOff.retried_as ?? "A newer lane"}: it is the newer try of this item` };
  if (putOff?.item === "waiting") return { who: "loomwright", words: "Loomwright: it starts this item again in a new lane" };
  return null;
}

/** A wave branch's number: `…-w2` or `…-w2-r7` (a rebuild) read 2; anything else `null`. Pure. */
export function waveOfBranch(branch: string | null): number | null {
  const m = branch === null ? null : /-w([1-9]\d{0,3})(?:-r\d{1,4})?$/.exec(branch);
  return m === null ? null : Number(m[1]);
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * The spans a lane was held, from its run file's `## Progress`: a `- <ts> scope_hold — …` line opens one (the driver
 * parks before the Supervisor phase for the coordinator's scope re-gate, a Serialize behind another lane included) and
 * the next `- <ts> scope re-gate released …` line closes it. A line with no timestamp is skipped; a hold not yet
 * released stays open (`to: null`). Pure.
 */
export function laneHoldsOf(runFile: string): LaneHold[] {
  const holds: LaneHold[] = [];
  let open: string | null = null;
  let inProgress = false;
  for (const line of runFile.split("\n")) {
    if (line.startsWith("## ")) {
      inProgress = line.trim() === "## Progress";
      continue;
    }
    if (!inProgress) continue;
    const m = /^- (\S+) (.*)$/.exec(line);
    if (m === null || !ISO.test(m[1] as string)) continue;
    const at = m[1] as string;
    const rest = m[2] as string;
    if (rest.startsWith("scope_hold — ") || rest === "scope_hold") {
      if (open === null) open = at;
    } else if (rest.startsWith("scope re-gate released") && open !== null) {
      holds.push({ from: open, to: at });
      open = null;
    }
  }
  if (open !== null) holds.push({ from: open, to: null });
  return holds.slice(-50);
}

/**
 * A lane's holds, read from its own run file: `<lane dir>/.supervisor/automate/<run_id>.md` while the lane is there,
 * else the copy in the checkout's `.supervisor/automate/` once it closed out. Only a lane directory of this run and a
 * run id of this parent are read; `null` when neither file reads.
 */
function readHolds(checkout: string, parentRunId: string, row: { readonly lane: string; readonly path: string; readonly run_id: string | null } | undefined): LaneHold[] | null {
  if (row === undefined || row.run_id !== `${parentRunId}-${row.lane}`) return null;
  const candidates = [...(isLaneDirOf(row.path, checkout, parentRunId) ? [join(row.path, ".supervisor", "automate", `${row.run_id}.md`)] : []), join(checkout, ".supervisor", "automate", `${row.run_id}.md`)];
  for (const file of candidates) {
    try {
      return laneHoldsOf(readFileSync(file, "utf8"));
    } catch {
      // not there: the next place
    }
  }
  return null;
}

/** A github.com pull request URL's repo and number. */
function prRef(pr: string | null): { readonly repo: string; readonly number: number } | undefined {
  const m = pr === null ? null : /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(pr);
  return m === null ? undefined : { repo: m[1] as string, number: Number(m[2]) };
}

/** The PR tracker's CI state for `pr`, or `null` when it does not track it. */
function trackedCi(store: Store, pr: string | null): string | null {
  const ref = prRef(pr);
  if (ref === undefined) return null;
  return store.prepare<[string, number], string | null>("SELECT ci_state FROM pr_tracks WHERE lower(repo) = lower(?) AND number = ?").pluck().get(ref.repo, ref.number) ?? null;
}

/** The linked run `parentRunId` in `checkout`. */
function laneRunOf(store: Store, checkout: string, parentRunId: string): LaneRunRow | undefined {
  return store
    .prepare<[string, string], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE checkout = ? AND parent_run_id = ?")
    .get(resolvedPath(checkout), parentRunId);
}

export interface LanePageDeps extends LaneViewDeps {
  /** The active Loomwright install's path (`undefined` when it can't be resolved): whether a note can be sent to a lane. */
  readonly activeInstall?: () => string | undefined;
  readonly ps?: PsRead;
  readonly nowMs?: () => number;
  /**
   * D174: whether the active install declares `automate-lane-redrain` as Studio can run it, and GitHub's read of a PR's
   * head. Both absent: no lane offers a Re-check.
   */
  readonly redrainDeclared?: () => boolean;
  readonly prHead?: PrHeadRead;
  /** D175: whether the active install declares `automate-lane-parallel` as Studio can run it. Absent: no Change offered. */
  readonly laneParallelDeclared?: () => boolean;
}

/** The Lanes page of linked run `parentRunId` in `checkout`, or `undefined` when no such run is linked. Never throws for a Loomwright read. */
export async function lanePage(store: Store, checkout: string, parentRunId: string, deps: LanePageDeps): Promise<LanePageView | undefined> {
  if (!isRunId(parentRunId)) return undefined;
  const r = laneRunOf(store, checkout, parentRunId);
  if (r === undefined) return undefined;
  const run = deps.run ?? runScript;
  const kernel = readLanesOf(r.checkout, r.parent_run_id, deps.ps ?? psShared, deps.nowMs?.() ?? Date.now());
  const usage = new Map(laneUsageOf(store, r.id).map((u) => [u.lane, u]));
  let detail: ReturnType<typeof parseLaneStatusDetail>;
  let wakeDoc: WakeDoc | undefined;
  let questions: LaneQuestionView[] = [];
  let countRead: ReturnType<typeof runCountOf>;
  let readError: string | null = kernel === undefined ? "where each lane stands can't be read now (its lane table, inbox or process)" : null;
  const install = deps.installOf(r.coordinator_session);
  if (r.settled_at !== null) {
    // A settled run: its lanes are closed out; the kernel's counts and tokens are the record.
  } else if (install === undefined) {
    readError = readError ?? "the coordinator session's Loomwright install is not recorded";
  } else {
    // The two reads are independent: run together, the page waits for the slower one, not their sum.
    const [status, inbox] = await Promise.all([
      run(laneScriptOf(install), ["lane-status", parentRunFileOf(r.parent_run_id), "--json"], { cwd: r.checkout, timeoutMs: 30_000 }),
      laneInbox(run, install, r.checkout, r.parent_run_id),
    ]);
    detail = parseLaneStatusDetail(status.stdout);
    wakeDoc = parseWakeDoc(status.stdout);
    countRead = runCountOf(status.stdout);
    if (detail === undefined) readError = readError ?? `lane_status_unreadable: ${firstLine(status.stdout) || firstLine(status.stderr) || `exit ${String(status.code)}`}`;
    if (inbox.ok) questions = await questionViews(store, run, install, r, inbox.questions, answersScopeQuestion(install) && answersScopeQuestion((deps.answerInstallOf ?? deps.installOf)(r.coordinator_session)));
    else readError = readError ?? inbox.reason;
  }
  const kernelStates = new Map((kernel?.states ?? []).map((s) => [s.lane, shownLaneState(s)]));
  let noteInstall: string | undefined;
  try {
    noteInstall = r.settled_at === null ? deps.activeInstall?.() : undefined;
  } catch {
    noteInstall = undefined;
  }
  const noteSupport: OwnerNoteSupport = noteInstall === undefined ? { parked: false, working: false } : ownerNoteSupport(noteInstall);
  const sent = r.settled_at === null ? sentNotes(store, r) : new Map<string, never>();
  let notes = new Map((detail?.lanes ?? []).flatMap((l) => (l.notes === undefined ? [] : [[l.lane, l.notes] as const])));
  if (notes.size === 0 && sent.size > 0 && noteSupport.working && noteInstall !== undefined) {
    // The run may read its lanes through an older install than the one that took the note: that one alone lists it.
    const listed = noteInstall === install ? detail?.lanes : parseLaneStatusDetail((await run(laneScriptOf(noteInstall), ["lane-status", parentRunFileOf(r.parent_run_id), "--json"], { cwd: r.checkout, timeoutMs: 30_000 })).stdout)?.lanes;
    // A read that failed is "can't tell" for a lane that was sent a note, never "no notes".
    notes = listed === undefined ? new Map([...sent.values()].map((n) => [n.lane, null] as const)) : new Map(listed.flatMap((l) => (l.notes === undefined ? [] : [[l.lane, l.notes] as const])));
  }
  const table = readLaneTable(r.checkout, r.parent_run_id) ?? [];
  let resumeNow: LaneContinueView | undefined;
  const guardOff = guardOffOf(store, r.id);
  const networkRetries = networkRetryOf(store, r.id);
  const rechecks = recheckLastOf(store, r.id);
  // D174: GitHub is read only for a lane every other fact already offers a Re-check on (parked for the merge, stopped,
  // a recorded parked head), the action declared; a page read reuses one PR's answer for 30 s.
  let declared = false;
  try {
    declared = r.settled_at === null && deps.prHead !== undefined && (deps.redrainDeclared?.() ?? false);
  } catch {
    declared = false;
  }
  let parallelDeclared = false;
  try {
    parallelDeclared = r.settled_at === null && (deps.laneParallelDeclared?.() ?? false);
  } catch {
    parallelDeclared = false;
  }
  const recheckViews = new Map<string, LaneRecheckView>();
  if (declared && detail !== undefined) {
    const nowMs = deps.nowMs?.() ?? Date.now();
    await Promise.all(
      detail.lanes.map(async (lw) => {
        const kernelState = kernelStates.get(lw.lane) ?? null;
        const row = table.find((t) => t.lane === lw.lane);
        if (lw.state !== "awaiting_merge" || kernelState !== "stopped" || lw.pr === null || row === undefined) return;
        const parked = readParkedHead(r.checkout, r.parent_run_id, row);
        if (parked === undefined) return;
        const head = await cachedPrHead(deps.prHead as PrHeadRead, lw.pr, parked.sha, r.checkout, nowMs);
        const view = recheckViewOf({ lwState: lw.state, kernelState, settled: false, declared, pr: lw.pr, parked, head });
        if (view !== null) recheckViews.set(lw.lane, view);
      }),
    );
  }
  const ends = new Map((detail?.lanes ?? []).flatMap((l) => (l.end === null ? [] : [[l.lane, l.end] as const])));
  const tries = readLaneTries(r.checkout, r.parent_run_id, table, ends, r.settled_at !== null);
  const names = [...new Set([...table.map((t) => t.lane), ...(detail?.lanes ?? []).map((l) => l.lane), ...usage.keys()])].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const ownerStops = r.settled_at === null ? ownerStopsOf(store, r.id) : new Map<string, never>();
  const nowMs = deps.nowMs?.() ?? Date.now();
  const starts = (detail?.lanes ?? []).map((l) => Date.parse(l.started_at ?? "")).filter(Number.isFinite);
  const sleeps = starts.length === 0 ? [] : sleepsSince(store, Math.min(...starts));
  const lanes: LaneDetail[] = names.map((name) => {
    const lw = detail?.lanes.find((l) => l.lane === name);
    const row = table.find((t) => t.lane === name);
    const u = usage.get(name);
    const built = detail?.waves.find((w) => w.lanes.includes(name));
    const wave: LaneWave | null =
      built !== undefined
        ? { wave: built.wave, state: built.state, pr: built.pr, branch: built.branch }
        : detail?.next_wave?.lanes.includes(name) === true
          ? { wave: detail.next_wave.wave, state: "working", pr: null, branch: null }
          : null;
    let progress: LaneLogLine[] = [];
    try {
      progress = laneProgress(r, name);
    } catch {
      // unreadable now: the next read tries again
    }
    const pr = lw?.pr ?? null;
    // One the owner stopped waits for exactly that, whatever the coordinator is doing (D208).
    const continueView = lw?.owner_stopped === true && r.settled_at === null ? ({ state: "ready", why: null } as const) : lw !== undefined && r.settled_at === null && lw.state !== null && CONTINUABLE_LANE_STATES.includes(lw.state) ? (resumeNow ??= continueStateOf(store, r)) : null;
    const ownerStop = ownerStopOf({ inFlight: stopsInFlight.get(store)?.get(`${r.id}:${name}`), heldSince: lw?.owner_stopped === true && r.settled_at === null ? ownerStopSince(r.checkout, r.parent_run_id, name) : undefined, stop: ownerStops.get(name), pidStart: row?.pid_start ?? null, kernelState: kernelStates.get(name) ?? null, state: lw?.state ?? null });
    const holds = readHolds(r.checkout, r.parent_run_id, row);
    const kernelState = kernelStates.get(name) ?? null;
    const inFlight = kernelState === "running" || kernelState === "awaiting_input" || kernelState === "resuming";
    const endMs = lw?.ended_at != null ? Date.parse(lw.ended_at) : ownerStop?.state === "stopped" ? Date.parse(ownerStop.at) : inFlight ? nowMs : Number.NaN;
    return {
      lane: name,
      kernel_state: kernelState,
      state: lw?.state ?? null,
      reason: lw?.reason ?? null,
      item: lw?.item ?? row?.item ?? null,
      branch: lw?.branch ?? null,
      pr,
      pr_state: lw?.pr_state ?? null,
      ci: trackedCi(store, pr),
      ci_slot: lw?.ci_slot ?? null,
      started_at: lw?.started_at ?? null,
      ended_at: lw?.ended_at ?? null,
      steps: lw?.steps ?? [],
      wave,
      next: putOffNextOf(tries.get(name)) ?? ownerStopNextOf(ownerStop, continueView) ?? laneNextOf(lw?.owner_stopped === true ? LANE_OWNER_STOPPED_STATE : (lw?.state ?? null), detail?.mode ?? null, lw?.slot_held ?? false),
      holds,
      counted_tokens: u?.counted_tokens ?? 0,
      partial: u?.partial ?? false,
      progress,
      questions: questions.filter((q) => q.lane === name),
      tell: laneTellState(kernelStates.get(name) ?? null, r.settled_at !== null, noteSupport),
      ...(notes.has(name) ? { notes: notes.get(name)?.map((n) => ({ ...n, text: sent.get(n.id)?.text ?? null })) ?? null } : {}),
      // D123: a lane Loomwright reads stalled (its process gone, its work kept) gets the owner's Continue.
      continue: continueView,
      // D149: the watchdog's own rule, on the same read: the owner sees why a waiting lane is left alone.
      waiting_for: wakeDoc === undefined || r.settled_at !== null ? null : (laneWaitPurpose(wakeDoc, name, deps.ps ?? psShared) ?? null),
      guard_off: guardOff.get(name) ?? null,
      network: lw?.network ?? null,
      network_retry: networkRetries.get(name) ?? null,
      recheck: recheckViews.get(name) ?? null,
      recheck_last: rechecks.get(name) ?? null,
      end: lw?.end ?? null,
      put_off: tries.get(name) ?? null,
      owner_stop: ownerStop,
      slowed: laneAtWork(kernelState) && ownerStop === null ? slowedOf(sleeps, laneLastStart(row?.pid_start, lw?.started_at ?? null), nowMs) : null,
      asleep: laneAsleepOf(sleeps, Date.parse(lw?.started_at ?? ""), endMs, holds),
    };
  });
  return {
    lane_run: r.id,
    parent_run_id: r.parent_run_id,
    coordinator_session: r.coordinator_session,
    agent: r.agent,
    settled: r.settled_at !== null,
    counts: kernel?.counts == null ? null : countsWithTries(kernel.counts, tries),
    generated_at: detail?.generated_at ?? null,
    run_started_at: detail?.run_started_at ?? null,
    lanes,
    mode: detail?.mode ?? null,
    fill: detail?.fill ?? null,
    pool: detail === undefined || r.settled_at !== null ? null : lanePoolOf(detail.fill, detail.lanes.map((l) => ({ lane: l.lane, item: l.item, state: l.owner_stopped ? LANE_OWNER_STOPPED_STATE : l.state })), readRunFile(join(r.checkout, parentRunFileOf(r.parent_run_id)))),
    read_error: readError,
    lane_states_read: kernel !== undefined,
    lanes_at_once: laneParallelViewOf({ read: countRead, settled: r.settled_at !== null, declared: parallelDeclared, ownerCommand: r.owner_command !== "" }),
    lanes_at_once_last: laneParallelLastOf(store, r.id),
  };
}

/** D123: whether the owner's Continue would act now on a stalled lane, and if not, what will move the run instead. */
export interface LaneContinueView {
  readonly state: "ready" | "coming";
  readonly why: string | null;
}

/** D123: what `continueLane` would answer before Loomwright's read, from the kernel's own records only (no run-file scan). */
function continueStateOf(store: Store, r: LaneRunRow): LaneContinueView {
  const q = queuedLaunchOf(store, r.parent_run_id, r.checkout);
  if (q !== undefined) return { state: "coming", why: "A resume of this run is queued; it picks this lane up." };
  const live = liveRunSessions(store).find((s) => s.checkout === resolvedPath(r.checkout));
  if (live !== undefined) return { state: "coming", why: `The run's coordinator (session ${live.id}) is working now and picks this lane up.` };
  if (openRunStepsOf(store, r.checkout, r.parent_run_id, () => true).length > 0) return { state: "coming", why: "A kernel step of this run is still running; when it ends, the coordinator is woken and picks this lane up." };
  return { state: "ready", why: null };
}

/**
 * D123: the owner's Continue on one stalled lane of linked run `input.parent_run_id` in `checkout`: Loomwright's
 * `lane-status --json` read for the lane's state and reason, then `continueLane`'s gates and one coordinator wake.
 */
export async function continueOneLane(store: Store, checkout: string, input: LaneStopInput, deps: ContinueOneDeps): Promise<ContinueOutcome> {
  const r = laneRunOf(store, checkout, input.parent_run_id);
  if (r === undefined) return { ok: false, error: "lane_run_unknown", message: `no kernel-started parallel run ${input.parent_run_id} in this workspace` };
  const run = deps.run ?? runScript;
  const recovery: ContinueDeps = {
    now: deps.now,
    readLane: async (lr, lane) => {
      const install = deps.installOf(lr.coordinator_session);
      if (install === undefined) return { error: "the coordinator session's Loomwright install is not recorded" };
      const res = await run(laneScriptOf(install), ["lane-status", parentRunFileOf(lr.parent_run_id), "--json"], { cwd: lr.checkout, timeoutMs: 30_000 });
      const row = parseLaneStatus(res.stdout)?.find((l) => l.lane === lane);
      if (row === undefined) return { error: firstLine(res.stderr) || `Loomwright lists no lane ${lane}` };
      return { state: row.state, reason: row.reason };
    },
    requestWake: (lr, req) => requestWake(store, lr, req),
    queuedLaunch: (runId, co) => queuedLaunchOf(store, runId, co),
  };
  if (r.settled_at === null && ownerStopSince(r.checkout, r.parent_run_id, input.lane) !== undefined) return continueStopped(store, r, input.lane, recovery, run, deps);
  return continueLane(store, r, input.lane, recovery);
}

/** What `continueOneLane` needs. */
export type ContinueOneDeps = LaneViewDeps & {
  readonly now: () => Date;
  /** `SessionManager.laneCommandEnv` for the coordinator session: what a lane the owner stopped is started with. */
  readonly envOf?: (sessionId: number) => NodeJS.ProcessEnv;
};

/** `lane-launch`'s ceiling, as the owner's other launches (`./lane-note.ts`). */
const LAUNCH_TIMEOUT_MS = 180_000;

/**
 * The owner's Continue on a lane they stopped: it releases their stop, then the lane goes on one of three ways.
 * - A launch was refused while it was stopped, or an answer waits for it: Loomwright's own way back starts it.
 * - The run's coordinator is idle: today's Continue, one wake of it (`continueLane`).
 * - The coordinator is working, or the lane reads neither stalled nor died: the kernel starts the lane itself, with the
 *   resume Loomwright's reason names, or its own run's. That coordinator was told to leave the lane alone, so it would never pick it up.
 * Whatever does not take leaves the lane stopped as it was.
 */
async function continueStopped(store: Store, r: LaneRunRow, lane: string, recovery: ContinueDeps, run: ScriptRun, deps: ContinueOneDeps): Promise<ContinueOutcome> {
  const no = (error: string, message: string): ContinueOutcome => ({ ok: false, error, message });
  if (isKillSwitchEngaged(store)) return no("kill_switch", "the kill switch is on");
  const status = parseRunFileStatus(r);
  if (status !== "running") return no("run_not_running", `run ${r.parent_run_id} reads ${status}: resume it from its card first`);
  const install = deps.installOf(r.coordinator_session);
  const row = readLaneTable(r.checkout, r.parent_run_id)?.find((t) => t.lane === lane);
  if (install === undefined || row === undefined || !isLaneDirOf(row.path, r.checkout, r.parent_run_id)) return no("lane_unreadable", `${lane} can't be read now`);
  const read = await recovery.readLane(r, lane);
  if ("error" in read) return no("lane_unreadable", `${lane} can't be read now: ${read.error}`);
  const target: OwnerStopTarget = { run, install, checkout: r.checkout, parentRunId: r.parent_run_id, lane };
  const kept = (why: string): ContinueOutcome => no("stop_not_released", `${lane} stays stopped: Loomwright did not release it (${why}). Try again.`);
  const wayBack = read.state === "held_for_load" || read.state === "answer_pending";
  if (!wayBack && CONTINUABLE_LANE_STATES.includes(read.state) && continueStateOf(store, r).state === "ready") {
    const woke = await withOwnerStopReleased(target, () => continueLane(store, r, lane, recovery), (out) => out.ok);
    return woke.released ? woke.result : kept(woke.why);
  }
  let env: NodeJS.ProcessEnv;
  try {
    if (deps.envOf === undefined) throw new Error("this kernel can't start lanes");
    env = withoutGateOptout(deps.envOf(r.coordinator_session));
  } catch (err) {
    return no("lane_env_unavailable", err instanceof Error ? firstLine(err.message) : "no lane environment");
  }
  let started: ContinueOutcome;
  if (wayBack) {
    const freed = await releaseOwnerStop(target, env);
    if (!freed.ok) return kept(freed.why);
    const after = await recovery.readLane(r, lane);
    started = { ok: true, outcome: !("error" in after) && after.state === read.state ? "waiting" : "started", lane };
  } else {
    // A died lane's reason names no resume; Loomwright's protocol has one for it, its own run (`lanes.md`, "died").
    const resume = resumeNamedBy(read.reason) ?? (isRunId(row.run_id) ? ({ form: "resume_run", runId: row.run_id } as const) : undefined);
    if (resume === undefined || (resume.form === "resume_run" && resume.runId !== row.run_id)) return no("resume_unnamed", `Loomwright names no way to go on with ${lane}: ${read.reason ?? `it reads ${read.state}`}`);
    const args = ["lane-launch", row.path, "--owner-command", r.owner_command, ...(resume.form === "continue" ? ["--continue"] : ["--resume-run", resume.runId])];
    const launched = await withOwnerStopReleased(
      target,
      async (): Promise<ContinueOutcome> => {
        try {
          const out = await run(laneScriptOf(install), args, { cwd: r.checkout, env, timeoutMs: LAUNCH_TIMEOUT_MS });
          // Exit 4: the machine has no room now. Loomwright starts the lane when it has.
          if (out.code === 0 || out.code === 4) return { ok: true, outcome: out.code === 0 ? "started" : "waiting", lane };
          return no("lane_launch_refused", `${lane} was not started: ${firstLine(out.stdout) || firstLine(out.stderr) || `lane-launch exited ${String(out.code)}`}`);
        } catch (err) {
          return no("lane_launch_failed", `${lane} was not started: ${err instanceof Error ? firstLine(err.message) : "Loomwright could not run"}`);
        }
      },
      (out) => out.ok,
    );
    if (!launched.released) return kept(launched.why);
    started = launched.result;
  }
  if (started.ok) {
    try {
      appendEvent(store, LANE_CONTINUE_EVENT, { sessionId: null, taskId: null }, { lane_run: r.id, parent_run_id: r.parent_run_id, checkout: r.checkout, lane, state: read.state, reason: read.reason, by: "owner", outcome: started.outcome }, deps.now().toISOString());
    } catch {
      // The lane was started either way.
    }
  }
  return started;
}

/** The parent run file's `## Status` word, or `unreadable`. */
function parseRunFileStatus(r: LaneRunRow): string {
  return /^## Status:[ \t]*(\w+)/m.exec(readRunFile(join(r.checkout, parentRunFileOf(r.parent_run_id))) ?? "")?.[1] ?? "unreadable";
}

/** The owner's Stop on one lane. */
export interface LaneStopInput {
  readonly parent_run_id: string;
  readonly lane: string;
}

/** Checks the body's shape. Pure. */
export function laneStopInputOf(body: unknown): LaneStopInput | { readonly error: string } {
  const b = rec(body);
  if (!isRunId(b.parent_run_id)) return { error: "parent_run_id, a Loomwright run id" };
  if (!isLaneName(b.lane)) return { error: "lane, L1 to L99" };
  return { parent_run_id: b.parent_run_id, lane: b.lane };
}

/** Whether the stopped lane stays stopped until the owner continues it, or why it may be started again. */
export type OwnerHoldView = { readonly held: true } | { readonly held: false; readonly why: string };

/**
 * Stop one lane of linked run `input.parent_run_id` in `checkout` through the existing `stopLane` (mode `stop`, never a
 * kill), and append one `lane_stop_owner` event naming its outcome. Refused for an unlinked run, a
 * settled one, a lane the table does not name or one already removed or abandoned.
 *
 * The owner's stop is placed first (`placeOwnerStop`), so no pass ever reads the lane died without it: Loomwright then
 * refuses to start the lane until the owner continues it. When Loomwright refuses the hold the lane is stopped all the
 * same, and `hold` says it may be started again. A removed lane needs none (`hold` null).
 */
export async function stopOneLane(
  store: Store,
  checkout: string,
  input: LaneStopInput,
  deps: LaneViewDeps & { readonly now: () => Date; readonly stop?: StopLaneDeps },
): Promise<{ readonly ok: true; readonly outcome: LaneStopOutcome; readonly hold: OwnerHoldView | null } | { readonly ok: false; readonly error: string; readonly message: string }> {
  const r = laneRunOf(store, checkout, input.parent_run_id);
  if (r === undefined) return { ok: false, error: "lane_run_unknown", message: `no kernel-started parallel run ${input.parent_run_id} in this workspace` };
  if (r.settled_at !== null) return { ok: false, error: "lane_run_settled", message: `${input.parent_run_id} has finished; its lanes are closed out` };
  const install = deps.installOf(r.coordinator_session);
  if (install === undefined) return { ok: false, error: "loomwright_unavailable", message: "the coordinator session's Loomwright install is not recorded" };
  const table = readLaneTable(r.checkout, r.parent_run_id);
  if (table === undefined) return { ok: false, error: "lane_table_unreadable", message: "the run's lane table can't be read now" };
  const row = table.find((t) => t.lane === input.lane);
  if (row === undefined) return { ok: false, error: "lane_unknown", message: `${input.parent_run_id} has no lane ${input.lane}` };
  if (row.state === "removed" || row.state === "abandoned") return { ok: false, error: "lane_not_live", message: `${input.lane} is already ${row.state}` };
  // Named while it runs: Loomwright's own stop may take three minutes, and the page must say so, not "stalled".
  const inFlight = stopsInFlight.get(store) ?? new Map<string, string>();
  stopsInFlight.set(store, inFlight);
  const key = `${r.id}:${input.lane}`;
  if (inFlight.has(key)) return { ok: false, error: "lane_stopping", message: `${input.lane} is already stopping` };
  return { ok: true, ...(await stopTracked(store, r, install, row, deps)) };
}

/** `stopAndRecord`, named as under way until it ends. */
async function stopTracked(store: Store, r: LaneRunRow, install: string, row: LaneTableRow, deps: Parameters<typeof stopAndRecord>[4]): ReturnType<typeof stopAndRecord> {
  const inFlight = stopsInFlight.get(store) ?? new Map<string, string>();
  stopsInFlight.set(store, inFlight);
  const works = stopWork.get(store) ?? new Map<string, Promise<unknown>>();
  stopWork.set(store, works);
  const key = `${r.id}:${row.lane}`;
  inFlight.set(key, deps.now().toISOString());
  const work = stopAndRecord(store, r, install, row, deps);
  works.set(key, work);
  try {
    return await work;
  } finally {
    inFlight.delete(key);
    works.delete(key);
  }
}

/**
 * Stop `lane` again when the owner stopped it while the kernel was starting it, since `began` (D304): their Stop read the
 * lane before its new process was on the table, so it found nothing to end. Answers whether they had stopped it.
 */
export async function stopIfOwnerStopped(store: Store, r: LaneRunRow, lane: string, install: string, began: string, deps: { readonly now: () => Date; readonly stop?: StopLaneDeps }): Promise<boolean> {
  const work = stopWork.get(store)?.get(`${r.id}:${lane}`);
  const recorded = store
    .prepare<[string, number, string, string], number>("SELECT 1 FROM events WHERE kind = ? AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.lane') = ? AND at >= ? LIMIT 1")
    .pluck()
    .get(LANE_STOP_OWNER_EVENT, r.id, lane, began);
  if (work === undefined && recorded === undefined && ownerStopSince(r.checkout, r.parent_run_id, lane) === undefined) return false;
  await work?.catch(() => undefined);
  // Read now, so that the process this start made is the one that is ended.
  const row = readLaneTable(r.checkout, r.parent_run_id)?.find((t) => t.lane === lane);
  if (row !== undefined && row.state !== "removed" && row.state !== "abandoned" && laneMayRun(row, (deps.stop ?? realStopDeps).ps)) await stopTracked(store, r, install, row, deps);
  return true;
}

/** The owner's hold, `stopLane`, then its `lane_stop_owner` event, which names the launch it ended (`pid_start`). */
async function stopAndRecord(store: Store, r: LaneRunRow, install: string, row: LaneTableRow, deps: { readonly now: () => Date; readonly run?: ScriptRun; readonly stop?: StopLaneDeps }): Promise<{ readonly outcome: LaneStopOutcome; readonly hold: OwnerHoldView | null }> {
  const target: OwnerStopTarget = { run: deps.run ?? deps.stop?.run ?? runScript, install, checkout: r.checkout, parentRunId: r.parent_run_id, lane: row.lane };
  const placed: HoldResult = await placeOwnerStop(target);
  const outcome = await stopLane(deps.stop ?? realStopDeps, install, r.checkout, r.parent_run_id, row, "stop");
  if (placed.ok && outcome.outcome === "removed") await releaseOwnerStop(target);
  const hold: OwnerHoldView | null = outcome.outcome === "removed" ? null : placed.ok ? { held: true } : { held: false, why: placed.why };
  try {
    appendEvent(
      store,
      LANE_STOP_OWNER_EVENT,
      { sessionId: r.coordinator_session, taskId: null },
      { lane_run: r.id, parent_run_id: r.parent_run_id, checkout: r.checkout, mode: "stop", by: "owner", lane: outcome.lane, outcome: outcome.outcome, detail: outcome.detail, pid_start: row.pid_start, ...(hold === null ? {} : { held: hold.held, ...(hold.held ? {} : { hold_why: hold.why }) }) },
      deps.now().toISOString(),
    );
  } catch {
    // The stop ran either way.
  }
  return { outcome, hold };
}
