// D222, part 4: the kernel tells the owner to plug in the Mac while a run works on battery, and after the Mac slept
// through a run. It reads the power every `POWER_READ_MS`, off the loop's thread, and changes no power setting.
//
// - Unplugged: the charger has been out for one minute, awake, while a run works or the owner keeps the Mac awake for a
//   time (`keep-awake.ts`: For 1 hour, Until I turn it off). That opens a stretch.
// - Low: the battery is at the owner's mark in an open stretch.
// - Slept: the Mac slept 10 minutes or more in total while a run that works now was at it.
//
// Each comes once: at most the first two in one stretch, and one after sleep until the Mac has been awake for 30
// minutes. A stretch ends when the charger has been back for 10 minutes, or all it was for is over; a charger
// back for less is the same stretch. The log keeps the stretches and the alerts, so a kernel restart repeats none.
//
// Nobody sees an alert raised in a 45-second background wake, and its figures are old by the time the lid opens. So
// for the first two minutes after a sleep, while the lid is closed or the screen is off, alerts wait. That is why the
// one after sleep needs no later update: it is written when the Mac is really awake, with the whole night in it.
import type { DueWorkFn } from "../features/contribution.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { sleepsSince } from "../loop/system-wake.js";
import type { RecordedSleep } from "../loop/system-wake.js";
import { SLOWED_MIN_ASLEEP_MS, slowedOf } from "../loomwright/slowed.js";
import type { Slowed } from "../loomwright/slowed.js";
import { recordNotification } from "../notifications/record.js";
import type { Store } from "../store/store.js";
import { GRAPHICS_BIT, SHORT_WAKE_MS, duration } from "./mac-state.js";
import type { KeepAwakeFacts, KeepAwakeView } from "./keep-awake.js";
import { host } from "../host/current.js";
import type { BatteryReading } from "./power.js";
import { readPowerAlerts } from "./power-alerts.js";
import { readOpenRuns } from "./power-runs.js";
import type { OpenRun, OpenRunsRead } from "./power-runs.js";
import { words } from "../host/words.js";

export const POWER_READ_MS = 15_000;
/** No reading for longer than this: the Mac slept, or the kernel stood still. What came before counts for nothing. */
const GAP_MS = 60_000;
export const UNPLUGGED_AFTER_MS = 60_000;
export const PLUGGED_ENDS_MS = 10 * 60_000;
/** Awake this long, a run has made up for the sleep: the strip goes, and a later sleep is a new one. */
export const SLEPT_OVER_MS = 30 * 60_000;
const SLEEPS_BACK_MS = 7 * 24 * 3_600_000;
const CARD_SLEEP_MS = 24 * 3_600_000;

export const POWER_STRETCH_STARTED_EVENT = "power_stretch_started";
export const POWER_STRETCH_ENDED_EVENT = "power_stretch_ended";
export const POWER_ALERT_EVENT = "power_alert";
/** The source of every power alert; a run the app can open follows it (`kernel:power:lanes:3:<run id>`). */
export const POWER_SOURCE = "kernel:power";

export type PowerWarningKind = "low" | "slept" | "unplugged";

/** One thing the strip can say. `key` names the event, so closing one never closes the next. */
export interface PowerWarning {
  readonly kind: PowerWarningKind;
  readonly key: string;
  /** For `slept`: how much of how long. */
  readonly slept: Slowed | null;
}

export interface PowerView {
  readonly read_at: string;
  /** Null: this Mac gave no reading. */
  readonly power: BatteryReading | null;
  /** A run works on this Mac now. */
  readonly run_working: boolean;
  /** Most pressing first. */
  readonly warnings: readonly PowerWarning[];
  /** The last day's latest sleep, with the short wakes inside it. */
  readonly sleep: { readonly asleep_ms: number; readonly from: string; readonly to: string } | null;
}

export interface PowerWatchDeps {
  readonly power?: () => Promise<BatteryReading | undefined>;
  readonly runs?: OpenRunsRead;
  /** Keep awake now, for the warnings and their words. Absent: off. */
  readonly keepAwake?: (store: Store) => Pick<KeepAwakeView, "choice">;
}

/** The last run of sleeps with under `SLEPT_OVER_MS` awake between them, oldest first. Pure. */
export function lastSleeps(sleeps: readonly RecordedSleep[]): readonly RecordedSleep[] {
  let first = sleeps.length - 1;
  while (first > 0 && (sleeps[first] as RecordedSleep).from - (sleeps[first - 1] as RecordedSleep).to < SLEPT_OVER_MS) first -= 1;
  return sleeps.slice(Math.max(first, 0));
}

const about = (minutes: number): string => (minutes < 60 ? `${minutes} minutes` : `${duration(minutes * 60_000)}`);

/** What an alert is about: a run at work, or only the owner's keep awake; and whether keep awake was chosen. */
export interface AlertAbout {
  readonly run: boolean;
  readonly keepAwake: boolean;
}

/** The alert's title and body, in the approved words. Pure. */
export function powerAlertText(kind: PowerWarningKind, p: BatteryReading, slept: Slowed | null, of: AlertAbout = { run: true, keepAwake: false }): { readonly title: string; readonly body: string } {
  const pc = words().computer;
  const left = p.minutes_left;
  if (kind === "unplugged") {
    return { title: `Plug in the ${pc}`, body: `${of.run ? "A run is working on battery" : `Keep awake is on, and the ${pc} is on battery`}${p.battery_percent === null ? "" : `: ${p.battery_percent}%`}${left === null ? "" : `, about ${about(left)}`}.` };
  }
  if (kind === "low") {
    const then = of.run ? "sleeps and the run stops" : "sleeps";
    return { title: `Plug in the ${pc} now: ${p.battery_percent}% left`, body: `${left === null ? `When it runs out, the ${pc} ${then}.` : `About ${about(left)} until it ${then}.`}${of.keepAwake ? " Keep awake has stopped." : ""}` };
  }
  // Only what still needs doing: the lid may be open again, or the charger in.
  const unplugged = p.plugged_in === false;
  const title = p.lid_closed === true ? (unplugged ? `Open the lid and plug in the ${pc}` : `Open the ${pc}'s lid`) : unplugged ? `Plug in the ${pc} and keep the lid open` : `Keep the ${pc}'s lid open`;
  return { title, body: `It keeps sleeping, so your run is barely moving. Asleep ${duration(slept?.asleep_ms ?? 0)} so far.` };
}

const keyOf = (r: OpenRun): string => `${r.checkout}|${r.run_id}`;

function sourceOf(run: OpenRun): string {
  if (run.workspace_id === null || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(run.run_id)) return POWER_SOURCE;
  return `${POWER_SOURCE}:${run.parallel ? "lanes" : "runs"}:${run.workspace_id}:${run.run_id}`;
}

interface Stretch {
  readonly id: number;
  readonly runs: Set<string>;
  /** The owner kept the Mac awake for a time at the last look: it, not a run, was the last to end. */
  keepAwake: boolean;
}

/** The stretch the log has open, or undefined. */
function openStretch(store: Store): Stretch | undefined {
  const last = store
    .prepare<[string, string], { id: number; kind: string; payload_json: string }>("SELECT id, kind, payload_json FROM events WHERE kind IN (?, ?) ORDER BY id DESC LIMIT 1")
    .get(POWER_STRETCH_STARTED_EVENT, POWER_STRETCH_ENDED_EVENT);
  if (last?.kind !== POWER_STRETCH_STARTED_EVENT) return undefined;
  const { runs, keep_awake } = JSON.parse(last.payload_json) as { runs?: unknown; keep_awake?: unknown };
  return { id: last.id, keepAwake: keep_awake === true, runs: new Set(Array.isArray(runs) ? runs.filter((r): r is string => typeof r === "string") : []) };
}

/** A fresh watch: its pass, and what it last saw. In memory only: how long the charger has been out or back. */
export function createPowerWatch(deps: PowerWatchDeps = {}): { readonly pass: DueWorkFn; readonly look: (store: Store, now: Date) => Promise<void>; readonly view: () => PowerView | null; readonly facts: () => KeepAwakeFacts } {
  const power = deps.power ?? (() => host().power.battery());
  const runsOf = deps.runs ?? readOpenRuns;
  let view: PowerView | null = null;
  let facts: KeepAwakeFacts = { plugged_in: null, battery_percent: null, working: [] };
  let lastAt: number | undefined;
  let outSince: number | undefined;
  let backSince: number | undefined;
  let stretch: Stretch | undefined;
  let stretchRead = false;
  let looking = false;
  let nextAt = 0;

  const judge = (store: Store, now: Date, p: BatteryReading | undefined): void => {
    const nowMs = now.getTime();
    const at = now.toISOString();
    if (lastAt !== undefined && (nowMs - lastAt > GAP_MS || nowMs < lastAt)) outSince = undefined;
    lastAt = nowMs;
    if (!stretchRead) {
      stretch = openStretch(store);
      stretchRead = true;
    }
    const sleeps = lastSleeps(sleepsSince(store, nowMs - SLEEPS_BACK_MS));
    const firstSleep = sleeps[0];
    const lastSleep = sleeps[sleeps.length - 1];
    const sinceSleep = lastSleep === undefined ? Number.POSITIVE_INFINITY : nowMs - lastSleep.to;
    const sleep =
      firstSleep === undefined || lastSleep === undefined || sinceSleep >= CARD_SLEEP_MS
        ? null
        : { asleep_ms: sleeps.reduce((n, s) => n + s.asleep_ms, 0), from: new Date(firstSleep.from).toISOString(), to: new Date(lastSleep.to).toISOString() };
    const out = p?.plugged_in === false;
    if (p !== undefined && p.plugged_in !== null) {
      outSince = out ? (outSince ?? nowMs) : undefined;
      backSince = out ? undefined : (backSince ?? nowMs);
    }
    const justSlept = sinceSleep < SLEPT_OVER_MS;
    // One failed reading of the power is no news: the last one stands. A run that can't be read keeps nothing awake.
    facts = { ...(p === undefined || p.plugged_in === null ? facts : { plugged_in: p.plugged_in, battery_percent: p.battery_percent }), working: [] };
    const open = runsOf(store, now);
    const working = open.filter((r) => r.working);
    facts = { ...facts, working: working.map(keyOf) };
    const choice = deps.keepAwake?.(store).choice ?? "off";
    // While a run is working is no reason of its own: with no run it keeps nothing awake.
    const kept = choice === "hour" || choice === "until";
    const atWork = working.length > 0 || kept;

    if (stretch === undefined && out && atWork && outSince !== undefined && nowMs - outSince >= UNPLUGGED_AFTER_MS) {
      const runs = working.map(keyOf);
      appendEvent(store, POWER_STRETCH_STARTED_EVENT, NO_REF, { percent: p?.battery_percent ?? null, runs, keep_awake: kept }, at);
      stretch = openStretch(store);
    }
    if (stretch !== undefined) {
      for (const r of working) if (out) stretch.runs.add(keyOf(r));
      if (out && kept) stretch.keepAwake = true;
      const over = !(stretch.keepAwake && kept) && !open.some((r) => stretch?.runs.has(keyOf(r)));
      if (over || (backSince !== undefined && nowMs - backSince >= PLUGGED_ENDS_MS)) {
        appendEvent(store, POWER_STRETCH_ENDED_EVENT, NO_REF, { stretch: stretch.id, why: !over ? "plugged_in" : stretch.keepAwake ? "keep_awake_ended" : "run_ended" }, at);
        stretch = undefined;
      } else if (!kept) stretch.keepAwake = false;
    }

    const setting = readPowerAlerts(store.dataDir);
    const warnings: PowerWarning[] = [];
    if (p !== undefined && atWork) {
      const low = p.battery_percent !== null && p.battery_percent <= setting.low_percent;
      if (stretch !== undefined && out && low) warnings.push({ kind: "low", key: `low:${stretch.id}`, slept: null });
      let slept: Slowed | null = null;
      let sleptRun: OpenRun | undefined;
      if (justSlept) {
        for (const r of working) {
          for (const start of r.starts) {
            const s = slowedOf(sleeps, start, nowMs);
            if (s !== null && s.asleep_ms >= SLOWED_MIN_ASLEEP_MS && (slept === null || s.asleep_ms > slept.asleep_ms)) {
              slept = s;
              sleptRun = r;
            }
          }
        }
      }
      if (slept !== null) warnings.push({ kind: "slept", key: `slept:${new Date(firstSleep?.from ?? nowMs).toISOString()}`, slept });
      if (stretch !== undefined && out && !low) warnings.push({ kind: "unplugged", key: `unplugged:${stretch.id}`, slept: null });

      const maybeShort = sinceSleep < SHORT_WAKE_MS && (p.lid_closed === true || (p.capabilities !== null && (p.capabilities & GRAPHICS_BIT) === 0));
      if (setting.alerts !== "off" && !maybeShort) {
        for (const w of warnings) {
          if ((w.kind !== "low" && setting.alerts === "low") || alerted(store, w, stretch, firstSleep)) continue;
          const run = (w.kind === "slept" ? sleptRun : undefined) ?? working[0];
          store.transaction(() => {
            const n = recordNotification(store, { source: run === undefined ? POWER_SOURCE : sourceOf(run), ...powerAlertText(w.kind, p, w.slept, { run: run !== undefined, keepAwake: choice !== "off" }) }, now);
            appendEvent(store, POWER_ALERT_EVENT, NO_REF, { alert: w.kind, stretch: w.kind === "slept" ? null : (stretch?.id ?? null), percent: p.battery_percent, asleep_ms: w.slept?.asleep_ms ?? null, run_id: run?.run_id ?? null, notification: n.id }, at);
          });
        }
      }
    }
    view = { read_at: at, power: p ?? null, run_working: working.length > 0, warnings, sleep };
  };

  const look = async (store: Store, now: Date): Promise<void> => {
    const p = await power();
    if (store.isOpen) judge(store, now, p);
  };

  const pass: DueWorkFn = (ctx) => {
    const nowMs = ctx.now().getTime();
    // A clock set back must not stop the watch.
    if (looking || (nowMs < nextAt && nextAt - nowMs <= POWER_READ_MS)) return;
    looking = true;
    nextAt = nowMs + POWER_READ_MS;
    // Never awaited: the loop's tick does not wait on a slow Mac.
    void look(ctx.store, ctx.now())
      .catch((err: unknown) => {
        console.error(`power watch: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        looking = false;
      });
  };

  return { pass, look, view: () => view, facts: () => facts };
}

/** Whether this warning's alert was already sent: once per stretch and kind, and once per run of sleeps. A low battery alert says all the unplugged one would. */
function alerted(store: Store, w: PowerWarning, stretch: Stretch | undefined, firstSleep: RecordedSleep | undefined): boolean {
  if (w.kind === "slept") {
    const since = new Date(firstSleep?.from ?? 0).toISOString();
    return store.prepare<[string, string], number>("SELECT 1 FROM events WHERE kind = ? AND at >= ? AND json_extract(payload_json, '$.alert') = 'slept' LIMIT 1").pluck().get(POWER_ALERT_EVENT, since) !== undefined;
  }
  const sent = store
    .prepare<[string, number], string>("SELECT json_extract(payload_json, '$.alert') FROM events WHERE kind = ? AND json_extract(payload_json, '$.stretch') = ?")
    .pluck()
    .all(POWER_ALERT_EVENT, stretch?.id ?? 0);
  return sent.includes(w.kind) || (w.kind === "unplugged" && sent.includes("low"));
}
