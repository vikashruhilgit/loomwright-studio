// Which process looks stuck (`../src/health/stuck.ts`, D227 part 4, D303). Each of the three conditions alone is not
// enough, and nothing the kernel failed to see may make a process look stuck. Every tool is faked.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isHealthActionWrite, makeHealthPart } from "../src/console/health.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { STUCK_LISTED_MAX, planGroups } from "../src/health/groups.js";
import type { StuckReading } from "../src/health/groups.js";
import type { HealthDeps, LiveStudioSession } from "../src/health/index.js";
import { HealthSampler, commandHash } from "../src/health/index.js";
import { parseCpuTime, parsePs } from "../src/health/parse.js";
import type { PsRow } from "../src/health/parse.js";
import { BusyWatch, GAP_MAX_MS, SLICE_MS, STUCK_FILE, readStuckSetting } from "../src/health/stuck.js";
import { Store } from "../src/store/store.js";

const T0 = Date.UTC(2026, 11, 30, 12, 0, 0);
const MIN = 60_000;
const SELF = 900;
const VITEST = "node /Users/o/shop/node_modules/.bin/vitest run --token SECRET";

/** What started it has ended: launchd's now, and its group's leader (4000) is gone. */
const orphan = (over: Partial<PsRow> = {}): PsRow => ({ pid: 4001, ppid: 1, pgid: 4000, cpu_pct: 99, rss_kb: 1024, startedAtMs: T0 - 60 * MIN, args: VITEST, ...over });

/** A machine whose clock, sleep and processes a test moves by hand. `cores`: how busy each process is as time passes. */
class Machine {
  now = T0;
  asleep: number | undefined = 0;
  readonly watch: BusyWatch;
  readonly procs: { row: PsRow; cpu: number; cores: number }[] = [];
  constructor(watch = new BusyWatch()) {
    this.watch = watch;
  }
  add(row: PsRow, cores: number, cpu = 100): { row: PsRow; cpu: number; cores: number } {
    const p = { row, cpu, cores };
    this.procs.push(p);
    return p;
  }
  pass(ms: number): void {
    this.now += ms;
    for (const p of this.procs) p.cpu += (ms / 1000) * p.cores;
  }
  sleep(ms: number): void {
    this.now += ms;
    if (this.asleep !== undefined) this.asleep += ms;
  }
  table(): PsRow[] {
    return this.procs.map((p) => ({ ...p.row, cpu_s: p.cpu }));
  }
  read(): void {
    this.watch.observe(this.table(), this.now, this.now + 20, () => this.asleep);
  }
  /** `minutes` with a reading every 15 seconds, as the Dock takes them. */
  run(minutes: number, stepMs = 15_000): void {
    for (let t = 0; t < minutes * MIN; t += stepMs) {
      this.pass(stepMs);
      this.read();
    }
  }
  stuck(after_min = 10, sessions: readonly LiveStudioSession[] = []): StuckReading {
    const plan = planGroups({ table: this.table(), sessions, selfPid: SELF, footprints: null, nowMs: this.now, studio: { selfPid: SELF, dataDir: "/Users/o/.loomwright-studio" }, stuck: { after_min, can_tell: this.watch.canTell, busyFor: (r) => this.watch.busyFor(r, this.now) } });
    return plan.finish(new Map([[4001, "/Users/o/shop"]]), () => null, []).stuck;
  }
  pids(after_min?: number, sessions?: readonly LiveStudioSession[]): number[] {
    return this.stuck(after_min, sessions).processes.map((p) => p.pid);
  }
}

describe("the CPU time ps gives", () => {
  it("reads macOS's minutes and Linux's days, and takes a table without it", () => {
    expect(parseCpuTime("0:00.03")).toBeCloseTo(0.03);
    expect(parseCpuTime("1141:34.96")).toBeCloseTo(68_494.96);
    expect(parseCpuTime("00:01:02")).toBe(62);
    expect(parseCpuTime("2-03:04:05")).toBe(183_845);
    expect(parseCpuTime("-")).toBeUndefined();
    const lstart = "Wed Dec 30 12:00:00 2026";
    expect(parsePs(`1 0 1 0.5 100 1141:34.96 ${lstart} /sbin/launchd\n2 1 2 0.5 100 ${lstart} old table\n3 1 3 0.5 100 - ${lstart} no time`).map((r) => [r.pid, r.cpu_s, r.args])).toEqual([
      [1, 68_494.96, "/sbin/launchd"],
      [2, undefined, "old table"],
      [3, undefined, "no time"],
    ]);
  });
});

describe("a process looks stuck", () => {
  it("only once all three hold, and says what was measured", () => {
    const m = new Machine();
    m.add(orphan(), 1);
    m.read();
    m.run(9);
    expect(m.stuck()).toEqual({ after_min: 10, can_tell: true, count: 0, processes: [] });
    m.run(3);
    const s = m.stuck();
    expect(s.count).toBe(1);
    expect(s.processes[0]).toEqual({ pid: 4001, started_at: "2026-12-30T11:00:00.000Z", name: "node", test: "Vitest", under_another: false, busy_s: 720, cpu_s: 720, from_start: false, folder: "/Users/o/shop", group: "tests:ended", cmd_hash: commandHash(VITEST), kill: { offered: false, why: expect.any(String) } });
    expect(JSON.stringify(s)).not.toContain("SECRET");
  });

  it("not while what started it still runs, or may never have been a program", () => {
    const m = new Machine();
    m.add({ ...orphan(), pid: 4000, pgid: 4000, args: "/bin/zsh" }, 0);
    m.add(orphan(), 1);
    // Started by the system itself, or on its own: it leads its own group.
    m.add(orphan({ pid: 5000, pgid: 5000, args: "/usr/libexec/indexer" }), 4);
    m.read();
    m.run(30);
    expect(m.stuck().count).toBe(0);
  });

  it("not before it has run for the owner's minutes, and its own start counts", () => {
    const m = new Machine();
    m.read();
    m.add(orphan({ pid: 1, pgid: 1, ppid: 0, args: "/sbin/launchd" }), 0);
    m.read();
    m.run(1);
    m.pass(5_000);
    m.add(orphan({ startedAtMs: m.now }), 1, 0);
    m.run(9);
    expect(m.stuck().count).toBe(0);
    m.run(3);
    expect(m.stuck().processes[0]).toMatchObject({ from_start: true });
    expect(m.stuck().processes[0]?.busy_s).toBeGreaterThanOrEqual(600);
  });

  it("not when it was busy only on average: one idle minute starts the count again", () => {
    const m = new Machine();
    const p = m.add(orphan(), 1);
    m.read();
    m.run(9);
    p.cores = 0.1;
    m.run(2);
    p.cores = 8;
    m.run(8);
    expect(m.stuck().count).toBe(0);
    m.run(4);
    expect(m.stuck().count).toBe(1);
  });

  it("at half a core, and not under it, however much ps says it uses right now", () => {
    const m = new Machine();
    m.add(orphan(), 0.52);
    m.add(orphan({ pid: 4002, cpu_pct: 400 }), 0.45, 1_000_000);
    m.read();
    m.run(20);
    expect(m.pids()).toEqual([4001]);
  });

  it("by the owner's minutes", () => {
    const m = new Machine();
    m.add(orphan(), 1);
    m.read();
    m.run(20);
    expect(m.pids(5)).toEqual([4001]);
    expect(m.pids(30)).toEqual([]);
  });

  it("no longer once it goes idle, before the next minute is over", () => {
    const m = new Machine();
    const p = m.add(orphan(), 1);
    m.read();
    m.run(12);
    expect(m.stuck().count).toBe(1);
    p.cores = 0;
    m.run(0.5);
    expect(m.stuck().count).toBe(0);
  });

  it("also a worker whose own starter still runs when what started that one has ended, and says so", () => {
    const m = new Machine();
    m.add(orphan(), 0);
    m.add(orphan({ pid: 4002, ppid: 4001, args: "node (vitest 1)" }), 1);
    m.read();
    m.run(12);
    expect(m.stuck().processes).toMatchObject([{ pid: 4002, under_another: true, test: "Vitest" }]);
  });

  it("never Studio itself or a live session of its own", () => {
    const m = new Machine();
    m.add(orphan({ pid: SELF, pgid: 4000, args: "node daemon.js" }), 1);
    m.add(orphan({ pid: 901, ppid: SELF, pgid: 4000, args: "bash machine-health.sh" }), 1);
    m.add(orphan({ pid: 902, args: "/opt/node /Users/o/.loomwright-studio/app/1.2.3/dist/daemon.js" }), 1);
    m.add(orphan({ pid: 903, args: "/Applications/Loomwright Studio.app/Contents/Frameworks/Loomwright Studio Helper (Renderer).app/Contents/MacOS/Loomwright Studio Helper (Renderer) --type=renderer" }), 1);
    m.add(orphan({ pid: 904, pgid: 7000, args: "node build.js" }), 1);
    m.add(orphan({ pid: 905, args: "/Users/o/.local/bin/claude -p" }), 1);
    m.add(orphan({ pid: 906, ppid: 905, args: VITEST }), 1);
    m.read();
    m.run(30);
    expect(m.pids(10, [{ session_id: 7, agent: "wright", pgid: 7000 }])).toEqual([]);
    // The same process once that session is over.
    expect(m.pids(10)).toEqual([904]);
  });
});

describe("what the kernel did not see never makes a process look stuck", () => {
  it("a first reading, as after a kernel restart, whatever the process used before", () => {
    const m = new Machine();
    m.add(orphan(), 1, 3_500);
    m.read();
    expect(m.stuck().count).toBe(0);
    m.run(12);
    expect(m.stuck().count).toBe(1);
    const again = new Machine(new BusyWatch());
    again.now = m.now;
    again.procs.push(...m.procs);
    again.read();
    again.run(9);
    expect(again.stuck().count).toBe(0);
  });

  it("a gap without readings starts the count again, even when the CPU time shows it was busy", () => {
    const m = new Machine();
    m.add(orphan(), 1);
    m.read();
    m.run(9);
    m.pass(GAP_MAX_MS + SLICE_MS);
    expect(m.stuck().count).toBe(0);
    m.read();
    m.run(9);
    expect(m.stuck().count).toBe(0);
  });

  it("a slower pace of readings, inside that gap, still counts", () => {
    const m = new Machine();
    m.add(orphan(), 1);
    m.read();
    m.run(14, 2 * MIN);
    expect(m.stuck().count).toBe(1);
  });

  it("a sleep, even a short one that a process on many cores would hide", () => {
    const m = new Machine();
    m.add(orphan(), 8);
    m.read();
    m.run(9);
    m.sleep(MIN);
    m.run(5);
    expect(m.stuck().count).toBe(0);
    m.run(7);
    expect(m.stuck().count).toBe(1);
  });

  it("a sleep that can't be read: nothing is called stuck, and the reading says it can't tell", () => {
    const m = new Machine();
    m.asleep = undefined;
    m.add(orphan(), 1);
    m.read();
    m.run(30);
    expect(m.stuck()).toEqual({ after_min: 10, can_tell: false, count: 0, processes: [] });
  });

  it("a table without CPU times: the same", () => {
    const watch = new BusyWatch();
    for (let i = 0; i < 20; i += 1) watch.observe([orphan()], T0 + i * MIN, T0 + i * MIN, () => 0);
    expect(watch.canTell).toBe(false);
    expect(watch.busyFor(orphan(), T0 + 20 * MIN)).toBeNull();
  });

  it("one reading without the process, or with no figure for it", () => {
    for (const lost of [(t: PsRow[]) => t.slice(0, 0).concat({ ...orphan({ pid: 9 }), cpu_s: 1 }), (t: PsRow[]) => t.map(({ cpu_s: _, ...r }): PsRow => r)]) {
      const m = new Machine();
      m.add(orphan(), 1);
      m.read();
      m.run(9);
      m.pass(SLICE_MS);
      m.watch.observe(lost(m.table()), m.now, m.now, () => m.asleep);
      m.run(5);
      expect(m.stuck().count).toBe(0);
    }
  });

  it("an empty table is no reading at all", () => {
    const m = new Machine();
    m.add(orphan(), 1);
    m.read();
    m.run(9);
    m.watch.observe([], m.now + SLICE_MS, m.now + SLICE_MS, () => 0);
    m.run(3);
    expect(m.stuck().count).toBe(1);
  });

  it("a clock set back or forward", () => {
    for (const jump of [-30 * MIN, 30 * MIN]) {
      const m = new Machine();
      m.add(orphan(), 1);
      m.read();
      m.run(6);
      m.now += jump;
      m.run(6);
      expect(m.stuck().count).toBe(0);
    }
  });

  it("and two readers at once lose nothing: the read that began first may land last", () => {
    const m = new Machine();
    m.add(orphan(), 1);
    m.read();
    for (let i = 0; i < 12; i += 1) {
      m.pass(SLICE_MS);
      m.read();
      m.watch.observe(m.table(), m.now - 10, m.now + 30, () => m.asleep);
    }
    expect(m.stuck().count).toBe(1);
  });

  it("a slow ps is held to the longest time it can have covered", () => {
    const watch = new BusyWatch();
    // 25 s of CPU in a minute between the two starts, and the second read took 20 s more.
    const at = (i: number, slow: number) => watch.observe([{ ...orphan(), cpu_s: i * 32 }], T0 + i * MIN, T0 + i * MIN + slow, () => 0);
    for (let i = 0; i < 15; i += 1) at(i, 20_000);
    expect(watch.busyFor({ ...orphan(), cpu_s: 14 * 32 }, T0 + 14 * MIN + 20_000)).toBeNull();
  });
});

describe("a reused process id", () => {
  it("does not inherit the earlier process's time, even with more CPU time on it", () => {
    const m = new Machine();
    const first = m.add(orphan(), 1);
    m.read();
    m.run(12);
    expect(m.stuck().count).toBe(1);
    m.procs.splice(m.procs.indexOf(first), 1);
    m.add(orphan({ startedAtMs: m.now }), 4, 0);
    // Before the next minute's comparison, and after it.
    expect(m.stuck().count).toBe(0);
    m.run(4);
    expect(m.stuck(5).count).toBe(0);
    // Its own time does count, from its own start.
    m.run(2);
    expect(m.stuck(5).processes).toMatchObject([{ from_start: true }]);
  });
});

describe("the process a record belongs to", () => {
  // The old process was busy for 11 minutes; another start time under the same pid is another process, however much CPU time it shows.
  const watched = (): BusyWatch => {
    const watch = new BusyWatch();
    for (let i = 0; i <= 11; i += 1) watch.observe([{ ...orphan(), cpu_s: 100 + i * 60 }], T0 + i * MIN, T0 + i * MIN, () => 0);
    return watch;
  };
  const later = { ...orphan({ startedAtMs: T0 + 11 * MIN + 5_000 }), cpu_s: 5_000 };

  it("is told by its start, before the next comparison and at it", () => {
    const watch = watched();
    expect(watch.busyFor({ ...orphan(), cpu_s: 790 }, T0 + 11.5 * MIN)).toMatchObject({ busy_s: 660, cpu_s: 660 });
    expect(watch.busyFor(later, T0 + 11.5 * MIN)).toBeNull();
    watch.observe([later], T0 + 12 * MIN, T0 + 12 * MIN, () => 0);
    expect(watch.busyFor(later, T0 + 12 * MIN)).toMatchObject({ busy_s: 55, from_start: true });
  });

  it("allows for a start that Linux works out a second differently", () => {
    expect(watched().busyFor({ ...orphan({ startedAtMs: T0 - 60 * MIN + 1_000 }), cpu_s: 790 }, T0 + 11.5 * MIN)).toMatchObject({ busy_s: 660 });
  });

  it("missing from one reading, an old process is not taken for one that was busy since its start", () => {
    const watch = watched();
    const other = { ...orphan({ pid: 9 }), cpu_s: 1 };
    watch.observe([other], T0 + 12 * MIN, T0 + 12 * MIN, () => 0);
    watch.observe([other, { ...orphan(), cpu_s: 50_000 }], T0 + 13 * MIN, T0 + 13 * MIN, () => 0);
    expect(watch.busyFor({ ...orphan(), cpu_s: 50_000 }, T0 + 13 * MIN)).toBeNull();
  });
});

describe("the readings the kernel already takes", () => {
  const lstart = "Wed Dec 30 11:00:00 2026";
  let dir: string;
  let store: Store;
  let clock: number;
  let calls: string[];
  let cpu: () => string;
  const deps = (): HealthDeps => ({
    exec: async (file) => {
      calls.push(file);
      if (file === "/bin/ps") return { ok: true, stdout: `4001 1 4000 99.0 1024 ${cpu()} ${lstart} ${VITEST}\n`, message: "" };
      if (file.endsWith("lsof")) return { ok: true, stdout: "p4001\nfcwd\nn/Users/o/shop\n", message: "" };
      return { ok: false, stdout: "", message: "none" };
    },
    os: { platform: "darwin", loadavg: () => [1, 1, 1], cpus: () => 12, totalmem: () => 2 ** 34, freemem: () => 2 ** 30, homedir: "/Users/o", tmpdir: "/tmp" },
    readText: () => undefined,
    fileExists: () => false,
    now: () => new Date(clock),
    asleepSinceBoot: () => {
      calls.push("asleep");
      return 0;
    },
    selfPid: SELF,
  });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "studio-stuck-"));
    store = new Store({ dataDir: dir });
    clock = T0;
    calls = [];
    cpu = () => `${Math.floor((clock - T0) / 60_000)}:${String(((clock - T0) / 1000) % 60).padStart(2, "0")}.00`;
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function console() {
    const sampler = new HealthSampler(0, deps(), { clock: () => clock });
    const part = makeHealthPart({ deps: deps(), minIntervalMs: 0, sampler });
    const call = (method: string, path: string, body?: unknown, client = "app") => {
      const route = part.routes.find((r) => r.method === method && r.path === path);
      if (route === undefined) throw new Error(`no ${method} ${path}`);
      return route.handler({ store, params: {}, query: {}, body, now: () => new Date(clock), caller: { client } } as unknown as ContributedRouteRequest);
    };
    return { call };
  }

  it("the Dock's readings alone fill the watch, so an opened page can answer at once, with no reading added", async () => {
    const { call } = console();
    for (let i = 0; i <= 12 * 4; i += 1) {
      await call("GET", "/health/summary");
      await new Promise((r) => setImmediate(r));
      clock += 15_000;
    }
    const readings = calls.filter((c) => c === "/bin/ps").length;
    expect(readings).toBeLessThanOrEqual(12 * 4 + 1);
    // The sleep counter is read once a minute at most, not at each reading.
    expect(calls.filter((c) => c === "asleep").length).toBeLessThanOrEqual(13);
    clock -= 15_000;
    const body = (await call("GET", "/health/groups")).body as { groups: { stuck: StuckReading; groups: { key: string }[] } };
    expect(body.groups.stuck).toMatchObject({ after_min: 10, can_tell: true, count: 1, processes: [{ pid: 4001, folder: "/Users/o/shop" }] });
    expect(JSON.stringify(body)).not.toContain("SECRET");
  });

  it("keeps the owner's minutes, refuses anything else, and never takes them from a session", async () => {
    const { call } = console();
    expect((await call("GET", "/health/stuck")).body).toEqual({ stuck: { after_min: 10, state: "unset" } });
    for (const bad of [null, {}, { after_min: 4 }, { after_min: 241 }, { after_min: 10.5 }, { after_min: "10" }, { after_min: 10, more: 1 }]) expect((await call("PUT", "/health/stuck", bad)).status).toBe(400);
    expect((await call("PUT", "/health/stuck", { after_min: 30 }, "session")).status).toBe(403);
    expect(isHealthActionWrite("PUT", "/health/stuck")).toBe(true);
    expect(isHealthActionWrite("GET", "/health/stuck")).toBe(false);
    expect((await call("GET", "/health/groups")).body).toMatchObject({ groups: { stuck: { after_min: 10 } } });
    expect((await call("PUT", "/health/stuck", { after_min: 30 })).body).toEqual({ stuck: { after_min: 30, state: "set" } });
    expect(JSON.parse(readFileSync(join(dir, STUCK_FILE), "utf8"))).toEqual({ after_min: 30 });
    // The list is read again by the new minutes.
    expect((await call("GET", "/health/groups")).body).toMatchObject({ groups: { stuck: { after_min: 30 } } });
    expect((await call("PUT", "/health/stuck", { after_min: null })).body).toEqual({ stuck: { after_min: 10, state: "unset" } });
    writeFileSync(join(dir, STUCK_FILE), "{");
    expect(readStuckSetting(dir)).toEqual({ after_min: 10, state: "invalid" });
  });
});

describe("the list", () => {
  it("always holds a stuck process's group, and names at most ten with the full count", () => {
    const m = new Machine();
    for (let i = 0; i < 40; i += 1) m.add(orphan({ pid: 6000 + i, ppid: 1, pgid: 6000 + i, args: `/usr/libexec/heavy${i}`, cpu_pct: 90, rss_kb: 1024 * 900 }), 0);
    for (let i = 0; i < STUCK_LISTED_MAX + 3; i += 1) m.add(orphan({ pid: 4100 + i, args: `/opt/tool${i} --key SECRET`, cpu_pct: 0 }), 1);
    m.read();
    m.run(12);
    const s = m.stuck();
    expect([s.count, s.processes.length]).toEqual([13, 10]);
    const plan = planGroups({ table: m.table(), sessions: [], selfPid: SELF, footprints: null, nowMs: m.now, stuck: { after_min: 10, can_tell: true, busyFor: (r) => m.watch.busyFor(r, m.now) } });
    expect(plan.finish(new Map(), () => null, []).groups.filter((g) => g.name.startsWith("tool"))).toHaveLength(13);
  });
});
