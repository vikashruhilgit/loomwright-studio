// The owner's Stop on one lane, once asked for: its hold, the stop and its record, and which ones are under way. The page
// (`./lane-page.ts`) checks and starts it. It stands apart from the page so that what starts a lane (`./setup-lane.ts`) can
// ask about it: the page's own imports lead back to the run launch.
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { ownerStopSince, placeOwnerStop, releaseOwnerStop } from "./lane-owner-stop.js";
import type { HoldResult, OwnerStopTarget } from "./lane-owner-stop.js";
import type { LaneRunRow } from "./lane-watch.js";
import { laneMayRun, readLaneTable, realStopDeps, runScript, stopLane } from "./lanes.js";
import type { LaneStopOutcome, LaneTableRow, ScriptRun, StopLaneDeps } from "./lanes.js";

/** The event the owner's Stop on one lane records (never `lane_stop`: see the module comment). */
export const LANE_STOP_OWNER_EVENT = "lane_stop_owner";

/** Whether the stopped lane stays stopped until the owner continues it, or why it may be started again. */
export type OwnerHoldView = { readonly held: true } | { readonly held: false; readonly why: string };

/** The Stops this kernel is carrying out now, `<lane run id>:<lane>` to when each was asked. A restart ends them. */
const stopsInFlight = new WeakMap<Store, Map<string, string>>();
/** The work of those stops, by the same key. */
const stopWork = new WeakMap<Store, Map<string, Promise<unknown>>>();

/** When the Stop of `lane` that is under way now was asked for, or undefined. */
export const laneStopAskedAt = (store: Store, laneRun: number, lane: string): string | undefined => stopsInFlight.get(store)?.get(`${laneRun}:${lane}`);

/** `stopAndRecord`, named as under way until it ends. */
export async function stopTracked(store: Store, r: LaneRunRow, install: string, row: LaneTableRow, deps: Parameters<typeof stopAndRecord>[4]): ReturnType<typeof stopAndRecord> {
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
