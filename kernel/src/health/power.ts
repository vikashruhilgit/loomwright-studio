// The Mac's power as the Mac reports it: the lid, the charger, the battery, and how much of the time it was asleep.
// Reads only: `ioreg`, `pmset -g batt` and `sysctl`. Nothing here changes a power setting.
//
// Mechanism only (invariant 1): facts, no threshold and no verdict. A fact the Mac does not give is null, never a guess.
import { held } from "../loop/holds.js";
import { execFile, execFileSync } from "node:child_process";

/** One reading of the Mac's power. */
export interface PowerReading {
  /** Null: no lid, or unreadable. */
  readonly lid_closed: boolean | null;
  /** On the charger (or a desktop Mac's mains). */
  readonly plugged_in: boolean | null;
  /** Null: no battery, or unreadable. */
  readonly battery_percent: number | null;
  /**
   * The system capability bits as macOS gives them (`kIOPMSystemCapability*`, `IOPM.h`): 15 on a Mac that is fully
   * awake. Kept raw; `mac-state.ts` reads the graphics bit, and never alone (D223).
   */
  readonly capabilities: number | null;
}

/** A reading with what the owner is told of the battery: how long it lasts. */
export interface BatteryReading extends PowerReading {
  /** macOS's own estimate while on battery. Null: plugged in, no battery, or no estimate yet (the first minutes). */
  readonly minutes_left: number | null;
  readonly charging: boolean;
}

/** `ioreg -r -n IOPMrootDomain -d 1`: the lid and the capability bits. Pure. */
export function parseRootDomain(out: string): Pick<PowerReading, "lid_closed" | "capabilities"> {
  const lid = /"AppleClamshellState" = (Yes|No)/.exec(out)?.[1];
  const caps = /"System Capabilities" = (\d+)/.exec(out)?.[1];
  return { lid_closed: lid === undefined ? null : lid === "Yes", capabilities: caps === undefined ? null : Number(caps) };
}

/** `pmset -g batt`: where the power comes from, and the battery's charge. Pure. */
export function parseBattery(out: string): Pick<PowerReading, "plugged_in" | "battery_percent"> {
  const from = /drawing from '([^']+)'/.exec(out)?.[1];
  const percent = /InternalBattery[^\n]*?\t(\d{1,3})%/.exec(out)?.[1];
  return {
    plugged_in: from === "AC Power" ? true : from === "Battery Power" ? false : null,
    battery_percent: percent === undefined ? null : Number(percent),
  };
}

/** `pmset -g batt`: macOS's estimate while on battery, and whether it charges. Pure. */
export function parseBatteryTime(out: string): Pick<BatteryReading, "minutes_left" | "charging"> {
  const left = /; discharging; (\d+):(\d\d) remaining/.exec(out);
  // Just after a change macOS prints 0:00 while it works the estimate out.
  const minutes = left === null ? 0 : Number(left[1]) * 60 + Number(left[2]);
  return { minutes_left: minutes > 0 ? minutes : null, charging: /; charging;/.test(out) };
}

/**
 * How long the Mac has been asleep since it started, in ms: the time since boot less the counter macOS stops while the
 * Mac sleeps (`mach_absolute_time`, the second number of `kern.monotonicclock_usecs`). Good to a few seconds. Pure.
 */
export function parseAsleepSinceBoot(out: string, nowMs: number): number | undefined {
  const boot = /kern\.boottime: \{ sec = (\d+), usec = (\d+) \}/.exec(out);
  const ticks = /kern\.monotonicclock_usecs: \d+ (\d+)/.exec(out)?.[1];
  const hz = Number(/hw\.tbfrequency: (\d+)/.exec(out)?.[1]);
  if (boot === null || ticks === undefined || !(hz > 0)) return undefined;
  const asleep = nowMs - Number(boot[1]) * 1000 - Number(boot[2]) / 1000 - (Number(ticks) / hz) * 1000;
  return Number.isFinite(asleep) ? Math.max(0, Math.round(asleep)) : undefined;
}

/** A command's output, or "" where it can't be had (not macOS, missing, slow). Never throws. */
function read(file: string, args: readonly string[]): string {
  if (process.platform !== "darwin") return "";
  try {
    return held("power reading", () => execFileSync(file, [...args], { encoding: "utf8", timeout: 1_000, stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    return "";
  }
}

/** The Mac's power now, or `undefined` where nothing could be read. */
export function readPower(): PowerReading | undefined {
  const root = read("/usr/sbin/ioreg", ["-r", "-n", "IOPMrootDomain", "-d", "1"]);
  const battery = read("/usr/bin/pmset", ["-g", "batt"]);
  if (root === "" && battery === "") return undefined;
  return { ...parseRootDomain(root), ...parseBattery(battery) };
}

/** `read` off the caller's thread. */
function readSoon(file: string, args: readonly string[]): Promise<string> {
  if (process.platform !== "darwin") return Promise.resolve("");
  return new Promise((done) => {
    execFile(file, [...args], { encoding: "utf8", timeout: 5_000 }, (err, stdout) => done(err === null ? stdout : ""));
  });
}

/** The Mac's power and battery now, never blocking the loop, or `undefined` where nothing could be read. */
export async function readBattery(): Promise<BatteryReading | undefined> {
  const [root, battery] = await Promise.all([readSoon("/usr/sbin/ioreg", ["-r", "-n", "IOPMrootDomain", "-d", "1"]), readSoon("/usr/bin/pmset", ["-g", "batt"])]);
  if (root === "" && battery === "") return undefined;
  return { ...parseRootDomain(root), ...parseBattery(battery), ...parseBatteryTime(battery) };
}

/** `parseAsleepSinceBoot`, read now. */
export function readAsleepSinceBoot(): number | undefined {
  return parseAsleepSinceBoot(read("/usr/sbin/sysctl", ["kern.boottime", "kern.monotonicclock_usecs", "hw.tbfrequency"]), Date.now());
}
