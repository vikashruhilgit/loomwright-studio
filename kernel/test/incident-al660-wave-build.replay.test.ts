// Incident replay (D114): the AL-660 wave 7 build failures of run automate-2026-12-09-005520, 2026-12-16.
//
// Live: two wave-builds of about 70 minutes each (…78f8ea 12:05–13:14Z, …adcf58 13:15–14:29Z) STOPPED on local CI:
// the merged wave tree held loop-inventory id AL-660 twice. At 13:15:28Z the first end woke a coordinator (event 129280,
// queue 15272) with no reason: the wake carried no step, the coordinator's prompt was the bare `--resume`, and the
// ledger's `last_line` was cut at 300 characters, before the CI log's path. Coordinator 694 then started a third
// wave-build, refused on the rebuild's lock.
// Today: the wake names the step, and the run system prompt's note carries the whole STOPPED line; the second real
// failure (with the pre-fix card #212 left out, see ./incident-card-212.replay.test.ts) wakes with its own reason.
// The fixture is `fixtures/incidents/2026-12-16-wave-7-al660` (./replay/README.md).
import { afterEach, describe, expect, it } from "vitest";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import * as runSteps from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import { stepLoopOf } from "../src/sessions/step-loop.js";
import { cleanUpMoments, liveEvent, liveGroupAt, loadIncident, momentOf } from "./replay/harness.js";
import type { Moment, MomentOptions } from "./replay/harness.js";

const fx = loadIncident("2026-12-16-wave-7-al660");
const RUN = fx.run;
const BUILD = "20261216T120545377Z-78f8ea";
const REBUILD = "20261216T131515065Z-adcf58";
const REFUSED = "20261216T131813035Z-f50a3e";
/** The live settle of …78f8ea's end: its `event_enqueued` (129279), wake (129280) and settle (129281). */
const BUILD_SETTLE: MomentOptions = { cut: 129279, now: "2026-12-16T13:15:28.181Z", coordinator: 692 };

afterEach(cleanUpMoments);

/** One check pass at the moment, each step's group alive as it was live then. */
async function pass(m: Moment) {
  const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: liveGroupAt(fx, m.now), killGroup: async () => true };
  const getSession = (id: number) => m.store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
  const out = await runSteps.checkRunSteps(m.store, { now: () => new Date(m.now), getSession, killSwitchEngaged: () => false, procs });
  const run = openLaneRuns(m.store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
  const queued = m.store
    .prepare<[], string>("SELECT payload_json FROM event_queue WHERE status = 'pending' AND source_ref LIKE 'lw-coordinator-wake:%'")
    .pluck()
    .all()
    .map((p) => (JSON.parse(p) as Record<string, Record<string, unknown>>)[AUTOMATE_RUN_KEY] as Record<string, unknown>);
  const cards = m.store.prepare<[string], number>("SELECT COUNT(*) FROM approvals WHERE requested_at >= ?").pluck().get(m.cutAt) as number;
  return { out, run, queued, cards };
}

/** The STOPPED line of a step, as its output's last line (the fixture keeps the output's tail); `m` places its paths. */
function stoppedLine(step: string, m?: Moment): string {
  const f = fx.files.find((x) => x.path === `data/run-steps/step-${step}/output.log`);
  const lines = (f?.text ?? "").split("\n").filter((l) => l.trim() !== "");
  const line = lines[lines.length - 1] ?? "";
  return m === undefined ? line : m.place(line);
}

describe("incident replay: the AL-660 wave 7 build failures (D114, 2026-12-16)", () => {
  it("the fixture holds what live did: a reasonless wake, and a recorded line cut before the CI log's path", () => {
    expect(liveEvent(fx, 129280)).toMatchObject({ kind: "coordinator_wake", by: "run_step", step: BUILD, queue_id: 15272 });
    expect(liveEvent(fx, 129280)).not.toHaveProperty("wake_step");
    const recorded = String(liveEvent(fx, 129215).last_line);
    // The ledger keeps 300 characters (fewer here: the scrub shortened the home path in both); the line runs on.
    expect(stoppedLine(BUILD).startsWith(recorded)).toBe(true);
    expect(stoppedLine(BUILD).length).toBeGreaterThan(recorded.length + 100);
    expect(stoppedLine(BUILD)).toContain("wave-build: STOPPED — local CI failed");
    expect(recorded).not.toContain("ci-local.log");
    expect(stoppedLine(BUILD)).toContain("ci-local.log");
  });

  it("…78f8ea's end wakes a coordinator that is told the step and its whole STOPPED line", async () => {
    const m = momentOf(fx, BUILD_SETTLE);
    const r = await pass(m);
    expect(r.out).toEqual([expect.objectContaining({ step: BUILD, settled: "woke" })]);
    expect(r.queued).toEqual([expect.objectContaining({ kind: "resume", run_id: RUN, coordinator_wake: r.run.id, wake_step: BUILD })]);
    expect(typeof runSteps.stepWakeNote).toBe("function");
    const note = runSteps.stepWakeNote(m.store, BUILD, RUN) as string;
    expect(note).toContain(`kernel run step ${BUILD} (\`automate-wave.sh wave-build\`, started by session 686) exited 2 at `);
    expect(note).toContain(stoppedLine(BUILD, m));
    expect(note).toMatch(/log \/var\/folders\/xx\/yy\/T\/.*ci-local\.log; nothing pushed; worktree kept at /);
    // One real failure: the lock refusal before it (…3deba8) is no link.
    expect(stepLoopOf(m.store, r.run, r.run.checkout, BUILD)).toMatchObject({ chain: "failed", repeats: 0 });
    m.close();
  });

  it("…adcf58, the second 70-minute failure, wakes with its own reason: two real failures in the chain, no card", async () => {
    // The live kernel's pre-fix card for …f50a3e (#212: its request, loop event, looped settle, the owner's Deny and
    // its settle) is not what today's kernel records there; …f50a3e's end is settled again by this pass (a duplicate).
    const m = momentOf(fx, { cut: 129454, now: "2026-12-16T14:29:12.546Z", coordinator: 694, drop: { events: [129366, 129368, 129369, 129422, 129426], approvals: [212] } });
    const r = await pass(m);
    expect(r.out).toEqual([
      expect.objectContaining({ step: REBUILD, ended: "exited", settled: "woke" }),
      { step: REFUSED, settled: "duplicate", why: `lock_refused: held by step ${REBUILD}` },
    ]);
    expect(r.queued).toEqual([expect.objectContaining({ kind: "resume", run_id: RUN, wake_step: REBUILD })]);
    expect(stepLoopOf(m.store, r.run, r.run.checkout, REBUILD)?.links.map((l) => l.step)).toEqual([REBUILD, BUILD]);
    expect(runSteps.stepWakeNote(m.store, REBUILD, RUN)).toContain(stoppedLine(REBUILD, m));
    expect(r.cards).toBe(0);
    m.close();
  });
});
