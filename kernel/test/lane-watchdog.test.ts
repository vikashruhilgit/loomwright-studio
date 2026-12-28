// D87: the kernel's watchdog for a lane that waits with nobody acting on it. Live case, run automate-2026-12-09-005520,
// 2026-12-12/13: coordinator 524 was interrupted by a kernel restart for an install, every later wake read it as live,
// L12's scope hold ("held · AUT-OVERLAP") got no notice and no Approvals card, and L10 and L11 sat in scope_hold from
// about 21:00Z with no card and no wake for about 7 hours. Whatever the gap, a waiting lane with no card and nothing
// coming must get a wake or a card within one watchdog period. Never a real Loomwright, lane process or model.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { requestApproval } from "../src/approvals/store.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { applyWake, scopeHoldNotice, wakeCoordinators } from "../src/loomwright/coordinator-wake.js";
import type { CoordinatorWakeDeps, WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import {
  LANE_WATCHDOG_DEFAULT,
  LANE_WATCHDOG_FILE,
  LANE_WATCHDOG_SETTLED_EVENT,
  isLaneWatchdogWrite,
  openWaits,
  readLaneWatchdog,
  settleWatchdogCards,
  watchLanes,
  writeLaneWatchdog,
} from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { enqueueEvent } from "../src/loop/index.js";
import { detectSystemWake } from "../src/loop/system-wake.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-09-005520";
const COORD = 522;
const T0 = new Date("2026-12-12T21:00:00.000Z");
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);

let tmp: string;
let store: Store;
let checkout: string;
let install: string;
const sessionStatus = new Map<number, string>();

function runFile(status = "running"): void {
  const dir = join(checkout, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: ${status}\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
}

/** The run's coordinator, its launch and its session, ended `status` at T0 less an hour. */
function coordinator(status = "completed", reason = "result_success"): LaneRunRow {
  const run = { repo: "o/r", backlog: join(checkout, ".supervisor", "requirements", "_BACKLOG.md"), checkout, playbook: 5, playbook_version: 2, task: null, source_session: 210, flags: { limit: 43, parallel: 3 } };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }, at(-60)).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  const ended = at(-60).toISOString();
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, ended_at) VALUES (?, 'mason', ?, ?, ?)").run(COORD, status, checkout, ended);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: COORD }));
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(ended, COORD, JSON.stringify({ from: "running", to: status, reason }));
  sessionStatus.set(COORD, status);
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'mason', 'x', ?)").run(checkout, RUN, COORD, ended);
  return openLaneRuns(store)[0] as LaneRunRow;
}

const doc = (lanes: readonly (readonly [string, string])[]): WakeDoc => ({ run_status: "running", lanes: lanes.map(([lane, state]) => ({ lane, state })), waves: [] });

const deps = (now: Date, over: Partial<CoordinatorWakeDeps> = {}): CoordinatorWakeDeps => ({
  installOf: () => install,
  getSession: (id) => (sessionStatus.has(id) ? { status: sessionStatus.get(id) as string } : undefined),
  now: () => now,
  killSwitchEngaged: () => false,
  holderAlive: () => true,
  ...over,
});

const pendingCards = (): { id: number; payload: Record<string, unknown> }[] =>
  store
    .prepare<[], { id: number; payload_json: string }>("SELECT id, payload_json FROM approvals WHERE status = 'pending' ORDER BY id")
    .all()
    .map((r) => ({ id: r.id, payload: JSON.parse(r.payload_json) as Record<string, unknown> }));

const manualMode = (): void => {
  store.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (3, ?, 'o/r', 't', 't')").run(checkout);
  store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (3, 'automate', 'manual', ?, 'owner')").run(T0.toISOString());
};

/** The live state of the coordinator's last wake: the key spent on a wake whose session ended. */
function spent(run: LaneRunRow, lanes: readonly (readonly [string, string])[]): void {
  applyWake(store, run, doc(lanes), deps(at(-50)));
  const queueId = queuedRuns(store)[0]?.queue_id as number;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(queueId);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${queueId}:automate-run`, JSON.stringify({ session_id: 523 }));
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, ended_at) VALUES (523, 'mason', 'completed', ?, ?)").run(checkout, at(-40).toISOString());
  sessionStatus.set(523, "completed");
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-lane-watchdog-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright");
  install = join(tmp, "lw");
  mkdirSync(join(install, ".claude-plugin"), { recursive: true });
  writeFileSync(join(install, ".claude-plugin", "plugin.json"), JSON.stringify({ version: "18.18.0" }));
  const file = agentSettingsPath(dataDir, "mason");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: { github: "write" }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'Hand tickets over', 2, 'live', 'none', 'enabled')").run();
  sessionStatus.clear();
  runFile();
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the owner's setting (mechanism only: the period and the action are the owner's, with a visible default)", () => {
  it("unset reads the visible default; a set value is what runs; a hand-edited file that is not a setting falls back, named", () => {
    expect(readLaneWatchdog(store.dataDir)).toEqual({ state: "unset", after_minutes: null, action: null, default: LANE_WATCHDOG_DEFAULT, effective: LANE_WATCHDOG_DEFAULT });
    expect(writeLaneWatchdog(store, { after_minutes: 45, action: "card" }, T0)).toMatchObject({ state: "set", effective: { after_minutes: 45, action: "card" } });
    expect(store.prepare("SELECT payload_json FROM events WHERE kind = 'lane_watchdog_set'").pluck().get()).toBe(JSON.stringify({ after_minutes: 45, action: "card" }));
    writeFileSync(join(store.dataDir, LANE_WATCHDOG_FILE), "{\"after_minutes\": 0, \"action\": \"card\"}");
    expect(readLaneWatchdog(store.dataDir)).toMatchObject({ state: "invalid", reason: "not_a_setting", effective: LANE_WATCHDOG_DEFAULT });
    expect(() => writeLaneWatchdog(store, { after_minutes: 5, action: "nap" as "off" }, T0)).toThrow(RangeError);
    expect(writeLaneWatchdog(store, null, T0)).toMatchObject({ state: "unset" });
  });

  it("only the owner's route writes it: the API server refuses it to a session", () => {
    expect(isLaneWatchdogWrite("PUT", "/automate/lane-watchdog")).toBe(true);
    expect(isLaneWatchdogWrite("GET", "/automate/lane-watchdog")).toBe(false);
  });
});

describe("a waiting lane nobody acts on gets a wake or a card within one period", () => {
  it("wakes the coordinator once the stall has been quiet for the period, and not before; the queued wake is then what acts", () => {
    const run = coordinator();
    spent(run, [["L10", "stalled"]]);
    const lanes = [["L10", "stalled"]] as const;
    expect(watchLanes(store, run, doc(lanes), deps(T0))).toEqual([]);
    expect([...openWaits(store, run.id).keys()]).toEqual(["state L10 stalled"]);
    expect(watchLanes(store, run, doc(lanes), deps(at(19)))).toEqual([]);
    expect(watchLanes(store, run, doc(lanes), deps(at(20)))).toEqual([expect.objectContaining({ key: "state L10 stalled", step: "wake" })]);
    expect(queuedRuns(store)).toHaveLength(1);
    expect(watchLanes(store, run, doc(lanes), deps(at(60)))).toEqual([]);
  });

  it("time asleep is not time stuck: a lane that waited 5 minutes, then 7 hours of sleep, is left its other 15 awake minutes", () => {
    const run = coordinator();
    spent(run, [["L10", "stalled"]]);
    const lanes = [["L10", "stalled"]] as const;
    watchLanes(store, run, doc(lanes), deps(T0));
    let asleep = 0;
    const readers = { asleepSinceBoot: () => asleep };
    detectSystemWake(store, at(5), readers);
    asleep = 420 * 60_000;
    expect(detectSystemWake(store, at(425), readers)).toMatchObject({ kind: "sleep" });
    expect(watchLanes(store, run, doc(lanes), deps(at(425)))).toEqual([]);
    expect(watchLanes(store, run, doc(lanes), deps(at(439)))).toEqual([]);
    expect(watchLanes(store, run, doc(lanes), deps(at(440)))).toEqual([expect.objectContaining({ step: "wake", why: "nothing acted on L10 (stalled) for 20 min" })]);
  });

  it("an answer Loomwright keeps: the question's card held the watchdog off while it asked; once settled (D190) a long wait gets a wake", () => {
    const run = coordinator();
    const lanes = [["L31", "answer_pending"]] as const;
    spent(run, lanes);
    watchLanes(store, run, doc(lanes), deps(T0));
    const { id } = requestApproval(store, { agent: "mason", sessionId: null, source: "rail", action: "Lane L31 asks: SUP-PUBLISH", payload: { kind: "owner_question", source: "lane-question", lane_run: run.id, lane: "L31" } }, at(1));
    expect(watchLanes(store, run, doc(lanes), deps(at(60)))).toEqual([]);
    store.prepare("UPDATE approvals SET status = 'approved', decided_at = ? WHERE id = ?").run(at(60).toISOString(), id);
    expect(watchLanes(store, run, doc(lanes), deps(at(79)))).toEqual([]);
    expect(watchLanes(store, run, doc(lanes), deps(at(80)))).toEqual([expect.objectContaining({ key: "state L31 answer_pending", step: "wake" })]);
  });

  it("a wake its own coordinator left stuck is followed by the owner's card after another period", () => {
    const run = coordinator();
    spent(run, [["L10", "stalled"]]);
    const lanes = [["L10", "stalled"]] as const;
    watchLanes(store, run, doc(lanes), deps(T0));
    watchLanes(store, run, doc(lanes), deps(at(20)));
    // The watchdog's wake ran a session that completed with L10 still stalled.
    const queueId = queuedRuns(store)[0]?.queue_id as number;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(queueId);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${queueId}:automate-run`, JSON.stringify({ session_id: 530 }));
    store.prepare("INSERT INTO sessions (id, agent, status, cwd, ended_at) VALUES (530, 'mason', 'completed', ?, ?)").run(checkout, at(25).toISOString());
    expect(watchLanes(store, run, doc(lanes), deps(at(44)))).toEqual([]);
    expect(watchLanes(store, run, doc(lanes), deps(at(45)))).toEqual([expect.objectContaining({ step: "card" })]);
    expect(pendingCards()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ source: "lane-watchdog", lane: "L10", state: "stalled" }) })]);
  });

  it("when no wake is allowed (Manual mode), the owner gets one card naming the lane, its state and why; it goes when the lane moves on", () => {
    const run = coordinator();
    manualMode();
    const lanes = [["L11", "held_for_load"]] as const;
    watchLanes(store, run, doc(lanes), deps(T0));
    const [step] = watchLanes(store, run, doc(lanes), deps(at(20)));
    expect(step).toMatchObject({ step: "card", why: expect.stringContaining("automate_mode_manual") });
    expect(queuedRuns(store)).toEqual([]);
    const cards = pendingCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]?.payload).toMatchObject({ source: "lane-watchdog", lane_run: run.id, lane: "L11", state: "held_for_load", no_wake: "automate_mode_manual" });
    expect(store.prepare("SELECT title FROM notifications").pluck().all()).toEqual(["Lane L11 is stuck: held_for_load for 20 min"]);
    const held = store.prepare("SELECT id FROM approvals ORDER BY id DESC LIMIT 1").pluck().get() as number;
    expect(store.prepare("SELECT body FROM notifications").pluck().get()).toContain(`Approve card ${held} in Approvals to wake it`);
    // A pending card is in front of the owner: nothing more.
    expect(watchLanes(store, run, doc(lanes), deps(at(90)))).toEqual([]);
    watchLanes(store, run, doc([["L11", "running"]]), deps(at(91)));
    expect(pendingCards()).toEqual([]);
    expect(store.prepare("SELECT json_extract(payload_json, '$.outcome') FROM events WHERE kind = ?").pluck().all(LANE_WATCHDOG_SETTLED_EVENT)).toEqual(["withdrawn"]);
  });

  it("the owner's yes on the card queues one coordinator wake; the same wait is not asked about again (D149)", () => {
    const run = coordinator();
    manualMode();
    const lanes = [["L11", "stalled"]] as const;
    watchLanes(store, run, doc(lanes), deps(T0));
    watchLanes(store, run, doc(lanes), deps(at(20)));
    const id = pendingCards()[0]?.id as number;
    store.prepare("UPDATE approvals SET status = 'approved', decision = 'once', decided_by = 'owner', decided_at = ? WHERE id = ?").run(at(21).toISOString(), id);
    expect(settleWatchdogCards(store, at(22))).toEqual([{ approval_id: id, outcome: "woke" }]);
    expect(settleWatchdogCards(store, at(23))).toEqual([]);
    expect(queuedRuns(store)).toEqual([expect.objectContaining({ kind: "resume" })]);

    // D149: the wake ran and L11 still reads stalled: a second card would ask the same question the wake answered.
    store.prepare("UPDATE event_queue SET status = 'done'").run();
    expect(watchLanes(store, run, doc(lanes), deps(at(60)))).toEqual([]);
    expect(watchLanes(store, run, doc(lanes), deps(at(200)))).toEqual([]);
    expect(pendingCards()).toEqual([]);
  });

  it("a no leaves the lane, and the watchdog asks nothing more for that wait", () => {
    const run = coordinator();
    manualMode();
    const lanes = [["L11", "stalled"]] as const;
    watchLanes(store, run, doc(lanes), deps(T0));
    watchLanes(store, run, doc(lanes), deps(at(20)));
    const id = pendingCards()[0]?.id as number;
    store.prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = 'owner', decided_at = ? WHERE id = ?").run(at(21).toISOString(), id);
    expect(settleWatchdogCards(store, at(22))).toEqual([{ approval_id: id, outcome: "left" }]);
    expect(watchLanes(store, run, doc(lanes), deps(at(200)))).toEqual([]);
    expect(pendingCards()).toEqual([]);
  });

  it("a scope hold whose notice D63 holds is released: its own lane card (which the Manager answers) and notice go out", async () => {
    const run = coordinator();
    writeLaneWatchdog(store, { after_minutes: 20, action: "card" }, at(-1));
    const held = { lane: "L12", tool_use_id: "scope_hold", question: "L12 is held before its Supervisor phase (scope_hold)", asked_at: "2026-12-12T19:07:15Z", header: "AUT-OVERLAP", options: ["Serialize", "Continue in parallel", "Defer to next wave", "Revise"] };
    const inbox: ScriptRun = async () => ({ code: 0, stdout: `${JSON.stringify({ schema_version: 1, parent_run_id: RUN, questions: [held] })}\n`, stderr: "" });
    const notify = (now: Date) => notifyLaneQuestions(store, { run: inbox, installOf: () => install, now: () => now, scopeHoldNotice: (r, lane) => scopeHoldNotice(store, r, lane, deps(now)) });
    const lanes = [["L12", "scope_hold"]] as const;
    watchLanes(store, run, doc(lanes), deps(T0));
    // D63: nothing blocks a wake, so the notice waits for the coordinator's re-gate.
    expect(await notify(at(1))).toBe(0);
    expect(watchLanes(store, run, doc(lanes), deps(at(20)))).toEqual([expect.objectContaining({ step: "release" })]);
    expect(await notify(at(21))).toBe(1);
    expect(pendingCards()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ source: "lane-question", lane: "L12", tool_use_id: "scope_hold" }) })]);
    expect(store.prepare("SELECT COUNT(*) FROM events WHERE kind = 'lane_question_notified'").pluck().get()).toBe(1);
    // The lane's own card is pending: nothing more from the watchdog.
    expect(watchLanes(store, run, doc(lanes), deps(at(90)))).toEqual([]);
  });

  it("off: the owner turned it off, and nothing is woken or asked", () => {
    const run = coordinator();
    manualMode();
    writeLaneWatchdog(store, { after_minutes: 5, action: "off" }, T0);
    watchLanes(store, run, doc([["L10", "stalled"]]), deps(T0));
    expect(watchLanes(store, run, doc([["L10", "stalled"]]), deps(at(500)))).toEqual([]);
    expect(pendingCards()).toEqual([]);
  });

  it("acceptance: whatever blocks the wake, a held lane with no card and no wake gets a wake or a card within one period", async () => {
    const blocks: Record<string, () => Partial<CoordinatorWakeDeps> | void> = {
      none: () => undefined,
      kill_switch: () => ({ killSwitchEngaged: () => true }),
      manual: () => manualMode(),
      owner_stop: () => {
        store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(at(-30).toISOString(), COORD, JSON.stringify({ reason: "owner_stop" }));
      },
    };
    for (const [name, setUp] of Object.entries(blocks)) {
      store.close();
      rmSync(tmp, { recursive: true, force: true });
      tmp = mkdtempSync(join(tmpdir(), "studio-lane-watchdog-"));
      store = new Store({ dataDir: join(tmp, "data") });
      checkout = makeCheckout(tmp, "loomwright");
      sessionStatus.clear();
      runFile();
      const run = coordinator();
      spent(run, [["L10", "scope_hold"], ["L11", "scope_hold"]]);
      const over = setUp() ?? {};
      const lanes = [["L10", "scope_hold"], ["L11", "scope_hold"]] as const;
      const status: ScriptRun = async () => ({ code: 0, stdout: `${JSON.stringify({ run_status: "running", lanes: lanes.map(([lane, state]) => ({ lane, state })), waves: [] })}\n`, stderr: "" });
      await wakeCoordinators(store, deps(T0, { run: status, ...over }));
      await wakeCoordinators(store, deps(at(20), { run: status, ...over }));
      const acted = store.prepare("SELECT json_extract(payload_json, '$.step') FROM events WHERE kind = 'lane_watchdog' ORDER BY id").pluck().all();
      // Each lane: a queued wake (both lanes share it, single drain) or its hold released to its own card.
      if (name === "none") expect(queuedRuns(store), name).toHaveLength(1);
      else expect(acted, name).toEqual(["release", "release"]);
    }
  });
});
