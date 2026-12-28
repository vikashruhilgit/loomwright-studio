// System health on Windows (D238): the words and numbers for the whole PC, and for Studio's Linux inside it. Pure. The
// kernel runs in that Linux and reads it; the PC's own figures come from Windows (`HealthReading.computer`). A figure
// Windows did not give is "Not known", never a zero and never the Linux's own. No level is Studio's (invariant 1):
// Windows says itself when memory is low.
import type { HealthComputer, HealthDisk, HealthReading } from "../../api/contract";
import type { GaugeView } from "./gauge-model";
import { type MemoryView, PRESSURE_WORDS, formatMb } from "./model";

export const PC_TEST_IDS = {
  pc: "health-pc",
  linux: "health-linux",
  cpu: "health-pc-cpu",
  cpuAbout: "health-pc-cpu-about",
  cpuGauge: "health-pc-cpu-gauge",
  memory: "health-pc-memory",
  memoryAbout: "health-pc-memory-about",
  memoryGauge: "health-pc-memory-gauge",
  disk: "health-pc-disk",
  linuxDisk: "health-linux-disk",
} as const;

export const NOT_KNOWN = "Not known";
export const NOT_GIVEN = "Windows hasn't given this figure yet.";
export const LINUX_MEANS = "Studio, its sessions and your projects run here. It uses part of this PC's memory and disk.";
const EVERYTHING = "Everything on this PC, Studio's Linux too.";

export interface PcView {
  readonly value: string;
  readonly detail: string;
  readonly about: readonly string[];
  readonly gauge: GaugeView;
}

const QUARTERS = [0, 1, 2, 3, 4] as const;
const oneDecimal = (n: number): string => String(Math.round(n * 10) / 10);

/** How busy the PC is, in percent, by Windows' count. */
export function pcCpuView(pc: HealthComputer | null, old: string | null): PcView {
  const busy = pc?.cpu_percent ?? null;
  const said = busy === null ? "" : String(Math.round(busy));
  return {
    value: busy === null ? NOT_KNOWN : old === null ? `${said}% busy` : `Was ${said}% busy`,
    detail: busy === null ? NOT_GIVEN : EVERYTHING,
    about: ["How busy the PC's processor is with everything on it, by Windows' own count.", "Studio's Linux is part of this PC, so its work counts here too."],
    gauge: { label: "This PC's CPU", max: 100, value: busy, number: said, unit: "%", of: "of the PC's CPU in use", marks: busy === null ? [] : QUARTERS.map((q) => ({ at: q * 25, text: String(q * 25) })), zones: [{ from: 0, to: 100, zone: "none" }] },
  };
}

/** GB used of the PC's GB, beside Windows' own word on whether it runs low. */
export function pcMemoryView(pc: HealthComputer | null, old: string | null): PcView {
  const free = pc?.memory_free_mb ?? null;
  const total = (pc?.memory_total_mb ?? 0) / 1024;
  const known = pc !== null && free !== null && total > 0;
  const used = known ? Math.min(total, Math.max(0, total - free / 1024)) : null;
  const low = pc?.memory_low ?? null;
  const value = low !== null ? `Windows ${old === null ? "says" : "said"}: ${low ? "running low" : "fine"}` : free !== null ? `${formatMb(free)} ${old === null ? "" : "was "}free` : NOT_KNOWN;
  return {
    value,
    detail: known ? EVERYTHING : low !== null ? "Windows hasn't said how much is in use." : NOT_GIVEN,
    about: ["The memory in use by everything on this PC, by Windows' own count. Part of it is lent to Studio's Linux.", "Windows says itself when memory runs low. Studio doesn't judge the amount."],
    gauge: {
      label: "This PC's memory",
      max: total > 0 ? total : 1,
      value: used,
      number: used === null ? "" : used.toFixed(1),
      unit: "GB",
      of: `of ${oneDecimal(total)} GB used`,
      marks: used === null ? [] : QUARTERS.map((q) => ({ at: (total * q) / 4, text: oneDecimal((total * q) / 4) })),
      zones: [{ from: 0, to: total > 0 ? total : 1, zone: "none" }],
    },
  };
}

/**
 * The Memory card of Studio's Linux. Linux counts files kept only for speed as memory it can hand out at once, so what
 * is free to use is its own `available_mb`, and used is the rest. Loomwright's word on it is said behind About.
 */
export function linuxMemoryView(reading: HealthReading, old: string | null): MemoryView {
  const { total_mb, available_mb, pressure } = reading.memory;
  const free = available_mb ?? null;
  const means = "Windows lends this memory to Studio's Linux.";
  const about = ["This is Studio's Linux only: the memory Windows lends it, not the whole PC's.", "Used is that memory less what is free to use."];
  if (pressure !== null) about.push(`How tight it is, by that figure: ${PRESSURE_WORDS[pressure]}. Loomwright goes by this.`);
  if (free === null) return { value: NOT_KNOWN, detail: "Linux didn't say how much is free.", means, about, used_mb: null };
  return { value: `${formatMb(free)} ${old === null ? "" : "was "}free to use`, detail: "Files kept in memory only for speed count as free.", means, about, used_mb: Math.min(total_mb, Math.max(0, total_mb - free)) };
}

/** The disk Studio's Linux keeps the owner's work on. */
export function linuxDisk(disks: HealthReading["disks"], home: string | undefined): HealthDisk | undefined {
  return disks.find((d) => d.holds.some((h) => h === "home" || (home !== undefined && h === home))) ?? disks.find((d) => d.mount === "/") ?? disks[0];
}

/**
 * What Studio's Linux uses of the PC's disk. Its own "free" says nothing: its disk is a file that grows on the PC's.
 * Used is Linux's own count: total less free would count the part Linux keeps back as used.
 */
export function linuxDiskView(disk: HealthDisk | undefined, pc: HealthComputer | null): { readonly value: string; readonly detail: string } {
  const used = disk?.used_mb ?? null;
  // Which of several disks it grows on is not known, so then no figure is given for it.
  const only = pc?.disks.length === 1 ? pc.disks[0] : undefined;
  return {
    value: used === null ? NOT_KNOWN : formatMb(used),
    detail: `${used === null ? "Linux didn't say how much it uses. " : ""}It grows on this PC's own disk${only === undefined ? "." : `, which has ${formatMb(only.free_mb)} free.`}`,
  };
}
