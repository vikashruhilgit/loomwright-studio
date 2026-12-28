// D142: the kernel's main loop held the event loop for seconds at about 105k
// events, because its per-tick reads of `events` by kind had no index leading
// with `kind` and so walked the whole table; the app's requests then timed out.
// These tests pin the bound (every per-tick read by kind is an index search,
// never a table scan, whatever the table holds) and the lag guard that names
// the next stall.
import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { engageKillSwitch, killSwitchState, releaseKillSwitch } from "../src/api/kill-switch.js";
import { EventLoop } from "../src/loop/loop.js";
import { LOOP_LAG_THRESHOLD_MS, loopLagLine, startLoopLagWatch } from "../src/loop/loop-lag.js";
import type { LagHistogram } from "../src/loop/loop-lag.js";
import { Store } from "../src/store/index.js";
import { migrations } from "../src/store/migrations/index.js";
import { eventsByKindIndex } from "../src/store/migrations/042_events_by_kind_index.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

let env: LoopEnv;
beforeEach(() => {
  env = loopEnv();
});
afterEach(() => env.cleanup());

/** `sql`'s query plan with `args` bound, one detail line per step. */
function plan(store: Store, sql: string, args: readonly unknown[]): string[] {
  return store
    .prepare<unknown[], { detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...args)
    .map((r) => r.detail);
}

/** A plan reads `events` (as `as`, its name or alias in the query) through the kind index and never scans it. */
function expectKindIndexSearch(detail: string[], as = "events"): void {
  const onEvents = detail.filter((d) => new RegExp(`^(SCAN|SEARCH) ${as}\\b`).test(d));
  expect(onEvents.length).toBeGreaterThan(0);
  for (const d of onEvents) expect(d).toMatch(new RegExp(`^SEARCH ${as} USING (COVERING )?INDEX events_by_kind_id \\(kind=`));
}

/** Many rows of the kinds that dominate the owner's log (D142's live db: queue and poll bookkeeping), none of the read kinds. */
function seedNoise(store: Store, n: number): void {
  const insert = store.prepare("INSERT INTO events (kind, actor, payload_json) VALUES (?, 'kernel', ?)");
  const kinds = ["event_enqueued", "event_done", "poll_item_queued", "poll_item_skipped", "session_output_appended"];
  store.transaction(() => {
    for (let i = 0; i < n; i++) insert.run(kinds[i % kinds.length], JSON.stringify({ approval_id: i, trigger_id: i }));
  });
}

describe("D142: migration 42 indexes events by kind", () => {
  it("adds events_by_kind_id on (kind, id), and leaves the append-only guard in force", () => {
    expect([eventsByKindIndex.version, eventsByKindIndex.name]).toEqual([42, "events_by_kind_index"]);
    const cols = env.store.prepare<[], { name: string }>("SELECT name FROM pragma_index_info('events_by_kind_id') ORDER BY seqno").all();
    expect(cols.map((c) => c.name)).toEqual(["kind", "id"]);
    expect(migrations.at(-17)).toBe(eventsByKindIndex);
    seedNoise(env.store, 1);
    expect(() => env.store.prepare("DELETE FROM events").run()).toThrow(/append-only/);
  });

  it("upgrades a v41 store holding events without touching a row, and re-runs as a no-op", () => {
    const dataDir = env.dataDir;
    env.store.close();
    rmSync(dataDir, { recursive: true, force: true });
    const v41 = new Store({ dataDir, migrations: migrations.slice(0, 41) });
    seedNoise(v41, 50);
    const ROWS = "SELECT id, at, kind, actor, session_id, task_id, payload_json FROM events ORDER BY id";
    const before = v41.prepare(ROWS).all();
    expect(v41.prepare("SELECT count(*) FROM sqlite_master WHERE name = 'events_by_kind_id'").pluck().get()).toBe(0);
    v41.close();
    const store = env.restart();
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([58, "browser_task_choices"]);
    expect(store.prepare(ROWS).all()).toEqual(before);
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE name = 'events_by_kind_id'").pluck().get()).toBe(1);
    store.prepare("DELETE FROM schema_migrations WHERE version >= 42").run();
    const rerun = env.restart();
    expect(rerun.appliedMigrations().map((m) => m.version).at(-1)).toBe(58);
    expect(rerun.prepare(ROWS).all()).toEqual(before);
  });
});

describe("D142: per-tick reads of events by kind are index searches, never table scans", () => {
  it("every read killSwitchState makes (27 callers, every tick) searches the kind index", () => {
    seedNoise(env.store, 2_000);
    engageKillSwitch(env.store, "2026-10-02T10:00:00.000Z");
    releaseKillSwitch(env.store, "2026-10-02T10:01:00.000Z");
    engageKillSwitch(env.store, "2026-10-02T10:02:00.000Z");
    const captured: { sql: string; args: unknown[] }[] = [];
    const store = env.store;
    const realPrepare = store.prepare.bind(store);
    const spy = new Proxy(store, {
      get(target, key) {
        if (key !== "prepare") return Reflect.get(target, key, target) as unknown;
        return (sql: string) => {
          const st = realPrepare(sql);
          const wrap = (s: typeof st): typeof st =>
            new Proxy(s, {
              get(t, k) {
                const v = Reflect.get(t, k, t) as unknown;
                if (typeof v !== "function") return v;
                if (k === "get" || k === "all") return (...args: unknown[]) => (captured.push({ sql, args }), (v as (...a: unknown[]) => unknown).apply(t, args));
                if (k === "pluck") return (...args: unknown[]) => ((v as (...a: unknown[]) => unknown).apply(t, args), wrap(t));
                return (v as (...a: unknown[]) => unknown).bind(t);
              },
            });
          return wrap(st);
        };
      },
    });
    expect(killSwitchState(spy)).toEqual({ engaged: true, since: "2026-10-02T10:02:00.000Z" });
    expect(captured.length).toBe(3);
    for (const { sql, args } of captured) expectKindIndexSearch(plan(store, sql, args));
  });

  // The shapes of the reads the profile of the owner's copied db found slowest (lane-card.ts `priorDelivery`, the brain's
  // recent tool denials, a trigger's latest state, an agent's newest `agent_created`): each is now a search of its kind.
  const shapes: readonly [string, string, readonly unknown[], string?][] = [
    [
      "a card's latest delivery record",
      "SELECT id, payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ? ORDER BY id DESC LIMIT 1",
      ["lane_card_delivery", 7],
    ],
    ["the latest of two kinds", "SELECT id, at, kind FROM events WHERE kind IN (?, ?) ORDER BY id DESC LIMIT 1", ["kill_switch_engaged", "kill_switch_released"]],
    [
      "a trigger's latest state",
      "SELECT kind, payload_json FROM events WHERE kind IN ('trigger_registered', 'trigger_fired', 'trigger_missed', 'trigger_toggled', 'trigger_updated') AND json_valid(payload_json) AND json_extract(payload_json, '$.trigger_id') = ? ORDER BY id DESC LIMIT 1",
      [3],
    ],
    ["an agent's newest creation", "SELECT max(id) FROM events WHERE kind = 'agent_created' AND json_extract(payload_json, '$.id') = ?", ["wright"]],
    [
      "an agent's recent tool denials",
      "SELECT COUNT(*) FROM events e JOIN sessions s ON s.id = e.session_id WHERE e.kind = 'tool_decision' AND s.agent = ? AND e.at >= ? AND json_valid(e.payload_json) AND json_extract(e.payload_json, '$.decision') = 'deny'",
      ["wright", "2026-10-01T00:00:00.000Z"],
      "e",
    ],
  ];
  for (const [what, sql, args, as] of shapes) {
    it(`${what}: searches events_by_kind_id however many other events there are`, () => {
      expectKindIndexSearch(plan(env.store, sql, args), as);
      seedNoise(env.store, 5_000);
      env.store.prepare("ANALYZE").run();
      expectKindIndexSearch(plan(env.store, sql, args), as);
    });
  }
});

describe("D142: the loop-lag guard names the next stall", () => {
  it("reports a window only past the threshold, naming the slowest loop step", () => {
    expect(loopLagLine(LOOP_LAG_THRESHOLD_MS, 20, LOOP_LAG_THRESHOLD_MS, 10_000)).toBeUndefined();
    expect(loopLagLine(1_640, 900, 500, 10_000, { tickMs: 1_630.2, step: { name: "due work loomwright", ms: 1_612.4 } })).toBe(
      "kernel event loop held up to 1640 ms (p99 900 ms) in the last 10 s; slowest loop tick 1630 ms; slowest loop step due work loomwright (1612 ms) (wall times)",
    );
    expect(loopLagLine(800, 30, 500, 10_000)).toBe(
      "kernel event loop held up to 800 ms (p99 30 ms) in the last 10 s; no loop tick ended; no loop step was timed (wall times)",
    );
  });

  it("D145: names a hold the kernel spent computing without the waiting note, and one it spent waiting with it", () => {
    expect(loopLagLine(900, 800, 500, 10_000, { tickMs: 880 }, 1_400)).toBe(
      "kernel event loop held up to 900 ms (p99 800 ms) in the last 10 s; slowest loop tick 880 ms; no loop step was timed (wall times); kernel CPU 1400 ms of the 10 s",
    );
    expect(loopLagLine(19_462, 19_462, 500, 10_000, { tickMs: 19_444 }, 310)).toContain("kernel CPU 310 ms of the 10 s (under half the hold: the kernel was waiting, not computing");
  });

  it("reads and resets its histogram every window, logs only a stalled one, and stops cleanly", () => {
    let maxNs = 0;
    const calls: string[] = [];
    const histogram: LagHistogram = {
      get max() {
        return maxNs;
      },
      percentile: () => 25e6,
      enable: () => calls.push("enable"),
      disable: () => calls.push("disable"),
      reset: () => {
        calls.push("reset");
        maxNs = 0;
      },
    };
    let tick: (() => void) | undefined;
    const lines: string[] = [];
    let timingReads = 0;
    let cpu = 0;
    const stop = startLoopLagWatch(
      { timings: () => (timingReads++, { tickMs: 1_300, step: { name: "event message", ms: 1_234 } }), thresholdMs: 500, windowMs: 10_000 },
      { histogram, log: (l) => lines.push(l), every: (fn) => ((tick = fn), () => calls.push("cancel")), cpuMicros: () => (cpu += 300_000) },
    );
    tick?.();
    expect(lines).toEqual([]);
    maxNs = 2_000e6;
    tick?.();
    expect(lines).toEqual([
      "kernel event loop held up to 2000 ms (p99 25 ms) in the last 10 s; slowest loop tick 1300 ms; slowest loop step event message (1234 ms) (wall times); kernel CPU 300 ms of the 10 s (under half the hold: the kernel was waiting, not computing: starved of CPU by a loaded machine, or blocked in a synchronous wait such as a child process)",
    ]);
    expect(timingReads).toBe(2);
    stop();
    expect(calls).toEqual(["enable", "reset", "reset", "cancel", "disable"]);
  });

  it("D241: says the first hold at once, then at most one line per period: the worst of it, and how many there were", () => {
    let maxNs = 0;
    const histogram: LagHistogram = { get max() { return maxNs; }, percentile: () => 25e6, enable: () => undefined, disable: () => undefined, reset: () => undefined };
    let tick: (() => void) | undefined;
    const lines: string[] = [];
    const stop = startLoopLagWatch(
      { timings: () => ({}), thresholdMs: 500, windowMs: 10_000, logEveryMs: 60_000 },
      { histogram, log: (l) => lines.push(l), every: (fn) => ((tick = fn), () => undefined) },
    );
    const windows = (...ms: readonly number[]): void => {
      for (const m of ms) {
        maxNs = m * 1e6;
        tick?.();
      }
    };
    windows(700);
    expect(lines).toHaveLength(1);
    windows(800, 2_500, 900, 100, 100);
    expect(lines).toHaveLength(1);
    windows(100);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/held up to 2500 ms .*; the worst of 3 such windows since the last line$/);
    // Quiet for longer than the period: the next hold is said at once again, on its own.
    windows(100, 100, 100, 100, 100, 100, 100, 600);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toMatch(/held up to 600 ms/);
    expect(lines[2]).not.toContain("the worst of");
    // One held back when the kernel stops is said then.
    windows(900);
    stop();
    expect(lines).toHaveLength(4);
  });

  it("the main loop times each tick, due-work run and event, and takeTimings names the slowest once", async () => {
    const busy = (ms: number): void => {
      const end = performance.now() + ms;
      while (performance.now() < end);
    };
    const loop = new EventLoop(
      { store: env.store, handlers: {}, dueWork: [{ owner: "quick", run: () => undefined }, { owner: "slow", run: () => busy(40) }] },
      { now: env.now },
    );
    expect(loop.takeTimings()).toEqual({});
    await loop.tick();
    const t = loop.takeTimings();
    expect(t.step?.name).toBe("due work slow");
    expect(t.step?.ms).toBeGreaterThanOrEqual(40);
    expect(t.tickMs).toBeGreaterThanOrEqual(t.step?.ms ?? Infinity);
    expect(loop.takeTimings()).toEqual({});
  });
});
