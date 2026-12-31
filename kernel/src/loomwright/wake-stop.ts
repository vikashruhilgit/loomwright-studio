// D162: the owner's limit on a repeating coordinator wake. Every wake owner (D124) wakes a run's coordinator through
// `requestWake`, so this is the one shared limit for every wake that carries lane or wave keys (today the lane watch's
// and the watchdog's; a run step's or refill's wake carries only its transition, already woken for once): when every
// key of a wake has already woken the coordinator `times` times in a row with the run's lane and wave states the same at
// each wake and the same now (`./wake-repeats.ts`), the kernel does not wake it again for that key and raises one owner
// notification. A change in the run's states re-arms the key on its own: the next repeat counts from one.
//
// Policy is the owner's (invariant 1): `config/wake-stop.json`, exactly `{times}`. With no file there is no limit and
// every wake goes ahead as before; nothing is built in. Only the owner's route writes it (`PUT /automate/wake-stop`,
// refused to a kernel-started session). The owner's own wake (Continue, or a decided card) is never held: it is the
// owner's decision, not a repeat.
import { readRunText } from "../fence/read-plain.js";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { appendEvent } from "../loop/internal.js";
import { recordNotification } from "../notifications/record.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { LANE_STATES_EVENT, wakeRepeat } from "./wake-repeats.js";

export const WAKE_STOP_FILE = join("config", "wake-stop.json");
export const WAKE_STOP_SET_EVENT = "wake_stop_set";
/** A wake the limit held: `{lane_run, parent_run_id, checkout, key, owner, wakes, states, notified}`. */
export const WAKE_STOPPED_EVENT = "coordinator_wake_stopped";
export const WAKE_STOP_SOURCE = "kernel:wake-stop";
export const MIN_WAKE_STOP_TIMES = 2;
export const MAX_WAKE_STOP_TIMES = 100;

export interface WakeStopSetting {
  readonly state: "set" | "unset" | "invalid";
  readonly times: number | null;
  readonly reason?: string;
}

export const isWakeStopTimes = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= MIN_WAKE_STOP_TIMES && v <= MAX_WAKE_STOP_TIMES;

/** The owner's setting. Never throws. */
export function readWakeStop(dataDir: string): WakeStopSetting {
  let text: string;
  try {
    text = readRunText(join(dataDir, WAKE_STOP_FILE));
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return { state: "unset", times: null };
    return { state: "invalid", times: null, reason: "unreadable" };
  }
  try {
    const p = JSON.parse(text) as unknown;
    if (typeof p === "object" && p !== null && !Array.isArray(p) && Object.keys(p).length === 1 && isWakeStopTimes((p as { times?: unknown }).times)) return { state: "set", times: (p as { times: number }).times };
  } catch {
    // Falls through: not JSON.
  }
  return { state: "invalid", times: null, reason: "not_a_setting" };
}

/** Set the owner's limit (`null`: no limit, the file removed) and record it. Owner route only. Throws `RangeError`. */
export function writeWakeStop(store: Store, value: { readonly times: number } | null, at: Date): WakeStopSetting {
  if (value !== null && (typeof value !== "object" || Object.keys(value).length !== 1 || !isWakeStopTimes(value.times))) {
    throw new RangeError(`the body is {times}, a whole number from ${MIN_WAKE_STOP_TIMES} to ${MAX_WAKE_STOP_TIMES}, or null for no limit`);
  }
  const path = join(store.dataDir, WAKE_STOP_FILE);
  if (value === null) rmSync(path, { force: true });
  else writeFileAtomic(path, `${JSON.stringify({ times: value.times }, null, 2)}\n`);
  appendEvent(store, WAKE_STOP_SET_EVENT, { sessionId: null, taskId: null }, { times: value?.times ?? null }, at.toISOString());
  return readWakeStop(store.dataDir);
}

/** Whether `method path` is the owner's write of the limit: refused to a kernel-started session. */
export function isWakeStopWrite(method: string | undefined, path: string): boolean {
  return method === "PUT" && path === "/automate/wake-stop";
}

/** The run's lane and wave states now, as `wakeRepeat` compares them; undefined before any record. */
function statesNow(store: Store, laneRun: number): string | undefined {
  const raw = store
    .prepare<[string, number], string>("SELECT payload_json FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC LIMIT 1")
    .pluck()
    .get(LANE_STATES_EVENT, laneRun);
  if (raw === undefined) return undefined;
  const p = JSON.parse(raw) as { run_status?: unknown; lanes?: unknown; waves?: unknown };
  return JSON.stringify({ run_status: p.run_status ?? null, lanes: p.lanes ?? {}, waves: p.waves ?? {} });
}

export interface WakeHeld {
  readonly key: string;
  readonly wakes: number;
  readonly event: number;
}

interface RunRef {
  readonly id: number;
  readonly parent_run_id: string;
  readonly checkout: string;
  readonly coordinator_session: number | null;
}

/**
 * The hold for `run` now, recorded (and, the first time for that key and those states, notified once), or undefined:
 * no limit set, or some key of the wake has not repeated `times` times with the states unchanged. A wake is held only
 * when every one of its keys is at the limit, so a fresh key bundled with a repeating one (a killed coordinator's
 * recovery key beside "state L7 stalled") always wakes the coordinator.
 */
export function holdRepeatWake(store: Store, run: RunRef, keys: readonly string[], owner: string, now: Date): WakeHeld | undefined {
  if (keys.length === 0) return undefined;
  const setting = readWakeStop(store.dataDir);
  if (setting.times === null) return undefined;
  const current = statesNow(store, run.id);
  if (current === undefined) return undefined;
  // The whole run's history: a repeat is broken by a change in states, never by its age.
  let held: { readonly key: string; readonly wakes: number } | undefined;
  for (const key of keys) {
    const rep = wakeRepeat(store, run.id, key, "");
    if (rep === undefined || rep.states !== current || rep.wakes.length < setting.times) return undefined;
    held ??= { key, wakes: rep.wakes.length };
  }
  if (held === undefined) return undefined;
  const { key, wakes } = held;
  // One notification per key and states: a later hold of the same repeat is recorded, not notified again.
  const told = store
    .prepare<[string, number, string, string], number>(
      "SELECT COUNT(*) FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.key') = ? AND json_extract(payload_json, '$.states') = ?",
    )
    .pluck()
    .get(WAKE_STOPPED_EVENT, run.id, key, current) as number;
  const at = now.toISOString();
  // The record's own id is the answer's `event`.
  const event = appendEvent(store, WAKE_STOPPED_EVENT, { sessionId: run.coordinator_session, taskId: null }, { lane_run: run.id, parent_run_id: run.parent_run_id, checkout: run.checkout, key, owner, wakes: wakes, times: setting.times, states: current, notified: told === 0 }, at);
  if (told === 0) {
    recordNotification(
      store,
      {
        source: WAKE_STOP_SOURCE,
        title: `Stopped waking run ${run.parent_run_id} for "${key}"`.slice(0, 200),
        body: `"${key}" woke the run's coordinator ${wakes} times with its lanes unchanged, your limit of ${setting.times}. The kernel won't wake it for that again until a lane or wave changes. Nothing was stopped: open the run's Lanes page to look, Continue a lane, or Stop the run.`.slice(0, 4000),
        ...(run.coordinator_session === null ? {} : { sessionId: run.coordinator_session }),
        about: { checkout: run.checkout, run: run.parent_run_id },
      },
      now,
    );
  }
  return { key, wakes, event };
}
