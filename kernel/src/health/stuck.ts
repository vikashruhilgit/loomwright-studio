// Which process looks stuck (D227 part 4, D303). It looks stuck only when all three hold: what started it has ended
// (`./groups.ts` proves that), it has run for at least the owner's minutes, and it kept at least half a core busy for
// all of that time. This file holds the owner's minutes and the third condition. Nothing here signals.
//
// Busy is measured over the whole time, never from one sample and never from `ps`'s own percentage. Every process table
// the kernel reads anyway passes through `BusyWatch.observe`. About once a minute it compares each process's CPU time,
// a counter that only grows, with the minute before. A minute under half a core starts the count again. So does anything
// that leaves the watch unsure: no reading for three minutes, a sleep, a clock set back, a figure that is missing, or
// another process under the same pid. The watch lives in memory only, so a kernel restart starts it again too. Each of
// these can only make a process look stuck later, never wrongly. No timer and no extra `ps` is added.
//
// Memory: one small record for each process in the last table, so the system's own process limit bounds it.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";
import type { PsRow } from "./parse.js";

/** D227: at least half a core. */
export const BUSY_CORES = 0.5;
/** How often two readings are compared: long enough that a short dip on a crowded Mac is not idleness. */
export const SLICE_MS = 60_000;
/** Longer without a reading than this, and what happened in between is not known. */
export const GAP_MAX_MS = 3 * 60_000;
/** The sleep counter is good to a few seconds; more than this was a sleep. */
const ASLEEP_MS = 5_000;
/** `lstart` has whole seconds, and Linux works it out again at each read. */
const START_SLACK_MS = 1_000;

interface Seen {
  readonly startedAtMs: number;
  readonly cpuS: number;
  /** Since when every slice was busy, and its CPU time then; absent when the last slice wasn't. */
  readonly since?: { readonly atMs: number; readonly cpuS: number; readonly fromStart: boolean };
}

/** How long a process has been busy without a break, as far as the kernel watched it. */
export interface BusyFor {
  readonly busy_s: number;
  /** CPU time used in those seconds. */
  readonly cpu_s: number;
  /** The watch goes back to the process's own start. */
  readonly from_start: boolean;
}

const sameProcess = (a: { readonly startedAtMs: number }, b: { readonly startedAtMs: number }): boolean => Math.abs(a.startedAtMs - b.startedAtMs) <= START_SLACK_MS;

export class BusyWatch {
  #last: { readonly startMs: number; readonly endMs: number; readonly asleepMs: number | undefined } | undefined;
  #seen: ReadonlyMap<number, Seen> = new Map();
  #canTell = false;

  /** Whether this computer gives what the measure needs: each process's CPU time, and how long it was asleep. */
  get canTell(): boolean {
    return this.#canTell;
  }

  /**
   * One process table, read between `startMs` and `endMs`. `asleepSinceBoot` is asked only when a slice ends, once a
   * minute at most.
   */
  observe(table: readonly PsRow[], startMs: number, endMs: number, asleepSinceBoot: () => number | undefined): void {
    const last = this.#last;
    if (table.length === 0) return;
    if (last !== undefined && startMs >= last.startMs && startMs - last.startMs < SLICE_MS) return;
    // Two readers' tables can overlap, and the one that began first can land last. That is not a clock set back.
    if (last !== undefined && startMs < last.startMs && endMs >= last.startMs) return;
    const asleepMs = asleepSinceBoot();
    const whole = last !== undefined && startMs >= last.endMs && endMs >= startMs && endMs - last.startMs <= GAP_MAX_MS && asleepMs !== undefined && last.asleepMs !== undefined && Math.abs(asleepMs - last.asleepMs) < ASLEEP_MS;
    const seen = new Map<number, Seen>();
    for (const row of table) {
      if (row.cpu_s === undefined) continue;
      const since = whole ? this.#busySince(row, row.cpu_s, last, endMs) : undefined;
      seen.set(row.pid, { startedAtMs: row.startedAtMs, cpuS: row.cpu_s, ...(since === undefined ? {} : { since }) });
    }
    this.#canTell = asleepMs !== undefined && seen.size > 0;
    this.#last = { startMs, endMs, asleepMs };
    this.#seen = seen;
  }

  /** The longest time the slice can have taken is the one it is held to, so a slow `ps` never flatters a process. */
  #busySince(row: PsRow, cpuS: number, last: { readonly startMs: number; readonly endMs: number }, endMs: number): Seen["since"] {
    const before = this.#seen.get(row.pid);
    if (before !== undefined && sameProcess(before, row) && cpuS >= before.cpuS) {
      const busy = (cpuS - before.cpuS) * 1000 >= BUSY_CORES * (endMs - last.startMs);
      return busy ? (before.since ?? { atMs: last.endMs, cpuS: before.cpuS, fromStart: false }) : undefined;
    }
    // Not in the table before: only one that started since then has nothing unknown behind it.
    if (row.startedAtMs < last.startMs || row.startedAtMs > endMs) return undefined;
    return cpuS * 1000 >= BUSY_CORES * (endMs - row.startedAtMs) ? { atMs: row.startedAtMs, cpuS: 0, fromStart: true } : undefined;
  }

  /** How long this process of a table read at `nowMs` has been busy without a break, or null. Only proven time counts. */
  busyFor(row: PsRow, nowMs: number): BusyFor | null {
    const last = this.#last;
    const seen = this.#seen.get(row.pid);
    if (last === undefined || seen?.since === undefined || row.cpu_s === undefined || !sameProcess(seen, row) || row.cpu_s < seen.cpuS) return null;
    const newer = nowMs - last.endMs;
    if (nowMs < last.startMs || newer > GAP_MAX_MS) return null;
    // Idle since the last slice: it no longer looks stuck. One second, for `ps` that gives whole seconds.
    if ((row.cpu_s - seen.cpuS + 1) * 1000 < BUSY_CORES * newer) return null;
    return { busy_s: Math.round((last.startMs - seen.since.atMs) / 1000), cpu_s: Math.round(seen.cpuS - seen.since.cpuS), from_start: seen.since.fromStart };
  }
}

// ---- The owner's minutes (`config/stuck-process.json`, `PUT /health/stuck`) ------------------------------------------------

export const STUCK_FILE = join("config", "stuck-process.json");
export const STUCK_SET_EVENT = "stuck_process_set";
export const STUCK_PATH = "/health/stuck";
/** The owner's choice of 2026-12-26 (D227). */
export const STUCK_AFTER_DEFAULT_MIN = 10;
export const STUCK_AFTER_MIN = 5;
export const STUCK_AFTER_MAX = 240;

export interface StuckSetting {
  readonly after_min: number;
  /** `unset` and `invalid` (a file that can't be read): the default applies. */
  readonly state: "set" | "unset" | "invalid";
}

export const isStuckMinutes = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= STUCK_AFTER_MIN && (v as number) <= STUCK_AFTER_MAX;

/** The owner's setting. Never throws. */
export function readStuckSetting(dataDir: string): StuckSetting {
  try {
    const v = JSON.parse(readFileSync(join(dataDir, STUCK_FILE), "utf8")) as { after_min?: unknown } | null;
    if (isStuckMinutes(v?.after_min)) return { after_min: v.after_min, state: "set" };
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return { after_min: STUCK_AFTER_DEFAULT_MIN, state: "unset" };
  }
  return { after_min: STUCK_AFTER_DEFAULT_MIN, state: "invalid" };
}

/** Set the owner's minutes (`null`: back to the default) and record it. Owner route only. */
export function writeStuckSetting(store: Store, after_min: number | null, at: Date): StuckSetting {
  const path = join(store.dataDir, STUCK_FILE);
  if (after_min === null) rmSync(path, { force: true });
  else writeFileAtomic(path, `${JSON.stringify({ after_min }, null, 2)}\n`);
  appendEvent(store, STUCK_SET_EVENT, NO_REF, { after_min }, at.toISOString());
  return readStuckSetting(store.dataDir);
}
