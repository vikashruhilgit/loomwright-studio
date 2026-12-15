// 2026-12-11: the Queue tab plan row's state (running, parked or stranded, start, reading) and its wave progress line,
// derived only from reads the tab already makes. The waves are run automate-2026-12-09-005520's own.
import { describe, expect, it } from "vitest";
import type { LaneRunView, LoomwrightBacklogPlan, LoomwrightRunWaves, PausedRunView } from "../../api/contract";
import { laneTally, laneTallyText, planRunState, sharedRunWords, sharedUnfinishedRuns, unfinishedRun, waveProgressText } from "./planRun";
import type { PlanRunReads } from "./planRun";

const RUN = "automate-2026-12-09-005520";
const WAVE_2_UNDER_WAY: LoomwrightRunWaves = { current: 2, built: [{ wave: 1, round: 2, pr: 1148, merged: true }], closed_out: 3 };

type PlanRun = LoomwrightBacklogPlan["runs"][number];
const planOf = (...runs: PlanRun[]): Pick<LoomwrightBacklogPlan, "runs"> => ({ runs });
const planRun = (over: Partial<PlanRun> = {}): PlanRun => ({ run_id: RUN, status: "running", origin: "checkout", parallel: 3, waves: WAVE_2_UNDER_WAY, own: true, shared_items: 42, ...over });

const paused = (over: Partial<PausedRunView> = {}): PausedRunView => ({
  agent: "lw-manager",
  checkout: "/w",
  repo: "o/r",
  run_id: RUN,
  title: "all open items",
  pause_reason: null,
  item: null,
  pr: null,
  stranded: true,
  lanes: [],
  lane_runs: [],
  blocked: null,
  resume_at: null,
  last_session: { id: 456, status: "completed", message: "I could not run the lane helpers." },
  ...over,
});

const laneRun = (over: Partial<LaneRunView> = {}): LaneRunView => ({
  lane_run: 7,
  parent_run_id: RUN,
  coordinator_session: 429,
  agent: "lw-manager",
  settled: false,
  coordinator_tokens: 0,
  lane_tokens: 0,
  lanes: [
    { lane: "L4", item: "a", state: "running", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false },
    { lane: "L5", item: "b", state: "awaiting_merge", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false },
    { lane: "L6", item: "c", state: "running", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false },
  ],
  questions: [],
  read_error: null,
  not_cli_login: [],
  last_stop: null,
  ...over,
});

const reads = (over: Partial<PlanRunReads> = {}): PlanRunReads => ({ paused: [], lanes: [], running: null, known: true, ...over });

describe("planRunState", () => {
  it("running: the run file reads running and the kernel lists no Resume (live coordinator): wave, lanes by state, the live session", () => {
    const s = planRunState(planOf(planRun()), reads({ lanes: [laneRun()], running: { session_id: 457, agent: "lw-manager" } }));
    expect(s).toEqual({ kind: "running", runId: RUN, waves: WAVE_2_UNDER_WAY, lanes: [["running", 2], ["awaiting_merge", 1]], session: 457, paused: null });
  });

  it("running: listed with its own lanes in flight (coordinator ended, lanes work on); the session is its newest", () => {
    const listed = paused({ stranded: false, lanes: [{ lane: "L4", state: "running" }], lane_runs: [{ lane: "L4", run_id: null, item: "a", state: "running", pr: null }], blocked: "lanes_running" });
    const s = planRunState(planOf(planRun()), reads({ paused: [listed], lanes: [laneRun()] }));
    expect(s).toMatchObject({ kind: "running", lanes: [["running", 1]], session: 456, paused: listed });
  });

  it("running with no session read: the linked run's first coordinator", () => {
    expect(planRunState(planOf(planRun()), reads({ lanes: [laneRun()] }))).toMatchObject({ kind: "running", session: 429 });
  });

  it("stranded: listed, no lane in flight; parked: listed and paused", () => {
    expect(planRunState(planOf(planRun()), reads({ paused: [paused()] }))).toMatchObject({ kind: "parked", runId: RUN, run: { stranded: true } });
    expect(planRunState(planOf(planRun({ status: "paused" })), reads({ paused: [paused({ stranded: false, pause_reason: "awaiting_owner" })] }))).toMatchObject({ kind: "parked", run: { stranded: false } });
  });

  it("start: no run, a done run, a meta copy, or a paused run the kernel no longer lists (retired)", () => {
    expect(planRunState(planOf(), reads())).toEqual({ kind: "start" });
    expect(planRunState(planOf(planRun({ status: "done" })), reads())).toEqual({ kind: "start" });
    expect(planRunState(planOf(planRun({ origin: "meta" })), reads())).toEqual({ kind: "start" });
    expect(planRunState(planOf(planRun({ status: "paused" })), reads())).toEqual({ kind: "start" });
  });

  it("reading: an unfinished run before the paused-runs read lands (or after it failed): no Start", () => {
    expect(planRunState(planOf(planRun()), reads({ known: false }))).toEqual({ kind: "reading", runId: RUN });
  });

  it("the newest unfinished run is the plan's (runs are newest first)", () => {
    expect(unfinishedRun(planOf(planRun({ run_id: "new", status: "done" }), planRun({ run_id: "older" })))?.run_id).toBe("older");
  });
});

describe("words", () => {
  it("lane counts by state", () => {
    expect(laneTallyText(laneTally(laneRun().lanes))).toBe("2 running, 1 awaiting merge");
  });

  it("wave progress from the run file's lines", () => {
    expect(waveProgressText(WAVE_2_UNDER_WAY)).toBe("Wave 1 done (PR #1148 merged, 3 lanes closed out) · wave 2 under way");
    expect(waveProgressText({ current: 1, built: [{ wave: 1, round: 1, pr: 1140, merged: false }], closed_out: 0 })).toBe("Wave 1 built: PR #1140 waits for your merge");
    // A wave rebuilt in rounds counts once, by its last build.
    expect(waveProgressText({ current: 1, built: [{ wave: 1, round: 1, pr: 1140, merged: false }, { wave: 1, round: 2, pr: 1148, merged: true }], closed_out: 3 })).toBe("Wave 1 done (PR #1148 merged, 3 lanes closed out)");
    expect(waveProgressText({ current: 3, built: [{ wave: 1, round: null, pr: 1, merged: true }, { wave: 2, round: null, pr: 2, merged: true }], closed_out: 6 })).toBe("Waves 1 to 2 done (PR #2 merged, 6 lanes closed out) · wave 3 under way");
    expect(waveProgressText({ current: null, built: [], closed_out: 0 })).toBe("No wave built yet");
    expect(waveProgressText({ current: 1, built: [], closed_out: 0 })).toBe("Wave 1 under way");
    expect(waveProgressText(null)).toBeNull();
    expect(waveProgressText(undefined)).toBeNull();
  });

  it("D99: a per-PR run (wave_mode off) says no wave PR is coming, never 'no wave built yet' or 'wave N under way'", () => {
    expect(waveProgressText({ current: 1, built: [], closed_out: 0, mode: "off" })).toBe("No wave PR: each lane's PR merges on its own");
    expect(waveProgressText({ current: null, built: [], closed_out: 2, mode: "off" })).toBe("No wave PR: each lane's PR merges on its own · 2 lanes merged and closed out");
    // `on` (hand-written) and null read as a wave run.
    expect(waveProgressText({ current: 1, built: [], closed_out: 0, mode: "on" })).toBe("Wave 1 under way");
    expect(waveProgressText({ current: 1, built: [], closed_out: 0, mode: null })).toBe("Wave 1 under way");
  });
});

// 2026-12-11 (owner, live on automate-2026-12-09-005520): the all-open-items run's 42 items span many plans. Only the
// plan that started it (the kernel's `own`) carries its state; the others say they share items, never Resume.
describe("a parallel run whose items span several plans", () => {
  const shared = planRun({ own: false, shared_items: 3 });

  it("is not a plan's run when the plan only shares items with it", () => {
    expect(unfinishedRun(planOf(shared))).toBeUndefined();
    expect(planRunState(planOf(shared), reads({ paused: [paused()] }))).toEqual({ kind: "start" });
    expect(planRunState(planOf(shared), reads({ known: false }))).toEqual({ kind: "start" });
  });

  it("is the run of the plan that started it, stranded with Resume", () => {
    expect(planRunState(planOf(planRun()), reads({ paused: [paused()] }))).toMatchObject({ kind: "parked", runId: RUN, run: { stranded: true } });
  });

  it("an older kernel that sends no `own` claims nothing", () => {
    const { own: _own, ...old } = planRun();
    expect(unfinishedRun(planOf(old))).toBeUndefined();
  });

  it("a plan that shares items gets a note naming the run and how many", () => {
    expect(sharedUnfinishedRuns(planOf(shared, planRun({ run_id: "automate-2026-12-01-000000", own: false, status: "done", shared_items: 2 })))).toEqual([{ runId: RUN, items: 3 }]);
    expect(sharedUnfinishedRuns(planOf(planRun()))).toEqual([]);
    expect(sharedRunWords(3, RUN)).toBe(`3 of its items are in run ${RUN}`);
    expect(sharedRunWords(1, RUN)).toBe(`1 of its items is in run ${RUN}`);
  });
});
