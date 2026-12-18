// D103: a run's kernel-held cards withdraw themselves once their premise is gone.
//
// Live case, run automate-2026-12-09-005520, 2026-12-16 (the owner's studio.db, read only). Coordinator 651 failed on the
// expired run login at 02:21:39Z. At 02:41:51Z D87's watchdog raised #200 for L20 ("waited 20 min in held_for_load with
// no card and no wake coming (no wake: coordinator_failed:auth)"), and at 02:41:52Z D101 raised step-loop card #201 (a
// `no_progress` chain of three lane-wait ends). D102's run-login card #202 came at 03:04:48Z. The owner approved #202 at
// 03:15:13Z (event 126699), and the kernel queued a wake `by: "run_login_card"` (event 126701), which started 653. #200
// and #201 stayed pending: the watchdog withdrew its card only when the lane's wait ended, and D98's progress list had no
// run-login card. No process runs.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { decideApproval, LANE_QUESTION_CARD_SOURCE, LANE_WATCHDOG_CARD_SOURCE, requestApproval, RUN_LOGIN_CARD_SOURCE, RUN_STALL_CARD_SOURCE, STEP_LOOP_CARD_SOURCE } from "../src/approvals/store.js";
import { LANE_WATCHDOG_SETTLED_EVENT, watchLanes, writeLaneWatchdog } from "../src/loomwright/lane-watchdog.js";
import { RUN_STALL_SETTLED_EVENT } from "../src/loomwright/run-stall.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { enqueueEvent } from "../src/loop/index.js";
import { checkRunSteps } from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import { RUN_LOGIN_WAKE_BY } from "../src/sessions/run-login.js";
import { KERNEL_CARD_SOURCES, KERNEL_CARD_WAKE_BYS, RECHECKED_SOURCES, WAKE_CAME_OUTCOME } from "../src/sessions/kernel-cards.js";
import { progressBetween, recheckRunCards, RUN_STEP_LOOP_SETTLED_EVENT, STEP_LOOP_CARD_WAKE_BY } from "../src/sessions/step-loop.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-09-005520";
const T0 = Date.parse("2026-12-16T02:21:04.541Z");
const at = (seconds: number): Date => new Date(T0 + seconds * 1000);
const AUTH_ERROR = "Failed to authenticate: OAuth session expired and could not be refreshed";

let tmp: string;
let store: Store;
let checkout: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d103-"));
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
  for (const id of [645, 647, 649]) launched(id, at(-3600 + id), "completed");
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 649, 'lw-manager', 'x', ?)").run(checkout, RUN, at(-600).toISOString());
  writeLaneWatchdog(store, { after_minutes: 20, action: "wake_or_card" }, at(-600));
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const laneRun = (): LaneRunRow => openLaneRuns(store)[0] as LaneRunRow;

/** A run session the kernel launched (a resume of the run) on `cli-login`, ended with `status`. */
function launched(id: number, when: Date, status: string, text?: string): void {
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "lw-manager", [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, repo: "vikashruhilgit/loomwright", checkout } } }, when).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, started_at, ended_at, auth_provider, auth_account) VALUES (?, 'lw-manager', ?, ?, ?, ?, 'cli-login', 'CLI login on this Mac')").run(id, status, checkout, when.toISOString(), when.toISOString());
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  const reason = status === "failed:auth" ? { reason: "auth_failed", provider: "cli-login", error: "authentication_failed", attempt: 1 } : { reason: "result_success" };
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(when.toISOString(), id, JSON.stringify({ from: "running", to: status, ...reason }));
  if (text !== undefined) store.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (?, 2, 'assistant_text', ?)").run(id, JSON.stringify({ text }));
}

const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: () => false, killGroup: async () => true };
const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
const check = (when: Date) => checkRunSteps(store, { now: () => when, getSession, killSwitchEngaged: () => false, procs });
const doc = { run_status: "running", lanes: [{ lane: "L20", state: "held_for_load" }], waves: [] };
const watch = (when: Date) => watchLanes(store, laneRun(), doc, { getSession, killSwitchEngaged: () => false, now: () => when });
const card = (id: number) => store.prepare<[number], { status: string; decided_by: string | null }>("SELECT status, decided_by FROM approvals WHERE id = ?").get(id);
const settled = (kind: string, id: number) =>
  store
    .prepare<[string, number], string>("SELECT payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ? ORDER BY id")
    .pluck()
    .all(kind, id)
    .map((p) => JSON.parse(p) as Record<string, unknown>);
const withdrawnQuestion = (id: number) => store.prepare<[number], string | null>("SELECT json_extract(payload_json, '$.withdrawn_question') FROM events WHERE kind = 'approval_decided' AND json_extract(payload_json, '$.id') = ? ORDER BY id DESC LIMIT 1").pluck().get(id);
const lastEventId = (): number => store.prepare<[], number>("SELECT MAX(id) FROM events").pluck().get() ?? 0;

/** A kernel card as the module raises it (a null requesting session, its source), at `when`. */
function kernelCard(source: string, when: Date, extra: Record<string, unknown> = {}): number {
  return requestApproval(store, { agent: "lw-manager", sessionId: null, action: `${source} card`, payload: { source, lane_run: laneRun().id, parent_run_id: RUN, checkout, ...extra }, source: "tool", notify: false }, when).id;
}

/** #201's shape: D101's `no_progress` chain of lane-wait ends. */
const stepLoopCard = (when: Date): number => kernelCard(STEP_LOOP_CARD_SOURCE, when, { kind: "automate-lanes.sh lane-wait", chain: "no_progress", first_step: "s1", last_step: "s3", repeats: 2, steps: [] });

/** A coordinator wake of the run, as `queueCoordinatorWake` records it. */
function wake(when: Date, extra: Record<string, unknown>): void {
  store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'coordinator_wake', 'kernel', ?)").run(when.toISOString(), JSON.stringify({ lane_run: laneRun().id, parent_run_id: RUN, checkout, keys: [], queue_id: 1, joined: false, ...extra }));
}

describe("the live shape: the owner's Retry on #202 withdraws #200 and #201", () => {
  it("#200 (watchdog) and #201 (step loop) are withdrawn in the pass that queues the run-login retry's wake", async () => {
    // 651 failed on the login; no run-login card yet (D102 was not installed live). L20 held_for_load, nothing coming.
    launched(651, at(35), "failed:auth", AUTH_ERROR);
    store.prepare("UPDATE lane_runs SET coordinator_session = 651").run();
    expect(watch(at(40))).toEqual([]);
    const steps = watch(at(40 + 21 * 60));
    expect(steps.map((s) => [s.step, s.why])).toEqual([["card", "no card and no wake for L20 (held_for_load) for 21 min; no wake: coordinator_failed:auth"]]);
    const c200 = steps[0]?.approval_id as number;
    const c201 = stepLoopCard(at(40 + 21 * 60 + 1));
    // The run-login card (#202), then the owner's Retry.
    await check(at(43 * 60));
    const c202 = store.prepare<[string], number>("SELECT id FROM approvals WHERE json_extract(payload_json, '$.source') = ?").pluck().get(RUN_LOGIN_CARD_SOURCE) as number;
    expect([card(c200)?.status, card(c201)?.status, card(c202)?.status]).toEqual(["pending", "pending", "pending"]);
    decideApproval(store, { id: c202, decision: "once", by: "owner" }, at(54 * 60 + 9));
    const out = await check(at(54 * 60 + 18));
    expect(out).toEqual([]);
    expect(store.prepare<[], string>("SELECT json_extract(payload_json, '$.by') FROM events WHERE kind = 'coordinator_wake'").pluck().all()).toEqual([RUN_LOGIN_WAKE_BY]);
    expect(card(c200)).toEqual({ status: "denied", decided_by: "kernel" });
    expect(card(c201)).toEqual({ status: "denied", decided_by: "kernel" });
    expect(settled(LANE_WATCHDOG_SETTLED_EVENT, c200)).toEqual([expect.objectContaining({ outcome: WAKE_CAME_OUTCOME, decided_by: "kernel", why: expect.stringMatching(/^coordinator_wake: event \d+ \(run_login_card\)$/) })]);
    expect(withdrawnQuestion(c200)).toMatch(/^lane_watchdog_moot: coordinator_wake: event \d+ \(run_login_card\)$/);
    expect(settled(RUN_STEP_LOOP_SETTLED_EVENT, c201)).toEqual([expect.objectContaining({ outcome: "withdrawn", why: expect.stringMatching(new RegExp(`^owner_decision: event \\d+ \\(#${c202} run-login, once\\)$`)) })]);
    expect(withdrawnQuestion(c201)).toMatch(/^step_loop_broken: owner_decision: /);
    // The run-login card itself is the owner's decision, untouched; a second pass withdraws nothing more.
    expect(card(c202)).toEqual({ status: "approved", decided_by: "owner" });
    await check(at(55 * 60));
    expect(settled(LANE_WATCHDOG_SETTLED_EVENT, c200)).toHaveLength(1);
    expect(settled(RUN_STEP_LOOP_SETTLED_EVENT, c201)).toHaveLength(1);
  });

  it("after the woken coordinator ends with L20 still held, the watchdog wakes once more, and (D149) asks no second card", async () => {
    launched(651, at(35), "failed:auth", AUTH_ERROR);
    store.prepare("UPDATE lane_runs SET coordinator_session = 651").run();
    watch(at(40));
    const c200 = watch(at(40 + 21 * 60))[0]?.approval_id as number;
    wake(at(30 * 60), { by: "watchdog_card" });
    recheckRunCards(store, at(30 * 60 + 1));
    expect(card(c200)?.status).toBe("denied");
    // 653 ran and ended; nothing is coming, and L20 still waits.
    launched(653, at(31 * 60), "completed");
    store.prepare("UPDATE lane_runs SET coordinator_session = 653").run();
    expect(watch(at(40 * 60))).toEqual([]);
    // 653 completed, so a wake is allowed now: the ladder's first step (never taken for this wait).
    expect(watch(at(52 * 60)).map((s) => s.step)).toEqual(["wake"]);
    store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    launched(655, at(53 * 60), "completed");
    store.prepare("UPDATE lane_runs SET coordinator_session = 655").run();
    // D149: #200 was settled by a wake that came, and two wakes since left L20 in the same state: no second card.
    expect(watch(at(75 * 60))).toEqual([]);
    expect(watch(at(300 * 60))).toEqual([]);
  });
});

describe("D98 progress: the owner's yes on any kernel card of the run (D109: never a no)", () => {
  it("a run-login card's yes and its wake are progress; a kernel withdrawal, a card of another run and the owner's no are not", () => {
    const from = lastEventId();
    const login = kernelCard(RUN_LOGIN_CARD_SOURCE, at(10), { lane_run: laneRun().id, run_id: RUN });
    const mark = lastEventId();
    decideApproval(store, { id: login, decision: "once", by: "owner" }, at(11));
    expect(progressBetween(store, laneRun(), mark, lastEventId() + 1)).toBe(`owner_decision: event ${lastEventId()} (#${login} run-login, once)`);

    const w = lastEventId();
    wake(at(12), { by: RUN_LOGIN_WAKE_BY, approval_id: login });
    expect(progressBetween(store, laneRun(), w, lastEventId() + 1)).toBe(`owner_yes: event ${lastEventId()} (run_login_card)`);

    // D109: the owner's no (Leave it) on a watchdog card queues nothing: not progress (live: #204, 2026-12-16 07:05Z).
    const dog = kernelCard(LANE_WATCHDOG_CARD_SOURCE, at(13), { lane: "L20", key: "state L20 held_for_load", wait: 1 });
    const d = lastEventId();
    decideApproval(store, { id: dog, decision: "deny", by: "owner" }, at(14));
    expect(progressBetween(store, laneRun(), d, lastEventId() + 1)).toBeUndefined();

    // Not progress: a step-loop card's no (D98's "leave it"), the kernel's own withdrawal, a card of another run, a
    // Loomwright lane question.
    const loop = stepLoopCard(at(15));
    const other = requestApproval(store, { agent: "lw-manager", sessionId: null, action: "other run", payload: { source: RUN_STALL_CARD_SOURCE, lane_run: 99, parent_run_id: "automate-other" }, source: "tool", notify: false }, at(16)).id;
    const question = requestApproval(store, { agent: "lw-manager", sessionId: null, action: "Lane L20 asks", payload: { source: LANE_QUESTION_CARD_SOURCE, lane_run: laneRun().id, lane: "L20" }, source: "tool", notify: false }, at(17)).id;
    const s = lastEventId();
    decideApproval(store, { id: loop, decision: "deny", by: "owner" }, at(18));
    decideApproval(store, { id: other, decision: "once", by: "owner" }, at(19));
    decideApproval(store, { id: question, decision: "once", by: "owner" }, at(20));
    store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'approval_decided', 'kernel', ?)").run(at(21).toISOString(), JSON.stringify({ id: dog, decision: "deny", by: "kernel", withdrawn_question: "x" }));
    expect(progressBetween(store, laneRun(), s, lastEventId() + 1)).toBeUndefined();
    expect(from).toBeGreaterThanOrEqual(0);
  });

  it("D109: the owner's no on each kernel card source is not progress; the owner's yes on each is", () => {
    for (const source of [LANE_WATCHDOG_CARD_SOURCE, RUN_STALL_CARD_SOURCE, STEP_LOOP_CARD_SOURCE, RUN_LOGIN_CARD_SOURCE]) {
      const no = kernelCard(source, at(30), { run_id: RUN });
      const n = lastEventId();
      decideApproval(store, { id: no, decision: "deny", by: "owner" }, at(31));
      expect(progressBetween(store, laneRun(), n, lastEventId() + 1), `${source} no`).toBeUndefined();
      const yes = kernelCard(source, at(32), { run_id: RUN });
      const y = lastEventId();
      decideApproval(store, { id: yes, decision: "once", by: "owner" }, at(33));
      expect(progressBetween(store, laneRun(), y, lastEventId() + 1), `${source} yes`).toBe(`owner_decision: event ${lastEventId()} (#${yes} ${source}, once)`);
    }
  });
});

describe("the shared re-check: each kernel card by its own rule", () => {
  it("a watchdog or stall card is withdrawn by a wake queued after it, never by one before it", () => {
    wake(at(1), { keys: ["state L20 held_for_load"] });
    const dog = kernelCard(LANE_WATCHDOG_CARD_SOURCE, at(2), { lane: "L20", key: "state L20 held_for_load", wait: 1 });
    const stall = kernelCard(RUN_STALL_CARD_SOURCE, at(3), { stall: 1 });
    expect(recheckRunCards(store, at(4))).toEqual([]);
    wake(at(5), { by: "watchdog", wait: 1 });
    const out = recheckRunCards(store, at(6));
    expect(out.map((o) => [o.approval_id, o.source, o.outcome])).toEqual([
      [dog, LANE_WATCHDOG_CARD_SOURCE, WAKE_CAME_OUTCOME],
      [stall, RUN_STALL_CARD_SOURCE, WAKE_CAME_OUTCOME],
    ]);
    expect(settled(RUN_STALL_SETTLED_EVENT, stall)).toEqual([expect.objectContaining({ outcome: WAKE_CAME_OUTCOME })]);
    expect(withdrawnQuestion(stall)).toMatch(/^run_stall_moot: coordinator_wake: event \d+ \(watchdog\)$/);
  });

  it("a run session of the run that started after the card withdraws it (the owner's Resume, Loomwright's resumer)", () => {
    const dog = kernelCard(LANE_WATCHDOG_CARD_SOURCE, at(2), { lane: "L20", key: "state L20 held_for_load", wait: 1 });
    expect(recheckRunCards(store, at(3))).toEqual([]);
    launched(660, at(4), "running");
    expect(recheckRunCards(store, at(5)).map((o) => [o.approval_id, o.why])).toEqual([[dog, "run_session_started: session 660"]]);
  });

  it("never withdraws a run-login card, a Loomwright question or a coordinator's card on a wake", () => {
    const login = kernelCard(RUN_LOGIN_CARD_SOURCE, at(1), { run_id: RUN });
    const question = requestApproval(store, { agent: "lw-manager", sessionId: null, action: "Lane L20 asks", payload: { source: LANE_QUESTION_CARD_SOURCE, lane_run: laneRun().id, lane: "L20" }, source: "tool", notify: false }, at(2)).id;
    const coordinator = requestApproval(store, { agent: "lw-manager", sessionId: 649, action: "Question: LP-SCOPE", payload: { source: LANE_WATCHDOG_CARD_SOURCE, lane_run: laneRun().id }, source: "tool", notify: false }, at(3)).id;
    wake(at(4), { by: "watchdog" });
    expect(recheckRunCards(store, at(5))).toEqual([]);
    expect([card(login)?.status, card(question)?.status, card(coordinator)?.status]).toEqual(["pending", "pending", "pending"]);
  });

  it("a step-loop card stands while its chain does: a wake that is no progress (the watchdog's own) leaves it", () => {
    const loop = stepLoopCard(at(1));
    wake(at(2), { by: "watchdog", wait: 1 });
    expect(recheckRunCards(store, at(3))).toEqual([]);
    wake(at(4), { by: STEP_LOOP_CARD_WAKE_BY });
    expect(recheckRunCards(store, at(5)).map((o) => [o.approval_id, o.outcome])).toEqual([[loop, "withdrawn"]]);
  });

  it("a closed run's cards are withdrawn", () => {
    const dog = kernelCard(LANE_WATCHDOG_CARD_SOURCE, at(1), { lane: "L20", key: "k", wait: 1 });
    store.prepare("UPDATE lane_runs SET settled_at = ?").run(at(2).toISOString());
    expect(recheckRunCards(store, at(3)).map((o) => [o.approval_id, o.why])).toEqual([[dog, "run_closed"]]);
  });
});

describe("pins", () => {
  it("the wake `by`s and sources are each module's own", () => {
    expect(KERNEL_CARD_WAKE_BYS).toEqual(["watchdog_card", "run_stall_card", STEP_LOOP_CARD_WAKE_BY, RUN_LOGIN_WAKE_BY]);
    expect(KERNEL_CARD_SOURCES).toEqual([LANE_WATCHDOG_CARD_SOURCE, RUN_STALL_CARD_SOURCE, STEP_LOOP_CARD_SOURCE, RUN_LOGIN_CARD_SOURCE]);
    expect(RECHECKED_SOURCES).toEqual([LANE_WATCHDOG_CARD_SOURCE, RUN_STALL_CARD_SOURCE, STEP_LOOP_CARD_SOURCE]);
    expect([LANE_WATCHDOG_SETTLED_EVENT, RUN_STALL_SETTLED_EVENT, RUN_STEP_LOOP_SETTLED_EVENT]).toEqual(["lane_watchdog_settled", "run_stall_settled", "run_step_loop_settled"]);
  });
});
