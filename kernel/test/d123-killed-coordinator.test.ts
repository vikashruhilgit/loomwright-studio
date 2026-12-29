// D123 (GAP K): a coordinator whose CLI died mid-turn wakes its run once, and a stalled lane has the owner's Continue.
//
// Live case, run automate-2026-12-09-005520, 2026-12-17 (the owner's studio.db, read on a copy): coordinator session 714
// ran `lane-answer …/L21 --deliver-pending` at 03:09:26Z (L21's answer file written 03:09:27) and at 03:09:33.152Z went
// running → failed, `stream_error` "Claude Code process terminated by signal SIGKILL" (event 131081). The relaunched L21
// died too. From 03:11:58Z the lane watch read L21 `stalled` (131126), but no `coordinator_wake` followed: `wakeBlock`
// answered `coordinator_failed`. At 03:12:52Z Loomwright's timer resumer logged "held — nothing to resume", and Manager
// 715 told the owner to run `/loomwright:automate --resume …`. Never a real Loomwright, lane or model here.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_RUN_KEY, handleAutomateRun } from "../src/automate/launch.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { applyWake, queuedLaunchOf, resumeComing } from "../src/loomwright/coordinator-wake.js";
import { requestWake } from "../src/loomwright/wake-supervisor.js";
import type { CoordinatorWakeDeps, WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { LANE_CONTINUE_EVENT, cliDeathOf, continueLane, continueWakeNote, recoveryKeyOf, recoveryOf, recoveryWakeNote } from "../src/loomwright/coordinator-recovery.js";
import type { ContinueDeps } from "../src/loomwright/coordinator-recovery.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { EventLoop, enqueueEvent } from "../src/loop/index.js";
import type { EventSessions } from "../src/loop/types.js";
import { resolvedPath } from "../src/protected-paths.js";
import type { SessionHandle, SessionRow, StartSessionParams } from "../src/sessions/index.js";
import { runSystemPrompt } from "../src/sessions/policy.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-09-005520";
const COORD = 714;
const KILLED_AT = "2026-12-17T03:09:33.152Z";
const NOW = new Date("2026-12-17T03:09:40.268Z");
const SIGKILL = "Claude Code process terminated by signal SIGKILL";
const CALLER = { id: 210, agent: "mason", playbook: 5, playbook_version: 2, task_id: null, model: "claude-sonnet-5-5", status: "completed" } as const;

let tmp: string;
let store: Store;
let checkout: string;
let run: LaneRunRow;

/** A kernel launch of `payload` run as session `id`, which ended `to` (`reason`, `error`) at `at`. */
function launched(id: number, payload: Record<string, unknown>, to: string, reason: string, error: string | undefined, at: string): void {
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: payload } }, new Date(Date.parse(at) - 120_000)).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, started_at, ended_at) VALUES (?, 'mason', ?, ?, ?, ?)").run(id, to, checkout, at, at);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(at, id, JSON.stringify({ from: "running", to, reason, ...(error === undefined ? {} : { error, stack: `Error: ${error}\n    at …` }) }));
}

const resumeOf = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ kind: "resume", run_id: RUN, repo: "o/r", checkout, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id, ...extra });

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d123-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright");
  const file = agentSettingsPath(dataDir, "mason");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: { github: "write" }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'Hand tickets over', 2, 'live', 'none', 'enabled')").run();
  const dir = join(checkout, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: running\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
  // 714, as the kernel launched it (a coordinator wake's resume, queue 15457), killed mid-turn.
  launched(COORD, resumeOf({ coordinator_wake: 1 }), "failed", "stream_error", SIGKILL, KILLED_AT);
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'tool_decision', 'kernel', ?, ?)").run("2026-12-17T03:09:26.421Z", COORD, JSON.stringify({ tool: "Bash", decision: "allow", reason: "bash_prefix_allowed", command: `bash /lw/18.24.2/scripts/automate-lanes.sh lane-answer ${checkout}-lanes/${RUN}/L21 --deliver-pending --owner-command '/loomwright:automate --resume ${RUN}'` }));
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'mason', 'x', ?)").run(checkout, RUN, COORD, "2026-12-17T00:36:00Z");
  run = openLaneRuns(store)[0] as LaneRunRow;
  store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'lane_states_seen', 'kernel', ?)").run("2026-12-17T03:11:58.118Z", JSON.stringify({ lane_run: run.id, parent_run_id: RUN, run_status: "running", lanes: { L20: "removed", L21: "stalled", L22: "awaiting_merge" }, waves: {} }));
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const doc = (lanes: readonly (readonly [string, string])[]): WakeDoc => ({ run_status: "running", lanes: lanes.map(([lane, state]) => ({ lane, state })), waves: [] });
const LIVE_DOC = doc([["L20", "removed"], ["L21", "stalled"], ["L22", "awaiting_merge"]]);
const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
const deps = (over: Partial<CoordinatorWakeDeps> = {}): CoordinatorWakeDeps => ({ installOf: () => "/lw", getSession, now: () => NOW, killSwitchEngaged: () => false, holderAlive: () => true, ...over });
const queued = (): Record<string, unknown>[] =>
  store
    .prepare<[], string>("SELECT payload_json FROM event_queue WHERE status = 'pending' ORDER BY id")
    .pluck()
    .all()
    .map((p) => (JSON.parse(p) as Record<string, Record<string, unknown>>)[AUTOMATE_RUN_KEY] as Record<string, unknown>);

describe("a coordinator killed mid-turn (the live case)", () => {
  it("reads 714's end as a CLI death, and nothing else as one", () => {
    expect(cliDeathOf(store, COORD)).toEqual({ at: KILLED_AT, error: SIGKILL });
    launched(800, resumeOf(), "failed", "stream_error", "Claude Code returned an error result: API Error: Can't reach the API server", "2026-12-17T04:00:00Z");
    expect(cliDeathOf(store, 800)).toBeUndefined();
    launched(801, resumeOf(), "failed:auth", "auth_failed", "authentication_failed", "2026-12-17T04:01:00Z");
    expect(cliDeathOf(store, 801)).toBeUndefined();
  });

  it("wakes the run once, at the next lane pass, naming the dead session on its resume (before D123: coordinator_failed)", () => {
    const out = applyWake(store, run, LIVE_DOC, deps());
    expect(out).toMatchObject({ woke: true, keys: [recoveryKeyOf(COORD), "state L21 stalled"] });
    const [resume] = queued();
    expect(resume).toMatchObject({ kind: "resume", run_id: RUN, coordinator_wake: run.id, wake_recovery: COORD });
    // Once: the same read again is nothing new, and a resume is queued for the run.
    expect(applyWake(store, run, LIVE_DOC, deps())).toMatchObject({ woke: false });
    expect(queued()).toHaveLength(1);
  });

  it("wakes even when no lane event is new: the death is the event (the answer_pending read of 03:09:40Z)", () => {
    // The lane's own key was woken for before 714 started (queue 15457, `state L21 answer_pending`).
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'coordinator_wake', 'kernel', 710, ?)").run("2026-12-17T03:07:19.504Z", JSON.stringify({ lane_run: run.id, parent_run_id: RUN, keys: ["state L21 answer_pending"], queue_id: 15457 }));
    expect(applyWake(store, run, doc([["L21", "answer_pending"]]), deps())).toMatchObject({ woke: true, keys: [recoveryKeyOf(COORD)] });
  });

  it("keeps every other gate: the kill switch, a live coordinator, a queued resume", () => {
    expect(applyWake(store, run, LIVE_DOC, deps({ killSwitchEngaged: () => true }))).toMatchObject({ woke: false, why: "kill_switch" });
    const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: resumeOf() } }, NOW).id;
    expect(applyWake(store, run, LIVE_DOC, deps())).toMatchObject({ woke: false, why: `joined_queued: ${q}` });
  });

  it("never loops: a coordinator a recovery wake started that dies again wakes nothing; the owner's Continue follows", () => {
    launched(716, resumeOf({ coordinator_wake: run.id, wake_recovery: COORD }), "failed", "stream_error", SIGKILL, "2026-12-17T03:12:00Z");
    expect(recoveryOf(store, run)).toBeUndefined();
    expect(applyWake(store, run, LIVE_DOC, deps())).toMatchObject({ woke: false, why: "coordinator_failed" });
  });

  it("a failure that is not a death stays the owner's (coordinator_failed), as before", () => {
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(KILLED_AT, COORD, JSON.stringify({ from: "running", to: "failed", reason: "stream_error", error: "Claude Code returned an error result: API Error: Can't reach the API server" }));
    expect(applyWake(store, run, LIVE_DOC, deps())).toMatchObject({ woke: false, why: "coordinator_failed" });
  });

  it("holds under D113: a kernel run step of the run not yet seen to end wakes the coordinator itself", () => {
    const marker = { step: "s1", session: COORD, run_id: RUN, checkout: resolvedPath(checkout), command: "bash /lw/scripts/automate-wave.sh wave-build x", cwd: checkout, pid: 91, pgid: 91, leader_started_at: null, output: "/x", exit: "/y", started_at: "2026-12-17T03:08:00Z" };
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'run_step_started', 'kernel', ?, ?)").run("2026-12-17T03:08:00Z", COORD, JSON.stringify(marker));
    expect(recoveryOf(store, run)).toBeUndefined();
    expect(applyWake(store, run, LIVE_DOC, deps())).toMatchObject({ woke: false, why: "coordinator_failed" });
  });

  it("tells the Manager's stop wake that a resume is coming (the 03:09:34Z wake said nothing was)", () => {
    expect(resumeComing(store, checkout, RUN, { killSwitchEngaged: () => false })).toMatch(/^recovery_wake: .*session 714 died mid-turn/);
  });

  it("the launch gives the woken coordinator why, from the kernel's records, in its system prompt", async () => {
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', 'completed', ?)").run(CALLER.id, checkout);
    applyWake(store, run, LIVE_DOC, deps());
    expect(queuedRuns(store)).toHaveLength(1);
    const starts: StartSessionParams[] = [];
    const sessions: EventSessions = {
      async startSession(params) {
        starts.push(params);
        return { id: 900 } as unknown as SessionHandle;
      },
      resumeSession: () => Promise.reject(new Error("unexpected resume")),
      getSession: (id) => (id === CALLER.id ? ({ ...CALLER } as unknown as SessionRow) : undefined),
      runAuthProviderId: "cli-login",
    };
    await new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions }).tick();
    expect(starts).toHaveLength(1);
    const start = starts[0] as StartSessionParams;
    expect(start.prompt).toBe(`/loomwright:automate --resume ${RUN}`);
    const note = recoveryWakeNote(store, COORD, RUN) as string;
    expect(start.policy?.runWakeNote).toBe(note);
    expect(note).toContain(`session before it, 714, of run ${RUN}, died mid-turn at ${KILLED_AT} (${SIGKILL})`);
    expect(note).toContain("L21 stalled");
    expect(note).not.toMatch(/\bL20\b/);
    expect(note).toContain("lane-answer");
    expect(runSystemPrompt(start.policy as NonNullable<StartSessionParams["policy"]>)).toContain("<untrusted-data");
  });

  it("refuses a wake_recovery or wake_continue without a coordinator_wake", async () => {
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', 'completed', ?)").run(CALLER.id, checkout);
    enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: resumeOf({ wake_recovery: COORD }) } });
    enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: resumeOf({ coordinator_wake: run.id, wake_continue: "x" }) } });
    const starts: StartSessionParams[] = [];
    const sessions: EventSessions = {
      async startSession(params) {
        starts.push(params);
        return { id: 900 } as unknown as SessionHandle;
      },
      resumeSession: () => Promise.reject(new Error("unexpected resume")),
      getSession: (id) => (id === CALLER.id ? ({ ...CALLER } as unknown as SessionRow) : undefined),
      runAuthProviderId: "cli-login",
    };
    const loop = new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions });
    await loop.tick();
    await loop.tick();
    expect(starts).toHaveLength(0);
  });
});

describe("the owner's Continue on a stalled lane", () => {
  const cdeps = (state: string, over: Partial<ContinueDeps> = {}): ContinueDeps => ({
    now: () => NOW,
    readLane: async () => ({ state, reason: "process gone after answer toolu_019aYaSkQVbvBNHv5whEip1U written 03:09:27Z, no resumed process — resume once with lane-launch --continue" }),
    requestWake: (r, req) => requestWake(store, r, req),
    queuedLaunch: (runId, co) => queuedLaunchOf(store, runId, co),
    killSwitchEngaged: () => false,
    ...over,
  });

  it("queues one coordinator wake naming the lane, and a second click is the same wake", async () => {
    const first = await continueLane(store, run, "L21", cdeps("stalled"));
    expect(first).toMatchObject({ ok: true, outcome: "queued", lane: "L21" });
    const [resume] = queued();
    expect(resume).toMatchObject({ kind: "resume", run_id: RUN, coordinator_wake: run.id });
    const ev = resume?.wake_continue as number;
    expect(store.prepare<[number], string>("SELECT kind FROM events WHERE id = ?").pluck().get(ev)).toBe(LANE_CONTINUE_EVENT);
    expect(continueWakeNote(store, ev, RUN)).toContain("the owner pressed Continue on lane L21");
    const second = await continueLane(store, run, "L21", cdeps("stalled"));
    expect(second).toEqual({ ok: true, outcome: "already_queued", queue_id: (first as { queue_id: number }).queue_id, lane: "L21" });
    expect(queued()).toHaveLength(1);
    // The automatic wake does not add a second one for the same key.
    expect(applyWake(store, run, LIVE_DOC, deps())).toMatchObject({ woke: false });
    expect(queued()).toHaveLength(1);
  });

  it("refuses a lane that is not stalled, and while a coordinator or a kernel step is live", async () => {
    expect(await continueLane(store, run, "L22", cdeps("running"))).toMatchObject({ ok: false, error: "lane_not_stalled" });
    expect(await continueLane(store, run, "L21", cdeps("stalled", { killSwitchEngaged: () => true }))).toMatchObject({ ok: false, error: "kill_switch" });
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (950, 'mason', 'running', ?)").run(resolvedPath(checkout));
    launched(951, resumeOf(), "running", "x", undefined, "2026-12-17T03:20:00Z");
    expect(await continueLane(store, run, "L21", cdeps("stalled"))).toMatchObject({ ok: false, error: "coordinator_live" });
    expect(queued()).toHaveLength(0);
  });
});
