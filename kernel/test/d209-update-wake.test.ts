// D209: a Loomwright update wakes a run that was stuck before it. Live case, run automate-2026-12-17-202218 (events
// read from the owner's studio.db, `sqlite3 -readonly`): L31 read `stalled` from 2026-12-24T17:41:02Z. Its lane-watch
// wake (155316), its watchdog wake (155407) and its watchdog card #364 (withdrawn at 05:20:48Z, `wake_came`) were all
// spent on Loomwright 19.1.0; L33 read `no_pr_stop` from 04:58:40Z with its wakes spent and card #365 pending. Studio
// installed 19.2.0, which had L31's fix, at 06:30:54Z. No pass woke the run; the owner's yes on #365 did, at 07:33:24Z.
// Never a real Loomwright, lane or model.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { LANE_WATCHDOG_CARD_SOURCE, requestApproval } from "../src/approvals/store.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { COORDINATOR_WAKE_EVENT, wakeCoordinators, wakeReasonNote } from "../src/loomwright/coordinator-wake.js";
import type { CoordinatorWakeDeps } from "../src/loomwright/coordinator-wake.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { enqueueEvent } from "../src/loop/index.js";
import { resolvedPath } from "../src/protected-paths.js";
import { openRunStepsOf } from "../src/sessions/run-steps.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-17-202218";
const COORD = 1222;
const CACHE = "/Users/o/.claude/plugins/cache/atelier/loomwright";
const INSTALLED = "2026-12-25T06:30:54.866Z";
const AFTER = new Date("2026-12-25T06:33:00.000Z");
const later = (minutes: number): Date => new Date(AFTER.getTime() + minutes * 60_000);

type Lane = { readonly lane: string; readonly state: string; readonly hold?: unknown };
const LIVE: readonly Lane[] = [
  { lane: "L30", state: "removed" },
  { lane: "L31", state: "stalled" },
  { lane: "L32", state: "removed" },
  { lane: "L33", state: "no_pr_stop" },
];

let tmp: string;
let store: Store;
let checkout: string;
let lanes: readonly Lane[];
let runStatus: string;
const status = new Map<number, string>();

const loomwright: ScriptRun = async (_script, args) =>
  args[0] === "lane-status"
    ? { code: 0, stdout: `${JSON.stringify({ schema_version: 1, run_status: runStatus, wave_mode: "off", lanes: lanes.map((l) => ({ pr: null, questions: [], hold: null, ...l })), waves: [] })}\n`, stderr: "" }
    : { code: 0, stdout: "", stderr: "" };

const deps = (now: Date, over: Partial<CoordinatorWakeDeps> = {}): CoordinatorWakeDeps => ({
  run: loomwright,
  installOf: () => join(tmp, "lw"),
  getSession: (id) => (status.has(id) ? { status: status.get(id) as string } : undefined),
  now: () => now,
  killSwitchEngaged: () => false,
  ps: () => undefined,
  ...over,
});
const pass = (now: Date, over: Partial<CoordinatorWakeDeps> = {}) => wakeCoordinators(store, deps(now, over));

const event = (at: string, kind: string, payload: object, session: number | null = COORD): number =>
  Number(store.prepare("INSERT INTO events (at, kind, session_id, payload_json) VALUES (?, ?, ?, ?)").run(at, kind, session, JSON.stringify(payload)).lastInsertRowid);
const ofRun = { lane_run: 1, parent_run_id: RUN };
const wakes = (): Record<string, unknown>[] => store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(COORDINATOR_WAKE_EVENT).map((p) => JSON.parse(p) as Record<string, unknown>);
const updateWakes = (): Record<string, unknown>[] => wakes().filter((w) => w.owner === "loomwright_update");
const seen = (version: string, at: string): void => void store.prepare("INSERT INTO loomwright_contract_seen (install_path, plugin_version, contract_schema_version, contract_json, first_seen_at) VALUES (?, ?, 1, '{}', ?)").run(`${CACHE}/${version}`, version, at);

/** Run session `id` of the run: its kernel launch, on Loomwright `version`, ended `to`. */
function runSession(id: number, version: string, startedAt: string, to = "completed"): void {
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, repo: "vikashruhilgit/loomwright", checkout, playbook: 5, playbook_version: 2, task: null, source_session: 210 } } }, new Date(startedAt)).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, started_at, ended_at, loomwright_path) VALUES (?, 'mason', ?, ?, ?, ?, ?)").run(id, to, checkout, startedAt, to === "running" ? null : startedAt, `${CACHE}/${version}`);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  event(startedAt, "session_status", { from: "running", to, reason: "result_success" }, id);
  status.set(id, to);
}
/** The queued resumes were launched and are spent. */
const spendQueue = (): void => void store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();

/** `lane`'s wait with its lane-watch wake and its watchdog wake spent, as the live ledger reads. */
function spentWait(lane: string, state: string, at: string): number {
  const key = `state ${lane} ${state}`;
  event(at, COORDINATOR_WAKE_EVENT, { ...ofRun, checkout, keys: [key], queue_id: 90_000, joined: false, owner: "lane_watch", reasons: [`${lane} reads ${state}`] });
  const wait = event(at, "lane_wait_started", { ...ofRun, key });
  event(at, COORDINATOR_WAKE_EVENT, { ...ofRun, checkout, keys: [key], queue_id: 90_001, joined: false, owner: "watchdog", by: "watchdog", transition: `wait ${String(wait)}`, reasons: ["x"], wait });
  event(at, "lane_watchdog", { ...ofRun, lane, key, wait, step: "wake", why: "x", quiet_minutes: 20 });
  return wait;
}
function watchdogCard(lane: string, state: string, wait: number, at: string): number {
  const card = requestApproval(store, { agent: "mason", sessionId: null, action: `Lane ${lane} is stuck (${state}): wake the coordinator?`, payload: { source: LANE_WATCHDOG_CARD_SOURCE, ...ofRun, checkout, lane, state, key: `state ${lane} ${state}`, wait }, source: "tool", notify: false }, new Date(at));
  event(at, "lane_watchdog", { ...ofRun, lane, key: `state ${lane} ${state}`, wait, step: "card", why: "x", quiet_minutes: 20, approval_id: card.id });
  return card.id;
}

let l31Wait: number;
let card365: number;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-update-wake-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright", "https://github.com/vikashruhilgit/loomwright.git");
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  writeFileSync(join(checkout, ".supervisor", "automate", `${RUN}.md`), `# Automate Run: ${RUN}\n\n## Status: running\n\n## Run Config\n- parallel: 3\n- wave_mode: off\n\n## Queue\n\n## Current\n- item: null\n\n## Progress\n`);
  const file = agentSettingsPath(dataDir, "mason");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: { github: "write" }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'Hand tickets over', 2, 'live', 'none', 'enabled')").run();
  status.clear();
  lanes = LIVE;
  runStatus = "running";
  // The live ledger up to the update.
  seen("19.1.0", "2026-12-24T06:15:42.511Z");
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'mason', ?, ?)").run(checkout, RUN, COORD, `/loomwright:automate --resume ${RUN}`, "2026-12-18T00:00:00.000Z");
  runSession(COORD, "19.1.0", "2026-12-25T04:34:42.613Z");
  l31Wait = spentWait("L31", "stalled", "2026-12-24T17:41:02.249Z");
  const c364 = watchdogCard("L31", "stalled", l31Wait, "2026-12-25T05:20:40.971Z");
  store.prepare("UPDATE approvals SET status = 'denied', decided_at = '2026-12-25T05:20:48.046Z' WHERE id = ?").run(c364);
  event("2026-12-25T05:20:48.046Z", "lane_watchdog_settled", { approval_id: c364, lane_run: 1, outcome: "wake_came", decided_by: "kernel" }, null);
  card365 = watchdogCard("L33", "no_pr_stop", spentWait("L33", "no_pr_stop", "2026-12-25T04:58:40.478Z"), "2026-12-25T05:40:54.264Z");
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the live case", () => {
  it("before the update nothing wakes the run: every wake and card of its lanes is spent", async () => {
    await pass(new Date("2026-12-25T06:30:00.000Z"));
    expect(queuedRuns(store)).toHaveLength(0);
  });

  it("19.2.0 installed at 06:30:54Z: two minutes on, a pass wakes the coordinator once, and the reason names the update", async () => {
    seen("19.2.0", INSTALLED);
    await pass(AFTER);
    expect(queuedRuns(store)).toHaveLength(1);
    expect(updateWakes()).toHaveLength(1);
    expect(updateWakes()[0]).toMatchObject({ lane_run: 1, parent_run_id: RUN, by: "loomwright_update", transition: "update 19.2.0", from: "19.1.0", version: "19.2.0", lanes: ["L31 stalled", "L33 no_pr_stop"], joined: false });
    const note = wakeReasonNote(store, updateWakes()[0]?.queue_id as number);
    expect(note).toContain("Loomwright was updated from 19.1.0 to 19.2.0");
    expect(note).toContain("L31 stalled, L33 no_pr_stop");
    // D103: the pending watchdog card asked for the wake that has now come.
    await pass(later(1));
    expect(store.prepare("SELECT status FROM approvals WHERE id = ?").pluck().get(card365)).toBe("denied");
  });
});

describe("once per installed version and run", () => {
  it("not again on later passes, nor when the woken coordinator ended with the lanes unchanged", async () => {
    seen("19.2.0", INSTALLED);
    await pass(AFTER);
    spendQueue();
    runSession(1226, "19.2.0", later(1).toISOString());
    for (const m of [2, 30, 120]) await pass(later(m));
    expect(updateWakes()).toHaveLength(1);
    expect(queuedRuns(store)).toHaveLength(0);
  });

  it("not again after a kernel restart, even when the woken coordinator was interrupted by it", async () => {
    seen("19.2.0", INSTALLED);
    await pass(AFTER);
    spendQueue();
    runSession(1226, "19.2.0", later(1).toISOString(), "interrupted");
    const dataDir = store.dataDir;
    store.close();
    store = new Store({ dataDir });
    await pass(later(3), { kernelStartedAt: later(2) });
    expect(updateWakes()).toHaveLength(1);
  });

  it("the next version is a new wake", async () => {
    seen("19.2.0", INSTALLED);
    await pass(AFTER);
    spendQueue();
    runSession(1226, "19.2.0", later(1).toISOString());
    seen("19.2.1", later(10).toISOString());
    await pass(later(13));
    expect(updateWakes().map((w) => w.transition)).toEqual(["update 19.2.0", "update 19.2.1"]);
  });

  it("a resume already queued carries it: no second one", async () => {
    seen("19.2.0", INSTALLED);
    lanes = [...LIVE, { lane: "L34", state: "stalled" }];
    await pass(AFTER);
    expect(queuedRuns(store)).toHaveLength(1);
    expect(updateWakes()).toMatchObject([{ joined: true, transition: "update 19.2.0" }]);
  });
});

describe("Loomwright's own install scan goes first", () => {
  it("nothing in the first two minutes, and a lane the scan relaunched is not named", async () => {
    seen("19.2.0", INSTALLED);
    await pass(new Date("2026-12-25T06:31:05.000Z"));
    expect(queuedRuns(store)).toHaveLength(0);
    lanes = LIVE.map((l) => (l.lane === "L33" ? { ...l, state: "running" } : l));
    await pass(AFTER);
    expect(updateWakes()).toMatchObject([{ lanes: ["L31 stalled"] }]);
  });
});

describe("no wake", () => {
  const none = async (now = AFTER, over: Partial<CoordinatorWakeDeps> = {}): Promise<void> => {
    await pass(now, over);
    expect(updateWakes()).toEqual([]);
  };
  const updated = (): void => seen("19.2.0", INSTALLED);

  it("no update, a first sighting, or an older version put back", async () => {
    await none();
    seen("19.0.0", INSTALLED);
    await none();
    store.prepare("DELETE FROM loomwright_contract_seen").run();
    updated();
    await none();
  });

  it("nothing is stuck", async () => {
    updated();
    lanes = [{ lane: "L31", state: "removed" }, { lane: "L33", state: "running" }, { lane: "L34", state: "awaiting_input" }];
    await none();
  });

  it("a lane that got stuck after the update is the lane watch's", async () => {
    updated();
    lanes = [{ lane: "L31", state: "removed" }, { lane: "L33", state: "died" }];
    await none();
    expect(wakes().at(-1)).toMatchObject({ owner: "lane_watch", keys: ["state L33 died"] });
  });

  it("the run is paused or done", async () => {
    updated();
    for (runStatus of ["paused", "done"]) await none();
  });

  it("a coordinator works; once it ends, it covers the update when it ran on the new version", async () => {
    updated();
    runSession(1226, "19.2.0", later(1).toISOString(), "running");
    await none(later(2));
    store.prepare("UPDATE sessions SET status = 'completed' WHERE id = 1226").run();
    status.set(1226, "completed");
    await none(later(3));
  });

  it("the kill switch holds it back, and the update is not lost", async () => {
    updated();
    await none(AFTER, { killSwitchEngaged: () => true });
    await pass(later(1));
    expect(updateWakes()).toHaveLength(1);
  });

  it("the owner stopped the coordinator", async () => {
    updated();
    event("2026-12-25T05:00:00.000Z", "session_status", { from: "running", to: "completed", reason: "owner_stop" });
    await none();
  });

  it("a decision is with the owner: a card of the coordinator's", async () => {
    updated();
    requestApproval(store, { agent: "mason", sessionId: COORD, action: "Question: LP-SCOPE", payload: {}, source: "tool", notify: false }, new Date("2026-12-25T05:00:00.000Z"));
    await none();
  });

  it("the owner said no to waking for the lane", async () => {
    updated();
    lanes = LIVE.filter((l) => l.lane !== "L31");
    store.prepare("UPDATE approvals SET status = 'denied', decided_at = '2026-12-25T06:00:00.000Z' WHERE id = ?").run(card365);
    event("2026-12-25T06:00:01.000Z", "lane_watchdog_settled", { approval_id: card365, lane_run: 1, outcome: "left", decided_by: "owner" }, null);
    await none();
  });

  it("a kernel step whose end wakes the coordinator is open; an open lane-wait does not count", async () => {
    updated();
    const step = (id: string, script: string): number => event("2026-12-25T06:20:00.000Z", "run_step_started", { step: id, session: COORD, run_id: RUN, checkout: resolvedPath(checkout), command: `bash /lw/scripts/automate-lanes.sh ${script} x.md`, cwd: checkout, pid: 1, pgid: 1, leader_started_at: null, output: "", exit: "", started_at: "2026-12-25T06:20:00.000Z" });
    step("s1", "lane-wait");
    step("s2", "wave-build");
    expect(openRunStepsOf(store, checkout, RUN, () => true)).toHaveLength(2);
    await none();
    event("2026-12-25T06:32:00.000Z", "run_step_ended", { step: "s2", outcome: "exited" });
    await pass(later(2));
    expect(updateWakes()).toHaveLength(1);
  });

  // The hold the owner's Stop places (D208), in both states Loomwright writes.
  const stopHold = (state: string): object => ({ state, by: "owner", since: "2026-12-25T05:00:00Z", reason: "stopped by the owner (Studio)" });
  it("only lanes the owner stopped are left", async () => {
    updated();
    lanes = LIVE.map((l) => ({ ...l, hold: stopHold("held") }));
    await none();
  });

  it("a lane the owner stopped is not named when another lane wakes the run", async () => {
    updated();
    lanes = LIVE.map((l) => (l.lane === "L33" ? { ...l, hold: stopHold("releasing") } : l));
    await pass(AFTER);
    expect(updateWakes()).toMatchObject([{ lanes: ["L31 stalled"] }]);
  });
});
