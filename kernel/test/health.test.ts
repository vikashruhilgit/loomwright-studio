// D70's System health reading (`../src/health/`) and its read-only routes (`../src/console/health.ts`). Every tool is
// faked (`HealthDeps.exec`), so no test reads the machine: the parsers take fixture text, attribution takes a fixture
// process table, and the routes run over a real store with a saved checkout and a live session.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isHealthActionWrite, makeHealthPart } from "../src/console/health.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { HealthSampler, attributeProcesses, realExec, commandHash, healthContextOf, healthWatchSource, machineOwnerOf, machineSampleOf, isHostSessionCommand, isHostSessionProgram, ownerOfCwd, readHealth, summaryOf, topPids } from "../src/health/index.js";
import type { ExecFn, ExecResult, HealthContext, HealthDeps, HealthReading, ProcessReading } from "../src/health/index.js";
import { KILL_GRACE_MS, KILL_LOSES, killCardDisplay, recentKills, requestKill, settleKills } from "../src/health/kill.js";
import { readHolds } from "../src/health/hold.js";
import { janitorHasStorage, liveLoomwrightVersions, readStorage } from "../src/health/storage.js";
import type { LoomwrightAdapterStatus } from "../src/loomwright/active-install.js";
import { parseLoomwrightMachine } from "../src/health/loomwright-sample.js";
import { decideApproval, getApproval } from "../src/approvals/store.js";
import { parseDf, parseLsofCwd, parseLstart, parseMeminfo, parsePressureLevel, parsePs, parseSwapUsage, parseVmStat } from "../src/health/parse.js";
import type { PsRow } from "../src/health/parse.js";
import { Store } from "../src/store/store.js";

const NOW = Date.UTC(2026, 11, 10, 14, 0, 0);
const NOW_ISO = new Date(NOW).toISOString();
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

  // The live case (2026-12-17, the owner's screenshot): Studio's own kernel and the installed app's Electron helpers were
  // labelled "Not Studio's or Loomwright's". The command lines are the live ones, with the home folder renamed.
  const LIVE_KERNEL = "/Users/owner/.nvm/versions/node/v24.11.1/bin/node /Users/owner/.loomwright-studio/app/0.0.0/dist/daemon.js --launchd";
  const LIVE_APP = "/Users/owner/code/loomwright-studio/app/release/mac-arm64/Loomwright Studio.app";
  const LIVE_GPU = `${LIVE_APP}/Contents/Frameworks/Loomwright Studio Helper.app/Contents/MacOS/Loomwright Studio Helper --type=gpu-process --user-data-dir=/Users/owner/Library/Application Support/Loomwright Studio`;
  const LIVE_RENDERER = `${LIVE_APP}/Contents/Frameworks/Loomwright Studio Helper (Renderer).app/Contents/MacOS/Loomwright Studio Helper (Renderer) --type=renderer --user-data-dir=/Users/owner/Library/Application Support/Loomwright Studio`;

  it("labels Studio's own kernel and app processes Studio's, never a leftover to kill (live case: pids 27833, 2456, 2458)", () => {
    const table: PsRow[] = [row(27833, 1, LIVE_KERNEL), row(2450, 1, `${LIVE_APP}/Contents/MacOS/Loomwright Studio`), row(2456, 2450, LIVE_GPU), row(2458, 2450, LIVE_RENDERER), row(900, 1, "node /Users/owner/code/loomwright-studio/kernel/dist/daemon.js")];
    // The app was opened from a saved checkout's release folder: its cwd alone would read as a checkout leftover.
    const cwds = new Map<number, string>([[2456, "/Users/owner/code/loomwright-studio/app"], [2458, "/Users/owner/code/loomwright-studio/app"], [27833, "/"], [900, "/Users/owner/code/loomwright-studio/kernel"]]);
    const out = attributeProcesses({ table, pids: [27833, 2456, 2458, 900], cwds, checkouts: ["/Users/owner/code/loomwright-studio"], sessions: [], nowMs: NOW, studio: { selfPid: 27833, dataDir: "/Users/owner/.loomwright-studio" } });
    const by = new Map(out.map((p) => [p.pid, p]));
    expect(by.get(27833)).toMatchObject({ owner: { kind: "studio", part: "kernel" }, kill: { offered: false } });
    expect(by.get(2456)).toMatchObject({ owner: { kind: "studio", part: "app" }, kill: { offered: false } });
    expect(by.get(2458)).toMatchObject({ owner: { kind: "studio", part: "app" }, kill: { offered: false } });
    // A dev kernel built in a checkout is not the running Studio: it keeps the checkout's rule.
    expect(by.get(900)).toMatchObject({ owner: { kind: "checkout" } });
    // Found by its install path alone, too, when the kernel reading it is another one.
    const [other] = attributeProcesses({ table, pids: [27833], cwds, checkouts: [], sessions: [], nowMs: NOW, studio: { selfPid: 1, dataDir: "/Users/owner/.loomwright-studio" } });
    expect(other).toMatchObject({ owner: { kind: "studio", part: "kernel" }, kill: { offered: false } });
    expect(machineOwnerOf(by.get(2456)!)).toBe("studio:app");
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

// `vm_stat` on the owner's Mac (24 GB), 2026-12-26, the lines the reading uses and two it must not.
const VM_STAT = [
  "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
  "Pages free:                                    68741.",
  "Pages wired down:                             174279.",
  "Pages purgeable:                                 413.",
  "File-backed pages:                            194369.",
  "Anonymous pages:                              451883.",
  "Pages stored in compressor:                  1615464.",
  "Pages occupied by compressor:                 665050.",
].join("\n");

const KERNEL_ANSWERS = {
  "/usr/sbin/sysctl -n vm.swapusage": "total = 4096.00M  used = 2867.20M  free = 1228.80M  (encrypted)",
  "/usr/sbin/sysctl -n kern.memorystatus_vm_pressure_level": "2",
  "/bin/df -kP": "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/d5 1000000 900000 102400 90% /System/Volumes/Data\n/dev/d1 1000000 1000 102400 1% /\n/dev/d5 1000000 900000 102400 90% /System/Volumes/Data\n",
  "/usr/bin/vm_stat": VM_STAT,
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
      // macOS free memory is not available memory: the kernel's own reading reports no available or compressed figure.
      memory: { total_mb: 24576, use: { used_mb: 20169, app_mb: 7054, wired_mb: 2723, compressed_mb: 10391 }, free_mb: 1024, available_mb: null, compressed_mb: null, pressure: "warn", swap_used_mb: 2867, swap_total_mb: 4096 },
      disks: [
        { mount: "/System/Volumes/Data", holds: ["home", "tmp"], free_mb: 100, total_mb: 977 },
        { mount: "/", holds: ["root"], free_mb: 100, total_mb: 977 },
      ],
      admission: { state: "overloaded", reason: "its defaults: busy at load 24, overloaded at 36", busy_at: 24, overloaded_at: 36 },
      processes_note: null,
    });
    expect(r.processes.map((p) => [p.pid, p.owner.kind, p.kill.offered])).toEqual([
      [10, "checkout", true],
      [30, "other", false],
    ]);
    expect(d.calls.some((c) => c.startsWith("/usr/sbin/lsof -a -d cwd -Fn -p 10,30"))).toBe(true);
  });

  it("passes a limit Loomwright didn't give as null, never a guess, from either of its scripts", async () => {
    const load = deps({ ...KERNEL_ANSWERS, [`/bin/bash ${LW}/scripts/machine-load.sh --json`]: '{"state":"busy","busy_at":24,"overloaded_at":null}' }, [`${LW}/scripts/machine-load.sh`]);
    expect((await readHealth(ctx(), load)).admission).toEqual({ state: "busy", reason: null, busy_at: 24, overloaded_at: null });
    const health = parseLoomwrightMachine(JSON.stringify({ ...MACHINE, admission: { state: "ok" } }), [], ctx(), NOW, 1);
    expect(health.ok && health.reading.admission).toEqual({ state: "ok", reason: null, busy_at: null, overloaded_at: null });
    // Not an answer: no admission at all.
    const broken = deps({ ...KERNEL_ANSWERS, [`/bin/bash ${LW}/scripts/machine-load.sh --json`]: "null" }, [`${LW}/scripts/machine-load.sh`]);
    expect((await readHealth(ctx(), broken)).admission).toBeNull();
  });

  it("never throws when every tool fails: numbers it can't read are null, and the process table says why", async () => {
    const r = await readHealth(ctx({ loomwright: { status: "absent", message: "none" } }), deps({}));
    expect(r).toMatchObject({ source: "kernel", memory: { pressure: null, swap_used_mb: null }, disks: [], processes: [], admission: null, loomwright: { status: "absent", machine_health: false } });
    expect(r.processes_note).toMatch(/ps gave no process table/);
  });

  it("reads the memory in use as apps, wired and compressed, and as null when any part is missing", () => {
    const pages = 451883 - 413 + 174279 + 665050;
    expect(parseVmStat(VM_STAT)).toEqual({ used_mb: Math.round((pages * 16384) / 1048576), app_mb: 7054, wired_mb: 2723, compressed_mb: 10391 });
    for (const part of ["page size of 16384 bytes", "Pages wired down", "Pages purgeable", "Anonymous pages", "Pages occupied by compressor"]) expect(parseVmStat(VM_STAT.replace(part, "gone"))).toBeNull();
    expect(parseVmStat("")).toBeNull();
  });

  it("reads the memory in use itself beside Loomwright's numbers", async () => {
    const d = deps({ [`/bin/bash ${LW}/scripts/machine-health.sh --json`]: JSON.stringify(MACHINE), "/bin/ps": PS_TEXT, "/usr/bin/vm_stat": VM_STAT }, [`${LW}/scripts/machine-health.sh`]);
    const r = await readHealth(ctx(), d);
    expect(r).toMatchObject({ source: "loomwright", memory: { compressed_mb: 3000, use: { compressed_mb: 10391 } } });
  });

  it("passes Loomwright 18.16.1's available and compressed memory through", async () => {
    // Loomwright 18.16.1's own output on the owner's machine, 2026-12-11 (`machine-health.sh --json`, `.memory`).
    const memory = { pressure: "ok", pressure_source: "macos-pressure-level:1", total_mb: 24576, free_mb: 336, available_mb: 8163, compressed_mb: 4201, swap_used_mb: 2656, swap_total_mb: 4096 };
    const d = deps({ [`/bin/bash ${LW}/scripts/machine-health.sh --json`]: JSON.stringify({ ...MACHINE, memory }), "/bin/ps": PS_TEXT }, [`${LW}/scripts/machine-health.sh`]);
    const r = await readHealth(ctx(), d);
    expect(r.source).toBe("loomwright");
    expect(r.memory).toEqual({ total_mb: 24576, use: null, free_mb: 336, available_mb: 8163, compressed_mb: 4201, pressure: "normal", swap_used_mb: 2656, swap_total_mb: 4096 });
  });

  it("on Linux the kernel's own reading takes available from MemAvailable and free from the OS", async () => {
    const d = deps({});
    const linux = { ...d, os: { ...d.os, platform: "linux" as const }, readText: (p: string) => (p === "/proc/meminfo" ? "MemTotal: 25165824 kB\nMemFree: 1048576 kB\nMemAvailable: 8388608 kB\nSwapTotal: 4194304 kB\nSwapFree: 2097152 kB\n" : undefined) };
    const r = await readHealth(ctx({ loomwright: { status: "absent", message: "none" } }), linux);
    expect(r.memory).toEqual({ total_mb: 24576, use: null, free_mb: 1024, available_mb: 8192, compressed_mb: null, pressure: null, swap_used_mb: 2048, swap_total_mb: 4096 });
  });

  it("a disk on the Mac has the same four fields as ever, from the kernel's read and from Loomwright's, with no df of its own", async () => {
    const own = await readHealth(ctx(), deps(KERNEL_ANSWERS));
    expect(own.disks).toEqual([
      { mount: "/System/Volumes/Data", holds: ["home", "tmp"], free_mb: 100, total_mb: 977 },
      { mount: "/", holds: ["root"], free_mb: 100, total_mb: 977 },
    ]);
    const d = deps({ ...KERNEL_ANSWERS, [`/bin/bash ${LW}/scripts/machine-health.sh --json`]: JSON.stringify(MACHINE) }, [`${LW}/scripts/machine-health.sh`]);
    expect((await readHealth(ctx(), d)).disks).toEqual([{ mount: "/", holds: ["home", "tmp"], free_mb: 42000, total_mb: 470000 }]);
    expect(d.calls.some((c) => c.startsWith("/bin/df"))).toBe(false);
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
    expect(r).toMatchObject({ source: "loomwright", fallback_reason: null, loomwright: { machine_health: true, hold: true }, load: { one: 40.5, five: 33, fifteen: 21 }, memory: { pressure: "warn", swap_used_mb: 2800 }, admission: { state: "overloaded", busy_at: 24, overloaded_at: 36 } });
    // available_mb: null stays null, never guessed from free_mb; compressed_mb passes through.
    expect(r.memory).toEqual({ total_mb: 24576, use: null, free_mb: 900, available_mb: null, compressed_mb: 3000, pressure: "warn", swap_used_mb: 2800, swap_total_mb: 4096 });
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

  it("reads Studio's own kernel and app helpers as Studio's when Loomwright says other or checkout_orphan (live case)", () => {
    const daemon = "/Users/owner/.nvm/versions/node/v24.11.1/bin/node /Users/owner/.loomwright-studio/app/0.0.0/dist/daemon.js --launchd";
    const gpu = "/Users/owner/code/s/Loomwright Studio.app/Contents/Frameworks/Loomwright Studio Helper.app/Contents/MacOS/Loomwright Studio Helper --type=gpu-process";
    const live = { ...MACHINE, top: { by_cpu: [{ pid: 27833, ppid: 1, lstart: "Wed Dec  9 17:00:00 2026", cpu_pct: 9, rss_mb: 90, command: daemon, cwd: "/", owner: "other" }, { pid: 2456, ppid: 1, lstart: "Wed Dec  9 17:00:00 2026", cpu_pct: 4, rss_mb: 200, command: gpu, cwd: CHECKOUT, owner: `checkout_orphan:${CHECKOUT}` }], by_rss: [] }, orphans: [] };
    const table = parsePs(`27833     1 27833   9.0 92160 Wed Dec  9 17:00:00 2026     ${daemon}\n 2456     1  2456   4.0 204800 Wed Dec  9 17:00:00 2026     ${gpu}`);
    const parsed = parseLoomwrightMachine(JSON.stringify(live), table, ctx({ studio: { selfPid: 1, dataDir: "/Users/owner/.loomwright-studio" } }), NOW, 1);
    expect(parsed.ok && parsed.reading.processes.map((p) => [p.pid, p.owner, p.kill.offered])).toEqual([
      [27833, { kind: "studio", part: "kernel" }, false],
      [2456, { kind: "studio", part: "app" }, false],
    ]);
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

describe("HealthSampler: one sample at a time, the last good one served with its age (the 2026-12-11 hang)", () => {
  const SCRIPT = `${LW}/scripts/machine-health.sh`;
  const answer = (load1: number) => JSON.stringify({ schema_version: 1, cpus: 12, load: { load1, load5: 30, load15: 20 }, memory: { pressure: "warn", total_mb: 24576 }, disks: [], top: { by_cpu: [], by_rss: [] }, orphans: [] });
  /** A machine-health.sh that answers only when the test releases it, counting how many run at once. */
  function slowScript() {
    let clock = NOW;
    let running = 0;
    let most = 0;
    let started = 0;
    const waiting: ((r: ExecResult) => void)[] = [];
    const base = deps(KERNEL_ANSWERS, [SCRIPT]);
    const exec: ExecFn = (file, args, options) => {
      if (args[0] !== SCRIPT) return base.exec(file, args, options);
      started += 1;
      running += 1;
      most = Math.max(most, running);
      return new Promise((done) => waiting.push((r) => {
        running -= 1;
        done(r);
      }));
    };
    const d: HealthDeps = { ...base, exec };
    return {
      d,
      clock: () => clock,
      advance: (ms: number) => {
        clock += ms;
      },
      /** Let the oldest waiting script answer, after `tookMs`. */
      release: async (tookMs: number, r: ExecResult) => {
        clock += tookMs;
        waiting.shift()?.(r);
        await new Promise((tick) => setTimeout(tick, 0));
      },
      stats: () => ({ running, most, started, waiting: waiting.length }),
    };
  }

  it("a script slower than the poll runs once at a time, and every reader after the first gets the cached reading at once", async () => {
    const s = slowScript();
    const sampler = new HealthSampler(4_000, s.d, { clock: s.clock });
    // The page, the Dock and the watch all ask while the first, 12 s sample runs: one script, every reader waits for it.
    const first = [sampler.snapshot(ctx())];
    for (let i = 0; i < 3; i += 1) {
      s.advance(1_000);
      first.push(sampler.snapshot(ctx({ withoutProcesses: true })), sampler.snapshot(ctx()));
    }
    expect(s.stats()).toMatchObject({ started: 1, running: 1 });
    await s.release(9_000, { ok: true, stdout: answer(36), message: "" });
    const got = await Promise.all(first);
    expect(new Set(got.map((g) => g.reading)).size).toBe(1);
    expect(got[0]?.reading.load?.one).toBe(36);
    // The Dock's summary and the page's table are one sample: a summary reader that asks for no processes shares the full one.
    expect(got[0]?.freshness).toEqual({ age_s: 0, refreshing: false, note: null });

    // The sample took 12 s, so the next is due 12 s after it finished, not 4 s after it started: polls in between are served the cache.
    s.advance(5_000);
    expect((await sampler.snapshot(ctx())).freshness).toEqual({ age_s: 5, refreshing: false, note: null });
    expect(s.stats().started).toBe(1);
    s.advance(7_000);
    const due = await sampler.snapshot(ctx());
    // Due: a refresh starts, and the reader is not made to wait for it. It gets the last reading, stamped with its age.
    expect(due.freshness).toEqual({ age_s: 12, refreshing: true, note: null });
    expect(due.reading.load?.one).toBe(36);
    for (let i = 0; i < 6; i += 1) {
      s.advance(5_000);
      const r = await sampler.snapshot(ctx({ withoutProcesses: i % 2 === 0 }));
      expect(r.freshness.refreshing).toBe(true);
    }
    expect(s.stats()).toMatchObject({ started: 2, running: 1 });
    await s.release(1_000, { ok: true, stdout: answer(20), message: "" });
    const fresh = await sampler.snapshot(ctx());
    expect(fresh.reading.load?.one).toBe(20);
    expect(fresh.freshness).toEqual({ age_s: 0, refreshing: false, note: null });
    // Never more than one machine-health.sh at a time.
    expect(s.stats().most).toBe(1);
  });

  it("a timed-out sample keeps the last good reading, says why, and backs off up to the ceiling; a good one resets the gap", async () => {
    const s = slowScript();
    const sampler = new HealthSampler(4_000, s.d, { clock: s.clock, maxBackoffMs: 20_000 });
    const first = sampler.snapshot(ctx());
    await s.release(1_000, { ok: true, stdout: answer(36), message: "" });
    const good = (await first).reading;
    expect(sampler.gapMs).toBe(4_000);
    const timedOut: ExecResult = { ok: false, stdout: "", message: "timed out after 30 s" };
    const gaps: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      s.advance(sampler.gapMs);
      void sampler.snapshot(ctx());
      expect(sampler.inFlight).toBe(true);
      await s.release(30_000, timedOut);
      gaps.push(sampler.gapMs);
      const r = await sampler.snapshot(ctx());
      // The kernel's fallback reading does not replace Loomwright's numbers: the last good reading stays, with why.
      expect(r.reading).toBe(good);
      expect(r.freshness.note).toMatch(/timed out after 30 s/);
    }
    // Each failure doubles the gap (never below the time the sample took), up to the ceiling.
    expect(gaps).toEqual([20_000, 20_000, 20_000, 20_000]);
    s.advance(sampler.gapMs);
    void sampler.snapshot(ctx());
    await s.release(500, { ok: true, stdout: answer(10), message: "" });
    const back = await sampler.snapshot(ctx());
    expect(back.reading.load?.one).toBe(10);
    expect(back.freshness.note).toBeNull();
    expect(sampler.gapMs).toBe(4_000);
    expect(s.stats().most).toBe(1);
  });

  it("doubles the gap on a fast failure, and serves the fallback when there is no good reading yet", async () => {
    const s = slowScript();
    const sampler = new HealthSampler(4_000, s.d, { clock: s.clock, maxBackoffMs: 60_000 });
    const gaps: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      if (i > 0) s.advance(sampler.gapMs);
      const p = sampler.snapshot(ctx());
      await s.release(100, { ok: false, stdout: "", message: "exited 1" });
      await p;
      const r = await sampler.snapshot(ctx());
      expect(r.reading.source).toBe("kernel");
      // With no good reading yet, the newest fallback is served, not the first.
      expect(r.freshness.age_s).toBe(0);
      expect(r.freshness.note).toMatch(/gave no answer: exited 1/);
      gaps.push(sampler.gapMs);
    }
    expect(gaps).toEqual([8_000, 16_000, 32_000, 60_000, 60_000]);
  });

  it("the real runner kills a timed-out script's whole process group, subshells included", async () => {
    const dir = mkdtempSync(join(tmpdir(), "studio-health-exec-"));
    try {
      const script = join(dir, "slow-health.sh");
      writeFileSync(script, '#!/bin/bash\nx=$(sleep 30; echo late)\necho "$x"\n');
      const t0 = Date.now();
      const r = await realExec("/bin/bash", [script, "--json"], { timeoutMs: 300 });
      expect(r).toMatchObject({ ok: false, stdout: "", message: "timed out after 0 s" });
      // execFile used to wait here until the subshell's sleep ended, 30 s later.
      expect(Date.now() - t0).toBeLessThan(5_000);
      await new Promise((tick) => setTimeout(tick, 200));
      const left = execFileSync("/bin/ps", ["-axo", "command"], { encoding: "utf8" }).split("\n").filter((l) => l.includes(script));
      expect(left).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the real runner answers a program's output, and a failure's reason", async () => {
    expect(await realExec("/bin/echo", ["hi"])).toEqual({ ok: true, stdout: "hi\n", message: "" });
    expect(await realExec("/bin/bash", ["-c", "echo why >&2; exit 3"])).toEqual({ ok: false, stdout: "", message: "why" });
    expect((await realExec("/no/such/program", [])).ok).toBe(false);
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

    const d = deps(KERNEL_ANSWERS);
    const part = makeHealthPart({ deps: d });
    const req = { params: {}, query: {}, body: undefined, store, now: () => new Date(NOW) } as ContributedRouteRequest;
    const [full, summary] = part.routes;
    const answer = (await full?.handler(req))?.body as { health: HealthReading; freshness: unknown };
    // pid 10's group is Studio session `id`'s, so it is that session's, not a leftover.
    expect(answer.health.processes.find((p) => p.pid === 10)).toMatchObject({ owner: { kind: "studio_session", session_id: id }, kill: { offered: false } });
    expect((await summary?.handler(req))?.body).toEqual({ summary: { at: new Date(NOW).toISOString(), load1: 44.1, cpus: 12, swap_used_mb: 2867, pressure: "warn", warnings: [] }, freshness: { age_s: 0, refreshing: false, note: null } });
    // The Dock and the page read one sample: the summary was served from the page's reading, no second df.
    expect(d.calls.filter((c) => c.startsWith("/bin/df"))).toHaveLength(1);
    expect(answer.freshness).toEqual({ age_s: 0, refreshing: false, note: null });
  });

  it("is the machine watch's reading: the same sampler, in Loomwright's words, with each process's start and command hash (D70)", async () => {
    const id = Number(store.prepare("INSERT INTO sessions (agent, status, pgid) VALUES ('wright', 'running', 10)").run().lastInsertRowid);
    const sampler = new HealthSampler(60_000, deps(KERNEL_ANSWERS));
    const source = healthWatchSource(sampler, store, () => undefined);
    const sample = await source.read();
    expect(sample).toMatchObject({ load1: 44.1, cpus: 12, mem_pressure: "busy", swap_used_mb: 2867, source: "kernel" });
    const page = await sampler.read(healthContextOf(store, undefined));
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

describe("killing a leftover (POST /health/kill and its due work)", () => {
  let tmp: string;
  let store: Store;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-health-kill-"));
    store = new Store({ dataDir: join(tmp, "data") });
  });
  afterEach(() => {
    if (store.isOpen) store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const LEAK_PS = "   10     1    10  98.0 524288 Wed Dec  9 17:00:00 2026     node vitest/dist/workers/forks.js\n";
  const LEAK_CWD = `p10\nfcwd\nn${CHECKOUT}/.claude/worktrees/leak\n`;
  const LEAK = { pid: 10, started_at: new Date(Date.UTC(2026, 11, 9, 17, 0, 0)).toISOString(), cmd_hash: commandHash("node vitest/dist/workers/forks.js") };

  /** Fake tools whose ps answer the test can change between ticks, and a signaller that records. */
  function world(psText = LEAK_PS) {
    const state = { ps: psText, now: NOW };
    const signals: string[] = [];
    const base = deps({});
    const d = {
      ...base,
      exec: (async (file: string) => (file === "/bin/ps" ? { ok: true, stdout: state.ps, message: "" } : file === "/usr/sbin/lsof" ? { ok: true, stdout: LEAK_CWD, message: "" } : { ok: false, stdout: "", message: "no" })) as ExecFn,
      now: () => new Date(state.now),
    };
    const signaller = {
      signal: (pid: number, signal: "SIGTERM" | "SIGKILL") => {
        signals.push(`${signal} ${pid}`);
        return true;
      },
    };
    return { state, signals, d, signaller };
  }

  const kctx = (): HealthContext => ({ checkouts: [CHECKOUT], sessions: [], loomwright: { status: "absent", message: "" } });
  const decide = (id: number, decision: "once" | "deny") => decideApproval(store, { id, decision, by: "owner" }, new Date(NOW));

  it("holds one card naming every field, dedupes a second ask, and signals nothing until the owner decides", async () => {
    const w = world();
    const first = await requestKill(store, LEAK, kctx(), w.d);
    expect(first).toMatchObject({ ok: true, deduped: false });
    const card = getApproval(store, first.ok ? first.approval_id : 0);
    expect(card).toMatchObject({ status: "pending", requesting_session: null, action: "Kill leftover process 10 (node)" });
    const payload = JSON.parse(card?.payload_json ?? "{}") as Record<string, unknown>;
    expect(payload).toMatchObject({ source: "health-kill", pid: 10, started_at: LEAK.started_at, cmd_hash: LEAK.cmd_hash, cpu_pct: 98, rss_mb: 512, owner: { kind: "checkout" }, loses: KILL_LOSES });
    expect(await requestKill(store, LEAK, kctx(), w.d)).toEqual({ ok: true, approval_id: first.ok ? first.approval_id : 0, deduped: true });
    expect(await settleKills(store, kctx, { ...w.d, signaller: w.signaller })).toEqual([]);
    expect(w.signals).toEqual([]);
  });

  it("the card's display names the pid, command, owner, age, CPU, memory and what is lost", () => {
    const [p] = attributeProcesses({ table: parsePs(LEAK_PS), pids: [10], cwds: parseLsofCwd(LEAK_CWD), checkouts: [CHECKOUT], sessions: [], nowMs: NOW });
    const text = killCardDisplay(p as NonNullable<typeof p>);
    for (const line of ["PID: 10", "Command: node vitest/dist/workers/forks.js", `Owner: worktree ${CHECKOUT}/.claude/worktrees/leak of ${CHECKOUT}`, "Age: 21 h", "CPU: 98.0%  Memory: 512 MB", `What is lost: ${KILL_LOSES}`]) expect(text).toContain(line);
  });

  it("refuses a process that is gone, reused, or not a leftover, with no card", async () => {
    const w = world();
    expect(await requestKill(store, { ...LEAK, pid: 11 }, kctx(), w.d)).toMatchObject({ ok: false, error: "gone" });
    expect(await requestKill(store, { ...LEAK, started_at: "2026-12-10T00:00:00.000Z" }, kctx(), w.d)).toMatchObject({ ok: false, error: "changed" });
    expect(await requestKill(store, LEAK, { ...kctx(), checkouts: [] }, w.d)).toMatchObject({ ok: false, error: "not_offered" });
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
  });

  it("on a once: re-checks, sends TERM, then KILL only after the grace and only to the same process", async () => {
    const w = world();
    const asked = await requestKill(store, LEAK, kctx(), w.d);
    const id = asked.ok ? asked.approval_id : 0;
    decide(id, "once");
    const s = { ...w.d, signaller: w.signaller };
    expect(await settleKills(store, kctx, s)).toEqual([]);
    expect(w.signals).toEqual(["SIGTERM 10"]);
    w.state.now = NOW + KILL_GRACE_MS - 1;
    expect(await settleKills(store, kctx, s)).toEqual([]);
    expect(w.signals).toEqual(["SIGTERM 10"]);
    w.state.now = NOW + KILL_GRACE_MS;
    expect(await settleKills(store, kctx, s)).toEqual([{ approval_id: id, outcome: "killed" }]);
    expect(w.signals).toEqual(["SIGTERM 10", "SIGKILL 10"]);
    // Settled once: a later tick does nothing more.
    expect(await settleKills(store, kctx, s)).toEqual([]);
    expect(recentKills(store)).toEqual([{ approval_id: id, pid: 10, status: "approved", outcome: "killed", text: expect.stringContaining("sent KILL") }]);
  });

  it("answers a second ask with the approved card until it settles, so reopening the page never doubles a kill", async () => {
    const w = world();
    const asked = await requestKill(store, LEAK, kctx(), w.d);
    const id = asked.ok ? asked.approval_id : 0;
    decide(id, "once");
    // Approved, not yet ticked: the same card, no second one.
    expect(await requestKill(store, LEAK, kctx(), w.d)).toEqual({ ok: true, approval_id: id, deduped: true });
    const s = { ...w.d, signaller: w.signaller };
    await settleKills(store, kctx, s);
    // TERM sent, waiting out the grace: still the same card.
    expect(await requestKill(store, LEAK, kctx(), w.d)).toEqual({ ok: true, approval_id: id, deduped: true });
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(1);
    expect(w.signals).toEqual(["SIGTERM 10"]);
  });

  it("settles as ended when TERM was enough, and never KILLs a pid reused by another process", async () => {
    const w = world();
    const asked = await requestKill(store, LEAK, kctx(), w.d);
    const id = asked.ok ? asked.approval_id : 0;
    decide(id, "once");
    const s = { ...w.d, signaller: w.signaller };
    await settleKills(store, kctx, s);
    // Pid 10 now belongs to a new process with another start time.
    w.state.ps = "   10     1    10   1.0  1024 Thu Dec 10 14:00:00 2026     /Applications/Other.app/Contents/MacOS/Other\n";
    w.state.now = NOW + KILL_GRACE_MS;
    expect(await settleKills(store, kctx, s)).toEqual([{ approval_id: id, outcome: "terminated" }]);
    expect(w.signals).toEqual(["SIGTERM 10"]);
  });

  it("signals nothing on a deny, or when the pid changed between the card and the yes", async () => {
    const w = world();
    const a = await requestKill(store, LEAK, kctx(), w.d);
    decide(a.ok ? a.approval_id : 0, "deny");
    const s = { ...w.d, signaller: w.signaller };
    expect(await settleKills(store, kctx, s)).toEqual([{ approval_id: a.ok ? a.approval_id : 0, outcome: "denied" }]);
    const b = await requestKill(store, LEAK, kctx(), w.d);
    decide(b.ok ? b.approval_id : 0, "once");
    w.state.ps = "   10     1    10   1.0  1024 Thu Dec 10 14:00:00 2026     /Applications/Other.app/Contents/MacOS/Other\n";
    expect(await settleKills(store, kctx, s)).toEqual([{ approval_id: b.ok ? b.approval_id : 0, outcome: "changed" }]);
    expect(w.signals).toEqual([]);
  });

  it("the route refuses a malformed body and answers 409 for a process that is not a leftover", async () => {
    const part = makeHealthPart({ deps: deps({ "/bin/ps": LEAK_PS, "/usr/sbin/lsof": LEAK_CWD }) });
    const kill = part.routes.find((r) => r.path === "/health/kill");
    const req = (body: unknown) => ({ params: {}, query: {}, body, store, now: () => new Date(NOW) }) as ContributedRouteRequest;
    expect((await kill?.handler(req({ pid: "10" })))?.status).toBe(400);
    expect((await kill?.handler(req(LEAK)))?.body).toMatchObject({ error: "not_offered" });
    store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, NULL, ?, ?)").run(CHECKOUT, "2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z");
    expect((await kill?.handler(req(LEAK)))?.body).toMatchObject({ approval_id: expect.any(Number), deduped: false });
  });

  it("names kill and hold as owner-only writes for the API server's session check, and nothing else", () => {
    expect(isHealthActionWrite("POST", "/health/kill")).toBe(true);
    expect(isHealthActionWrite("POST", "/health/hold")).toBe(true);
    for (const [method, path] of [["GET", "/health/kill"], ["GET", "/health"], ["GET", "/health/storage"], [undefined, "/health/kill"], ["POST", "/health/killx"]] as const) expect(isHealthActionWrite(method, path), `${method} ${path}`).toBe(false);
  });

  it("the route refuses a kernel session with 403 and raises no card, even for a real leftover", async () => {
    const part = makeHealthPart({ deps: deps({ "/bin/ps": LEAK_PS, "/usr/sbin/lsof": LEAK_CWD }) });
    const kill = part.routes.find((r) => r.path === "/health/kill");
    const req = (body: unknown, client: string) => ({ params: {}, query: {}, body, store, now: () => new Date(NOW), caller: { client } }) as unknown as ContributedRouteRequest;
    store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, NULL, ?, ?)").run(CHECKOUT, "2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z");
    expect(await kill?.handler(req(LEAK, "session"))).toEqual({ status: 403, body: { error: "session_refused", message: expect.any(String) } });
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
    expect(store.prepare("SELECT count(*) FROM events WHERE kind = 'health_kill_requested'").pluck().get()).toBe(0);
    // The same leftover from the app (the owner) still gets its card.
    expect((await kill?.handler(req(LEAK, "app")))?.body).toMatchObject({ approval_id: expect.any(Number), deduped: false });
  });
});

describe("the Optimise list's storage rows (GET /health/storage)", () => {
  const DIRS = [`/cache/lw/18.13.1`, `/cache/lw/18.15.0`, `/cache/lw/17.0.0`, `${CHECKOUT}/.claude/worktrees`, `${CHECKOUT}-lanes`, "/data", "/data/app", "/data/memory", "/private/tmp/claude-501"];
  const io = { isDir: (p: string) => DIRS.includes(p) || p === "/cache/lw", listDir: (p: string) => (p === "/cache/lw" ? ["18.13.1", "18.15.0", "17.0.0", "notes.txt"] : []) };
  const du = (sizes: Record<string, number | undefined>): ExecFn => async (_file, args) => {
    const kb = sizes[args[args.length - 1] ?? ""];
    return kb === undefined ? { ok: false, stdout: "", message: "du failed" } : { ok: true, stdout: `${kb}\t${args[args.length - 1]}\n`, message: "" };
  };
  const input = (over: Partial<Parameters<typeof readStorage>[0]> = {}) => ({ checkouts: [CHECKOUT], dataDir: "/data", activeInstall: "/cache/lw/18.13.1", liveVersions: ["18.15.0"], janitorStorage: true, scratchRoots: ["/private/tmp/claude-501"], ...over });

  it("ranks every known folder by size; the active and live versions are never removable, an old one goes to janitor", async () => {
    const sizes = { "/cache/lw/18.13.1": 40_960, "/cache/lw/18.15.0": 40_960, "/cache/lw/17.0.0": 30_720, [`${CHECKOUT}/.claude/worktrees`]: 2_097_152, [`${CHECKOUT}-lanes`]: 1_048_576, "/data": 10_240, "/data/app": 7_168, "/data/memory": 1_024, "/private/tmp/claude-501": undefined };
    const reading = await readStorage(input(), { exec: du(sizes), ...io, now: () => new Date(NOW) });
    expect(reading.rows.map((r) => [r.id, r.size_mb, r.action])).toEqual([
      [`worktrees:${CHECKOUT}`, 2048, "report"],
      [`lanes:${CHECKOUT}`, 1024, "janitor"],
      ["plugin-version:18.13.1", 40, "report"],
      ["plugin-version:18.15.0", 40, "report"],
      ["plugin-version:17.0.0", 30, "janitor"],
      ["studio-data:app", 7, "report"],
      // The rest of the data folder: its 10 MB less the 7 + 1 MB of its named parts.
      ["studio-data", 2, "report"],
      ["studio-data:memory", 1, "report"],
      // A folder du could not measure reads null, never 0, and sorts last.
      ["scratch:/private/tmp/claude-501", null, "report"],
    ]);
    expect(reading.rows.find((r) => r.id === "plugin-version:18.13.1")?.why).toMatch(/active install/);
    expect(reading.rows.find((r) => r.id === "plugin-version:18.15.0")?.why).toMatch(/live run/);
    expect(reading.total_mb).toBe(2048 + 1024 + 40 + 40 + 30 + 10);
    expect(reading.rows.filter((r) => r.id.startsWith("studio-data")).every((r) => r.action === "report" && /D71|uninstalling|never deletes/.test(r.why))).toBe(true);
  });

  it("reads the rest of the data folder as null, never a wrong size, when one of its parts could not be measured", async () => {
    const reading = await readStorage(input(), { exec: du({ "/data": 10_240, "/data/app": 7_168 }), ...io, now: () => new Date(NOW) });
    expect(reading.rows.find((r) => r.id === "studio-data")?.size_mb).toBeNull();
    expect(reading.rows.find((r) => r.id === "studio-data:app")?.size_mb).toBe(7);
  });

  it("offers no delete of an old version until the installed janitor reports a storage group", async () => {
    const reading = await readStorage(input({ janitorStorage: false }), { exec: du({}), ...io, now: () => new Date(NOW) });
    expect(reading.rows.find((r) => r.id === "plugin-version:17.0.0")).toMatchObject({ action: "report", why: expect.stringMatching(/no storage group yet/) });
  });

  it("reads janitor's storage group and the live versions from the store, and serves one measurement to every reader", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "studio-health-storage-"));
    const store = new Store({ dataDir: join(tmp, "data") });
    try {
      store.prepare("INSERT INTO loomwright_report_results (workspace_id, report, source, plugin_version, started_at, status, result_path) VALUES (1, 'janitor', 'contract', '18.13.1', ?, 'ok', 'loomwright-reports/1/janitor.json')").run(NOW_ISO);
      const texts: Record<string, string> = { [join(store.dataDir, "loomwright-reports/1/janitor.json")]: JSON.stringify({ groups: [{ group: "processes" }] }) };
      const read = (p: string) => texts[p];
      expect(janitorHasStorage(store, store.dataDir, read)).toBe(false);
      texts[join(store.dataDir, "loomwright-reports/1/janitor.json")] = JSON.stringify({ groups: [{ group: "storage" }] });
      expect(janitorHasStorage(store, store.dataDir, read)).toBe(true);

      store.prepare("INSERT INTO sessions (agent, status, loomwright_path) VALUES ('wright', 'running', '/cache/lw/18.15.0')").run();
      store.prepare("INSERT INTO sessions (agent, status, loomwright_path) VALUES ('old', 'completed', '/cache/lw/17.0.0')").run();
      expect(liveLoomwrightVersions(store)).toEqual(["18.15.0"]);

      const { exec, calls } = fakeExec({ "/usr/bin/du": "1024\t/x\n" });
      const part = makeHealthPart({ deps: { ...deps({}), exec }, storage: { ...io, uid: 501 } });
      const route = part.routes.find((r) => r.path === "/health/storage");
      const req = { params: {}, query: {}, body: undefined, store, now: () => new Date(NOW) } as ContributedRouteRequest;
      const first = (await route?.handler(req))?.body as { storage: { rows: unknown[] } };
      const duCalls = calls.length;
      await route?.handler(req);
      expect(calls.length).toBe(duCalls);
      await route?.handler({ ...req, query: { fresh: "1" } });
      expect(calls.length).toBeGreaterThan(duCalls);
      expect(Array.isArray(first.storage.rows)).toBe(true);
    } finally {
      store.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("Hold and Release (POST /health/hold), through Loomwright's automate-hold.sh", () => {
  let tmp: string;
  let store: Store;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-health-hold-"));
    store = new Store({ dataDir: join(tmp, "data") });
    store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, 'run-7', 1, 'wright', '/automate', ?)").run(CHECKOUT, NOW_ISO);
    store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at, settled_at) VALUES (?, 'run-1', 1, 'wright', '/automate', ?, ?)").run(CHECKOUT, NOW_ISO, NOW_ISO);
  });
  afterEach(() => {
    if (store.isOpen) store.close();
    rmSync(tmp, { recursive: true, force: true });
  });
  const SCRIPT = `${LW}/scripts/automate-hold.sh`;
  const RUN_FILE = `${CHECKOUT}/.supervisor/automate/run-7.md`;
  const lwStatus = { status: "ok", install_path: LW, version: "18.20.0" } as unknown as LoomwrightAdapterStatus;
  const reqOf = (body: unknown, client = "app") => ({ params: {}, query: {}, body, store, now: () => new Date(NOW), status: { loomwright: () => lwStatus }, caller: { client } }) as unknown as ContributedRouteRequest;

  it("is not offered while the active Loomwright has no automate-hold.sh", async () => {
    const part = makeHealthPart({ deps: deps(KERNEL_ANSWERS) });
    const hold = part.routes.find((r) => r.path === "/health/hold");
    expect((await hold?.handler(reqOf({ lane_run: 1, verb: "hold" })))?.status).toBe(409);
    const full = part.routes.find((r) => r.method === "GET" && r.path === "/health");
    expect(((await full?.handler(reqOf(undefined)))?.body as { holds: unknown[] }).holds).toEqual([]);
  });

  it("lists each unsettled linked run with its hold read from status --json", async () => {
    const d = deps({ ...KERNEL_ANSWERS, [`/bin/bash ${SCRIPT} status ${RUN_FILE} --json`]: JSON.stringify({ hold: { state: "held", by: "owner", since: NOW_ISO, reason: "load" } }) }, [SCRIPT]);
    expect(await readHolds(store, LW, d.exec)).toEqual([{ lane_run: 1, checkout: CHECKOUT, run_id: "run-7", run_file: RUN_FILE, hold: { state: "held", by: "owner", since: NOW_ISO, reason: "load" }, status_note: null }]);
    const bad = deps({ [`/bin/bash ${SCRIPT} status`]: "not json" }, [SCRIPT]);
    expect((await readHolds(store, LW, bad.exec))[0]).toMatchObject({ hold: undefined, status_note: expect.stringMatching(/no JSON/) });
  });

  it("holds and releases as the owner's command, and refuses a kernel session, a settled run and bad input", async () => {
    const d = deps({ [`/bin/bash ${SCRIPT} hold`]: "held\n", [`/bin/bash ${SCRIPT} release`]: "released\n" }, [SCRIPT]);
    const part = makeHealthPart({ deps: d });
    const hold = part.routes.find((r) => r.path === "/health/hold");
    expect((await hold?.handler(reqOf({ lane_run: 1, verb: "hold" }, "session")))?.status).toBe(403);
    expect((await hold?.handler(reqOf({ lane_run: 1, verb: "pause" })))?.status).toBe(400);
    expect((await hold?.handler(reqOf({ lane_run: 2, verb: "hold" })))?.status).toBe(404);
    expect(await hold?.handler(reqOf({ lane_run: 1, verb: "hold", reason: "load 44 on 12 cpus" }))).toEqual({ status: 200, body: { output: "held" } });
    expect(d.calls).toContain(`/bin/bash ${SCRIPT} hold ${RUN_FILE} --reason load 44 on 12 cpus --owner-command Hold run run-7 (Studio, System health)`);
    expect(await hold?.handler(reqOf({ lane_run: 1, verb: "release" }))).toEqual({ status: 200, body: { output: "released" } });
    expect(d.calls).toContain(`/bin/bash ${SCRIPT} release ${RUN_FILE} --owner-command Release run run-7 (Studio, System health)`);
  });

  it("reads each run's hold once for every reader, and again right after the owner's Hold", async () => {
    const d = deps({ ...KERNEL_ANSWERS, [`/bin/bash ${SCRIPT} status`]: JSON.stringify({ hold: { state: "none" } }), [`/bin/bash ${SCRIPT} hold`]: "held\n" }, [SCRIPT]);
    const part = makeHealthPart({ deps: d });
    const full = part.routes.find((r) => r.method === "GET" && r.path === "/health");
    const hold = part.routes.find((r) => r.path === "/health/hold");
    const statusCalls = () => d.calls.filter((c) => c.startsWith(`/bin/bash ${SCRIPT} status`)).length;
    await full?.handler(reqOf(undefined));
    await full?.handler(reqOf(undefined));
    expect(statusCalls()).toBe(1);
    await hold?.handler(reqOf({ lane_run: 1, verb: "hold" }));
    await full?.handler(reqOf(undefined));
    expect(statusCalls()).toBe(2);
  });

  it("passes on Loomwright's refusal word for word", async () => {
    const { exec } = fakeExec({});
    const part = makeHealthPart({ deps: { ...deps({}, [SCRIPT]), exec: async (f, a) => (a[1] === "hold" ? { ok: false, stdout: "", message: "run is not active" } : exec(f, a)) } });
    const hold = part.routes.find((r) => r.path === "/health/hold");
    expect(await hold?.handler(reqOf({ lane_run: 1, verb: "hold" }))).toEqual({ status: 409, body: { error: "refused", message: "run is not active" } });
  });
});
