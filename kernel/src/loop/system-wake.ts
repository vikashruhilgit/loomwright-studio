// D95: the kernel notices that the computer slept (or that its own ticks stopped), and re-reads every live run.
//
// Timers do not run while a Mac sleeps. In the live case (run automate-2026-12-09-005520) the Mac went into Low Power
// Sleep at 17:25Z with battery at 1% and woke at 02:27Z; every kernel timer that came due in those nine hours fired in
// the first seconds after the wake, all at once, and nothing in the kernel read that a step a run owned had died in
// between. So each due-work tick compares the wall clock with the last tick's: a gap of `SYSTEM_WAKE_GAP_MS` or more (the
// loop ticks every second) is recorded as `system_wake_detected`, with the OS's own sleep and wake times where the OS
// gives them (macOS `sysctl kern.sleeptime kern.waketime`), so a gap the OS confirms is told as a sleep and any other
// gap (a stopped process, a stalled tick) as the kernel's ticks pausing. The caller then re-reads every live run at
// once: the run-step check (`../sessions/run-steps.ts`, which names the sleep on a death it finds) and the coordinator
// wake pass, instead of waiting for their throttles. A false gap costs one early re-read and nothing else.

import { execFileSync } from "node:child_process";
import { appendEvent } from "./internal.js";
import type { Store } from "../store/store.js";

export const SYSTEM_WAKE_EVENT = "system_wake_detected";
/** The least gap between two due-work ticks that reads as a sleep or a pause (the loop ticks every second). */
export const SYSTEM_WAKE_GAP_MS = 120_000;
/** How long after a detected wake a death found is told as found after it. */
export const SYSTEM_WAKE_WINDOW_MS = 10 * 60_000;

/** What the OS says of its last sleep and wake, or `undefined` where it says nothing (not macOS, or unreadable). */
export type OsSleepRead = () => { readonly slept_at: string; readonly woke_at: string } | undefined;

/** `sysctl -n kern.sleeptime kern.waketime`, each `{ sec = <epoch>, usec = <n> } <date>`, as ISO times. Pure. */
export function parseOsSleep(out: string): { readonly slept_at: string; readonly woke_at: string } | undefined {
  const secs = [...out.matchAll(/sec = (\d+)/g)].map((m) => Number(m[1]));
  if (secs.length < 2 || secs.some((s) => !Number.isFinite(s) || s <= 0)) return undefined;
  return { slept_at: new Date((secs[0] as number) * 1000).toISOString(), woke_at: new Date((secs[1] as number) * 1000).toISOString() };
}

/** macOS: `kern.sleeptime` and `kern.waketime`. */
export const readOsSleep: OsSleepRead = () => {
  if (process.platform !== "darwin") return undefined;
  try {
    return parseOsSleep(execFileSync("/usr/sbin/sysctl", ["-n", "kern.sleeptime", "kern.waketime"], { encoding: "utf8", timeout: 2_000, stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    return undefined;
  }
};

export interface SystemWake {
  readonly from: string;
  readonly to: string;
  readonly gap_ms: number;
  /** `sleep` when the OS's own wake falls in the gap, else `pause` (the kernel's ticks stopped for another reason). */
  readonly kind: "sleep" | "pause";
}

const lastTick = new WeakMap<Store, number>();

/**
 * Called once per due-work tick: answers the gap when the wall clock moved `SYSTEM_WAKE_GAP_MS` or more since the last
 * tick (and records it), else `undefined`. The first tick of a process only sets the mark. Never throws.
 */
export function detectSystemWake(store: Store, now: Date, readOs: OsSleepRead = readOsSleep): SystemWake | undefined {
  const t = now.getTime();
  const last = lastTick.get(store);
  lastTick.set(store, t);
  if (last === undefined || t - last < SYSTEM_WAKE_GAP_MS) return undefined;
  const os = readOs();
  const inGap = os !== undefined && Date.parse(os.woke_at) > last && Date.parse(os.woke_at) <= t + 1_000;
  const wake: SystemWake = {
    from: inGap && os !== undefined && Date.parse(os.slept_at) >= last ? os.slept_at : new Date(last).toISOString(),
    to: inGap && os !== undefined ? os.woke_at : now.toISOString(),
    gap_ms: t - last,
    kind: inGap ? "sleep" : "pause",
  };
  try {
    appendEvent(store, SYSTEM_WAKE_EVENT, { sessionId: null, taskId: null }, { ...wake }, now.toISOString());
  } catch {
    // The re-read still runs; only the record is lost.
  }
  return wake;
}

/** The newest recorded wake within `SYSTEM_WAKE_WINDOW_MS` before `now`, or `undefined`. */
export function recentSystemWake(store: Store, now: Date): SystemWake | undefined {
  const row = store.prepare<[string], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? ORDER BY id DESC LIMIT 1").get(SYSTEM_WAKE_EVENT);
  if (row === undefined || now.getTime() - Date.parse(row.at) > SYSTEM_WAKE_WINDOW_MS) return undefined;
  try {
    return JSON.parse(row.payload_json) as SystemWake;
  } catch {
    return undefined;
  }
}

/** Forget the tick mark (tests). */
export function resetSystemWake(store: Store): void {
  lastTick.delete(store);
}
