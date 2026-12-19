// D156: the owner's one-shot relaunch of one stalled lane with Loomwright's test-integrity guard off. Never a real
// Loomwright, lane process or model: the lane script, `ps` and the install are fakes. The live case it answers:
// run automate-2026-12-17-202218 lane L7 (approval 252, "Relaunch with opt-out (Recommended)", 2026-12-19T04:43:33Z;
// approval 253 found LOOMWRIGHT_ALLOW_GATE_CONFIG_EDITS unset and lw-manager answered "Stop here").
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startApiServer } from "../src/api/index.js";
import type { ApiServer } from "../src/api/index.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import { GATE_OPTOUT_ENV, LANE_GUARD_OFF_EVENT, guardOffInputOf, guardOffOf, guardOffOutcome, isLaneGuardOffWrite, relaunchLaneGuardOff, resumeNamedBy, withoutGateOptout } from "../src/loomwright/lane-guard-off.js";
import type { GuardOffDeps } from "../src/loomwright/lane-guard-off.js";
import { tellLane } from "../src/loomwright/lane-note.js";
import { lanePage } from "../src/loomwright/lane-page.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { PsRead, ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { SessionManager } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";
import { fakeSessions, makePluginDir, startParams, stubProvider, unexpectedAbandon } from "./session-fakes.js";

const RUN = "automate-2026-12-17-202218";
const COORD = 846;
const START = "Sat Dec 19 10:17:01 2026";
const OWNER_COMMAND = "/loomwright:automate --resume automate-2026-12-17-202218";
const CONTINUE_REASON = "process gone, run file not parked, no pending question — resume once with lane-launch --continue";
const RESUME_REASON = `its driver stopped this pass (supervisor_failed_other), so a continued session only re-reads that stop — resume once with lane-launch --resume-run ${RUN}-L7`;

let env: ToolEnv;
let install: string;
const co = (): string => resolvedPath(env.checkout);
const dir = (): string => join(co(), ".supervisor", "automate");
const laneDir = (lane: string): string => join(lanesRootOf(co(), RUN), lane);

/** L5 running (a live wrapper), L6 waiting on its question, L7 stalled (its process ended, nothing pending). */
function fixture(): void {
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  const rows = [["L5", "4242"], ["L6", "51"], ["L7", "50789"]];
  writeFileSync(join(dir(), `${RUN}.lanes`), head + rows.map(([lane, pid]) => `${lane}\t${laneDir(lane as string)}\t.supervisor/requirements/${lane}.md\t${RUN}-${lane}\t${pid}\t${START}\ts-${lane}\tlaunched\t2026-12-19T04:47:01Z\t-\n`).join(""));
  mkdirSync(join(laneDir("L6"), ".supervisor", "inbox", "questions"), { recursive: true });
  writeFileSync(join(laneDir("L6"), ".supervisor", "inbox", "questions", "toolu_6.json"), "{}");
  mkdirSync(laneDir("L7"), { recursive: true });
}

const ps: PsRead = (p) => (p === 4242 ? { lstart: START, command: `bash /lw/scripts/automate-lanes.sh _lane-run ${laneDir("L5")} --owner-command x` } : undefined);

/** `lane-status --json` naming each lane's Loomwright state and reason. */
function statusJson(states: Record<string, { state: string; reason?: string }>): string {
  return JSON.stringify({ lanes: Object.entries(states).map(([lane, s]) => ({ lane, path: laneDir(lane), run_id: `${RUN}-${lane}`, state: s.state, reason: s.reason ?? "-" })) });
}

interface Call {
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv | undefined;
}

/** A fake lane script: `lane-status` answers `status`; `lane-launch` answers `launch` and records its env. */
function script(status: string, launch: { code: number | null; stdout: string } = { code: 0, stdout: "lane-launch: launched L7 (pid 9001, session s-L7) continue\n" }): { run: ScriptRun; calls: Call[] } {
  const calls: Call[] = [];
  const run: ScriptRun = async (_script, args, opts) => {
    calls.push({ args, env: opts.env });
    if (args[0] === "lane-status") return { code: 0, stdout: status, stderr: "" };
    return { code: launch.code, stdout: launch.stdout, stderr: "" };
  };
  return { run, calls };
}

/** The lane command env every kernel-run lane command starts from (here: a fresh object per call, as the real one is). */
const laneEnv = (id: number): NodeJS.ProcessEnv => ({ PATH: "/usr/bin", LANE_ENV_FOR: String(id) });

function deps(run: ScriptRun, over: Partial<GuardOffDeps> = {}): GuardOffDeps {
  return { activeInstall: () => install, envOf: laneEnv, killSwitchEngaged: () => false, now: () => new Date("2026-12-19T05:10:00Z"), run, ps, nowMs: () => Date.parse("2026-12-19T05:10:00Z"), client: "app", ...over };
}

const events = (): Record<string, unknown>[] =>
  env.store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(LANE_GUARD_OFF_EVENT).map((p) => JSON.parse(p) as Record<string, unknown>);
const launches = (calls: readonly Call[]): Call[] => calls.filter((c) => c.args[0] === "lane-launch");

beforeEach(() => {
  env = toolEnv("studio-d156-");
  mkdirSync(dir(), { recursive: true });
  install = mkdtempSync(join(tmpdir(), "studio-lw-install-"));
  env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'lw-manager', 'completed', ?)").run(COORD, env.checkout);
  env.store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', ?, ?)")
    .run(co(), RUN, COORD, OWNER_COMMAND, "2026-12-17T20:22:30Z");
  fixture();
});
afterEach(() => {
  env.close();
  rmSync(install, { recursive: true, force: true });
});

describe("the owner's yes relaunches the lane once, with the opt-out in that child's env only", () => {
  it("runs the --continue its Loomwright reason names, with LOOMWRIGHT_ALLOW_GATE_CONFIG_EDITS=1 in that one launch", async () => {
    const { run, calls } = script(statusJson({ L7: { state: "stalled", reason: CONTINUE_REASON } }));
    const before = process.env[GATE_OPTOUT_ENV];
    const out = await relaunchLaneGuardOff(env.store, env.checkout, { parent_run_id: RUN, lane: "L7" }, deps(run));
    expect(out).toEqual({ ok: true, form: "continue", line: "lane-launch: launched L7 (pid 9001, session s-L7) continue" });
    const l = launches(calls);
    expect(l).toHaveLength(1);
    expect(l[0]?.args).toEqual(["lane-launch", laneDir("L7"), "--owner-command", OWNER_COMMAND, "--continue"]);
    expect(l[0]?.env?.[GATE_OPTOUT_ENV]).toBe("1");
    expect(l[0]?.env?.LANE_ENV_FOR).toBe(String(COORD));
    // Never the kernel's own process env, and the read before the launch ran without it.
    expect(process.env[GATE_OPTOUT_ENV]).toBe(before);
    expect(calls.find((c) => c.args[0] === "lane-status")?.env?.[GATE_OPTOUT_ENV]).toBeUndefined();
    expect(events()).toEqual([
      { by: "owner", client: "app", lane_run: 1, parent_run_id: RUN, lane: "L7", form: "continue", ok: true, line: "lane-launch: launched L7 (pid 9001, session s-L7) continue" },
    ]);
  });

  it("runs --resume-run <the lane's run id> when the reason names it, and refuses a run id the lane table does not record", async () => {
    const { run, calls } = script(statusJson({ L7: { state: "stalled", reason: RESUME_REASON } }), { code: 0, stdout: `lane-launch: launched L7 (pid 9002, session s-L7) resume ${RUN}-L7\n` });
    const out = await relaunchLaneGuardOff(env.store, env.checkout, { parent_run_id: RUN, lane: "L7" }, deps(run));
    expect(out.ok).toBe(true);
    expect(launches(calls)[0]?.args).toEqual(["lane-launch", laneDir("L7"), "--owner-command", OWNER_COMMAND, "--resume-run", `${RUN}-L7`]);
    expect(launches(calls)[0]?.env?.[GATE_OPTOUT_ENV]).toBe("1");
    const other = script(statusJson({ L7: { state: "stalled", reason: `resume once with lane-launch --resume-run ${RUN}-L3` } }));
    expect(await relaunchLaneGuardOff(env.store, env.checkout, { parent_run_id: RUN, lane: "L7" }, deps(other.run))).toMatchObject({ ok: false, error: "resume_run_mismatch" });
    expect(launches(other.calls)).toHaveLength(0);
  });

  it("starts from the lane command env with any inherited opt-out dropped, and never edits that env", async () => {
    const shared: NodeJS.ProcessEnv = { PATH: "/usr/bin", [GATE_OPTOUT_ENV]: "0" };
    const { run, calls } = script(statusJson({ L7: { state: "stalled", reason: CONTINUE_REASON } }));
    await relaunchLaneGuardOff(env.store, env.checkout, { parent_run_id: RUN, lane: "L7" }, deps(run, { envOf: () => shared }));
    expect(launches(calls)[0]?.env?.[GATE_OPTOUT_ENV]).toBe("1");
    expect(shared).toEqual({ PATH: "/usr/bin", [GATE_OPTOUT_ENV]: "0" });
  });

  it("the Lanes page says the lane was relaunched with the guard off, by the owner; a refused launch shows nothing", async () => {
    const page = async (): Promise<unknown> =>
      (await lanePage(env.store, env.checkout, RUN, { run: async () => ({ code: 1, stdout: "", stderr: "not read here" }), ps, installOf: () => install, nowMs: () => Date.parse("2026-12-19T05:10:00Z") }))?.lanes.map((l) => [l.lane, l.guard_off]);
    const refused = script(statusJson({ L7: { state: "stalled", reason: CONTINUE_REASON } }), { code: 4, stdout: "lane-launch: HELD — L7 — load busy\n" });
    expect(await relaunchLaneGuardOff(env.store, env.checkout, { parent_run_id: RUN, lane: "L7" }, deps(refused.run))).toMatchObject({ ok: false, error: "lane_launch_held" });
    expect(await page()).toEqual([["L5", null], ["L6", null], ["L7", null]]);
    const { run } = script(statusJson({ L7: { state: "stalled", reason: CONTINUE_REASON } }));
    await relaunchLaneGuardOff(env.store, env.checkout, { parent_run_id: RUN, lane: "L7" }, deps(run));
    expect(await page()).toEqual([["L5", null], ["L6", null], ["L7", { at: expect.any(String), by: "owner", form: "continue" }]]);
    expect(guardOffOf(env.store, 999).size).toBe(0);
    // A later coordinator session relinks the run (an owner Resume, a wake, a recovery): the note stays (review of #545).
    env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'lw-manager', 'running', ?)").run(COORD + 1, env.checkout);
    env.store.prepare("UPDATE lane_runs SET coordinator_session = ?").run(COORD + 1);
    expect(await page()).toEqual([["L5", null], ["L6", null], ["L7", { at: expect.any(String), by: "owner", form: "continue" }]]);
  });
});

describe("it refuses, and runs no launch, for anything but a stalled lane whose resume Loomwright names", () => {
  const refusedWith = async (states: string, input: { lane: string }, over: Partial<GuardOffDeps> = {}): Promise<{ error: string | undefined; launched: number }> => {
    const { run, calls } = script(states);
    const out = await relaunchLaneGuardOff(env.store, env.checkout, { parent_run_id: RUN, ...input }, deps(run, over));
    return { error: out.ok ? undefined : out.error, launched: launches(calls).length };
  };

  it("a working lane, a lane waiting on its question, an unknown lane, a lane Loomwright does not read stalled", async () => {
    const stalledAll = statusJson({ L5: { state: "running" }, L6: { state: "awaiting_input" }, L7: { state: "stalled", reason: CONTINUE_REASON } });
    expect(await refusedWith(stalledAll, { lane: "L5" })).toEqual({ error: "lane_not_stalled", launched: 0 });
    expect(await refusedWith(stalledAll, { lane: "L6" })).toEqual({ error: "lane_not_stalled", launched: 0 });
    expect(await refusedWith(stalledAll, { lane: "L9" })).toEqual({ error: "lane_unknown", launched: 0 });
    expect(await refusedWith(statusJson({ L7: { state: "scope_hold", reason: CONTINUE_REASON } }), { lane: "L7" })).toEqual({ error: "lane_not_stalled", launched: 0 });
  });

  it("a reason that names no resume, an unreadable Loomwright read, the kill switch, a settled run", async () => {
    expect(await refusedWith(statusJson({ L7: { state: "stalled", reason: "process gone" } }), { lane: "L7" })).toEqual({ error: "resume_unnamed", launched: 0 });
    expect(await refusedWith("not json", { lane: "L7" })).toEqual({ error: "lane_status_unreadable", launched: 0 });
    expect(await refusedWith(statusJson({ L7: { state: "stalled", reason: CONTINUE_REASON } }), { lane: "L7" }, { killSwitchEngaged: () => true })).toEqual({ error: "kill_switch", launched: 0 });
    env.store.prepare("UPDATE lane_runs SET settled_at = '2026-12-19T06:00:00Z'").run();
    expect(await refusedWith(statusJson({ L7: { state: "stalled", reason: CONTINUE_REASON } }), { lane: "L7" })).toEqual({ error: "lane_run_settled", launched: 0 });
    expect(events()).toEqual([]);
  });

  it("a second relaunch of the same lane while one runs is refused, not run twice", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const calls: Call[] = [];
    const run: ScriptRun = async (_s, args, opts) => {
      calls.push({ args, env: opts.env });
      if (args[0] === "lane-status") return { code: 0, stdout: statusJson({ L7: { state: "stalled", reason: CONTINUE_REASON } }), stderr: "" };
      await gate;
      return { code: 0, stdout: "lane-launch: launched L7 (pid 9001, session s-L7) continue\n", stderr: "" };
    };
    const first = relaunchLaneGuardOff(env.store, env.checkout, { parent_run_id: RUN, lane: "L7" }, deps(run));
    await vi.waitFor(() => expect(launches(calls)).toHaveLength(1));
    expect(await relaunchLaneGuardOff(env.store, env.checkout, { parent_run_id: RUN, lane: "L7" }, deps(run))).toMatchObject({ ok: false, error: "relaunch_in_flight" });
    release();
    expect((await first).ok).toBe(true);
    expect(launches(calls)).toHaveLength(1);
  });

  it("reads Loomwright's outcomes: launched, HELD, BLOCKED, refused, unfinished", () => {
    expect(guardOffOutcome("L7", "continue", 0, "lane-launch: launched L7 (pid 1, session s) continue\n", "")).toMatchObject({ ok: true });
    expect(guardOffOutcome("L7", "continue", 4, "lane-launch: HELD — L7 — memory_pressure\n", "")).toMatchObject({ ok: false, error: "lane_launch_held" });
    expect(guardOffOutcome("L7", "continue", 3, "lane-launch: BLOCKED — L7 — no owner-invoked command — need the owner\n", "")).toMatchObject({ ok: false, error: "lane_launch_blocked" });
    expect(guardOffOutcome("L7", "continue", 1, "lane-launch: refused — L7 — already running (pid 9)\n", "")).toMatchObject({ ok: false, error: "lane_launch_refused" });
    expect(guardOffOutcome("L7", "continue", null, "", "")).toMatchObject({ ok: false, error: "lane_launch_failed" });
    // Exit 0 without the launched line is not a launch.
    expect(guardOffOutcome("L7", "continue", 0, "lane-launch: L7 — cheap removed from lane.json (--no-cheap)\n", "")).toMatchObject({ ok: false });
  });

  it("reads the resume a reason names, never a guess", () => {
    expect(resumeNamedBy(CONTINUE_REASON)).toEqual({ form: "continue" });
    expect(resumeNamedBy(RESUME_REASON)).toEqual({ form: "resume_run", runId: `${RUN}-L7` });
    expect(resumeNamedBy("process gone")).toBeUndefined();
    expect(resumeNamedBy(null)).toBeUndefined();
    expect(resumeNamedBy("resume once with lane-launch --resume-run ../etc")).toBeUndefined();
    expect(guardOffInputOf({ parent_run_id: RUN, lane: "L7" })).toEqual({ parent_run_id: RUN, lane: "L7" });
    expect(guardOffInputOf({ parent_run_id: RUN, lane: "L100" })).toMatchObject({ error: "invalid_input" });
  });
});

describe("a later resume without a new owner yes does not carry the opt-out", () => {
  it("the next kernel-run lane command after a guard-off relaunch starts from the lane command env, without it", async () => {
    const { run } = script(statusJson({ L7: { state: "stalled", reason: CONTINUE_REASON } }));
    await relaunchLaneGuardOff(env.store, env.checkout, { parent_run_id: RUN, lane: "L7" }, deps(run));
    // "Tell this lane" is the kernel's other lane-launch path; it builds its env from the same lane command env.
    const told: Call[] = [];
    const tellRun: ScriptRun = async (_s, args, opts) => {
      told.push({ args, env: opts.env });
      return { code: 0, stdout: "lane-launch: NOTE_QUEUED — L7 — note-1 — queued\n", stderr: "" };
    };
    writeFileSync(join(install, "usage.txt"), "");
    mkdirSync(join(install, "scripts"), { recursive: true });
    writeFileSync(join(install, "scripts", "automate-lanes.sh"), "#   lane-launch <lane_dir> --owner-command '<cmd>' [--resume-run <run_id> [--owner-note-file <path>] | --continue]\n");
    const out = await tellLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L7", note: "carry on" }, { activeInstall: () => install, envOf: laneEnv, killSwitchEngaged: () => false, dataDir: env.dataDir, now: () => new Date(), run: tellRun, ps });
    expect(out.ok).toBe(true);
    expect(told[0]?.env?.[GATE_OPTOUT_ENV]).toBeUndefined();
  });

  it("the session manager drops an opt-out the kernel inherited: no session and no lane command ever gets it", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "d156-manager-"));
    const store = new Store({ dataDir: join(tmp, "data") });
    try {
      const fakes = fakeSessions();
      const provider = stubProvider({ buildEnv: (base) => Object.fromEntries(Object.entries(base).filter((e): e is [string, string] => e[1] !== undefined)) });
      const manager = new SessionManager({ store, authProvider: provider, loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin", [GATE_OPTOUT_ENV]: "1" } }, fakes.deps);
      const s = await manager.startSession(startParams(tmp));
      await vi.waitFor(() => expect(manager.getSession(s.id)?.status).toBe("running"));
      expect(manager.laneCommandEnv(s.id)).not.toHaveProperty(GATE_OPTOUT_ENV);
      expect(manager.laneCommandEnv(s.id).PATH).toBe("/usr/bin");
      for (const c of fakes.calls) expect(c.options.env).not.toHaveProperty(GATE_OPTOUT_ENV);
      await manager.stopAll();
    } finally {
      store.close();
      rmSync(tmp, { recursive: true, force: true });
    }
    expect(withoutGateOptout({ A: "1", [GATE_OPTOUT_ENV]: "1" })).toEqual({ A: "1" });
  });
});

describe("a Manager answer never relaunches with the guard off", () => {
  const TOKEN = "t".repeat(32);
  let server: ApiServer;
  afterEach(async () => {
    await server.close();
  });

  it("the API server refuses the route to a kernel-started session (the Manager included), before any route runs", async () => {
    server = await startApiServer(
      {
        store: env.store,
        sessions: { stopAll: async () => [], abandonSession: unexpectedAbandon },
        loop: { start: () => {}, stop: async () => {} },
        authProviders: [stubProvider()],
        token: TOKEN,
        routes: mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).routes,
      },
      { now: () => new Date("2026-12-19T05:10:00Z") },
    );
    const res = await fetch(`http://127.0.0.1:${server.port}/loomwright/workspaces/1/lanes/guard-off-relaunch`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", [SESSION_MARKER_HEADER]: "1" },
      body: JSON.stringify({ parent_run_id: RUN, lane: "L7" }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "session_refused" });
    expect(events()).toEqual([]);
    expect(isLaneGuardOffWrite("POST", "/loomwright/workspaces/3/lanes/guard-off-relaunch")).toBe(true);
    expect(isLaneGuardOffWrite("GET", "/loomwright/workspaces/3/lanes/guard-off-relaunch")).toBe(false);
  });
});
