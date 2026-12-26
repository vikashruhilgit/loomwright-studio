// The two dials on System health (D227): where the needle points, what the scale says, and the words a screen reader
// hears. Pure. The CPU dial's zones are the core count and Loomwright's own limits, read with the sample; Studio ships
// none (invariant 1). The memory dial has no zones: the GB used decides nothing, the system's own answer does.
import type { HealthFreshness, HealthReading } from "../../api/contract";
import { formatAge } from "./model";

/** `none` is a stretch of the scale that no limit judges. */
export type GaugeZone = "ok" | "attention" | "danger" | "none";

export interface GaugeView {
  readonly label: string;
  /** The end of the scale, in the reading's own unit. */
  readonly max: number;
  /** The measured value, or null when there is none: then no number and no needle are drawn, never a zero. */
  readonly value: number | null;
  readonly number: string;
  /** Said small beside the number (`GB`), or null. */
  readonly unit: string | null;
  /** What the number is out of. */
  readonly of: string;
  readonly marks: readonly { readonly at: number; readonly text: string }[];
  readonly zones: readonly { readonly from: number; readonly to: number; readonly zone: GaugeZone }[];
}

/** The numbers are older than this: the kernel's own longest wait between readings (`HEALTH_MAX_BACKOFF_MS`; the test reads it from the kernel's source, so the two can't drift apart). */
export const OLD_AFTER_S = 60;

/**
 * How old the shown numbers are, once they must not be read as now: the newest read failed, the kernel did not answer,
 * or they are over a minute old. Null while they are current. `held_s` is how long the page has held them.
 */
export function oldAge(freshness: HealthFreshness | undefined, failed: boolean, held_s: number): string | null {
  const age = (freshness?.age_s ?? 0) + Math.max(0, held_s);
  const failing = failed || (freshness !== undefined && freshness.note !== null);
  return failing || age > OLD_AFTER_S ? formatAge(Math.max(1, age)) : null;
}

/** One decimal, cut, never rounded up: 35.97 must not read "36.0" on a dial whose limit is 36. */
const cut = (n: number): number => Math.floor(n * 10 + 1e-6) / 10;
const short = (n: number): string => String(Math.round(n * 10) / 10);

/** The dial's levels, or null when Loomwright gave none that can be drawn. */
function levelsOf(reading: HealthReading): { readonly busy: number; readonly overloaded: number } | null {
  const busy = reading.admission?.busy_at ?? null;
  const overloaded = reading.admission?.overloaded_at ?? null;
  return busy === null || overloaded === null || !(busy > 0) || !(overloaded > busy) ? null : { busy, overloaded };
}

/** The one-minute load beside the core count. Without Loomwright's limits, nothing past the core count is judged. */
export function cpuGauge(reading: HealthReading): GaugeView {
  const { cpus } = reading;
  const levels = levelsOf(reading);
  const max = levels === null ? Math.max(1, cpus) * 4 : (levels.overloaded * 4) / 3;
  const value = reading.load === null || !Number.isFinite(reading.load.one) || cpus < 1 ? null : Math.max(0, reading.load.one);
  const edges = [...new Set([0, cpus, ...(levels === null ? [] : [levels.busy, levels.overloaded]), max])].filter((e) => e >= 0 && e <= max).sort((a, b) => a - b);
  const zoneAt = (from: number): GaugeZone => (levels === null ? (from < cpus ? "ok" : "none") : from >= levels.overloaded ? "danger" : from >= levels.busy ? "attention" : "ok");
  // Loomwright's limits always keep their number; the core count gives way when it would print over one of them.
  const kept = [0, max, ...(levels === null ? [] : [levels.overloaded, levels.busy])];
  const clear = cpus > 0 && cpus < max && kept.every((k) => Math.abs(k - cpus) >= max * 0.08);
  const marks = [...new Set(clear ? [...kept, cpus] : kept)].sort((a, b) => a - b);
  return {
    label: "CPU",
    max,
    value,
    number: value === null ? "" : value < 100 ? cut(value).toFixed(1) : String(Math.floor(value)),
    unit: null,
    of: `tasks for ${cpus} ${cpus === 1 ? "core" : "cores"}`,
    marks: marks.map((at) => ({ at, text: short(at) })),
    zones: edges.slice(0, -1).map((from, i) => ({ from, to: edges[i + 1] as number, zone: zoneAt(from) })),
  };
}

/** GB used of the GB installed. `used_mb` null means it was not reported, which is never a guess and never zero. */
export function memoryGauge(reading: HealthReading, used_mb: number | null): GaugeView {
  const total = reading.memory.total_mb / 1024;
  const max = total > 0 ? total : 1;
  const value = used_mb === null || !(total > 0) ? null : used_mb / 1024;
  return {
    label: "Memory",
    max,
    value,
    number: value === null ? "" : (Math.round(value * 10) / 10).toFixed(1),
    unit: "GB",
    of: `of ${short(total)} GB used`,
    marks: total > 0 ? [0, 1, 2, 3, 4].map((q) => ({ at: (max * q) / 4, text: short((max * q) / 4) })) : [],
    zones: [{ from: 0, to: max, zone: "none" }],
  };
}

/** Half the sweep: the dial runs from -120 to 120 degrees, 0 straight up. */
export const SWEEP = 120;

/** Where a value sits on the dial. Past either end the needle stops there; the number still tells the truth. */
export function angleOf(value: number, max: number): number {
  return -SWEEP + 2 * SWEEP * (Math.min(Math.max(value, 0), max) / max);
}

/** What a screen reader hears: the number, what it is out of, its age when old, then the card's own words. */
export function gaugeText(g: GaugeView, words: string, old: string | null): string {
  if (g.value === null) return `${g.label}: no reading`;
  return `${old === null ? "" : `Read ${old} ago. `}${g.number}${g.unit === null ? "" : ` ${g.unit}`} ${g.of}. ${words}`;
}
