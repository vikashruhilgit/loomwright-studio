// D161 (and D162): how often one coordinator wake key has woken a run's coordinator with nothing changing between.
//
// Live case, run automate-2026-12-17-202218, 2026-12-19: key `state L7 stalled` woke the coordinator 33 times (26 from
// the lane watch, 7 from the watchdog). Each woken coordinator relaunched L7, which read `running` for a few seconds and
// `stalled` again, so the lane watch's record (`lane_states_seen`) changed between every two wakes; but the run's
// lane and wave states at each wake were the same (`L1`..`L6` `removed`, `L7` `stalled`). So "nothing changed" is
// read at the wakes, not between them: two wakes repeat when the run's last recorded states before each are equal.
//
// Reads only. A wake is a `coordinator_wake` event that queued a launch (`queue_id`, not `joined`, not deferred); a
// joined one is the same launch and counts once.

import type { Store } from "../store/store.js";

/** `./coordinator-wake.ts`'s event kinds, named here so this reader loads nothing of the wake (the CLI loads it). */
export const COORDINATOR_WAKE_EVENT = "coordinator_wake";
export const LANE_STATES_EVENT = "lane_states_seen";

/** One wake of a key, with the run's lane and wave states just before it (`null`: none recorded yet). */
export interface KeyWake {
  readonly event: number;
  readonly at: string;
  readonly queue_id: number;
  readonly owner: string;
  readonly states: string | null;
}

/** A key's newest run of wakes at the same states. */
export interface WakeRepeat {
  readonly lane_run: number;
  readonly key: string;
  /** The newest wakes at the newest wake's states, newest first, up to the first wake at other states. */
  readonly wakes: readonly KeyWake[];
  /** The states they share, as recorded (`{run_status, lanes, waves}` JSON), or null. */
  readonly states: string | null;
}

/** The lane and wave states a `lane_states_seen` payload records, as one comparable string, or null. */
function statesOf(payload: string | undefined): string | null {
  if (payload === undefined) return null;
  try {
    const p = JSON.parse(payload) as { run_status?: unknown; lanes?: unknown; waves?: unknown };
    return JSON.stringify({ run_status: p.run_status ?? null, lanes: p.lanes ?? null, waves: p.waves ?? null });
  } catch {
    return null;
  }
}

/** Every wake of `key` for linked run `laneRun` at or after `since` (ISO), oldest first, each with the states before it. */
export function keyWakes(store: Store, laneRun: number, key: string, since: string): KeyWake[] {
  const rows = store
    .prepare<[string, number, string, string], { id: number; at: string; payload_json: string }>(
      `SELECT e.id, e.at, e.payload_json FROM events e
        WHERE e.kind = ? AND json_valid(e.payload_json) AND json_extract(e.payload_json, '$.lane_run') = ? AND e.at >= ?
          AND json_extract(e.payload_json, '$.queue_id') IS NOT NULL
          AND coalesce(json_extract(e.payload_json, '$.joined'), 0) = 0
          AND EXISTS (SELECT 1 FROM json_each(e.payload_json, '$.keys') k WHERE k.value = ?)
        ORDER BY e.id`,
    )
    .all(COORDINATOR_WAKE_EVENT, laneRun, since, key);
  const before = store.prepare<[string, number, number], string>(
    "SELECT payload_json FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? AND id < ? ORDER BY id DESC LIMIT 1",
  );
  return rows.map((r) => {
    const p = JSON.parse(r.payload_json) as { queue_id?: unknown; owner?: unknown };
    return {
      event: r.id,
      at: r.at,
      queue_id: typeof p.queue_id === "number" ? p.queue_id : 0,
      owner: typeof p.owner === "string" && p.owner !== "" ? p.owner : "lane_watch",
      states: statesOf(before.pluck().get(LANE_STATES_EVENT, laneRun, r.id)),
    };
  });
}

/**
 * The newest run of `key`'s wakes since `since` at the same states: walking back from the newest wake while each wake's
 * states equal the newest's. `undefined` when the key has no wake since then.
 */
export function wakeRepeat(store: Store, laneRun: number, key: string, since: string): WakeRepeat | undefined {
  const all = keyWakes(store, laneRun, key, since);
  const newest = all.at(-1);
  if (newest === undefined) return undefined;
  const wakes: KeyWake[] = [];
  for (let i = all.length - 1; i >= 0; i--) {
    const w = all[i] as KeyWake;
    if (w.states !== newest.states) break;
    wakes.push(w);
  }
  return { lane_run: laneRun, key, wakes, states: newest.states };
}

/** The keys that woke linked run `laneRun`'s coordinator since `since` (ISO), each once, in first-wake order. */
export function wakeKeysSince(store: Store, laneRun: number, since: string): string[] {
  return store
    .prepare<[string, number, string], string>(
      `SELECT DISTINCT k.value FROM events e, json_each(e.payload_json, '$.keys') k
        WHERE e.kind = ? AND json_valid(e.payload_json) AND json_extract(e.payload_json, '$.lane_run') = ? AND e.at >= ?
          AND json_extract(e.payload_json, '$.queue_id') IS NOT NULL AND coalesce(json_extract(e.payload_json, '$.joined'), 0) = 0
        ORDER BY e.id`,
    )
    .pluck()
    .all(COORDINATOR_WAKE_EVENT, laneRun, since)
    .filter((k): k is string => typeof k === "string");
}
