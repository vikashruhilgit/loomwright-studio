// Incident replay (D95): the 4.9-hour battery sleep during run automate-2026-12-09-005520, 2026-12-16/17.
//
// Live: the Mac slept from 20:43:11Z to 01:40:06Z (battery at 1%; event 130801 `system_wake_detected`, gap 17,815 s).
// L21 and L22 were running, and the kernel's lane-wait step …c685e8 (coordinator 710, 20:01:39Z) was open. Every process
// froze and resumed: the lanes survived, the lane-wait's group was still there, and the kernel woke no coordinator and
// raised no card after the wake (the fixture ends at the wake; the live ledger shows nothing more for the run to 02:40Z).
// Today, replayed at the first passes after the wake: the step check leaves the surviving step open, the watchdog has
// no wait to time (the lanes were working), and nothing wakes. The control: had the step's group not survived, its end
// is recorded `died` with the sleep named, and its coordinator is woken once.
// The fixture is `fixtures/incidents/2026-12-17-battery-sleep` (./replay/README.md).
import { afterEach, describe, expect, it } from "vitest";
import { openWaits, watchLanes } from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { checkRunSteps } from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import { cleanUpMoments, liveEvent, liveEvents, loadIncident, momentOf } from "./replay/harness.js";
import type { Moment } from "./replay/harness.js";

const fx = loadIncident("2026-12-17-battery-sleep");
const RUN = fx.run;
const LANE_WAIT = "20261216T200139126Z-c685e8";
const WAKE = 130801;
const slept = { from: "2026-12-16T20:43:11.169Z", to: "2026-12-17T01:40:06.515Z" };
/** The first step check and watchdog passes after the wake (both run every 15 s). */
const PASSES = ["2026-12-17T01:40:10.000Z", "2026-12-17T01:40:25.000Z", "2026-12-17T02:05:00.000Z"];
/** The last lane states the lane watch recorded before the sleep: L21 and L22 running. */
const LANES_SEEN = 130680;

afterEach(cleanUpMoments);

const docOf = (): { run_status: string; lanes: { lane: string; state: string }[]; waves: [] } => {
  const p = liveEvent(fx, LANES_SEEN) as { lanes?: Record<string, string> };
  return { run_status: "running", lanes: Object.entries(p.lanes ?? {}).map(([lane, state]) => ({ lane, state })), waves: [] };
};

function deps(m: Moment, now: string, alive: boolean) {
  const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: () => alive, killGroup: async () => true };
  const getSession = (id: number) => m.store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
  return { now: () => new Date(now), getSession, killSwitchEngaged: () => false, procs, wokeFromSleep: slept };
}

describe("incident replay: the 4.9-hour battery sleep (2026-12-17 20:43–01:40Z)", () => {
  it("the fixture holds the live wake and the open lane-wait step, with L21 and L22 running", () => {
    expect(liveEvent(fx, WAKE)).toMatchObject({ kind: "system_wake_detected", ...slept, gap_ms: 17815346 });
    expect(liveEvents(fx, "run_step_started").map((s) => s.step)).toEqual([LANE_WAIT]);
    expect(liveEvents(fx, "run_step_ended").map((s) => s.step)).not.toContain(LANE_WAIT);
    expect(docOf().lanes.filter((l) => l.state === "running").map((l) => l.lane)).toEqual(["L21", "L22"]);
  });

  it("after the wake, with the step's group alive: no end recorded, no wait timed, no wake, no card", async () => {
    const m = momentOf(fx, { cut: WAKE + 1, now: PASSES[0], coordinator: 710 });
    const run = openLaneRuns(m.store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
    expect(openWaits(m.store, run.id).size).toBe(0);
    for (const now of PASSES) {
      expect(await checkRunSteps(m.store, deps(m, now, true))).toEqual([]);
      expect(watchLanes(m.store, run, docOf(), deps(m, now, true))).toEqual([]);
    }
    expect(m.recorded("run_step_ended")).toEqual([]);
    expect(m.recorded("coordinator_wake")).toEqual([]);
    expect(m.recorded("lane_wait_started")).toEqual([]);
    expect(m.store.prepare("SELECT COUNT(*) FROM approvals WHERE requested_at >= ?").pluck().get(m.cutAt)).toBe(0);
    m.close();
  });

  it("the control: had the step's group not survived, its end names the sleep and its coordinator is woken once", async () => {
    const m = momentOf(fx, { cut: WAKE + 1, now: PASSES[0], coordinator: 710 });
    const out = await checkRunSteps(m.store, deps(m, PASSES[0] as string, false));
    expect(out).toEqual([expect.objectContaining({ step: LANE_WAIT, ended: "died", settled: "woke" })]);
    expect(m.recorded("run_step_ended")).toEqual([expect.objectContaining({ step: LANE_WAIT, outcome: "died", after_sleep: slept })]);
    expect(await checkRunSteps(m.store, deps(m, PASSES[1] as string, false))).toEqual([]);
    expect(m.recorded("coordinator_wake")).toEqual([expect.objectContaining({ by: "run_step", step: LANE_WAIT, outcome: "died" })]);
    m.close();
  });
});
