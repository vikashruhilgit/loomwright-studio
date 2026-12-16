// D108: while a D98/D101 step-loop card of a run holds it, no kernel timer or re-delivery wakes its coordinator: D87's
// lane watchdog takes no step (no wake, no card of its own), another step's end settles held, the run stall net asks
// nothing, and a D81 re-arm waits. Only the owner's decision on the card (or news that breaks the chain) moves it.
//
// Live case, run automate-2026-12-09-005520, 2026-12-16 (the owner's studio.db, read only). At 04:09:44Z the kernel
// raised step-loop card #203 ("automate-lanes.sh lane-wait woke 3 coordinators in a row with nothing moving, so the
// kernel stopped waking its coordinator", event 126987). At 04:15:32Z, with #203 pending, the watchdog took its `wake`
// step for L20's wait ("nothing acted on L20 (held_for_load) for 20 min", event 127003), and `coordinator_wake` 127002
// (`by: watchdog`, keys `state L20 held_for_load`) started coordinator 657, which armed lane-wait again and changed
// nothing. D98 reads a watchdog wake as a timer, not news, so the chain stood, and each watchdog period would spend
// another no-op coordinator until L20 could start. No process, Loomwright script or model runs here.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { STEP_LOOP_CARD_SOURCE } from "../src/approvals/store.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { applyWake, COORDINATOR_WAKE_REARMED_EVENT, LANE_STATES_EVENT, recordLaneStates } from "../src/loomwright/coordinator-wake.js";
import type { WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { enqueueEvent } from "../src/loop/index.js";
import { checkRunSteps, sessionWorkFacts } from "../src/sessions/run-steps.js";
import type { RunStepOutcome, RunStepProcs } from "../src/sessions/run-steps.js";
import { STEP_LOOP_BLOCK, settleStepLoopCards, stepLoopHold } from "../src/sessions/step-loop.js";
import { watchLanes } from "../src/loomwright/lane-watchdog.js";
import { stallBlock } from "../src/loomwright/run-stall.js";
import { decideApproval, LANE_WATCHDOG_CARD_SOURCE, requestApproval, RUN_LOGIN_CARD_SOURCE, RUN_STALL_CARD_SOURCE } from "../src/approvals/store.js";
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
  tmp = mkdtempSync(join(tmpdir(), "studio-d108-"));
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

const LANES = { L20: "held_for_load" };
const watch = (when: Date) => watchLanes(store, run, doc(LANES), { getSession, killSwitchEngaged: () => false, now: () => when });
const queued = (): number => store.prepare<[], number>("SELECT COUNT(*) FROM event_queue WHERE status = 'pending'").pluck().get() ?? 0;
const watchdogWakes = (): number => store.prepare<[], number>("SELECT COUNT(*) FROM events WHERE kind = 'coordinator_wake' AND json_extract(payload_json, '$.by') = 'watchdog'").pluck().get() ?? 0;
const cardCount = (): number => store.prepare<[], number>("SELECT COUNT(*) FROM approvals").pluck().get() ?? 0;

/** Session `id`'s lane-wait exits 0 and its end is settled; the woken coordinator is delivered. */
async function wellEnd(id: number, minute: number): Promise<RunStepOutcome[]> {
  stepOf(id, at(minute), 0, RELAUNCH, LANE_WAIT);
  const out = await check(at(minute + 0.5));
  deliver();
  return out;
}

/**
 * The live shape up to 04:09:44Z: L20's wait opened by the watchdog's pass, then three well-ended lane-waits with
 * nothing moving (woke, woke, looped): one pending step-loop card, and the last coordinator ended. Answers the card id.
 */
async function looped(): Promise<number> {
  expect(watch(at(0))).toEqual([]);
  const out = [...(await wellEnd(643, 1)), ...(await wellEnd(645, 3)), ...(await wellEnd(647, 5))];
  expect(out.map((o) => o.settled)).toEqual(["woke", "woke", "looped"]);
  const card = loopCards()[0];
  expect(card?.status).toBe("pending");
  return card?.id as number;
}

describe("the live sequence (04:09:44Z card #203, 04:15:32Z the watchdog's wake that started 657)", () => {
  it("the watchdog wakes nothing past the pending card, and raises no card of its own", async () => {
    const card = await looped();
    expect(stepLoopHold(store, run)).toBe(card);
    // 04:15:32Z was 20 min past the wait's last activity; before D108 the watchdog woke here. Every later period too.
    for (const minute of [26, 46, 90, 600]) expect(watch(at(minute))).toEqual([]);
    expect(watchdogWakes()).toBe(0);
    expect(queued()).toBe(0);
    expect(cardCount()).toBe(1);
  });

  it("control: the same wait with no step-loop card is woken once its period passes (D87 unchanged)", async () => {
    expect(watch(at(0))).toEqual([]);
    session(643, at(1));
    expect(watch(at(21.5))).toEqual([expect.objectContaining({ key: "state L20 held_for_load", step: "wake" })]);
    expect(watchdogWakes()).toBe(1);
  });

  it("the owner's no (Leave it) keeps the hold: no watchdog wake, no watchdog card, no stall card", async () => {
    const card = await looped();
    decideApproval(store, { id: card, decision: "deny", by: "owner" }, at(10));
    expect(settleStepLoopCards(store, at(10))).toEqual([{ approval_id: card, outcome: "left" }]);
    expect(stepLoopHold(store, run)).toBe(card);
    for (const minute of [31, 60, 600]) expect(watch(at(minute))).toEqual([]);
    expect(stallBlock(store, run, doc({}), { getSession, killSwitchEngaged: () => false })).toBe(STEP_LOOP_BLOCK);
    expect(watchdogWakes()).toBe(0);
    expect(cardCount()).toBe(1);
  });

  it("the owner's yes queues the one resume; the hold is gone, so the watchdog's ladder runs again for the next stuck period", async () => {
    const card = await looped();
    decideApproval(store, { id: card, decision: "once", by: "owner" }, at(10));
    expect(settleStepLoopCards(store, at(10))).toEqual([{ approval_id: card, outcome: "woke" }]);
    expect(queued()).toBe(1);
    expect(stepLoopHold(store, run)).toBeUndefined();
    deliver();
    session(651, at(12));
    expect(watch(at(33))).toEqual([expect.objectContaining({ step: "wake" })]);
  });

  it("news breaks the chain: a lane moving withdraws the card, and the hold with it", async () => {
    await looped();
    recordLaneStates(store, run, doc({ L20: "held_for_load", L21: "running" }), at(7));
    await check(at(8));
    expect(loopCards()[0]?.status).toBe("denied");
    expect(stepLoopHold(store, run)).toBeUndefined();
    expect(watch(at(30))).toEqual([expect.objectContaining({ step: "wake" })]);
  });

  it("another step's end while the card holds settles held under it, and wakes nothing", async () => {
    const card = await looped();
    stepOf(649, at(8), 1, "wave-build: refused");
    expect(await check(at(8.5))).toEqual([expect.objectContaining({ settled: "held", why: STEP_LOOP_BLOCK })]);
    expect(queued()).toBe(0);
    expect(store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'run_step_settled' ORDER BY id DESC LIMIT 1").pluck().get()).toContain(`"approval_id":${card}`);
  });

  it("the same chain's next end is still the loop's (looped, joined to the pending card), not the hold's", async () => {
    const card = await looped();
    expect((await wellEnd(649, 7)).map((o) => [o.settled, o.why])).toEqual([["looped", "step_loop: automate-lanes.sh lane-wait woke 4 coordinators in a row with nothing moving"]]);
    expect(cardCount()).toBe(1);
    expect(stepLoopHold(store, run)).toBe(card);
  });
});

// D109, live 2026-12-16 07:05:28Z: with #203 denied by the owner (the hold), the owner said no to watchdog card #204, an
// older kernel's card still pending (event 127328). The hold read that no as progress, so 25 s later a D81 re-arm woke
// coordinator 659 for a paid no-op (127330, 127332). The owner's no on any kernel card queues nothing: it holds.
describe("D109: the owner's no on another kernel card of the run keeps the hold", () => {
  /** A kernel card of the run, raised before the hold's owner's no (as #204 was), with no session waiting on it. */
  const kernelCard = (source: string, when: Date): number =>
    requestApproval(store, { agent: "lw-manager", sessionId: null, action: `${source} card`, payload: { source, lane_run: run.id, parent_run_id: RUN, run_id: RUN, checkout, lane: "L20", key: "state L20 held_for_load" }, source: "tool", notify: false }, when).id;
  /**
   * The live re-arm's premise (D81): L20's key already woken for, and each coordinator of the run refused a call by the
   * kernel's policy before the running kernel started (at(9)). Written before the loop, so it is no news to its chain.
   */
  const spent = (): void => {
    event("coordinator_wake", at(-1), { lane_run: run.id, parent_run_id: RUN, checkout, keys: ["state L20 held_for_load"], queue_id: 15000, joined: false }, 605);
  };
  const refused = (): void => {
    for (const id of [605, 643, 645, 647]) event("tool_decision", at(5.5), { tool: "Bash", decision: "deny", reason: "bash_shell_metacharacter" }, id);
  };
  const pass = () => applyWake(store, run, doc(LANES), { getSession, killSwitchEngaged: () => false, now: () => at(20.5), kernelStartedAt: at(9) });
  const rearms = (): number => store.prepare<[string], number>("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(COORDINATOR_WAKE_REARMED_EVENT) ?? 0;

  for (const source of [LANE_WATCHDOG_CARD_SOURCE, RUN_STALL_CARD_SOURCE, RUN_LOGIN_CARD_SOURCE]) {
    it(`the owner's no on a ${source} card: the hold stands, the watchdog and stall net do nothing, no re-arm wakes`, async () => {
      spent();
      const loop = await looped();
      refused();
      const other = kernelCard(source, at(6));
      decideApproval(store, { id: loop, decision: "deny", by: "owner" }, at(10));
      settleStepLoopCards(store, at(10));
      decideApproval(store, { id: other, decision: "deny", by: "owner" }, at(20));
      expect(stepLoopHold(store, run)).toBe(loop);
      expect(watch(at(41))).toEqual([]);
      expect(stallBlock(store, run, doc({}), { getSession, killSwitchEngaged: () => false })).toBe(STEP_LOOP_BLOCK);
      expect(pass()).toEqual({ lane_run: run.id, woke: false, why: "nothing_new", keys: [] });
      expect(rearms()).toBe(0);
      expect(queued()).toBe(0);
    });
  }

  it("control: the owner's yes on the same watchdog card is progress, so the hold lifts and D81 re-arms as live", async () => {
    spent();
    const loop = await looped();
    refused();
    const other = kernelCard(LANE_WATCHDOG_CARD_SOURCE, at(6));
    decideApproval(store, { id: loop, decision: "deny", by: "owner" }, at(10));
    settleStepLoopCards(store, at(10));
    decideApproval(store, { id: other, decision: "once", by: "owner" }, at(20));
    expect(stepLoopHold(store, run)).toBeUndefined();
    expect(pass()).toMatchObject({ lane_run: run.id, woke: true, keys: ["state L20 held_for_load"] });
    expect(rearms()).toBe(1);
  });
});
