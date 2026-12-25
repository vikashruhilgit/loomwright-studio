// The Lanes page and the Sessions page's lane sessions: one parallel run's lanes joined per lane from the kernel's own
// lane read (`readLanesOf`), Loomwright's `lane-status --json`, the lane usage count, the lane stream logs and the PR
// tracker; the owner's Stop on one lane through the existing `stopLane`; and each lane session's log as display lines.
// Never a real Loomwright, lane process or model: `ps`, the lane script and the stop seams are fakes.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isLaneStopWrite, LANE_STOP_OWNER_EVENT, laneHoldsOf, lanePage, laneStopInputOf, parseLaneStatusDetail, stopOneLane, waveOfBranch } from "../src/loomwright/lane-page.js";
import { laneLogLines, laneSessionLog, laneSessionRows } from "../src/loomwright/lane-log.js";
import { PsReadError, lanesRootOf, parsePsLine, psRead, psReadWith, readLanesOf, stopLane } from "../src/loomwright/lanes.js";
import { laneReadInstallOf } from "../src/loomwright/lane-view.js";
import type { PsRead, ScriptRun, StopLaneDeps } from "../src/loomwright/lanes.js";
import { LANE_STOP_EVENT } from "../src/loomwright/lane-watch.js";
import { resolvedPath } from "../src/protected-paths.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-08-223227";
const COORD = 339;
const START = "Tue Dec 8 22:34:05 2026";

let env: ToolEnv;
/** The checkout as the kernel stores it (`lane_runs.checkout`, symlinks resolved): what Loomwright's paths name. */
const co = (): string => resolvedPath(env.checkout);
const dir = (): string => join(co(), ".supervisor", "automate");
const root = (): string => lanesRootOf(co(), RUN);
const laneDir = (lane: string): string => join(root(), lane);

/** The `.lanes` table: `[lane, pid, state]` per row. */
function table(rows: readonly (readonly [string, string, string])[]): void {
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  const body = rows.map(([lane, pid, state]) => `${lane}\t${laneDir(lane)}\t.supervisor/requirements/${lane}.md\t${RUN}-${lane}\t${pid}\t${START}\ts-${lane}\t${state}\t2026-12-08T17:04:05Z\t-\n`).join("");
  writeFileSync(join(dir(), `${RUN}.lanes`), head + body);
}

/** A stream-json line. */
const j = (v: unknown): string => `${JSON.stringify(v)}\n`;
const init = (session: string): string => j({ type: "system", subtype: "init", session_id: session, model: "claude-opus-5-5", apiKeySource: "none" });
const say = (session: string, text: string, at = "2026-12-08T17:10:00.000Z"): string => j({ type: "assistant", session_id: session, timestamp: at, message: { content: [{ type: "text", text }] } });
const tool = (session: string, name: string, input: unknown): string => j({ type: "assistant", session_id: session, timestamp: "2026-12-08T17:11:00.000Z", message: { content: [{ type: "tool_use", name, input }] } });
const toolResult = (session: string, content: string): string => j({ type: "user", session_id: session, message: { content: [{ type: "tool_result", content }] } });

/** Loomwright's `lane-status --json` document for the fixture's lanes. */
const STATUS = {
  schema_version: 1,
  parent_run_id: RUN,
  generated_at: "2026-12-08T17:20:00Z",
  run_started_at: "2026-12-08T17:04:00Z",
  waves: [{ built_at: "2026-12-08T17:15:00Z", branch: "lw/automate/w1", pr: "https://github.com/o/r/pull/40", lanes: ["L1"], wave: 1, state: "open" }],
  next_wave: { wave: 2, lanes: ["L2"] },
  lanes: [
    {
      lane: "L1",
      path: "/x/L1",
      item: ".supervisor/requirements/L1.md",
      run_id: `${RUN}-L1`,
      state: "ready_for_release",
      reason: "PR ready",
      pr: "https://github.com/o/r/pull/41",
      pr_state: "open",
      branch: "lw/item-L1",
      ci_slot: { state: "none", position: null, held: null },
      started_at: "2026-12-08T17:05:00Z",
      ended_at: null,
      timeline: { steps: [{ id: "pick", name: "Pick", state: "done", started_at: "2026-12-08T17:05:00Z", ended_at: "2026-12-08T17:06:00Z" }, { id: "plan", name: "Plan", state: "active", started_at: "2026-12-08T17:06:00Z", ended_at: null }, { id: "build", name: "Build", state: "pending", started_at: null, ended_at: null }] },
      questions: [],
    },
    { lane: "L2", path: "/x/L2", item: ".supervisor/requirements/L2.md", run_id: `${RUN}-L2`, state: "awaiting_input", reason: "question q2", pr: null, branch: null, ci_slot: { state: "waiting", position: 2, held: null }, started_at: "2026-12-08T17:07:00Z", timeline: null, questions: [{}] },
  ],
};
const INBOX = { schema_version: 1, parent_run_id: RUN, questions: [{ lane: "L2", tool_use_id: "toolu_2", question: "Save it?", header: "LP-SAVE-NOTE", options: ["Save and exit", "Discard"], asked_at: "2026-12-08T17:12:00Z" }] };

const run: ScriptRun = async (_script, args) => ({ code: 0, stdout: j(args.includes("--inbox") ? INBOX : STATUS), stderr: "" });
/** `ps` that sees pid 4242 as L1's `_lane-run` wrapper. */
const ps: PsRead = (p) => (p === 4242 ? { lstart: START, command: `bash /lw/scripts/automate-lanes.sh _lane-run ${laneDir("L1")} --owner-command x` } : undefined);
const deps = { run, ps, installOf: (id: number) => (id === COORD ? "/lw-install" : undefined), nowMs: () => Date.parse("2026-12-08T17:20:00Z") };

beforeEach(() => {
  env = toolEnv("studio-lanes-page-");
  mkdirSync(dir(), { recursive: true });
  env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'lw-manager', 'completed', ?)").run(COORD, env.checkout);
  env.store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', '/loomwright:automate --backlog b --parallel 3', ?)")
    .run(co(), RUN, COORD, "2026-12-08T17:04:12.978Z");
  table([["L1", "4242", "launched"], ["L2", "56226", "launched"], ["L3", "7", "removed"]]);
  mkdirSync(join(laneDir("L2"), ".supervisor", "inbox", "questions"), { recursive: true });
  writeFileSync(join(laneDir("L2"), ".supervisor", "inbox", "questions", "toolu_2.json"), "{}");
  writeFileSync(join(root(), "L1.stream.log"), `launching L1\n${init("s-1")}${say("s-1", "Reading the requirement.")}${tool("s-1", "Bash", { command: "git status", description: "Check the tree" })}${toolResult("s-1", "SECRET FILE TEXT")}`);
});
afterEach(() => env.close());

describe("the Lanes page read (lanePage)", () => {
  it("joins per lane: the kernel's state, Loomwright's steps, times, branch, PR, wave, tokens, progress, CI and questions", async () => {
    const uid = 1;
    env.store
      .prepare("INSERT INTO lane_usage (key, lane_run, lane, source, model, counted_tokens, recorded_at) VALUES (?, 1, 'L1', 'lane', 'claude-opus-5-5', 1200, '2026-12-08T17:10:00Z'), ('u2', 1, 'L1', 'phase:drain', 'claude-opus-5-5', 300, '2026-12-08T17:10:00Z')")
      .run(`u${uid}`);
    env.store.prepare("INSERT INTO pr_tracks (repo, number, head_sha, state, ci_state, owner_kind) VALUES ('o/r', 41, 'abc', 'open', 'pending', 'run')").run();
    const view = await lanePage(env.store, env.checkout, RUN, deps);
    expect(view).toBeDefined();
    expect(view?.counts).toEqual({ total: 3, running: 1, waiting: 1, done: 1, closing: 0, abandoned: 0, stopped: 0 });
    expect(view?.read_error).toBeNull();
    const [l1, l2, l3] = view?.lanes ?? [];
    expect(l1).toMatchObject({
      lane: "L1",
      kernel_state: "running",
      state: "ready_for_release",
      branch: "lw/item-L1",
      pr: "https://github.com/o/r/pull/41",
      ci: "pending",
      started_at: "2026-12-08T17:05:00Z",
      counted_tokens: 1500,
      wave: { wave: 1, state: "open", pr: "https://github.com/o/r/pull/40", branch: "lw/automate/w1" },
      questions: [],
    });
    expect(l1?.steps.map((s) => `${s.name}:${s.state}`)).toEqual(["Pick:done", "Plan:active", "Build:pending"]);
    // Progress: the assistant's text and the tool call's description; never a tool result's content.
    expect(l1?.progress.map((p) => [p.kind, p.tool, p.text])).toEqual([
      ["start", null, "session started · claude-opus-5-5"],
      ["text", null, "Reading the requirement."],
      ["tool", "Bash", "Check the tree"],
    ]);
    expect(JSON.stringify(view)).not.toContain("SECRET FILE TEXT");
    expect(l2).toMatchObject({ lane: "L2", kernel_state: "awaiting_input", wave: { wave: 2, state: "working" }, ci: null, ci_slot: { state: "waiting", position: 2 }, steps: [] });
    expect(l2?.questions.map((q) => q.tool_use_id)).toEqual(["toolu_2"]);
    expect(l3).toMatchObject({ lane: "L3", kernel_state: "done", state: null, progress: [], end: null });
    // D179: an install that reports no `end` (the fixture's) leaves every lane's end null.
    expect(view?.lanes.every((l) => l.end === null)).toBe(true);
  });

  it("D179: carries Loomwright's end of a lane that left the run without landing", async () => {
    const end = { outcome: "deferred", reason_code: "AUT-OVERLAP", reason: "Deferred to a later wave", blocker: { lanes: [{ lane: "L1", pr: "https://github.com/o/r/pull/41" }], paths: ["a.ts"], cleared: false }, item_fate: { state: "requeued", lane: null, pr: null }, clears_when: "it frees once L1 merges", salvage: "/x/salvage/L3", source: "record" };
    const withEnd = { ...STATUS, lanes: [...STATUS.lanes, { lane: "L3", path: "/x/L3", item: ".supervisor/requirements/L3.md", run_id: `${RUN}-L3`, state: "removed", outcome: "removed", end }] };
    const ended: ScriptRun = async (_s, args) => ({ code: 0, stdout: j(args.includes("--inbox") ? INBOX : withEnd), stderr: "" });
    const view = await lanePage(env.store, env.checkout, RUN, { ...deps, run: ended });
    expect(view?.lanes.find((l) => l.lane === "L3")?.end).toEqual({ outcome: "deferred", reason_code: "AUT-OVERLAP", reason: "Deferred to a later wave", blocker: { lanes: [{ lane: "L1", pr: "https://github.com/o/r/pull/41" }], paths: ["a.ts"], paths_total: 1, cleared: false }, item_fate: { state: "requeued", lane: null, pr: null }, clears_when: "it frees once L1 merges" });
    expect(view?.lanes.find((l) => l.lane === "L1")?.end).toBeNull();
  });

  it("gives a lane held scope_hold the Queue tab's own scope view (questionViews), so both answer it the same way", async () => {
    const hold = { lane: "L2", tool_use_id: "scope_hold", question: "L2 is held before its Supervisor phase (scope_hold)", header: "AUT-OVERLAP", options: ["Continue in parallel", "Serialize"], asked_at: null };
    const scoped: ScriptRun = async (_s, args) => ({ code: 0, stdout: args.includes("--inbox") ? j({ ...INBOX, questions: [hold] }) : args[0] === "lane-scope-check" ? "shares app/x.ts with L1\n" : j(STATUS), stderr: "" });
    const view = await lanePage(env.store, env.checkout, RUN, { ...deps, run: scoped });
    const q = view?.lanes.find((l) => l.lane === "L2")?.questions[0];
    // "/lw-install" has no plugin.json, so its version can't be read: shown, not answerable (lane-scope-hold.test.ts covers 18.15.0+).
    expect(q?.scope).toEqual({ gate: "AUT-OVERLAP", answerable: false, in_approvals: false, waits_for: null, check: ["shares app/x.ts with L1"] });
  });

  it("is undefined for a run the kernel did not link, and keeps the kernel's own reads when Loomwright can't be read", async () => {
    expect(await lanePage(env.store, env.checkout, "automate-2026-01-01-000000", deps)).toBeUndefined();
    expect(await lanePage(env.store, env.checkout, "../x", deps)).toBeUndefined();
    const view = await lanePage(env.store, env.checkout, RUN, { ...deps, run: async () => ({ code: 1, stdout: "", stderr: "boom" }) });
    expect(view?.read_error).toMatch(/^lane_status_unreadable: boom/);
    expect(view?.lanes.map((l) => [l.lane, l.kernel_state])).toEqual([["L1", "running"], ["L2", "awaiting_input"], ["L3", "done"]]);
    const noInstall = await lanePage(env.store, env.checkout, RUN, { ...deps, installOf: () => undefined });
    expect(noInstall?.read_error).toBe("the coordinator session's Loomwright install is not recorded");
  });

  it("never reads a lane stopped from a failed ps: the lane states read as unknown, with the reason (2026-12-10)", async () => {
    // Seen 2026-12-10 at load 55 to 78 on 12 CPUs: a `ps` that timed out was read as "no such process", so a working
    // lane (Loomwright: running, pid 31523) showed "stopped".
    const failing: PsRead = (p) => {
      throw new PsReadError(p, "ETIMEDOUT");
    };
    expect(readLanesOf(co(), RUN, failing, deps.nowMs())).toBeUndefined();
    const view = await lanePage(env.store, env.checkout, RUN, { ...deps, ps: failing });
    expect(view?.lane_states_read).toBe(false);
    expect(view?.counts).toBeNull();
    expect(view?.lanes.map((l) => [l.lane, l.kernel_state, l.state])).toEqual([["L1", null, "ready_for_release"], ["L2", null, "awaiting_input"], ["L3", null, null]]);
    expect(view?.read_error).toBe("where each lane stands can't be read now (its lane table, inbox or process)");
    expect((await lanePage(env.store, env.checkout, RUN, deps))?.lane_states_read).toBe(true);
  });

  it("runs lane-status and lane-status --inbox together, so the page waits for the slower one, not their sum", async () => {
    let inFlight = 0;
    let most = 0;
    const slowRun: ScriptRun = async (script, args, opts) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight -= 1;
      return run(script, args, opts);
    };
    const view = await lanePage(env.store, env.checkout, RUN, { ...deps, run: slowRun });
    expect(most).toBe(2);
    expect(view?.read_error).toBeNull();
    expect(view?.lanes.find((l) => l.lane === "L2")?.questions.map((q) => q.tool_use_id)).toEqual(["toolu_2"]);
  });

  it("parses lane-status's document: a non-JSON line or a malformed lane is dropped, not thrown", () => {
    expect(parseLaneStatusDetail("not json")).toBeUndefined();
    const d = parseLaneStatusDetail(`note\n${j({ ...STATUS, lanes: [...STATUS.lanes, { lane: "nope" }], waves: [{ lanes: ["L1", "bad"], pr: 5 }] })}`);
    expect(d?.lanes.map((l) => l.lane)).toEqual(["L1", "L2"]);
    expect(d?.waves).toEqual([{ wave: null, state: null, pr: null, branch: null, lanes: ["L1"] }]);
  });
});

// automate-2026-12-09-005520 as Loomwright 18.17.0's lane-status --json read it on 2026-12-12 (16:54:27Z), and L7's own
// run file: its two built waves are rebuilds (`-w1-r2`, `-w2-r7`), so lane-status numbered neither and called L7's
// wave 1 (the run's `## Current` says `wave: 3`); L7 sat held from 19:48:54Z to 09:34:31Z behind L9.
const L7_WAVES = [
  { built_at: "2026-12-10T12:07:49Z", branch: "wave/automate-2026-12-09-005520-w1-r2", pr: "https://github.com/vikashruhilgit/loomwright/pull/1148", lanes: ["L1", "L2", "L3"], wave: null, state: "merged" },
  { built_at: "2026-12-11T18:35:57Z", branch: "wave/automate-2026-12-09-005520-w2-r7", pr: "https://github.com/vikashruhilgit/loomwright/pull/1165", lanes: ["L4", "L5", "L6"], wave: null, state: "merged" },
];
const L7_PROGRESS = [
  "## Progress",
  "- 2026-12-11T19:23:24Z run created (backlog .supervisor/lane-backlog.md, 1 item)",
  "- trail-gate: clear — no open trail PR; sync skipped — already synced (main at origin/main)",
  "- 2026-12-11T19:23:36Z picked .supervisor/requirements/2026-12-05-093303-one-close-out-leftover-handler-for-every-path.md",
  "- 2026-12-11T19:48:54Z launch-pad saved .supervisor/jobs/pending/2026-12-12-one-close-out-leftover-handler-for-every-path.md",
  "- 2026-12-11T19:48:54Z scope_hold — .supervisor/jobs/pending/2026-12-12-one-close-out-leftover-handler-for-every-path.md saved; held before the Supervisor phase for the coordinator's scope re-gate (lane-scope-check)",
  "- 2026-12-11T20:04:54Z scope re-gate: scope_wait L9 (serialize)",
  "- 2026-12-12T09:34:31Z scope re-gate released (serialized after L9 — merged PR #1171 head c66d4a377a2e)",
  "- 2026-12-12T09:34:47Z auto_review suppressed (backup automate-2026-12-09-005520-L7.config-backup.json) — running the supervisor phase (fresh session)",
  "- 2026-12-12T16:01:03Z ran /autonomous → PR https://github.com/vikashruhilgit/loomwright/pull/1173 (Supervisor completed, heal PASS after 3 Phase 4.5 iterations, PR #1173)",
  "",
].join("\n");

describe("the wave and the held time of a lane (live L7, 2026-12-12)", () => {
  it("numbers rebuilt waves from the branch lane-status reports, so L7's wave reads 3, not 1", () => {
    const d = parseLaneStatusDetail(j({ ...STATUS, waves: L7_WAVES, next_wave: { wave: 1, lanes: ["L7", "L8", "L9"] } }));
    expect(d?.waves.map((w) => [w.wave, w.state])).toEqual([[1, "merged"], [2, "merged"]]);
    expect(d?.next_wave).toEqual({ wave: 3, lanes: ["L7", "L8", "L9"] });
    // A built wave whose branch names no number: the next wave is left unnumbered, never counted.
    const odd = parseLaneStatusDetail(j({ ...STATUS, waves: [L7_WAVES[0], { ...L7_WAVES[1], branch: "hand-built" }], next_wave: { wave: 1, lanes: ["L7"] } }));
    expect(odd?.waves.map((w) => w.wave)).toEqual([1, null]);
    expect(odd?.next_wave).toEqual({ wave: null, lanes: ["L7"] });
    // Loomwright's own numbers stand when it gives them.
    expect(parseLaneStatusDetail(j(STATUS))?.next_wave).toEqual({ wave: 2, lanes: ["L2"] });
    expect([waveOfBranch("lw/automate/w1"), waveOfBranch("wave/x-w12"), waveOfBranch("wave/x-w2-r7"), waveOfBranch("wave/x-r7"), waveOfBranch(null)]).toEqual([null, 12, 2, null, null]);
  });

  it("reads L7's hold from its run file: scope_hold to the re-gate's release, the Serialize wait included", () => {
    expect(laneHoldsOf(L7_PROGRESS)).toEqual([{ from: "2026-12-11T19:48:54Z", to: "2026-12-12T09:34:31Z" }]);
    // Still held, a second hold after a release, and lines outside ## Progress or without a time: skipped.
    const open = ["## Current", "- 2026-12-11T01:00:00Z scope_hold — not progress", "## Progress", "- scope_hold — no time", "- 2026-12-11T02:00:00Z scope_hold — a", "- 2026-12-11T02:10:00Z scope re-gate released (continue)", "- 2026-12-11T03:00:00Z scope_hold — b"].join("\n");
    expect(laneHoldsOf(open)).toEqual([{ from: "2026-12-11T02:00:00Z", to: "2026-12-11T02:10:00Z" }, { from: "2026-12-11T03:00:00Z", to: null }]);
    expect(laneHoldsOf("")).toEqual([]);
  });

  it("gives each lane its holds from its own run file on the Lanes page, null when the file can't be read", async () => {
    mkdirSync(join(laneDir("L1"), ".supervisor", "automate"), { recursive: true });
    writeFileSync(join(laneDir("L1"), ".supervisor", "automate", `${RUN}-L1.md`), L7_PROGRESS);
    // A closed-out lane's run file sits in the checkout's .supervisor/automate.
    writeFileSync(join(dir(), `${RUN}-L3.md`), "## Progress\n- 2026-12-08T17:30:00Z scope_hold — x\n- 2026-12-08T17:31:00Z scope re-gate released (continue)\n");
    const view = await lanePage(env.store, env.checkout, RUN, deps);
    expect(view?.lanes.map((l) => [l.lane, l.holds])).toEqual([
      ["L1", [{ from: "2026-12-11T19:48:54Z", to: "2026-12-12T09:34:31Z" }]],
      ["L2", null],
      ["L3", [{ from: "2026-12-08T17:30:00Z", to: "2026-12-08T17:31:00Z" }]],
    ]);
  });
});

describe("the owner's Stop on one lane (stopOneLane)", () => {
  const calls: string[][] = [];
  const stop: StopLaneDeps = {
    run: async (_s, args) => {
      calls.push([...args]);
      return { code: 0, stdout: `lane-remove: removed ${String(args[1])}\n`, stderr: "" };
    },
    ps: () => undefined,
    signal: () => {
      throw new Error("never signals here");
    },
    sleep: async () => undefined,
  };
  const now = () => new Date("2026-12-08T17:30:00Z");
  beforeEach(() => {
    calls.length = 0;
  });

  it("stops through Loomwright's lane-remove --stop and records lane_stop_owner, never a lane_stop", async () => {
    const out = await stopOneLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L1" }, { ...deps, now, stop });
    expect(out).toEqual({ ok: true, outcome: { lane: "L1", outcome: "removed", detail: `lane-remove: removed ${laneDir("L1")}` }, hold: null });
    expect(calls).toEqual([["lane-remove", laneDir("L1"), "--stop"]]);
    const kinds = env.store.prepare<[], string>("SELECT kind FROM events WHERE kind LIKE 'lane_stop%'").pluck().all();
    // A lane_stop on the coordinator would make the watch skip stopping the rest when the owner later stops the run.
    expect(kinds).toEqual([LANE_STOP_OWNER_EVENT]);
    expect(kinds).not.toContain(LANE_STOP_EVENT);
  });

  // Live 2026-12-25: the owner stopped L35, Loomwright kept it (its metadata was not pushed), and the page said "stalled".
  const kept = "lane-remove: refused — L1 — metadata not pushed (local_ahead 1)";
  const endedStatus = { ...STATUS, lanes: [{ ...STATUS.lanes[0], state: "died", reason: "process exited with no result" }, STATUS.lanes[1]] };
  const endedRun: ScriptRun = async (_s, args) => ({ code: 0, stdout: j(args.includes("--inbox") ? INBOX : endedStatus), stderr: "" });
  /** A stop Loomwright refuses, so the kernel ends the lane's process itself. */
  const termStop = (alive: { now: boolean }, atRefusal: () => Promise<void> = async () => undefined): StopLaneDeps => ({
    run: async () => {
      await atRefusal();
      return { code: 1, stdout: `${kept}\n`, stderr: "" };
    },
    ps: (p) => (alive.now ? ps(p) : undefined),
    signal: () => {
      alive.now = false;
    },
    sleep: async () => undefined,
  });
  const l1Of = async (alive: { now: boolean }, over: Partial<typeof deps> = {}) => (await lanePage(env.store, env.checkout, RUN, { ...deps, ps: (p: number) => (alive.now ? ps(p) : undefined), run: endedRun, ...over }))?.lanes.find((l) => l.lane === "L1");

  it("a lane the owner stopped says so, with when, not only that its process died", async () => {
    const alive = { now: true };
    const out = await stopOneLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L1" }, { ...deps, now, stop: termStop(alive) });
    expect(out).toMatchObject({ ok: true, outcome: { outcome: "stopped" } });
    const l1 = await l1Of(alive);
    expect(l1).toMatchObject({ kernel_state: "stopped", state: "died", owner_stop: { state: "stopped", at: "2026-12-08T17:30:00.000Z" }, next: { who: "owner", words: "You, or the run's coordinator: either may continue it" } });
    expect(l1?.owner_stop?.detail).toContain("metadata not pushed");
  });

  it("says it is stopping while the stop runs, refuses a second one, and stops saying so when it ends", async () => {
    const alive = { now: true };
    let during: Awaited<ReturnType<typeof l1Of>>;
    let second: unknown;
    const stopping = termStop(alive, async () => {
      during = await l1Of(alive);
      second = await stopOneLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L1" }, { ...deps, now, stop });
    });
    await stopOneLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L1" }, { ...deps, now, stop: stopping });
    expect(during).toMatchObject({ owner_stop: { state: "stopping", at: "2026-12-08T17:30:00.000Z", detail: "" }, next: { words: "Nobody: it is stopping" } });
    expect(second).toMatchObject({ ok: false, error: "lane_stopping" });
    expect(calls).toEqual([]);
    expect((await l1Of(alive))?.owner_stop?.state).toBe("stopped");
    // A stop that throws is over too.
    await expect(stopOneLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L2" }, { ...deps, now, stop: { ...stop, run: async () => ({ code: 1, stdout: "", stderr: "" }), ps: () => { throw new Error("x"); } } })).resolves.toMatchObject({ ok: true });
    expect((await lanePage(env.store, env.checkout, RUN, deps))?.lanes.find((l) => l.lane === "L2")?.owner_stop).toBeNull();
  });

  it("a lane launched again since is not the owner's stop: neither while it works nor when it dies by itself", async () => {
    const alive = { now: true };
    await stopOneLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L1" }, { ...deps, now, stop: termStop(alive) });
    const path = join(dir(), `${RUN}.lanes`);
    writeFileSync(path, readFileSync(path, "utf8").replace(START, "Tue Dec 8 23:10:00 2026"));
    expect((await l1Of(alive))?.owner_stop).toBeNull();
  });

  it("a stop that found nothing running, or left the lane running, is not shown as the owner's stop", async () => {
    await stopOneLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L1" }, { ...deps, now, stop: termStop({ now: false }) });
    expect((await l1Of({ now: false }))?.owner_stop).toBeNull();
    const deaf = { now: true };
    const out = await stopOneLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L1" }, { ...deps, now, stop: { ...termStop(deaf), signal: () => undefined } });
    expect(out).toMatchObject({ outcome: { outcome: "term_sent" } });
    expect((await l1Of(deaf, { run }))?.owner_stop).toBeNull();
    // It ends a little later: that is the owner's stop.
    expect((await l1Of({ now: false }))?.owner_stop?.state).toBe("stopped");
  });

  it("refuses an unlinked run, an unknown or finished lane, and a settled run, without running anything", async () => {
    const d = { ...deps, now, stop };
    expect(await stopOneLane(env.store, env.checkout, { parent_run_id: "automate-2026-01-01-000000", lane: "L1" }, d)).toMatchObject({ ok: false, error: "lane_run_unknown" });
    expect(await stopOneLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L9" }, d)).toMatchObject({ ok: false, error: "lane_unknown" });
    expect(await stopOneLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L3" }, d)).toMatchObject({ ok: false, error: "lane_not_live" });
    env.store.prepare("UPDATE lane_runs SET settled_at = '2026-12-08T18:00:00Z'").run();
    expect(await stopOneLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L1" }, d)).toMatchObject({ ok: false, error: "lane_run_settled" });
    expect(calls).toEqual([]);
  });

  it("checks the body, and the API server refuses the route to a kernel-started session", () => {
    expect(laneStopInputOf({ parent_run_id: RUN, lane: "L1" })).toEqual({ parent_run_id: RUN, lane: "L1" });
    expect(laneStopInputOf({ parent_run_id: RUN, lane: "L1; rm" })).toEqual({ error: "lane, L1 to L99" });
    expect(laneStopInputOf({ parent_run_id: "../x", lane: "L1" })).toMatchObject({ error: expect.stringMatching(/^parent_run_id/) });
    expect(isLaneStopWrite("POST", "/loomwright/workspaces/3/lanes/stop")).toBe(true);
    expect(isLaneStopWrite("GET", "/loomwright/workspaces/3/lanes/stop")).toBe(false);
    expect(isLaneStopWrite("POST", "/loomwright/workspaces/3/lanes/answer")).toBe(false);
  });
});

describe("ps, the lane liveness read", () => {
  it("reads this process's own start and command in one ps call, and a pid that does not exist as gone", () => {
    const self = psRead(process.pid);
    expect(self?.lstart).toMatch(/^\w{3} \w{3} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/);
    expect(self?.command).toContain("node");
    // The highest pid macOS hands out is 99998; 99999 never names a process.
    expect(psRead(99_999)).toBeUndefined();
  });

  it("a ps that timed out or could not start throws; only ps's own 'no such process' (exit 1, no output) is gone", () => {
    const throwing = (e: Record<string, unknown>) =>
      psReadWith(() => {
        throw Object.assign(new Error("ps"), e);
      });
    // execFileSync's timeout: SIGTERM, ETIMEDOUT, status null. This used to read as gone, so the lane read "stopped".
    expect(() => throwing({ status: null, signal: "SIGTERM", code: "ETIMEDOUT", stdout: "" })(31523)).toThrow(PsReadError);
    expect(() => throwing({ code: "EAGAIN" })(31523)).toThrow(/ps -p 31523 failed: EAGAIN/);
    expect(throwing({ status: 1, signal: null, stdout: "" })(31523)).toBeUndefined();
    expect(() => psReadWith(() => "nonsense\n")(31523)).toThrow(/unreadable output/);
    expect(psReadWith(() => "")(31523)).toBeUndefined();
  });

  it("a lane whose ps times out reads unknown on the Lanes page, never stopped", async () => {
    const timedOut = psReadWith(() => {
      throw Object.assign(new Error("spawnSync /bin/ps ETIMEDOUT"), { status: null, signal: "SIGTERM", code: "ETIMEDOUT", stdout: "" });
    });
    const view = await lanePage(env.store, env.checkout, RUN, { ...deps, ps: timedOut });
    expect(view?.lanes.some((l) => l.kernel_state === "stopped")).toBe(false);
    expect(view?.lane_states_read).toBe(false);
  });

  it("parses one ps line: lstart is its first five words, the command the rest", () => {
    expect(parsePsLine("Thu Dec 10 08:39:55 2026     bash /lw/automate-lanes.sh _lane-run /x/L1 --owner-command x")).toEqual({
      lstart: "Thu Dec 10 08:39:55 2026",
      command: "bash /lw/automate-lanes.sh _lane-run /x/L1 --owner-command x",
    });
    expect(parsePsLine("Wed Dec  9 22:00:01 2026   zsh")).toEqual({ lstart: "Wed Dec  9 22:00:01 2026", command: "zsh" });
    expect(parsePsLine("garbage")).toBeUndefined();
  });

  it("a Stop whose ps fails sends no signal and says why, after Loomwright refused", async () => {
    let signalled = 0;
    const out = await stopLane(
      {
        run: async () => ({ code: 1, stdout: "lane-remove: refused L1 (busy)\n", stderr: "" }),
        ps: (p) => {
          throw new PsReadError(p, "ETIMEDOUT");
        },
        signal: () => {
          signalled += 1;
        },
        sleep: async () => undefined,
      },
      "/lw",
      co(),
      RUN,
      { lane: "L1", path: laneDir("L1"), item: null, run_id: null, pid: 4242, pid_start: START, session_id: null, state: "launched" },
      "stop",
    );
    expect(signalled).toBe(0);
    expect(out.outcome).toBe("failed");
    expect(out.detail).toMatch(/can't be read now \(ps failed\)/);
  });
});

describe("the install a lane read runs (laneReadInstallOf)", () => {
  it("uses the install active now, resolved once per call, not the one the coordinator session recorded (2026-12-09)", () => {
    env.store.prepare("UPDATE sessions SET loomwright_path = ? WHERE id = ?").run("/nowhere/18.11.11", COORD);
    let resolved = 0;
    const installOf = laneReadInstallOf(env.store, () => {
      resolved += 1;
      return "/lw/18.12.0";
    });
    expect(installOf(COORD)).toBe("/lw/18.12.0");
    expect(installOf(COORD)).toBe("/lw/18.12.0");
    expect(resolved).toBe(1);
  });

  it("falls back to the coordinator session's recorded install only when the active one can't be resolved", () => {
    const installOf = laneReadInstallOf(env.store, () => {
      throw new Error("ambiguous_install");
    });
    // The fixture session has no recorded install: nothing to fall back to.
    expect(installOf(COORD)).toBeUndefined();
  });
});

describe("lane sessions on the Sessions page", () => {
  beforeEach(() => {
    const ins = env.store.prepare("INSERT INTO lane_sessions (claude_session, lane_run, lane, source, api_key_source, seen_at) VALUES (?, 1, ?, ?, 'none', ?)");
    ins.run("s-1", "L1", "lane", "2026-12-08T17:05:00Z");
    ins.run("s-2", "L1", "lane", "2026-12-08T17:15:00Z");
    ins.run("s-9", "L2", "phase:launch-pad", "2026-12-08T17:16:00Z");
    writeFileSync(join(root(), "L1.stream.log"), `${init("s-1")}${say("s-1", "first process")}${init("s-2")}${say("s-2", "second process")}${toolResult("s-2", "SECRET")}`);
  });

  it("lists each lane session with its coordinator, newest first", () => {
    expect(laneSessionRows(env.store).map((r) => [r.claude_session, r.coordinator_session, r.lane, r.source, r.parent_run_id])).toEqual([
      ["s-9", COORD, "L2", "phase:launch-pad", RUN],
      ["s-2", COORD, "L1", "lane", RUN],
      ["s-1", COORD, "L1", "lane", RUN],
    ]);
  });

  it("reads only that session's lines of its lane's log, and says why when the log can't be found", () => {
    const one = laneSessionLog(env.store, "s-2");
    expect(one.ok && one.lines.map((l) => l.text)).toEqual(["session started · claude-opus-5-5", "second process"]);
    expect(laneSessionLog(env.store, "nope")).toMatchObject({ ok: false, error: "not_found" });
    expect(laneSessionLog(env.store, "s-9")).toMatchObject({ ok: false, error: "log_unreadable" });
    const phase = join(laneDir("L2"), ".supervisor", "automate", "item.phase", "launch-pad");
    mkdirSync(phase, { recursive: true });
    writeFileSync(join(phase, "stream.log"), `${init("s-9")}${tool("s-9", "Read", { file_path: "/x/req.md" })}`);
    const p = laneSessionLog(env.store, "s-9");
    expect(p.ok && p.lines.map((l) => [l.kind, l.tool, l.text])).toEqual([
      ["start", null, "session started · claude-opus-5-5"],
      ["tool", "Read", "/x/req.md"],
    ]);
  });

  it("makes display lines: a result's outcome, control characters folded, unknown kinds skipped", () => {
    const text = `${j({ type: "result", subtype: "success", session_id: "a" })}${j({ type: "result", subtype: "error_max_turns", is_error: true, session_id: "a" })}${say("a", "two\u0007\nlines")}${j({ type: "rate_limit_event", session_id: "a" })}[not json\n`;
    expect(laneLogLines(text).map((l) => [l.kind, l.text])).toEqual([
      ["ok", "result: success"],
      ["error", "result: error_max_turns"],
      ["text", "two lines"],
    ]);
    expect(laneLogLines(text, "b")).toEqual([]);
  });
});
