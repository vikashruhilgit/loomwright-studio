// D222, part 3: whether the Mac's sleep is why a lane or a run got little done, from the sleeps the kernel recorded
// (`../loop/system-wake.ts`). A row says "slowed: the Mac was asleep for X of the last Y"; Y starts at the first sleep
// since the work last started, and never goes back more than 12 hours. Reads only.

import { resolvedPath } from "../protected-paths.js";
import { liveRunSessions } from "../automate/run-queue.js";
import { asleepWithin, sleepsSince } from "../loop/system-wake.js";
import type { RecordedSleep } from "../loop/system-wake.js";
import type { Store } from "../store/store.js";
import { psShared, readLaneTable, readLanesOf } from "./lanes.js";
import type { LaneKernelState, PsRead } from "./lanes.js";

/** The least sleep a row speaks of, and the least share of the stretch. */
export const SLOWED_MIN_ASLEEP_MS = 10 * 60_000;
export const SLOWED_MIN_SHARE = 1 / 4;
/** How far back the stretch goes. */
export const SLOWED_WINDOW_MS = 12 * 3_600_000;
/** How long the Mac must have been awake for a row to drop the line. */
export const SLOWED_AWAKE_MS = 3_600_000;

/** The Mac was asleep for `asleep_ms` of the last `of_ms`. */
export interface Slowed {
  readonly asleep_ms: number;
  readonly of_ms: number;
}

/** A lane's time asleep since it first started: all of it (`total_ms`), and the part outside its holds (`working_ms`). */
export interface LaneAsleep {
  readonly total_ms: number;
  readonly working_ms: number;
}

/** What a row says of work that last started at `startedMs`, or null when it says nothing. Pure. */
export function slowedOf(sleeps: readonly RecordedSleep[], startedMs: number, nowMs: number): Slowed | null {
  if (!Number.isFinite(startedMs)) return null;
  const floor = Math.max(startedMs, nowMs - SLOWED_WINDOW_MS);
  const seen = sleeps.filter((s) => s.to > floor && s.from < nowMs);
  const first = seen[0];
  const last = seen[seen.length - 1];
  if (first === undefined || last === undefined || nowMs - last.to >= SLOWED_AWAKE_MS) return null;
  const since = Math.max(first.from, floor);
  const asleep = asleepWithin(seen, since, nowMs);
  const of = nowMs - since;
  return asleep >= SLOWED_MIN_ASLEEP_MS && asleep >= of * SLOWED_MIN_SHARE ? { asleep_ms: asleep, of_ms: of } : null;
}

/** A lane's own time asleep between its first start and `endMs`; `holds` are the spans it waited behind another lane. Pure. */
export function laneAsleepOf(sleeps: readonly RecordedSleep[], startMs: number, endMs: number, holds: readonly { readonly from: string; readonly to: string | null }[] | null): LaneAsleep | null {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
  const total = asleepWithin(sleeps, startMs, endMs);
  let held = 0;
  for (const h of holds ?? []) {
    const from = Math.max(Date.parse(h.from), startMs);
    const to = h.to === null ? endMs : Math.min(Date.parse(h.to), endMs);
    if (to > from) held += asleepWithin(sleeps, from, to);
  }
  return { total_ms: total, working_ms: Math.max(0, total - held) };
}

/** A lane works now, so a sleep slowed it. One that waits on the owner, stopped or finished was not slowed by it. */
export const laneAtWork = (state: LaneKernelState | null): boolean => state === "running" || state === "resuming";

/** When a lane's process last started: `ps`'s own words in the lane table (`Sat Dec 26 14:11:10 2026`, local time), else `fallback`. */
export function laneLastStart(pidStart: string | null | undefined, fallback: string | null): number {
  const at = Date.parse(pidStart ?? "");
  return Number.isFinite(at) ? at : Date.parse(fallback ?? "");
}

/**
 * When each part of unfinished run `runId` that works now last started: its lanes at work, else, with no lane at work,
 * the run's own live session. Empty when none works. Runs `ps` once per lane.
 */
export function workStarts(store: Store, checkout: string, run: { readonly run_id: string; readonly status: string; readonly parallel: number | null }, nowMs: number, ps: PsRead = psShared): number[] {
  if (run.parallel !== null) {
    const working = new Set((readLanesOf(checkout, run.run_id, ps, nowMs)?.states ?? []).filter((s) => laneAtWork(s.state)).map((s) => s.lane));
    const starts = (readLaneTable(checkout, run.run_id) ?? []).filter((r) => working.has(r.lane)).map((r) => laneLastStart(r.pid_start, null));
    if (starts.length > 0) return starts;
  }
  if (run.status !== "running") return [];
  const want = resolvedPath(checkout);
  return liveRunSessions(store)
    .filter((s) => s.checkout === want)
    .map((s) => Date.parse(s.started ?? ""));
}

/**
 * What the row of unfinished run `runId` in `checkout` says: its lane at work the Mac's sleep cost most, else, with no
 * lane at work, the run's own live session. Null when neither works now. `ps` runs only after a sleep in the last hour.
 */
export function runSlowed(store: Store, checkout: string, run: { readonly run_id: string; readonly status: string; readonly parallel: number | null }, now: Date, ps: PsRead = psShared): Slowed | null {
  const nowMs = now.getTime();
  const sleeps = sleepsSince(store, nowMs - SLOWED_WINDOW_MS);
  const last = sleeps[sleeps.length - 1];
  if (last === undefined || nowMs - last.to >= SLOWED_AWAKE_MS) return null;
  const starts = workStarts(store, checkout, run, nowMs, ps);
  let most: Slowed | null = null;
  for (const start of starts) {
    const s = slowedOf(sleeps, start, nowMs);
    if (s !== null && (most === null || s.asleep_ms > most.asleep_ms)) most = s;
  }
  return most;
}
