// D174: a lane parked for the owner's merge whose PR head moved on GitHub since it parked gets the owner's "Re-check
// this PR": Loomwright's declared `automate-lane-redrain` (18.32.2+), whose RECONCILE re-drains the PR at its new head
// and parks it again; it never merges. Never a real Loomwright, lane process, `gh` or model: the lane script, `ps`, the
// PR read and the install are fakes. The live case it answers: run automate-2026-12-17-202218 lane L9 (PR
// vikashruhilgit/loomwright#1268) parked awaiting_merge at 03:56Z on 9484f123; the owner merged #1269, which conflicts
// with it, and a merge of main plus nit fixes was pushed to its branch. Nothing in Studio could re-drain it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startApiServer } from "../src/api/index.js";
import type { ApiServer } from "../src/api/index.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import type { CockpitActionDef } from "../src/loomwright/actions.js";
import { GATE_OPTOUT_ENV } from "../src/loomwright/lane-guard-off.js";
import { lanePage } from "../src/loomwright/lane-page.js";
import {
  LANE_RECHECK_EVENT,
  cachedPrHead,
  clearPrHeadCache,
  descendsOf,
  ghPrHead,
  isLaneRecheckWrite,
  parkedHeadOf,
  prHeadOf,
  recheckInputOf,
  recheckLane,
  recheckOutcome,
  redrainActionOf,
  redrainArgsOf,
} from "../src/loomwright/lane-recheck.js";
import type { PrHead, PrHeadRead, RecheckDeps } from "../src/loomwright/lane-recheck.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { PsRead, ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";
import { stubProvider, unexpectedAbandon } from "./session-fakes.js";

const RUN = "automate-2026-12-17-202218";
const COORD = 929;
const START = "Mon Dec 21 23:26:09 2026";
const OWNER_COMMAND = "/loomwright:automate --resume automate-2026-12-17-202218";
const PR = "https://github.com/vikashruhilgit/loomwright/pull/1268";
const PARKED = "9484f12371c9991f580ad383ba6d1c16968a3408";
const PUSHED = "1f0c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293";
const LAUNCHED = `lane-launch: launched L9 (pid 9101, session s-L9) resume ${RUN}-L9\n`;

let env: ToolEnv;
let install: string;
const co = (): string => resolvedPath(env.checkout);
const dir = (): string => join(co(), ".supervisor", "automate");
const laneDir = (lane: string): string => join(lanesRootOf(co(), RUN), lane);

/** L9's own run file as it read live: parked awaiting_merge on its READY head. */
function l9RunFile(readySha: string | null = PARKED, status = "awaiting_merge"): string {
  return [
    `# Automate Run: ${RUN}-L9 — .supervisor/requirements/archive-approved/05-gate-verdict-mode-judges-any-pr-head-without-merging.md`,
    "## Status: paused",
    "## Current",
    `- item: .supervisor/requirements/archive-approved/05-gate-verdict-mode-judges-any-pr-head-without-merging.md | status: ${status} | pr: ${PR} | branch: feature/gate-merge-verdict-mode`,
    `- pause_reason: ${status}`,
    "- owned_drain_started: 2026-12-22T03:31:41Z | owned_drain_result: READY | suppressed_default_dispatch: true",
    ...(readySha === null ? [] : [`- ready_sha: ${readySha} | ready_at: 2026-12-22T03:54:33Z | termination_reason: converged`]),
    "## Progress",
    `- 2026-12-22T03:56:59Z parked awaiting_merge ${PR} — gate-eval PARK: high_risk_diff`,
    "",
  ].join("\n");
}

/** L8 running (a live wrapper), L9 parked for the merge (its process ended, nothing pending), L10 waiting on a question. */
function fixture(): void {
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  const rows = [["L8", "4242"], ["L9", "85033"], ["L10", "51"]];
  writeFileSync(join(dir(), `${RUN}.lanes`), head + rows.map(([lane, pid]) => `${lane}\t${laneDir(lane as string)}\t.supervisor/requirements/${lane}.md\t${RUN}-${lane}\t${pid}\t${START}\ts-${lane}\tlaunched\t2026-12-21T17:56:09Z\t-\n`).join(""));
  mkdirSync(join(laneDir("L9"), ".supervisor", "automate"), { recursive: true });
  writeFileSync(join(laneDir("L9"), ".supervisor", "automate", `${RUN}-L9.md`), l9RunFile());
  mkdirSync(join(laneDir("L10"), ".supervisor", "inbox", "questions"), { recursive: true });
  writeFileSync(join(laneDir("L10"), ".supervisor", "inbox", "questions", "toolu_10.json"), "{}");
}

const ps: PsRead = (p) => (p === 4242 ? { lstart: START, command: `bash /lw/scripts/automate-lanes.sh _lane-run ${laneDir("L8")} --owner-command x` } : undefined);

/** `lane-status --json` with each lane's state and PR. */
function statusJson(lanes: Record<string, { state: string; pr?: string | null }>): string {
  return JSON.stringify({ lanes: Object.entries(lanes).map(([lane, s]) => ({ lane, path: laneDir(lane), run_id: `${RUN}-${lane}`, state: s.state, reason: "-", pr: s.pr ?? null })) });
}
const l9Parked = (state = "awaiting_merge"): string => statusJson({ L8: { state: "running" }, L9: { state, pr: PR }, L10: { state: "awaiting_input" } });

/** The action as Loomwright 18.32.2's `docs/cockpit.json` declares it. */
function redrain(over: Partial<CockpitActionDef> = {}): CockpitActionDef {
  return {
    name: "automate-lane-redrain", kind: "action", effect: "outward", exclusive: false, interactive: false, manual_only: true, never_from_host: false, secret_input: false,
    needs_input: ["lane_dir", "owner_command", "run_id"], blocked_scripts: [], handled_by: null, source: null,
    script: "scripts/automate-lanes.sh", args_template: ["lane-launch", "<lane_dir>", "--owner-command", "<owner_command>", "--resume-run", "<run_id>"], report: null,
    refuses: "never merges", declaration: null,
    ...over,
  } as CockpitActionDef;
}

interface Call {
  readonly script: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv | undefined;
}

function script(status: string, launch: { code: number | null; stdout: string } = { code: 0, stdout: LAUNCHED }): { run: ScriptRun; calls: Call[] } {
  const calls: Call[] = [];
  const run: ScriptRun = async (s, args, opts) => {
    calls.push({ script: s, args, env: opts.env });
    if (args[0] === "lane-status") return { code: 0, stdout: status, stderr: "" };
    return { code: launch.code, stdout: launch.stdout, stderr: "" };
  };
  return { run, calls };
}

const at = (sha: string, state = "OPEN", more: Partial<PrHead> = {}): PrHeadRead => async () => ({ state, head_sha: sha, mergeable: "MERGEABLE", descends: sha === PARKED ? null : true, ...more });
const laneEnv = (id: number): NodeJS.ProcessEnv => ({ PATH: "/usr/bin", LANE_ENV_FOR: String(id), [GATE_OPTOUT_ENV]: "1" });

function deps(run: ScriptRun, over: Partial<RecheckDeps> = {}): RecheckDeps {
  return {
    run, target: () => ({ installPath: install, actions: [redrain()] }), envOf: laneEnv, prHead: at(PUSHED), killSwitchEngaged: () => false,
    now: () => new Date("2026-12-22T10:40:00Z"), ps, nowMs: () => Date.parse("2026-12-22T10:40:00Z"), client: "app", ...over,
  };
}

const events = (): Record<string, unknown>[] =>
  env.store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(LANE_RECHECK_EVENT).map((p) => JSON.parse(p) as Record<string, unknown>);
const launches = (calls: readonly Call[]): Call[] => calls.filter((c) => c.args[0] === "lane-launch");
const recheck = (d: RecheckDeps) => recheckLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L9" }, d);

beforeEach(() => {
  clearPrHeadCache();
  env = toolEnv("studio-d174-");
  mkdirSync(dir(), { recursive: true });
  install = mkdtempSync(join(tmpdir(), "studio-lw-install-"));
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, "scripts", "automate-lanes.sh"), "#!/bin/bash\n");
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

describe("the Lanes page offers Re-check only when the PR moved since the lane parked", () => {
  const page = async (status: string, over: { declared?: boolean; head?: PrHeadRead } = {}) =>
    (
      await lanePage(env.store, env.checkout, RUN, {
        run: async (_s, args) => (args[0] === "lane-status" ? { code: 0, stdout: status, stderr: "" } : { code: 1, stdout: "", stderr: "not read here" }),
        ps, installOf: () => install, nowMs: () => Date.parse("2026-12-22T10:40:00Z"),
        redrainDeclared: () => over.declared ?? true, prHead: over.head ?? at(PUSHED),
      })
    )?.lanes.map((l) => [l.lane, l.recheck]);

  it("shows on L9 with the head it parked on and the head now, and on no other lane", async () => {
    expect(await page(l9Parked())).toEqual([["L8", null], ["L9", { pr: PR, parked_sha: PARKED, head_sha: PUSHED }], ["L10", null]]);
  });

  it("hidden at the same head: nothing new to review", async () => {
    expect(await page(l9Parked(), { head: at(PARKED) })).toEqual([["L8", null], ["L9", null], ["L10", null]]);
  });

  it("hidden while something runs the lane, and for a lane not parked for the merge", async () => {
    // L9's wrapper is live again (a re-drain already started).
    const live: PsRead = (p) => (p === 85033 ? { lstart: START, command: `bash /lw/scripts/automate-lanes.sh _lane-run ${laneDir("L9")} --owner-command x` } : ps(p));
    const v = await lanePage(env.store, env.checkout, RUN, { run: async () => ({ code: 0, stdout: l9Parked(), stderr: "" }), ps: live, installOf: () => install, redrainDeclared: () => true, prHead: at(PUSHED) });
    expect(v?.lanes.find((l) => l.lane === "L9")?.recheck).toBeNull();
    expect(await page(l9Parked("escalated"))).toEqual([["L8", null], ["L9", null], ["L10", null]]);
    expect(await page(l9Parked("running"))).toEqual([["L8", null], ["L9", null], ["L10", null]]);
  });

  it("hidden when Loomwright would park it again as it is: a conflict, a mergeable state still computing, a rewritten branch", async () => {
    expect(await page(l9Parked(), { head: at(PUSHED, "OPEN", { mergeable: "CONFLICTING" }) })).toEqual([["L8", null], ["L9", null], ["L10", null]]);
    clearPrHeadCache();
    expect(await page(l9Parked(), { head: at(PUSHED, "OPEN", { mergeable: "UNKNOWN" }) })).toEqual([["L8", null], ["L9", null], ["L10", null]]);
    clearPrHeadCache();
    expect(await page(l9Parked(), { head: at(PUSHED, "OPEN", { descends: false }) })).toEqual([["L8", null], ["L9", null], ["L10", null]]);
    clearPrHeadCache();
    expect(await page(l9Parked(), { head: at(PUSHED, "OPEN", { descends: null }) })).toEqual([["L8", null], ["L9", null], ["L10", null]]);
  });

  it("hidden when any fact is unread: no parked head, the PR unread or closed, the action undeclared", async () => {
    expect(await page(l9Parked(), { head: async () => undefined })).toEqual([["L8", null], ["L9", null], ["L10", null]]);
    clearPrHeadCache();
    expect(await page(l9Parked(), { head: at(PUSHED, "MERGED") })).toEqual([["L8", null], ["L9", null], ["L10", null]]);
    clearPrHeadCache();
    expect(await page(l9Parked(), { declared: false })).toEqual([["L8", null], ["L9", null], ["L10", null]]);
    writeFileSync(join(laneDir("L9"), ".supervisor", "automate", `${RUN}-L9.md`), l9RunFile(null));
    expect(await page(l9Parked())).toEqual([["L8", null], ["L9", null], ["L10", null]]);
  });

  it("reads GitHub once per PR within 30 s, and again after", async () => {
    const reads: string[] = [];
    const read: PrHeadRead = async (pr) => {
      reads.push(pr);
      return { state: "OPEN", head_sha: PUSHED, mergeable: "MERGEABLE", descends: true };
    };
    const t0 = Date.parse("2026-12-22T10:40:00Z");
    await cachedPrHead(read, PR, PARKED, co(), t0);
    await cachedPrHead(read, PR, PARKED, co(), t0 + 29_000);
    expect(reads).toHaveLength(1);
    // A new park (a new parked head) is read at once.
    await cachedPrHead(read, PR, PUSHED, co(), t0 + 29_000);
    expect(reads).toHaveLength(2);
    await cachedPrHead(read, PR, PARKED, co(), t0 + 31_000);
    expect(reads).toHaveLength(3);
  });
});

describe("the owner's Re-check runs Loomwright's declared re-drain for the lane, once", () => {
  it("runs the action's own args, filled from the lane, under the lane env without the guard opt-out, and records it", async () => {
    const { run, calls } = script(l9Parked());
    const out = await recheck(deps(run));
    expect(out).toEqual({ ok: true, line: LAUNCHED.trim(), parked_sha: PARKED, head_sha: PUSHED });
    const l = launches(calls);
    expect(l).toHaveLength(1);
    expect(l[0]?.script).toBe(join(install, "scripts", "automate-lanes.sh"));
    expect(l[0]?.args).toEqual(["lane-launch", laneDir("L9"), "--owner-command", OWNER_COMMAND, "--resume-run", `${RUN}-L9`]);
    expect(l[0]?.env?.LANE_ENV_FOR).toBe(String(COORD));
    expect(l[0]?.env?.[GATE_OPTOUT_ENV]).toBeUndefined();
    expect(events()).toEqual([
      { by: "owner", client: "app", action: "automate-lane-redrain", lane_run: 1, parent_run_id: RUN, lane: "L9", pr: PR, parked_sha: PARKED, head_sha: PUSHED, ok: true, line: LAUNCHED.trim() },
    ]);
  });

  it("the Lanes page shows the newest Re-check and its outcome, a refused launch included", async () => {
    await recheck(deps(script(l9Parked(), { code: 4, stdout: "lane-launch: HELD — L9 — memory_pressure\n" }).run));
    const v = await lanePage(env.store, env.checkout, RUN, { run: async () => ({ code: 0, stdout: l9Parked(), stderr: "" }), ps, installOf: () => install });
    expect(v?.lanes.find((l) => l.lane === "L9")?.recheck_last).toMatchObject({ ok: false, parked_sha: PARKED, head_sha: PUSHED, said: expect.stringContaining("held the launch") });
    await recheck(deps(script(l9Parked()).run));
    const w = await lanePage(env.store, env.checkout, RUN, { run: async () => ({ code: 0, stdout: l9Parked(), stderr: "" }), ps, installOf: () => install });
    expect(w?.lanes.find((l) => l.lane === "L9")?.recheck_last).toMatchObject({ ok: true, said: LAUNCHED.trim(), at: "2026-12-22T10:40:00.000Z" });
    expect(w?.lanes.find((l) => l.lane === "L8")?.recheck_last).toBeNull();
  });
});

describe("it refuses before any launch, and records nothing", () => {
  const refused = async (d: RecheckDeps, error: string): Promise<void> => {
    const { calls } = script(l9Parked());
    expect(await recheck(d)).toMatchObject({ ok: false, error });
    expect(launches(calls)).toEqual([]);
  };

  it("the PR still at the head it parked on, closed, or unread", async () => {
    const { run, calls } = script(l9Parked());
    expect(await recheck(deps(run, { prHead: at(PARKED) }))).toMatchObject({ ok: false, error: "head_unchanged", message: expect.stringContaining("9484f12") });
    expect(await recheck(deps(run, { prHead: at(PUSHED, "MERGED") }))).toMatchObject({ ok: false, error: "pr_not_open" });
    expect(await recheck(deps(run, { prHead: async () => undefined }))).toMatchObject({ ok: false, error: "pr_unreadable" });
    expect(await recheck(deps(run, { prHead: at(PUSHED, "OPEN", { mergeable: "CONFLICTING" }) }))).toMatchObject({ ok: false, error: "pr_not_mergeable", message: expect.stringContaining("conflicts with its base") });
    expect(await recheck(deps(run, { prHead: at(PUSHED, "OPEN", { mergeable: "UNKNOWN" }) }))).toMatchObject({ ok: false, error: "pr_not_mergeable", message: expect.stringContaining("still working out") });
    expect(await recheck(deps(run, { prHead: at(PUSHED, "OPEN", { descends: false }) }))).toMatchObject({ ok: false, error: "head_rewritten", message: expect.stringContaining("was rewritten") });
    expect(launches(calls)).toEqual([]);
    expect(events()).toEqual([]);
  });

  it("a lane something runs or waits on, or one Loomwright does not read parked for the merge", async () => {
    expect(await recheckLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L8" }, deps(script(l9Parked()).run))).toMatchObject({ ok: false, error: "lane_not_parked" });
    expect(await recheckLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L10" }, deps(script(l9Parked()).run))).toMatchObject({ ok: false, error: "lane_not_parked" });
    const { run, calls } = script(l9Parked("escalated"));
    expect(await recheck(deps(run))).toMatchObject({ ok: false, error: "lane_not_parked" });
    expect(launches(calls)).toEqual([]);
    expect(events()).toEqual([]);
  });

  it("no parked head recorded, the kill switch, an undeclared action, a settled run, an unknown lane", async () => {
    writeFileSync(join(laneDir("L9"), ".supervisor", "automate", `${RUN}-L9.md`), l9RunFile(null));
    await refused(deps(script(l9Parked()).run), "parked_head_unknown");
    writeFileSync(join(laneDir("L9"), ".supervisor", "automate", `${RUN}-L9.md`), l9RunFile());
    await refused(deps(script(l9Parked()).run, { killSwitchEngaged: () => true }), "kill_switch");
    await refused(deps(script(l9Parked()).run, { target: () => ({ installPath: install, actions: [] }) }), "action_undeclared");
    await refused(deps(script(l9Parked()).run, { target: () => ({ installPath: install, actions: [redrain({ manual_only: false })] }) }), "action_undeclared");
    await refused(deps(script(l9Parked()).run, { target: () => { throw new Error("no install"); } }), "loomwright_unavailable");
    expect(await recheckLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L42" }, deps(script(l9Parked()).run))).toMatchObject({ ok: false, error: "lane_unknown" });
    env.store.prepare("UPDATE lane_runs SET settled_at = '2026-12-22T11:00:00Z'").run();
    await refused(deps(script(l9Parked()).run), "lane_run_settled");
    expect(events()).toEqual([]);
  });

  it("a second Re-check of the same lane while one runs is refused, not run twice", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const calls: Call[] = [];
    const run: ScriptRun = async (s, args, opts) => {
      calls.push({ script: s, args, env: opts.env });
      if (args[0] === "lane-status") return { code: 0, stdout: l9Parked(), stderr: "" };
      await gate;
      return { code: 0, stdout: LAUNCHED, stderr: "" };
    };
    const first = recheck(deps(run));
    await vi.waitFor(() => expect(launches(calls)).toHaveLength(1));
    expect(await recheck(deps(run))).toMatchObject({ ok: false, error: "recheck_in_flight" });
    release();
    expect((await first).ok).toBe(true);
    expect(launches(calls)).toHaveLength(1);
  });
});

describe("reading Loomwright's contract and GitHub's answer", () => {
  it("the declared action only as Studio can run it", () => {
    expect(redrainActionOf([redrain()])?.name).toBe("automate-lane-redrain");
    expect(redrainActionOf([redrain({ kind: "command" })])).toBeUndefined();
    expect(redrainActionOf([redrain({ needs_input: ["lane_dir", "owner_command", "run_id", "note"] })])).toBeUndefined();
    expect(redrainActionOf([redrain({ args_template: ["lane-launch", "<lane_dir>", "--note", "<note>"] })])).toBeUndefined();
    expect(redrainArgsOf(["a", "<run_id>", "b<x>"], { lane_dir: "d", owner_command: "c", run_id: "r" })).toBeUndefined();
    expect(redrainArgsOf(["a", "<run_id>"], { lane_dir: "d", owner_command: "c", run_id: "r" })).toEqual(["a", "r"]);
  });

  it("the head it parked on, from the run file's READY record", () => {
    expect(parkedHeadOf(`${RUN}-L9`, l9RunFile())).toEqual({ sha: PARKED, pr: PR });
    expect(parkedHeadOf(`${RUN}-L9`, l9RunFile(null))).toBeUndefined();
    expect(parkedHeadOf(`${RUN}-L9`, l9RunFile("9484f12"))).toBeUndefined();
    expect(parkedHeadOf(`${RUN}-L9`, l9RunFile(PARKED, "escalated"))).toBeUndefined();
    expect(parkedHeadOf(`${RUN}-L9`, "not a run file")).toBeUndefined();
  });

  it("gh's answers, and gh asked only for a github.com PR URL and a full parked sha", async () => {
    expect(prHeadOf(JSON.stringify({ state: "OPEN", headRefOid: PUSHED.toUpperCase(), mergeable: "MERGEABLE" }))).toEqual({ state: "OPEN", head_sha: PUSHED, mergeable: "MERGEABLE" });
    expect(prHeadOf(JSON.stringify({ state: "OPEN", headRefOid: PUSHED }))).toEqual({ state: "OPEN", head_sha: PUSHED, mergeable: "UNKNOWN" });
    expect(prHeadOf(JSON.stringify({ state: "OPEN", headRefOid: "abc" }))).toBeUndefined();
    expect(prHeadOf("not json")).toBeUndefined();
    expect(descendsOf(JSON.stringify({ status: "ahead", behind_by: 0 }))).toBe(true);
    expect(descendsOf(JSON.stringify({ status: "diverged", behind_by: 3 }))).toBe(false);
    expect(descendsOf("nope")).toBeNull();
    const asked: (readonly string[])[] = [];
    const envs: NodeJS.ProcessEnv[] = [];
    const read = ghPrHead(async (args, _cwd, e) => {
      asked.push(args);
      envs.push(e);
      return args[0] === "api" ? JSON.stringify({ status: "ahead", behind_by: 0 }) : JSON.stringify({ state: "OPEN", headRefOid: PUSHED, mergeable: "MERGEABLE" });
    }, { GH_TOKEN: "secret", PATH: "/usr/bin" });
    expect(await read(PR, PARKED, co())).toEqual({ state: "OPEN", head_sha: PUSHED, mergeable: "MERGEABLE", descends: true } satisfies PrHead);
    expect(await read("https://evil.example/pull/1; rm", PARKED, co())).toBeUndefined();
    expect(await read(PR, "9484f12", co())).toBeUndefined();
    expect(asked).toEqual([
      ["pr", "view", PR, "--json", "state,headRefOid,mergeable"],
      ["api", `repos/vikashruhilgit/loomwright/compare/${PARKED}...${PUSHED}`],
    ]);
    expect(envs.every((e) => e.GH_TOKEN === undefined)).toBe(true);
  });

  it("Loomwright's launch outcomes and the input shape", () => {
    expect(recheckOutcome("L9", 0, LAUNCHED, "")).toMatchObject({ ok: true });
    expect(recheckOutcome("L9", 4, "lane-launch: HELD — L9 — memory_pressure\n", "")).toMatchObject({ ok: false, error: "lane_launch_held" });
    expect(recheckOutcome("L9", 3, "lane-launch: BLOCKED — L9 — no owner-invoked command\n", "")).toMatchObject({ ok: false, error: "lane_launch_blocked" });
    expect(recheckOutcome("L9", 1, "lane-launch: refused — L9 — already running (pid 9)\n", "")).toMatchObject({ ok: false, error: "lane_launch_refused" });
    expect(recheckOutcome("L9", null, "", "")).toMatchObject({ ok: false, error: "lane_launch_failed" });
    expect(recheckInputOf({ parent_run_id: RUN, lane: "L9" })).toEqual({ parent_run_id: RUN, lane: "L9" });
    expect(recheckInputOf({ parent_run_id: RUN, lane: "L100" })).toMatchObject({ error: "invalid_input" });
    expect(recheckInputOf({ parent_run_id: "../x", lane: "L9" })).toMatchObject({ error: "invalid_input" });
  });
});

describe("only the owner re-checks: Wright, the Manager and every kernel-started session are refused", () => {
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
      { now: () => new Date("2026-12-22T10:40:00Z") },
    );
    const res = await fetch(`http://127.0.0.1:${server.port}/loomwright/workspaces/1/lanes/recheck`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", [SESSION_MARKER_HEADER]: "1" },
      body: JSON.stringify({ parent_run_id: RUN, lane: "L9" }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "session_refused" });
    expect(events()).toEqual([]);
    expect(isLaneRecheckWrite("POST", "/loomwright/workspaces/3/lanes/recheck")).toBe(true);
    expect(isLaneRecheckWrite("GET", "/loomwright/workspaces/3/lanes/recheck")).toBe(false);
  });
});
