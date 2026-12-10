// D70's System health reading (`../src/health/`) and its read-only routes (`../src/console/health.ts`). Every tool is
// faked (`HealthDeps.exec`), so no test reads the machine: the parsers take fixture text, attribution takes a fixture
// process table, and the routes run over a real store with a saved checkout and a live session.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeHealthPart } from "../src/console/health.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { HealthSampler, attributeProcesses, commandHash, healthContextOf, healthWatchSource, machineOwnerOf, machineSampleOf, isHostSessionCommand, isHostSessionProgram, ownerOfCwd, readHealth, summaryOf, topPids } from "../src/health/index.js";
import type { ExecFn, HealthContext, HealthDeps, HealthReading, ProcessReading } from "../src/health/index.js";
import { parseLoomwrightMachine } from "../src/health/loomwright-sample.js";
import { parseDf, parseLsofCwd, parseLstart, parseMeminfo, parsePressureLevel, parsePs, parseSwapUsage } from "../src/health/parse.js";
import type { PsRow } from "../src/health/parse.js";
import { Store } from "../src/store/store.js";

const NOW = Date.UTC(2026, 11, 10, 14, 0, 0);
const CHECKOUT = "/Users/o/work/studio";
const DESKTOP_CLAUDE = "/Users/o/Library/Application Support/Claude/claude-code/a/claude.app/Contents/MacOS/claude --output-format stream-json";

describe("the parsers", () => {
  it("reads lstart under LC_ALL=C TZ=UTC, and nothing else", () => {
    expect(parseLstart("Fri Dec  4 13:46:25 2026")).toBe(Date.UTC(2026, 11, 4, 13, 46, 25));
    expect(parseLstart("4 Dec 2026")).toBeUndefined();
  });

  it("reads ps rows whose args hold spaces, skipping a line it can't read", () => {
    const rows = parsePs(
      [
        "  431     1   431  37.1 114256 Thu Nov 19 12:31:02 2026     /System/Library/WindowServer -daemon",
        "  2427  2425  2425   3.0  80000 Mon Dec  7 14:43:41 2026     " + DESKTOP_CLAUDE,
        "garbage line",
      ].join("\n"),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ pid: 431, ppid: 1, pgid: 431, cpu_pct: 37.1, rss_kb: 114256, startedAtMs: Date.UTC(2026, 10, 19, 12, 31, 2), args: "/System/Library/WindowServer -daemon" });
    expect(rows[1]?.args).toBe(DESKTOP_CLAUDE);
  });

  it("reads lsof's cwd lines, df rows per folder, macOS swap and pressure, and Linux meminfo", () => {
    expect([...parseLsofCwd("p12\nfcwd\nn/a/b c\np13\nfcwd\nn/\n")]).toEqual([
      [12, "/a/b c"],
      [13, "/"],
    ]);
    const df = parseDf(
      "Filesystem     1024-blocks      Used Available Capacity  Mounted on\n/dev/disk3s5     482797652 400526760  42021252    91%    /System/Volumes/Data\n/dev/disk3s1s1   482797652  16230304  42021252    28%    /\n",
      ["/Users/o", "/"],
    );
    expect(df).toEqual([
      { folder: "/Users/o", mount: "/System/Volumes/Data", total_mb: 471482, free_mb: 41036 },
      { folder: "/", mount: "/", total_mb: 471482, free_mb: 41036 },
    ]);
    expect(parseSwapUsage("total = 4096.00M  used = 2867.50M  free = 1228.50M  (encrypted)")).toEqual({ total_mb: 4096, used_mb: 2868 });
    expect(parseSwapUsage("total = 2.00G  used = 0.00M  free = 2.00G")).toEqual({ total_mb: 2048, used_mb: 0 });
    expect([parsePressureLevel("1\n"), parsePressureLevel("2"), parsePressureLevel("4"), parsePressureLevel("x")]).toEqual(["normal", "warn", "critical", null]);
    expect(parseMeminfo("MemAvailable:    2048000 kB\nSwapTotal:       4194304 kB\nSwapFree:        1048576 kB\n")).toEqual({ swap_total_mb: 4096, swap_used_mb: 3072, available_mb: 2000 });
  });
});

describe("whose a process is", () => {
  it("reads a lane, a worktree, a checkout, the longest checkout first, and nothing outside", () => {
    expect(ownerOfCwd(`${CHECKOUT}-lanes/automate-1/L6/app`, [CHECKOUT])).toEqual({ kind: "lane", checkout: CHECKOUT, run_id: "automate-1", lane: "L6" });
    expect(ownerOfCwd(`${CHECKOUT}/.claude/worktrees/leak-e26c25/kernel`, [CHECKOUT])).toEqual({ kind: "checkout", checkout: CHECKOUT, worktree: `${CHECKOUT}/.claude/worktrees/leak-e26c25` });
    expect(ownerOfCwd(`${CHECKOUT}/app`, [CHECKOUT])).toEqual({ kind: "checkout", checkout: CHECKOUT, worktree: null });
    expect(ownerOfCwd(`${CHECKOUT}/sub/inner`, [CHECKOUT, `${CHECKOUT}/sub`])).toEqual({ kind: "checkout", checkout: `${CHECKOUT}/sub`, worktree: null });
    expect(ownerOfCwd(`${CHECKOUT}-other`, [CHECKOUT])).toBeUndefined();
    expect(ownerOfCwd("/Users/o/Desktop", [CHECKOUT])).toBeUndefined();
  });

  it("knows a Claude Code session by its program even under a path with spaces, and labels only a real one", () => {
    expect(isHostSessionCommand(DESKTOP_CLAUDE)).toBe(true);
    expect(isHostSessionCommand("/Users/o/.local/share/claude/versions/2.1.300 -p hi")).toBe(true);
    expect(isHostSessionCommand("node /usr/local/bin/claude -p x")).toBe(true);
    expect(isHostSessionCommand("node node_modules/.bin/vitest run")).toBe(false);
    expect(isHostSessionProgram(DESKTOP_CLAUDE)).toBe(true);
    expect(isHostSessionProgram("node /usr/local/bin/claude -p x")).toBe(true);
    expect(isHostSessionProgram("/bin/zsh -c -l eval 'claude stuff' && claude --x")).toBe(false);
  });

  const row = (pid: number, ppid: number, args: string, extra: Partial<PsRow> = {}): PsRow => ({ pid, ppid, pgid: pid, cpu_pct: 0, rss_kb: 1024, startedAtMs: NOW - 3_600_000, args, ...extra });

  it("offers a kill only for a leftover in a checkout, worktree or lane with no live session on its chain", () => {
    const table: PsRow[] = [
      row(10, 1, "node vitest/dist/workers/forks.js", { cpu_pct: 98, rss_kb: 512 * 1024, startedAtMs: NOW - 21 * 3_600_000 }), // the leaked vitest
      row(20, 1, DESKTOP_CLAUDE),
      row(21, 20, "/bin/zsh -c npm test"),
      row(22, 21, "node vitest run"), // a live session's test run
      row(30, 1, "/Applications/Xcode.app/Contents/MacOS/Xcode"), // the owner's own app
      row(40, 1, "claude -p", { pgid: 40 }),
      row(41, 40, "node build.js", { pgid: 40 }), // a Studio session's group
      row(50, 1, "node lane-tool.js"), // a leftover in a lane folder
    ];
    const cwds = new Map<number, string>([
      [10, `${CHECKOUT}/.claude/worktrees/leak-e26c25`],
      [22, `${CHECKOUT}/kernel`],
      [30, "/"],
      [41, `${CHECKOUT}/app`],
      [50, `${CHECKOUT}-lanes/automate-1/L2`],
    ]);
    const out = attributeProcesses({ table, pids: [10, 22, 30, 41, 50, 20], cwds, checkouts: [CHECKOUT], sessions: [{ session_id: 7, agent: "wright", pgid: 40 }], nowMs: NOW });
    const by = new Map(out.map((p) => [p.pid, p]));
    expect(by.get(10)).toMatchObject({ owner: { kind: "checkout", worktree: `${CHECKOUT}/.claude/worktrees/leak-e26c25` }, session_on_chain: false, kill: { offered: true }, age_s: 21 * 3600, rss_mb: 512, cpu_pct: 98 });
    expect(by.get(10)?.cmd_hash).toMatch(/^[0-9a-f]{16}$/);
    expect(by.get(22)).toMatchObject({ owner: { kind: "checkout" }, session_on_chain: true, kill: { offered: false } });
    expect(by.get(30)).toMatchObject({ owner: { kind: "other" }, kill: { offered: false, why: expect.stringContaining("report only") } });
    expect(by.get(41)).toMatchObject({ owner: { kind: "studio_session", session_id: 7, agent: "wright" }, kill: { offered: false } });
    expect(by.get(50)).toMatchObject({ owner: { kind: "lane", run_id: "automate-1", lane: "L2" }, kill: { offered: true } });
    expect(by.get(20)).toMatchObject({ owner: { kind: "host_session" }, kill: { offered: false } });
  });

  it("picks the top by CPU and by RSS, merged, heaviest CPU first", () => {
    const table = [row(1, 0, "a", { cpu_pct: 5, rss_kb: 10 }), row(2, 0, "b", { cpu_pct: 90, rss_kb: 1 }), row(3, 0, "c", { cpu_pct: 0, rss_kb: 9_000_000 }), row(4, 0, "d", { cpu_pct: 1, rss_kb: 2 })];
    expect(topPids(table, 1)).toEqual([2, 3]);
    expect(topPids(table, 1, new Set([2]))).toEqual([1, 3]);
  });
});

/** Fake tools: each program answers its fixture; anything else fails. */
function fakeExec(answers: Record<string, string | undefined>): { exec: ExecFn; calls: string[] } {
  const calls: string[] = [];
  const exec: ExecFn = async (file, args) => {
    const key = `${file} ${args.join(" ")}`;
    calls.push(key);
    const hit = Object.entries(answers).find(([prefix]) => key.startsWith(prefix));
    if (hit === undefined || hit[1] === undefined) return { ok: false, stdout: "", message: "not found" };
    return { ok: true, stdout: hit[1], message: "" };
  };
  return { exec, calls };
}

const PS_TEXT = [
  `   10     1    10  98.0 524288 Wed Dec  9 17:00:00 2026     node vitest/dist/workers/forks.js`,
  `   30     1    30   2.0  10240 Wed Dec  9 17:00:00 2026     /Applications/Xcode.app/Contents/MacOS/Xcode`,
].join("\n");

function deps(answers: Record<string, string | undefined>, files: readonly string[] = []): HealthDeps & { calls: string[] } {
  const { exec, calls } = fakeExec(answers);
  return {
    exec,
    calls,
    os: { platform: "darwin", loadavg: () => [44.1, 30, 20], cpus: () => 12, totalmem: () => 24 * 1024 ** 3, freemem: () => 1024 ** 3, homedir: "/Users/o", tmpdir: "/private/tmp" },
    readText: () => undefined,
    fileExists: (p) => files.includes(p),
    now: () => new Date(NOW),
    selfPid: 999,
  };
}

const KERNEL_ANSWERS = {
  "/usr/sbin/sysctl -n vm.swapusage": "total = 4096.00M  used = 2867.20M  free = 1228.80M  (encrypted)",
  "/usr/sbin/sysctl -n kern.memorystatus_vm_pressure_level": "2",
  "/bin/df -kP": "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/d5 1000000 900000 102400 90% /System/Volumes/Data\n/dev/d1 1000000 1000 102400 1% /\n/dev/d5 1000000 900000 102400 90% /System/Volumes/Data\n",
  "/bin/ps": PS_TEXT,
  "/usr/sbin/lsof": `p10\nfcwd\nn${CHECKOUT}/.claude/worktrees/leak\np30\nfcwd\nn/\n`,
};

const LW = "/lw/18.20.0";
const ctx = (over: Partial<HealthContext> = {}): HealthContext => ({ checkouts: [CHECKOUT], sessions: [], loomwright: { status: "ok", install_path: LW, version: "18.20.0" }, ...over });

describe("readHealth", () => {
  it("reads the kernel's own sample when the active Loomwright has no machine-health.sh, with Loomwright's admission labelled as its own", async () => {
    const d = deps({ ...KERNEL_ANSWERS, [`/bin/bash ${LW}/scripts/machine-load.sh --json`]: '{"state":"overloaded","busy_at":24,"overloaded_at":36}' }, [`${LW}/scripts/machine-load.sh`]);
    const r = await readHealth(ctx(), d);
    expect(r).toMatchObject({
      schema_version: 1,
      source: "kernel",
      fallback_reason: null,
      loomwright: { status: "ok", version: "18.20.0", machine_health: false, hold: false },
      load: { one: 44.1, five: 30, fifteen: 20 },
      cpus: 12,
      memory: { total_mb: 24576, free_mb: 1024, pressure: "warn", swap_used_mb: 2867, swap_total_mb: 4096 },
      disks: [
        { mount: "/System/Volumes/Data", holds: ["home", "tmp"], free_mb: 100, total_mb: 977 },
        { mount: "/", holds: ["root"], free_mb: 100, total_mb: 977 },
      ],
      admission: { state: "overloaded", reason: "its defaults: busy at load 24, overloaded at 36" },
      processes_note: null,
    });
    expect(r.processes.map((p) => [p.pid, p.owner.kind, p.kill.offered])).toEqual([
      [10, "checkout", true],
      [30, "other", false],
    ]);
    expect(d.calls.some((c) => c.startsWith("/usr/sbin/lsof -a -d cwd -Fn -p 10,30"))).toBe(true);
  });

  it("never throws when every tool fails: numbers it can't read are null, and the process table says why", async () => {
    const r = await readHealth(ctx({ loomwright: { status: "absent", message: "none" } }), deps({}));
    expect(r).toMatchObject({ source: "kernel", memory: { pressure: null, swap_used_mb: null }, disks: [], processes: [], admission: null, loomwright: { status: "absent", machine_health: false } });
    expect(r.processes_note).toMatch(/ps gave no process table/);
  });

  it("the Dock's summary reads no process table", async () => {
    const d = deps(KERNEL_ANSWERS);
    const r = await readHealth(ctx({ withoutProcesses: true }), d);
    expect(r.processes).toEqual([]);
    expect(d.calls.some((c) => c.startsWith("/bin/ps"))).toBe(false);
    expect(summaryOf(r)).toEqual({ at: new Date(NOW).toISOString(), load1: 44.1, cpus: 12, swap_used_mb: 2867, pressure: "warn", warnings: [] });
  });

  // Loomwright's MACHINE_HEALTH_JSON v1 (its docs/result-schemas/machine-health-json.md), as lw-hold-and-health pinned it.
  const MACHINE = {
    schema_version: 1,
    generated_at: "2026-12-10T14:00:00Z",
    os: "darwin",
    cpus: 12,
    load: { load1: 40.5, load5: 33, load15: 21 },
    memory: { pressure: "warn", pressure_source: "sysctl", total_mb: 24576, free_mb: 900, available_mb: null, compressed_mb: 3000, swap_used_mb: 2800, swap_total_mb: 4096 },
    disks: [{ mount: "/", total_mb: 470000, free_mb: 42000, used_pct: 91, paths: ["home", "tmp"], warn: false }],
    admission: { state: "overloaded", busy_at: 24, overloaded_at: 36 },
    thresholds: { admission: {}, disk_warn_mb: { value: 10240, source: "default" } },
    processes: { state: "ok", note: null, seen: 400 },
    warnings: ["disk_low / free=5120MB below 10240MB", 7, ""],
    top: {
      by_cpu: [
        { pid: 10, ppid: 1, lstart: "Wed Dec  9 17:00:00 2026", etime: "21:00:00", etime_s: 75600, cpu_pct: 98, rss_mb: 512, tty: "??", command: "node vitest", cwd: `${CHECKOUT}/.claude/worktrees/leak`, cmd_hash: "loomwrights-own-hash", owner: `checkout_orphan:${CHECKOUT}` },
        { pid: 77, ppid: 1, lstart: "Wed Dec  9 17:00:00 2026", etime_s: 3600, cpu_pct: 50, rss_mb: 300, command: "claude -p", cwd: `${CHECKOUT}-lanes/automate-1/L6`, owner: "lane:automate-1/L6" },
      ],
      by_rss: [{ pid: 30, ppid: 1, lstart: "Wed Dec  9 17:00:00 2026", cpu_pct: 2, rss_mb: 900, command: "/Applications/Xcode.app/Contents/MacOS/Xcode", cwd: "/", owner: "other" }],
    },
    // Not among the heaviest, but Loomwright lists it as a leftover.
    orphans: [{ pid: 88, ppid: 1, lstart: "Wed Dec  9 17:00:00 2026", cpu_pct: 0, rss_mb: 40, command: "node esbuild", cwd: `${CHECKOUT}/.claude/worktrees/leak`, cmd_hash: "x", owner: `checkout_orphan:${CHECKOUT}` }],
    checkouts: [],
  };

  it("reads Loomwright's machine-health.sh when the active install has it, and adds only Studio's sessions", async () => {
    const d = deps({ [`/bin/bash ${LW}/scripts/machine-health.sh --json`]: JSON.stringify(MACHINE), "/bin/ps": PS_TEXT }, [`${LW}/scripts/machine-health.sh`, `${LW}/scripts/automate-hold.sh`]);
    const r = await readHealth(ctx(), d);
    expect(r).toMatchObject({ source: "loomwright", fallback_reason: null, loomwright: { machine_health: true, hold: true }, load: { one: 40.5, five: 33, fifteen: 21 }, memory: { pressure: "warn", swap_used_mb: 2800 }, admission: { state: "overloaded" } });
    expect(r).toMatchObject({ disks: [{ mount: "/", holds: ["home", "tmp"], free_mb: 42000, total_mb: 470000 }] });
    expect(r.processes.map((p) => [p.pid, p.owner.kind, p.kill.offered])).toEqual([
      [10, "checkout", true],
      [77, "lane", false],
      [30, "other", false],
      // An orphan the kernel's own ps doesn't list can't be re-checked, so it is report-only.
      [88, "checkout", false],
    ]);
    // The identity is the kernel's own ps read (the kill's re-check reads ps again), not Loomwright's hash.
    expect(r.processes[0]?.cmd_hash).toBe(commandHash("node vitest/dist/workers/forks.js"));
    expect(r.processes[0]?.started_at).toBe(new Date(Date.UTC(2026, 11, 9, 17, 0, 0)).toISOString());
    // Loomwright's warnings (D70 ruling 2: low disk warns at Loomwright's default level) pass as its own words; a
    // non-string or empty one is dropped. The kernel's own reading carries none: Studio ships no level.
    expect(r.warnings).toEqual(["disk_low / free=5120MB below 10240MB"]);
    expect(summaryOf(r).warnings).toEqual(r.warnings);
    // The kernel's own sampler was not run.
    expect(d.calls.some((c) => c.includes("sysctl") || c.includes("/bin/df"))).toBe(false);
  });

  it("a Loomwright orphan with a session on the kernel's own chain read stays report-only", () => {
    const table = parsePs(`   10    20    10  98.0 524288 Wed Dec  9 17:00:00 2026     node vitest\n   20     1    20   1.0  1024 Wed Dec  9 17:00:00 2026     ${DESKTOP_CLAUDE}`);
    const parsed = parseLoomwrightMachine(JSON.stringify(MACHINE), table, ctx(), NOW, 1);
    expect(parsed.ok && parsed.reading.processes[0]?.kill).toMatchObject({ offered: false, why: expect.stringContaining("live session") });
    const none = parseLoomwrightMachine(JSON.stringify(MACHINE), [], ctx(), NOW, 1);
    expect(none.ok && none.reading.processes[0]?.kill.offered).toBe(false);
  });

  it("reads host_session:<pid> as a Claude Code session, and refuses a schema it doesn't read", () => {
    const host = { ...MACHINE, top: { by_cpu: [{ pid: 5, ppid: 1, lstart: "Wed Dec  9 17:00:00 2026", cpu_pct: 9, rss_mb: 9, command: "claude", owner: "host_session:5" }], by_rss: [] }, orphans: [] };
    const parsed = parseLoomwrightMachine(JSON.stringify(host), [], ctx(), NOW, 1);
    expect(parsed.ok && parsed.reading.processes[0]?.owner).toEqual({ kind: "host_session" });
    expect(parseLoomwrightMachine(JSON.stringify({ ...MACHINE, schema_version: 2 }), [], ctx(), NOW, 1)).toEqual({ ok: false, reason: "Loomwright's machine-health.sh answers schema 2; this Studio reads schema 1." });
  });

  it("falls back to the kernel's reading, saying why, when machine-health.sh's answer isn't read", async () => {
    const d = deps({ ...KERNEL_ANSWERS, [`/bin/bash ${LW}/scripts/machine-health.sh --json`]: '{"nope":1}' }, [`${LW}/scripts/machine-health.sh`]);
    const r = await readHealth(ctx(), d);
    expect(r.source).toBe("kernel");
    expect(r.fallback_reason).toMatch(/no load or CPU count/);
  });
});

describe("HealthSampler", () => {
  it("shares one reading per interval, apart for the summary and the full table", async () => {
    const d = deps(KERNEL_ANSWERS);
    const sampler = new HealthSampler(4_000, d);
    const a = await sampler.read(ctx(), NOW);
    const b = await sampler.read(ctx(), NOW + 3_999);
    expect(b).toBe(a);
    const c = await sampler.read(ctx(), NOW + 4_000);
    expect(c).not.toBe(a);
    const s = await sampler.read(ctx({ withoutProcesses: true }), NOW + 4_001);
    expect(s.processes).toEqual([]);
  });
});

describe("GET /health and GET /health/summary", () => {
  let tmp: string;
  let store: Store;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-health-"));
    store = new Store({ dataDir: join(tmp, "data") });
  });
  afterEach(() => {
    if (store.isOpen) store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("reads the saved checkouts and live Studio sessions from the store, and answers the reading and the summary", async () => {
    store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, NULL, ?, ?)").run(CHECKOUT, "2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z");
    const id = Number(store.prepare("INSERT INTO sessions (agent, status, pgid) VALUES ('wright', 'running', 10)").run().lastInsertRowid);
    store.prepare("INSERT INTO sessions (agent, status, pgid) VALUES ('old', 'completed', 30)").run();
    expect(healthContextOf(store, undefined)).toMatchObject({ checkouts: [CHECKOUT], sessions: [{ session_id: id, agent: "wright", pgid: 10 }], loomwright: { status: "absent" } });

    const part = makeHealthPart({ deps: deps(KERNEL_ANSWERS) });
    const req = { params: {}, query: {}, body: undefined, store, now: () => new Date(NOW) } as ContributedRouteRequest;
    const [full, summary] = part.routes;
    const answer = (await full?.handler(req))?.body as { health: HealthReading };
    // pid 10's group is Studio session `id`'s, so it is that session's, not a leftover.
    expect(answer.health.processes.find((p) => p.pid === 10)).toMatchObject({ owner: { kind: "studio_session", session_id: id }, kill: { offered: false } });
    expect((await summary?.handler(req))?.body).toEqual({ summary: { at: new Date(NOW).toISOString(), load1: 44.1, cpus: 12, swap_used_mb: 2867, pressure: "warn", warnings: [] } });
  });

  it("is the machine watch's reading: the same sampler, in Loomwright's words, with each process's start and command hash (D70)", async () => {
    const id = Number(store.prepare("INSERT INTO sessions (agent, status, pgid) VALUES ('wright', 'running', 10)").run().lastInsertRowid);
    const sampler = new HealthSampler(60_000, deps(KERNEL_ANSWERS));
    const source = healthWatchSource(sampler, store, () => undefined, () => NOW);
    const sample = await source.read();
    expect(sample).toMatchObject({ load1: 44.1, cpus: 12, mem_pressure: "busy", swap_used_mb: 2867, source: "kernel" });
    const page = await sampler.read(healthContextOf(store, undefined), NOW);
    // One sample: the watch's is the page's, process for process.
    expect(sample?.top?.map((p) => p.pid)).toEqual(page.processes.map((p) => p.pid));
    const ten = page.processes.find((p) => p.pid === 10);
    expect(sample?.top?.find((p) => p.pid === 10)).toEqual({ pid: 10, command: ten?.command, owner: `studio_session:${id}`, cpu_pct: ten?.cpu_pct, rss_mb: ten?.rss_mb, lstart: ten?.started_at, cmd_hash: ten?.cmd_hash });
    // A reading that throws, or one with no load, gives the watch nothing rather than a guess.
    const broken = { read: () => Promise.reject(new Error("no ps")) } as unknown as HealthSampler;
    expect(await healthWatchSource(broken, store, () => { throw new Error("no install"); }).read()).toBeUndefined();
    expect(machineSampleOf({ ...page, load: null })).toBeUndefined();
  });
});

describe("the machine watch's owner words", () => {
  const p = (owner: ProcessReading["owner"], offered = false): ProcessReading => ({ pid: 5, ppid: 1, started_at: "2026-12-10T00:00:00Z", age_s: 1, cpu_pct: 1, rss_mb: 1, command: "node", cmd_hash: "0123456789abcdef", cwd: null, owner, session_on_chain: false, kill: { offered, why: "" } });
  it("names a killable leftover checkout_orphan, and every other owner in Loomwright's words, never killable", () => {
    expect(machineOwnerOf(p({ kind: "checkout", checkout: "/w/s", worktree: "/w/s/.claude/worktrees/x" }, true))).toBe("checkout_orphan:/w/s/.claude/worktrees/x");
    expect(machineOwnerOf(p({ kind: "checkout", checkout: "/w/s", worktree: null }, false))).toBe("checkout:/w/s");
    expect(machineOwnerOf(p({ kind: "lane", checkout: "/w/s", run_id: "run-7", lane: "L6" }))).toBe("lane:run-7/L6");
    expect(machineOwnerOf(p({ kind: "studio_session", session_id: 7, agent: "wright" }))).toBe("studio_session:7");
    expect(machineOwnerOf(p({ kind: "loomwright", detail: "ci_slot" }))).toBe("registered:ci_slot");
    expect(machineOwnerOf(p({ kind: "host_session" }))).toBe("host_session");
    expect(machineOwnerOf(p({ kind: "other" }))).toBe("other");
  });
});
