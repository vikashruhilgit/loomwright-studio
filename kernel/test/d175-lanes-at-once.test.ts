// D175: a project's lane count is the owner's in three places, each through Loomwright's own contract (18.34.0,
// loomwright#1274 and #1276): the "Lanes at once in a new run" default in Merging and lanes (profile key `parallel`), the
// Start page's prefill from Loomwright's `parallel-resolve` (with `--parallel 0` for one item at a time), and the Lanes
// tab's Change on a live per-PR run (`automate-lane-parallel`). The shapes are Loomwright's own, read live on
// 2026-12-22 from the installed 18.34.0 in the owner's loomwright checkout: `parallel-resolve` printed
// `parallel-resolve: none — the profile sets no lanes-at-once default (parallel: 0), so a run without --parallel is
// sequential`, `get --json` listed `"parallel": {"value": 0, "source": "default"}`, and run automate-2026-12-17-202218's
// `lane-status --json` carried `"parallel": 5`, `"run_status": "running"`, `"wave_mode": "off"`. Never a real
// Loomwright, lane process or model: the scripts, the install and the sessions are fakes.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApiServer } from "../src/api/index.js";
import type { ApiServer } from "../src/api/index.js";
import { AUTOMATE_RUN_KEY, automateRunPrompt } from "../src/automate/launch.js";
import { enqueueEvent } from "../src/loop/queue.js";
import { isParallel, runFlagsOf } from "../src/automate/run-flags.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { LoomwrightCockpitDeps } from "../src/console/loomwright.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import type { CockpitActionDef } from "../src/loomwright/actions.js";
import { cockpitActionsOf } from "../src/loomwright/actions.js";
import { parseCockpitSections, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import { HOST_LAUNCHER } from "../src/loomwright/coordinator-wake.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import { isLaneDefaultWrite, laneDefaultView, laneDefaultWriteOf, parallelPrefillOf } from "../src/loomwright/lane-default.js";
import type { LaneDefaultView } from "../src/loomwright/lane-default.js";
import { lanePage } from "../src/loomwright/lane-page.js";
import {
  LANE_PARALLEL_EVENT,
  changeLaneParallel,
  isLaneParallelWrite,
  laneParallelActionOf,
  laneParallelArgsOf,
  laneParallelInputOf,
  laneParallelOutcome,
  laneParallelViewOf,
  parallelRaisedResumed,
  runCountOf,
  wakeAfterRaise,
} from "../src/loomwright/lane-parallel.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import type { LaneParallelDeps } from "../src/loomwright/lane-parallel.js";
import { parseParallelResolve } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import type { ReportInstall } from "../src/loomwright/reports.js";
import { resolvedPath } from "../src/protected-paths.js";
import { Store } from "../src/store/store.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";
import { fakeEventSessions, stubProvider, unexpectedAbandon } from "./session-fakes.js";

const T0 = new Date("2026-12-22T10:40:00.000Z");
const RUN = "automate-2026-12-17-202218";
const COORD = 929;
const OWNER_COMMAND = "/loomwright:automate --resume automate-2026-12-17-202218";

// ---- Loomwright's answers (pure) -----------------------------------------------------------------------------------


// D175 evidence: every line below was printed by the real Loomwright 18.34.0 `lane-parallel`, with the real
// `automate-auto-resume.sh` and `LOOMWRIGHT_AUTO_RESUME_LAUNCHER=/usr/bin/true`, on 2026-12-22, in a throwaway checkout
// (HOME and the profile dir also throwaway; never a live run). Exit codes as printed. A Loomwright that changes one of
// these lines breaks this test before it breaks the owner's Change.
describe("lines a real 18.34.0 lane-parallel printed", () => {
  const RUNID = "automate-2026-12-22-090000";
  it("a raise, and the resumer's line the kernel wakes on", () => {
    const out = `lane-parallel: changed ${RUNID} from 3 to 5 — raised: up to 2 more lane(s) can start at the next fill\nlane-parallel: auto-resume: parallel_raised — resumed the coordinator (pid 99005) — the owner raised how many items run at once\n`;
    const r = laneParallelOutcome(0, out, "");
    expect(r).toMatchObject({ ok: true, from: 3, effect: "raised" });
    expect(r.ok && parallelRaisedResumed(r.woke)).toBe(true);
  });
  it("a lower and an unchanged count", () => {
    expect(laneParallelOutcome(0, `lane-parallel: changed ${RUNID} from 5 to 2 — lowered: running lanes keep running; no new lane starts while 2 or more lanes hold a slot\n`, "")).toMatchObject({ ok: true, from: 5, effect: "lowered", woke: null });
    expect(laneParallelOutcome(0, `lane-parallel: unchanged — ${RUNID} already runs 5 lanes at once\n`, "")).toMatchObject({ ok: true, effect: "unchanged" });
  });
  it("each refusal, by its code", () => {
    const refusals: [string, string][] = [
      ["invalid_count", "lane-parallel: refused invalid_count — the lane count must be a whole number 2..10 (--parallel's bound; 1 is single-lane mode), got '11'"],
      ["wave_run", "lane-parallel: refused wave_run — a wave run's lane count shapes its waves: only a per-PR run (wave_mode: off) can change it live"],
      ["run_finished", "lane-parallel: refused run_finished — the run's status is done, not running or paused — a finished run takes no new lane count"],
      ["not_a_run_file", "lane-parallel: refused not_a_run_file — not an /automate run file: /tmp/n/.supervisor/automate/automate-2026-12-22-000000.md"],
      ["in_run", "lane-parallel: refused in_run — this process runs inside an /automate run or lane (LOOMWRIGHT_RUN_ID is set); only the owner changes a run's lane count"],
    ];
    for (const [code, line] of refusals) expect(laneParallelOutcome(3, `${line}\n`, "")).toMatchObject({ ok: false, error: `lane_parallel_${code}` });
    expect(laneParallelOutcome(3, "lane-parallel: BLOCKED — no owner command — need the owner\n", "")).toMatchObject({ ok: false, error: "lane_parallel_blocked" });
  });
});
describe("parallel-resolve's line, as 18.34.0 prints it", () => {
  it("a count with its source, none with Loomwright's why, anything else unknown", () => {
    expect(parseParallelResolve("parallel-resolve: 3 (source: profile)\n")).toEqual({ kind: "count", value: 3, source: "profile" });
    expect(parseParallelResolve("parallel-resolve: 4 (source: flag)\n")).toEqual({ kind: "count", value: 4, source: "flag" });
    expect(parseParallelResolve("parallel-resolve: none — the profile sets no lanes-at-once default (parallel: 0), so a run without --parallel is sequential\n")).toEqual({
      kind: "none",
      why: "the profile sets no lanes-at-once default (parallel: 0), so a run without --parallel is sequential",
    });
    expect(parseParallelResolve("parallel-resolve: none — --parallel 0 asks for a sequential run (source: flag)")).toMatchObject({ kind: "none" });
    expect(parseParallelResolve("automate-lanes.sh: unknown subcommand parallel-resolve")).toMatchObject({ kind: "unknown" });
    expect(parseParallelResolve("parallel-resolve: 11 (source: profile)")).toMatchObject({ kind: "unknown" });
    expect(parseParallelResolve("parallel-resolve: 3 (source: elsewhere)")).toMatchObject({ kind: "unknown" });
    expect(parseParallelResolve("")).toMatchObject({ kind: "unknown" });
  });

  it("the Start prefill: only a profile count fills Parallel", () => {
    expect(parallelPrefillOf({ kind: "count", value: 3, source: "profile" }, true)).toEqual({ state: "profile", value: 3 });
    expect(parallelPrefillOf({ kind: "count", value: 3, source: "flag" }, true)).toMatchObject({ state: "none" });
    expect(parallelPrefillOf({ kind: "none", why: "wave repo" }, true)).toEqual({ state: "none", why: "wave repo" });
    expect(parallelPrefillOf({ kind: "unknown", why: "x" }, false)).toEqual({ state: "unsupported" });
    expect(parallelPrefillOf({ kind: "unknown", why: "x" }, true)).toEqual({ state: "unreadable", why: "x" });
  });

  it("--parallel 0 is a sequential run: its prompt keeps --inline-phases and the queued payload checks it", () => {
    expect(isParallel({ parallel: 0 })).toBe(false);
    expect(isParallel({ parallel: 1 })).toBe(true);
    expect(automateRunPrompt("/w/plan.md", { parallel: 0 })).toBe("/loomwright:automate --backlog /w/plan.md --parallel 0 --inline-phases");
    expect(automateRunPrompt("/w/plan.md", { parallel: 3 })).toBe("/loomwright:automate --backlog /w/plan.md --parallel 3");
    expect(runFlagsOf({ parallel: 0 }, (w) => new TypeError(w))).toEqual({ parallel: 0 });
    expect(() => runFlagsOf({ limit: 0 }, (w) => new TypeError(w))).toThrow(TypeError);
  });
});

// ---- Merging and lanes: the profile key ---------------------------------------------------------------------------------

const HOST = { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_HOST_STATE_DIR", effect: "host mode" };
const GET_REPORT = { name: "automation-profile.get", script: "scripts/automation-profile.sh", args: ["get", "--json"], schema_version: 1, host_mode_safe: true, scope: "checkout" };
const SET_ACTION = {
  name: "automation-profile.set", command: "setup", report: null, script: "scripts/automation-profile.sh", args: ["set", "--key", "<key>", "--value", "<value>", "--by", "studio"],
  effect: "local-write", manual_only: true, never_from_host: false, needs_input: ["key", "value"], refuses: "refuses … an owner-only key (risk_paths, append_files, parallel) set from inside a run or lane",
};
/** 18.34.0's `automate-lane-parallel`, as its `docs/cockpit.json` declares it. */
const LANE_PARALLEL = {
  name: "automate-lane-parallel", command: "automate", report: null, script: "scripts/automate-lanes.sh", args: ["lane-parallel", "<runfile>", "--lanes", "<lanes>", "--owner-command", "<owner_command>"],
  effect: "local-write", manual_only: true, never_from_host: false, needs_input: ["runfile", "lanes", "owner_command"], refuses: "refuses an empty owner command …",
};

let tmp: string;
let install: string;

function contract(version: string, actions: readonly Record<string, unknown>[] = [SET_ACTION]): LoomwrightContract {
  const dropped: string[] = [];
  const sections = parseCockpitSections({ reports: [GET_REPORT], actions }, install, (n) => dropped.push(n));
  expect(dropped).toEqual([]);
  return { plugin_name: "loomwright", plugin_version: version, contract_schema_version: 1, agents: [], commands: [], skills: [], result_schemas: [], hooks: [], host_switch: HOST, cockpit: { ...sections, dropped: [] } } as unknown as LoomwrightContract;
}

function profileBody(parallel?: { value: unknown; source: string }, wave = "off"): string {
  const keys: Record<string, unknown> = { merge: { value: "ask", source: "default", not_yet_read: false }, wave: { value: wave, source: "profile", not_yet_read: false } };
  if (parallel !== undefined) keys.parallel = { ...parallel, not_yet_read: false };
  return JSON.stringify({ schema_version: 1, repo: "vikashruhilgit/loomwright", advisory: null, keys });
}

describe("laneDefaultView: the key as the active install answers it", () => {
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-d175-view-"));
    install = join(tmp, "loomwright");
    mkdirSync(join(install, "scripts"), { recursive: true });
    writeFileSync(join(install, "scripts", "automation-profile.sh"), "#!/bin/bash\n");
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));
  const view = (body: string | undefined): LaneDefaultView => {
    const c = resolveCockpitContract(contract("18.34.0"));
    return laneDefaultView(c, cockpitActionsOf(c), { plugin_version: c.plugin_version, body: body === undefined ? undefined : JSON.parse(body), running: false });
  };

  it("not set reads 0 from Loomwright's default; a set count reads back as the owner's", () => {
    expect(view(profileBody({ value: 0, source: "default" }))).toMatchObject({ state: "available", value: 0, source: "default", repo: "vikashruhilgit/loomwright" });
    expect(view(profileBody({ value: 4, source: "profile" }))).toMatchObject({ state: "available", value: 4, source: "profile" });
  });

  it("an install that lists no such key is undeclared (no row); a value Studio doesn't know (1, 11, text) shows no control", () => {
    expect(view(profileBody())).toMatchObject({ state: "undeclared", why: expect.stringContaining("no lanes-at-once default") });
    for (const bad of [1, 11, "3", 2.5]) expect(view(profileBody({ value: bad, source: "profile" })).state).toBe("absent");
  });

  it("the write body takes 0 or 2..10 only, and the server guard matches only the PUT", () => {
    expect(laneDefaultWriteOf({ value: 0 })).toEqual({ value: 0 });
    expect(laneDefaultWriteOf({ value: 10 })).toEqual({ value: 10 });
    expect(laneDefaultWriteOf({ value: 1 })).toMatchObject({ error: expect.stringContaining("single-lane mode") });
    for (const bad of [11, -1, 2.5, "3", null]) expect(laneDefaultWriteOf({ value: bad })).toHaveProperty("error");
    expect(laneDefaultWriteOf([3])).toHaveProperty("error");
    expect(isLaneDefaultWrite("PUT", "/loomwright/workspaces/3/lane-default")).toBe(true);
    expect(isLaneDefaultWrite("GET", "/loomwright/workspaces/3/lane-default")).toBe(false);
    expect(isLaneDefaultWrite("PUT", "/loomwright/workspaces/3/wave-mode")).toBe(false);
  });
});

// ---- The routes: lane-default and parallel-resolve -----------------------------------------------------------------

describe("GET|PUT /loomwright/workspaces/:id/lane-default and GET …/parallel-resolve", () => {
  let store: Store;
  const unregister: (() => void)[] = [];
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-d175-routes-"));
    install = join(tmp, "loomwright");
    mkdirSync(join(install, "scripts"), { recursive: true });
    writeFileSync(join(install, "scripts", "automation-profile.sh"), "#!/bin/bash\n");
    writeFileSync(join(install, "scripts", "automate-lanes.sh"), "#!/bin/bash\n#   parallel-resolve [--flag <N>] [--root <dir>]   READ-ONLY\n");
    store = new Store({ dataDir: join(tmp, "data") });
  });
  afterEach(() => {
    for (const u of unregister.splice(0)) u();
    if (store.isOpen) store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-C", cwd, ...args], { encoding: "utf8" });
  function saved(): number {
    const path = join(tmp, "loomwright-checkout");
    mkdirSync(path, { recursive: true });
    git(path, "init", "-q", "-b", "main");
    git(path, "remote", "add", "origin", "https://github.com/vikashruhilgit/loomwright.git");
    writeFileSync(join(path, "README.md"), "hi\n");
    git(path, "add", "README.md");
    git(path, "commit", "-q", "-m", "init");
    return store.prepare<[string, string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?) RETURNING id").pluck().get(path, "vikashruhilgit/loomwright", T0.toISOString(), T0.toISOString()) as number;
  }

  interface FakeLw {
    parallel: { value: number; source: string } | undefined;
    wave: string;
    sets: (readonly string[])[];
    resolves: { args: readonly string[]; cwd: string }[];
    resolveLine: string;
  }
  function register(lw: FakeLw, over: Partial<LoomwrightCockpitDeps> = {}): void {
    const fake = fakeEventSessions({ firstId: 500 });
    unregister.push(
      registerLoomwrightCockpit(store, {
        now: () => T0, sessions: fake.sessions, wrightSettings: () => ({ model: "claude-test-model", permissionMode: "default" }), baseEnv: {}, homeDir: () => tmp,
        resolveInstall: (): ReportInstall => ({ installPath: install, contract: contract("18.34.0") }),
        reportRunner: async () => profileBody(lw.parallel, lw.wave),
        guardedRunner: async (_s, args) => {
          lw.sets.push(args);
          lw.parallel = { value: Number(args[args.indexOf("--value") + 1]), source: "profile" };
          return "";
        },
        parallelResolveRunner: async (_s, args, opts) => {
          lw.resolves.push({ args, cwd: opts.cwd });
          return { code: 0, stdout: lw.resolveLine, stderr: "" };
        },
        setupRunner: async () => "", gh: async () => "{}", readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }), killSwitchEngaged: () => false,
        ...over,
      }),
    );
  }
  const fresh = (over: Partial<FakeLw> = {}): FakeLw => ({ parallel: { value: 0, source: "default" }, wave: "off", sets: [], resolves: [], resolveLine: "parallel-resolve: none — the profile sets no lanes-at-once default (parallel: 0), so a run without --parallel is sequential\n", ...over });
  function route(method: string, path: string): (r: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
    const found = loomwrightPart.routes.find((r) => r.method === method && r.path === path);
    if (found === undefined) throw new Error(`no route ${method} ${path}`);
    return found.handler as (r: ContributedRouteRequest) => Promise<ContributedRouteResponse>;
  }
  const req = (id: number, extra: Partial<ContributedRouteRequest> = {}): ContributedRouteRequest => ({ params: { id: String(id) }, query: {}, body: undefined, store, now: () => T0, ...extra }) as ContributedRouteRequest;
  async function settled(id: number): Promise<{ parallel: LaneDefaultView; wave: { state: string; value?: string } }> {
    for (let i = 0; i < 50; i++) {
      const got = (await route("GET", "/loomwright/workspaces/:id/lane-default")(req(id))).body as { parallel: LaneDefaultView; wave: { state: string; value?: string } };
      if (got.parallel.state !== "reading" && got.wave.state !== "reading") return got;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("still reading");
  }

  it("reads not set with the wave switch, and the owner's Save runs the set action with the count and reads it back", async () => {
    const lw = fresh();
    register(lw);
    const id = saved();
    expect(await settled(id)).toMatchObject({ parallel: { state: "available", value: 0, source: "default" }, wave: { state: "available", value: "off" } });
    const put = await route("PUT", "/loomwright/workspaces/:id/lane-default")(req(id, { body: { value: 3 } }));
    expect(put.status).toBe(200);
    expect(lw.sets).toEqual([["set", "--key", "parallel", "--value", "3", "--by", "studio"]]);
    expect(put.body).toMatchObject({ ok: true, run: { action: "automation-profile.set", status: "done" }, parallel: { state: "available", value: 3, source: "profile" } });
    // Back to not set: 0.
    expect((await route("PUT", "/loomwright/workspaces/:id/lane-default")(req(id, { body: { value: 0 } }))).status).toBe(200);
    expect(lw.sets.at(-1)).toEqual(["set", "--key", "parallel", "--value", "0", "--by", "studio"]);
  });

  it("a kernel-started session is refused, 1 is refused, and an install that lists no key refuses the Save: nothing runs", async () => {
    const lw = fresh();
    register(lw);
    const id = saved();
    await settled(id);
    expect((await route("PUT", "/loomwright/workspaces/:id/lane-default")(req(id, { body: { value: 3 }, caller: { client: "session" } } as Partial<ContributedRouteRequest>))).status).toBe(403);
    expect((await route("PUT", "/loomwright/workspaces/:id/lane-default")(req(id, { body: { value: 1 } }))).status).toBe(400);
    expect(lw.sets).toEqual([]);
  });

  it("an install without the key reads undeclared and refuses the Save", async () => {
    const lw = fresh({ parallel: undefined });
    register(lw);
    const id = saved();
    expect((await settled(id)).parallel).toMatchObject({ state: "undeclared" });
    expect((await route("PUT", "/loomwright/workspaces/:id/lane-default")(req(id, { body: { value: 3 } }))).status).toBe(409);
    expect(lw.sets).toEqual([]);
  });

  it("the prefill runs Loomwright's own reader in the checkout, read-only, and answers its line", async () => {
    const lw = fresh({ resolveLine: "parallel-resolve: 3 (source: profile)\n" });
    register(lw);
    const id = saved();
    const got = await route("GET", "/loomwright/workspaces/:id/parallel-resolve")(req(id));
    expect(got.body).toMatchObject({ prefill: { state: "profile", value: 3 } });
    expect(lw.resolves).toEqual([{ args: ["parallel-resolve"], cwd: join(tmp, "loomwright-checkout") }]);
    lw.resolveLine = "parallel-resolve: none — the profile sets no lanes-at-once default (parallel: 0), so a run without --parallel is sequential\n";
    expect((await route("GET", "/loomwright/workspaces/:id/parallel-resolve")(req(id))).body).toMatchObject({ prefill: { state: "none" } });
    lw.resolveLine = "garbage";
    expect((await route("GET", "/loomwright/workspaces/:id/parallel-resolve")(req(id))).body).toMatchObject({ prefill: { state: "unreadable" } });
  });

  it("an install whose lane script has no parallel-resolve is unsupported, and nothing runs", async () => {
    writeFileSync(join(install, "scripts", "automate-lanes.sh"), "#!/bin/bash\n# init-check only\n");
    const lw = fresh();
    register(lw);
    const id = saved();
    expect((await route("GET", "/loomwright/workspaces/:id/parallel-resolve")(req(id))).body).toMatchObject({ prefill: { state: "unsupported" } });
    expect(lw.resolves).toEqual([]);
  });
});

// ---- The Lanes tab's Change ----------------------------------------------------------------------------------------

function laneParallel(over: Partial<CockpitActionDef> = {}): CockpitActionDef {
  return {
    name: "automate-lane-parallel", kind: "action", effect: "local-write", exclusive: false, interactive: false, manual_only: true, never_from_host: false, secret_input: false,
    needs_input: ["runfile", "lanes", "owner_command"], blocked_scripts: [], handled_by: null, source: null,
    script: "scripts/automate-lanes.sh", args_template: [...LANE_PARALLEL.args], report: null, refuses: LANE_PARALLEL.refuses, declaration: null,
    ...over,
  } as CockpitActionDef;
}

/** The live run's `lane-status --json`, at its parent level (as read 2026-12-22). */
const statusDoc = (over: Record<string, unknown> = {}): string => JSON.stringify({ schema_version: 1, parent_run_id: RUN, wave_mode: "off", run_status: "running", active: true, parallel: 5, lanes: [], ...over });

describe("reading the count and Loomwright's contract", () => {
  it("the declared action only as Studio can run it", () => {
    expect(laneParallelActionOf([laneParallel()])?.name).toBe("automate-lane-parallel");
    expect(laneParallelActionOf([laneParallel({ manual_only: false })])).toBeUndefined();
    expect(laneParallelActionOf([laneParallel({ kind: "command" })])).toBeUndefined();
    expect(laneParallelActionOf([laneParallel({ needs_input: ["runfile", "lanes", "owner_command", "via"] })])).toBeUndefined();
    expect(laneParallelActionOf([laneParallel({ args_template: ["lane-parallel", "<runfile>", "--via", "<via>"] })])).toBeUndefined();
    expect(laneParallelArgsOf(LANE_PARALLEL.args, { runfile: "/c/r.md", lanes: "3", owner_command: OWNER_COMMAND })).toEqual(["lane-parallel", "/c/r.md", "--lanes", "3", "--owner-command", OWNER_COMMAND]);
  });

  it("the parent-level count, status and wave mode, and when Change is offered", () => {
    const read = runCountOf(statusDoc());
    expect(read).toEqual({ parallel: 5, run_status: "running", wave_mode: "off" });
    const ok = { read, settled: false, declared: true, ownerCommand: true };
    expect(laneParallelViewOf(ok)).toEqual({ value: 5, changeable: true, why: null, min: 2, max: 10 });
    expect(laneParallelViewOf({ ...ok, read: runCountOf(statusDoc({ run_status: "paused" })) })?.changeable).toBe(true);
    const why = (o: Partial<typeof ok>): string | null | undefined => laneParallelViewOf({ ...ok, ...o })?.why;
    expect(why({ read: runCountOf(statusDoc({ run_status: "done" })) })).toMatch(/only a running or paused run/);
    expect(why({ read: runCountOf(statusDoc({ wave_mode: "on" })) })).toMatch(/wave PRs/);
    expect(why({ read: runCountOf(statusDoc({ parallel: 1 })) })).toMatch(/runs one lane/);
    expect(why({ settled: true })).toMatch(/finished/);
    expect(why({ ownerCommand: false })).toMatch(/no command recorded/);
    expect(why({ declared: false })).toMatch(/update Loomwright/);
    // Unread or no count: nothing shown.
    expect(laneParallelViewOf({ ...ok, read: runCountOf(statusDoc({ parallel: null })) })).toBeNull();
    expect(laneParallelViewOf({ ...ok, read: runCountOf("not json") })).toBeNull();
    expect(laneParallelViewOf({ ...ok, read: runCountOf(JSON.stringify({ parallel: 3 })) })).toBeNull();
  });

  it("Loomwright's outcomes and refusals in the owner's words", () => {
    expect(laneParallelOutcome(0, `lane-parallel: changed ${RUN} from 5 to 7 — raised: up to 2 more lane(s) can start at the next fill\nlane-parallel: auto-resume: parallel_raised — resumed the coordinator (pid 4242) — raised 5 → 7\n`, "")).toEqual({
      ok: true, line: `lane-parallel: changed ${RUN} from 5 to 7 — raised: up to 2 more lane(s) can start at the next fill`, from: 5, effect: "raised", woke: "auto-resume: parallel_raised — resumed the coordinator (pid 4242) — raised 5 → 7",
    });
    expect(laneParallelOutcome(0, `lane-parallel: changed ${RUN} from 5 to 3 — lowered: running lanes keep running; no new lane starts while 3 or more lanes hold a slot\n`, "")).toMatchObject({ ok: true, from: 5, effect: "lowered", woke: null });
    expect(laneParallelOutcome(0, `lane-parallel: unchanged — ${RUN} already runs 5 lanes at once\n`, "")).toMatchObject({ ok: true, effect: "unchanged", from: null });
    expect(laneParallelOutcome(3, "lane-parallel: refused wave_run — the run builds wave PRs\n", "")).toMatchObject({ ok: false, error: "lane_parallel_wave_run", message: expect.stringContaining("wave PRs") });
    expect(laneParallelOutcome(3, "lane-parallel: refused run_busy — the run lock stayed busy\n", "")).toMatchObject({ ok: false, error: "lane_parallel_run_busy", message: expect.stringContaining("Try again") });
    expect(laneParallelOutcome(3, "lane-parallel: refused brand_new — something\n", "")).toMatchObject({ ok: false, error: "lane_parallel_brand_new", message: "Loomwright refused (brand_new): something." });
    expect(laneParallelOutcome(3, "lane-parallel: BLOCKED — no owner command — need the owner\n", "")).toMatchObject({ ok: false, error: "lane_parallel_blocked" });
    expect(laneParallelOutcome(null, "", "")).toMatchObject({ ok: false, error: "lane_parallel_failed" });
    expect(laneParallelOutcome(2, "", "usage: lane-parallel <runfile> --lanes N\n")).toMatchObject({ ok: false, error: "lane_parallel_refused" });
    expect(parallelRaisedResumed("auto-resume: parallel_raised — resumed the coordinator (pid 4242) — raised")).toBe(true);
    expect(parallelRaisedResumed("auto-resume: held — parallel_raised: driver live")).toBe(false);
    expect(laneParallelInputOf({ parent_run_id: RUN, lanes: 7 })).toEqual({ parent_run_id: RUN, lanes: 7 });
    for (const lanes of [1, 11, 2.5, "3"]) expect(laneParallelInputOf({ parent_run_id: RUN, lanes })).toMatchObject({ error: "invalid_input" });
    expect(laneParallelInputOf({ parent_run_id: "../x", lanes: 3 })).toMatchObject({ error: "invalid_input" });
    expect(isLaneParallelWrite("POST", "/loomwright/workspaces/3/lanes/parallel")).toBe(true);
    expect(isLaneParallelWrite("GET", "/loomwright/workspaces/3/lanes/parallel")).toBe(false);
  });
});

describe("the owner's Change of a live run's lanes at once", () => {
  let env: ToolEnv;
  let lwInstall: string;
  const co = (): string => resolvedPath(env.checkout);
  interface Call {
    readonly script: string;
    readonly args: readonly string[];
    readonly env: NodeJS.ProcessEnv | undefined;
  }
  function script(stdout: string, code: number | null = 0): { run: ScriptRun; calls: Call[] } {
    const calls: Call[] = [];
    return { calls, run: async (s, args, opts) => (calls.push({ script: s, args, env: opts.env }), { code, stdout, stderr: "" }) };
  }
  const wakes: string[] = [];
  function deps(run: ScriptRun, over: Partial<LaneParallelDeps> = {}): LaneParallelDeps {
    return {
      run, target: () => ({ installPath: lwInstall, actions: [laneParallel()] }), envOf: (id) => ({ PATH: "/usr/bin", LANE_ENV_FOR: String(id) }), killSwitchEngaged: () => false, now: () => T0,
      wake: (_r, woke) => (wakes.push(woke), "woke: queue 77"), client: "app", ...over,
    };
  }
  const events = (): Record<string, unknown>[] => env.store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(LANE_PARALLEL_EVENT).map((p) => JSON.parse(p) as Record<string, unknown>);
  const change = (d: LaneParallelDeps, lanes = 7) => changeLaneParallel(env.store, env.checkout, { parent_run_id: RUN, lanes }, d);

  beforeEach(() => {
    wakes.length = 0;
    env = toolEnv("studio-d175-");
    mkdirSync(join(co(), ".supervisor", "automate"), { recursive: true });
    lwInstall = mkdtempSync(join(tmpdir(), "studio-lw-install-"));
    mkdirSync(join(lwInstall, "scripts"), { recursive: true });
    writeFileSync(join(lwInstall, "scripts", "automate-lanes.sh"), "#!/bin/bash\n");
    env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'lw-manager', 'completed', ?)").run(COORD, env.checkout);
    env.store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', ?, ?)")
      .run(co(), RUN, COORD, OWNER_COMMAND, "2026-12-17T20:22:30Z");
  });
  afterEach(() => {
    env.close();
    rmSync(lwInstall, { recursive: true, force: true });
  });

  it("a raise runs the declared action's own args under the run's lane env with the kernel as host launcher, and queues the one resume", async () => {
    const { run, calls } = script(`lane-parallel: changed ${RUN} from 5 to 7 — raised: up to 2 more lane(s) can start at the next fill\nlane-parallel: auto-resume: parallel_raised — resumed the coordinator (pid 4242) — raised 5 → 7\n`);
    const out = await change(deps(run));
    expect(out).toMatchObject({ ok: true, from: 5, to: 7, effect: "raised", wake: "woke: queue 77" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.script).toBe(join(lwInstall, "scripts", "automate-lanes.sh"));
    expect(calls[0]?.args).toEqual(["lane-parallel", join(co(), ".supervisor", "automate", `${RUN}.md`), "--lanes", "7", "--owner-command", OWNER_COMMAND]);
    expect(calls[0]?.env).toMatchObject({ LANE_ENV_FOR: String(COORD), LOOMWRIGHT_AUTO_RESUME_LAUNCHER: HOST_LAUNCHER });
    expect(wakes).toEqual(["auto-resume: parallel_raised — resumed the coordinator (pid 4242) — raised 5 → 7"]);
    expect(events()).toEqual([expect.objectContaining({ by: "owner", client: "app", action: "automate-lane-parallel", parent_run_id: RUN, from: 5, to: 7, ok: true, effect: "raised", wake: "woke: queue 77" })]);
  });

  it("a lower stops nothing and wakes nothing; a raise Loomwright held queues no resume", async () => {
    expect(await change(deps(script(`lane-parallel: changed ${RUN} from 5 to 3 — lowered: running lanes keep running; no new lane starts while 3 or more lanes hold a slot\n`).run), 3)).toMatchObject({ ok: true, effect: "lowered", wake: null });
    expect(await change(deps(script(`lane-parallel: changed ${RUN} from 3 to 6 — raised: up to 3 more lane(s) can start at the next fill\nlane-parallel: auto-resume: held — parallel_raised: another driver is live\n`).run), 6)).toMatchObject({ ok: true, effect: "raised", wake: "loomwright_held" });
    expect(wakes).toEqual([]);
  });

  it("Loomwright's refusal is shown and recorded; nothing is woken", async () => {
    const out = await change(deps(script("lane-parallel: refused wave_run — the run builds wave PRs\n", 3).run));
    expect(out).toMatchObject({ ok: false, error: "lane_parallel_wave_run" });
    expect(events()).toEqual([expect.objectContaining({ ok: false, error: "lane_parallel_wave_run", to: 7 })]);
    expect(wakes).toEqual([]);
  });

  it("refused before Loomwright runs, recording nothing: kill switch, undeclared action, unknown or settled run, no owner command", async () => {
    const { run, calls } = script("never");
    expect(await change(deps(run, { killSwitchEngaged: () => true }))).toMatchObject({ ok: false, error: "kill_switch" });
    expect(await change(deps(run, { target: () => ({ installPath: lwInstall, actions: [] }) }))).toMatchObject({ ok: false, error: "action_undeclared" });
    expect(await changeLaneParallel(env.store, env.checkout, { parent_run_id: "automate-2026-01-01-000000", lanes: 3 }, deps(run))).toMatchObject({ ok: false, error: "lane_run_unknown" });
    env.store.prepare("UPDATE lane_runs SET owner_command = '' WHERE parent_run_id = ?").run(RUN);
    expect(await change(deps(run))).toMatchObject({ ok: false, error: "owner_command_unknown" });
    env.store.prepare("UPDATE lane_runs SET owner_command = ?, settled_at = ? WHERE parent_run_id = ?").run(OWNER_COMMAND, T0.toISOString(), RUN);
    expect(await change(deps(run))).toMatchObject({ ok: false, error: "lane_run_settled" });
    expect(calls).toEqual([]);
    expect(events()).toEqual([]);
  });

  it("one Change per run at a time", async () => {
    let release: () => void = () => undefined;
    const slow: ScriptRun = () => new Promise((done) => { release = () => done({ code: 0, stdout: `lane-parallel: unchanged — ${RUN} already runs 7 lanes at once\n`, stderr: "" }); });
    const first = change(deps(slow));
    await new Promise((r) => setTimeout(r, 0));
    expect(await change(deps(slow))).toMatchObject({ ok: false, error: "change_in_flight" });
    release();
    expect(await first).toMatchObject({ ok: true, effect: "unchanged" });
  });

  it("a resumed raise queues one coordinator wake owned by lane_parallel; a live coordinator or the kill switch records the unused claim", () => {
    writeFileSync(join(co(), ".supervisor", "automate", `${RUN}.md`), `# Automate Run: x\n## Status: running\n`);
    // The run's coordinator, as the kernel launched it: a page run's backlog launch, ended.
    const launch = { kind: "backlog", repo: "vikashruhilgit/loomwright", backlog: join(co(), "plan.md"), checkout: co(), workspace_id: null, playbook: null, playbook_version: null, task: null, source_session: null, started_by: "owner" };
    const q = enqueueEvent(env.store, { kind: "message", payload: { agent: "lw-manager", [AUTOMATE_RUN_KEY]: launch } }, T0).id;
    env.store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
    env.store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: COORD }));
    const row = env.store.prepare<[], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs").get() as LaneRunRow;
    const woke = "auto-resume: parallel_raised — resumed the coordinator (pid 4242) — raised 5 → 7";
    expect(wakeAfterRaise(env.store, row, woke, { getSession: () => ({ status: "running" }), killSwitchEngaged: () => false, now: () => T0 })).toBe("blocked: coordinator_live");
    expect(wakeAfterRaise(env.store, row, woke, { getSession: () => ({ status: "completed" }), killSwitchEngaged: () => true, now: () => T0 })).toBe("blocked: kill_switch");
    const queued = wakeAfterRaise(env.store, row, woke, { getSession: () => ({ status: "completed" }), killSwitchEngaged: () => false, now: () => T0 });
    expect(queued).toMatch(/^woke: queue \d+$/);
    const wake = env.store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'coordinator_wake' ORDER BY id DESC LIMIT 1").pluck().get();
    expect(JSON.parse(wake as string)).toMatchObject({ owner: "lane_parallel", by: "lane_parallel", parent_run_id: RUN, lines: [woke] });
  });

  it("the Lanes page carries the count, offers Change only where Loomwright takes it, and shows the newest Change", async () => {
    const page = async (doc: string, declared = true) =>
      lanePage(env.store, env.checkout, RUN, { run: async (_s, args) => (args[0] === "lane-status" && !args.includes("--inbox") ? { code: 0, stdout: doc, stderr: "" } : { code: 0, stdout: JSON.stringify({ questions: [] }), stderr: "" }), ps: () => undefined, installOf: () => lwInstall, laneParallelDeclared: () => declared });
    expect((await page(statusDoc()))?.lanes_at_once).toEqual({ value: 5, changeable: true, why: null, min: 2, max: 10 });
    expect((await page(statusDoc({ wave_mode: "on" })))?.lanes_at_once).toMatchObject({ changeable: false, why: expect.stringContaining("wave PRs") });
    expect((await page(statusDoc(), false))?.lanes_at_once).toMatchObject({ changeable: false });
    expect((await page(statusDoc({ parallel: null })))?.lanes_at_once).toBeNull();
    expect((await page(statusDoc()))?.lanes_at_once_last).toBeNull();
    await change(deps(script(`lane-parallel: changed ${RUN} from 5 to 7 — raised: up to 2 more lane(s) can start at the next fill\n`).run));
    expect((await page(statusDoc({ parallel: 7 })))?.lanes_at_once_last).toMatchObject({ ok: true, from: 5, to: 7, said: expect.stringContaining("from 5 to 7") });
  });
});

describe("only the owner sets or changes the count: every kernel-started session is refused at the API server", () => {
  const TOKEN = "t".repeat(32);
  let server: ApiServer;
  let env: ToolEnv;
  beforeEach(() => {
    env = toolEnv("studio-d175-api-");
  });
  afterEach(async () => {
    await server.close();
    env.close();
  });

  it("PUT …/lane-default and POST …/lanes/parallel answer 403 session_refused before any route runs", async () => {
    server = await startApiServer(
      { store: env.store, sessions: { stopAll: async () => [], abandonSession: unexpectedAbandon }, loop: { start: () => {}, stop: async () => {} }, authProviders: [stubProvider()], token: TOKEN, routes: mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).routes },
      { now: () => T0 },
    );
    for (const [method, path, body] of [
      ["PUT", "/loomwright/workspaces/1/lane-default", { value: 3 }],
      ["POST", "/loomwright/workspaces/1/lanes/parallel", { parent_run_id: RUN, lanes: 7 }],
    ] as const) {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", [SESSION_MARKER_HEADER]: "1" }, body: JSON.stringify(body) });
      expect(res.status, path).toBe(403);
      expect(await res.json()).toMatchObject({ error: "session_refused" });
    }
  });
});
