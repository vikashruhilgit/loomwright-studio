// D70: the owner's per-machine hold rule, read only. Its one writer is Loomwright's `automate-hold.sh rule set`, which
// stores it in `${XDG_CONFIG_HOME:-$HOME/.config}/loomwright/hold-rule.json`; Studio writes it only through that writer
// on the owner's own Save (not built here). The machine watcher's watch reads it to know when the owner's threshold is crossed.
// No threshold ships (invariant 1): with no rule, nothing crosses and the watch wakes nobody.
//
// The shape is the one the D70 requirement draft gives (`docs/proposals/2026-12-10-system-health-and-load-hold.md` §2,
// "The hold rule"). Loomwright has not shipped `automate-hold.sh` yet, so the file's real shape is NEEDS VERIFICATION
// (`docs/OPEN_QUESTIONS.md`): anything this reader can't read is no rule, which fails toward not waking, as Loomwright's
// own reader fails toward not holding.
import { readRunText } from "../fence/read-plain.js";
import { homedir } from "node:os";
import { join } from "node:path";
import type { MachineSample } from "./machine-health-source.js";
import { workHome, workStarter } from "../sessions/work-user.js";

/** The memory-pressure levels in order, in Loomwright's words. */
export const MEM_PRESSURE_LEVELS = Object.freeze(["normal", "busy", "overloaded"] as const);

/** One side of the rule (enter or exit): each key the owner set. Met when ANY set key is met. */
export interface HoldCondition {
  readonly load_per_cpu_at_least?: number;
  readonly mem_pressure_at_least?: "busy" | "overloaded";
  readonly swap_used_mb_at_least?: number;
  readonly free_disk_mb_below?: number;
  /** The volume `free_disk_mb_below` reads; absent: any volume of the sample. */
  readonly volume?: string;
}

/** The owner's rule. */
export interface HoldRule {
  readonly enter: HoldCondition;
  readonly enter_for_s: number;
  readonly exit?: HoldCondition;
  /** How long the exit side must hold before Loomwright releases, and before the watch re-arms its wake latch. */
  readonly calm_s?: number;
  readonly scope?: string;
}

/** Where the rule lives: `${XDG_CONFIG_HOME:-$HOME/.config}/loomwright/hold-rule.json`. */
export function holdRulePath(env: NodeJS.ProcessEnv = process.env): string {
  const base = typeof env.XDG_CONFIG_HOME === "string" && env.XDG_CONFIG_HOME !== "" ? env.XDG_CONFIG_HOME : join(workStarter() === undefined ? env.HOME ?? homedir() : workHome(), ".config");
  return join(base, "loomwright", "hold-rule.json");
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function nonNegative(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

/** A condition as read, or `undefined` when any set key is not what the draft says, or no key is set. */
function conditionOf(v: unknown): HoldCondition | undefined {
  if (!isObject(v)) return undefined;
  const out: { -readonly [K in keyof HoldCondition]: HoldCondition[K] } = {};
  if (v.load_per_cpu_at_least !== undefined) {
    if (!nonNegative(v.load_per_cpu_at_least)) return undefined;
    out.load_per_cpu_at_least = v.load_per_cpu_at_least;
  }
  if (v.mem_pressure_at_least !== undefined) {
    if (v.mem_pressure_at_least !== "busy" && v.mem_pressure_at_least !== "overloaded") return undefined;
    out.mem_pressure_at_least = v.mem_pressure_at_least;
  }
  if (v.swap_used_mb_at_least !== undefined) {
    if (!nonNegative(v.swap_used_mb_at_least)) return undefined;
    out.swap_used_mb_at_least = v.swap_used_mb_at_least;
  }
  if (v.free_disk_mb_below !== undefined) {
    if (!nonNegative(v.free_disk_mb_below)) return undefined;
    out.free_disk_mb_below = v.free_disk_mb_below;
  }
  if (v.volume !== undefined) {
    if (typeof v.volume !== "string" || v.volume === "") return undefined;
    out.volume = v.volume;
  }
  const set = out.load_per_cpu_at_least !== undefined || out.mem_pressure_at_least !== undefined || out.swap_used_mb_at_least !== undefined || out.free_disk_mb_below !== undefined;
  return set ? out : undefined;
}

/** The rule in `text`, or `undefined` for anything this reader can't read whole (never half a rule). */
export function parseHoldRule(text: string): HoldRule | undefined {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(v)) return undefined;
  const enter = conditionOf(v.enter);
  if (enter === undefined) return undefined;
  const enterFor = v.enter_for_s ?? 0;
  if (!nonNegative(enterFor)) return undefined;
  let exit: HoldCondition | undefined;
  if (v.exit !== undefined) {
    exit = conditionOf(v.exit);
    if (exit === undefined) return undefined;
  }
  if (v.calm_s !== undefined && !nonNegative(v.calm_s)) return undefined;
  if (v.scope !== undefined && typeof v.scope !== "string") return undefined;
  return {
    enter,
    enter_for_s: enterFor,
    ...(exit === undefined ? {} : { exit }),
    ...(v.calm_s === undefined ? {} : { calm_s: v.calm_s as number }),
    ...(v.scope === undefined ? {} : { scope: v.scope as string }),
  };
}

/** The owner's rule as it is now, or `undefined` (absent, unreadable or malformed: no rule). */
export function readHoldRule(path: string = holdRulePath()): HoldRule | undefined {
  try {
    return parseHoldRule(readRunText(path));
  } catch {
    return undefined;
  }
}

function pressureRank(level: string | null | undefined): number {
  return level === undefined || level === null ? -1 : (MEM_PRESSURE_LEVELS as readonly string[]).indexOf(level);
}

/**
 * Which of `cond`'s keys the sample meets, each as a short line naming the number and the owner's level. A key the
 * sample has no number for is never met (an unknown never crosses).
 */
export function conditionMet(cond: HoldCondition, s: MachineSample): string[] {
  const met: string[] = [];
  if (cond.load_per_cpu_at_least !== undefined && s.cpus > 0) {
    const per = s.load1 / s.cpus;
    if (per >= cond.load_per_cpu_at_least) met.push(`load ${s.load1} on ${s.cpus} CPUs is ${per.toFixed(2)} per CPU, at or over your ${cond.load_per_cpu_at_least}`);
  }
  if (cond.mem_pressure_at_least !== undefined) {
    const r = pressureRank(s.mem_pressure);
    if (r >= 0 && r >= pressureRank(cond.mem_pressure_at_least)) met.push(`memory pressure is ${s.mem_pressure}, at or over your ${cond.mem_pressure_at_least}`);
  }
  if (cond.swap_used_mb_at_least !== undefined && typeof s.swap_used_mb === "number") {
    if (s.swap_used_mb >= cond.swap_used_mb_at_least) met.push(`swap used is ${s.swap_used_mb} MB, at or over your ${cond.swap_used_mb_at_least} MB`);
  }
  if (cond.free_disk_mb_below !== undefined) {
    for (const d of s.disks ?? []) {
      if (cond.volume !== undefined && d.volume !== cond.volume) continue;
      if (d.free_mb < cond.free_disk_mb_below) met.push(`free disk on ${d.volume} is ${d.free_mb} MB, under your ${cond.free_disk_mb_below} MB`);
    }
  }
  return met;
}

/** The rule in one line, for the switch and the wake. */
export function ruleSummary(rule: HoldRule): string {
  const side = (c: HoldCondition): string =>
    [
      c.load_per_cpu_at_least === undefined ? undefined : `load per CPU ≥ ${c.load_per_cpu_at_least}`,
      c.mem_pressure_at_least === undefined ? undefined : `memory pressure ≥ ${c.mem_pressure_at_least}`,
      c.swap_used_mb_at_least === undefined ? undefined : `swap ≥ ${c.swap_used_mb_at_least} MB`,
      c.free_disk_mb_below === undefined ? undefined : `free disk${c.volume === undefined ? "" : ` on ${c.volume}`} < ${c.free_disk_mb_below} MB`,
    ]
      .filter((x): x is string => x !== undefined)
      .join(" or ");
  const enter = `${side(rule.enter)}${rule.enter_for_s > 0 ? ` for ${rule.enter_for_s} s` : ""}`;
  const calm = rule.calm_s !== undefined && rule.calm_s > 0 ? ` for ${rule.calm_s} s` : "";
  if (rule.exit !== undefined) return `over when ${enter}; back to normal when not (${side(rule.exit)})${calm}`;
  return calm === "" ? `over when ${enter}` : `over when ${enter}; back to normal when not${calm}`;
}
