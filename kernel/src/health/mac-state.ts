// D222 part 2, D223: what the LW Manager is told about the Mac, and why its start waits during a short background wake.
//
// Live, 2026-12-26 09:23: the lid was closed and the Mac was up for 45 seconds. The Manager was started inside that wake,
// answered lane L37's question and told the owner "Studio is awake and running this check now, so the Mac is no longer
// asleep". So every Manager wake now carries one line the kernel wrote from the Mac's own reading, read when the wake is
// delivered (a queued wake can wait for hours), and no Manager wake starts while the Mac is in a short background wake.
//
// Told apart by macOS's own bits (`IOPM.h`, `kIOPMSystemCapabilityGraphics`): a background wake runs with graphics off. A
// reading the Mac does not give holds nothing. A background wake that lasts `SHORT_WAKE_MS` is not short, so the start
// goes ahead: with a run held awake behind a closed lid, a question must not wait for the lid.
import type { AdmissionDecision, AdmissionRequest } from "../sessions/types.js";
import type { Store } from "../store/store.js";
import { SYSTEM_WAKE_EVENT, asleepMsBetween } from "../loop/system-wake.js";
import type { SystemWake } from "../loop/system-wake.js";
import { readAsleepSinceBoot, readPower } from "./power.js";
import type { PowerReading } from "./power.js";

/** `kIOPMSystemCapabilityGraphics` (`IOPM.h`): set on a Mac that is fully awake, clear in a background wake. */
const GRAPHICS_BIT = 2;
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
}

const REAL_READERS: MacReaders = Object.freeze({ power: readPower, asleepSinceBoot: readAsleepSinceBoot });

/** Whether the Mac is fully awake, or `undefined` where it does not say. Pure. */
export function fullyAwake(power: PowerReading | undefined): boolean | undefined {
  if (power === undefined || power.capabilities === null) return undefined;
  return (power.capabilities & GRAPHICS_BIT) !== 0;
}

const wakeSeen = new WeakMap<Store, { readonly at: number; readonly asleep: number | undefined }>();

/**
 * Admission's check for a Manager wake (`besideRuns`): refused `mac_short_wake` while the Mac is in a background wake
 * first seen less than `SHORT_WAKE_MS` ago, and asked again after `SHORT_WAKE_RETRY_MS`. The queue keeps the wake. Every
 * other start (the owner's chat, a coordinator) is untouched and reads nothing.
 */
export function shortWakeRefusal(store: Store, request: Pick<AdmissionRequest, "besideRuns">, now: Date, readers: MacReaders = REAL_READERS): AdmissionDecision | undefined {
  if (request.besideRuns !== true) return undefined;
  if (fullyAwake(readers.power()) !== false) {
    wakeSeen.delete(store);
    return undefined;
  }
  const asleep = readers.asleepSinceBoot();
  const seen = wakeSeen.get(store);
  const sameWake = seen !== undefined && (asleep === undefined || seen.asleep === undefined || Math.abs(asleep - seen.asleep) < NEW_WAKE_ASLEEP_MS);
  const since = sameWake ? seen.at : now.getTime();
  if (!sameWake) wakeSeen.set(store, { at: since, asleep });
  if (now.getTime() - since >= SHORT_WAKE_MS) return undefined;
  return { admitted: false, reason: "mac_short_wake", retryAt: new Date(now.getTime() + SHORT_WAKE_RETRY_MS).toISOString() };
}

/** `6 h 3 min`, `45 min`. */
function duration(ms: number): string {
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
export function macStateLine(store: Store, now: Date, readers: Pick<MacReaders, "power"> = REAL_READERS): string {
  const power = readers.power();
  const awake = fullyAwake(power);
  const state =
    awake === true
      ? "This Mac is fully awake."
      : awake === false
        ? "This Mac is in a background wake. It is not fully awake, and it can go back to sleep at any moment."
        : "Studio could not read whether this Mac is fully awake.";
  const slept = recentSleep(store, now);
  return [
    `The Mac, read by the kernel as you were started (${now.toISOString()}):`,
    state,
    power === undefined ? undefined : lidAndPower(power),
    slept,
    awake === true ? undefined : "That you are running does not mean it is awake: never say that it is.",
    awake === true && slept === undefined ? undefined : "Only the owner can keep it awake. Never stop, restart or drop a lane for being slow while the Mac slept.",
  ]
    .filter((s) => s !== undefined)
    .join(" ");
}
