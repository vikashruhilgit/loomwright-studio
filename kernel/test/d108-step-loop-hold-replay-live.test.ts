// D108 done-gate: the 2026-12-16 04:15:32Z watchdog wake of run automate-2026-12-09-005520 replayed on a COPY of the
// owner's studio.db.
//
// Opt-in, never in CI: it runs only when `D108_LIVE_DB` names a backup copy (`sqlite3 -readonly
// ~/.loomwright-studio/studio.db ".backup <dir>/studio.db"`), and refuses any path under the live data dir. The copy is
// rolled back to just before the live wake (event 127001, the `event_enqueued` of queue 15102, 04:15:32.565Z), with the
// run's linked coordinator as it was then (655; 657 was linked at 04:15:34Z), and the watchdog's pass is run at that
// moment on the lanes the lane watch last recorded (event 126525: L19 running, L20 held_for_load). The run's checkout is
// a temp copy of its run file alone. No process, Loomwright script or model runs.
// - With step-loop card #203 pending (as live): no watchdog step, so 657 would not have started.
// - The same moment with #203 withdrawn by the kernel: the live `wake` (the hold is the only difference).
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { watchLanes } from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { stepLoopHold } from "../src/sessions/step-loop.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D108_LIVE_DB;
const RUN = "automate-2026-12-09-005520";
const REAL_CHECKOUT = join(homedir(), "studio-work", "loomwright");
const LANES_SEEN = 126525;
/** The live moments: the 04:15:32Z wake with #203 pending, and the 04:44:57Z watchdog card #204 after the owner's no. */
const WAKE = { cut: 127001, at: "2026-12-16T04:15:32.565Z", coordinator: 655, pending203: true } as const;
const CARD = { cut: 127134, at: "2026-12-16T04:44:57.840Z", coordinator: 657, pending203: false } as const;
type Moment = typeof WAKE | typeof CARD;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A temp copy rolled back to just before the live wake, the run's checkout a temp copy of its run file. */
function setUp(m: Moment): Store {
  if (LIVE === undefined) throw new Error("D108_LIVE_DB is unset");
  if (resolve(LIVE).startsWith(resolve(homedir(), ".loomwright-studio"))) throw new Error("D108_LIVE_DB must be a backup copy, never the live studio.db");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d108-replay-")));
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
  db.prepare("DELETE FROM events WHERE id >= ?").run(m.cut);
  db.prepare("DELETE FROM event_queue WHERE enqueued_at >= ?").run(m.at);
  db.prepare("DELETE FROM approvals WHERE requested_at >= ?").run(m.at);
  // #203 was pending at 04:15:32Z (the owner's no came at 04:29:05Z); at 04:44:57Z it stood denied by the owner, as copied.
  if (m.pending203) db.prepare("UPDATE approvals SET status = 'pending', decision = NULL, decided_by = NULL, decided_at = NULL WHERE id = 203").run();
  db.prepare("DELETE FROM notifications WHERE created_at >= ?").run(m.at);
  db.prepare("DELETE FROM sessions WHERE started_at >= ?").run(m.at);
  db.prepare("UPDATE sessions SET status = 'completed' WHERE id = ? ").run(m.coordinator);
  db.prepare("UPDATE lane_runs SET coordinator_session = ?, settled_at = NULL WHERE parent_run_id = ?").run(m.coordinator, RUN);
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

describe.skipIf(LIVE === undefined)("D108 replay of the 2026-12-16 04:15:32Z watchdog wake on a copy of the owner's studio.db", () => {
  it("with #203 pending the watchdog takes no step, so coordinator 657 does not start; with #203 withdrawn it wakes as live", () => {
    const store = setUp(WAKE);
    const AT = WAKE.at;
    const run = openLaneRuns(store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
    const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
    const deps = { getSession, killSwitchEngaged: () => false, now: () => new Date(AT) };
    const doc = docOf(store);
    const hold = stepLoopHold(store, run);
    const held = watchLanes(store, run, doc, deps);
    const queued = store.prepare<[], number>("SELECT COUNT(*) FROM event_queue WHERE status = 'pending' AND source_ref LIKE 'lw-coordinator-wake:%'").pluck().get();
    console.log(`[d108-replay] hold: #${String(hold)}; watchdog steps at ${AT}: ${JSON.stringify(held)}; coordinator wakes queued: ${String(queued)}`);
    expect(hold).toBe(203);
    expect(held).toEqual([]);
    expect(queued).toBe(0);
    // The control: #203 withdrawn by the kernel (its premise gone), the same moment and read.
    store.prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = 'kernel', decided_at = ? WHERE id = 203").run(AT);
    expect(stepLoopHold(store, run)).toBeUndefined();
    const woke = watchLanes(store, run, doc, deps);
    console.log(`[d108-replay] control (#203 withdrawn): ${JSON.stringify(woke)}`);
    expect(woke).toEqual([expect.objectContaining({ key: "state L20 held_for_load", step: "wake", why: "nothing acted on L20 (held_for_load) for 20 min" })]);
    store.close();
  });

  it("after the owner's no on #203, the 04:44:57Z pass raises no watchdog card #204 and wakes nothing; with #203 withdrawn it asks as live", () => {
    const store = setUp(CARD);
    const run = openLaneRuns(store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
    const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
    const deps = { getSession, killSwitchEngaged: () => false, now: () => new Date(CARD.at) };
    const doc = docOf(store);
    const cards = (): number => store.prepare<[], number>("SELECT COUNT(*) FROM approvals WHERE json_extract(payload_json, '$.source') = 'lane-watchdog' AND status = 'pending'").pluck().get() ?? 0;
    const hold = stepLoopHold(store, run);
    const held = watchLanes(store, run, doc, deps);
    console.log(`[d108-replay] hold at ${CARD.at}: #${String(hold)}; watchdog steps: ${JSON.stringify(held)}; pending watchdog cards: ${cards()}`);
    expect(hold).toBe(203);
    expect(held).toEqual([]);
    expect(cards()).toBe(0);
    store.prepare("UPDATE approvals SET decided_by = 'kernel' WHERE id = 203").run();
    const asked = watchLanes(store, run, doc, deps);
    console.log(`[d108-replay] control (#203 withdrawn by the kernel): ${JSON.stringify(asked)}`);
    expect(asked).toEqual([expect.objectContaining({ key: "state L20 held_for_load", step: "card", why: "no card and no wake for L20 (held_for_load) for 20 min; no wake: a wake was already tried for this wait" })]);
    store.close();
  });
});
