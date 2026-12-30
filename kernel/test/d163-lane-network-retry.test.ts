// D163: a lane whose drain stopped because GitHub could not be reached. Studio reads Loomwright's `escalation` +
// `network_retry` (Loomwright PR #1258), says so on the lane, and gives the owner Retry: Loomwright's own
// `lane-launch --resume-run`. Never a real Loomwright, lane process or model: the lane script, `ps` and the install are
// fakes. The live case it answers: run automate-2026-12-17-202218 lane L6 (PR vikashruhilgit/loomwright#1253), whose
// `pr-claim.sh renew-if-due` exited 12 with `unreadable reason=error connecting to api.github.com` and parked for ~6 h.
import { recordResume, resumesOf } from "../src/approvals/setup-state.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startApiServer } from "../src/api/index.js";
import type { ApiServer } from "../src/api/index.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import { GATE_OPTOUT_ENV } from "../src/loomwright/lane-guard-off.js";
import { LANE_NETWORK_RETRY_EVENT, isLaneNetworkRetryWrite, laneNetworkOf, networkRetryInputOf, networkRetryOf, networkRetryOutcome, retryLaneNetwork } from "../src/loomwright/lane-network-retry.js";
import type { NetworkRetryDeps } from "../src/loomwright/lane-network-retry.js";
import { lanePage } from "../src/loomwright/lane-page.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { PsRead, ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";
import { stubProvider, unexpectedAbandon } from "./session-fakes.js";

const RUN = "automate-2026-12-17-202218";
const COORD = 846;
const START = "Sat Dec 19 10:17:01 2026";
const OWNER_COMMAND = "/loomwright:automate --resume automate-2026-12-17-202218";
const L6_ERROR = "pr-claim.sh renew-if-due exited 12: unreadable reason=error connecting to api.github.com";
const LAUNCHED = `lane-launch: launched L6 (pid 9101, session s-L6) resume ${RUN}-L6\n`;

let env: ToolEnv;
let install: string;
const co = (): string => resolvedPath(env.checkout);
const dir = (): string => join(co(), ".supervisor", "automate");
const laneDir = (lane: string): string => join(lanesRootOf(co(), RUN), lane);

/** L5 running (a live wrapper), L6 parked (its process ended, nothing pending), L7 waiting on its question. */
function fixture(): void {
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  const rows = [["L5", "4242"], ["L6", "50789"], ["L7", "51"]];
  writeFileSync(join(dir(), `${RUN}.lanes`), head + rows.map(([lane, pid]) => `${lane}\t${laneDir(lane as string)}\t.supervisor/requirements/${lane}.md\t${RUN}-${lane}\t${pid}\t${START}\ts-${lane}\tlaunched\t2026-12-19T04:47:01Z\t-\n`).join(""));
  mkdirSync(laneDir("L6"), { recursive: true });
  mkdirSync(join(laneDir("L7"), ".supervisor", "inbox", "questions"), { recursive: true });
  writeFileSync(join(laneDir("L7"), ".supervisor", "inbox", "questions", "toolu_7.json"), "{}");
}

const ps: PsRead = (p) => (p === 4242 ? { lstart: START, command: `bash /lw/scripts/automate-lanes.sh _lane-run ${laneDir("L5")} --owner-command x` } : undefined);

type Esc = { cause: string; check?: string; sha?: string; error?: string } | null;
type Net = { used: number; max: number; state: string } | null;

/** `lane-status --json` with each lane's state and, as Loomwright #1258 writes them, `escalation` and `network_retry`. */
function statusJson(lanes: Record<string, { state: string; escalation?: Esc; network_retry?: Net }>): string {
  return JSON.stringify({
    lanes: Object.entries(lanes).map(([lane, s]) => ({
      lane, path: laneDir(lane), run_id: `${RUN}-${lane}`, state: s.state, reason: "-",
      ...("escalation" in s ? { escalation: s.escalation } : {}), ...("network_retry" in s ? { network_retry: s.network_retry } : {}),
    })),
  });
}

/** L6 as it parks under the fix: escalated network on the claim renewal, `used` of 3 automatic retries spent. */
const l6Parked = (state: "waiting" | "exhausted", used: number): string =>
  statusJson({ L6: { state: "escalated", escalation: { cause: "network", check: "pr-claim.sh renew-if-due", sha: "abc1234", error: L6_ERROR }, network_retry: { used, max: 3, state } } });

interface Call {
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv | undefined;
}

function script(status: string, launch: { code: number | null; stdout: string } = { code: 0, stdout: LAUNCHED }): { run: ScriptRun; calls: Call[] } {
  const calls: Call[] = [];
  const run: ScriptRun = async (_script, args, opts) => {
    calls.push({ args, env: opts.env });
    if (args[0] === "lane-status") return { code: 0, stdout: status, stderr: "" };
    return { code: launch.code, stdout: launch.stdout, stderr: "" };
  };
  return { run, calls };
}

const laneEnv = (id: number): NodeJS.ProcessEnv => ({ PATH: "/usr/bin", LANE_ENV_FOR: String(id), [GATE_OPTOUT_ENV]: "1" });

function deps(run: ScriptRun, over: Partial<NetworkRetryDeps> = {}): NetworkRetryDeps {
  return { activeInstall: () => install, envOf: laneEnv, killSwitchEngaged: () => false, now: () => new Date("2026-12-19T05:10:00Z"), run, ps, nowMs: () => Date.parse("2026-12-19T05:10:00Z"), client: "app", ...over };
}

const events = (): Record<string, unknown>[] =>
  env.store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(LANE_NETWORK_RETRY_EVENT).map((p) => JSON.parse(p) as Record<string, unknown>);
const launches = (calls: readonly Call[]): Call[] => calls.filter((c) => c.args[0] === "lane-launch");

beforeEach(() => {
  env = toolEnv("studio-d163-");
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

describe("Studio reads Loomwright's network state, and only when Loomwright reports it", () => {
  it("reads the parked and the retrying states, with the failing call and its line", () => {
    expect(laneNetworkOf({ escalation: { cause: "network", check: "pr-claim.sh renew-if-due", error: L6_ERROR }, network_retry: { used: 1, max: 3, state: "waiting" } })).toEqual({ state: "waiting", used: 1, max: 3, step: "pr-claim.sh renew-if-due", error: L6_ERROR });
    expect(laneNetworkOf({ escalation: { cause: "network", check: "gh pr view" }, network_retry: { used: 3, max: 3, state: "exhausted" } })).toEqual({ state: "exhausted", used: 3, max: 3, step: "gh pr view", error: null });
    // A re-drain that runs now has no escalation line left.
    expect(laneNetworkOf({ escalation: null, network_retry: { used: 2, max: 3, state: "retrying" } })).toEqual({ state: "retrying", used: 2, max: 3, step: null, error: null });
  });

  it("reads null on a Loomwright before #1258, for another cause, and for anything malformed", () => {
    expect(laneNetworkOf({ state: "escalated", reason: "claim_lost" })).toBeNull();
    expect(laneNetworkOf({ escalation: { cause: "other" }, network_retry: null })).toBeNull();
    // A waiting state without the network cause on its escalation line is not shown as network.
    expect(laneNetworkOf({ escalation: { cause: "other" }, network_retry: { used: 0, max: 3, state: "waiting" } })).toBeNull();
    expect(laneNetworkOf({ escalation: { cause: "network" }, network_retry: { used: -1, max: 3, state: "waiting" } })).toBeNull();
    expect(laneNetworkOf({ escalation: { cause: "network" }, network_retry: { used: 1, max: 3, state: "gone" } })).toBeNull();
    expect(laneNetworkOf(null)).toBeNull();
  });

  it("the Lanes page carries it on the lane, and nothing on the others or on an older Loomwright", async () => {
    const page = async (status: string): Promise<unknown> =>
      (await lanePage(env.store, env.checkout, RUN, { run: async (_s, args) => (args[0] === "lane-status" ? { code: 0, stdout: status, stderr: "" } : { code: 1, stdout: "", stderr: "not read here" }), ps, installOf: () => install, nowMs: () => Date.parse("2026-12-19T05:10:00Z") }))?.lanes.map((l) => [l.lane, l.network]);
    const both = JSON.stringify({ lanes: [...(JSON.parse(l6Parked("waiting", 1)) as { lanes: unknown[] }).lanes, { lane: "L5", path: laneDir("L5"), run_id: `${RUN}-L5`, state: "running" }] });
    expect(await page(both)).toEqual([["L5", null], ["L6", { state: "waiting", used: 1, max: 3, step: "pr-claim.sh renew-if-due", error: L6_ERROR }], ["L7", null]]);
    // L6 as it read on 18.31.0: escalated, no network fields.
    expect(await page(statusJson({ L6: { state: "escalated" } }))).toEqual([["L5", null], ["L6", null], ["L7", null]]);
  });
});

describe("the owner's Retry runs Loomwright's own resume for the lane, once", () => {
  it("runs lane-launch --resume-run <the lane's run id>, without any guard opt-out, and records it", async () => {
    const { run, calls } = script(l6Parked("exhausted", 3));
    recordResume(env.store, 7, { run_id: RUN, lane: "L6", at: null }, "starting", new Date(0));
    const out = await retryLaneNetwork(env.store, env.checkout, { parent_run_id: RUN, lane: "L6" }, deps(run));
    expect(out).toEqual({ ok: true, line: LAUNCHED.trim() });
    // The look for an approved start that its kernel didn't see through begins at this Retry (D304).
    expect(Date.parse(resumesOf(env.store, 7)[0]!.said_at)).toBeGreaterThan(0);
    const l = launches(calls);
    expect(l).toHaveLength(1);
    expect(l[0]?.args).toEqual(["lane-launch", laneDir("L6"), "--owner-command", OWNER_COMMAND, "--resume-run", `${RUN}-L6`]);
    expect(l[0]?.env?.LANE_ENV_FOR).toBe(String(COORD));
    expect(l[0]?.env).not.toHaveProperty(GATE_OPTOUT_ENV);
    expect(events()).toEqual([{ by: "owner", client: "app", lane_run: 1, parent_run_id: RUN, lane: "L6", state: "exhausted", used: 3, max: 3, ok: true, line: LAUNCHED.trim() }]);
  });

  it("acts on a waiting lane too: the owner need not wait for Loomwright's own retry", async () => {
    const { run, calls } = script(l6Parked("waiting", 1));
    expect((await retryLaneNetwork(env.store, env.checkout, { parent_run_id: RUN, lane: "L6" }, deps(run))).ok).toBe(true);
    expect(launches(calls)).toHaveLength(1);
  });

  it("the Lanes page shows the newest Retry that started; a refused one shows nothing", async () => {
    const page = async (): Promise<unknown> =>
      (await lanePage(env.store, env.checkout, RUN, { run: async () => ({ code: 1, stdout: "", stderr: "not read here" }), ps, installOf: () => install, nowMs: () => Date.parse("2026-12-19T05:10:00Z") }))?.lanes.map((l) => [l.lane, l.network_retry]);
    const held = script(l6Parked("exhausted", 3), { code: 4, stdout: "lane-launch: HELD — L6 — memory_pressure\n" });
    expect(await retryLaneNetwork(env.store, env.checkout, { parent_run_id: RUN, lane: "L6" }, deps(held.run))).toMatchObject({ ok: false, error: "lane_launch_held" });
    expect(await page()).toEqual([["L5", null], ["L6", null], ["L7", null]]);
    await retryLaneNetwork(env.store, env.checkout, { parent_run_id: RUN, lane: "L6" }, deps(script(l6Parked("exhausted", 3)).run));
    expect(await page()).toEqual([["L5", null], ["L6", { at: expect.any(String), by: "owner" }], ["L7", null]]);
    expect(networkRetryOf(env.store, 999).size).toBe(0);
  });
});

describe("it never starts a second drain, and refuses before any launch", () => {
  const refusedWith = async (status: string, lane: string, over: Partial<NetworkRetryDeps> = {}): Promise<{ error: string | undefined; launched: number }> => {
    const { run, calls } = script(status);
    const out = await retryLaneNetwork(env.store, env.checkout, { parent_run_id: RUN, lane }, deps(run, over));
    return { error: out.ok ? undefined : out.error, launched: launches(calls).length };
  };

  it("a lane something runs or waits on now: a live wrapper, a pending question", async () => {
    const all = statusJson({
      L5: { state: "escalated", escalation: { cause: "network" }, network_retry: { used: 1, max: 3, state: "waiting" } },
      L7: { state: "escalated", escalation: { cause: "network" }, network_retry: { used: 1, max: 3, state: "waiting" } },
    });
    expect(await refusedWith(all, "L5")).toEqual({ error: "lane_not_parked", launched: 0 });
    expect(await refusedWith(all, "L7")).toEqual({ error: "lane_not_parked", launched: 0 });
  });

  it("a lane Loomwright reads re-draining already, or not escalated", async () => {
    expect(await refusedWith(statusJson({ L6: { state: "running", escalation: null, network_retry: { used: 2, max: 3, state: "retrying" } } }), "L6")).toEqual({ error: "lane_not_parked", launched: 0 });
    expect(await refusedWith(statusJson({ L6: { state: "stalled", escalation: { cause: "network" }, network_retry: { used: 1, max: 3, state: "waiting" } } }), "L6")).toEqual({ error: "lane_not_parked", launched: 0 });
  });

  it("a park on any other cause, and every park on a Loomwright before #1258 (L6 as it read live)", async () => {
    expect(await refusedWith(statusJson({ L6: { state: "escalated", escalation: { cause: "other" }, network_retry: null } }), "L6")).toEqual({ error: "not_network", launched: 0 });
    expect(await refusedWith(statusJson({ L6: { state: "escalated" } }), "L6")).toEqual({ error: "not_network", launched: 0 });
  });

  it("an unreadable read, an unknown lane, the kill switch, a settled run, an unrecorded run id", async () => {
    expect(await refusedWith("not json", "L6")).toEqual({ error: "lane_status_unreadable", launched: 0 });
    expect(await refusedWith(l6Parked("waiting", 1), "L9")).toEqual({ error: "lane_unknown", launched: 0 });
    expect(await refusedWith(l6Parked("waiting", 1), "L6", { killSwitchEngaged: () => true })).toEqual({ error: "kill_switch", launched: 0 });
    writeFileSync(join(dir(), `${RUN}.lanes`), `#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\nL6\t${laneDir("L6")}\tx.md\t-\t50789\t${START}\ts-L6\tlaunched\t2026-12-19T04:47:01Z\t-\n`);
    expect(await refusedWith(l6Parked("waiting", 1), "L6")).toEqual({ error: "lane_run_id_unknown", launched: 0 });
    env.store.prepare("UPDATE lane_runs SET settled_at = '2026-12-19T06:00:00Z'").run();
    expect(await refusedWith(l6Parked("waiting", 1), "L6")).toEqual({ error: "lane_run_settled", launched: 0 });
    expect(events()).toEqual([]);
  });

  it("a second Retry of the same lane while one runs is refused, not run twice", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const calls: Call[] = [];
    const run: ScriptRun = async (_s, args, opts) => {
      calls.push({ args, env: opts.env });
      if (args[0] === "lane-status") return { code: 0, stdout: l6Parked("exhausted", 3), stderr: "" };
      await gate;
      return { code: 0, stdout: LAUNCHED, stderr: "" };
    };
    const first = retryLaneNetwork(env.store, env.checkout, { parent_run_id: RUN, lane: "L6" }, deps(run));
    await vi.waitFor(() => expect(launches(calls)).toHaveLength(1));
    expect(await retryLaneNetwork(env.store, env.checkout, { parent_run_id: RUN, lane: "L6" }, deps(run))).toMatchObject({ ok: false, error: "retry_in_flight" });
    release();
    expect((await first).ok).toBe(true);
    expect(launches(calls)).toHaveLength(1);
  });

  it("reads Loomwright's outcomes and checks its input", () => {
    expect(networkRetryOutcome("L6", 0, LAUNCHED, "")).toMatchObject({ ok: true });
    expect(networkRetryOutcome("L6", 4, "lane-launch: HELD — L6 — memory_pressure\n", "")).toMatchObject({ ok: false, error: "lane_launch_held" });
    expect(networkRetryOutcome("L6", 3, "lane-launch: BLOCKED — L6 — no owner-invoked command\n", "")).toMatchObject({ ok: false, error: "lane_launch_blocked" });
    expect(networkRetryOutcome("L6", 1, "lane-launch: refused — L6 — already running (pid 9)\n", "")).toMatchObject({ ok: false, error: "lane_launch_refused" });
    expect(networkRetryOutcome("L6", null, "", "")).toMatchObject({ ok: false, error: "lane_launch_failed" });
    expect(networkRetryOutcome("L6", 0, "lane-launch: L6 — nothing to do\n", "")).toMatchObject({ ok: false });
    expect(networkRetryInputOf({ parent_run_id: RUN, lane: "L6" })).toEqual({ parent_run_id: RUN, lane: "L6" });
    expect(networkRetryInputOf({ parent_run_id: RUN, lane: "L100" })).toMatchObject({ error: "invalid_input" });
    expect(networkRetryInputOf({ parent_run_id: "../x", lane: "L6" })).toMatchObject({ error: "invalid_input" });
  });
});

describe("a session never retries a lane: Loomwright's own watcher does the automatic retries", () => {
  const TOKEN = "t".repeat(32);
  let server: ApiServer;
  afterEach(async () => {
    await server.close();
  });

  it("the API server refuses the route to a kernel-started session, before any route runs", async () => {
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
    const res = await fetch(`http://127.0.0.1:${server.port}/loomwright/workspaces/1/lanes/network-retry`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", [SESSION_MARKER_HEADER]: "1" },
      body: JSON.stringify({ parent_run_id: RUN, lane: "L6" }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "session_refused" });
    expect(events()).toEqual([]);
    expect(isLaneNetworkRetryWrite("POST", "/loomwright/workspaces/3/lanes/network-retry")).toBe(true);
    expect(isLaneNetworkRetryWrite("GET", "/loomwright/workspaces/3/lanes/network-retry")).toBe(false);
  });
});
