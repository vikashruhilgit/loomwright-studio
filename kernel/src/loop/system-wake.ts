// D95: the kernel notices that the computer slept (or that its own ticks stopped), and re-reads every live run.
//
// Timers do not run while a Mac sleeps. In the live case (run automate-2026-12-09-005520) the Mac went into Low Power
// Sleep at 17:25Z with battery at 1% and woke at 02:27Z; every kernel timer that came due in those nine hours fired in
// the first seconds after the wake, all at once, and nothing in the kernel read that a step a run owned had died in
// between. So each due-work tick compares the wall clock with the last tick's: a gap of `SYSTEM_WAKE_GAP_MS` or more (the
// loop ticks every second) is recorded as `system_wake_detected`, a `sleep` or a `pause`:
// - how long the Mac was asleep in the gap comes from the counter macOS stops while it sleeps (`../health/power.ts`), so
//   a night of short background wakes is measured, not inferred. Asleep for half the gap or more is a `sleep`; anything
//   else (a stopped process, a stalled tick) is the kernel's ticks pausing. Both keep `asleep_ms`;
// - where that counter can't be read, a gap that holds the OS's last wake (`sysctl kern.sleeptime kern.waketime`) is a
//   `sleep`. Those times also give the sleep's start and end where they fall in the gap.
// Each record keeps the Mac's power at that moment (`power`): the lid, the charger, the battery and the raw capability
// bits. A short background wake that lasts one tick is therefore recorded as it happens.
// The caller then re-reads every live run at
// once: the run-step check (`../sessions/run-steps.ts`, which names the sleep on a death it finds) and the coordinator
// wake pass, instead of waiting for their throttles. A false gap costs one early re-read and nothing else.

import { execFileSync } from "node:child_process";
import { host } from "../host/current.js";
import type { PowerReading } from "../health/power.js";
import { appendEvent } from "./internal.js";
import type { Store } from "../store/store.js";

export const SYSTEM_WAKE_EVENT = "system_wake_detected";
/** The least gap between two due-work ticks that reads as a sleep or a pause (the loop ticks every second). */
export const SYSTEM_WAKE_GAP_MS = 120_000;
/** The least gap after which the asleep counter is read again, so a short sleep is never counted in a later gap. */
const ASLEEP_REREAD_MS = 5_000;
/** How long a gap waits for a computer that sends its readings (`Host.power.awaited`) to say how long it slept. */
const SENT_WAIT_MS = 20_000;
/** How long after a detected wake a death found is told as found after it. */
export const SYSTEM_WAKE_WINDOW_MS = 10 * 60_000;

/** What the OS says of its last sleep and wake, or `undefined` where it says nothing (not macOS, or unreadable). */
export type OsSleepRead = () => { readonly slept_at: string; readonly woke_at: string } | undefined;

/** `sysctl -n kern.sleeptime kern.waketime`, each `{ sec = <epoch>, usec = <n> } <date>`, as ISO times. The `\b` keeps `usec` out. Pure. */
export function parseOsSleep(out: string): { readonly slept_at: string; readonly woke_at: string } | undefined {
  const secs = [...out.matchAll(/\bsec = (\d+)/g)].map((m) => Number(m[1]));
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
  /** `sleep` when the Mac was asleep for half the gap or more, else `pause` (the kernel's ticks stopped for another reason). */
  readonly kind: "sleep" | "pause";
  /** How long of the gap the Mac was asleep. Absent where the counter can't be read. */
  readonly asleep_ms?: number;
  /** The Mac's power at the first tick after the gap. Absent where it can't be read. */
  readonly power?: PowerReading;
}

/** What the Mac says of itself. A reader left out says nothing. */
export interface SystemWakeReaders {
  readonly os?: OsSleepRead;
  readonly asleepSinceBoot?: () => number | undefined;
  readonly power?: () => PowerReading | undefined;
  /** `Host.power.awaited`; `undefined` where the computer sends nothing by itself. */
  readonly awaited?: () => boolean | undefined;
}

const HOST_READERS: SystemWakeReaders = Object.freeze({ os: () => host().power.lastSleep(), asleepSinceBoot: () => host().power.asleepSinceBoot(), power: () => host().power.now(), awaited: () => host().power.awaited?.() });

const lastTick = new WeakMap<Store, { readonly at: number; readonly asleep: number | undefined; readonly waitingSince?: number }>();

/** The ticks stopped for a while, and the computer hasn't said yet whether it slept: what judges by elapsed time waits. */
export function wakeUnread(store: Store): boolean {
  return lastTick.get(store)?.waitingSince !== undefined;
}

/**
 * Called once per due-work tick: answers the gap when the wall clock moved `SYSTEM_WAKE_GAP_MS` or more since the last
 * tick (and records it), else `undefined`. The first tick of a process only sets the mark. Never throws.
 */
export function detectSystemWake(store: Store, now: Date, readers: SystemWakeReaders = HOST_READERS): SystemWake | undefined {
  const t = now.getTime();
  const last = lastTick.get(store);
  const gap = last === undefined ? 0 : t - last.at;
  const awaited = readers.awaited?.();
  const sent = awaited !== undefined;
  const read = last === undefined || sent || gap >= ASLEEP_REREAD_MS ? readers.asleepSinceBoot?.() : last.asleep;
  if (awaited === true && last !== undefined && gap >= SYSTEM_WAKE_GAP_MS) {
    const since = last.waitingSince ?? t;
    if (t - since < SENT_WAIT_MS) {
      lastTick.set(store, { ...last, waitingSince: since });
      return undefined;
    }
  }
  // Between two readings the last one stands, but never across a gap.
  const asleepNow = sent && gap < SYSTEM_WAKE_GAP_MS ? (read ?? last?.asleep) : read;
  lastTick.set(store, { at: t, asleep: asleepNow });
  if (last === undefined || gap < SYSTEM_WAKE_GAP_MS) return undefined;
  const asleep = asleepNow === undefined || last.asleep === undefined ? undefined : Math.min(gap, Math.max(0, asleepNow - last.asleep));
  const os = readers.os?.();
  const inGap = os !== undefined && Date.parse(os.woke_at) > last.at && Date.parse(os.woke_at) <= t + 1_000;
  const slept = asleep === undefined ? inGap : asleep >= gap / 2;
  const power = readers.power?.();
  const wake: SystemWake = {
    from: slept && inGap && os !== undefined && Date.parse(os.slept_at) >= last.at ? os.slept_at : new Date(last.at).toISOString(),
    to: slept && inGap && os !== undefined ? os.woke_at : now.toISOString(),
    gap_ms: gap,
    kind: slept ? "sleep" : "pause",
    ...(asleep === undefined ? {} : { asleep_ms: asleep }),
    ...(power === undefined ? {} : { power }),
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

/** One recorded sleep: its start and end, and how long of it the Mac was asleep (short background wakes left out). */
export interface RecordedSleep {
  readonly from: number;
  readonly to: number;
  readonly asleep_ms: number;
}

/** The sleeps recorded after `sinceMs`, oldest first. A gap under `SYSTEM_WAKE_GAP_MS` and a `pause` are not among them. */
export function sleepsSince(store: Store, sinceMs: number): readonly RecordedSleep[] {
  const rows = store
    .prepare<[string, string], { payload_json: string }>("SELECT payload_json FROM events WHERE kind = ? AND at > ? ORDER BY id")
    .all(SYSTEM_WAKE_EVENT, new Date(sinceMs).toISOString());
  return rows.flatMap((row) => {
    const w = JSON.parse(row.payload_json) as SystemWake;
    if (w.kind !== "sleep") return [];
    const from = Date.parse(w.from);
    const to = Date.parse(w.to);
    return [{ from, to, asleep_ms: w.asleep_ms ?? to - from }];
  });
}

/** How long of `sinceMs` to `untilMs` the Mac was asleep, by `sleeps`. Pure. */
export function asleepWithin(sleeps: readonly RecordedSleep[], sinceMs: number, untilMs: number): number {
  let total = 0;
  for (const s of sleeps) total += Math.max(0, Math.min(Math.min(s.to, untilMs) - Math.max(s.from, sinceMs), s.asleep_ms));
  return total;
}

/**
 * How long the Mac is recorded asleep between `sinceMs` and `untilMs`: what a "nothing happened for N minutes" timer
 * leaves out, since nothing can happen on a Mac that sleeps.
 */
export function asleepMsBetween(store: Store, sinceMs: number, untilMs: number): number {
  return asleepWithin(sleepsSince(store, sinceMs), sinceMs, untilMs);
}

/** Forget the tick mark (tests). */
export function resetSystemWake(store: Store): void {
  lastTick.delete(store);
}
