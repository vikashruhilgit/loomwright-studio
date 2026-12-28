// D102: a run session that fails `failed:auth` on the `cli-login` run provider raises one owner card, holds later wakes
// on that login, and retries the stalled run on the owner's yes.
//
// Live case, run automate-2026-12-09-005520, 2026-12-16 (the owner's studio.db, read only): step …bf0615's `lane-wait`
// ended and woke coordinator 651 on `cli-login`; 651 failed at once ("Failed to authenticate: OAuth session expired and
// could not be refreshed", event 126567); step …aaf35c's end then settled `told_owner` with notification 420 ("Run step
// ended: automate-lanes.sh lane-wait", the cause last: "coordinator_failed:auth", event 126587), and nothing retried.
// No process runs: each step's exit file and output are written as the wrapper writes them.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { decideApproval, RUN_LOGIN_CARD_SOURCE } from "../src/approvals/store.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { cardKindOf } from "../src/gateway/cards.js";
import { wakeBlock } from "../src/loomwright/coordinator-wake.js";
import { stallBlock } from "../src/loomwright/run-stall.js";
import { watchLanes, writeLaneWatchdog } from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { enqueueEvent } from "../src/loop/index.js";
import { checkRunSteps } from "../src/sessions/run-steps.js";
import type { RunStepOutcome, RunStepProcs } from "../src/sessions/run-steps.js";
import { isRunLoginFailure, RUN_LOGIN_BLOCK, RUN_LOGIN_EXPIRED_EVENT, RUN_LOGIN_SETTLED_EVENT, RUN_LOGIN_SOURCE } from "../src/sessions/run-login.js";
import { resolvedPath } from "../src/protected-paths.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-09-005520";
const T0 = Date.parse("2026-12-16T02:21:04.541Z");
const at = (seconds: number): Date => new Date(T0 + seconds * 1000);
const AUTH_ERROR = "Failed to authenticate: OAuth session expired and could not be refreshed";
const LANE_WAIT_LINE = "lane-wait: relaunch — admission allows each HELD lane above now: run its lane-launch exactly as named, then re-arm lane-wait";

let tmp: string;
let store: Store;
let checkout: string;
let n = 0;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d102-"));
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
  // 645 and 647 armed the two lane-waits; 649 was the last coordinator before 651.
  for (const id of [645, 647, 649]) launched(id, at(-3600 + id), "completed");
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 649, 'lw-manager', 'x', ?)").run(checkout, RUN, at(-600).toISOString());
  n = 0;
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

/** Coordinator 651, woken by the first step's end, failed on the expired login; the lane watch had linked it while it ran. */
function coordinator651Fails(when: Date): void {
  launched(651, when, "failed:auth", AUTH_ERROR);
  store.prepare("UPDATE lane_runs SET coordinator_session = 651").run();
}

/** The kernel's marker for a `lane-wait` step of session `id`, ended with exit 0 (the wrapper's files). */
function laneWaitEnded(id: number, when: Date): string {
  const step = `step-${++n}`;
  const dir = join(tmp, "data", "run-steps", `step-${step}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "output.log"), `${LANE_WAIT_LINE}\n`);
  writeFileSync(join(dir, "exit"), "0\n");
  const marker = { step, session: id, run_id: RUN, checkout: resolvedPath(checkout), command: `bash /lw/18.22.0/scripts/automate-lanes.sh lane-wait ${checkout}/.supervisor/automate/${RUN}.md`, cwd: checkout, pid: 90000 + n, pgid: 90000 + n, leader_started_at: null, output: join(dir, "output.log"), exit: join(dir, "exit"), started_at: when.toISOString() };
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'run_step_started', 'kernel', ?, ?)").run(when.toISOString(), id, JSON.stringify(marker));
  return step;
}

const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: () => false, killGroup: async () => true };
const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
const check = (when: Date): Promise<RunStepOutcome[]> => checkRunSteps(store, { now: () => when, getSession, killSwitchEngaged: () => false, procs });
const loginCards = () => store.prepare<[string], { id: number; status: string; payload_json: string }>("SELECT id, status, payload_json FROM approvals WHERE json_extract(payload_json, '$.source') = ? ORDER BY id").all(RUN_LOGIN_CARD_SOURCE);
const displayOf = (id: number): string => store.prepare<[number], string>("SELECT json_extract(payload_json, '$.display') FROM events WHERE kind = 'approval_requested' AND json_extract(payload_json, '$.id') = ?").pluck().get(id) ?? "";
const notifications = () => store.prepare<[], { source: string; title: string; body: string }>("SELECT source, title, body FROM notifications ORDER BY id").all();
const wakes = () => store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'coordinator_wake' ORDER BY id").pluck().all().map((p) => JSON.parse(p) as Record<string, unknown>);

describe("an expired run login: one card, a hold, a retry", () => {
  it("the live case: 651 fails on cli-login, the next step end raises one clear card instead of 'Run step ended'", async () => {
    coordinator651Fails(at(35));
    laneWaitEnded(647, at(-1800));
    const out = await check(at(171));
    expect(out.map((o) => [o.settled, o.why])).toEqual([["held", RUN_LOGIN_BLOCK]]);
    const cards = loginCards();
    expect(cards).toHaveLength(1);
    const card = cards[0] as (typeof cards)[number];
    expect(card.status).toBe("pending");
    expect(JSON.parse(card.payload_json)).toMatchObject({ source: RUN_LOGIN_CARD_SOURCE, provider: "cli-login", session: 651, run_id: RUN, error: AUTH_ERROR });
    const display = displayOf(card.id);
    expect(display.split("\n")[0]).toBe("Loomwright runs' sign-in on this Mac has expired.");
    expect(display).toContain("open Terminal on this Mac, run `claude`, and sign in again");
    expect(display).toContain("won't switch Loomwright work to Studio's API key");
    expect(display).toContain(AUTH_ERROR);
    expect(display).toContain("Approve (Retry)");
    // One notification, naming the cause in its title; no "Run step ended" card.
    expect(notifications()).toEqual([expect.objectContaining({ source: RUN_LOGIN_SOURCE, title: "Loomwright runs' sign-in on this Mac has expired" })]);
    const held = store.prepare("SELECT id FROM approvals ORDER BY id DESC LIMIT 1").pluck().get() as number;
    expect(notifications()[0]?.body).toContain(`press Retry on card ${held} in Approvals`);
    expect(cardKindOf({ payload: JSON.parse(card.payload_json), requesting_session: null }, "tool")).toBe("run_login");
    // Nothing is woken while the card is pending.
    expect(wakes()).toHaveLength(0);
    expect(queuedRuns(store)).toHaveLength(0);
  });

  it("holds every later wake and step end under the one card: no second card, no notification, no wake", async () => {
    coordinator651Fails(at(35));
    laneWaitEnded(647, at(-1800));
    await check(at(171));
    expect(wakeBlock(store, laneRun(), { run_status: "running", lanes: [], waves: [] }, { getSession, killSwitchEngaged: () => false })).toBe(RUN_LOGIN_BLOCK);
    // D91's stall net asks nothing beside it either.
    expect(stallBlock(store, laneRun(), { run_status: "running", lanes: [], waves: [] }, { getSession, killSwitchEngaged: () => false })).toBe(RUN_LOGIN_BLOCK);
    laneWaitEnded(649, at(-900));
    const later = await check(at(400));
    expect(later.map((o) => o.settled)).toEqual(["held"]);
    // A second run session failing on the same login (the owner pressed Resume before signing in) joins the card.
    launched(653, at(500), "failed:auth", AUTH_ERROR);
    await check(at(520));
    expect(loginCards()).toHaveLength(1);
    expect(notifications()).toHaveLength(1);
    expect(wakes()).toHaveLength(0);
    const notes = store.prepare<[string], string>("SELECT json_extract(payload_json, '$.card') FROM events WHERE kind = ? ORDER BY id").pluck().all(RUN_LOGIN_EXPIRED_EVENT);
    expect(notes).toEqual(["raised", "pending"]);
  });

  it("Retry, after the owner signed in: one coordinator wake of the run, and the hold is lifted", async () => {
    coordinator651Fails(at(35));
    laneWaitEnded(647, at(-1800));
    await check(at(171));
    const card = loginCards()[0] as { id: number };
    decideApproval(store, { id: card.id, decision: "once", by: "owner" }, at(3600));
    await check(at(3601));
    const w = wakes();
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ by: "run_login_card", approval_id: card.id, parent_run_id: RUN });
    expect(queuedRuns(store)).toHaveLength(1);
    const settled = store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ?").pluck().all(RUN_LOGIN_SETTLED_EVENT);
    expect(settled).toHaveLength(1);
    expect(JSON.parse(settled[0] as string)).toMatchObject({ approval_id: card.id, outcome: "retried", runs: [{ parent_run_id: RUN, outcome: "woke" }] });
    // A second pass does nothing more.
    await check(at(3700));
    expect(wakes()).toHaveLength(1);
  });

  it("a retry that fails on the login again is a new expiry: one new card", async () => {
    coordinator651Fails(at(35));
    laneWaitEnded(647, at(-1800));
    await check(at(171));
    decideApproval(store, { id: (loginCards()[0] as { id: number }).id, decision: "once", by: "owner" }, at(3600));
    await check(at(3601));
    store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    launched(655, at(3640), "failed:auth", AUTH_ERROR);
    store.prepare("UPDATE lane_runs SET coordinator_session = 655").run();
    await check(at(3700));
    expect(loginCards().map((c) => c.status)).toEqual(["approved", "pending"]);
    expect(wakes()).toHaveLength(1);
  });

  it("Leave it: nothing is woken, the hold lifts, and the card is not asked again for the same failure", async () => {
    coordinator651Fails(at(35));
    laneWaitEnded(647, at(-1800));
    await check(at(171));
    decideApproval(store, { id: (loginCards()[0] as { id: number }).id, decision: "deny", by: "owner" }, at(3600));
    await check(at(3601));
    expect(wakes()).toHaveLength(0);
    expect(loginCards()).toHaveLength(1);
    expect(wakeBlock(store, laneRun(), { run_status: "running", lanes: [], waves: [] }, { getSession, killSwitchEngaged: () => false })).toBe("coordinator_failed:auth");
  });

  it("a run session on the login that completes after the card proves it works: the card is withdrawn and the held run retried", async () => {
    coordinator651Fails(at(35));
    laneWaitEnded(647, at(-1800));
    await check(at(171));
    // Another run in another checkout, resumed by the owner on the same login once signed in, completed.
    store.prepare("INSERT INTO sessions (id, agent, status, cwd, started_at, ended_at, auth_provider) VALUES (660, 'lw-manager', 'completed', '/elsewhere', ?, ?, 'cli-login')").run(at(3000).toISOString(), at(3100).toISOString());
    await check(at(3200));
    expect(loginCards().map((c) => c.status)).toEqual(["denied"]);
    const settled = JSON.parse(store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ?").pluck().get(RUN_LOGIN_SETTLED_EVENT) as string) as Record<string, unknown>;
    expect(settled).toMatchObject({ outcome: "login_works", session: 660, decided_by: "kernel" });
    expect(wakes()).toHaveLength(1);
  });

  it("D87's watchdog raises nothing while the card is pending, and acts again once it is settled", async () => {
    coordinator651Fails(at(35));
    laneWaitEnded(647, at(-1800));
    await check(at(171));
    writeLaneWatchdog(store, { after_minutes: 20, action: "card" }, at(171));
    const doc = { run_status: "running", lanes: [{ lane: "L20", state: "stalled" }], waves: [] };
    const watch = (when: Date) => watchLanes(store, laneRun(), doc, { getSession, killSwitchEngaged: () => false, now: () => when });
    const watchdogCards = () => store.prepare<[], number>("SELECT COUNT(*) FROM approvals WHERE json_extract(payload_json, '$.source') = 'lane-watchdog'").pluck().get();
    // The wait opens; well past the owner's period the pending run-login card keeps the watchdog quiet.
    expect(watch(at(200))).toEqual([]);
    expect(watch(at(200 + 3 * 3600))).toEqual([]);
    expect(watchdogCards()).toBe(0);
    // The owner leaves the sign-in card: the hold lifts, and the watchdog asks about the stuck lane again.
    decideApproval(store, { id: (loginCards()[0] as { id: number }).id, decision: "deny", by: "owner" }, at(4 * 3600));
    await check(at(4 * 3600 + 1));
    expect(watch(at(4 * 3600 + 2)).map((s) => s.step)).toEqual(["card"]);
    expect(watchdogCards()).toBe(1);
  });

  it("an API-key session's failed:auth is not the run login's: no card", async () => {
    store.prepare("INSERT INTO sessions (id, agent, status, cwd, started_at, ended_at, auth_provider) VALUES (700, 'lw-manager', 'failed:auth', ?, ?, ?, 'api-key')").run(checkout, at(0).toISOString(), at(1).toISOString());
    expect(isRunLoginFailure(store, 700)).toBe(false);
    await check(at(10));
    expect(loginCards()).toHaveLength(0);
  });

  it("a run's older failure, after a later session of the run already ran, raises nothing", async () => {
    launched(640, at(-3000), "failed:auth", AUTH_ERROR);
    await check(at(10));
    expect(loginCards()).toHaveLength(0);
    expect(store.prepare<[string], string>("SELECT json_extract(payload_json, '$.card') FROM events WHERE kind = ?").pluck().all(RUN_LOGIN_EXPIRED_EVENT)).toEqual(["superseded"]);
  });
});
