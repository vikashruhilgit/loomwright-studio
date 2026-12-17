// Incident replay (D114): card #212, "wave-build failed 3 times in a row", run automate-2026-12-09-005520, 2026-12-16.
//
// Live: at 13:18:36Z the step loop counted three wave-build failures (event 129368) and raised card #212, so the kernel
// stopped waking the run's coordinator. Two of the three were Loomwright refusing a second wave-build while another
// held the run's lock (…3deba8 at 12:09Z, on …78f8ea's lock; …f50a3e at 13:18Z, on …adcf58's), and the first of them had
// woken a coordinator for nothing (event 129052, queue 15255). Only …78f8ea had failed. The owner denied #212 at 14:01Z.
// Today: a lock refusal is a duplicate start: it settles `duplicate`, wakes nothing, is no link in a chain, and raises
// no card. The fixture is `fixtures/incidents/2026-12-16-wave-7-al660` (./replay/README.md).
import { afterEach, describe, expect, it } from "vitest";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { checkRunSteps } from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import { stepLoopOf } from "../src/sessions/step-loop.js";
import { cleanUpMoments, liveEvent, liveGroupAt, loadIncident, momentOf } from "./replay/harness.js";
import type { MomentOptions } from "./replay/harness.js";

const fx = loadIncident("2026-12-16-wave-7-al660");
const RUN = fx.run;
const BUILD = "20261216T120545377Z-78f8ea";
const REBUILD = "20261216T131515065Z-adcf58";
const FIRST_REFUSAL = "20261216T120859705Z-3deba8";
const SECOND_REFUSAL = "20261216T131813035Z-f50a3e";

afterEach(cleanUpMoments);

async function pass(opts: MomentOptions) {
  const m = momentOf(fx, opts);
  const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: liveGroupAt(fx, m.now), killGroup: async () => true };
  const getSession = (id: number) => m.store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
  const out = await checkRunSteps(m.store, { now: () => new Date(m.now), getSession, killSwitchEngaged: () => false, procs });
  const run = openLaneRuns(m.store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
  const cards = m.store.prepare<[string], number>("SELECT COUNT(*) FROM approvals WHERE requested_at >= ?").pluck().get(m.cutAt) as number;
  return { m, out, run, cards };
}

describe("incident replay: card #212, two lock refusals counted as failures (D114, 2026-12-16)", () => {
  it("the fixture holds the live card: three 'failures', two of them lock refusals, and the owner's Deny", () => {
    expect(liveEvent(fx, 129368)).toMatchObject({ kind: "run_step_loop", step: SECOND_REFUSAL, repeats: 2, approval_id: 212, card: "raised", steps: [FIRST_REFUSAL, BUILD, SECOND_REFUSAL] });
    for (const id of [129050, 129365]) expect(String(liveEvent(fx, id).last_line)).toMatch(/^wave-build: refused — another wave-build for automate-2026-12-09-005520 is running \(lock /);
    expect(liveEvent(fx, 129052)).toMatchObject({ kind: "coordinator_wake", by: "run_step", step: FIRST_REFUSAL, queue_id: 15255 });
    expect(fx.tables.approvals.find((a) => a.id === 212)).toMatchObject({ status: "denied", decided_by: "owner" });
  });

  it("…3deba8, refused on …78f8ea's lock at 12:09Z: a duplicate start that wakes nothing", async () => {
    const r = await pass({ cut: 129050, now: "2026-12-16T12:09:22.285Z", coordinator: 688 });
    expect(r.out).toEqual([{ step: FIRST_REFUSAL, ended: "exited", settled: "duplicate", why: `lock_refused: held by step ${BUILD}` }]);
    expect(r.m.recorded("coordinator_wake")).toEqual([]);
    expect(r.cards).toBe(0);
    r.m.close();
  });

  it("…f50a3e, refused on …adcf58's lock at 13:18Z: a duplicate, no chain of three, no card", async () => {
    const r = await pass({ cut: 129365, now: "2026-12-16T13:18:36.933Z", coordinator: 694 });
    expect(r.out).toEqual([{ step: SECOND_REFUSAL, ended: "exited", settled: "duplicate", why: `lock_refused: held by step ${REBUILD}` }]);
    expect(stepLoopOf(r.m.store, r.run, r.run.checkout, SECOND_REFUSAL)).toBeUndefined();
    expect(stepLoopOf(r.m.store, r.run, r.run.checkout, BUILD)?.links.map((l) => l.step)).toEqual([BUILD]);
    expect(r.m.recorded("run_step_loop")).toEqual([]);
    expect(r.m.recorded("coordinator_wake")).toEqual([]);
    expect(r.cards).toBe(0);
    r.m.close();
  });
});
