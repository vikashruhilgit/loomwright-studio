// Incident replay (D113): the duplicate wave 7 rebuild of run automate-2026-12-09-005520, 2026-12-16.
//
// Live: wave-build …78f8ea exited 2 (STOPPED, local CI failed on the AL-660 duplicate) at 13:14:01Z. Its end was not
// yet recorded (the step check runs every 15 s) when the lane watchdog's pass at 13:14:02.402Z read "nothing coming" and
// woke a coordinator for L19, quiet 61 min awaiting_merge (event 129207, queue 15270). That coordinator (692) never saw
// the STOPPED line and started a second ~70 min build (…adcf58), which failed the same way at 14:29Z.
// Today: the watchdog holds while a kernel step of the run is not yet seen to end, and the step check's own end-wake
// at 13:14:10Z is the run's one wake. The fixture is `fixtures/incidents/2026-12-16-wave-7-al660` (./replay/README.md).
import { afterEach, describe, expect, it } from "vitest";
import { watchLanes } from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { checkRunSteps } from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import { cleanUpMoments, liveEvent, liveEvents, loadIncident, momentOf } from "./replay/harness.js";
import type { Moment } from "./replay/harness.js";

const fx = loadIncident("2026-12-16-wave-7-al660");
const RUN = fx.run;
const BUILD = "20261216T120545377Z-78f8ea";
/** The live watchdog wake (event 129207 is its `event_enqueued`). */
const LIVE_WAKE = 129207;
const AT = "2026-12-16T13:14:02.402Z";
/** The live step check that recorded the build's end (event 129215). */
const ENDED_AT = "2026-12-16T13:14:10.007Z";
/** The lanes the lane watch last recorded before the wake (L19 and L20 awaiting_merge). */
const LANES_SEEN = 128908;

afterEach(cleanUpMoments);

/** The step's group is gone (it exited); every other step of the run is settled by then. */
const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: () => false, killGroup: async () => true };

function at(m: Moment, when: string) {
  const getSession = (id: number) => m.store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
  return { getSession, killSwitchEngaged: () => false, now: () => new Date(when) };
}

function docOf(): { run_status: string; lanes: { lane: string; state: string }[]; waves: [] } {
  const p = liveEvent(fx, LANES_SEEN) as { lanes?: Record<string, string> };
  return { run_status: "running", lanes: Object.entries(p.lanes ?? {}).map(([lane, state]) => ({ lane, state })), waves: [] };
}

describe("incident replay: the duplicate wave 7 rebuild (D113, 2026-12-16 13:14Z)", () => {
  it("the fixture holds the live wake: the watchdog woke for L19 one second after wave-build exited", () => {
    const wake = liveEvents(fx, "lane_watchdog", LIVE_WAKE).find((e) => e.key === "state L19 awaiting_merge");
    expect(wake).toMatchObject({ step: "wake", why: "nothing acted on L19 (awaiting_merge) for 61 min", queue_id: 15270 });
    expect(liveEvents(fx, "run_step_started").map((e) => [e.step, e.session])).toContainEqual(["20261216T131515065Z-adcf58", 692]);
  });

  it("with the build exited and its end not yet recorded, the watchdog holds; the step check's end-wake is the one wake", async () => {
    const m = momentOf(fx, { cut: LIVE_WAKE, now: AT, coordinator: 690 });
    const run = openLaneRuns(m.store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
    expect(watchLanes(m.store, run, docOf(), at(m, AT))).toEqual([]);
    expect(m.recorded("coordinator_wake")).toEqual([]);
    // 13:14:10Z: the step check records the end (exit 2, STOPPED) and settles it in the same pass.
    const out = await checkRunSteps(m.store, { ...at(m, ENDED_AT), procs });
    expect(out).toEqual([expect.objectContaining({ step: BUILD, ended: "exited", settled: "woke" })]);
    expect(watchLanes(m.store, run, docOf(), at(m, ENDED_AT))).toEqual([]);
    expect(m.recorded("coordinator_wake")).toEqual([expect.objectContaining({ lane_run: run.id, by: "run_step", step: BUILD, outcome: "exited" })]);
    m.close();
  });

  it("the control: the same moment with no kernel step of the run wakes for L19 word for word as live", () => {
    const starts = fx.tables.events.filter((e) => e.kind === "run_step_started" && String(e.payload_json).includes(BUILD)).map((e) => e.id as number);
    const m = momentOf(fx, { cut: LIVE_WAKE, now: AT, coordinator: 690, drop: { events: starts } });
    const run = openLaneRuns(m.store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
    const woke = watchLanes(m.store, run, docOf(), at(m, AT));
    const live = liveEvents(fx, "lane_watchdog", LIVE_WAKE).find((e) => e.key === "state L19 awaiting_merge");
    expect(woke).toEqual([expect.objectContaining({ key: "state L19 awaiting_merge", step: "wake", why: live?.why })]);
    m.close();
  });
});
