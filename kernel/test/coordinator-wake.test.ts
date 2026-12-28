// D63: a lane event that is the coordinator's wakes the parallel run's coordinator once (`/automate --resume <run_id>`),
// instead of sitting for the owner. The fixtures mirror the live run of 2026-12-08 (`automate-2026-12-08-223227`,
// read-only): its coordinator session 339 launched L1 and completed; L1 then parked `scope_hold` (a single-lane wave,
// so Loomwright's `lane-scope-check` reads `clear`) and waited for a coordinator that was gone. Never a real Loomwright,
// lane process or model: `lane-status` and the session manager are fakes.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_PARALLEL_RUN_POLICY, AUTOMATE_RUN_KEY, handleAutomateRun } from "../src/automate/launch.js";
import { checkoutBusy, queuedRuns } from "../src/automate/run-queue.js";
import { continuePayloadOf, queuedStopAnswerOf, runLaunchOf } from "../src/automate/run-sessions.js";
import { managerReplyPrompt } from "../src/automate/question-routing.js";
import { COORDINATOR_WAKE_CLEARED_EVENT, COORDINATOR_WAKE_EVENT, COORDINATOR_WAKE_REARMED_EVENT, COORDINATOR_WAKE_UNLAUNCHED_EVENT, FIRE_RETRY_MS, applyWake, fireAnswer, resumeComing, scopeHoldNotice, seenKeys, parseWakeDoc, wakeCoordinators, wakeKeysOf } from "../src/loomwright/coordinator-wake.js";
import type { CoordinatorWakeDeps, WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { EventLoop, enqueueEvent, getWorkStep } from "../src/loop/index.js";
import type { EventSessions } from "../src/loop/types.js";
import type { SessionHandle, SessionRow, StartSessionParams } from "../src/sessions/index.js";
import { resolvedPath } from "../src/protected-paths.js";
import { progressBetween } from "../src/sessions/step-loop.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-08-223227";
const COORD = 339;
const NOW = new Date("2026-12-08T17:30:00.000Z");
const CALLER = { id: 210, agent: "mason", playbook: 5, playbook_version: 2, task_id: null, model: "claude-sonnet-5-5", status: "completed" } as const;

let tmp: string;
let store: Store;
let checkout: string;
const sessionStatus = new Map<number, string>();

const dir = (): string => join(checkout, ".supervisor", "automate");
const laneDir = (lane: string): string => join(lanesRootOf(checkout, RUN), lane);

function runFile(status = "running"): void {
  mkdirSync(dir(), { recursive: true });
  writeFileSync(join(dir(), `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: ${status}\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
}

/** The `.lanes` table: one row per lane, no live process (`-` pid). */
function table(lanes: readonly string[]): void {
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  writeFileSync(join(dir(), `${RUN}.lanes`), head + lanes.map((l) => `${l}\t${laneDir(l)}\t.supervisor/requirements/${l}.md\t${RUN}-${l}\t-\t-\ts-${l}\tlaunched\t2026-12-08T17:04:05Z\t-\n`).join(""));
}

/** A pending question in `lane`'s inbox (the lane reads `awaiting_input`, in flight). */
function question(lane: string, id: string): void {
  const inbox = join(laneDir(lane), ".supervisor", "inbox");
  mkdirSync(join(inbox, "questions"), { recursive: true });
  mkdirSync(join(inbox, "answers"), { recursive: true });
  writeFileSync(join(inbox, "questions", `${id}.json`), "{}");
}

/** The coordinator's own launch (a parallel backlog start, playbook attribution) and its session, ended as `status`. */
function coordinator(status = "completed", reason = "result_success"): LaneRunRow {
  const run = { repo: "o/r", backlog: join(checkout, ".supervisor", "requirements", "_BACKLOG.md"), checkout, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id, flags: { limit: 43, parallel: 3 } };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }, NOW).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', ?, ?)").run(COORD, status, checkout);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: COORD }));
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(NOW.toISOString(), COORD, JSON.stringify({ from: "running", to: status, reason }));
  sessionStatus.set(COORD, status);
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'mason', ?, ?)")
    .run(checkout, RUN, COORD, `/loomwright:automate --backlog b --limit 43 --parallel 3`, NOW.toISOString());
  return openLaneRuns(store)[0] as LaneRunRow;
}

const doc = (lanes: readonly (readonly [string, string])[], extra: Partial<WakeDoc> = {}): WakeDoc => ({ run_status: "running", lanes: lanes.map(([lane, state]) => ({ lane, state })), waves: [], ...extra });

const deps = (over: Partial<CoordinatorWakeDeps> = {}): CoordinatorWakeDeps => ({
  installOf: () => "/lw",
  getSession: (id) => (sessionStatus.has(id) ? { status: sessionStatus.get(id) as string } : undefined),
  now: () => NOW,
  killSwitchEngaged: () => false,
  holderAlive: () => true,
  ...over,
});

/** The queued wakes: each pending `automate_run` resume payload. */
function queuedWakes(): Record<string, unknown>[] {
  return store
    .prepare<[], string>("SELECT payload_json FROM event_queue WHERE status = 'pending' ORDER BY id")
    .pluck()
    .all()
    .map((p) => (JSON.parse(p) as Record<string, Record<string, unknown>>)[AUTOMATE_RUN_KEY] as Record<string, unknown>)
    .filter((r) => r.kind === "resume");
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-coordinator-wake-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright");
  const file = agentSettingsPath(dataDir, "mason");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: { github: "write" }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'Hand tickets over', 2, 'live', 'none', 'enabled')").run();
  sessionStatus.clear();
  runFile();
  table(["L1"]);
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("which lane events are the coordinator's (wakeKeysOf, mirroring Loomwright's lane-wait)", () => {
  it("wakes for a scope hold, a stall, a park, a wave end, a merge, a held answer or launch, and an unknown state", () => {
    const keys = wakeKeysOf(
      doc(
        [["L1", "scope_hold"], ["L2", "stalled"], ["L3", "escalated"], ["L4", "ready_for_release"], ["L5", "merged"], ["L6", "answer_pending"], ["L7", "held_for_load"], ["L8", "unknown"]],
        { waves: [{ pr: "https://github.com/o/r/pull/9", state: "merged", lanes: [] }, { pr: "https://github.com/o/r/pull/8", state: "open", lanes: [] }] },
      ),
    );
    expect(keys).toEqual([
      "state L1 scope_hold", "state L2 stalled", "state L3 escalated", "state L4 ready_for_release", "state L5 merged", "state L6 answer_pending", "state L7 held_for_load", "state L8 unknown",
      "wave https://github.com/o/r/pull/9 merged",
    ].sort());
  });

  it("never wakes for a working lane, one the coordinator drives, or the owner's own lane question", () => {
    const quiet = [["L1", "created"], ["L2", "running"], ["L3", "awaiting_merge"], ["L4", "awaiting_go"], ["L5", "done"], ["L6", "removed"], ["L7", "abandoned"], ["L8", "awaiting_input"]] as const;
    expect(wakeKeysOf(doc(quiet))).toEqual([]);
  });

  it("reads lane-status --json's run status, lanes and waves, and nothing from a document that does not parse", () => {
    const out = `${JSON.stringify({ schema_version: 1, parent_run_id: RUN, lanes: [{ lane: "L1", state: "scope_hold", reason: "held" }, { lane: "x", state: "running" }], waves: [{ pr: "https://github.com/o/r/pull/9", state: "merged", lanes: ["L1", "not a lane", 7] }], run_status: "running" })}\n`;
    // D118: each lane's PR (null when Loomwright names none) and the run's wave_mode (null: wave mode) are read too.
    expect(parseWakeDoc(out)).toEqual({ run_status: "running", lanes: [{ lane: "L1", state: "scope_hold", pr: null }], waves: [{ pr: "https://github.com/o/r/pull/9", state: "merged", lanes: ["L1"] }], wave_mode: null });
    expect(parseWakeDoc("lane-status: no lane table")).toBeUndefined();
  });
});

describe("waking the coordinator (applyWake)", () => {
  it("a clear single-lane scope_hold (the live run) wakes the coordinator with one resume, and makes no owner card", () => {
    const run = coordinator();
    const out = applyWake(store, run, doc([["L1", "scope_hold"]]), deps());
    expect(out).toMatchObject({ woke: true, keys: ["state L1 scope_hold"] });
    // One resume of the run, attributed as its coordinator's launch, naming the linked run it wakes.
    expect(queuedWakes()).toEqual([{ kind: "resume", run_id: RUN, coordinator_wake: run.id, repo: "o/r", checkout, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id }]);
    expect(store.prepare("SELECT source_ref FROM event_queue WHERE status = 'pending'").pluck().get()).toBe(`lw-coordinator-wake:${run.id}:1`);
    const ev = store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ?").pluck().get(COORDINATOR_WAKE_EVENT);
    expect(JSON.parse(ev as string)).toMatchObject({ lane_run: run.id, parent_run_id: RUN, keys: ["state L1 scope_hold"], joined: false });
    // Not an owner card: no notification, no approval. Loomwright's coordinator decides the re-gate (lane-scope-check).
    expect(store.prepare("SELECT COUNT(*) FROM notifications").pluck().get()).toBe(0);
    expect(store.prepare("SELECT COUNT(*) FROM approvals").pluck().get()).toBe(0);
  });

  it("wakes once per event: the same state again adds nothing; a lane that leaves it and comes back wakes again", () => {
    const run = coordinator();
    applyWake(store, run, doc([["L1", "scope_hold"]]), deps());
    store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    expect(applyWake(store, run, doc([["L1", "scope_hold"]]), deps())).toMatchObject({ woke: false, why: "nothing_new" });
    expect(applyWake(store, run, doc([["L1", "running"]]), deps())).toMatchObject({ woke: false, why: "nothing_new" });
    expect([...seenKeys(store, run.id)]).toEqual([]);
    expect(applyWake(store, run, doc([["L1", "scope_hold"]]), deps())).toMatchObject({ woke: true });
    expect(store.prepare("SELECT source_ref FROM event_queue WHERE status = 'pending'").pluck().get()).toBe(`lw-coordinator-wake:${run.id}:2`);
  });

  it("several events in one read are one wake; a new event while a wake is queued joins it", () => {
    const run = coordinator();
    expect(applyWake(store, run, doc([["L1", "scope_hold"], ["L2", "stalled"]]), deps())).toMatchObject({ woke: true, keys: ["state L1 scope_hold", "state L2 stalled"] });
    expect(applyWake(store, run, doc([["L1", "scope_hold"], ["L2", "stalled"], ["L3", "died"]]), deps())).toMatchObject({ woke: false, why: expect.stringMatching(/^joined_queued: /), keys: ["state L3 died"] });
    expect(queuedWakes()).toHaveLength(1);
  });

  it("the owner's merge of the wave PR wakes the coordinator to close the wave (wake-on-merge)", () => {
    const run = coordinator();
    const out = applyWake(store, run, doc([["L1", "merged"]], { waves: [{ pr: "https://github.com/o/r/pull/9", state: "merged", lanes: [] }] }), deps());
    expect(out).toMatchObject({ woke: true, keys: ["state L1 merged", "wave https://github.com/o/r/pull/9 merged"] });
  });

  it("wakes nothing, and records nothing, while the coordinator is live, the kill switch is on, or the run is not running", () => {
    const run = coordinator("running");
    expect(applyWake(store, run, doc([["L1", "scope_hold"]]), deps())).toMatchObject({ woke: false, why: "coordinator_live" });
    sessionStatus.set(COORD, "completed");
    // The session manager's view and the sessions table can lag each other: a live row in the checkout blocks too.
    expect(applyWake(store, run, doc([["L1", "scope_hold"]]), deps())).toMatchObject({ woke: false, why: `run_session_live: session ${COORD}` });
    store.prepare("UPDATE sessions SET status = 'completed' WHERE id = ?").run(COORD);
    expect(applyWake(store, run, doc([["L1", "scope_hold"]]), deps({ killSwitchEngaged: () => true }))).toMatchObject({ woke: false, why: "kill_switch" });
    expect(applyWake(store, run, doc([["L1", "scope_hold"]], { run_status: "paused" }), deps())).toMatchObject({ woke: false, why: "run_not_running: paused" });
    runFile("paused");
    expect(applyWake(store, run, doc([["L1", "scope_hold"]]), deps())).toMatchObject({ woke: false, why: "run_not_running: running" });
    expect([...seenKeys(store, run.id)]).toEqual([]);
    expect(queuedWakes()).toEqual([]);
    runFile("running");
    expect(applyWake(store, run, doc([["L1", "scope_hold"]]), deps())).toMatchObject({ woke: true });
  });

  it("never wakes a coordinator the owner stopped or killed, one that failed, or one whose lanes were stopped", () => {
    const run = coordinator("stopped", "owner_stop");
    expect(applyWake(store, run, doc([["L1", "stalled"]]), deps())).toMatchObject({ woke: false, why: "coordinator_stopped" });
    sessionStatus.set(COORD, "completed");
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(NOW.toISOString(), COORD, JSON.stringify({ reason: "owner_kill" }));
    expect(applyWake(store, run, doc([["L1", "stalled"]]), deps())).toMatchObject({ woke: false, why: "owner_kill" });
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(NOW.toISOString(), COORD, JSON.stringify({ reason: "result_success" }));
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'lane_stop', 'kernel', ?, ?)").run(NOW.toISOString(), COORD, JSON.stringify({ lane_run: run.id }));
    expect(applyWake(store, run, doc([["L1", "stalled"]]), deps())).toMatchObject({ woke: false, why: "lanes_stopped" });
    sessionStatus.set(COORD, "failed");
    expect(applyWake(store, run, doc([["L1", "stalled"]]), deps())).toMatchObject({ woke: false, why: "coordinator_failed" });
  });

  it("a coordinator whose last answer was cut short ends failed (D266), and its run still wakes as after a completed turn", () => {
    const run = coordinator("failed");
    const ended = store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)");
    ended.run(NOW.toISOString(), COORD, JSON.stringify({ to: "failed", reason: "result_error" }));
    expect(applyWake(store, run, doc([["L1", "stalled"]]), deps())).toMatchObject({ woke: false, why: "coordinator_failed" });
    ended.run(NOW.toISOString(), COORD, JSON.stringify({ to: "failed", reason: "result_cut_short", stop_reason: "max_tokens" }));
    expect(applyWake(store, run, doc([["L1", "stalled"]]), deps())).toMatchObject({ woke: true });
  });

  // D87 gap 1 (run automate-2026-12-09-005520, 2026-12-12): session 524 was woken for `state L8 stalled` and a kernel
  // restart for an install interrupted it 10 s later (`kernel_shutdown`). `interrupted` is not a terminal status (it is
  // resumable), so the wake read it as `coordinator_live`, a block that clears by itself, for 7 hours: no wake, no
  // scope-hold notice, and no Resume. An interrupted session runs nothing; the next lane event wakes its run.
  it("an interrupted coordinator (a kernel restart killed it) never reads as live: a lane entering scope_hold wakes it within one pass", async () => {
    const run = coordinator("interrupted", "kernel_shutdown");
    const status: ScriptRun = async () => ({ code: 0, stdout: `${JSON.stringify({ run_status: "running", lanes: [{ lane: "L1", state: "scope_hold" }], waves: [] })}\n`, stderr: "" });
    expect(await wakeCoordinators(store, deps({ run: status }))).toEqual([expect.objectContaining({ lane_run: run.id, woke: true, keys: ["state L1 scope_hold"] })]);
    expect(queuedWakes()).toEqual([expect.objectContaining({ kind: "resume", run_id: RUN, coordinator_wake: run.id })]);
    // The session manager's view may also read it, through `getSession`: still not live.
    expect(resumeComing(store, checkout, RUN)).toMatch(/^resume_queued: /);
  });

  it("a woken coordinator a kernel restart interrupted lets the hold notify: nothing will act on it", () => {
    const run = coordinator();
    applyWake(store, run, doc([["L1", "scope_hold"]]), deps());
    const queueId = queuedRuns(store)[0]?.queue_id as number;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(queueId);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${queueId}:automate-run`, JSON.stringify({ session_id: 524 }));
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (524, 'mason', 'interrupted', ?)").run(checkout);
    sessionStatus.set(524, "interrupted");
    expect(scopeHoldNotice(store, run, "L1", deps())).toBe("notify");
  });

  it("respects the project's Automate mode: Manual wakes nothing (the owner drives it), Ask and Auto wake", () => {
    const run = coordinator();
    store.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (3, ?, 'o/r', 't', 't')").run(checkout);
    store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (3, 'automate', 'manual', ?, 'owner')").run(NOW.toISOString());
    expect(applyWake(store, run, doc([["L1", "scope_hold"]]), deps())).toMatchObject({ woke: false, why: "automate_mode_manual" });
    store.prepare("UPDATE loomwright_action_modes SET mode = 'ask'").run();
    expect(applyWake(store, run, doc([["L1", "scope_hold"]]), deps())).toMatchObject({ woke: true });
  });

  it("never wakes for the owner's lane question (Studio relays it); a working lane alone wakes nothing", () => {
    const run = coordinator();
    expect(applyWake(store, run, doc([["L1", "awaiting_input"], ["L2", "running"]]), deps())).toMatchObject({ woke: false, why: "nothing_new" });
    expect(queuedWakes()).toEqual([]);
  });
});

describe("the pass (wakeCoordinators) reads lane-status --json", () => {
  it("wakes from Loomwright's own status document, and an unreadable one changes nothing", async () => {
    const run = coordinator();
    const calls: string[][] = [];
    const status: ScriptRun = async (script, args) => {
      calls.push([script, ...args]);
      return { code: 0, stdout: `${JSON.stringify({ schema_version: 1, parent_run_id: RUN, lanes: [{ lane: "L1", state: "scope_hold" }], waves: [], run_status: "running" })}\n`, stderr: "" };
    };
    const broken: ScriptRun = async () => ({ code: 1, stdout: "", stderr: "boom" });
    expect(await wakeCoordinators(store, deps({ run: broken }))).toEqual([{ lane_run: run.id, woke: false, why: "lane_status_unreadable: boom", keys: [] }]);
    expect(await wakeCoordinators(store, deps({ run: status }))).toMatchObject([{ woke: true, keys: ["state L1 scope_hold"] }]);
    expect(calls[0]).toEqual(["/lw/scripts/automate-lanes.sh", "lane-status", `.supervisor/automate/${RUN}.md`, "--json"]);
  });
});

describe("the launch runs a wake under the run's own lanes (D63), and nothing else", () => {
  function loopWith(starts: StartSessionParams[]): EventLoop {
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', 'completed', ?)").run(CALLER.id, checkout);
    const sessions: EventSessions = {
      async startSession(params) {
        starts.push(params);
        return { id: 400 + starts.length } as unknown as SessionHandle;
      },
      resumeSession: () => Promise.reject(new Error("unexpected resume")),
      getSession: (id) => (id === CALLER.id ? ({ ...CALLER } as unknown as SessionRow) : undefined),
      // D60: a parallel run's sessions start only on the CLI login.
      runAuthProviderId: "cli-login",
    };
    return new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions });
  }

  it("starts the coordinator's bare --resume while another of its lanes waits on the owner; the owner's own Resume still waits", async () => {
    table(["L1", "L2"]);
    question("L2", "toolu_q2");
    const run = coordinator();
    const starts: StartSessionParams[] = [];
    const loop = loopWith(starts);
    // The owner's plain resume of the same run: L2 is in flight, so it waits in the queue (#397's guard stands).
    const plain = { kind: "resume", run_id: RUN, repo: "o/r", checkout, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id };
    expect(checkoutBusy(store, checkout, plain)).toMatch(/^lanes_running: /);
    // The wake: the run's own lanes are not a second drain.
    applyWake(store, run, doc([["L1", "scope_hold"], ["L2", "awaiting_input"]]), deps());
    const wake = queuedRuns(store)[0];
    expect(wake).toMatchObject({ kind: "resume", run_id: RUN, coordinator_wake: run.id });
    expect(checkoutBusy(store, checkout, wake as NonNullable<typeof wake>)).toBeUndefined();
    await loop.tick();
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ prompt: `/loomwright:automate --resume ${RUN}`, cwd: checkout, policy: { loomwrightLaneCoordinator: AUTOMATE_PARALLEL_RUN_POLICY.loomwrightLaneCoordinator, loomwrightRunId: RUN } });
  });

  it("a wake that went stale before it ran (the run parked) starts nothing", async () => {
    const run = coordinator();
    const starts: StartSessionParams[] = [];
    const loop = loopWith(starts);
    applyWake(store, run, doc([["L1", "scope_hold"]]), deps());
    const queueId = queuedRuns(store)[0]?.queue_id as number;
    runFile("paused");
    await loop.tick();
    expect(starts).toEqual([]);
    expect(getWorkStep(store, `event:${queueId}:automate-run`)?.result).toEqual({ session_id: null, skipped: `coordinator_wake_stale: ${RUN} reads paused` });
  });

  // D111 (live 2026-12-16, run automate-2026-12-09-005520): wake 15240 and the Manager's answer 15241 to coordinator
  // 680's stop question were parked behind the same sessions-at-once limit; the wake retried first, started 682, and
  // the answer was skipped as superseded. A queued stop answer of the run now goes before the run's coordinator wake.
  it("a coordinator wake waits for a queued answer to the run's stop question, which continues the stopped coordinator first", async () => {
    const run = coordinator();
    // The stopped coordinator, 340, started by an earlier wake of the run (as 680 was).
    const prior = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, repo: "o/r", checkout, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id, coordinator_wake: run.id } } }, NOW).id;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(prior);
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (340, 'mason', 'completed', ?)").run(checkout);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${prior}:automate-run`, JSON.stringify({ session_id: 340 }));
    applyWake(store, run, doc([["L1", "scope_hold"]]), deps());
    const wakeId = queuedRuns(store)[0]?.queue_id as number;
    const launch = runLaunchOf(store, 340);
    if (launch === undefined) throw new Error("340 is not a run session");
    const answerId = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: continuePayloadOf(launch, 340, managerReplyPrompt("mason", "Option 1")) }, sourceRef: "lw-manager-reply:340" }, NOW).id;
    expect(wakeId).toBeLessThan(answerId);
    // The asking row itself never counts.
    expect(queuedStopAnswerOf(store, { agent: "mason", run: { checkout, run_id: RUN } }, answerId)).toBeUndefined();
    expect(queuedStopAnswerOf(store, { agent: "mason", run: { checkout, run_id: RUN } }, wakeId)).toBe(answerId);
    const starts: StartSessionParams[] = [];
    const sessions: EventSessions = {
      async startSession(params) {
        starts.push(params);
        return { id: 400 + starts.length } as unknown as SessionHandle;
      },
      resumeSession: () => Promise.reject(new Error("unexpected resume")),
      getSession: (id) => (id === CALLER.id ? ({ ...CALLER } as unknown as SessionRow) : (store.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined)),
      runAuthProviderId: "cli-login",
    };
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', 'completed', ?)").run(CALLER.id, checkout);
    await new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions }).tick();
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ continueFrom: 340 });
    expect(starts[0]?.prompt).toContain("Option 1");
    expect(store.prepare<[number], { status: string; last_error: string | null }>("SELECT status, last_error FROM event_queue WHERE id = ?").get(wakeId)).toEqual({
      status: "pending",
      last_error: `run_queued: stop_answer_first: queue ${answerId} answers this run's stop question; the wake waits for it`,
    });
  });

  it("refuses a malformed coordinator_wake", async () => {
    coordinator();
    const starts: StartSessionParams[] = [];
    const loop = loopWith(starts);
    enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, repo: "o/r", checkout, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id, coordinator_wake: "1" } } });
    expect(await loop.tick()).toMatchObject({ failed: 1 });
    expect(starts).toEqual([]);
  });
});

describe("a scope hold notifies the owner only when Loomwright leaves it to them (scopeHoldNotice)", () => {
  // `lane-status --inbox --json` lists a held lane as a question with the id `scope_hold` (Loomwright 18.11.4).
  const HELD = { lane: "L1", tool_use_id: "scope_hold", question: "L1 is held before its Supervisor phase (scope_hold): run lane-scope-check L1", asked_at: "2026-12-08T22:51:02Z", header: "AUT-OVERLAP", options: ["Serialize", "Continue in parallel", "Defer to next wave", "Revise"] };
  const inboxOf = (questions: unknown[]): ScriptRun => async () => ({ code: 0, stdout: `${JSON.stringify({ schema_version: 1, parent_run_id: RUN, questions })}\n`, stderr: "" });
  const notifications = (): number => store.prepare("SELECT COUNT(*) FROM notifications").pluck().get() as number;
  const notify = (questions: unknown[] = [HELD]) =>
    notifyLaneQuestions(store, { run: inboxOf(questions), installOf: () => "/lw", now: () => NOW, scopeHoldNotice: (r, lane) => scopeHoldNotice(store, r, lane, deps()) });
  /** The wake's queued resume started session `id` (status `status`): its launch step is done. */
  const started = (id: number, status: string): void => {
    const queueId = queuedRuns(store)[0]?.queue_id as number;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(queueId);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${queueId}:automate-run`, JSON.stringify({ session_id: id }));
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', ?, ?)").run(id, status, checkout);
    sessionStatus.set(id, status);
  };

  it("holds the notice while the wake is coming, queued, or its coordinator turn runs", async () => {
    const run = coordinator();
    expect(scopeHoldNotice(store, run, "L1", deps())).toBe("hold");
    expect(await notify()).toBe(0);
    applyWake(store, run, doc([["L1", "scope_hold"]]), deps());
    expect(scopeHoldNotice(store, run, "L1", deps())).toBe("hold");
    started(401, "running");
    expect(scopeHoldNotice(store, run, "L1", deps())).toBe("hold");
    expect(await notify()).toBe(0);
    expect(notifications()).toBe(0);
  });

  it("notifies once when the woken coordinator's turn ended with the lane still held (Loomwright left it to the owner)", async () => {
    const run = coordinator();
    applyWake(store, run, doc([["L1", "scope_hold"]]), deps());
    started(401, "completed");
    expect(scopeHoldNotice(store, run, "L1", deps())).toBe("notify");
    expect(await notify()).toBe(1);
    expect(await notify()).toBe(0);
    expect(notifications()).toBe(1);
  });

  it("never notifies a hold the coordinator settled: the lane left scope_hold, so the inbox no longer lists it", async () => {
    const run = coordinator();
    applyWake(store, run, doc([["L1", "scope_hold"]]), deps());
    started(401, "running");
    expect(await notify()).toBe(0);
    // `lane-scope-decide L1 continue` released it; the session ended and the next reads show L1 running.
    sessionStatus.set(401, "completed");
    store.prepare("UPDATE sessions SET status = 'completed' WHERE id = 401").run();
    applyWake(store, run, doc([["L1", "running"]]), deps());
    expect(await notify([])).toBe(0);
    expect(notifications()).toBe(0);
  });

  it("holds while the woken coordinator's own AUT-OVERLAP card is pending, and while its continuation is queued", () => {
    const run = coordinator();
    applyWake(store, run, doc([["L1", "scope_hold"]]), deps());
    started(401, "completed");
    const approval = Number(store.prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json) VALUES ('mason', 401, 'AskUserQuestion', '{}')").run().lastInsertRowid);
    expect(scopeHoldNotice(store, run, "L1", deps())).toBe("hold");
    store.prepare("UPDATE approvals SET status = 'approved' WHERE id = ?").run(approval);
    enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "continue", of: "resume", run_id: RUN, checkout, session: 401, prompt: "x" } } });
    expect(scopeHoldNotice(store, run, "L1", deps())).toBe("hold");
  });

  it("notifies at once when no wake is coming: Manual mode, the kill switch, the owner's Stop or Kill", async () => {
    const run = coordinator();
    expect(scopeHoldNotice(store, run, "L1", deps({ killSwitchEngaged: () => true }))).toBe("notify");
    store.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (3, ?, 'o/r', 't', 't')").run(checkout);
    store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (3, 'automate', 'manual', ?, 'owner')").run(NOW.toISOString());
    expect(scopeHoldNotice(store, run, "L1", deps())).toBe("notify");
    expect(await notify()).toBe(1);
    store.prepare("UPDATE loomwright_action_modes SET mode = 'auto'").run();
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(NOW.toISOString(), COORD, JSON.stringify({ reason: "owner_stop" }));
    expect(scopeHoldNotice(store, run, "L1", deps())).toBe("notify");
  });

  it("notifies when the wake started no session (the launch skipped it)", () => {
    const run = coordinator();
    applyWake(store, run, doc([["L1", "scope_hold"]]), deps());
    const queueId = queuedRuns(store)[0]?.queue_id as number;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(queueId);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${queueId}:automate-run`, JSON.stringify({ session_id: null, skipped: "coordinator_wake_stale: x" }));
    expect(scopeHoldNotice(store, run, "L1", deps())).toBe("notify");
  });

  it("without the gate (no wake wiring), every hold notifies at once, as before D63", async () => {
    coordinator();
    expect(await notifyLaneQuestions(store, { run: inboxOf([HELD]), installOf: () => "/lw", now: () => NOW })).toBe(1);
  });
});

// Bug 6 (run automate-2026-12-09-005520, 2026-12-10): one merge of wave PR #1148 (12:43:51Z) started two coordinators.
// The kernel's wake queued session 431 at 12:44:01Z ("wave … merged"), and Loomwright's own wave watcher (armed by
// wave-build, `automate-auto-resume.sh watch-wave`) fired `wave_closed` at 12:44:15Z and spawned a detached `claude -p`
// (pid 59303). Loomwright's resumers share one O_EXCL resume claim and also check `run-lock.sh probe`; the kernel's wake
// took neither, and session 431 had not yet taken the run lock, so each side saw the run free. A merged wave is
// Loomwright's `wave_closed` trigger: the kernel now fires it through Loomwright's script, under its claim, and starts
// its own session only when Loomwright says it resumed the coordinator (the host launcher seam).
describe("a merged wave resumes the coordinator once, under Loomwright's resume claim (bug 6)", () => {
  const WAVE = "https://github.com/vikashruhilgit/loomwright/pull/1148";
  const merged = JSON.stringify({ schema_version: 1, parent_run_id: RUN, lanes: [{ lane: "L1", state: "merged" }], waves: [{ pr: WAVE, state: "merged" }], run_status: "running" });
  let install: string;
  beforeEach(() => {
    install = join(tmp, "lw-18.13.1");
    mkdirSync(join(install, "scripts"), { recursive: true });
    writeFileSync(join(install, "scripts", "automate-auto-resume.sh"), "#!/bin/bash\n");
  });

  /** lane-status reads the merged wave; `fire` answers `fireOut` (exit `fireCode`). Records every call and env. */
  function scripts(fireOut: string, fireCode = 0) {
    const calls: { argv: string[]; env: NodeJS.ProcessEnv | undefined }[] = [];
    const run: ScriptRun = async (script, args, opts) => {
      calls.push({ argv: [script, ...args], env: opts.env });
      if (args[0] === "lane-status") return { code: 0, stdout: `${merged}\n`, stderr: "" };
      return { code: fireCode, stdout: fireOut, stderr: "" };
    };
    return { calls, run };
  }
  const env = { LOOMWRIGHT_HOST_MODE: "1", PATH: "/usr/bin" };
  const withResumer = (run: ScriptRun): Partial<CoordinatorWakeDeps> => ({ run, installOf: () => install, envOf: () => env });

  it("the live race: Loomwright's watcher holds the claim, so the kernel starts no second coordinator, now or on a later pass", async () => {
    const run = coordinator();
    const s = scripts("auto-resume: held — claimed by pid 59303 (wave_closed, since 2026-12-10T12:44:15Z)\n");
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: false, why: expect.stringMatching(/^loomwright_resumer_held: /) }]);
    expect(queuedWakes()).toEqual([]);
    expect(s.calls[1]?.argv).toEqual([join(install, "scripts", "automate-auto-resume.sh"), "fire", `.supervisor/automate/${RUN}.md`, "--trigger", "wave_closed", "--pr", WAVE]);
    expect([...seenKeys(store, run.id)].sort()).toEqual(["state L1 merged", `wave ${WAVE} merged`]);
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: false, why: "nothing_new" }]);
    expect(s.calls.filter((c) => c.argv[1] === "fire")).toHaveLength(1);
    expect(queuedWakes()).toEqual([]);
  });

  it("the kernel fires first: Loomwright records the resume under its claim (host launcher), and the kernel starts the one coordinator", async () => {
    coordinator();
    const s = scripts(`auto-resume: wave_closed — resumed the coordinator (pid 4242) — ${WAVE} merged\n`);
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: true, keys: ["state L1 merged", `wave ${WAVE} merged`] }]);
    expect(queuedWakes()).toEqual([expect.objectContaining({ kind: "resume", run_id: RUN })]);
    const fire = s.calls.find((c) => c.argv[1] === "fire");
    // The coordinator's own lane command env, plus the host launcher: Loomwright spawns no claude -p of its own.
    expect(fire?.env).toMatchObject({ ...env, LOOMWRIGHT_AUTO_RESUME_LAUNCHER: "/usr/bin/true" });
  });

  // D106, live 2026-12-15 (run automate-2026-12-09-005520): #1206's merge woke coordinator 629 through the resumer
  // (13:29:45Z). Mid-closeout Loomwright's read dropped the wave (cleared 13:33:15Z) and listed it again at 13:35:02Z, so
  // the kernel fired wave_closed a second time and woke 631 for the same merge. A PR merges once: no second fire.
  it("a merged wave that leaves lane-status and comes back fires nothing and wakes nothing (D106)", async () => {
    const run = coordinator();
    const s = scripts(`auto-resume: wave_closed — resumed the coordinator (pid 97824) — ${WAVE} merged\n`);
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: true, keys: ["state L1 merged", `wave ${WAVE} merged`] }]);
    store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    // The closeout's read: L1 removed, the wave gone; both keys are cleared from the seen ledger.
    expect(applyWake(store, run, doc([["L1", "removed"]]), deps())).toMatchObject({ woke: false, why: "nothing_new" });
    expect(seenKeys(store, run.id).size).toBe(0);
    // The wave is listed merged again (and L1 merged, for good measure): neither is news.
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: false, why: "nothing_new", keys: [] }]);
    expect(s.calls.filter((c) => c.argv[1] === "fire")).toHaveLength(1);
    expect(queuedWakes()).toEqual([]);
    // A state that is not a merge still wakes again when re-entered (D63), beside the spent merge keys.
    expect(applyWake(store, run, doc([["L1", "merged"], ["L2", "scope_hold"]], { waves: [{ pr: WAVE, state: "merged", lanes: [] }] }), deps())).toMatchObject({ woke: true, keys: ["state L2 scope_hold"] });
  });

  it("a wake that only repeats a merge already woken for is not progress for D98's chains; a new key is (D106)", () => {
    const run = coordinator();
    const wake = (keys: string[]): number =>
      Number(store.prepare("INSERT INTO events (kind, actor, session_id, payload_json) VALUES (?, 'kernel', ?, ?)").run(COORDINATOR_WAKE_EVENT, COORD, JSON.stringify({ lane_run: run.id, parent_run_id: RUN, checkout, keys, queue_id: 1, joined: false })).lastInsertRowid);
    const first = wake([`wave ${WAVE} merged`]);
    expect(progressBetween(store, run, 0, first + 1)).toBe(`lane_event: event ${first} (wave ${WAVE} merged)`);
    const again = wake([`wave ${WAVE} merged`]);
    expect(progressBetween(store, run, first, again + 1)).toBeUndefined();
    const hold = wake(["state L2 scope_hold"]);
    expect(progressBetween(store, run, first, hold + 1)).toBe(`lane_event: event ${hold} (state L2 scope_hold)`);
  });

  it("a resumer that could not run records nothing: the next pass fires again", async () => {
    const run = coordinator();
    const s = scripts("", 1);
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: false, why: expect.stringMatching(/^loomwright_resumer_failed: /) }]);
    expect(seenKeys(store, run.id).size).toBe(0);
    expect(queuedWakes()).toEqual([]);
  });

  it("a merge the script could not confirm (its PR read failed) is retried, not recorded as handled", async () => {
    const run = coordinator();
    const s = scripts(`auto-resume: held — ${WAVE} is not merged (unreadable)\n`);
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: false, why: expect.stringMatching(/^loomwright_resumer_failed: .*not merged/) }]);
    expect(seenKeys(store, run.id).size).toBe(0);
  });

  it("the kernel's own off switches still apply before any fire (the owner's Stop: no fire, nothing recorded)", async () => {
    coordinator("completed", "owner_stop");
    const s = scripts("auto-resume: wave_closed — resumed the coordinator (pid 1) — x\n");
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: false, why: "owner_stop" }]);
    expect(s.calls.filter((c) => c.argv[1] === "fire")).toEqual([]);
  });

  // Review of #415: the script answered "resumed" (it took the claim for the kernel), then a block landed while `fire`
  // ran. The block wins (no coordinator), and the unused claim is recorded, so the merge is not lost: until Loomwright's
  // claim grace runs out, the kernel's own claim answering "held" is not another resumer's, and nothing is recorded as
  // handled; once the grace is over, the next fire reclaims the dead claim and resumes.
  it("a block that lands during the fire wins, but the claim it leaves unused never strands the merge", async () => {
    const run = coordinator();
    let killed = false;
    let fireOut = `auto-resume: wave_closed — resumed the coordinator (pid 4242) — ${WAVE} merged\n`;
    const calls: string[] = [];
    const s: ScriptRun = async (_script, args) => {
      calls.push(args[0] ?? "");
      if (args[0] === "lane-status") return { code: 0, stdout: `${merged}\n`, stderr: "" };
      killed = true; // the kill switch is engaged while the script runs
      return { code: 0, stdout: fireOut, stderr: "" };
    };
    let now = NOW;
    const d = () => deps({ ...withResumer(s), killSwitchEngaged: () => killed, now: () => now });
    expect(await wakeCoordinators(store, d())).toMatchObject([{ woke: false, why: "kill_switch" }]);
    expect(queuedWakes()).toEqual([]);
    expect(seenKeys(store, run.id).size).toBe(0);
    const unused = store.prepare<[string], { payload_json: string }>("SELECT payload_json FROM events WHERE kind = ?").all(COORDINATOR_WAKE_UNLAUNCHED_EVENT);
    expect(unused.map((e) => JSON.parse(e.payload_json))).toEqual([expect.objectContaining({ lane_run: run.id, why: "kill_switch", lines: [expect.stringContaining("resumed the coordinator")] })]);

    // The owner releases the kill switch inside the claim's grace: the script now finds the kernel's own claim.
    killed = false;
    fireOut = "auto-resume: held — claimed by pid 4242 (wave_closed, since 2026-12-10T12:44:15Z)\n";
    now = new Date(NOW.getTime() + 60_000);
    const d2 = () => deps({ ...withResumer(async (sc, args, o) => (args[0] === "fire" ? { code: 0, stdout: fireOut, stderr: "" } : s(sc, args, o))), now: () => now, holderAlive: (pid) => pid !== 4242 });
    expect(await wakeCoordinators(store, d2())).toMatchObject([{ woke: false, why: expect.stringMatching(/^own_claim_grace: /) }]);
    expect(seenKeys(store, run.id).size).toBe(0);

    // Past the grace, Loomwright reclaims the dead claim and resumes: the kernel starts the one coordinator.
    now = new Date(NOW.getTime() + 301_000);
    fireOut = `auto-resume: wave_closed — resumed the coordinator (pid 4243) — ${WAVE} merged\n`;
    expect(await wakeCoordinators(store, d2())).toMatchObject([{ woke: true }]);
    expect(queuedWakes()).toHaveLength(1);
  });

  // Review of #415: the kernel branches on `fire`'s words, so they are the real script's, probed on Loomwright 18.13.1
  // (docs/evidence/auto-resume-wave-closed-fire-probe-2026-12-10.md), and only a hold that hands the run to someone
  // else records the merge as handled. Anything else, an unknown line included, is retried.
  it("reads the probed answers of Loomwright 18.13.1's fire: resumed, a hold that hands the run over, or retry", () => {
    const pr = "https://github.com/o/r/pull/9";
    expect(fireAnswer([`auto-resume: wave_closed — resumed the coordinator (pid 41741) — ${pr} merged`])).toBe("resumed");
    for (const l of [
      "auto-resume: held — claimed by pid 41741 (wave_closed, since 2026-12-10T14:32:04Z)",
      "auto-resume: held — pause_after_wave is on — the owner resumes each wave (/automate --resume automate-2099-01-01-000000)",
      "auto-resume: held — a question to the owner is open (L1 question)",
      "auto-resume: held — another driver is live (run_lock_held pid 7)",
    ]) expect(fireAnswer([l])).toBe("held");
    for (const l of [
      `auto-resume: held — ${pr} is not merged (OPEN)`,
      `auto-resume: held — ${pr} is not merged (unreadable)`,
      "auto-resume: held — lane status unreadable (fail closed)",
      "auto-resume: held — run status is paused, not running",
      "auto-resume: held — not a run file: .supervisor/automate/automate-2099-01-01-000000.md",
      "auto-resume: held — a reason a later Loomwright adds",
      "auto-resume: Wave_closed — Resumed the coordinator",
    ]) expect(fireAnswer([l])).toBeUndefined();
  });

  it("an answer the kernel does not know is retried, no sooner than FIRE_RETRY_MS (each fire writes the run's Progress)", async () => {
    const run = coordinator();
    const s = scripts("auto-resume: held — lane status unreadable (fail closed)\n");
    let now = NOW;
    const d = () => deps({ ...withResumer(s.run), now: () => now });
    expect(await wakeCoordinators(store, d())).toMatchObject([{ woke: false, why: expect.stringMatching(/^loomwright_resumer_failed: .*lane status unreadable/) }]);
    expect(seenKeys(store, run.id).size).toBe(0);
    now = new Date(NOW.getTime() + 15_000);
    expect(await wakeCoordinators(store, d())).toMatchObject([{ woke: false, why: expect.stringMatching(/^loomwright_resumer_failed: retry_wait: /) }]);
    expect(s.calls.filter((c) => c.argv[1] === "fire")).toHaveLength(1);
    now = new Date(NOW.getTime() + FIRE_RETRY_MS);
    await wakeCoordinators(store, d());
    expect(s.calls.filter((c) => c.argv[1] === "fire")).toHaveLength(2);
    expect(seenKeys(store, run.id).size).toBe(0);
  });

  it("a hold records only the wave fire named: a second wave merged in the same read is fired on its own", async () => {
    const run = coordinator();
    const WAVE2 = "https://github.com/vikashruhilgit/loomwright/pull/1149";
    const two = JSON.stringify({ schema_version: 1, parent_run_id: RUN, lanes: [{ lane: "L1", state: "merged" }], waves: [{ pr: WAVE, state: "merged" }, { pr: WAVE2, state: "merged" }], run_status: "running" });
    const fired: string[] = [];
    const s: ScriptRun = async (_script, args) => {
      if (args[0] === "lane-status") return { code: 0, stdout: `${two}\n`, stderr: "" };
      fired.push(args[args.length - 1] ?? "");
      return { code: 0, stdout: "auto-resume: held — claimed by pid 59303 (wave_closed, since 2026-12-10T12:44:15Z)\n", stderr: "" };
    };
    await wakeCoordinators(store, deps(withResumer(s)));
    expect([...seenKeys(store, run.id)].sort()).toEqual(["state L1 merged", `wave ${WAVE} merged`]);
    await wakeCoordinators(store, deps(withResumer(s)));
    expect(fired).toEqual([WAVE, WAVE2]);
    expect([...seenKeys(store, run.id)].sort()).toEqual(["state L1 merged", `wave ${WAVE} merged`, `wave ${WAVE2} merged`]);
  });

  // Review of #415: the merge decision governs only the merge's own keys. Another lane's event in the same read (a scope
  // hold the owner hears of only once its wake is spent, `scopeHoldNotice`) still wakes the coordinator that pass.
  describe("another lane's event in the same read is never held back by the merge", () => {
    const mixed = JSON.stringify({ schema_version: 1, parent_run_id: RUN, lanes: [{ lane: "L1", state: "merged" }, { lane: "L2", state: "scope_hold" }], waves: [{ pr: WAVE, state: "merged" }], run_status: "running" });
    const withFire = (fireOut: string, fireCode = 0): ScriptRun => async (_script, args) =>
      args[0] === "lane-status" ? { code: 0, stdout: `${mixed}\n`, stderr: "" } : { code: fireCode, stdout: fireOut, stderr: "" };

    it("a fire the kernel retries: the scope hold wakes now, the merge keys wait for the retry", async () => {
      const run = coordinator();
      expect(await wakeCoordinators(store, deps(withResumer(withFire("auto-resume: held — lane status unreadable (fail closed)\n"))))).toMatchObject([{ woke: true, keys: ["state L2 scope_hold"] }]);
      expect(queuedWakes()).toHaveLength(1);
      expect([...seenKeys(store, run.id)]).toEqual(["state L2 scope_hold"]);
    });

    it("a hold: the merge is recorded as Loomwright's, and the scope hold wakes in the same pass", async () => {
      const run = coordinator();
      const out = await wakeCoordinators(store, deps(withResumer(withFire("auto-resume: held — pause_after_wave is on — the owner resumes each wave (/automate --resume x)\n"))));
      expect(out).toMatchObject([{ woke: true, keys: ["state L2 scope_hold"] }]);
      expect([...seenKeys(store, run.id)].sort()).toEqual(["state L1 merged", "state L2 scope_hold", `wave ${WAVE} merged`]);
    });
  });

  // Review of #415 (invariant 2): a kernel killed after `fire` answered "resumed" and before its transaction recorded
  // anything leaves Loomwright's claim handed to the host launcher, an exited pid, for its grace window. The restarted
  // kernel's fire reads "held — claimed by pid <that pid>": a holder that is not running drives nothing, so nothing is
  // recorded and the merge is fired again; past the grace, Loomwright reclaims the claim and resumes.
  it("a crash between the fire's answer and the kernel's record never strands the merge (the claim's holder has exited)", async () => {
    const run = coordinator();
    let fireOut = "auto-resume: held — claimed by pid 4242 (wave_closed, since 2026-12-10T12:44:15Z)\n";
    const s: ScriptRun = async (_script, args) =>
      args[0] === "lane-status" ? { code: 0, stdout: `${merged}\n`, stderr: "" } : { code: 0, stdout: fireOut, stderr: "" };
    const d = () => deps({ ...withResumer(s), holderAlive: (pid) => pid !== 4242 });
    expect(await wakeCoordinators(store, d())).toMatchObject([{ woke: false, why: expect.stringMatching(/^own_claim_grace: /) }]);
    expect(seenKeys(store, run.id).size).toBe(0);
    fireOut = `auto-resume: wave_closed — resumed the coordinator (pid 4243) — ${WAVE} merged\n`;
    expect(await wakeCoordinators(store, d())).toMatchObject([{ woke: true }]);
    expect(queuedWakes()).toHaveLength(1);
  });

  // Review of #415: a hold credits only the fired wave's own lanes (`waves[].lanes`); another wave's lane `merged` key in
  // the same read is recorded with that wave's own fire.
  it("a hold credits only the fired wave's own lanes; the other wave's lane is recorded with its own fire", async () => {
    const run = coordinator();
    const WAVE2 = "https://github.com/vikashruhilgit/loomwright/pull/1149";
    const two = JSON.stringify({ schema_version: 1, parent_run_id: RUN, lanes: [{ lane: "L1", state: "merged" }, { lane: "L2", state: "merged" }], waves: [{ pr: WAVE, state: "merged", lanes: ["L1"] }, { pr: WAVE2, state: "merged", lanes: ["L2"] }], run_status: "running" });
    const s: ScriptRun = async (_script, args) =>
      args[0] === "lane-status" ? { code: 0, stdout: `${two}\n`, stderr: "" } : { code: 0, stdout: "auto-resume: held — claimed by pid 59303 (wave_closed, since 2026-12-10T12:44:15Z)\n", stderr: "" };
    await wakeCoordinators(store, deps(withResumer(s)));
    expect([...seenKeys(store, run.id)].sort()).toEqual(["state L1 merged", `wave ${WAVE} merged`]);
    await wakeCoordinators(store, deps(withResumer(s)));
    expect([...seenKeys(store, run.id)].sort()).toEqual(["state L1 merged", "state L2 merged", `wave ${WAVE} merged`, `wave ${WAVE2} merged`]);
  });

  it("an install without Loomwright's resumer keeps the kernel's own wake on a merge", async () => {
    coordinator();
    rmSync(join(install, "scripts", "automate-auto-resume.sh"));
    const s = scripts("");
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: true }]);
    expect(s.calls.filter((c) => c.argv[1] === "fire")).toEqual([]);
  });
});

// D81: the live run automate-2026-12-09-005520 (2026-12-12, read-only): coordinator session 499 was woken for
// `state L8 ready_for_release`, was refused `git -C <L9 lane> merge --no-ff …` by the kernel's own policy
// (`checkout_confinement`), and completed with its lanes where they were; the Manager escalated (no card), the fixed
// policy (#448) was installed, and no pass woke the run again: every key was already seen.
describe("a wake the kernel's own policy spent is re-armed once by a later kernel (D81)", () => {
  const LIVE = doc([["L7", "scope_hold"], ["L8", "ready_for_release"], ["L9", "scope_hold"]]);
  const BEFORE = new Date(NOW.getTime() - 3_600_000);
  const AFTER = new Date(NOW.getTime() + 50 * 60_000);

  function deny(reason: string, session = COORD): void {
    store
      .prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'tool_decision', 'kernel', ?, ?)")
      .run(NOW.toISOString(), session, JSON.stringify({ tool: "Bash", decision: "deny", reason, command: "git -C /lanes/L9 merge --no-ff 4c768c29 -m m" }));
  }

  /** The live shape: the coordinator was woken for these keys, its resume ran, and its session was refused a call. */
  function spentWake(): LaneRunRow {
    const run = coordinator();
    expect(applyWake(store, run, LIVE, deps({ kernelStartedAt: BEFORE }))).toMatchObject({ woke: true });
    store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    deny("bash_shell_metacharacter");
    deny("checkout_confinement");
    return run;
  }

  const cleared = (): number => store.prepare<[string], number>("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(COORDINATOR_WAKE_CLEARED_EVENT) ?? 0;

  const rearms = (): Record<string, unknown>[] =>
    store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(COORDINATOR_WAKE_REARMED_EVENT).map((p) => JSON.parse(p) as Record<string, unknown>);

  it("the live shape: under the kernel that refused it nothing wakes; after a policy install the run resumes once", () => {
    const run = spentWake();
    // The same kernel process: its policy is the one that refused the call, so a wake would only be refused again.
    expect(applyWake(store, run, LIVE, deps({ kernelStartedAt: BEFORE }))).toMatchObject({ woke: false, why: "nothing_new" });
    expect(rearms()).toEqual([]);
    // A kernel started after the session ended (an install of the fixed policy): one resume, with every current key.
    const clearedBefore = cleared();
    const out = applyWake(store, run, LIVE, deps({ kernelStartedAt: AFTER }));
    expect(out).toMatchObject({ woke: true, keys: ["state L7 scope_hold", "state L8 ready_for_release", "state L9 scope_hold"] });
    expect(queuedWakes()).toEqual([expect.objectContaining({ kind: "resume", run_id: RUN, coordinator_wake: run.id })]);
    expect(rearms()).toEqual([
      expect.objectContaining({ lane_run: run.id, session: COORD, denials: ["Bash: bash_shell_metacharacter", "Bash: checkout_confinement"], kernel_started_at: AFTER.toISOString() }),
    ]);
    // The re-arm releases its keys itself: no "moved on" clear is written (the lanes did not move), and the new wake
    // records every key as seen again.
    expect(cleared()).toBe(clearedBefore);
    expect([...seenKeys(store, run.id)].sort()).toEqual(["state L7 scope_hold", "state L8 ready_for_release", "state L9 scope_hold"]);
    // Deduped: the queued resume is the one wake; once it ran, the same session never re-arms again.
    expect(applyWake(store, run, LIVE, deps({ kernelStartedAt: AFTER }))).toMatchObject({ woke: false, why: "nothing_new" });
    store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    expect(applyWake(store, run, LIVE, deps({ kernelStartedAt: new Date(AFTER.getTime() + 60_000) }))).toMatchObject({ woke: false, why: "nothing_new" });
    expect(rearms()).toHaveLength(1);
    expect(store.prepare("SELECT COUNT(*) FROM event_queue WHERE source_ref LIKE 'lw-coordinator-wake:%'").pluck().get()).toBe(2);
  });

  // D101, live 2026-12-15 (run automate-2026-12-09-005520, read only): the 17:18Z restart re-armed session 640's turn
  // (refused one `$(uuidgen …)` call, which it then ran without) while 640's own lane-wait step still ran; the woken 643
  // armed a second lane-wait beside it. The 18:06Z restart did the same for 647. A step's end wakes the coordinator itself (D95).
  it("D101: no re-arm while a kernel run step of the run is not yet seen to end, live or not; once it ended, D81 stands", () => {
    const run = spentWake();
    const marker = { step: "s-open", session: COORD, run_id: RUN, checkout: resolvedPath(checkout), command: "bash /lw/scripts/automate-lanes.sh lane-wait run.md", cwd: checkout, pid: 4242, pgid: 4242, leader_started_at: null, output: join(tmp, "o.log"), exit: join(tmp, "exit"), started_at: NOW.toISOString() };
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'run_step_started', 'kernel', ?, ?)").run(NOW.toISOString(), COORD, JSON.stringify(marker));
    // Its process group is gone here (pid 4242 is no step of this test): the next check records it died, which wakes.
    expect(applyWake(store, run, LIVE, deps({ kernelStartedAt: AFTER }))).toMatchObject({ woke: false, why: "nothing_new" });
    expect(rearms()).toEqual([]);
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'run_step_ended', 'kernel', ?, ?)").run(NOW.toISOString(), COORD, JSON.stringify({ step: "s-open", run_id: RUN, checkout: resolvedPath(checkout), outcome: "exited", code: 0, last_line: "x" }));
    expect(applyWake(store, run, LIVE, deps({ kernelStartedAt: AFTER }))).toMatchObject({ woke: true });
    expect(rearms()).toHaveLength(1);
  });

  it("a pending owner question does not resume: a lane asking, a card of the session or of a lane, or a call the owner refused", () => {
    const run = spentWake();
    const later = deps({ kernelStartedAt: AFTER });
    expect(applyWake(store, run, doc([...LIVE.lanes.map((l) => [l.lane, l.state] as const), ["L10", "awaiting_input"]]), later)).toMatchObject({ woke: false, why: "nothing_new" });
    const card = (session: number | null, payload: Record<string, unknown>, status = "pending"): number =>
      Number(store.prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json, status) VALUES ('mason', ?, 'lane_question', ?, ?)").run(session, JSON.stringify(payload), status).lastInsertRowid);
    const own = card(COORD, { tool: "Bash" });
    expect(applyWake(store, run, LIVE, later)).toMatchObject({ woke: false, why: "nothing_new" });
    store.prepare("UPDATE approvals SET status = 'denied' WHERE id = ?").run(own);
    expect(applyWake(store, run, LIVE, later)).toMatchObject({ woke: false, why: "nothing_new" });
    store.prepare("UPDATE approvals SET status = 'approved' WHERE id = ?").run(own);
    const lane = card(null, { source: "lane_question", lane_run: run.id, parent_run_id: RUN, lane: "L9" });
    expect(applyWake(store, run, LIVE, later)).toMatchObject({ woke: false, why: "nothing_new" });
    expect(rearms()).toEqual([]);
    expect(queuedWakes()).toEqual([]);
    // Answered: nothing waits for the owner any more, so the run resumes once.
    store.prepare("UPDATE approvals SET status = 'approved' WHERE id = ?").run(lane);
    expect(applyWake(store, run, LIVE, later)).toMatchObject({ woke: true });
  });

  it("the owner's Stop and Manual mode win, and a block re-arms nothing, so the resume comes once it clears", () => {
    const run = spentWake();
    const later = deps({ kernelStartedAt: AFTER });
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(NOW.toISOString(), COORD, JSON.stringify({ from: "running", to: "completed", reason: "owner_stop" }));
    expect(applyWake(store, run, LIVE, later)).toMatchObject({ woke: false, why: "nothing_new" });
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(NOW.toISOString(), COORD, JSON.stringify({ from: "running", to: "completed", reason: "result_success" }));
    store.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (3, ?, 'o/r', 't', 't')").run(checkout);
    store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (3, 'automate', 'manual', ?, 'owner')").run(NOW.toISOString());
    expect(applyWake(store, run, LIVE, later)).toMatchObject({ woke: false, why: "nothing_new" });
    expect(applyWake(store, run, LIVE, deps({ kernelStartedAt: AFTER, killSwitchEngaged: () => true }))).toMatchObject({ woke: false, why: "nothing_new" });
    expect(rearms()).toEqual([]);
    expect(queuedWakes()).toEqual([]);
    store.prepare("UPDATE loomwright_action_modes SET mode = 'auto'").run();
    expect(applyWake(store, run, LIVE, later)).toMatchObject({ woke: true });
  });

  it("never while a coordinator runs or a launch of the run is queued", () => {
    const run = spentWake();
    const later = deps({ kernelStartedAt: AFTER });
    sessionStatus.set(COORD, "running");
    expect(applyWake(store, run, LIVE, later)).toMatchObject({ woke: false, why: "nothing_new" });
    sessionStatus.set(COORD, "completed");
    enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, checkout } } }, NOW);
    expect(applyWake(store, run, LIVE, later)).toMatchObject({ woke: false, why: "nothing_new" });
    expect(rearms()).toEqual([]);
    // Once the queued launch has run, the spent keys wake once (nothing blocks any more).
    store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    expect(applyWake(store, run, LIVE, later)).toMatchObject({ woke: true });
  });

  it("a session whose only denies were holds (an approval wait, a dry run) is not a policy refusal: nothing re-arms", () => {
    const run = coordinator();
    expect(applyWake(store, run, LIVE, deps({ kernelStartedAt: BEFORE }))).toMatchObject({ woke: true });
    store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    deny("approval_required");
    deny("dry_run");
    deny("draft_mode");
    expect(applyWake(store, run, LIVE, deps({ kernelStartedAt: AFTER }))).toMatchObject({ woke: false, why: "nothing_new" });
    expect(rearms()).toEqual([]);
  });

  it("a merged wave's keys stay with Loomwright's resumer: only the run's other keys are re-armed", () => {
    const run = coordinator();
    const waved = doc([["L1", "merged"], ["L2", "stalled"]], { waves: [{ pr: "https://github.com/o/r/pull/9", state: "merged", lanes: ["L1"] }] });
    expect(applyWake(store, run, waved, deps({ kernelStartedAt: BEFORE }))).toMatchObject({ woke: true });
    store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    deny("checkout_confinement");
    expect(applyWake(store, run, waved, deps({ kernelStartedAt: AFTER }))).toMatchObject({ woke: true, keys: ["state L2 stalled"] });
    expect(rearms()).toEqual([expect.objectContaining({ keys: ["state L2 stalled"] })]);
  });

  /** A later resume of the run that the lane watch never linked (live: 507, which ended between two passes). */
  function laterResume(id: number, status: string, reason: string): void {
    const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, checkout } } }, NOW).id;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', ?, ?)").run(id, status, checkout);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(NOW.toISOString(), id, JSON.stringify({ from: "running", to: status, reason }));
  }

  it("judges the run's newest kernel run session, even one the lane watch never linked", () => {
    const run = coordinator();
    expect(applyWake(store, run, LIVE, deps({ kernelStartedAt: BEFORE }))).toMatchObject({ woke: true });
    store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    // The linked coordinator was not refused; the later resume was.
    laterResume(COORD + 2, "completed", "result_success");
    deny("checkout_confinement", COORD + 2);
    expect(applyWake(store, run, LIVE, deps({ kernelStartedAt: AFTER }))).toMatchObject({ woke: true });
    expect(rearms()).toEqual([expect.objectContaining({ session: COORD + 2, denials: ["Bash: checkout_confinement"] })]);
  });

  it("a later resume the owner stopped is the owner's: nothing re-arms, though the linked coordinator was refused", () => {
    const run = spentWake();
    laterResume(COORD + 2, "stopped", "owner_stop");
    expect(applyWake(store, run, LIVE, deps({ kernelStartedAt: AFTER }))).toMatchObject({ woke: false, why: "nothing_new" });
    expect(rearms()).toEqual([]);
  });

  it("a run whose only spent keys are a merged wave's re-arms nothing", () => {
    const run = coordinator();
    const merged = doc([["L1", "merged"]], { waves: [{ pr: "https://github.com/o/r/pull/9", state: "merged", lanes: ["L1"] }] });
    expect(applyWake(store, run, merged, deps({ kernelStartedAt: BEFORE }))).toMatchObject({ woke: true });
    store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    deny("checkout_confinement");
    expect(applyWake(store, run, merged, deps({ kernelStartedAt: AFTER }))).toMatchObject({ woke: false, why: "nothing_new" });
    expect(rearms()).toEqual([]);
  });
});
