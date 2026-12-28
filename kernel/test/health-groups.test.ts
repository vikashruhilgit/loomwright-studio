// The processes in groups (`../src/health/groups.ts`, D227 part 2). Every tool and file is faked, so no test reads the
// machine. What must hold: a crowd is one group with its sums; "who started it" is proven or unknown; and nothing of a
// command line but a program's or script's file name leaves the kernel.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeHealthPart } from "../src/console/health.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { FOLDER_LOOKUPS_MAX, FOOTPRINT_INTERVAL_MS, GROUPS_TOP_N, GROUP_MEMBERS_MAX, GroupReader, appOf, isClaudeProgram, planGroups, programName, sessionTitle, testToolOf } from "../src/health/groups.js";
import type { GroupsReading } from "../src/health/groups.js";
import type { HealthDeps, LiveStudioSession } from "../src/health/index.js";
import { parseTopMem } from "../src/health/parse.js";
import type { PsRow } from "../src/health/parse.js";
import { Store } from "../src/store/store.js";

const NOW = Date.UTC(2026, 11, 26, 14, 0, 0);
const START = Date.UTC(2026, 11, 26, 13, 0, 0);
const CLAUDE = "/Users/o/Library/Application Support/Claude/claude-code/a/claude.app/Contents/MacOS/claude --output-format stream-json";
const APP = "/Applications/Claude.app/Contents/MacOS/Claude";
const VITEST = "node /Users/o/shop/node_modules/.bin/vitest run";
const SELF = 900;

const row = (pid: number, ppid: number, args: string, over: Partial<PsRow> = {}): PsRow => ({ pid, ppid, pgid: pid, cpu_pct: 1, rss_kb: 10 * 1024, startedAtMs: START, args, ...over });

function group(table: readonly PsRow[], over: { sessions?: readonly LiveStudioSession[]; cwds?: ReadonlyMap<number, string>; checkouts?: readonly string[]; footprints?: { atMs: number; mb: ReadonlyMap<number, number> } } = {}) {
  const plan = planGroups({ table, sessions: over.sessions ?? [], selfPid: SELF, footprints: over.footprints ?? null, nowMs: NOW });
  return { ...plan.finish(over.cwds ?? new Map(), () => null, over.checkouts ?? []), lookups: plan.lookups };
}
const short = (r: { groups: GroupsReading["groups"] }) => r.groups.map((g) => [g.kind, g.name, g.count, g.started_by.kind]);

describe("a crowd", () => {
  it("is one group with its count and sums, under the session that started it, however light each process is", () => {
    // 2026-12-26: one Claude session, 32 test runs together, none of them among the heaviest processes.
    const crowd = Array.from({ length: 32 }, (_, i) => [row(1000 + i * 3, 50, "/bin/zsh -c eval 'npx vitest run'"), row(1001 + i * 3, 1000 + i * 3, VITEST, { cpu_pct: 20 }), row(1002 + i * 3, 1001 + i * 3, "node (vitest 1)", { cpu_pct: 10 })]).flat();
    const heavy = Array.from({ length: 30 }, (_, i) => row(3000 + i, 1, `/usr/libexec/heavy${i}`, { cpu_pct: 50 + i, rss_kb: 900 * 1024 }));
    const r = group([row(10, 1, APP), row(50, 10, CLAUDE), ...crowd, ...heavy], { cwds: new Map([[50, "/Users/o/shop"], [1001, "/Users/o/shop/web"]]) });
    const tests = r.groups.find((g) => g.kind === "tests");
    expect(tests).toMatchObject({ name: "Vitest", runs: 32, count: 64, cpu_pct: 960, memory_mb: 640, memory_from: "resident", age_s: 3600, started_by: { kind: "claude_session", pid: 50, folder: "/Users/o/shop" }, folders: ["/Users/o/shop/web"] });
    expect(tests?.processes).toHaveLength(GROUP_MEMBERS_MAX);
    expect(r.groups[0]).toBe(tests);
    // Nothing is lost: what isn't listed is in `rest`.
    expect(r.groups.reduce((n, g) => n + g.count, 0) + r.rest.count).toBe(2 + 96 + 30);
    expect(r.groups.length).toBeLessThanOrEqual(1 + 2 * GROUPS_TOP_N);
    expect(r.lookups.length).toBeLessThanOrEqual(FOLDER_LOOKUPS_MAX);
  });

  it("keeps a session's own processes, its tests and the app around it apart", () => {
    const r = group([row(10, 1, APP), row(11, 10, "/Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper --type=gpu"), row(49, 10, `/Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- ${CLAUDE}`), row(50, 49, CLAUDE), row(51, 50, "npm exec some-mcp"), row(60, 50, VITEST)]);
    expect(short(r).sort()).toEqual([["app", "Claude", 3, "app"], ["session", "Claude Code", 2, "claude_session"], ["tests", "Vitest", 1, "claude_session"]]);
  });
});

describe("who started it", () => {
  it("names a live Studio session by its process group, this kernel, and a lane by its session's folder", () => {
    const sessions = [{ session_id: 7, agent: "wright", pgid: 70 }];
    const r = group([row(SELF, 1, "node /x/dist/daemon.js"), row(70, SELF, CLAUDE), row(71, 70, VITEST, { pgid: 70 }), row(80, SELF, "/bin/bash x.sh"), row(90, 80, "claude -p"), row(91, 90, VITEST)], { sessions, cwds: new Map([[90, "/Users/o/shop-lanes/run-1/L6"]]), checkouts: ["/Users/o/shop"] });
    const by = (pid: number) => r.groups.find((g) => g.processes.some((p) => p.pid === pid));
    expect(by(71)).toMatchObject({ kind: "tests", started_by: { kind: "studio_session", session_id: 7, agent: "wright" } });
    expect(by(80)).toMatchObject({ kind: "studio", count: 2, started_by: { kind: "studio" } });
    expect(by(91)).toMatchObject({ kind: "tests", started_by: { kind: "claude_session", lane: { run_id: "run-1", lane: "L6" } } });
  });

  it("says ended only when the parent and the group's leader are both gone, and unknown for anything else unproven", () => {
    const r = group([
      row(200, 1, VITEST, { pgid: 199 }), // parent and leader gone
      row(201, 200, "node (vitest 1)", { pgid: 199 }),
      row(300, 1, "/usr/libexec/watchd"), // launchd may have started it
      row(310, 1, "python3 -m pytest", { pgid: 311 }), // its group's leader still runs
      row(311, 50, "/bin/zsh"),
      row(400, 399, "/usr/local/bin/lost"), // its parent is not in the table
    ]);
    const by = (pid: number) => r.groups.find((g) => g.processes.some((p) => p.pid === pid));
    expect(by(200)).toMatchObject({ kind: "tests", count: 2, started_by: { kind: "ended" } });
    for (const pid of [300, 310, 311, 400]) expect(by(pid)?.started_by).toEqual({ kind: "unknown" });
  });

  it("never follows a parent that started after its child: that is another process under a reused pid", () => {
    const r = group([row(50, 1, CLAUDE, { startedAtMs: START + 60_000 }), row(60, 50, VITEST)]);
    expect(r.groups.find((g) => g.kind === "tests")?.started_by).toEqual({ kind: "unknown" });
  });

  it("ends on a table whose parents form a loop", () => {
    expect(group([row(5, 6, "a"), row(6, 5, "b")]).groups.reduce((n, g) => n + g.count, 0)).toBe(2);
  });

  it("in WSL2, where an /init of Windows' own adopts what is left, places it as on the Mac", () => {
    // The table of 2026-12-27 on GitHub's Windows machine: a shell in its own group started a sleeper and ended.
    const wsl = [
      row(1, 0, "/init", { pgid: 0 }),
      row(6, 1, "plan9 --control-socket 6 --log-level 4", { pgid: 0 }),
      row(307, 1, "/init"),
      row(308, 307, "/init", { pgid: 307 }),
      row(309, 308, "/bin/sh -c node inside.mjs"),
      row(310, 309, "bash -c node inside.mjs", { pgid: 309 }),
      row(SELF, 310, "node inside.mjs", { pgid: 309 }),
      row(320, 308, "sleep 314", { pgid: 319 }),
    ];
    const mac = [row(1, 0, "/sbin/launchd"), row(309, 1, "/bin/sh -c node inside.mjs"), row(310, 309, "bash -c node inside.mjs", { pgid: 309 }), row(SELF, 310, "node inside.mjs", { pgid: 309 }), row(320, 1, "sleep 314", { pgid: 319 })];
    const placed = (table: readonly PsRow[]) => short(group(table)).filter(([, name]) => name !== "init" && name !== "launchd" && name !== "plan9").sort();
    expect(placed(wsl)).toEqual(placed(mac));
    expect(placed(wsl)).toContainEqual(["program", "sleep", 1, "ended"]);
    // Windows' own helper has no process group; that says nothing of who started it.
    expect(short(group(wsl))).toContainEqual(["program", "plan9", 1, "unknown"]);
  });

  it("counts a helper left with launchd as its app only while that app is open, and an app left behind as ended", () => {
    const handler = "/Applications/Claude.app/Contents/Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler --monitor";
    expect(short(group([row(10, 1, APP), row(20, 1, handler, { pgid: 19 })]))).toEqual([["app", "Claude", 2, "app"]]);
    expect(short(group([row(20, 1, handler, { pgid: 19 })]))).toEqual([["program", "Claude", 1, "ended"]]);
    // A test's browser that outlived the test was not opened as an app.
    expect(short(group([row(30, 1, "/Users/o/pw/Chrome for Testing.app/Contents/MacOS/Chrome for Testing --headless", { pgid: 29 })]))).toEqual([["program", "Chrome for Testing", 1, "ended"]]);
  });

  it("knows Claude Code by its program, never by an argument that mentions it", () => {
    for (const yes of [CLAUDE, "claude", "claude -p", "/opt/homebrew/bin/claude --resume", "/Users/o/.local/share/claude/versions/2.1.358 -p", "node /usr/local/bin/claude"]) expect(isClaudeProgram(yes), yes).toBe(true);
    for (const no of ["/bin/cat /x/claude", "vi claude", "cat notes/claude", "/bin/zsh -c claude", `/Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- ${CLAUDE}`, APP, "/usr/bin/tail claude.app/Contents/MacOS/claude", "node claude-x.js"]) expect(isClaudeProgram(no), no).toBe(false);
  });
});

describe("what it is", () => {
  it("recognises known test tools by the program or its script, never by an argument", () => {
    const yes: [string, string][] = [
      ["node (vitest 3)", "Vitest"],
      ["/opt/homebrew/bin/node --experimental-vm-modules /a b/node_modules/jest/bin/jest.js --ci", "Jest"],
      ["node /x/node_modules/vitest/dist/workers/forks.js", "Vitest"],
      ["npm exec vitest run", "Vitest"],
      ["npx jest", "Jest"],
      ["node /x/node_modules/.bin/playwright test --workers=1", "Playwright"],
      ["node /x/node_modules/playwright/lib/common/process.js", "Playwright"],
      ["/usr/bin/python3 -m pytest -q", "pytest"],
      ["/x/.venv/bin/python /x/.venv/bin/pytest tests", "pytest"],
    ];
    for (const [args, tool] of yes) expect(testToolOf(args), args).toBe(tool);
    for (const no of ["/bin/zsh -c npx vitest run", "vi /x/node_modules/vitest/a.js", "node server.js --runner /x/node_modules/vitest/a.js", "node -e require('/x/node_modules/vitest/a')", "node /x/node_modules/.bin/playwright install", "npm run test", "node /x/node_modules/@playwright/mcp/cli.js"]) expect(testToolOf(no), no).toBeNull();
  });

  it("names a process by its app, program or script, and lets no other argument out", () => {
    const names: [string, string][] = [
      ["/Applications/Google Chrome.app/Contents/Frameworks/x.framework/Helpers/Google Chrome Helper --token=SECRET", "Google Chrome"],
      ["node --require /x/hook.js /x/dist/daemon.js SECRET", "node hook.js"],
      ["bash /x/scripts/watch.sh SECRET", "bash watch.sh"],
      ["bash -c curl -H SECRET.sh", "bash"],
      ["node -e SECRET.js", "node"],
      ["python3 SECRET", "python3"],
      ["/usr/bin/curl https://user:SECRET@host/x", "curl"],
      ["/Users/o/Library/Application Support/Foo/bin/food --key SECRET", "food"],
      ["bad\u202Ename\n", "bad name"],
    ];
    for (const [args, name] of names) expect(programName(args), args).toBe(name);
    const out = JSON.stringify(group([row(1000, 1, "/x/tool --password SECRET"), row(1001, 1, "npx vitest --api-key SECRET"), row(1002, 1, "TOKEN=SECRET")]).groups.filter((g) => g.name !== "TOKEN=SECRET"));
    expect(out).not.toContain("SECRET");
    expect(appOf("/bin/zsh -c /Applications/X.app/Contents/MacOS/X")).toBeNull();
  });
});

function fake(answers: Record<string, () => string>, over: Partial<HealthDeps> = {}): HealthDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    exec: async (file, args) => {
      calls.push(`${file} ${args.join(" ")}`);
      const out = answers[file]?.();
      return out === undefined ? { ok: false, stdout: "", message: "not found" } : { ok: true, stdout: out, message: "" };
    },
    os: { platform: "darwin", loadavg: () => [1, 1, 1], cpus: () => 12, totalmem: () => 24 * 1024 ** 3, freemem: () => 1024 ** 3, homedir: "/Users/o", tmpdir: "/private/tmp" },
    readText: () => undefined,
    fileExists: () => false,
    now: () => new Date(NOW),
    selfPid: SELF,
    ...over,
  };
}
const PS = [`   50     1    50   3.0 102400 Sat Dec 26 13:00:00 2026     ${CLAUDE}`, `   60    50    60  90.0 204800 Sat Dec 26 13:30:00 2026     ${VITEST}`, `   61   ${SELF}    61  0.0 1024 Sat Dec 26 13:59:59 2026     /bin/ps -A`].join("\n");
const TOP = "Processes: 3 total\nPhysMem: 23G used\n\nPID    MEM  \n60     350M+ \n50     1024K \n7      2G\n8 1B\n";
const TITLE = JSON.stringify({ pid: 50, procStart: "Sat Dec 26 13:00:00 2026", name: "Fix flaky\u202E tests" });

describe("the reading", () => {
  it("reads top's memory column in MB, and nothing from the lines above it", () => {
    expect([...parseTopMem(TOP)]).toEqual([[60, 350], [50, 1], [7, 2048], [8, 1 / 1048576]]);
    expect(parseTopMem("nonsense").size).toBe(0);
  });

  it("uses the system's own memory figure, kept for 30 seconds, and the resident one when top gives none", async () => {
    let now = NOW;
    const d = fake({ "/bin/ps": () => PS, "/usr/bin/top": () => TOP, "/usr/sbin/lsof": () => "p50\nfcwd\nn/Users/o/shop\n" }, { now: () => new Date(now), readText: (p) => (p === "/Users/o/.claude/sessions/50.json" ? TITLE : undefined) });
    const reader = new GroupReader(d);
    const ctx = { checkouts: [], sessions: [], loomwright: { status: "absent" as const, message: "" } };
    const r = await reader.read(ctx);
    expect(r.groups.map((g) => [g.kind, g.memory_mb, g.memory_from, g.started_by])).toEqual([
      ["tests", 350, "system", { kind: "claude_session", pid: 50, title: "Fix flaky tests", folder: "/Users/o/shop", lane: null }],
      ["session", 1, "system", { kind: "claude_session", pid: 50, title: "Fix flaky tests", folder: "/Users/o/shop", lane: null }],
    ]);
    // Its own ps is not counted.
    expect(r.rest.count).toBe(0);
    const tops = () => d.calls.filter((c) => c.startsWith("/usr/bin/top")).length;
    now += FOOTPRINT_INTERVAL_MS - 1;
    await reader.read(ctx);
    expect(tops()).toBe(1);
    now += 1;
    await reader.read(ctx);
    expect(tops()).toBe(2);
    const without = await new GroupReader(fake({ "/bin/ps": () => PS })).read(ctx);
    expect(without.groups.map((g) => [g.memory_mb, g.memory_from])).toEqual([[200, "resident"], [100, "resident"]]);
    // No tool is ever asked for an environment.
    expect(d.calls.filter((c) => c.startsWith("/bin/ps")).every((c) => !/ -\S*[eE]/.test(c))).toBe(true);
  });

  it("does not give a new process the figure of an older one with the same pid", () => {
    const footprints = { atMs: NOW - 10_000, mb: new Map([[60, 999]]) };
    expect(group([row(60, 1, "/x/new", { startedAtMs: NOW - 5_000 })], { footprints }).groups[0]).toMatchObject({ memory_mb: 10, memory_from: "resident" });
  });

  it("takes a session's title only from the file that names the same process and start", () => {
    const read = (text: string | undefined, pid = 50) => sessionTitle({ readText: () => text, os: fake({}).os }, pid, START);
    expect(read(TITLE)).toBe("Fix flaky tests");
    expect([read(undefined), read("{"), read("null"), read("7"), read(TITLE, 51), read(TITLE.replace("13:00:00", "13:00:01")), read(TITLE.replace(/"name":.*/, '"name":7}')), read(TITLE.replace(/"name":.*/, '"name":" "}'))]).toEqual(Array(8).fill(null));
  });

  it("says why there are no groups when ps fails, and never throws", async () => {
    const r = await new GroupReader(fake({})).read({ checkouts: [], sessions: [], loomwright: { status: "absent", message: "" } });
    expect(r).toMatchObject({ groups: [], rest: { count: 0 }, note: "ps gave no process table: not found" });
  });
});

describe("GET /health/groups", () => {
  it("is its own read: it never waits for Loomwright, and GET /health never pays for it", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "studio-groups-"));
    const store = new Store({ dataDir: join(tmp, "data") });
    try {
      const d = fake({ "/bin/ps": () => PS, "/usr/bin/top": () => TOP });
      const part = makeHealthPart({ deps: d });
      const req = { params: {}, query: {}, body: undefined, store, now: () => new Date(NOW) } as ContributedRouteRequest;
      const get = (path: string) => part.routes.find((r) => r.method === "GET" && r.path === path)?.handler(req);
      await get("/health");
      expect(d.calls.some((c) => c.startsWith("/usr/bin/top"))).toBe(false);
      d.calls.length = 0;
      const answer = await get("/health/groups");
      expect(answer).toMatchObject({ status: 200, body: { groups: { schema_version: 1, groups: [{ kind: "tests" }, { kind: "session" }] }, freshness: { age_s: 0, refreshing: false, note: null } } });
      expect(d.calls.map((c) => c.split(" ")[0])).toEqual(["/usr/bin/top", "/bin/ps", "/usr/sbin/lsof"]);
    } finally {
      store.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
