// The Mac's power as the Mac reports it: the lid, the charger, the battery, and how much of the time it was asleep.
// Reads only: `ioreg`, `pmset -g batt` and `sysctl`. Nothing here changes a power setting.
//
// Mechanism only (invariant 1): facts, no threshold and no verdict. A fact the Mac does not give is null, never a guess.
import { execFileSync } from "node:child_process";

/** One reading of the Mac's power. */
export interface PowerReading {
  /** Null: no lid, or unreadable. */
  readonly lid_closed: boolean | null;
  /** On the charger (or a desktop Mac's mains). */
  readonly plugged_in: boolean | null;
  /** Null: no battery, or unreadable. */
  readonly battery_percent: number | null;
  /**
   * The system capability bits as macOS gives them: 15 on a Mac that is fully awake. What they read during a short
   * background wake has not been recorded yet, so this is kept raw and nothing is decided from it.
   */
  readonly capabilities: number | null;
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
    return execFileSync(file, [...args], { encoding: "utf8", timeout: 1_000, stdio: ["ignore", "pipe", "ignore"] });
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

/** `parseAsleepSinceBoot`, read now. */
export function readAsleepSinceBoot(): number | undefined {
  return parseAsleepSinceBoot(read("/usr/sbin/sysctl", ["kern.boottime", "kern.monotonicclock_usecs", "hw.tbfrequency"]), Date.now());
}
