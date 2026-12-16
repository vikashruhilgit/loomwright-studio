// D113 done-gate: the 2026-12-16 13:14:02Z watchdog wake of run automate-2026-12-09-005520 replayed on a COPY of the
// owner's studio.db.
//
// Opt-in, never in CI: it runs only when `D113_LIVE_DB` names a backup copy (`sqlite3 -readonly
// ~/.loomwright-studio/studio.db ".backup <dir>/studio.db"`), and refuses any path under the live data dir. The copy is
// rolled back to just before the live wake (event 129207, the `event_enqueued` of queue 15270, 13:14:02.402Z), with the
// run's linked coordinator as it was then (690; 692 was started by that wake), and the watchdog's pass is run at that
// moment on the lanes the lane watch last recorded (event 128908: L19 and L20 awaiting_merge). The run's checkout is a
// temp copy of its run file alone. The step check reads the step's own exit status and output from the live data dir
// (reads only) and writes only to the copy. No process, Loomwright script or model runs.
// - As live (wave-build `…78f8ea` exited at 13:14:01Z, its end not yet recorded): no watchdog step; then at 13:14:10Z
//   the step check records the end and its own end-wake is the run's one coordinator wake.
// - The control, the same moment with no kernel step of the run: the live `wake` for L19.
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { watchLanes } from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { checkRunSteps, openRunStepsOf, realRunStepProcs } from "../src/sessions/run-steps.js";
import { isProcessGroupAlive } from "../src/sessions/spawner.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D113_LIVE_DB;
const RUN = "automate-2026-12-09-005520";
const REAL_CHECKOUT = join(homedir(), "studio-work", "loomwright");
const LANES_SEEN = 128908;
const CUT = 129207;
const AT = "2026-12-16T13:14:02.402Z";
/** The live step check that recorded the end (event 129215). */
const ENDED_AT = "2026-12-16T13:14:10.007Z";
const COORDINATOR = 690;
const STEP = "20261216T120545377Z-78f8ea";
const STEP_PGID = 68038;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A temp copy rolled back to just before the live wake, the run's checkout a temp copy of its run file. */
function setUp(opts: { readonly noStep?: boolean } = {}): Store {
  if (LIVE === undefined) throw new Error("D113_LIVE_DB is unset");
  if (resolve(LIVE).startsWith(resolve(homedir(), ".loomwright-studio"))) throw new Error("D113_LIVE_DB must be a backup copy, never the live studio.db");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d113-replay-")));
  dirs.push(tmp);
  const data = join(tmp, "data");
  mkdirSync(data, { recursive: true });
  copyFileSync(LIVE, join(data, "studio.db"));
  const checkout = join(tmp, "loomwright");
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  copyFileSync(join(REAL_CHECKOUT, ".supervisor", "automate", `${RUN}.md`), join(checkout, ".supervisor", "automate", `${RUN}.md`));
  const db = new Database(join(data, "studio.db"));
  db.pragma("foreign_keys = OFF");
  const triggers = db.prepare<[], { sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('events', 'approvals')").all();
  for (const t of db.prepare<[], string>("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('events', 'approvals')").pluck().all()) db.exec(`DROP TRIGGER IF EXISTS "${t}"`);
  db.prepare("DELETE FROM events WHERE id >= ?").run(CUT);
  // The control: the same moment with no kernel step of the run in the ledger.
  if (opts.noStep === true) db.prepare("DELETE FROM events WHERE kind = 'run_step_started' AND json_extract(payload_json, '$.step') = ?").run(STEP);
  db.prepare("DELETE FROM event_queue WHERE enqueued_at >= ?").run(AT);
  db.prepare("DELETE FROM approvals WHERE requested_at >= ?").run(AT);
  db.prepare("DELETE FROM notifications WHERE created_at >= ?").run(AT);
  db.prepare("DELETE FROM sessions WHERE started_at >= ?").run(AT);
  db.prepare("UPDATE lane_runs SET coordinator_session = ?, settled_at = NULL WHERE parent_run_id = ?").run(COORDINATOR, RUN);
  for (const [t, c] of [["events", "payload_json"], ["event_queue", "payload_json"], ["lane_runs", "checkout"], ["sessions", "cwd"], ["approvals", "payload_json"]] as const) {
    db.prepare(`UPDATE ${t} SET ${c} = replace(${c}, ?, ?)`).run(REAL_CHECKOUT, checkout);
  }
  for (const t of triggers) db.exec(t.sql);
  db.close();
  return new Store({ dataDir: data });
}

/** The pass's read: the lanes the lane watch last recorded before the wake. */
function docOf(store: Store): { run_status: string; lanes: { lane: string; state: string }[]; waves: [] } {
  const p = JSON.parse(store.prepare<[number], string>("SELECT payload_json FROM events WHERE id = ?").pluck().get(LANES_SEEN) ?? "{}") as { lanes: Record<string, string> };
  return { run_status: "running", lanes: Object.entries(p.lanes).map(([lane, state]) => ({ lane, state })), waves: [] };
}

const wakesOf = (store: Store): Record<string, unknown>[] =>
  store
    .prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'coordinator_wake' AND id >= ? ORDER BY id")
    .pluck()
    .all(CUT)
    .map((p) => JSON.parse(p) as Record<string, unknown>);

describe.skipIf(LIVE === undefined)("D113 replay of the 2026-12-16 13:14:02Z watchdog wake on a copy of the owner's studio.db", () => {
  it("with wave-build exited and its end not yet recorded, the watchdog holds; the step's own end-wake is the one wake", async () => {
    const store = setUp();
    const run = openLaneRuns(store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
    const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
    const deps = (at: string) => ({ getSession, killSwitchEngaged: () => false, now: () => new Date(at) });
    const doc = docOf(store);
    const live = openRunStepsOf(store, run.checkout, RUN).map((s) => s.step);
    const notEnded = openRunStepsOf(store, run.checkout, RUN, () => true).map((s) => s.step);
    console.log(`[d113-replay] at ${AT}: group ${STEP_PGID} alive: ${String(isProcessGroupAlive(STEP_PGID))}; running steps: ${JSON.stringify(live)}; steps not seen to end: ${JSON.stringify(notEnded)}`);
    expect(isProcessGroupAlive(STEP_PGID)).toBe(false);
    expect(live).toEqual([]);
    expect(notEnded).toEqual([STEP]);
    const held = watchLanes(store, run, doc, deps(AT));
    console.log(`[d113-replay] watchdog steps at ${AT}: ${JSON.stringify(held)}; coordinator wakes: ${wakesOf(store).length}`);
    expect(held).toEqual([]);
    expect(wakesOf(store)).toEqual([]);
    // 13:14:10Z: the step check records the end (exit 2, STOPPED) and settles it in the same pass, with no coordinator live.
    const out = await checkRunSteps(store, { ...deps(ENDED_AT), procs: realRunStepProcs });
    const after = watchLanes(store, run, doc, deps(ENDED_AT));
    const wakes = wakesOf(store);
    console.log(`[d113-replay] step check at ${ENDED_AT}: ${JSON.stringify(out)}; watchdog after: ${JSON.stringify(after)}; coordinator wakes: ${JSON.stringify(wakes)}`);
    expect(out).toEqual([expect.objectContaining({ step: STEP, ended: "exited", settled: "woke" })]);
    expect(after).toEqual([]);
    expect(wakes).toEqual([expect.objectContaining({ lane_run: run.id, by: "run_step", step: STEP, outcome: "exited" })]);
    store.close();
  });

  it("the control: the same moment with no kernel step of the run wakes the coordinator for L19, as live", () => {
    const store = setUp({ noStep: true });
    const run = openLaneRuns(store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
    const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
    const woke = watchLanes(store, run, docOf(store), { getSession, killSwitchEngaged: () => false, now: () => new Date(AT) });
    console.log(`[d113-replay] control (no step) at ${AT}: ${JSON.stringify(woke)}`);
    expect(woke).toEqual([expect.objectContaining({ key: "state L19 awaiting_merge", step: "wake", why: "nothing acted on L19 (awaiting_merge) for 61 min", queue_id: 15270 })]);
    store.close();
  });
});
