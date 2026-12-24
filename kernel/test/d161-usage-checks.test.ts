// D161: the owner's unusual-use checks, alerts and their clearing.
//
// Live case replayed (run automate-2026-12-17-202218, 2026-12-19, the owner's studio.db read read-only): from 17:01 to
// 17:12Z key `state L7 stalled` woke the coordinator about once a minute (lane_watch; the watchdog joined at 17:33).
// Between two wakes the lane watch recorded L7 `running` then `stalled` again (`lane_states_seen` 140724 → 140754), but
// at every wake the run read L1..L6 `removed`, L7 `stalled`. Each wake started a coordinator (918, 920, …) and each
// coordinator's end a Manager stop judge (919, 921, …).
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localDay } from "../src/budget/internal.js";
import {
  USAGE_CHECKS_FILE,
  checkUsageChecks,
  checksOnSince,
  clearAlert,
  dismissAll,
  isUsageChecksWrite,
  openAlerts,
  proposeUsageChecks,
  readUsageChecks,
  runUsageChecks,
  usageChecksDue,
  writeUsageChecks,
} from "../src/budget/usage-checks.js";
import type { UsageChecks } from "../src/budget/usage-checks.js";
import { startReasonWindow } from "../src/gui/budget-audit.js";
import { alertSummaryOf } from "../src/gui/usage-alerts.js";
import { wakeRepeat } from "../src/loomwright/wake-repeats.js";
import { Store } from "../src/store/index.js";

const RUN = "automate-2026-12-17-202218";
const CHECKOUT = "/Users/o/studio-work/loomwright";
const T0 = Date.parse("2026-12-19T17:01:00.000Z");
const at = (min: number): Date => new Date(T0 + min * 60_000);
const IDLE = { L1: "removed", L2: "removed", L3: "removed", L4: "removed", L5: "removed", L6: "removed", L7: "stalled" };
const RELAUNCHED = { ...IDLE, L7: "running" };

let tmp: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d161-"));
  store = new Store({ dataDir: join(tmp, "data") });
  store.prepare("INSERT INTO lane_runs (id, checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (3, ?, ?, 916, 'lw-manager', 'x', ?)").run(CHECKOUT, RUN, at(-60).toISOString());
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const event = (when: Date, kind: string, payload: unknown, session: number | null = null): number =>
  Number(store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, 'kernel', ?, ?)").run(when.toISOString(), kind, session, JSON.stringify(payload)).lastInsertRowid);
const states = (when: Date, lanes: Record<string, string>): number => event(when, "lane_states_seen", { lane_run: 3, parent_run_id: RUN, run_status: "running", lanes, waves: {} });
function session(id: number, reason: string, when: Date, tokens: number, cost: number, detail: unknown = null, status = "completed", cwd = CHECKOUT): void {
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, start_reason, start_detail_json, started_at) VALUES (?, 'lw-manager', ?, ?, ?, ?, ?)").run(id, status, cwd, reason, detail === null ? null : JSON.stringify(detail), when.toISOString());
  store.prepare("INSERT INTO budget (day, session_id, agent, model, input_tokens, cost_usd, recorded_at) VALUES (?, ?, 'lw-manager', 'm', ?, ?, ?)").run(localDay(when), id, tokens, cost, when.toISOString());
}

/** One live minute: the wake (and its launch), the coordinator, its stop judge, L7 relaunched then stalled again. */
function liveWake(n: number, owner = "lane_watch"): void {
  const when = at(n);
  const queue = 15_890 + n;
  event(when, "coordinator_wake", { lane_run: 3, parent_run_id: RUN, checkout: CHECKOUT, keys: ["state L7 stalled"], queue_id: queue, joined: false, owner, reasons: ["L7 reads stalled"] }, 916);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${queue}:automate-run`, JSON.stringify({ session_id: 900 + 2 * n }));
  session(900 + 2 * n, "coordinator_wake", new Date(when.getTime() + 50_000), 400_000, 0.6, { lane_run: 3, keys: ["state L7 stalled"], owners: [owner] });
  session(901 + 2 * n, "manager_check", new Date(when.getTime() + 55_000), 40_000, 0.2, { judge: "stop", of_session: 900 + 2 * n });
  states(new Date(when.getTime() + 45_000), RELAUNCHED);
  states(new Date(when.getTime() + 59_000), IDLE);
}

const set = (checks: UsageChecks): void => void writeUsageChecks(store, checks, at(0));
const notifications = (): { title: string; source: string }[] => store.prepare<[], { title: string; source: string }>("SELECT title, source FROM notifications ORDER BY id").all();

describe("the owner's setting (D161)", () => {
  it("with no file, no check runs: nothing is built in", () => {
    states(at(0), IDLE);
    for (let n = 1; n <= 9; n++) liveWake(n);
    expect(readUsageChecks(store.dataDir)).toEqual({ state: "unset", checks: null });
    expect(runUsageChecks(store, at(12))).toEqual({ opened: 0, cleared: 0 });
    expect(openAlerts(store)).toEqual([]);
  });

  it("is written as the owner's inspectable file, and refuses a bad value naming why", () => {
    set({ every_minutes: 5, repeat_wake: { times: 3, within_minutes: 30 } });
    expect(JSON.parse(readFileSync(join(store.dataDir, USAGE_CHECKS_FILE), "utf8"))).toEqual({ every_minutes: 5, repeat_wake: { times: 3, within_minutes: 30 } });
    expect(() => writeUsageChecks(store, { every_minutes: 0 }, at(0))).toThrow(/every_minutes/);
    expect(checkUsageChecks({ every_minutes: 5, surprise: 1 })).toMatchObject({ ok: false });
    expect(checkUsageChecks({ every_minutes: 5, repeat_wake: { times: 1, within_minutes: 30 } })).toMatchObject({ ok: false });
    writeUsageChecks(store, null, at(0));
    expect(existsSync(join(store.dataDir, USAGE_CHECKS_FILE))).toBe(false);
  });

  it("its writes are owner routes a kernel session is refused", () => {
    expect(isUsageChecksWrite("PUT", "/budget/usage-checks")).toBe(true);
    expect(isUsageChecksWrite("POST", "/budget/alerts/4/mute")).toBe(true);
    expect(isUsageChecksWrite("POST", "/budget/alerts/4/dismiss")).toBe(true);
    expect(isUsageChecksWrite("GET", "/budget/alerts")).toBe(false);
  });

  it("Wright's proposal is computed from the owner's week and saves nothing", () => {
    states(at(0), IDLE);
    for (let n = 1; n <= 9; n++) liveWake(n);
    const p = proposeUsageChecks(store, at(12));
    expect(p.sessions_read).toBe(18);
    expect(p.checks).toMatchObject({ every_minutes: 5, heavy_session: { p90_multiple: 3, max_tokens: 400_000 }, repeat_wake: { times: 3, within_minutes: 30 }, idle_burn: { tokens: 80_000 } });
    expect(p.basis.map((b) => b.rule)).toContain("idle_burn");
    expect(checkUsageChecks(p.checks)).toMatchObject({ ok: true });
    expect(readUsageChecks(store.dataDir).state).toBe("unset");
  });
});

describe("repeat wake: the live L7 sequence (D161)", () => {
  beforeEach(() => {
    states(at(0), IDLE);
    for (let n = 1; n <= 9; n++) liveWake(n);
  });

  it("reads the nine wakes as one repeat, though the lane watch saw L7 move between each", () => {
    const rep = wakeRepeat(store, 3, "state L7 stalled", at(-1).toISOString());
    expect(rep?.wakes).toHaveLength(9);
    expect(JSON.parse(rep?.states as string)).toEqual({ run_status: "running", lanes: IDLE, waves: {} });
  });

  it("opens one alert with its evidence and one notification, and stops nothing", () => {
    set({ every_minutes: 5, repeat_wake: { times: 3, within_minutes: 30 } });
    expect(runUsageChecks(store, at(12))).toEqual({ opened: 1, cleared: 0 });
    const [a] = openAlerts(store);
    expect(a?.rule).toBe("repeat_wake");
    expect(a?.key).toBe("repeat_wake:3:state L7 stalled");
    expect(a?.title).toBe('"state L7 stalled" woke the coordinator 9 times with nothing changing');
    const ev = JSON.parse(a?.evidence_json as string) as { sessions: number[]; tokens: number; cost_usd: number; wake_key: string; run_id: string };
    expect(ev.sessions).toHaveLength(18);
    expect(ev.tokens).toBe(9 * 440_000);
    expect(ev.cost_usd).toBeCloseTo(7.2);
    expect(ev).toMatchObject({ wake_key: "state L7 stalled", run_id: RUN });
    expect(notifications()).toEqual([{ title: 'Unusual use: "state L7 stalled" woke the coordinator 9 times with nothing changing', source: "kernel:usage-alert" }]);
    // A second pass refreshes, never opens a second alert or notification.
    expect(runUsageChecks(store, at(13))).toEqual({ opened: 0, cleared: 0 });
    expect(notifications()).toHaveLength(1);
    expect(store.prepare("SELECT COUNT(*) FROM event_queue").pluck().get()).toBe(0);
    expect(store.prepare("SELECT COUNT(*) FROM approvals").pluck().get()).toBe(0);
  });

  it("does not open when the run moved between wakes", () => {
    set({ every_minutes: 5, repeat_wake: { times: 3, within_minutes: 30 } });
    states(at(9.99), { ...IDLE, L6: "awaiting_go" });
    liveWake(10);
    // The newest wake reads other states: a run of one.
    expect(wakeRepeat(store, 3, "state L7 stalled", at(-1).toISOString())?.wakes).toHaveLength(1);
  });

  it("clears when its cause stops: the key stops repeating within the owner's window", () => {
    set({ every_minutes: 5, repeat_wake: { times: 3, within_minutes: 30 } });
    runUsageChecks(store, at(12));
    // Still inside the window: still repeating, still open.
    expect(runUsageChecks(store, at(30))).toEqual({ opened: 0, cleared: 0 });
    // No wake of it for a whole window: the repeat stopped.
    expect(runUsageChecks(store, at(45))).toEqual({ opened: 0, cleared: 1 });
    expect(store.prepare("SELECT cleared_by FROM usage_alerts").pluck().get()).toBe("cause_stopped");
  });

  it("muting the rule clears its open alert and keeps it from running; a dismissal clears one", () => {
    set({ every_minutes: 5, repeat_wake: { times: 3, within_minutes: 30 } });
    runUsageChecks(store, at(12));
    writeUsageChecks(store, { every_minutes: 5, repeat_wake: { times: 3, within_minutes: 30 }, muted: ["repeat_wake"] }, at(13));
    expect(openAlerts(store)).toEqual([]);
    expect(store.prepare("SELECT cleared_by FROM usage_alerts").pluck().get()).toBe("owner_muted");
    expect(runUsageChecks(store, at(14))).toEqual({ opened: 0, cleared: 0 });
  });

  it("a setting written without its clearing (killed between the two) is settled by the next pass", () => {
    set({ every_minutes: 5, repeat_wake: { times: 3, within_minutes: 30 } });
    runUsageChecks(store, at(12));
    // The owner's new file landed, but the kernel died before the alerts were cleared.
    writeFileSync(join(store.dataDir, USAGE_CHECKS_FILE), JSON.stringify({ every_minutes: 5, repeat_wake: { times: 3, within_minutes: 30 }, muted: ["repeat_wake"] }));
    expect(openAlerts(store)).toHaveLength(1);
    expect(runUsageChecks(store, at(13))).toEqual({ opened: 0, cleared: 1 });
    expect(store.prepare("SELECT cleared_by FROM usage_alerts").pluck().get()).toBe("owner_muted");
  });
});

describe("the other rules (D161)", () => {
  it("heavy session: over the owner's absolute limit, or N × its reason's p90 once there are enough peers", () => {
    for (let i = 0; i < 12; i++) session(100 + i, "coordinator_wake", at(i), 900_000, 4);
    session(200, "coordinator_wake", at(20), 12_000_000, 60, null, "running");
    set({ every_minutes: 5, heavy_session: { p90_multiple: 3 } });
    runUsageChecks(store, at(21));
    expect(openAlerts(store).map((a) => a.key)).toEqual(["heavy_session:200"]);
    expect(alertSummaryOf(store)).toMatchObject({ open: 1, burning: 1, newest: { title: "Session 200 used 12,000,000 tokens" } });
    // A fact: it does not clear on its own, even once the session ends.
    store.prepare("UPDATE sessions SET status = 'completed' WHERE id = 200").run();
    expect(runUsageChecks(store, at(60 * 30))).toEqual({ opened: 0, cleared: 0 });
    expect(alertSummaryOf(store)).toMatchObject({ open: 1, burning: 0 });
  });

  it("heavy session: a session with use since the checks went on opens once; the owner's Dismiss holds, never reopened by a later pass", () => {
    set({ every_minutes: 5, heavy_session: { max_tokens: 5_000_000 } });
    session(500, "coordinator_wake", at(10), 12_000_000, 60);
    expect(runUsageChecks(store, at(11))).toEqual({ opened: 1, cleared: 0 });
    const [a] = openAlerts(store);
    expect(a?.key).toBe("heavy_session:500");
    store.transaction(() => clearAlert(store, a?.id as number, "owner_dismissed", at(12)));
    expect(runUsageChecks(store, at(13))).toEqual({ opened: 0, cleared: 0 });
    expect(runUsageChecks(store, at(60))).toEqual({ opened: 0, cleared: 0 });
    expect(notifications()).toHaveLength(1);
  });

  it("a dismissed live alert stays cleared while its cause holds, and opens again only after the cause stopped and came back", () => {
    for (let h = 2; h < 30; h++) session(300 + h, "owner_chat", new Date(T0 - h * 3_600_000), 100_000, 0.5);
    session(400, "coordinator_wake", at(-10), 2_000_000, 10);
    set({ every_minutes: 5, rate_spike: { multiple: 3, min_tokens_per_hour: 500_000 } });
    runUsageChecks(store, at(0));
    const [a] = openAlerts(store);
    store.transaction(() => clearAlert(store, a?.id as number, "owner_dismissed", at(1)));
    // Still spiking: the owner's Dismiss holds.
    expect(runUsageChecks(store, at(5))).toEqual({ opened: 0, cleared: 0 });
    // The spike passed: the key is released.
    expect(runUsageChecks(store, at(70))).toEqual({ opened: 0, cleared: 0 });
    expect(store.prepare("SELECT released_at FROM usage_alerts WHERE id = ?").pluck().get(a?.id)).toBe(at(70).toISOString());
    // A new spike opens a new alert.
    session(401, "coordinator_wake", at(75), 3_000_000, 15);
    expect(runUsageChecks(store, at(80))).toEqual({ opened: 1, cleared: 0 });
  });

  it("overhead share: today's wakes, checks and messages over the owner's percent", () => {
    session(1, "run_work", at(0), 100_000, 1);
    session(2, "coordinator_wake", at(1), 800_000, 4);
    session(3, "manager_check", at(2), 100_000, 0.5);
    set({ every_minutes: 5, overhead_share: { percent: 50, min_tokens: 500_000 } });
    runUsageChecks(store, at(3));
    expect(openAlerts(store).map((a) => a.title)).toEqual(["Overhead is 90% of today's tokens"]);
  });

  it("idle burn: tokens while no lane builds, cleared once a lane builds again", () => {
    states(at(0), RELAUNCHED);
    states(at(1), { ...IDLE, L7: "awaiting_go" });
    session(10, "coordinator_wake", at(2), 300_000, 1);
    // The Manager's check of 10 runs in the Manager's memory, not the checkout: it is still this run's.
    session(11, "manager_check", at(3), 300_000, 1, { judge: "stop", of_session: 10 }, "completed", "/Users/o/.loomwright-studio/memory/lw-manager");
    // The same agent coordinating another run in another checkout: never this run's spend.
    session(12, "coordinator_wake", at(3), 5_000_000, 20, null, "running", "/Users/o/studio-work/other");
    set({ every_minutes: 5, idle_burn: { tokens: 500_000 } });
    runUsageChecks(store, at(4));
    expect(openAlerts(store).map((a) => a.rule)).toEqual(["idle_burn"]);
    const ev = JSON.parse(openAlerts(store)[0]?.evidence_json as string) as { sessions: number[]; tokens: number };
    expect(ev.sessions.sort()).toEqual([10, 11]);
    expect(ev.tokens).toBe(600_000);
    expect(alertSummaryOf(store).burning).toBe(0);
    states(at(5), RELAUNCHED);
    expect(runUsageChecks(store, at(6))).toEqual({ opened: 0, cleared: 1 });
  });

  it("rate spike: the last hour well over a normal hour", () => {
    for (let h = 2; h < 30; h++) session(300 + h, "owner_chat", new Date(T0 - h * 3_600_000), 100_000, 0.5);
    session(400, "coordinator_wake", at(-10), 2_000_000, 10);
    set({ every_minutes: 5, rate_spike: { multiple: 3, min_tokens_per_hour: 500_000 } });
    runUsageChecks(store, at(0));
    expect(openAlerts(store).map((a) => a.rule)).toEqual(["rate_spike"]);
    // An hour later nothing new was spent: the spike stopped.
    expect(runUsageChecks(store, at(61))).toEqual({ opened: 0, cleared: 1 });
  });

  it("the periodic pass runs at most every every_minutes, and not at all with no setting", () => {
    session(2, "coordinator_wake", at(1), 800_000, 4);
    usageChecksDue(store, at(2));
    set({ every_minutes: 5, overhead_share: { percent: 50, min_tokens: 0 } });
    usageChecksDue(store, at(2));
    expect(openAlerts(store)).toHaveLength(1);
    store.prepare("DELETE FROM usage_alerts").run();
    usageChecksDue(store, at(4));
    expect(openAlerts(store)).toHaveLength(0);
    usageChecksDue(store, at(8));
    expect(openAlerts(store)).toHaveLength(1);
  });
});

describe("turning the checks on, lane builds and Dismiss all (D165)", () => {
  /** A budget row of `session` recorded from lane `lane`'s Loomwright build (`lane_usage`). */
  function laneBuild(sessionId: number, lane: string, when: Date, tokens: number, cost: number): void {
    const id = Number(store.prepare("INSERT INTO budget (day, session_id, agent, model, input_tokens, cost_usd, recorded_at) VALUES (?, ?, 'lw-manager', 'm', ?, ?, ?)").run(localDay(when), sessionId, tokens, cost, when.toISOString()).lastInsertRowid);
    store.prepare("INSERT INTO lane_usage (key, lane_run, lane, source, model, counted_tokens, budget_id, recorded_at) VALUES (?, 3, ?, 'phase:supervisor', 'm', ?, ?, ?)").run(`k${id}`, lane, tokens, id, when.toISOString());
  }

  it("D189: overhead share leaves out the lane builds a coordinator records, and agrees with the page", () => {
    // 2026-12-24's shape: the alert said 96% while most of the coordinators' tokens were their lanes' builds.
    session(1, "run_work", at(0), 850_000, 5);
    session(2, "coordinator_wake", at(1), 3_000_000, 15);
    session(3, "manager_check", at(2), 1_400_000, 7);
    laneBuild(2, "L1", at(3), 15_000_000, 150);
    set({ every_minutes: 5, overhead_share: { percent: 50, min_tokens: 1_800_000 } });
    expect(runUsageChecks(store, at(4))).toEqual({ opened: 0, cleared: 0 });
    // More wakes with no builds: now it is truly high, and the alert carries the page's own figures.
    session(4, "coordinator_wake", at(5), 20_000_000, 100);
    expect(runUsageChecks(store, at(6))).toEqual({ opened: 1, cleared: 0 });
    const day = localDay(at(6));
    const page = startReasonWindow(store, day, day);
    const ev = JSON.parse(openAlerts(store)[0]?.evidence_json as string) as { tokens: number; cost_usd: number; detail: string };
    expect(openAlerts(store)[0]?.title).toBe("Overhead is 61% of today's tokens");
    expect(ev.tokens).toBe(page.overhead_tokens);
    expect(ev.tokens).toBe(24_400_000);
    expect(ev.cost_usd).toBe(122);
    expect(ev.detail).toContain("24,400,000 of 40,250,000 tokens");
    expect(page.counted_tokens).toBe(40_250_000);
  });

  it("D189: an overhead alert already open is never cleared or rewritten by the new count; the owner dismisses it", () => {
    session(2, "coordinator_wake", at(1), 1_000_000, 5);
    laneBuild(2, "L1", at(1), 9_000_000, 90);
    set({ every_minutes: 5, overhead_share: { percent: 50, min_tokens: 1_800_000 } });
    store
      .prepare("INSERT INTO usage_alerts (rule, key, title, evidence_json, status, opened_at, updated_at) VALUES ('overhead_share', ?, 'Overhead is 100% of today''s tokens', '{}', 'open', ?, ?)")
      .run(`overhead_share:${localDay(at(2))}`, at(2).toISOString(), at(2).toISOString());
    expect(runUsageChecks(store, at(3))).toEqual({ opened: 0, cleared: 0 });
    expect(openAlerts(store).map((a) => a.title)).toEqual(["Overhead is 100% of today's tokens"]);
    expect(dismissAll(store, at(4))).toBe(1);
    expect(runUsageChecks(store, at(5))).toEqual({ opened: 0, cleared: 0 });
  });

  it("the live case: turning the checks on opens nothing for the week before, only for use from then on", () => {
    // Sessions 829 to 884's shape: run coordinators of the days before, each recording a lane's build of millions.
    for (let d = 1; d <= 4; d++) {
      session(800 + d, "unknown", at(-d * 24 * 60), 150_000, 1);
      laneBuild(800 + d, `L${d}`, at(-d * 24 * 60 + 5), 4_000_000, 40);
    }
    set({ every_minutes: 5, heavy_session: { p90_multiple: 3, max_tokens: 5_600_000 } });
    expect(checksOnSince(store)).toBe(at(0).toISOString());
    expect(runUsageChecks(store, at(1))).toEqual({ opened: 0, cleared: 0 });
    // One with use after the checks went on is judged.
    session(900, "unknown", at(30), 200_000, 1);
    laneBuild(900, "L9", at(31), 6_000_000, 60);
    expect(runUsageChecks(store, at(32))).toEqual({ opened: 1, cleared: 0 });
    const [a] = openAlerts(store);
    const ev = JSON.parse(a?.evidence_json ?? "{}") as { detail: string; threshold: string };
    expect(ev.detail).toBe("lw-manager: 200,000 of its own, 6,000,000 from the Loomwright build of lane L9, which it records");
    expect(ev.threshold).toBe("over 5,600,000 tokens");
  });

  it("turned off and on again: judged from the second time on", () => {
    set({ every_minutes: 5, heavy_session: { max_tokens: 1_000_000 } });
    writeUsageChecks(store, null, at(5));
    expect(checksOnSince(store)).toBeUndefined();
    writeUsageChecks(store, { every_minutes: 5, heavy_session: { max_tokens: 1_000_000 } }, at(20));
    // Changing a value while on keeps the first time.
    writeUsageChecks(store, { every_minutes: 5, heavy_session: { max_tokens: 2_000_000 } }, at(25));
    expect(checksOnSince(store)).toBe(at(20).toISOString());
    session(700, "owner_chat", at(10), 3_000_000, 10);
    session(701, "owner_chat", at(21), 3_000_000, 10);
    runUsageChecks(store, at(30));
    expect(openAlerts(store).map((a) => a.key)).toEqual(["heavy_session:701"]);
  });

  it("the p90 compares a session's own use, never its lane builds; a session of unknown reason has no p90", () => {
    set({ every_minutes: 5, heavy_session: { p90_multiple: 3 } });
    // Twelve coordinators of 100k own use each, some recording a lane build of millions: their own p90 is 100k.
    for (let i = 0; i < 12; i++) {
      session(100 + i, "coordinator_wake", at(i), 100_000, 1);
      if (i % 2 === 0) laneBuild(100 + i, `L${i}`, at(i), 4_000_000, 40);
    }
    // Over 3 × the own p90 on its own use: opens; a lane build alone never does.
    session(200, "coordinator_wake", at(20), 500_000, 3);
    // Twelve sessions of unknown reason: no baseline, so none opens on a p90.
    for (let i = 0; i < 12; i++) session(300 + i, "unknown", at(i), i === 11 ? 9_000_000 : 50_000, 1);
    runUsageChecks(store, at(21));
    expect(openAlerts(store).map((a) => a.key)).toEqual(["heavy_session:200"]);
    const ev = JSON.parse(openAlerts(store)[0]?.evidence_json ?? "{}") as { detail: string; threshold: string };
    expect(ev.threshold).toBe("its own use over 3 × the coordinator wake p90 (100,000)");
    expect(ev.detail).toBe("lw-manager (coordinator wake)");
  });

  it("Dismiss all clears every open alert as the owner's Dismiss, and none reopens", () => {
    set({ every_minutes: 5, heavy_session: { max_tokens: 1_000_000 } });
    for (let i = 0; i < 3; i++) session(600 + i, "owner_chat", at(1 + i), 2_000_000, 5);
    expect(runUsageChecks(store, at(5))).toEqual({ opened: 3, cleared: 0 });
    expect(dismissAll(store, at(6))).toBe(3);
    expect(openAlerts(store)).toHaveLength(0);
    expect(store.prepare("SELECT DISTINCT cleared_by FROM usage_alerts").pluck().all()).toEqual(["owner_dismissed"]);
    expect(runUsageChecks(store, at(10))).toEqual({ opened: 0, cleared: 0 });
    expect(isUsageChecksWrite("POST", "/budget/alerts/dismiss-all")).toBe(true);
  });
});
