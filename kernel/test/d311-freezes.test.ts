// D311, part two: what held the kernel's event loop. The lag line names the call that held it and leaves the Mac's sleep
// out; and the repeated reads behind the holds are made once, or not at all.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyStandingAnswers } from "../src/approvals/standing-answers.js";
import { UPDATE_BLOCKED_RECHECK_MS, updateLookDue } from "../src/console/loomwright.js";
import { PS_SHARED_MS, PsReadError, psRead, psShared, psSharedWith, realStopDeps } from "../src/loomwright/lanes.js";
import { held, takeWorstHold } from "../src/loop/holds.js";
import { startLoopLagWatch } from "../src/loop/loop-lag.js";
import type { LagHistogram, LoopTimings } from "../src/loop/loop-lag.js";
import { foldEvents } from "../src/store/since-event.js";
import { Store } from "../src/store/index.js";
import { POLL_TICK_WAIT_MS, pollsOffTick } from "../src/triggers/index.js";

let dir: string;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "d311-freeze-"));
  store = new Store({ dataDir: dir });
  takeWorstHold();
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const busy = (ms: number): void => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};

describe("what held the loop (A7)", () => {
  it("names the inner call that took most of it, and how often it ran", () => {
    held("due work loomwright", () => {
      for (let i = 0; i < 3; i++) held("ps", () => busy(10));
      busy(2);
    });
    held("event message", () => busy(5));
    const hold = takeWorstHold();
    expect(hold?.name).toBe("due work loomwright > ps, 3 times");
    expect(hold?.ms).toBeGreaterThanOrEqual(32);
    expect(takeWorstHold()).toBeUndefined();
  });

  it("does not count what an async call waits for, and keeps its own name when nothing inside took most of it", async () => {
    await held("due work triggers", async () => {
      held("small", () => busy(2));
      busy(10);
      await new Promise((r) => setTimeout(r, 60));
    });
    const hold = takeWorstHold();
    expect(hold?.name).toBe("due work triggers");
    expect(hold?.ms).toBeLessThan(55);
  });

  it("is kept when the call throws", () => {
    expect(() => held("bad", () => { busy(3); throw new Error("no"); })).toThrow("no");
    expect(takeWorstHold()?.name).toBe("bad");
  });

  const watch = (timings: () => LoopTimings, asleepMs?: () => number | undefined) => {
    let maxNs = 0;
    let tick: (() => void) | undefined;
    const lines: string[] = [];
    const histogram: LagHistogram = { get max() { return maxNs; }, percentile: () => maxNs, enable: () => undefined, disable: () => undefined, reset: () => undefined };
    startLoopLagWatch({ timings, logEveryMs: 10_000 }, { histogram, log: (l) => lines.push(l), every: (fn) => ((tick = fn), () => undefined), cpuMicros: () => 0, ...(asleepMs === undefined ? {} : { asleepMs }) });
    return { lines, window: (ms: number) => ((maxNs = ms * 1e6), tick?.()) };
  };

  it("the line says what held it, beside the step that only waited", () => {
    const w = watch(() => ({ tickMs: 4_000, step: { name: "due work triggers", ms: 3_900 }, hold: { name: "due work loomwright > update check", ms: 860 } }));
    w.window(874);
    expect(w.lines[0]).toContain("held by due work loomwright > update check (860 ms without a pause)");
    w.window(4_000);
    expect(w.lines[1]).toContain("held by nothing that is timed: the longest timed call was due work loomwright > update check (860 ms)");
  });

  it("the Mac's sleep is no hold, and a hold beside one is counted without it", () => {
    let asleep = 50_000;
    const w = watch(() => ({}), () => asleep);
    asleep += 1_392_000; // the owner's log, 2026-12-29
    w.window(1_393_717);
    expect(w.lines).toEqual([]);
    w.window(900);
    expect(w.lines[0]).toContain("held up to 900 ms");
    asleep += 60_000;
    w.window(80_000);
    expect(w.lines[1]).toMatch(/held up to 20000 ms .*the Mac's sleep of 60 s is not counted/);
  });
});

describe("an update something stands in the way of (A3)", () => {
  it("is looked at again after a while, not on every tick, and at once when it was free", () => {
    let looks = 0;
    let blocked = true;
    const look = () => (looks++, blocked ? { kind: "not_now", blocked: true as const } : { kind: "started" });
    const at = (ms: number) => updateLookDue(store, new Date(1_000_000 + ms), look);
    for (let ms = 0; ms < 60_000; ms += 1_000) at(ms);
    expect(looks).toBe(60_000 / UPDATE_BLOCKED_RECHECK_MS);
    blocked = false;
    expect(at(60_000)).toEqual({ kind: "started" });
    expect(at(61_000)).toEqual({ kind: "started" });
  });
});

describe("the gate catalog (A4)", () => {
  it("is not read while the owner set no standing answer", () => {
    const read = vi.fn(() => ({ ok: false as const, reason: "x" }));
    expect(applyStandingAnswers(store, new Date(), read)).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("the process read (A5)", () => {
  it("is shared for a second, a gone process too, and a failed one is not", () => {
    let now = 0;
    const real = vi.fn((pid: number) => {
      if (pid === 3) throw new PsReadError(3, "x");
      return pid === 1 ? { lstart: "s", command: "c" } : undefined;
    });
    const ps = psSharedWith(real, () => now);
    for (let i = 0; i < 4; i++) {
      ps(1);
      ps(2);
    }
    expect(real).toHaveBeenCalledTimes(2);
    expect(() => ps(3)).toThrow(PsReadError);
    expect(() => ps(3)).toThrow(PsReadError);
    expect(real).toHaveBeenCalledTimes(4);
    now = PS_SHARED_MS;
    ps(1);
    expect(real).toHaveBeenCalledTimes(5);
  });

  it("is never the shared one before a signal", () => {
    expect(realStopDeps.ps).toBe(psRead);
    expect(realStopDeps.ps).not.toBe(psShared);
  });
});

describe("a slow poll (A6)", () => {
  it("holds a tick for a moment only, runs once at a time, and its late failure is told by the next tick", async () => {
    let fail: (err: Error) => void = () => undefined;
    const poll = vi.fn(() => new Promise<void>((_ok, no) => (fail = no)));
    const startedAt = performance.now();
    await pollsOffTick(store, poll);
    expect(performance.now() - startedAt).toBeLessThan(POLL_TICK_WAIT_MS + 500);
    await pollsOffTick(store, poll);
    expect(poll).toHaveBeenCalledTimes(1);
    fail(new Error("trigger 4: timed out"));
    await new Promise((r) => setImmediate(r));
    await expect(pollsOffTick(store, poll)).rejects.toThrow("trigger 4: timed out");
    await pollsOffTick(store, async () => undefined);
    await expect(pollsOffTick(store, () => Promise.reject(new Error("at once")))).rejects.toThrow("at once");
    await pollsOffTick(store, async () => undefined);
  });
});

describe("a read of the whole log (A8)", () => {
  const add = (kind: string, n: unknown): void => void store.prepare("INSERT INTO events (kind, actor, payload_json) VALUES (?, 'kernel', ?)").run(kind, JSON.stringify({ n }));
  let steps = 0;
  const sum = (): number[] => foldEvents(store, "t", ["a", "b"], () => [] as number[], (s, e) => (steps++, s.push((JSON.parse(e.payload_json) as { n: number }).n)));

  it("reads each event once, and only its kinds", () => {
    steps = 0;
    add("a", 1);
    add("c", 9);
    expect(sum()).toEqual([1]);
    add("b", 2);
    expect(sum()).toEqual([1, 2]);
    expect(sum()).toEqual([1, 2]);
    expect(steps).toBe(2);
  });

  it("keeps nothing it read inside a transaction that is rolled back", () => {
    add("a", 1);
    sum();
    expect(() =>
      store.transaction(() => {
        add("a", 5);
        expect(sum()).toEqual([1, 5]);
        throw new Error("undo");
      }),
    ).toThrow("undo");
    add("b", 6);
    expect(sum()).toEqual([1, 6]);
  });
});
