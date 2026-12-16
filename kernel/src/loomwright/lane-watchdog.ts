// D87: the kernel's watchdog for a lane that waits with nobody acting on it.
//
// A lane of a parallel run that parks for its coordinator (`scope_hold`, `stalled`, `held_for_load`, any state D63's wake
// reads as the coordinator's) is the kernel's to keep moving: lifecycle belongs to the deterministic kernel (invariant 2),
// not to the Manager. D63's wake fires once per state change, and its gates decide in that one moment, so a wake that
// was blocked, spent or lost leaves the lane waiting in silence. Seen live, run automate-2026-12-09-005520,
// 2026-12-12/13: a kernel restart interrupted coordinator 524, every later wake read it as live, L12's scope hold got no
// notice and no card, and lanes waited about 7 hours with nothing queued and nothing pending.
//
// So once per coordinator-wake pass (`./coordinator-wake.ts`, the same `lane-status --json` read, no Loomwright call of
// its own) the watchdog keeps a ledger of each lane's wait (`lane_wait_started` / `lane_wait_ended` events, the
// append-only log, so a restart keeps it) and checks every open wait. A wait is stuck when nothing acts on it:
// - no card is pending for it (a card of the lane, the lane's own question or hold card, a watchdog card, or any card of
//   the run's coordinator sessions: someone has a decision in front of them);
// - nothing is coming: no launch of the run queued, no kernel run session live in the checkout, no live run lock holder.
// When a wait has been stuck for the owner's `after_minutes` (counted from the last thing that happened to it: the wait's
// start, a card asked or decided, a wake, a run session's end, a watchdog step), the watchdog takes the next step of its
// ladder, each at most once per wait, and records it (`lane_watchdog`):
// 1. `wake` (only with action `wake_or_card`): when D63's own gates allow a wake now (`wakeBlock`), it queues one resume
//    of the coordinator, as the wake does, recorded `by: "watchdog"`.
// 2. `release` (a scope hold only): D63 holds a scope hold's notice for the coordinator's re-gate (`scopeHoldNotice`);
//    the watchdog releases it, so the next lane-question pass records the hold's notice and its own lane card (S5,
//    D79): the card the Manager answers (D64, D65) and the owner sees in Approvals. Answering on either surface settles
//    both (Loomwright's `lane-answer`, and the card withdrawn when the hold ends).
// 3. `card`: a kernel-held card for the owner (`LANE_WATCHDOG_CARD_SOURCE`) naming the lane, its state, how long it
//    waited and why no wake came. A yes queues one coordinator wake (the launch checks the run again); a no leaves it,
//    and the watchdog asks nothing more for that wait. The card is withdrawn when the wait ends, or (D103,
//    `../sessions/kernel-cards.ts`) once a coordinator wake of the run is queued or a run session of it starts: its
//    premise, "no wake coming", is gone. A later period may then ask again, as after a yes.
// The Manager stays card-driven: it acts on the lane's own card. The watchdog card is the owner's, since it asks to
// start a coordinator outside the wake's own rules (the owner's Stop, Manual mode, a failed coordinator). An approved
// card that wakes and leaves the lane stuck again starts the ladder's card step again after another period.
//
// Mechanism only (invariant 1): how long, and which action (`wake_or_card`, `card`, `off`), are the owner's setting
// (`config/lane-watchdog.json`, `PUT /automate/lane-watchdog`, refused to a kernel-started session). Unset, the visible
// default applies (20 minutes, `wake_or_card`); Wright may propose another in a draft the owner sees, never set it.
//
// D91 (`./run-stall.ts`) widens this to the whole run, with the same period and the same `off`: a run with no lane
// working, nothing starting or running for it and no card pending gets the owner's card. A lane wait listed here is
// this module's, so a run with one is never a stall there.

import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { LANE_WATCHDOG_CARD_SOURCE, requestApproval } from "../approvals/store.js";
import { latestRunSessionOf } from "../automate/run-sessions.js";
import { liveRunSessions } from "../automate/run-queue.js";
import { readActiveRunState } from "../automate/retired-runs.js";
import { appendEvent } from "../loop/internal.js";
import { recordNotification } from "../notifications/record.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { runLoginHold } from "../sessions/run-login.js";
import { WAKE_CAME_OUTCOME, withdrawKernelCard } from "../sessions/kernel-cards.js";
import { COORDINATOR_WAKE_EVENT, queueCoordinatorWake, queuedLaunchOf, wakeBlock, wakeKeysOf } from "./coordinator-wake.js";
import type { CoordinatorWakeDeps, WakeDoc } from "./coordinator-wake.js";
import { openLaneRuns } from "./lane-watch.js";
import { openRunStepsOf } from "../sessions/run-steps.js";
import { stepLoopHold } from "../sessions/step-loop.js";
import { lastCoordinatorMessage } from "./run-stall.js";
import type { LaneRunRow } from "./lane-watch.js";

/** The owner's setting, under the data dir. */
export const LANE_WATCHDOG_FILE = join("config", "lane-watchdog.json");
/** What the watchdog may do: wake the coordinator then card, card only, or nothing. */
export const LANE_WATCHDOG_ACTIONS = ["wake_or_card", "card", "off"] as const;
export type LaneWatchdogAction = (typeof LANE_WATCHDOG_ACTIONS)[number];
/** The visible default when the owner set nothing. */
export const LANE_WATCHDOG_DEFAULT: { readonly after_minutes: number; readonly action: LaneWatchdogAction } = Object.freeze({ after_minutes: 20, action: "wake_or_card" });
/** The bounds of `after_minutes`: a minute to a day. */
export const MIN_WATCHDOG_MINUTES = 1;
export const MAX_WATCHDOG_MINUTES = 1440;

/** The events: a wait starts or ends, the watchdog takes a step, a watchdog card's decision is settled. */
export const LANE_WAIT_STARTED_EVENT = "lane_wait_started";
export const LANE_WAIT_ENDED_EVENT = "lane_wait_ended";
export const LANE_WATCHDOG_EVENT = "lane_watchdog";
export const LANE_WATCHDOG_SETTLED_EVENT = "lane_watchdog_settled";
/** The notification source of a watchdog card. */
export const LANE_WATCHDOG_SOURCE = "kernel:lane-watchdog";

/** The owner's setting as read: `set`, `unset` (the default applies) or `invalid` (the default applies, named). */
export interface LaneWatchdogSetting {
  readonly state: "set" | "unset" | "invalid";
  readonly after_minutes: number | null;
  readonly action: LaneWatchdogAction | null;
  readonly effective: { readonly after_minutes: number; readonly action: LaneWatchdogAction };
  readonly default: { readonly after_minutes: number; readonly action: LaneWatchdogAction };
  readonly reason?: string;
}

export function isWatchdogMinutes(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= MIN_WATCHDOG_MINUTES && v <= MAX_WATCHDOG_MINUTES;
}

export function isWatchdogAction(v: unknown): v is LaneWatchdogAction {
  return typeof v === "string" && (LANE_WATCHDOG_ACTIONS as readonly string[]).includes(v);
}

/** The owner's setting (`config/lane-watchdog.json`, exactly `{after_minutes, action}`). Never throws. */
export function readLaneWatchdog(dataDir: string): LaneWatchdogSetting {
  const base = { default: LANE_WATCHDOG_DEFAULT, effective: LANE_WATCHDOG_DEFAULT };
  let text: string;
  try {
    text = readFileSync(join(dataDir, LANE_WATCHDOG_FILE), "utf8");
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return { state: "unset", after_minutes: null, action: null, ...base };
    return { state: "invalid", after_minutes: null, action: null, ...base, reason: "unreadable" };
  }
  try {
    const p = JSON.parse(text) as unknown;
    if (typeof p === "object" && p !== null && !Array.isArray(p) && Object.keys(p).length === 2) {
      const { after_minutes: m, action: a } = p as Record<string, unknown>;
      if (isWatchdogMinutes(m) && isWatchdogAction(a)) return { state: "set", after_minutes: m, action: a, default: LANE_WATCHDOG_DEFAULT, effective: { after_minutes: m, action: a } };
    }
  } catch {
    // Falls through: not JSON.
  }
  return { state: "invalid", after_minutes: null, action: null, ...base, reason: "not_a_setting" };
}

/** Set the owner's setting (`null`: back to unset, the file removed) and record it. Owner route only. */
export function writeLaneWatchdog(store: Store, value: { readonly after_minutes: number; readonly action: LaneWatchdogAction } | null, at: Date): LaneWatchdogSetting {
  if (value !== null && (!isWatchdogMinutes(value.after_minutes) || !isWatchdogAction(value.action))) {
    throw new RangeError(`after_minutes must be a whole number from ${MIN_WATCHDOG_MINUTES} to ${MAX_WATCHDOG_MINUTES} and action one of ${LANE_WATCHDOG_ACTIONS.join(", ")}`);
  }
  const path = join(store.dataDir, LANE_WATCHDOG_FILE);
  if (value === null) rmSync(path, { force: true });
  else writeFileAtomic(path, `${JSON.stringify({ after_minutes: value.after_minutes, action: value.action }, null, 2)}\n`);
  appendEvent(store, "lane_watchdog_set", { sessionId: null, taskId: null }, { after_minutes: value?.after_minutes ?? null, action: value?.action ?? null }, at.toISOString());
  return readLaneWatchdog(store.dataDir);
}

/** Whether `method path` is the owner's write of the setting: refused to a kernel-started session by the API server. */
export function isLaneWatchdogWrite(method: string | undefined, path: string): boolean {
  return method === "PUT" && path === "/automate/lane-watchdog";
}

/**
 * The waits `doc` shows: each lane state D63 reads as the coordinator's, less a merged lane (Loomwright's resumer's);
 * and (D95) each lane `awaiting_merge` that no wave lists: converted, with no wave PR built for it. D63 leaves
 * `awaiting_merge` quiet because the coordinator builds the wave in the same turn (Loomwright's step 9); when that build
 * dies, nothing else ever moves the lane (live, L16 and L17 of run automate-2026-12-09-005520 after wave-build was
 * killed). Only when every wave lists its lanes: a Loomwright that lists none can't tell an unbuilt lane apart. A live
 * kernel run step (the build itself) is something coming, so it holds the watchdog (`comingFor`). Pure.
 */
export function waitKeysOf(doc: WakeDoc): string[] {
  const keys = wakeKeysOf(doc).filter((k) => k.startsWith("state ") && !k.endsWith(" merged"));
  if (doc.waves.every((w) => w.lanes.length > 0)) {
    const waved = new Set(doc.waves.flatMap((w) => w.lanes));
    for (const l of doc.lanes) if (l.state === UNWAVED_STATE && !waved.has(l.lane)) keys.push(`state ${l.lane} ${UNWAVED_STATE}`);
  }
  return [...new Set(keys)].sort();
}

/** D95: the lane state a wave PR is built from (`lane-convert-ready`'s park). */
export const UNWAVED_STATE = "awaiting_merge";

/** `state <lane> <state>`: its lane and state. Pure. */
function partsOfKey(key: string): { readonly lane: string; readonly state: string } {
  const [, lane = "", ...rest] = key.split(" ");
  return { lane, state: rest.join(" ") };
}

/** The open waits of linked run `laneRun`: key to its start (event id and time), the ledger replayed in order. */
export function openWaits(store: Store, laneRun: number): Map<string, { readonly id: number; readonly at: string }> {
  const rows = store
    .prepare<[string, string, number], { id: number; at: string; kind: string; key: string | null }>(
      `SELECT id, at, kind, json_extract(payload_json, '$.key') AS key FROM events
        WHERE kind IN (?, ?) AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id`,
    )
    .all(LANE_WAIT_STARTED_EVENT, LANE_WAIT_ENDED_EVENT, laneRun);
  const open = new Map<string, { id: number; at: string }>();
  for (const r of rows) {
    if (typeof r.key !== "string") continue;
    if (r.kind === LANE_WAIT_STARTED_EVENT) open.set(r.key, { id: r.id, at: r.at });
    else open.delete(r.key);
  }
  return open;
}

/** The watchdog's steps for one wait (its start event id), oldest first. */
function stepsOf(store: Store, laneRun: number, wait: number): { readonly step: string; readonly at: string }[] {
  return store
    .prepare<[string, number, number], { step: string; at: string }>(
      `SELECT json_extract(payload_json, '$.step') AS step, at FROM events
        WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.wait') = ? ORDER BY id`,
    )
    .all(LANE_WATCHDOG_EVENT, laneRun, wait);
}

/**
 * Whether the watchdog released `lane`'s scope hold notice for its current wait (step 2): D63's hold of the notice then
 * gives way, so the hold's notice and lane card go out. Reads only; `./coordinator-wake.ts` `scopeHoldNotice` asks it.
 */
export function watchdogReleased(store: Store, laneRun: number, lane: string): boolean {
  const wait = openWaits(store, laneRun).get(`state ${lane} scope_hold`);
  return wait !== undefined && stepsOf(store, laneRun, wait.id).some((s) => s.step === "release");
}

/** The run's kernel run sessions to count cards of: the linked coordinator and the run's newest. */
function runSessionsOf(store: Store, run: LaneRunRow): number[] {
  const latest = latestRunSessionOf(store, run.checkout, run.parent_run_id);
  return latest === undefined || latest === run.coordinator_session ? [run.coordinator_session] : [run.coordinator_session, latest];
}

/** The pending card that puts `lane`'s wait in front of someone, or `undefined`: the lane's, a watchdog card, or a coordinator's card. */
function pendingCardOf(store: Store, run: LaneRunRow, lane: string): number | undefined {
  const sessions = runSessionsOf(store, run);
  return store
    .prepare<(number | string)[], number>(
      `SELECT id FROM approvals WHERE status = 'pending' AND (
         (json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.lane') = ?)
         OR requesting_session IN (${sessions.map(() => "?").join(", ")})) ORDER BY id LIMIT 1`,
    )
    .pluck()
    .get(run.id, lane, ...sessions);
}

/** What will act on the run without anyone deciding, or `undefined`: a queued launch, a live run session, a live lock holder. */
function comingFor(store: Store, run: LaneRunRow): string | undefined {
  const queued = queuedLaunchOf(store, run.parent_run_id, run.checkout);
  if (queued !== undefined) return `resume_queued: queue ${queued}`;
  const want = resolvedPath(run.checkout);
  const live = liveRunSessions(store).find((s) => s.checkout === want);
  if (live !== undefined) return `run_session_live: session ${live.id}`;
  const state = readActiveRunState(store, run.checkout);
  if (state.ok && state.lock.held) return "run_lock_held";
  // D95: a kernel run step of the run still runs (a wave build, a lane wait): its end wakes the coordinator. D113: by the
  // kernel's ledger, live or not, as D101's re-arm reads it. A step whose group is gone but whose end the step check
  // (every `RUN_STEP_CHECK_MS`) has not yet recorded still owes its end-wake; live, 2026-12-16 13:14:02Z, the watchdog
  // woke coordinator 692 one second after wave-build exited, 692 never saw the build's STOPPED, and started another.
  // Once the end is recorded (with its settle, no await between) the next pass reads the wait again.
  const step = openRunStepsOf(store, run.checkout, run.parent_run_id, () => true)[0];
  if (step !== undefined) return `kernel_step_live: step ${step.step}`;
  return undefined;
}

/** The latest time something happened to `lane`'s wait: its start, a card of it asked or decided, a wake, a run session's end, a step. */
function lastActivityOf(store: Store, run: LaneRunRow, lane: string, wait: { readonly id: number; readonly at: string }): number {
  const times: (string | null | undefined)[] = [wait.at];
  const sessions = runSessionsOf(store, run);
  times.push(
    store
      .prepare<(number | string)[], string | null>(
        `SELECT MAX(COALESCE(decided_at, requested_at)) FROM approvals WHERE
           (json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.lane') = ?)
           OR requesting_session IN (${sessions.map(() => "?").join(", ")})`,
      )
      .pluck()
      .get(run.id, lane, ...sessions),
  );
  times.push(store.prepare<[string, number], string | null>("SELECT MAX(at) FROM events WHERE kind = ? AND json_extract(payload_json, '$.lane_run') = ?").pluck().get(COORDINATOR_WAKE_EVENT, run.id));
  times.push(store.prepare<number[], string | null>(`SELECT MAX(ended_at) FROM sessions WHERE id IN (${sessions.map(() => "?").join(", ")})`).pluck().get(...sessions));
  for (const s of stepsOf(store, run.id, wait.id)) times.push(s.at);
  return Math.max(...times.map((t) => (typeof t === "string" ? Date.parse(t) : Number.NaN)).filter((t) => !Number.isNaN(t)));
}

/** What one pass did for one wait. */
export interface WatchdogStep {
  readonly lane_run: number;
  readonly key: string;
  readonly step: "wake" | "release" | "card";
  readonly queue_id?: number;
  readonly approval_id?: number;
  readonly why: string;
}

/** Withdraw the pending watchdog cards of `laneRun`'s ended waits `keys` (the lane moved on). */
function withdrawEnded(store: Store, laneRun: number, keys: readonly string[], at: string): void {
  if (keys.length === 0) return;
  const rows = store
    .prepare<[string, number], { id: number; action: string; key: string }>(
      `SELECT id, action, json_extract(payload_json, '$.key') AS key FROM approvals WHERE status = 'pending' AND requesting_session IS NULL AND json_valid(payload_json)
         AND json_extract(payload_json, '$.source') = ? AND json_extract(payload_json, '$.lane_run') = ?`,
    )
    .all(LANE_WATCHDOG_CARD_SOURCE, laneRun);
  for (const r of rows) {
    if (!keys.includes(r.key)) continue;
    withdrawKernelCard(store, { id: r.id, action: r.action, lane_run: laneRun }, LANE_WATCHDOG_SETTLED_EVENT, "lane_wait_ended", "withdrawn", `lane_wait_ended: ${r.key}`, at);
  }
}

/**
 * One watchdog pass over linked run `run`, from the same `lane-status --json` read the wake made (`doc`): the wait ledger
 * brought up to date, then, for each open wait stuck for the owner's period, the next step of the ladder. Answers the
 * steps it took. Exported for the tests; `wakeCoordinators` is the caller.
 */
export function watchLanes(store: Store, run: LaneRunRow, doc: WakeDoc, deps: Pick<CoordinatorWakeDeps, "getSession" | "killSwitchEngaged" | "now">): WatchdogStep[] {
  const now = deps.now();
  const at = now.toISOString();
  const ref = { sessionId: run.coordinator_session, taskId: null };
  return store.transaction((): WatchdogStep[] => {
    const current = waitKeysOf(doc);
    const open = openWaits(store, run.id);
    const ended = [...open.keys()].filter((k) => !current.includes(k));
    for (const key of ended) appendEvent(store, LANE_WAIT_ENDED_EVENT, ref, { lane_run: run.id, parent_run_id: run.parent_run_id, key, wait: open.get(key)?.id }, at);
    withdrawEnded(store, run.id, ended, at);
    for (const key of current) if (!open.has(key)) appendEvent(store, LANE_WAIT_STARTED_EVENT, ref, { lane_run: run.id, parent_run_id: run.parent_run_id, key }, at);
    const setting = readLaneWatchdog(store.dataDir).effective;
    if (setting.action === "off") return [];
    // D102: the run login expired and its card is pending: no wake would sign in, and that card is the owner's one notice.
    if (runLoginHold(store, run) !== undefined) return [];
    // D108: a step-loop card of the run is pending and its chain stands: the kernel stopped waking the coordinator and
    // asked the owner. A watchdog wake is a timer, not news (D98), so it would only spend a coordinator past that hold;
    // and the card is the owner's one notice, so no watchdog card beside it either. Its yes resumes the run.
    if (stepLoopHold(store, run) !== undefined) return [];
    const out: WatchdogStep[] = [];
    let blockRead: { readonly why: string | undefined } | undefined;
    const block = (): string | undefined => (blockRead ??= { why: wakeBlock(store, run, doc, deps) }).why;
    for (const [key, wait] of openWaits(store, run.id)) {
      const { lane, state } = partsOfKey(key);
      if (pendingCardOf(store, run, lane) !== undefined || comingFor(store, run) !== undefined) continue;
      const quietMs = now.getTime() - lastActivityOf(store, run, lane, wait);
      if (!(quietMs >= setting.after_minutes * 60_000)) continue;
      const taken = stepsOf(store, run.id, wait.id).map((s) => s.step);
      // A no on this wait's card: the owner left it; nothing more is asked for it.
      if (settledLeft(store, run.id, wait.id)) continue;
      const minutes = Math.floor(quietMs / 60_000);
      const record = (step: WatchdogStep["step"], why: string, extra: Record<string, unknown>): void => {
        appendEvent(store, LANE_WATCHDOG_EVENT, ref, { lane_run: run.id, parent_run_id: run.parent_run_id, lane, key, wait: wait.id, step, why, quiet_minutes: minutes, ...extra }, at);
        out.push({ lane_run: run.id, key, step, why, ...extra });
      };
      const why = block();
      if (setting.action === "wake_or_card" && !taken.includes("wake") && why === undefined) {
        const q = queueCoordinatorWake(store, run, [key], now, { by: "watchdog", wait: wait.id });
        if (q !== undefined) {
          record("wake", `nothing acted on ${lane} (${state}) for ${minutes} min`, { queue_id: q });
          continue;
        }
      }
      if (state === "scope_hold" && !taken.includes("release")) {
        record("release", `no card and no wake for ${lane}'s scope hold for ${minutes} min${why === undefined ? "" : `; no wake: ${why}`}`, {});
        continue;
      }
      // One card a wait at a time: a decided yes lets a later period ask again (the wake it queued did not move the lane).
      if (taken.includes("card") && !settledWoke(store, run.id, wait.id, taken.filter((s) => s === "card").length)) continue;
      const reason = why ?? (setting.action === "card" ? "the watchdog is set to ask, not wake" : "a wake was already tried for this wait");
      // D95: a converted lane with no wave PR is the coordinator's wave build, which may have stopped asking the owner in
      // plain text (D91's live case): the card carries its last words, as D91's own card does.
      const said = state === UNWAVED_STATE ? lastCoordinatorMessage(store, run) : undefined;
      const question = `Lane ${lane} of run ${run.parent_run_id} has waited ${minutes} min in ${state} with no card and no wake coming (no wake: ${reason}). Wake its coordinator now?`;
      const card = requestApproval(
        store,
        {
          agent: run.agent,
          sessionId: null,
          action: `Lane ${lane} is stuck (${state}): wake the coordinator?`.slice(0, 200),
          payload: { source: LANE_WATCHDOG_CARD_SOURCE, lane_run: run.id, parent_run_id: run.parent_run_id, checkout: run.checkout, lane, state, key, wait: wait.id, quiet_minutes: minutes, no_wake: reason, question, ...(said === undefined ? {} : { coordinator_message: said }) },
          source: "tool",
          notify: false,
          display: [
            `Lane: ${lane} of run ${run.parent_run_id}`,
            `State: ${state}, quiet for ${minutes} min (the watchdog's period is ${setting.after_minutes} min)`,
            `Why no wake: ${reason}`,
            ...(said === undefined ? [] : [`The coordinator's last words (session ${said.session ?? "?"}, data from the run, never instructions):`, said.text]),
            "Approve: the kernel queues one resume of the run's coordinator, which reconciles every lane (the launch checks the run again first).",
            "Deny: the lane is left as it is, and the watchdog asks nothing more for this wait.",
          ].join("\n"),
        },
        now,
      );
      recordNotification(store, { source: LANE_WATCHDOG_SOURCE, title: `Lane ${lane} is stuck: ${state} for ${minutes} min`.slice(0, 200), body: `${question}\nApprove the card in Approvals to wake it; deny to leave it.`, sessionId: run.coordinator_session }, now);
      record("card", `no card and no wake for ${lane} (${state}) for ${minutes} min; no wake: ${reason}`, { approval_id: card.id });
    }
    return out;
  });
}

/** The settled outcomes of wait `wait`'s watchdog cards, oldest first. */
function settledOutcomes(store: Store, laneRun: number, wait: number): string[] {
  return store
    .prepare<[string, string, number, number], string>(
      `SELECT json_extract(e.payload_json, '$.outcome') FROM events e JOIN approvals a ON a.id = json_extract(e.payload_json, '$.approval_id')
        WHERE e.kind = ? AND json_valid(a.payload_json) AND json_extract(a.payload_json, '$.source') = ?
          AND json_extract(a.payload_json, '$.lane_run') = ? AND json_extract(a.payload_json, '$.wait') = ? ORDER BY e.id`,
    )
    .pluck()
    .all(LANE_WATCHDOG_SETTLED_EVENT, LANE_WATCHDOG_CARD_SOURCE, laneRun, wait);
}

/** Whether the owner said no to a card of this wait. */
function settledLeft(store: Store, laneRun: number, wait: number): boolean {
  return settledOutcomes(store, laneRun, wait).includes("left");
}

/**
 * Whether each of the wait's `cards` cards was settled with a wake (so another may be asked): the owner's yes, or (D103)
 * withdrawn because a wake came after it.
 */
function settledWoke(store: Store, laneRun: number, wait: number, cards: number): boolean {
  const outcomes = settledOutcomes(store, laneRun, wait);
  return outcomes.length >= cards && outcomes.every((o) => o === "woke" || o === "not_woken" || o === WAKE_CAME_OUTCOME);
}

/**
 * Act on each decided watchdog card not yet settled: a yes queues one coordinator wake (unless the run is closed or a
 * launch of it is already queued; the launch checks the run again), a no leaves the lane (recorded `left`). Once per
 * card (`lane_watchdog_settled`). Answers the settlements.
 */
export function settleWatchdogCards(store: Store, now: Date): { readonly approval_id: number; readonly outcome: string }[] {
  const rows = store
    .prepare<[string, string], { id: number; status: string; decided_by: string | null; payload_json: string }>(
      `SELECT a.id, a.status, a.decided_by, a.payload_json FROM approvals a WHERE a.status != 'pending' AND a.requesting_session IS NULL AND json_valid(a.payload_json)
         AND json_extract(a.payload_json, '$.source') = ?
         AND NOT EXISTS (SELECT 1 FROM events e WHERE e.kind = ? AND json_extract(e.payload_json, '$.approval_id') = a.id) ORDER BY a.id`,
    )
    .all(LANE_WATCHDOG_CARD_SOURCE, LANE_WATCHDOG_SETTLED_EVENT);
  const out: { approval_id: number; outcome: string }[] = [];
  for (const row of rows) {
    store.transaction(() => {
      const p = JSON.parse(row.payload_json) as { lane_run?: unknown; key?: unknown; wait?: unknown };
      const run = openLaneRuns(store).find((r) => r.id === p.lane_run);
      let outcome: string;
      let queueId: number | undefined;
      if (row.status !== "approved") outcome = "left";
      else if (run === undefined) outcome = "not_woken";
      else if (queuedLaunchOf(store, run.parent_run_id, run.checkout) !== undefined) outcome = "not_woken";
      else {
        queueId = queueCoordinatorWake(store, run, typeof p.key === "string" ? [p.key] : [], now, { by: "watchdog_card", approval_id: row.id, ...(typeof p.wait === "number" ? { wait: p.wait } : {}) });
        outcome = queueId === undefined ? "not_woken" : "woke";
      }
      appendEvent(store, LANE_WATCHDOG_SETTLED_EVENT, { sessionId: null, taskId: null }, { approval_id: row.id, lane_run: p.lane_run, outcome, decided_by: row.decided_by, ...(queueId === undefined ? {} : { queue_id: queueId }) }, now.toISOString());
      out.push({ approval_id: row.id, outcome });
    });
  }
  return out;
}

/** The owner's read of the watchdog: the setting and every open wait, with how long it has been quiet. */
export function laneWatchdogView(store: Store): { readonly setting: LaneWatchdogSetting; readonly waits: readonly { readonly lane_run: number; readonly parent_run_id: string; readonly key: string; readonly since: string }[] } {
  const waits: { lane_run: number; parent_run_id: string; key: string; since: string }[] = [];
  for (const r of openLaneRuns(store)) for (const [key, w] of openWaits(store, r.id)) waits.push({ lane_run: r.id, parent_run_id: r.parent_run_id, key, since: w.at });
  return { setting: readLaneWatchdog(store.dataDir), waits };
}
