// The two dials' numbers (D227): the scale comes from the core count and Loomwright's own limits, never Studio's.
import { describe, expect, it } from "vitest";
import type { HealthReading } from "../../api/contract";
import { OLD_AFTER_S, angleOf, cpuGauge, memoryGauge, oldAge } from "./gauge-model";

// The kernel's file is read from disk, as in `../approvals/kernel-mirror.test.ts`.
interface NodeFs {
  readFileSync(path: string, encoding: "utf8"): string;
}
const nodeFs = (globalThis as unknown as { process: { getBuiltinModule(id: "node:fs"): NodeFs } }).process.getBuiltinModule("node:fs");
const here = (import.meta as unknown as { dirname: string }).dirname;

const reading = (over: Partial<HealthReading>): HealthReading => ({ cpus: 12, load: { one: 5, five: 5, fifteen: 5 }, memory: { total_mb: 24576 }, admission: { state: "ok", reason: null, busy_at: 24, overloaded_at: 36 }, ...over }) as HealthReading;
const load = (one: number) => ({ one, five: one, fifteen: one });
const zones = (r: HealthReading) => cpuGauge(r).zones.map((z) => [z.from, z.to, z.zone]);
const marks = (r: HealthReading) => cpuGauge(r).marks.map((m) => m.text);

describe("the CPU dial", () => {
  it("marks the cores and Loomwright's limits, and colours only by those limits", () => {
    expect(zones(reading({}))).toEqual([[0, 12, "ok"], [12, 24, "ok"], [24, 36, "attention"], [36, 48, "danger"]]);
    expect(marks(reading({}))).toEqual(["0", "12", "24", "36", "48"]);
  });

  it("follows limits set in another order or beyond the cores, and drops a core count that would print over a limit", () => {
    const at = (cpus: number, busy_at: number, overloaded_at: number) => reading({ cpus, admission: { state: "ok", reason: null, busy_at, overloaded_at } });
    expect(zones(at(12, 6, 30))).toEqual([[0, 6, "ok"], [6, 12, "attention"], [12, 30, "attention"], [30, 40, "danger"]]);
    expect(marks(at(12, 13, 36))).toEqual(["0", "13", "36", "48"]);
    expect(marks(at(64, 12, 24))).toEqual(["0", "12", "24", "32"]);
  });

  it("without usable limits judges nothing past the core count", () => {
    for (const admission of [null, { state: "ok", reason: null, busy_at: 24, overloaded_at: null }, { state: "ok", reason: null, busy_at: 36, overloaded_at: 24 }]) {
      expect(zones(reading({ admission }))).toEqual([[0, 12, "ok"], [12, 48, "none"]]);
    }
  });

  it("never rounds a load up to a limit it has not reached", () => {
    expect([35.97, 36, 2.1, 0, 99.99, 120.6].map((one) => cpuGauge(reading({ load: load(one) })).number)).toEqual(["35.9", "36.0", "2.1", "0.0", "99.9", "120"]);
  });

  it("tells a load of zero from no load", () => {
    expect(cpuGauge(reading({ load: load(0) })).value).toBe(0);
    expect(cpuGauge(reading({ load: null }))).toMatchObject({ value: null, number: "" });
  });
});

describe("the memory dial", () => {
  it("shows the GB used of the GB installed, in quarters, with no judged zone", () => {
    const g = memoryGauge(reading({}), 16413);
    expect([g.number, g.unit, g.of, g.marks.map((m) => m.text), g.zones.map((z) => z.zone)]).toEqual(["16.0", "GB", "of 24 GB used", ["0", "6", "12", "18", "24"], ["none"]]);
  });
  it("has no number when the amount was not reported", () => {
    expect(memoryGauge(reading({}), null)).toMatchObject({ value: null, number: "" });
    expect(memoryGauge(reading({ memory: { total_mb: 0 } as HealthReading["memory"] }), 5)).toMatchObject({ value: null, marks: [] });
  });
});

describe("the needle and the age", () => {
  it("counts as old exactly the kernel's own longest wait between readings", () => {
    const kernel = /export const HEALTH_MAX_BACKOFF_MS = ([\d_]+);/.exec(nodeFs.readFileSync(`${here}/../../../../kernel/src/health/index.ts`, "utf8"));
    expect(OLD_AFTER_S * 1000).toBe(Number(kernel?.[1]?.replaceAll("_", "")));
  });
  it("stops at either end of the scale", () => {
    expect([-5, 0, 24, 48, 400].map((v) => angleOf(v, 48))).toEqual([-120, -120, 0, 120, 120]);
  });
  it("is old when the newest read failed, the kernel is silent, or a minute has passed", () => {
    const f = (age_s: number, note: string | null = null) => ({ age_s, refreshing: false, note });
    expect([oldAge(undefined, false, 0), oldAge(f(14), false, 0), oldAge(f(60), false, 0)]).toEqual([null, null, null]);
    expect([oldAge(f(61), false, 0), oldAge(f(5, "timed out"), false, 0), oldAge(f(5), true, 30)]).toEqual(["1 min", "5 s", "35 s"]);
  });
});
