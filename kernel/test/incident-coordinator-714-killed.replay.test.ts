// Incident replay (D123): coordinator 714 of run automate-2026-12-09-005520 killed mid-turn, 2026-12-17.
//
// Live: 714 delivered L21's AUT-DISMISS answer (`lane-answer --deliver-pending`, 03:09:26Z). At 03:09:33.152Z its CLI was
// SIGKILLed (event 131081, "Claude Code process terminated by signal SIGKILL"). The sender was another session's kernel
// started on a copy of studio.db: its orphan reap read 714's recorded group, matched the live CLI and killed it. The lane
// pass at 03:09:40.268Z (131087) read L21 `held_for_load`, and D63's wake refused: a failed coordinator was the owner's
// to resume. L21 read `stalled` from 03:11:58Z (131126), still with nothing armed, and the Manager told the owner to run
// a CLI command.
// Today, at the same lane passes: the 03:09:40 pass wakes the coordinator once, with the death as its reason, and the
// launch's note names it; the 03:09:56 pass (131092) and the 03:11:58 pass, where L21 reads stalled, wake nothing more,
// because the woken session reconciles L21 itself.
// The fixture is `fixtures/incidents/2026-12-17-coordinator-714-killed` (./replay/README.md).
import { afterEach, describe, expect, it } from "vitest";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import * as wake from "../src/loomwright/coordinator-wake.js";
import type { WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { cleanUpMoments, liveEvent, loadIncident, momentOf } from "./replay/harness.js";
import type { Moment } from "./replay/harness.js";

const fx = loadIncident("2026-12-17-coordinator-714-killed");
const RUN = fx.run;
const KILLED = 131081;
/** The lane passes after the death: the first (L21 held_for_load), the next, and the first that read L21 stalled. */
const PASSES = [
  { states: 131087, now: "2026-12-17T03:09:40.268Z" },
  { states: 131092, now: "2026-12-17T03:09:56.216Z" },
  { states: 131126, now: "2026-12-17T03:11:58.000Z" },
] as const;

afterEach(cleanUpMoments);

const docOf = (id: number): WakeDoc => {
  const p = liveEvent(fx, id) as { run_status?: string; lanes?: Record<string, string>; waves?: Record<string, string> };
  return { run_status: p.run_status ?? null, lanes: Object.entries(p.lanes ?? {}).map(([lane, state]) => ({ lane, state })), waves: Object.entries(p.waves ?? {}).map(([pr, state]) => ({ pr, state, lanes: [] })) };
};

const queuedWakes = (m: Moment) =>
  m.store
    .prepare<[], string>("SELECT payload_json FROM event_queue WHERE status = 'pending' AND source_ref LIKE 'lw-coordinator-wake:%'")
    .pluck()
    .all()
    .map((p) => (JSON.parse(p) as Record<string, Record<string, unknown>>)[AUTOMATE_RUN_KEY] as Record<string, unknown>);

function pass(m: Moment, run: LaneRunRow, i: number) {
  const getSession = (id: number) => m.store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
  const p = PASSES[i] as (typeof PASSES)[number];
  return wake.applyWake(m.store, run, docOf(p.states), { getSession, killSwitchEngaged: () => false, now: () => new Date(p.now) });
}

describe("incident replay: coordinator 714 killed mid-turn (2026-12-17 03:09:33Z)", () => {
  it("the fixture holds the death, and L21 held_for_load then stalled with nothing armed", () => {
    expect(liveEvent(fx, KILLED)).toMatchObject({ kind: "session_status", to: "failed", reason: "stream_error", error: "Claude Code process terminated by signal SIGKILL" });
    expect(docOf(PASSES[0].states).lanes).toContainEqual({ lane: "L21", state: "held_for_load" });
    expect(docOf(PASSES[2].states).lanes).toContainEqual({ lane: "L21", state: "stalled" });
    // Live, no wake followed the death: the run's one wake in the window is the earlier one for L21's answer.
    expect(fx.tables.events.filter((e) => e.kind === "coordinator_wake").map((e) => e.id)).toEqual([131018]);
  });

  it("the first lane pass after the death wakes the run once, naming 714's death; later passes wake nothing more", () => {
    const m = momentOf(fx, { cut: PASSES[0].states, now: PASSES[0].now, coordinator: 714 });
    const run = openLaneRuns(m.store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
    expect(pass(m, run, 0)).toMatchObject({ woke: true, keys: expect.arrayContaining(["coordinator 714 killed"]) });
    const queued = queuedWakes(m);
    expect(queued).toEqual([expect.objectContaining({ kind: "resume", run_id: RUN, coordinator_wake: run.id, wake_recovery: 714 })]);
    expect(m.recorded("coordinator_wake")).toEqual([expect.objectContaining({ reasons: expect.arrayContaining(["coordinator session 714 died mid-turn"]) })]);
    expect(pass(m, run, 1)).toMatchObject({ woke: false });
    expect(pass(m, run, 2)).toMatchObject({ woke: false });
    expect(queuedWakes(m)).toHaveLength(1);
  });
});
