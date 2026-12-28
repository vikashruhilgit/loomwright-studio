// D142: the kernel's event-loop lag guard. One Node event loop serves the
// app's HTTP API and runs every periodic job, so a job that holds the loop
// (synchronous SQLite reads over a growing table) makes the app's requests
// time out ("Couldn't reach the kernel") while the kernel looks alive. This
// watch samples the loop's delay and, when it went past a threshold in the
// last window, writes one line naming how long, the slowest loop tick and
// the slowest loop step of that window, so the next stall names itself in
// the kernel's log. D145: it also gives the kernel's own CPU time in the
// window, so a loop held while the kernel used little CPU reads as waiting
// (a loaded machine starving the process, or a synchronous wait), not as the
// kernel's own work.
import { monitorEventLoopDelay } from "node:perf_hooks";

/** The longest the loop may be held before the watch reports it. */
export const LOOP_LAG_THRESHOLD_MS = 500;
/** How often the watch reads (and resets) its histogram. */
export const LOOP_LAG_WINDOW_MS = 10_000;

/** At most one line this often: the first hold is said at once, later ones as the worst of their period and how many. */
export const LOOP_LAG_LOG_EVERY_MS = 10 * 60_000;

/** The slowest step the main loop timed in a window: a due-work contributor or an event kind, with its wall time. */
export interface SlowStep {
  readonly name: string;
  readonly ms: number;
}

/**
 * What the main loop timed in a window. A tick's due work and events await promises that are mostly already settled, so
 * a whole tick can run without yielding to the API: the stall is the tick, and its slowest step is the likeliest cause.
 */
export interface LoopTimings {
  /** The longest tick's wall time, when a tick ended in the window. */
  readonly tickMs?: number;
  readonly step?: SlowStep;
}

/** The part of `perf_hooks`' `IntervalHistogram` the watch reads; values are in nanoseconds. */
export interface LagHistogram {
  readonly max: number;
  percentile(p: number): number;
  enable(): void;
  disable(): void;
  reset(): void;
}

export interface LoopLagWatchOptions {
  /** The main loop's timings of the window, taken (and so reset) on each read. */
  readonly timings?: () => LoopTimings;
  readonly thresholdMs?: number;
  readonly windowMs?: number;
  readonly logEveryMs?: number;
}

export interface LoopLagWatchDeps {
  /** Default: `monitorEventLoopDelay` at a 20 ms resolution. */
  readonly histogram?: LagHistogram;
  /** Where the report line goes. Default `console.error` (the kernel's stderr log). */
  readonly log?: (line: string) => void;
  /** D145: the process's CPU time so far, in microseconds (user + system). Default `process.cpuUsage()`. */
  readonly cpuMicros?: () => number;
  /** Default: an unref'd `setInterval`, so the watch never keeps the process alive. */
  readonly every?: (fn: () => void, ms: number) => () => void;
}

const defaultEvery = (fn: () => void, ms: number): (() => void) => {
  const timer = setInterval(fn, ms);
  timer.unref();
  return () => clearInterval(timer);
};

const msOf = (ns: number): number => Math.round(ns / 1e6);

/** The report line for a window whose loop delay peaked at `maxMs`, or `undefined` when it stayed under `thresholdMs`. */
export function loopLagLine(maxMs: number, p99Ms: number, thresholdMs: number, windowMs: number, timings: LoopTimings = {}, cpuMs?: number): string | undefined {
  if (!(maxMs > thresholdMs)) return undefined;
  const cpu = cpuMs === undefined ? "" : `; kernel CPU ${Math.round(cpuMs)} ms of the ${Math.round(windowMs / 1000)} s${cpuMs < maxMs / 2 ? " (under half the hold: the kernel was waiting, not computing: starved of CPU by a loaded machine, or blocked in a synchronous wait such as a child process)" : ""}`;
  const tick = timings.tickMs === undefined ? "no loop tick ended" : `slowest loop tick ${Math.round(timings.tickMs)} ms`;
  const step = timings.step === undefined ? "no loop step was timed" : `slowest loop step ${timings.step.name} (${Math.round(timings.step.ms)} ms)`;
  return `kernel event loop held up to ${maxMs} ms (p99 ${p99Ms} ms) in the last ${Math.round(windowMs / 1000)} s; ${tick}; ${step} (wall times)${cpu}`;
}

/** Start the watch; the returned function stops it. */
export function startLoopLagWatch(options: LoopLagWatchOptions = {}, deps: LoopLagWatchDeps = {}): () => void {
  const thresholdMs = options.thresholdMs ?? LOOP_LAG_THRESHOLD_MS;
  const windowMs = options.windowMs ?? LOOP_LAG_WINDOW_MS;
  const windowsPerLine = (options.logEveryMs ?? LOOP_LAG_LOG_EVERY_MS) / windowMs;
  const histogram = deps.histogram ?? monitorEventLoopDelay({ resolution: 20 });
  const log = deps.log ?? ((line: string) => console.error(line));
  const cpuMicros = deps.cpuMicros ?? (() => {
    const u = process.cpuUsage();
    return u.user + u.system;
  });
  let cpuAt = cpuMicros();
  let windowsSinceLine = Number.POSITIVE_INFINITY;
  let held = 0;
  let worst: { readonly ms: number; readonly line: string } | undefined;
  const say = (): void => {
    if (worst !== undefined) log(held === 1 ? worst.line : `${worst.line}; the worst of ${held} such windows since the last line`);
    held = 0;
    worst = undefined;
  };
  histogram.enable();
  const cancel = (deps.every ?? defaultEvery)(() => {
    // Taken every window, so a step from a quiet window is never blamed for a later stall.
    const timings = options.timings?.();
    const cpuNow = cpuMicros();
    const ms = msOf(histogram.max);
    const line = loopLagLine(ms, msOf(histogram.percentile(99)), thresholdMs, windowMs, timings, (cpuNow - cpuAt) / 1000);
    cpuAt = cpuNow;
    histogram.reset();
    windowsSinceLine++;
    if (line !== undefined) {
      held++;
      if (worst === undefined || ms > worst.ms) worst = { ms, line };
    }
    if (worst === undefined || windowsSinceLine < windowsPerLine) return;
    say();
    windowsSinceLine = 0;
  }, windowMs);
  return () => {
    cancel();
    say(); // a hold not said yet
    histogram.disable();
  };
}
