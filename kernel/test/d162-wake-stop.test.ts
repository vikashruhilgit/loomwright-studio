// D162: the owner's one limit on a repeating coordinator wake, at `requestWake` (every wake owner's door).
//
// Live case replayed (run automate-2026-12-17-202218, 2026-12-19, the owner's studio.db read read-only): key
// `state L7 stalled` woke the coordinator 33 times that day, 26 from the lane watch and 7 from the watchdog; from 17:01
// to 17:12Z nine resumes, each relaunching L7, which stalled again. At each wake the run read L1..L6 `removed`, L7
// `stalled`. Never a real Loomwright, lane or model here: only the kernel's own records.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { WAKE_STOPPED_EVENT, WAKE_STOP_FILE, WAKE_STOP_SOURCE, isWakeStopWrite, readWakeStop, writeWakeStop } from "../src/loomwright/wake-stop.js";
import { OWNER_DECIDED_WAKES, requestWake } from "../src/loomwright/wake-supervisor.js";
import { Store } from "../src/store/index.js";

const RUN = "automate-2026-12-17-202218";
const KEY = "state L7 stalled";
const T0 = Date.parse("2026-12-19T17:01:00.000Z");
const at = (min: number): Date => new Date(T0 + min * 60_000);
const STALLED = { L1: "removed", L2: "removed", L3: "removed", L4: "removed", L5: "removed", L6: "removed", L7: "stalled" };
const RELAUNCHED = { ...STALLED, L7: "running" };

let tmp: string;
let store: Store;
let run: LaneRunRow;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d162-"));
  store = new Store({ dataDir: join(tmp, "data") });
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES ('/w/lw', ?, 916, 'lw-manager', 'x', ?)").run(RUN, at(-60).toISOString());
  run = openLaneRuns(store)[0] as LaneRunRow;
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const states = (when: Date, lanes: Record<string, string>): void =>
  void store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'lane_states_seen', 'kernel', ?)").run(when.toISOString(), JSON.stringify({ lane_run: run.id, parent_run_id: RUN, run_status: "running", lanes, waves: {} }));

/** One live wake as the kernel recorded it (its queued resume settled), then L7 relaunched and stalled again. */
function pastWake(n: number, owner = "lane_watch"): void {
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'coordinator_wake', 'kernel', 916, ?)").run(at(n).toISOString(), JSON.stringify({ lane_run: run.id, parent_run_id: RUN, checkout: "/w/lw", keys: [KEY], queue_id: 15_890 + n, joined: false, owner, reasons: ["L7 reads stalled"] }));
  states(new Date(at(n).getTime() + 45_000), RELAUNCHED);
  states(new Date(at(n).getTime() + 59_000), STALLED);
}

const laneWatch = (n: number) => requestWake(store, run, { owner: "lane_watch", keys: [KEY], reasons: ["L7 reads stalled"], now: at(n) });
const notices = (): string[] => store.prepare<[string], string>("SELECT title FROM notifications WHERE source = ? ORDER BY id").pluck().all(WAKE_STOP_SOURCE);
const held = (): number => store.prepare<[string], number>("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(WAKE_STOPPED_EVENT) as number;

describe("the owner's limit (D162)", () => {
  it("is the owner's inspectable file, absent by default, and its write is an owner route", () => {
    expect(readWakeStop(store.dataDir)).toEqual({ state: "unset", times: null });
    writeWakeStop(store, { times: 3 }, at(0));
    expect(JSON.parse(readFileSync(join(store.dataDir, WAKE_STOP_FILE), "utf8"))).toEqual({ times: 3 });
    expect(() => writeWakeStop(store, { times: 1 }, at(0))).toThrow(RangeError);
    writeWakeStop(store, null, at(0));
    expect(readWakeStop(store.dataDir).state).toBe("unset");
    expect(isWakeStopWrite("PUT", "/automate/wake-stop")).toBe(true);
    expect(isWakeStopWrite("GET", "/automate/wake-stop")).toBe(false);
  });

  it("with no limit set, the tenth wake goes ahead as before: nothing is built in", () => {
    states(at(0), STALLED);
    for (let n = 1; n <= 9; n++) pastWake(n);
    const w = laneWatch(10);
    expect(w).not.toMatchObject({ why: "repeat_held" });
    expect(held()).toBe(0);
  });
});

describe("the live L7 sequence (D162)", () => {
  beforeEach(() => {
    states(at(0), STALLED);
    writeWakeStop(store, { times: 3 }, at(0));
  });

  it("holds the fourth wake of the key with the run unchanged, and tells the owner once", () => {
    for (let n = 1; n <= 3; n++) pastWake(n);
    const w = laneWatch(4);
    expect(w).toMatchObject({ woke: false, why: "repeat_held", key: KEY });
    // The answer names the record it wrote.
    const recorded = store.prepare<[string], number>("SELECT id FROM events WHERE kind = ? ORDER BY id DESC LIMIT 1").pluck().get(WAKE_STOPPED_EVENT);
    expect(Number.isInteger(recorded)).toBe(true);
    expect((w as { event: number }).event).toBe(recorded);
    expect(notices()).toEqual([`Stopped waking run ${RUN} for "${KEY}"`]);
    // The lane watch keeps asking: each is held and recorded, never notified again, never queued.
    expect(laneWatch(5)).toMatchObject({ why: "repeat_held" });
    expect(laneWatch(6)).toMatchObject({ why: "repeat_held" });
    expect(notices()).toHaveLength(1);
    expect(held()).toBe(3);
    expect(store.prepare("SELECT COUNT(*) FROM event_queue").pluck().get()).toBe(0);
  });

  it("is one limit across owners: the watchdog's wake of the same key is held too", () => {
    for (let n = 1; n <= 2; n++) pastWake(n);
    pastWake(3, "watchdog");
    const w = requestWake(store, run, { owner: "watchdog", transition: "wait 77", keys: [KEY], reasons: ["L7 waited 20 min"], now: at(4), extra: { wait: 77 } });
    expect(w).toMatchObject({ why: "repeat_held", key: KEY });
  });

  it("re-arms when a lane changes: the next wake goes ahead and the count starts again", () => {
    for (let n = 1; n <= 3; n++) pastWake(n);
    expect(laneWatch(4)).toMatchObject({ why: "repeat_held" });
    states(at(5), { ...STALLED, L6: "awaiting_go" });
    expect(laneWatch(6)).not.toMatchObject({ why: "repeat_held" });
  });

  it("never holds the owner's own Continue", () => {
    for (let n = 1; n <= 3; n++) pastWake(n);
    const w = requestWake(store, run, { owner: "owner_continue", transition: "continue 9", keys: [KEY], reasons: ["the owner chose Continue on lane L7"], now: at(4), extra: { continue_event: 9, lane: "L7" } });
    expect(w).not.toMatchObject({ why: "repeat_held" });
  });

  it("never holds any owner-decided wake, by its owner: a yes on a step-loop card or a Retry on a run-login card, even carrying the key", () => {
    // D170: the owner's start that joined a live run (`queue_add`) is the owner's own action too.
    expect([...OWNER_DECIDED_WAKES].sort()).toEqual(["lane_parallel", "owner_continue", "queue_add", "run_login_card", "run_stall_card", "step_loop_card", "watchdog_card"]);
    for (let n = 1; n <= 3; n++) pastWake(n);
    for (const owner of ["step_loop_card", "run_login_card"] as const) {
      const w = requestWake(store, run, { owner, transition: `card ${owner}`, keys: [KEY], reasons: [`the owner's decision on a ${owner}`], now: at(4) });
      expect(w, owner).not.toMatchObject({ why: "repeat_held" });
    }
    expect(held()).toBe(0);
  });

  it("a fresh key bundled with an exhausted one still wakes: a killed coordinator's recovery beside the repeating L7 key", () => {
    writeWakeStop(store, { times: 3 }, at(0));
    for (let n = 1; n <= 3; n++) pastWake(n);
    expect(laneWatch(4)).toMatchObject({ why: "repeat_held" });
    const w = requestWake(store, run, { owner: "lane_watch", keys: ["coordinator 77 killed", KEY], reasons: ["the coordinator was killed", "L7 reads stalled"], now: at(5) });
    expect(w).not.toMatchObject({ why: "repeat_held" });
    expect(held()).toBe(1);
  });

  it("does not hold below the owner's count", () => {
    for (let n = 1; n <= 2; n++) pastWake(n);
    expect(laneWatch(3)).not.toMatchObject({ why: "repeat_held" });
  });
});
