// D222 part 2, D223: what the LW Manager is told about the Mac, and why its start waits during a short background wake.
//
// Live, 2026-12-26 09:23: the lid was closed and the Mac was up for 45 seconds. The Manager was started inside that wake,
// answered lane L37's question and told the owner "Studio is awake and running this check now, so the Mac is no longer
// asleep". So every Manager wake now carries one line the kernel wrote from the Mac's own reading, read when the wake is
// delivered (a queued wake can wait for hours), and no Manager wake starts while the Mac is in a short background wake.
//
// Two facts tell a background wake. The first is macOS's own bit (`IOPM.h`, `kIOPMSystemCapabilityGraphics`): by Apple's
// names and this Mac's power log, a background wake runs with graphics off. That bit has not been read during a real one
// (docs/OPEN_QUESTIONS.md, D223), so a bit that says awake is never enough: the Mac must also have been up for
// `SHORT_WAKE_MS` since it last slept. Until then the line says it may be only a short wake, and a closed lid still holds
// the start. A reading the Mac does not give holds nothing and is never told as awake. No wake is short after
// `SHORT_WAKE_MS`, so the start then goes ahead: with an outside screen, or a run held awake behind a closed lid, a
// question must not wait for the lid.
import type { AdmissionDecision, AdmissionRequest } from "../sessions/types.js";
import type { Store } from "../store/store.js";
import { host } from "../host/current.js";
import { SYSTEM_WAKE_EVENT, asleepMsBetween } from "../loop/system-wake.js";
import type { SystemWake } from "../loop/system-wake.js";
import type { PowerReading } from "./power.js";
import { words } from "../host/words.js";

/** `kIOPMSystemCapabilityGraphics` (`IOPM.h`): set on a Mac that is fully awake, clear in a background wake. */
export const GRAPHICS_BIT = 2;
/** How long a background wake is a short one. The night of 25 December they lasted 45 seconds. */
export const SHORT_WAKE_MS = 2 * 60_000;
/** How soon a held start is asked again: it starts this long after the lid opens, at most. */
export const SHORT_WAKE_RETRY_MS = 15_000;
/** More sleep than this between two looks is a new wake (the counter is good to a few seconds). */
const NEW_WAKE_ASLEEP_MS = 5_000;
/** How far back the line counts sleep. */
const LOOK_BACK_MS = 12 * 60 * 60_000;

/** What the Mac says of itself; tests pass their own. */
export interface MacReaders {
  readonly power: () => PowerReading | undefined;
  readonly asleepSinceBoot: () => number | undefined;
  /** When macOS says it last woke. */
  readonly wokeAt: () => string | undefined;
}

const HOST_READERS: MacReaders = Object.freeze({ power: () => host().power.now(), asleepSinceBoot: () => host().power.asleepSinceBoot(), wokeAt: () => host().power.lastSleep()?.woke_at });

/**
 * - `awake`: the graphics bit is set, and the Mac has been up for `SHORT_WAKE_MS` or has not slept since it started.
 * - `background`: the graphics bit is clear.
 * - `unconfirmed`: the bit is set, but the Mac slept less than `SHORT_WAKE_MS` ago, or when it last slept can't be read.
 * - `unknown`: the Mac does not give its bits.
 */
export type MacWake = "awake" | "background" | "unconfirmed" | "unknown";

/** Ms since the Mac last woke, by its own word and the kernel's records, whichever is later. `undefined`: neither says. */
function upFor(store: Store, now: Date, readers: MacReaders): number | undefined {
  const recorded = store
    .prepare<[string], string | null>("SELECT json_extract(payload_json, '$.to') FROM events WHERE kind = ? AND json_extract(payload_json, '$.kind') = 'sleep' ORDER BY id DESC LIMIT 1")
    .pluck()
    .get(SYSTEM_WAKE_EVENT);
  const woke = [readers.wokeAt(), recorded].map((at) => Date.parse(at ?? "")).filter((ms) => Number.isFinite(ms) && ms <= now.getTime());
  return woke.length === 0 ? undefined : now.getTime() - Math.max(...woke);
}

function macWake(store: Store, now: Date, power: PowerReading | undefined, readers: MacReaders): { readonly wake: MacWake; readonly upMs?: number } {
  if (power === undefined || power.capabilities === null) return { wake: "unknown" };
  if ((power.capabilities & GRAPHICS_BIT) === 0) return { wake: "background" };
  const upMs = upFor(store, now, readers);
  if (upMs !== undefined) return { wake: upMs >= SHORT_WAKE_MS ? "awake" : "unconfirmed", upMs };
  const asleep = readers.asleepSinceBoot();
  return { wake: asleep !== undefined && asleep < NEW_WAKE_ASLEEP_MS ? "awake" : "unconfirmed" };
}

const wakeSeen = new WeakMap<Store, { readonly at: number; readonly asleep: number | undefined }>();

/**
 * Admission's check for a Manager wake (`besideRuns`): refused `mac_short_wake` while the Mac is in a background wake
 * first seen less than `SHORT_WAKE_MS` ago, or says it is awake with its lid closed that soon after a sleep; asked again after `SHORT_WAKE_RETRY_MS`. The queue keeps the wake. Every
 * other start (the owner's chat, a coordinator) is untouched and reads nothing.
 */
export function shortWakeRefusal(store: Store, request: Pick<AdmissionRequest, "besideRuns">, now: Date, readers: MacReaders = HOST_READERS): AdmissionDecision | undefined {
  if (request.besideRuns !== true) return undefined;
  const power = readers.power();
  const { wake, upMs } = macWake(store, now, power, readers);
  const hold: AdmissionDecision = { admitted: false, reason: "mac_short_wake", retryAt: new Date(now.getTime() + SHORT_WAKE_RETRY_MS).toISOString() };
  if (wake !== "background") {
    wakeSeen.delete(store);
    return wake === "unconfirmed" && upMs !== undefined && power?.lid_closed === true ? hold : undefined;
  }
  const asleep = readers.asleepSinceBoot();
  const seen = wakeSeen.get(store);
  const sameWake = seen !== undefined && (asleep === undefined || seen.asleep === undefined || Math.abs(asleep - seen.asleep) < NEW_WAKE_ASLEEP_MS);
  const since = sameWake ? seen.at : now.getTime();
  if (!sameWake) wakeSeen.set(store, { at: since, asleep });
  return now.getTime() - since >= SHORT_WAKE_MS ? undefined : hold;
}

/** `6 h 3 min`, `45 min`. */
export function duration(ms: number): string {
  const min = Math.round(ms / 60_000);
  const h = Math.floor(min / 60);
  return h === 0 ? `${min} min` : min % 60 === 0 ? `${h} h` : `${h} h ${min % 60} min`;
}

/** The lid and the power, only what the Mac said. */
function lidAndPower(p: PowerReading): string | undefined {
  const lid = p.lid_closed === null ? undefined : `the lid is ${p.lid_closed ? "closed" : "open"}`;
  const at = p.battery_percent === null ? "" : ` at ${p.battery_percent}%`;
  const power = p.plugged_in === null ? undefined : p.plugged_in ? `it is plugged in${at === "" ? "" : `, with the battery${at}`}` : `it is on battery${at}`;
  const said = [lid, power].filter((s) => s !== undefined).join(" and ");
  return said === "" ? undefined : `${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
}

/** How long the Mac slept since its first recorded sleep of the last `LOOK_BACK_MS`, or `undefined` for none. */
function recentSleep(store: Store, now: Date): string | undefined {
  const from = now.getTime() - LOOK_BACK_MS;
  const row = store
    .prepare<[string, string], string>("SELECT payload_json FROM events WHERE kind = ? AND at > ? AND json_extract(payload_json, '$.kind') = 'sleep' ORDER BY id LIMIT 1")
    .pluck()
    .get(SYSTEM_WAKE_EVENT, new Date(from).toISOString());
  if (row === undefined) return undefined;
  const since = Math.max(from, Date.parse((JSON.parse(row) as SystemWake).from));
  const asleep = asleepMsBetween(store, since, now.getTime());
  return asleep < 60_000 ? undefined : `It slept for ${duration(asleep)} of the last ${duration(now.getTime() - since)}.`;
}

/** The one line every Manager wake carries: the Mac's real state, in the kernel's words. Reads only. */
export function macStateLine(store: Store, now: Date, readers: MacReaders = HOST_READERS): string {
  const pc = words().computer;
  const power = readers.power();
  const { wake, upMs } = macWake(store, now, power, readers);
  const awake = wake === "awake";
  const state = {
    awake: `This ${pc} is fully awake.`,
    background: `This ${pc} is in a background wake. It is not fully awake, and it can go back to sleep at any moment.`,
    unconfirmed:
      upMs === undefined
        ? `Studio could not confirm that this ${pc} is fully awake: it could not read when the ${pc} last slept.`
        : `This ${pc} woke ${Math.round(upMs / 1000)} s ago. This may be only a short wake, and it can go back to sleep at any moment.`,
    unknown: `Studio could not read whether this ${pc} is fully awake.`,
  }[wake];
  const slept = recentSleep(store, now);
  return [
    `The ${pc}, read by the kernel as you were started (${now.toISOString()}):`,
    state,
    power === undefined ? undefined : lidAndPower(power),
    slept,
    awake ? undefined : "That you are running does not mean it is awake: never say that it is.",
    awake && slept === undefined ? undefined : `Only the owner can keep it awake. Never stop, restart or drop a lane for being slow while the ${pc} slept.`,
  ]
    .filter((s) => s !== undefined)
    .join(" ");
}
