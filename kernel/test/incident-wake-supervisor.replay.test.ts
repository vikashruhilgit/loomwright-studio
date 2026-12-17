// Incident replay (D124): the wave 7 incidents of run automate-2026-12-09-005520, 2026-12-16, through the one wake
// supervisor (`../src/loomwright/wake-supervisor.ts`). Each moment is the live one. Every trigger that could act there
// is run there: the lane watchdog, the step check twice, a card's settle. The test asserts the run gets one wake for
// the transition, and that the wake carries its owner, its transition and its reason. The fixture is
// `fixtures/incidents/2026-12-16-wave-7-al660` (./replay/README.md).
//
// - The duplicate rebuild (13:14Z). The lane watchdog woke coordinator 692 one second after wave-build …78f8ea exited,
//   and 692 started a second build. The watchdog is the backstop, so it yields to the step's own end-wake.
// - The AL-660 wake (13:15:28Z, event 129280). …78f8ea's end woke 694 with no reason on record. Today its wake is the
//   step check's alone, and it says why: the step, its kind and its exit.
// - Card #212 (13:18:36Z). Two lock refusals counted as failures. A refusal is no transition, so it reaches the
//   supervisor not at all; the one real failure is woken for once, however many passes read it.
import { afterEach, describe, expect, it } from "vitest";
import { wakeReasonNote } from "../src/loomwright/coordinator-wake.js";
import { watchLanes } from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { checkRunSteps } from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import * as supervisor from "../src/loomwright/wake-supervisor.js";
import { cleanUpMoments, liveEvent, liveEvents, liveGroupAt, loadIncident, momentOf } from "./replay/harness.js";
import type { Moment } from "./replay/harness.js";

const fx = loadIncident("2026-12-16-wave-7-al660");
const RUN = fx.run;
const BUILD = "20261216T120545377Z-78f8ea";
const REBUILD = "20261216T131515065Z-adcf58";
const SECOND_REFUSAL = "20261216T131813035Z-f50a3e";
/** The live watchdog wake (its `event_enqueued`), one second after the build exited. */
const WATCHDOG_WAKE = 129207;
const WATCHDOG_AT = "2026-12-16T13:14:02.402Z";
const ENDED_AT = "2026-12-16T13:14:10.007Z";
/** The lanes the lane watch last recorded before 13:14Z (L19 and L20 awaiting_merge). */
const LANES_SEEN = 128908;

afterEach(cleanUpMoments);

function depsAt(m: Moment, when: string) {
  const getSession = (id: number) => m.store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
  return { getSession, killSwitchEngaged: () => false, now: () => new Date(when) };
}

function docOf(): { run_status: string; lanes: { lane: string; state: string }[]; waves: [] } {
  const p = liveEvent(fx, LANES_SEEN) as { lanes?: Record<string, string> };
  return { run_status: "running", lanes: Object.entries(p.lanes ?? {}).map(([lane, state]) => ({ lane, state })), waves: [] };
}

const runOf = (m: Moment): LaneRunRow => openLaneRuns(m.store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
const exitedProcs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: () => false, killGroup: async () => true };
const liveProcs = (m: Moment): RunStepProcs => ({ ...exitedProcs, isGroupAlive: liveGroupAt(fx, m.now) });
const queuedWakes = (m: Moment): number => m.store.prepare<[string], number>("SELECT COUNT(*) FROM event_queue WHERE source_ref LIKE 'lw-coordinator-wake:%' AND enqueued_at >= ?").pluck().get(m.cutAt) ?? 0;

describe("incident replay through the wake supervisor (D124)", () => {
  it("the duplicate rebuild: at 13:14:02Z the backstop yields to the build's own end, and every trigger after makes one wake", async () => {
    // Live: the watchdog woke for L19 here (queue 15270), and coordinator 692 started …adcf58.
    expect(liveEvents(fx, "lane_watchdog", WATCHDOG_WAKE).find((e) => e.key === "state L19 awaiting_merge")).toMatchObject({ step: "wake", queue_id: 15270 });
    const m = momentOf(fx, { cut: WATCHDOG_WAKE, now: WATCHDOG_AT, coordinator: 690 });
    const run = runOf(m);
    expect(typeof supervisor.backstopYield).toBe("function");
    expect(supervisor.backstopYield(m.store, run)).toBe(`kernel_step_live: step ${BUILD}`);
    expect(watchLanes(m.store, run, docOf(), depsAt(m, WATCHDOG_AT))).toEqual([]);
    // 13:14:10Z: the step check records the end and wakes; a second pass, and the watchdog again, add nothing.
    const first = await checkRunSteps(m.store, { ...depsAt(m, ENDED_AT), procs: exitedProcs });
    expect(first).toEqual([expect.objectContaining({ step: BUILD, settled: "woke" })]);
    expect(await checkRunSteps(m.store, { ...depsAt(m, ENDED_AT), procs: exitedProcs })).toEqual([]);
    expect(supervisor.backstopYield(m.store, run)).toMatch(/^resume_queued: queue \d+$/);
    expect(watchLanes(m.store, run, docOf(), depsAt(m, ENDED_AT))).toEqual([]);
    expect(queuedWakes(m)).toBe(1);
    expect(m.recorded("coordinator_wake")).toEqual([expect.objectContaining({ owner: "run_step", by: "run_step", transition: `step ${BUILD}` })]);
    // A second ask for the same transition, as a part that re-read the end would make, is a duplicate.
    expect(m.store.transaction(() => supervisor.requestWake(m.store, run, { owner: "run_step", transition: `step ${BUILD}`, reasons: ["again"], now: new Date(ENDED_AT) }))).toMatchObject({ woke: false, why: "duplicate" });
    expect(queuedWakes(m)).toBe(1);
    m.close();
  });

  it("the duplicate rebuild's control: with no step of the run, the backstop's wake says why, which 692 never heard", () => {
    const starts = fx.tables.events.filter((e) => e.kind === "run_step_started" && String(e.payload_json).includes(BUILD)).map((e) => e.id as number);
    const m = momentOf(fx, { cut: WATCHDOG_WAKE, now: WATCHDOG_AT, coordinator: 690, drop: { events: starts } });
    const run = runOf(m);
    const woke = watchLanes(m.store, run, docOf(), depsAt(m, WATCHDOG_AT));
    expect(woke).toEqual([expect.objectContaining({ key: "state L19 awaiting_merge", step: "wake" })]);
    const q = (woke[0] as { queue_id: number }).queue_id;
    // Live 129207's wake recorded no reasons, so its session's note was empty.
    expect(liveEvents(fx, "coordinator_wake", WATCHDOG_WAKE)[0]).not.toHaveProperty("reasons");
    expect(wakeReasonNote(m.store, q)).toContain("nothing acted on L19 (awaiting_merge) for 61 min (the lane watchdog");
    expect(m.recorded("coordinator_wake")).toEqual([expect.objectContaining({ owner: "watchdog", transition: expect.stringMatching(/^wait \d+$/) })]);
    m.close();
  });

  it("the AL-660 wake: …78f8ea's end at 13:15:28Z is one wake, the step check's, and it carries its reason", async () => {
    // Live 129280: `by: run_step` with no reasons and no transition; the session's note had nothing.
    expect(liveEvent(fx, 129280)).toMatchObject({ kind: "coordinator_wake", by: "run_step", step: BUILD });
    expect(liveEvent(fx, 129280)).not.toHaveProperty("reasons");
    const m = momentOf(fx, { cut: 129279, now: "2026-12-16T13:15:28.181Z", coordinator: 692 });
    const out = await checkRunSteps(m.store, { ...depsAt(m, m.now), procs: liveProcs(m) });
    expect(out).toEqual([expect.objectContaining({ step: BUILD, settled: "woke" })]);
    expect(await checkRunSteps(m.store, { ...depsAt(m, m.now), procs: liveProcs(m) })).toEqual([]);
    expect(watchLanes(m.store, runOf(m), docOf(), depsAt(m, m.now))).toEqual([]);
    const wakes = m.recorded("coordinator_wake");
    expect(wakes).toEqual([
      expect.objectContaining({ owner: "run_step", transition: `step ${BUILD}`, reasons: [`kernel run step ${BUILD} (automate-wave.sh wave-build, started by session 686) exited 2`] }),
    ]);
    expect(queuedWakes(m)).toBe(1);
    // D114's note stays the step's own; the supervisor's record of this same step is not repeated in it.
    expect(wakeReasonNote(m.store, wakes[0]?.queue_id as number, { exceptStep: BUILD })).toBeUndefined();
    m.close();
  });

  it("card #212: the refusal at 13:18:36Z reaches no owner, and the build it refused on wakes once when it ends", async () => {
    const m = momentOf(fx, { cut: 129454, now: "2026-12-16T14:29:12.546Z", coordinator: 694, drop: { events: [129366, 129368, 129369, 129422, 129426], approvals: [212] } });
    const out = await checkRunSteps(m.store, { ...depsAt(m, m.now), procs: liveProcs(m) });
    expect(out).toEqual([expect.objectContaining({ step: REBUILD, settled: "woke" }), expect.objectContaining({ step: SECOND_REFUSAL, settled: "duplicate" })]);
    expect(await checkRunSteps(m.store, { ...depsAt(m, m.now), procs: liveProcs(m) })).toEqual([]);
    expect(m.recorded("coordinator_wake")).toEqual([expect.objectContaining({ owner: "run_step", transition: `step ${REBUILD}` })]);
    expect(m.recorded("coordinator_wake").some((w) => String(w.transition).includes(SECOND_REFUSAL))).toBe(false);
    expect(queuedWakes(m)).toBe(1);
    m.close();
  });
});
