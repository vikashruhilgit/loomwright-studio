// D222, part 5: the owner's one saved choice to keep the Mac awake (`config/keep-awake.json`, `PUT /power/keep-awake`),
// and the hold behind it. The kernel owns both (invariant 2); a kernel-started session can't change the choice.
//
// The hold is `caffeinate -i -w <kernel pid>`: macOS's own "no idle sleep" request. It needs no administrator, changes no
// power setting, and ends when the kernel's process does, however it dies (checked with `kill -9`, 2026-12-27). The
// screen may still go dark, and closing the lid still puts the Mac to sleep.
//
// When it ends:
// - `run` stays chosen. It holds only while a run works, and lets go at the low mark until the Mac is plugged in.
// - `hour` and `until` end at the low mark, when the Studio app is gone and on the kill switch; `hour` also at `ends_at`,
//   a time of day, so neither a kernel restart nor a sleep makes it longer. The choice then goes back to the one before.
// - On battery every choice pauses until the Mac is plugged in, unless the owner chose to go on until the low mark.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { host } from "../host/current.js";
import { readPowerAlerts } from "./power-alerts.js";
import { words } from "../host/words.js";

export const KEEP_AWAKE_FILE = join("config", "keep-awake.json");
export const KEEP_AWAKE_PATH = "/power/keep-awake";
export const KEEP_AWAKE_SET_EVENT = "keep_awake_set";
export const KEEP_AWAKE_ENDED_EVENT = "keep_awake_ended";
export const KEEP_AWAKE_HELD_EVENT = "keep_awake_held";
export const KEEP_AWAKE_RELEASED_EVENT = "keep_awake_released";

export const KEEP_AWAKE_CHOICES = ["off", "run", "hour", "until"] as const;
export type KeepAwakeChoice = (typeof KEEP_AWAKE_CHOICES)[number];
/** `pause`: until plugged in. `low`: keep going until the low mark (`power-alerts.ts`). */
export const ON_BATTERY_CHOICES = ["pause", "low"] as const;
export type OnBatteryChoice = (typeof ON_BATTERY_CHOICES)[number];

export const HOUR_MS = 3_600_000;
/** With no beat from the Studio app for this long after a kernel start or a pick, there is no app to end with. */
export const APP_UNSEEN_MS = 60_000;
/** How soon a hold that failed or died is asked for again. */
const HOLD_RETRY_MS = 15_000;
const ANSWERED_KEPT = 50;

/** The five looks: off, chosen with no run working, awake, waiting for the charger, stopped at the low mark. */
export type KeepAwakeState = "off" | "ready" | "on" | "paused" | "low";
export type KeepAwakeEnd = "hour_over" | "low_battery" | "app_gone" | "kill_switch";

export interface KeepAwakeView {
  readonly choice: KeepAwakeChoice;
  readonly on_battery: OnBatteryChoice;
  readonly state: KeepAwakeState;
  /** macOS has the request now. False while `state` is `on`: it could not be made, and is tried again. */
  readonly holding: boolean;
  /** When `hour` ends. */
  readonly ends_at: string | null;
  /** Offer `run` to the owner now: the choice is off and a run they were not asked about works. */
  readonly offer: boolean;
}

interface Saved {
  readonly choice: KeepAwakeChoice;
  readonly on_battery: OnBatteryChoice;
  /** What `hour` and `until` go back to. */
  readonly back_to: "off" | "run";
  readonly set_at: string | null;
  readonly ends_at: string | null;
  /** The Studio app `hour` and `until` end with. Null: not seen yet. */
  readonly app_pid: number | null;
  /** The runs the owner was offered it for, or chose during. */
  readonly answered: readonly string[];
}

const DEFAULT: Saved = Object.freeze({ choice: "off", on_battery: "pause", back_to: "off", set_at: null, ends_at: null, app_pid: null, answered: [] });

const oneOf = <T extends string>(all: readonly T[], v: unknown): v is T => (all as readonly unknown[]).includes(v);
const isTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

/** The saved choice. Never throws: no file, or one that can't be read, is Off. */
function readSaved(dataDir: string): Saved {
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(readFileSync(join(dataDir, KEEP_AWAKE_FILE), "utf8")) as Record<string, unknown>;
  } catch {
    return DEFAULT;
  }
  if (typeof v !== "object" || v === null || !oneOf(KEEP_AWAKE_CHOICES, v.choice)) return DEFAULT;
  const timed = v.choice === "hour" || v.choice === "until";
  // A timed choice without its times would never end.
  if ((timed && !isTime(v.set_at)) || (v.choice === "hour" && !isTime(v.ends_at))) return DEFAULT;
  return {
    choice: v.choice,
    on_battery: oneOf(ON_BATTERY_CHOICES, v.on_battery) ? v.on_battery : "pause",
    back_to: timed && v.back_to === "run" ? "run" : "off",
    set_at: isTime(v.set_at) ? v.set_at : null,
    ends_at: v.choice === "hour" ? (v.ends_at as string) : null,
    app_pid: timed && Number.isSafeInteger(v.app_pid) && (v.app_pid as number) > 1 ? (v.app_pid as number) : null,
    answered: Array.isArray(v.answered) ? v.answered.filter((r): r is string => typeof r === "string") : [],
  };
}

/** What the power watch last saw. */
export interface KeepAwakeFacts {
  /** Null: not read, or the Mac did not say. */
  readonly plugged_in: boolean | null;
  readonly battery_percent: number | null;
  /** The runs that work now (`<checkout>|<run id>`; no id until the run's file exists). */
  readonly working: readonly string[];
}

/** macOS's "no idle sleep" request. */
export interface AwakeHold {
  readonly start: (now: number) => void;
  readonly stop: () => void;
  readonly held: () => boolean;
}

/** The real hold: one `caffeinate`, tied to this process. */
export function caffeinateHold(pid: number = process.pid): AwakeHold {
  let child: ReturnType<typeof spawn> | undefined;
  let triedAt = Number.NEGATIVE_INFINITY;
  return {
    start: (now) => {
      if (child !== undefined || process.platform !== "darwin" || (now >= triedAt && now - triedAt < HOLD_RETRY_MS)) return;
      triedAt = now;
      const c = spawn("/usr/bin/caffeinate", ["-i", "-w", String(pid)], { stdio: "ignore", env: {} });
      const gone = (): void => {
        if (child === c) child = undefined;
      };
      c.on("error", gone);
      c.on("exit", gone);
      c.unref();
      if (c.pid !== undefined) child = c;
    },
    stop: () => {
      child?.kill();
      child = undefined;
      triedAt = Number.NEGATIVE_INFINITY;
    },
    held: () => child !== undefined,
  };
}

export interface KeepAwakeDeps {
  readonly facts: () => KeepAwakeFacts;
  readonly hold?: AwakeHold;
  /** The Studio app's pid from its last beat in this kernel's life. */
  readonly appPid: () => number | undefined;
  readonly isAlive: (pid: number) => boolean;
}

export type KeepAwakeWrite = { readonly choice: KeepAwakeChoice } | { readonly on_battery: OnBatteryChoice } | { readonly offer: "declined" };

/** Whether `v` is exactly one of the three writes. */
export function isKeepAwakeBody(v: unknown): v is KeepAwakeWrite {
  if (typeof v !== "object" || v === null || Array.isArray(v) || Object.keys(v).length !== 1) return false;
  const { choice, on_battery, offer } = v as Record<string, unknown>;
  return oneOf(KEEP_AWAKE_CHOICES, choice) || oneOf(ON_BATTERY_CHOICES, on_battery) || offer === "declined";
}

export type KeepAwakeWriteResult = { readonly ok: true; readonly keep_awake: KeepAwakeView } | { readonly ok: false; readonly error: "kill_switch" | "battery_low"; readonly message: string };

export interface KeepAwake {
  /** Ends what is over, and holds or lets go. Every loop tick, and after a write. */
  readonly step: (store: Store, now: Date) => void;
  readonly view: (store: Store) => KeepAwakeView;
  readonly write: (store: Store, body: KeepAwakeWrite, now: Date) => KeepAwakeWriteResult;
}

const isTimed = (c: KeepAwakeChoice): boolean => c === "hour" || c === "until";

export function createKeepAwake(deps: KeepAwakeDeps): KeepAwake {
  // Asked for on first use: the shipped part is built before the kernel picks its host.
  let made = deps.hold;
  const hold = (): AwakeHold => (made ??= host().awake());
  let startedAt: number | undefined;
  /** The low mark the battery reached, until the charger is back or the owner moves it: the percent can step up again by itself. */
  let lowAt: number | undefined;
  let logged = false;

  const save = (store: Store, s: Saved): void => writeFileAtomic(join(store.dataDir, KEEP_AWAKE_FILE), `${JSON.stringify(s, null, 2)}\n`);

  const atLowMark = (store: Store): boolean => {
    const { plugged_in, battery_percent } = deps.facts();
    const mark = readPowerAlerts(store.dataDir).low_percent;
    if (plugged_in === true) lowAt = undefined;
    else if (plugged_in === false && battery_percent !== null && battery_percent <= mark) lowAt = mark;
    return lowAt === mark;
  };

  const stateOf = (store: Store, s: Saved): KeepAwakeState => {
    if (s.choice === "off") return "off";
    const { plugged_in, working } = deps.facts();
    if ((s.choice === "run" && working.length === 0) || isKillSwitchEngaged(store)) return "ready";
    if (atLowMark(store)) return "low";
    return plugged_in === false && s.on_battery === "pause" ? "paused" : "on";
  };

  /** The app `hour` and `until` end with has quit, was replaced, or never showed itself. */
  const appGone = (s: Saved, nowMs: number): boolean => {
    const seen = deps.appPid();
    if (s.app_pid !== null && (!deps.isAlive(s.app_pid) || (seen !== undefined && seen !== s.app_pid))) return true;
    if (seen !== undefined && s.app_pid !== null) return false;
    // A saved pid alone is not proof: after the Mac restarts, another process can have it.
    return nowMs - Math.max(startedAt ?? nowMs, Date.parse(s.set_at ?? "")) >= APP_UNSEEN_MS;
  };

  const endOf = (store: Store, s: Saved, nowMs: number): KeepAwakeEnd | undefined => {
    if (!isTimed(s.choice)) return undefined;
    if (isKillSwitchEngaged(store)) return "kill_switch";
    if (s.ends_at !== null && nowMs >= Date.parse(s.ends_at)) return "hour_over";
    if (atLowMark(store)) return "low_battery";
    return appGone(s, nowMs) ? "app_gone" : undefined;
  };

  const livePid = (): number | null => {
    const pid = deps.appPid();
    return pid !== undefined && deps.isAlive(pid) ? pid : null;
  };

  const step = (store: Store, now: Date): void => {
    const nowMs = now.getTime();
    startedAt ??= nowMs;
    let s = readSaved(store.dataDir);
    if (isTimed(s.choice) && s.app_pid === null && livePid() !== null) {
      s = { ...s, app_pid: livePid() };
      save(store, s);
    }
    // The Mac's clock was set back: an hour is never longer than an hour.
    if (s.ends_at !== null && Date.parse(s.ends_at) - nowMs > HOUR_MS) {
      s = { ...s, set_at: now.toISOString(), ends_at: new Date(nowMs + HOUR_MS).toISOString() };
      save(store, s);
    }
    const why = endOf(store, s, nowMs);
    if (why !== undefined) {
      // First, so a disk that can't be written never keeps the Mac awake.
      hold().stop();
      const ended = s.choice;
      s = { ...s, choice: s.back_to, back_to: "off", set_at: null, ends_at: null, app_pid: null };
      save(store, s);
      appendEvent(store, KEEP_AWAKE_ENDED_EVENT, NO_REF, { choice: ended, why, back_to: s.choice }, now.toISOString());
    }
    const state = stateOf(store, s);
    if (state === "on") hold().start(nowMs);
    else hold().stop();
    if (hold().held() !== logged) {
      logged = hold().held();
      if (logged) appendEvent(store, KEEP_AWAKE_HELD_EVENT, NO_REF, { choice: s.choice, state }, now.toISOString());
      else appendEvent(store, KEEP_AWAKE_RELEASED_EVENT, NO_REF, { choice: s.choice, state }, now.toISOString());
    }
  };

  const view = (store: Store): KeepAwakeView => {
    const s = readSaved(store.dataDir);
    const { plugged_in, working } = deps.facts();
    // On battery it would only pause.
    const useful = !(plugged_in === false && (s.on_battery === "pause" || atLowMark(store)));
    const offer = s.choice === "off" && useful && working.some((r) => !r.endsWith("|") && !s.answered.includes(r)) && !isKillSwitchEngaged(store);
    return { choice: s.choice, on_battery: s.on_battery, state: stateOf(store, s), holding: hold().held(), ends_at: s.ends_at, offer };
  };

  const write = (store: Store, body: KeepAwakeWrite, now: Date): KeepAwakeWriteResult => {
    const s = readSaved(store.dataDir);
    if ("choice" in body && isTimed(body.choice)) {
      if (isKillSwitchEngaged(store)) return { ok: false, error: "kill_switch", message: "Everything is stopped. Turn the stop off first." };
      const percent = deps.facts().battery_percent;
      if (atLowMark(store)) return { ok: false, error: "battery_low", message: `The battery is ${percent === null ? "low" : `at ${percent}%`}. Plug in the ${words().computer} first.` };
    }
    const answered = [...new Set([...s.answered, ...deps.facts().working])].slice(-ANSWERED_KEPT);
    if ("on_battery" in body) save(store, { ...s, on_battery: body.on_battery });
    else if ("offer" in body) save(store, { ...s, answered });
    else {
      const timed = isTimed(body.choice);
      const back_to = !timed ? "off" : isTimed(s.choice) ? s.back_to : s.choice === "run" ? "run" : "off";
      save(store, { choice: body.choice, on_battery: s.on_battery, back_to, set_at: now.toISOString(), ends_at: body.choice === "hour" ? new Date(now.getTime() + HOUR_MS).toISOString() : null, app_pid: timed ? livePid() : null, answered });
    }
    appendEvent(store, KEEP_AWAKE_SET_EVENT, NO_REF, body, now.toISOString());
    step(store, now);
    return { ok: true, keep_awake: view(store) };
  };

  return { step, view, write };
}

/** Whether `method path` writes the choice: refused to a kernel-started session by the API server. */
export function isKeepAwakeWrite(method: string | undefined, path: string): boolean {
  return method === "PUT" && path === KEEP_AWAKE_PATH;
}
