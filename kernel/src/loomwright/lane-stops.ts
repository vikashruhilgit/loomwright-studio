// D311: a stop of a run's lanes is done only when every lane really stopped.
//
// Each try appends one `lane_stop` event: what every lane came to, `left` (the lanes that may still run), `done`, and
// `try`, its number. Those events are the whole state, so a kernel restart goes on where it was. While a stop is not
// done, the lanes in `left`, and no others, are stopped again every `LANE_STOP_RETRY_MS`, at most `LANE_STOP_TRIES`
// times in all, always in the mode the owner chose: a Stop never turns into a Kill. Each try goes through `stopLane`,
// which proves again who a process is before it signals it. After the last try the owner is told once
// (`lane_stop_gave_up`, written with its notification in one transaction).
//
// A lane started again after the stop began is the owner's own choice, so no later try touches it.

import { words } from "../host/words.js";
import { appendEvent } from "../loop/internal.js";
import { MAX_NOTIFICATION_BODY, MAX_NOTIFICATION_TITLE, recordNotification } from "../notifications/record.js";
import { readSessionLoomwright } from "../sessions/loomwright-path.js";
import type { Store } from "../store/store.js";
import type { LaneRunRow, LaneWatchSessions } from "./lane-watch.js";
import { laneMayRun, readLaneTable, realStopDeps, stopLane } from "./lanes.js";
import type { LaneStopOutcome, LaneTableRow, StopLaneDeps } from "./lanes.js";

export const LANE_STOP_EVENT = "lane_stop";
/** The last try left a lane running, or could not check: the owner was told, once per stop. */
export const LANE_STOP_GAVE_UP_EVENT = "lane_stop_gave_up";
export const LANE_STOP_SOURCE = "kernel:lane-stop";
/** The most tries of one stop, its first included. */
export const LANE_STOP_TRIES = 5;
/** The least time between two tries of one stop. */
export const LANE_STOP_RETRY_MS = 30_000;

/** The outcomes that leave a lane running, or not known to have stopped. */
const NOT_STOPPED: readonly LaneStopOutcome["outcome"][] = ["failed", "term_sent"];

/** What became of one lane. `started_again`: what the stop was for ended, and the lane runs again since, so it was left. */
export type RunLaneOutcome = LaneStopOutcome | { readonly lane: string; readonly outcome: "started_again"; readonly detail: string };

/** What a stop of one run's lanes did. `error`: why the lanes left out of `lanes` were never reached, so they may still run. */
export interface RunLanesStopped {
  readonly lanes: readonly RunLaneOutcome[];
  readonly error?: string;
}

/** What a stop made once more leaves alone (D304): what was started after `after`, the owner's own choice. `but` is the lane it is for. */
export interface SparedLanes {
  readonly after: string;
  readonly but: string;
}

/** A stop that is not done: what its last try recorded. */
export interface OpenLaneStop {
  readonly mode: "stop" | "kill";
  readonly why: string;
  readonly try: number;
  /** When its first try began: a lane started later is not part of it. */
  readonly since: string;
  readonly at: string;
  readonly left: readonly string[];
  readonly lanes: readonly RunLaneOutcome[];
  readonly error: string | null;
  readonly spare?: SparedLanes;
}

/** The latest stop of `run` under its coordinator, when it is not done and has tries left; else `undefined`. */
export function openLaneStop(store: Store, run: LaneRunRow): OpenLaneStop | undefined {
  const last = store
    .prepare<[string, number, number], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? AND session_id = ? AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC LIMIT 1")
    .get(LANE_STOP_EVENT, run.coordinator_session, run.id);
  if (last === undefined) return undefined;
  const p = JSON.parse(last.payload_json) as Partial<Omit<OpenLaneStop, "at">> & { readonly done?: unknown };
  // A stop recorded before D311 has no `try`: it stays as it is.
  if (p.done !== false || typeof p.try !== "number" || p.try >= LANE_STOP_TRIES) return undefined;
  return { mode: p.mode === "kill" ? "kill" : "stop", why: String(p.why), try: p.try, since: String(p.since), at: last.at, left: p.left ?? [], lanes: p.lanes ?? [], error: p.error ?? null, ...(p.spare === undefined ? {} : { spare: p.spare }) };
}

/** Whether the lane's recorded process started after `since` (`ps` gives whole seconds). An unreadable start is not later. */
export const startedAfter = (row: LaneTableRow, since: string): boolean => row.pid_start !== null && Date.parse(row.pid_start) > Date.parse(since) + 1_000;

/** Each run's stop under way, one at a time. */
const inFlight = new WeakMap<Store, Map<number, { readonly mode: "stop" | "kill"; readonly retry: boolean; readonly spares: boolean; readonly work: Promise<RunLanesStopped> }>>();

/** The stop of `run`'s lanes that is under way now, if any. It has already read which processes there are. */
export function laneStopUnderWay(store: Store, run: LaneRunRow): Promise<RunLanesStopped> | undefined {
  return inFlight.get(store)?.get(run.id)?.work;
}

export interface StopRunOptions {
  readonly spare?: SparedLanes;
  /** The stop this one tries again. */
  readonly again?: OpenLaneStop;
  /** Runs first (the coordinator's own kill, so that it starts no lane meanwhile); a failure of it is ignored. */
  readonly before?: () => Promise<unknown>;
  readonly now?: () => Date;
}

/**
 * Stop `run`'s live lanes through Loomwright (`stopLane` per lane of its table that is not already removed), and append
 * one `lane_stop` event (`why`: `owner_stop`, `owner_kill`, `stop_all`, `lane_auth_not_cli_login`). A stop already under
 * way is joined, except by a Kill that meets a Stop, and by a new stop that meets one which leaves out the lanes started
 * again since (a retry, or one with `spare`): those run after it. Answers the outcomes, and the error that ended it
 * early; never throws.
 */
export function stopRunLanes(store: Store, sessions: Pick<LaneWatchSessions, "getSession">, run: LaneRunRow, mode: "stop" | "kill", why: string, deps: StopLaneDeps = realStopDeps, options: StopRunOptions = {}): Promise<RunLanesStopped> {
  let runs = inFlight.get(store);
  if (runs === undefined) {
    runs = new Map();
    inFlight.set(store, runs);
  }
  const joined = runs.get(run.id);
  const leavesOut = joined !== undefined && options.again === undefined && (joined.retry || (joined.spares && options.spare === undefined));
  if (joined !== undefined) return (mode === "kill" && joined.mode === "stop") || leavesOut ? joined.work.then(() => stopRunLanes(store, sessions, run, mode, why, deps, options)) : joined.work;
  const work = tryStop(store, sessions, run, mode, why, deps, options).finally(() => runs?.delete(run.id));
  runs.set(run.id, { mode, retry: options.again !== undefined, spares: options.spare !== undefined, work });
  return work;
}

async function tryStop(store: Store, sessions: Pick<LaneWatchSessions, "getSession">, run: LaneRunRow, mode: "stop" | "kill", why: string, deps: StopLaneDeps, options: StopRunOptions): Promise<RunLanesStopped> {
  const now = options.now ?? (() => new Date());
  const { again } = options;
  const since = again?.since ?? now().toISOString();
  const spare = options.spare ?? again?.spare;
  try {
    await options.before?.();
  } catch {
    // The lanes are stopped either way.
  }
  const outcomes = new Map<string, RunLaneOutcome>((again?.lanes ?? []).map((l) => [l.lane, l]));
  let old: LaneTableRow[] = [];
  let left: string[] = [];
  let unread = false;
  let error: string | undefined;
  try {
    const table = readLaneTable(run.checkout, run.parent_run_id);
    unread = table === undefined;
    const rows = (table ?? []).filter((r) => r.state !== "removed" && r.state !== "abandoned");
    // The lanes this try is for: all of them, unless an earlier try reached them all and only some are left.
    const mine = again === undefined || again.error !== null ? rows : rows.filter((r) => again.left.includes(r.lane));
    old = mine.filter((r) => (again === undefined || !startedAfter(r, since)) && (spare === undefined || r.lane === spare.but || !startedAfter(r, spare.after)));
    const path = sessions.getSession(run.coordinator_session)?.loomwright_path ?? null;
    if (path === null) throw new Error("the coordinator session's Loomwright install is not recorded");
    const install = readSessionLoomwright(path).installPath;
    if (table === undefined) throw new Error("the lane table cannot be read");
    // A lane an earlier try left that is no longer there to stop: it was started again since, or it ended.
    for (const lane of again?.left ?? []) {
      if (old.some((r) => r.lane === lane)) continue;
      const restarted = mine.some((r) => r.lane === lane);
      outcomes.set(lane, restarted ? { lane, outcome: "started_again", detail: "it was started again after this stop, so it was left running" } : { lane, outcome: "stopped", detail: "it ended after an earlier try" });
    }
    left = old.map((r) => r.lane);
    for (const row of old) {
      const outcome = await stopLane(deps, install, run.checkout, run.parent_run_id, row, mode);
      // A lane an earlier try signalled and that is gone now was stopped by it.
      outcomes.set(row.lane, outcome.outcome === "not_running" && again?.left.includes(row.lane) === true ? { ...outcome, outcome: "stopped" } : outcome);
      if (!NOT_STOPPED.includes(outcome.outcome)) left = left.filter((l) => l !== row.lane);
    }
  } catch (err) {
    error = err instanceof Error ? err.message.split("\n")[0] : String(err);
    // None was reached: each whose process runs, or can't be read, is left. None that runs leaves nothing to try again.
    left = old.filter((r) => laneMayRun(r, deps.ps)).map((r) => r.lane);
  }
  const lanes = [...outcomes.values()];
  const stopped: RunLanesStopped = { lanes, ...(error === undefined ? {} : { error }) };
  const done = left.length === 0 && !unread;
  const nth = (again?.try ?? 0) + 1;
  const at = now();
  try {
    store.transaction(() => {
      const ref = { sessionId: run.coordinator_session, taskId: null };
      const facts = { lane_run: run.id, parent_run_id: run.parent_run_id, checkout: run.checkout };
      appendEvent(store, LANE_STOP_EVENT, ref, { ...facts, mode, why, try: nth, since, ...(spare === undefined ? {} : { spare }), ...stopped, left, done }, at.toISOString());
      if (done || nth < LANE_STOP_TRIES) return;
      appendEvent(store, LANE_STOP_GAVE_UP_EVENT, ref, { ...facts, mode, why, tries: nth, left }, at.toISOString());
      const words = gaveUpWords(run.parent_run_id, why, nth, left);
      recordNotification(store, { source: LANE_STOP_SOURCE, title: words.title.slice(0, MAX_NOTIFICATION_TITLE), body: words.body.slice(0, MAX_NOTIFICATION_BODY), sessionId: run.coordinator_session, about: { checkout: run.checkout, run: run.parent_run_id, ...(left.length === 1 ? { lane: left[0] } : {}) } }, at);
    });
  } catch {
    // The stop ran either way. With no record, the next pass finds the stop still owed.
  }
  return stopped;
}

const WHY_WORDS: Readonly<Record<string, string>> = Object.freeze({ owner_stop: "your Stop", owner_kill: "your Kill", stop_all: "Stop all" });

/** The owner's one notice of a stop that gave up: which lanes, and what to press. Pure. */
export function gaveUpWords(runId: string, why: string, tries: number, left: readonly string[]): { readonly title: string; readonly body: string } {
  const after = WHY_WORDS[why] ?? "Studio stopped the run for using a key";
  const last = `If that doesn't help, restart the ${words().computer}: that ends it.`;
  if (left.length === 0) {
    return { title: "Studio could not check that every lane stopped", body: `Run ${runId}: Studio tried ${tries} times after ${after} and could not read its lanes, so one may still be running. Open the run's Lanes page and press Stop on any lane that runs. ${last}` };
  }
  const names = left.length === 1 ? left[0] : `${left.slice(0, -1).join(", ")} and ${left[left.length - 1]}`;
  const lane = left.length === 1 ? "Lane" : "Lanes";
  return { title: `${lane} ${names} may still be running after ${after}`, body: `Run ${runId}: Studio tried ${tries} times and could not confirm that ${names} stopped. Open the run's Lanes page and press Stop on ${names}. ${last}` };
}
