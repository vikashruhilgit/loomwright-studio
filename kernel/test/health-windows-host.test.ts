// System health on Windows: the kernel runs in a Linux that sees only the memory it was lent, and the host at the end of
// the pipe says the whole computer's figures, its power and its sleep (`docs/architecture/host.md`).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useHost } from "../src/host/current.js";
import { READING_FRESH_MS, openHostPipe } from "../src/host/pipe.js";
import type { Host } from "../src/host/types.js";
import { resolveAction } from "../src/health/disk/clean.js";
import { scanCaches, scanDownloads } from "../src/health/disk/caches.js";
import type { DiskFs } from "../src/health/disk/fs.js";
import { machineSampleOf, readHealth } from "../src/health/index.js";
import type { HealthDeps } from "../src/health/index.js";
import { macStateLine } from "../src/health/mac-state.js";
import { parseLsofCwd } from "../src/health/parse.js";
import { lsofPath } from "../src/health/sample.js";
import { asleepMsBetween, detectSystemWake, wakeUnread } from "../src/loop/system-wake.js";
import { Store } from "../src/store/index.js";
import { standInHost } from "./host-stand-in.js";

const T0 = Date.UTC(2026, 11, 28, 9, 0, 0);
const POWER = { type: "power", lid_closed: false, plugged_in: false, battery_percent: 41, charging: false, minutes_left: 95, asleep_ms: 1_000, slept_at: null, woke_at: null };
const PC = { type: "computer", cpu_percent: 22.5, memory_total_mb: 16_384, memory_free_mb: 5_000, memory_low: false, disks: [{ name: "C:", free_mb: 90_000, total_mb: 475_000 }] };

let before: Host | undefined;
let host: Host;
let now: number;
let logged: string[];
let tell: (m: unknown) => Promise<void>;
beforeEach(async () => {
  now = T0;
  logged = [];
  const input = new PassThrough();
  const pipe = openHostPipe({ input, output: new PassThrough(), log: (l) => logged.push(l), now: () => now });
  tell = async (m) => {
    input.write(`${JSON.stringify(m)}\n`);
    await new Promise((done) => setImmediate(done));
  };
  void tell({ type: "keys", keys: {} });
  host = await pipe.host;
  before = useHost(host);
});
afterEach(() => void useHost(before));

/** The Linux the kernel runs in: 8 GB of the PC's 16. */
function linux(): HealthDeps {
  return {
    ...host.machine,
    exec: async () => ({ ok: false, stdout: "", message: "no program in this test" }),
    os: { platform: "linux", loadavg: () => [1, 1, 1], cpus: () => 4, totalmem: () => 8_192 * 1024 ** 2, freemem: () => 2_000 * 1024 ** 2, homedir: "/home/studio", tmpdir: "/tmp" },
    readText: () => undefined,
    fileExists: () => false,
    now: () => new Date(now),
    get computer() {
      return host.machine.computer;
    },
  };
}
const CONTEXT = { checkouts: [], sessions: [], loomwright: { status: "absent", message: "none" } } as const;

describe("the whole PC beside Studio's Linux", () => {
  it("a PC with 16 GB and a Linux with 8 GB: both are there, each under its own name", async () => {
    await tell(PC);
    const r = await readHealth(CONTEXT, linux());
    expect(r.memory.total_mb).toBe(8_192);
    expect(r.computer).toEqual({ at: new Date(T0).toISOString(), cpu_percent: 22.5, memory_total_mb: 16_384, memory_free_mb: 5_000, memory_low: false, disks: PC.disks });
  });

  it("figures that never came, or are old, are not known; and never the Linux's own", async () => {
    expect((await readHealth(CONTEXT, linux())).computer).toBeNull();
    await tell(PC);
    now += READING_FRESH_MS;
    expect((await readHealth(CONTEXT, linux())).computer).toBeNull();
  });

  // A new WSL2 disk of 1 TB: 12 GB used, and about 50 GB that Linux keeps back, which total less free would call used.
  const DF = "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sdd 1055762868 12582912 989476484 2% /\n";
  const withDf = (stdout: string): HealthDeps => ({ ...linux(), exec: async (file) => (file === "/bin/df" ? { ok: true, stdout, message: "" } : { ok: false, stdout: "", message: "none" }) });

  it("a disk says what is used by df's own count, never total less free", async () => {
    const r = await readHealth(CONTEXT, withDf(DF));
    expect(r.disks).toEqual([{ mount: "/", holds: ["home"], free_mb: 966_286, total_mb: 1_031_018, used_mb: 12_288 }]);
  });

  it("also when Loomwright gives the other figures; and a df that can't be read or lacks the column leaves it out", async () => {
    const lw = { ...CONTEXT, loomwright: { status: "ok", install_path: "/lw", version: "19.3.0" } } as const;
    const given = JSON.stringify({ schema_version: 1, cpus: 4, load: { load1: 1, load5: 1, load15: 1 }, memory: { pressure: "ok", total_mb: 8192 }, disks: [{ mount: "/", total_mb: 1_031_018, free_mb: 966_286, used_pct: 2, paths: ["/home/studio"] }], admission: null, warnings: [], processes: { state: "ok", note: null }, top: { by_cpu: [], by_rss: [] } });
    const read = async (df: string) => {
      const d = withDf(df);
      const r = await readHealth(lw, { ...d, fileExists: (p) => p.endsWith("machine-health.sh"), exec: async (file, args, o) => (args.some((a) => a.endsWith("machine-health.sh")) ? { ok: true, stdout: given, message: "" } : d.exec(file, args, o)) });
      expect([r.source, r.fallback_reason]).toEqual(["loomwright", null]);
      return r.disks[0];
    };
    expect(await read(DF)).toMatchObject({ free_mb: 966_286, used_mb: 12_288 });
    for (const df of ["", "Filesystem 1024-blocks Available Capacity Mounted on\n/dev/sdd 1055762868 989476484 2% /\n", "/dev/sdd 1055762868 - 989476484 2% /\n", DF.replace("% /", "% /other")]) expect(await read(df)).not.toHaveProperty("used_mb");
  });

  it("on the Mac the reading has no such field: what it reads is the whole computer", async () => {
    const mac = standInHost();
    useHost(mac);
    expect(await readHealth(CONTEXT, mac.machine)).not.toHaveProperty("computer");
  });

  it("Windows' own word that memory is short is the pressure a hold rule sees; no word is no pressure", async () => {
    const pressure = async () => machineSampleOf(await readHealth(CONTEXT, linux()))?.mem_pressure;
    expect(await pressure()).toBeNull();
    await tell(PC);
    expect(await pressure()).toBe("normal");
    await tell({ ...PC, memory_low: true });
    expect(await pressure()).toBe("busy");
  });

  it("a message of the wrong shape is dropped, named without its content, and the last good one stands", async () => {
    await tell(PC);
    await tell(POWER);
    const wrong: Record<string, unknown>[] = [
      { ...PC, memory_total_mb: -1 },
      { ...PC, cpu_percent: 140 },
      { ...PC, disks: [{ name: "C:\nsecret", free_mb: 1, total_mb: 2 }] },
      { ...PC, disks: undefined },
      { ...PC, memory_low: undefined },
      { ...POWER, battery_percent: "secret" },
      { ...POWER, slept_at: "yesterday" },
      { ...POWER, charging: null },
    ];
    for (const m of wrong) await tell(m);
    expect(logged).toEqual(wrong.map((m) => `host pipe: dropped a "${String(m.type)}" message of the wrong shape`));
    expect(host.machine.computer?.()?.cpu_percent).toBe(22.5);
    expect(host.power.now()?.battery_percent).toBe(41);
  });

  it("a folder Linux may not read is no folder", () => {
    expect([...parseLsofCwd("p6\nfcwd\nn/proc/6/cwd (readlink: Permission denied)\np320\nfcwd\nn/tmp\n")]).toEqual([[320, "/tmp"]]);
  });

  it("lsof is found where Ubuntu has it, and where the Mac has it", () => {
    expect(lsofPath((p) => p === "/usr/bin/lsof")).toBe("/usr/bin/lsof");
    expect(lsofPath((p) => p === "/usr/sbin/lsof")).toBe("/usr/sbin/lsof");
  });
});

describe("the PC's power", () => {
  it("is not known before the host says it, and again when what it said is old", async () => {
    expect([host.power.now(), await host.power.battery(), host.power.asleepSinceBoot(), host.power.lastSleep(), host.power.awaited?.()]).toEqual([undefined, undefined, undefined, undefined, false]);
    await tell(POWER);
    expect(await host.power.battery()).toEqual({ lid_closed: false, plugged_in: false, battery_percent: 41, capabilities: null, minutes_left: 95, charging: false });
    now += READING_FRESH_MS;
    expect([host.power.now(), await host.power.battery(), host.power.asleepSinceBoot(), host.power.awaited?.()]).toEqual([undefined, undefined, undefined, true]);
  });
});

describe("the PC's sleep", () => {
  let dir: string;
  let store: Store;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "studio-pc-sleep-"));
    store = new Store({ dataDir: dir });
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const HOUR = 3_600_000;
  const tick = (ms: number) => {
    now += ms;
    return detectSystemWake(store, new Date(now));
  };

  it("waits a moment for the host's word after the wake, and then records how long it slept", async () => {
    // The first look comes before the host's first message, as at the start.
    expect(tick(0)).toBeUndefined();
    await tell(POWER);
    tick(1_000);
    const asleepAt = new Date(now).toISOString();
    expect(tick(HOUR)).toBeUndefined();
    expect(wakeUnread(store)).toBe(true);
    await tell({ ...POWER, asleep_ms: 1_000 + HOUR - 5_000, slept_at: asleepAt, woke_at: new Date(now).toISOString() });
    expect(tick(1_000)).toMatchObject({ kind: "sleep", asleep_ms: HOUR - 5_000, from: asleepAt });
    expect(wakeUnread(store)).toBe(false);
    expect(asleepMsBetween(store, T0, now)).toBe(HOUR - 5_000);
  });

  it("a kernel that only stood still is a pause, by the same word", async () => {
    await tell(POWER);
    tick(0);
    tick(HOUR);
    await tell(POWER);
    expect(tick(1_000)).toMatchObject({ kind: "pause", asleep_ms: 0 });
  });

  it("a host that stays silent holds nothing for long", async () => {
    await tell(POWER);
    tick(0);
    tick(HOUR);
    for (let i = 0; i < 19; i += 1) expect(tick(1_000)).toBeUndefined();
    expect(tick(1_000)).toMatchObject({ kind: "pause" });
    expect(wakeUnread(store)).toBe(false);
  });

  it("the Manager's line names the PC and says what is not known", async () => {
    await tell(POWER);
    const line = macStateLine(store, new Date(now));
    expect(line).toContain("Studio could not read whether this PC is fully awake.");
    expect(line).toContain("The lid is open and it is on battery at 41%.");
    expect(line).not.toMatch(/\bMac\b/);
  });
});

describe("the disk page in Studio's Linux", () => {
  const HOME = "/home/studio";
  const folders = new Set([`${HOME}/.npm/_cacache`, `${HOME}/.cache/pip`, `${HOME}/Library/Caches/pip`, "/tmp", "/usr/bin/npm"]);
  const fs: DiskFs = {
    isDir: (p) => folders.has(p) && !p.startsWith("/usr"),
    lstat: (p) => (folders.has(p) ? { isDir: !p.startsWith("/usr"), isSymlink: false, size: 1, mtimeMs: T0 } : null),
    listDir: () => ["film.mp4"],
    realpath: (p) => (folders.has(p) ? p : null),
    rename: () => {
      throw new Error("nothing is moved in this test");
    },
  };
  const deps = { exec: async () => ({ ok: true, stdout: "2048\tx\n", message: "" }), fs, home: HOME, tmpdir: "/tmp", toolDirs: ["/usr/bin"], now: () => new Date(T0) };

  it("finds the caches where Linux has them, and never speaks of the Mac", async () => {
    const s = await scanCaches(deps);
    expect(s.rows.map((r) => r.path).sort()).toEqual([`${HOME}/.cache/pip`, `${HOME}/.npm/_cacache`, "/tmp"]);
    expect(JSON.stringify(s)).not.toMatch(/macOS|Trash|Finder|Library/);
  });

  it("says that downloads are in Windows, and moves none", async () => {
    const s = await scanDownloads(deps);
    expect(s).toMatchObject({ state: "unavailable", rows: [], actions: [], note: expect.stringContaining("Your downloads are in Windows") as string });
    const ctx = { ...deps, docker: null, protectedRoots: [], trash: `${HOME}/.Trash`, downloads: `${HOME}/Downloads` };
    expect(await resolveAction("downloads.trash:film.mp4", ctx)).toMatchObject({ ok: false, error: "not_offered" });
    expect(await resolveAction("cache.derived-data", ctx)).toMatchObject({ ok: false, error: "not_offered" });
  });
});
