// D101: a kernel run step that ends well each time, while its woken coordinator changes nothing the kernel can see and
// re-arms it, counts toward D98's ceiling, and a kernel restart does not re-arm a turn whose step still runs.
//
// Live case, run automate-2026-12-09-005520, 2026-12-15 (the owner's studio.db, read only). The owner answered L19's
// LP-SCOPE at 16:49:36Z (`lane_answered`, event 125851), and session 640 armed `automate-lanes.sh lane-wait` (step
// …5b8876). The 17:18:58Z kernel restart re-armed 640's turn (D81, event 125908: one refused `$(uuidgen …)` call) for
// the already-woken `state L20 held_for_load`, which started 643 ($1.38). 643 armed a second lane-wait (…c46c73); it
// exited 0 at 17:28:08Z ("lane-wait: relaunch — admission allows each HELD lane …", event 125998) and woke 645 ($0.52);
// 640's own lane-wait exited 0 the same way at 17:38:33Z (126101) and woke 647. No coordinator ran `lane-launch`;
// each read the run and re-armed lane-wait. D98 saw none of it: each end exited 0, so no chain formed.
// No process runs: each step's exit file and output are written as the wrapper writes them.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { STEP_LOOP_CARD_SOURCE } from "../src/approvals/store.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { COORDINATOR_WAKE_REARMED_EVENT, LANE_STATES_EVENT, recordLaneStates } from "../src/loomwright/coordinator-wake.js";
import type { WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { enqueueEvent } from "../src/loop/index.js";
import { checkRunSteps, sessionWorkFacts } from "../src/sessions/run-steps.js";
import type { RunStepOutcome, RunStepProcs } from "../src/sessions/run-steps.js";
import { RUN_STEP_LOOP_EVENT } from "../src/sessions/step-loop.js";
import { resolvedPath } from "../src/protected-paths.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-09-005520";
const T0 = Date.parse("2026-12-15T16:49:36.220Z");
const at = (minutes: number): Date => new Date(T0 + minutes * 60_000);
const RELAUNCH = "lane-wait: relaunch — admission allows each HELD lane above now: run its lane-launch exactly as named, with --owner-command '<the /automate --resume command the owner typed in this session>' (HELD again keeps it held_for_load; it";
const LANE_WAIT = `bash /lw/18.22.0/scripts/automate-lanes.sh lane-wait .supervisor/automate/${RUN}.md`;

let tmp: string;
let store: Store;
let checkout: string;
let run: LaneRunRow;
let n = 0;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d101-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright");
  const file = agentSettingsPath(dataDir, "lw-manager");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('lw-manager', 'Manager', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  const dir = join(checkout, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: running\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
  // Session 605, the run's linked coordinator, as the kernel launched it.
  const launch = { kind: "resume", run_id: RUN, repo: "vikashruhilgit/loomwright", checkout };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "lw-manager", [AUTOMATE_RUN_KEY]: launch } }, at(-10)).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  session(605, at(-10));
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: 605 }));
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 605, 'lw-manager', 'x', ?)").run(checkout, RUN, at(-10).toISOString());
  run = openLaneRuns(store)[0] as LaneRunRow;
  n = 0;
  alive.clear();
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** A completed coordinator session (each live one had ended by the time its step's end was settled). */
function session(id: number, when: Date): void {
  store.prepare("INSERT OR IGNORE INTO sessions (id, agent, status, cwd, started_at, ended_at) VALUES (?, 'lw-manager', 'completed', ?, ?, ?)").run(id, checkout, when.toISOString(), when.toISOString());
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(when.toISOString(), id, JSON.stringify({ from: "running", to: "completed", reason: "result_success" }));
}

/** The kernel's step marker for session `id`'s command, with its exit status and output already written (the wrapper's files). */
function stepOf(id: number, when: Date, code: number | null, line: string, command = `bash /lw/18.21.0/scripts/automate-wave.sh wave-build ${checkout}/.supervisor/automate/${RUN}.md`): string {
  session(id, when);
  const step = `step-${++n}`;
  const dir = join(tmp, "data", "run-steps", `step-${step}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "output.log"), `${line}\n`);
  if (code !== null) writeFileSync(join(dir, "exit"), `${code}\n`);
  const marker = { step, session: id, run_id: RUN, checkout: resolvedPath(checkout), command, cwd: checkout, pid: 90000 + n, pgid: 90000 + n, leader_started_at: null, output: join(dir, "output.log"), exit: join(dir, "exit"), started_at: when.toISOString() };
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'run_step_started', 'kernel', ?, ?)").run(when.toISOString(), id, JSON.stringify(marker));
  return step;
}

/** Every group is gone: a step is exited (its exit file) or died (none). */
/** Steps whose group still runs (by pgid); every other group is gone. */
const alive = new Set<number>();
const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: (pgid) => alive.has(pgid), killGroup: async () => true };
const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
const check = (when: Date): Promise<RunStepOutcome[]> => checkRunSteps(store, { now: () => when, getSession, killSwitchEngaged: () => false, procs });
/** The queued wake is delivered (the next coordinator starts). */
const deliver = (): void => void store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
const loopCards = () =>
  store
    .prepare<[string], { id: number; status: string; payload_json: string }>("SELECT id, status, payload_json FROM approvals WHERE json_extract(payload_json, '$.source') = ? ORDER BY id")
    .all(STEP_LOOP_CARD_SOURCE)
    .map((c) => ({ ...c, display: store.prepare<[number], string | null>("SELECT json_extract(payload_json, '$.display') FROM events WHERE kind = 'approval_requested' AND json_extract(payload_json, '$.id') = ?").pluck().get(c.id) ?? null }));

/** An event the kernel recorded, as the live store holds it. */
function event(kind: string, when: Date, payload: Record<string, unknown>, sessionId: number | null = null): number {
  return Number(store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, 'kernel', ?, ?)").run(when.toISOString(), kind, sessionId, JSON.stringify(payload)).lastInsertRowid);
}

/** A D81 re-arm and its wake, written in one transaction as `applyWake` writes them. */
function rearm(when: Date, session: number): void {
  event(COORDINATOR_WAKE_REARMED_EVENT, when, { lane_run: run.id, parent_run_id: RUN, session, denials: ["Bash: bash_shell_metacharacter"], keys: ["state L20 held_for_load"], kernel_started_at: when.toISOString() }, session);
  event("coordinator_wake", when, { lane_run: run.id, parent_run_id: RUN, checkout, keys: ["state L20 held_for_load"], queue_id: 14984, joined: false }, session);
}

const doc = (lanes: Record<string, string>): WakeDoc => ({ run_status: "running", lanes: Object.entries(lanes).map(([lane, state]) => ({ lane, state })), waves: [] });
const wakes = (): number => store.prepare<[], number>("SELECT COUNT(*) FROM events WHERE kind = 'coordinator_wake' AND json_extract(payload_json, '$.by') = 'run_step'").pluck().get() ?? 0;

describe("the live shape (16:49Z to 17:38Z): a re-arm and two well-ended lane-waits with nothing moving", () => {
  it("as the events came: the re-arm and 643's end wake, the third no-news wake (640's lane-wait end) is held with one card", async () => {
    // 16:49:36Z the owner's answer (progress); 640 arms its lane-wait.
    event("lane_answered", at(0), { by: "owner", lane_run: run.id, parent_run_id: RUN, lane: "L19" }, 640);
    const s640 = stepOf(640, at(0.1), null, "", LANE_WAIT);
    alive.add(90000 + n);
    // 17:18:58Z the restart's re-arm of 640's turn starts 643, which arms a second lane-wait.
    rearm(at(29.4), 640);
    deliver();
    stepOf(643, at(30.4), 0, RELAUNCH, LANE_WAIT);
    const out: RunStepOutcome[] = [];
    out.push(...(await check(at(38.5))));
    deliver();
    // 17:38:33Z 640's own lane-wait exits 0 the same way.
    writeFileSync(join(tmp, "data", "run-steps", `step-${s640}`, "output.log"), `${RELAUNCH}\n`);
    writeFileSync(join(tmp, "data", "run-steps", `step-${s640}`, "exit"), "0\n");
    alive.clear();
    out.push(...(await check(at(49))));
    expect(out.map((o) => o.settled)).toEqual(["woke", "looped"]);
    expect(out[1]?.why).toBe("step_loop: automate-lanes.sh lane-wait woke 3 coordinators in a row with nothing moving");
    expect(wakes()).toBe(1);
    expect(queuedRuns(store)).toHaveLength(0);
    const cards = loopCards();
    expect(cards).toHaveLength(1);
    const card = cards[0] as (typeof cards)[number];
    expect(card.status).toBe("pending");
    expect(JSON.parse(card.payload_json)).toMatchObject({ source: STEP_LOOP_CARD_SOURCE, chain: "no_progress", kind: "automate-lanes.sh lane-wait", repeats: 2 });
    expect(card.display).toContain("re-armed the same step with no lane or wave changing state");
    expect(card.display).toMatch(/1\. After a kernel restart, the kernel woke the coordinator again .*session 640's turn/);
    expect(card.display).toMatch(/2\. Session 643's step exited 0 .*lane-wait: relaunch/);
    expect(card.display).toMatch(/3\. Session 640's step exited 0 .*lane-wait: relaunch/);
    // Studio's own words give the owner no command; the numbered lines are the step's report to its coordinator.
    expect((card.display ?? "").split("\n").filter((l) => !/^\d\. /.test(l)).join("\n")).not.toMatch(/\/automate --resume|loomwright:automate|lane-launch/);
    expect(card.display).toContain("which no coordinator acted on");
    expect(store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ?").pluck().get(RUN_STEP_LOOP_EVENT)).toContain('"chain":"no_progress"');
    expect(sessionWorkFacts(store, 640, procs).join("\n")).toContain("each woken coordinator re-arming it");
  });
});

describe("what counts", () => {
  /** Session `id`'s lane-wait exits 0 and its end is settled; the woken coordinator is delivered. */
  async function wellEnd(id: number, minute: number): Promise<RunStepOutcome[]> {
    stepOf(id, at(minute), 0, RELAUNCH, LANE_WAIT);
    const out = await check(at(minute + 0.5));
    deliver();
    return out;
  }

  it("three well-ended lane-waits in a row with nothing moving: woke, woke, looped; a fourth asks nothing more", async () => {
    const out = [...(await wellEnd(643, 1)), ...(await wellEnd(645, 3)), ...(await wellEnd(647, 5)), ...(await wellEnd(649, 7))];
    expect(out.map((o) => o.settled)).toEqual(["woke", "woke", "looped", "looped"]);
    expect(loopCards()).toHaveLength(1);
  });

  it("a healthy run: a lane changes state between ends (the lane watch's record), so nothing loops", async () => {
    recordLaneStates(store, run, doc({ L1: "running", L2: "running" }), at(0));
    const out: RunStepOutcome[] = [];
    out.push(...(await wellEnd(643, 1)));
    recordLaneStates(store, run, doc({ L1: "awaiting_merge", L2: "running" }), at(2));
    out.push(...(await wellEnd(645, 3)));
    recordLaneStates(store, run, doc({ L1: "awaiting_merge", L2: "awaiting_merge" }), at(4));
    out.push(...(await wellEnd(647, 5)));
    expect(out.map((o) => o.settled)).toEqual(["woke", "woke", "woke"]);
    expect(loopCards()).toHaveLength(0);
  });

  it("the lane watch records a state change once: the same read again records nothing", () => {
    expect(recordLaneStates(store, run, doc({ L20: "held_for_load" }), at(0))).toBe(true);
    expect(recordLaneStates(store, run, doc({ L20: "held_for_load" }), at(1))).toBe(false);
    expect(recordLaneStates(store, run, doc({ L20: "running" }), at(2))).toBe(true);
    expect(store.prepare<[string], number>("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(LANE_STATES_EVENT)).toBe(2);
  });

  it("an owner event between ends breaks the chain; a lane-states change withdraws a pending card", async () => {
    await wellEnd(643, 1);
    await wellEnd(645, 3);
    event("run_reply_sent", at(4), { run_id: RUN, checkout, queue_id: 998, chars: 10, by: "owner" });
    expect((await wellEnd(647, 5)).map((o) => o.settled)).toEqual(["woke"]);
    await wellEnd(649, 7);
    expect((await wellEnd(651, 9)).map((o) => o.settled)).toEqual(["looped"]);
    expect(loopCards()[0]?.status).toBe("pending");
    // Another well end does not withdraw it (the chain goes on); a lane moving does.
    await wellEnd(653, 11);
    expect(loopCards()[0]?.status).toBe("pending");
    recordLaneStates(store, run, doc({ L20: "running" }), at(12));
    await check(at(12.5));
    expect(loopCards()[0]?.status).toBe("denied");
    expect(store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'run_step_loop_settled'").pluck().get()).toContain('"outcome":"withdrawn"');
  });

  it("a D98 chain is unchanged: a lane-states change does not break failures, and a well end between them does", async () => {
    const fail = async (id: number, minute: number): Promise<RunStepOutcome[]> => {
      stepOf(id, at(minute), 1, "wave-build: refused");
      const out = await check(at(minute + 0.5));
      deliver();
      return out;
    };
    await fail(607, 1);
    recordLaneStates(store, run, doc({ L17: "awaiting_merge" }), at(2));
    await fail(609, 3);
    expect((await fail(611, 5)).map((o) => o.settled)).toEqual(["looped"]);
    const cards = loopCards();
    expect(JSON.parse((cards[0] as { payload_json: string }).payload_json)).toMatchObject({ chain: "failed" });
  });

  it("well ends and failures of one step do not chain together", async () => {
    stepOf(643, at(1), 1, "lane-wait: unknown flag", LANE_WAIT);
    await check(at(1.5));
    deliver();
    await wellEnd(645, 3);
    expect((await wellEnd(647, 5)).map((o) => o.settled)).toEqual(["woke"]);
  });
});
