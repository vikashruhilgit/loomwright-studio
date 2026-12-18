// D149 done-gate: the fixed watchdog on the live run automate-2026-12-17-202218, on a COPY of the owner's studio.db.
//
// Opt-in, never in CI. It runs only when both of these are set:
// - `D149_LIVE_DB` names a backup copy (`sqlite3 -readonly ~/.loomwright-studio/studio.db ".backup <dir>/studio.db"`).
//   A path under the live data dir is refused.
// - `D149_LANE_STATUS` names a capture of the run's `lane-status --json`.
// Each case works on a fresh temp copy. The run's checkout is a temp copy of its run file alone. The lanes' own
// checkouts (merge-watch markers) are read where they are, read only, and `ps` is the real `ps`. No Loomwright script,
// lane or model runs, and nothing outside the temp dirs is written.
// - Now: L3 (Serialize behind L1) and L2 and L4 (merge parks with live watchers) read as waiting. One period on, the
//   watchdog takes no wake, release or card step.
// - A doctored copy: L1 stalled, with L2's watcher gone. L1 reads as stuck and gets the ladder's first step.
// - 05:26:01.304Z replayed (the copy rolled back to just before card #238, event 135835, with coordinator 799 as it was
//   then): no card. Live, this pass raised #238 and #239 (events 135837 and 135840).
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { parseWakeDoc } from "../src/loomwright/coordinator-wake.js";
import type { WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { laneWaitPurpose, watchLanes } from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { psRead } from "../src/loomwright/lanes.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D149_LIVE_DB;
const STATUS = process.env.D149_LANE_STATUS;
const RUN = "automate-2026-12-17-202218";
const REAL_CHECKOUT = join(homedir(), "studio-work", "loomwright");
/** The live pass that raised #238 and #239: its first row (approval_requested #238), and its time. */
const CUT = 135835;
const AT_0526 = "2026-12-18T05:26:01.304Z";
/** The run's coordinator before that pass (802 was started at 05:27:05Z by L4's wake). */
const COORDINATOR_0526 = 799;
/** The lanes the lane watch last recorded before 05:26:01Z (event 135826). */
const STATES_0526: Record<string, string> = { L1: "running", L2: "escalated", L3: "scope_hold", L4: "awaiting_input" };

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setUp(rollback?: { readonly cut: number; readonly at: string; readonly coordinator: number }): Store {
  if (LIVE === undefined) throw new Error("D149_LIVE_DB is unset");
  if (resolve(LIVE).startsWith(resolve(homedir(), ".loomwright-studio"))) throw new Error("D149_LIVE_DB must be a backup copy, never the live studio.db");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d149-replay-")));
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
  if (rollback !== undefined) {
    db.prepare("DELETE FROM events WHERE id >= ?").run(rollback.cut);
    db.prepare("DELETE FROM event_queue WHERE enqueued_at >= ?").run(rollback.at);
    db.prepare("DELETE FROM approvals WHERE requested_at >= ?").run(rollback.at);
    db.prepare("DELETE FROM notifications WHERE created_at >= ?").run(rollback.at);
    db.prepare("DELETE FROM sessions WHERE started_at > ?").run(rollback.at);
    // Sessions that ended after the cut: the status their own last `session_status` event before it recorded.
    db.prepare(
      `UPDATE sessions SET ended_at = NULL, status = COALESCE((SELECT json_extract(e.payload_json, '$.to') FROM events e
         WHERE e.kind = 'session_status' AND e.session_id = sessions.id ORDER BY e.id DESC LIMIT 1), 'running') WHERE ended_at > ?`,
    ).run(rollback.at);
    db.prepare("UPDATE lane_runs SET coordinator_session = ?, settled_at = NULL WHERE parent_run_id = ?").run(rollback.coordinator, RUN);
  }
  for (const [t, c] of [["events", "payload_json"], ["event_queue", "payload_json"], ["lane_runs", "checkout"], ["sessions", "cwd"], ["approvals", "payload_json"]] as const) {
    db.prepare(`UPDATE ${t} SET ${c} = replace(${c}, ?, ?)`).run(REAL_CHECKOUT, checkout);
  }
  for (const t of triggers) db.exec(t.sql);
  db.close();
  return new Store({ dataDir: data });
}

const captured = (): string => readFileSync(STATUS as string, "utf8");
const liveDoc = (): WakeDoc => parseWakeDoc(captured()) as WakeDoc;
const runOf = (store: Store): LaneRunRow => openLaneRuns(store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
const depsOf = (store: Store, at: Date) => ({
  getSession: (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id),
  killSwitchEngaged: () => false,
  now: () => at,
  ps: psRead,
});
const newRows = (store: Store, from: number): { kind: string; payload: Record<string, unknown> }[] =>
  store
    .prepare<[number], { kind: string; payload_json: string }>("SELECT kind, payload_json FROM events WHERE id > ? AND kind IN ('lane_watchdog', 'coordinator_wake', 'approval_requested') ORDER BY id")
    .all(from)
    .map((r) => ({ kind: r.kind, payload: JSON.parse(r.payload_json) as Record<string, unknown> }));
const lastEvent = (store: Store): number => store.prepare<[], number>("SELECT MAX(id) FROM events").pluck().get() ?? 0;

describe.skipIf(LIVE === undefined || STATUS === undefined)("D149 on the live run automate-2026-12-17-202218 (a copy of the owner's studio.db)", () => {
  it("now: L3 waits for L1 (Serialize), L2 and L4 wait for their merges; one period on, no wake, release or card", () => {
    const doc = liveDoc();
    const purposes = Object.fromEntries(doc.lanes.map((l) => [l.lane, laneWaitPurpose(doc, l.lane, psRead) ?? null]));
    console.log(`[d149-live] lanes now: ${JSON.stringify(doc.lanes)}`);
    console.log(`[d149-live] laneWaitPurpose now: ${JSON.stringify(purposes, null, 1)}`);
    expect(purposes.L1).toBeNull();
    expect(purposes.L3).toMatch(/^L1 first: a Serialize answer runs L3 after L1, and L1 reads /);
    expect(purposes.L2).toMatch(/^the merge of https:\/\/github\.com\/vikashruhilgit\/loomwright\/pull\/1233: its merge watcher \(pid \d+\) is running$/);
    expect(purposes.L4).toMatch(/^the merge of https:\/\/github\.com\/vikashruhilgit\/loomwright\/pull\/1235: its merge watcher \(pid \d+\) is running$/);

    const store = setUp();
    const run = runOf(store);
    const from = lastEvent(store);
    // One pass now and one a full default period (20 min) plus margin later, with the same lanes and live watchers.
    const now = new Date();
    const steps = [...watchLanes(store, run, doc, depsOf(store, now)), ...watchLanes(store, run, doc, depsOf(store, new Date(now.getTime() + 45 * 60_000)))];
    console.log(`[d149-live] watchdog steps (now, now+45m): ${JSON.stringify(steps.map((s) => [s.key, s.step, s.why]))}`);
    console.log(`[d149-live] new rows: ${JSON.stringify(newRows(store, from))}`);
    expect(steps.filter((s) => s.step !== "waiting")).toEqual([]);
    expect(newRows(store, from).filter((r) => r.kind !== "lane_watchdog")).toEqual([]);
    store.close();
  });

  it("a doctored copy: L1 stalled and L2's watcher gone read as stuck, and L1 gets the ladder's first step", () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d149-doctored-")));
    dirs.push(tmp);
    // L2's checkout as a copy with its marker naming a pid that runs nothing.
    const l2 = join(tmp, "L2");
    mkdirSync(join(l2, ".supervisor", "automate"), { recursive: true });
    writeFileSync(join(l2, ".supervisor", "automate", `${RUN}-L2.merge-watch`), "pid\t999999\npr_url\thttps://github.com/vikashruhilgit/loomwright/pull/1233\nstarted\t2026-12-18T04:24:52Z\n");
    const raw = JSON.parse(captured().trim().split("\n").filter((l) => l.startsWith("{")).pop() as string) as { lanes: Record<string, unknown>[] };
    raw.lanes = raw.lanes.map((l) => (l.lane === "L1" ? { ...l, state: "stalled" } : l.lane === "L2" ? { ...l, path: l2 } : l));
    const doc = parseWakeDoc(JSON.stringify(raw)) as WakeDoc;
    const purposes = Object.fromEntries(doc.lanes.map((l) => [l.lane, laneWaitPurpose(doc, l.lane, psRead) ?? null]));
    console.log(`[d149-live] doctored laneWaitPurpose: ${JSON.stringify(purposes, null, 1)}`);
    expect(purposes.L1).toBeNull();
    expect(purposes.L2).toBeNull();
    // L3's Serialize still waits on L1: a stalled L1 is not closed out, so the hold stays deliberate.
    expect(purposes.L3).toMatch(/^L1 first: .* L1 reads stalled$/);

    const store = setUp();
    const run = runOf(store);
    const now = new Date();
    watchLanes(store, run, doc, depsOf(store, now));
    const later = watchLanes(store, run, doc, depsOf(store, new Date(now.getTime() + 21 * 60_000)));
    console.log(`[d149-live] doctored watchdog steps at +21m: ${JSON.stringify(later.map((s) => [s.key, s.step, s.why]))}`);
    expect(later.find((s) => s.key === "state L1 stalled")).toMatchObject({ step: expect.stringMatching(/^(wake|card)$/) });
    // L2's wait already had its wake and a card settled by a wake (#239, wake_came): no repeat card (D149).
    expect(later.filter((s) => s.key === "state L2 escalated" && s.step === "card")).toEqual([]);
    store.close();
  });

  it("05:26:01.304Z replayed: the pass that raised #238 and #239 raises no card", () => {
    const store = setUp({ cut: CUT, at: AT_0526, coordinator: COORDINATOR_0526 });
    const run = runOf(store);
    expect(run.coordinator_session).toBe(COORDINATOR_0526);
    const live = liveDoc();
    // The lane states of 05:25:45Z; L3's scope_wait (set 2026-12-17T15:19:03Z) and each lane's checkout from the capture.
    const doc: WakeDoc = { ...live, lanes: live.lanes.map((l) => ({ ...l, state: STATES_0526[l.lane] ?? l.state })) };
    const from = lastEvent(store);
    const steps = watchLanes(store, run, doc, depsOf(store, new Date(AT_0526)));
    console.log(`[d149-live] 05:26:01.304Z replay steps: ${JSON.stringify(steps.map((s) => [s.key, s.step, s.why]))}`);
    expect(steps.filter((s) => s.step === "card")).toEqual([]);
    expect(steps.map((s) => [s.key, s.step])).toEqual(expect.arrayContaining([["state L2 escalated", "waiting"], ["state L3 scope_hold", "waiting"]]));
    expect(newRows(store, from).filter((r) => r.kind === "approval_requested")).toEqual([]);
    expect(store.prepare("SELECT COUNT(*) FROM approvals WHERE json_extract(payload_json, '$.source') = 'lane-watchdog' AND requested_at >= ?").pluck().get(AT_0526)).toBe(0);
    store.close();
  });

  it("the control: the same 05:26:01.304Z pass with no scope_wait and no watcher seen raises #238 and #239 as live", () => {
    const store = setUp({ cut: CUT, at: AT_0526, coordinator: COORDINATOR_0526 });
    const run = runOf(store);
    const live = liveDoc();
    // What the kernel read before D149: states only (no scope_wait, no checkout), so no wait reads as deliberate.
    const doc: WakeDoc = { ...live, lanes: live.lanes.map((l) => ({ lane: l.lane, state: STATES_0526[l.lane] ?? l.state, pr: l.pr ?? null })) };
    const steps = watchLanes(store, run, doc, depsOf(store, new Date(AT_0526)));
    console.log(`[d149-live] control 05:26:01.304Z steps: ${JSON.stringify(steps.map((s) => [s.key, s.step, s.why, s.approval_id]))}`);
    // Exactly the live pass: #238 for L3 (event 135837), then #239 for L2 (event 135840), with the live words.
    expect(steps.map((s) => [s.key, s.step, s.why, s.approval_id])).toEqual([
      ["state L3 scope_hold", "card", "no card and no wake for L3 (scope_hold) for 38 min; no wake: a wake was already tried for this wait", 238],
      ["state L2 escalated", "card", "no card and no wake for L2 (escalated) for 38 min; no wake: a wake was already tried for this wait", 239],
    ]);
    store.close();
  });
});
