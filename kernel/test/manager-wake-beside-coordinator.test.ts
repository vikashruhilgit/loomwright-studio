// D78 (run automate-2026-12-09-005520, wave 3, 2026-12-11 19:37–20:07Z): the Manager's auto mode (D65) answered none of
// the lane questions raised while its own coordinator ran. The Manager's charter says `sessions_at_once: 1`, and a page
// run's coordinator is a session of the Manager (D56), so admission refused every wake `agent_sessions_at_once`
// (queue rows 13482, 13483, 13486, 13487, 13490, 13497, 13498: "start refused for agent lw-manager … until …", retried
// each minute) until coordinator 487 ended at 20:05:04Z. The owner decided approvals 130–133 by hand; then six Manager
// sessions (488–493) ran on wakes that no longer stood: 488 escalated decided card 134, 493 was refused
// `question_not_pending` for L9's LP-SAVE, and 491 told the owner the run was stalled while coordinator wake 13499 was
// queued (coordinator 494 started at 20:07:09Z). Card 131 was coordinator 487's own copy of L8's question (card 130).
// Each half is pinned here, with the session manager and the brain handler the kernel runs; no real CLI or Loomwright.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgent } from "../src/agents/charter-files.js";
import { decideApproval, getApproval, requestApproval } from "../src/approvals/store.js";
import { laneTwinOf } from "../src/automate/lane-twin.js";
import { QUESTION_TOOLS, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { isManagerWakeRef, staleManagerWake } from "../src/automate/stale-run-wake.js";
import { brainMessageHandler, getBrainMessageByQueueId } from "../src/brain/index.js";
import type { LoomwrightSummary } from "../src/brain/index.js";
import { Budget } from "../src/budget/index.js";
import { allowedToolsForJobs, buildToolCatalogue } from "../src/features/catalogue.js";
import { admissionFor, agentLimitsFor } from "../src/kernel.js";
import { appendEvent } from "../src/loop/internal.js";
import { enqueueEvent, getQueueRow, toQueuedEvent } from "../src/loop/queue.js";
import { runStep, runStepAsync } from "../src/loop/steps.js";
import type { EventContext } from "../src/loop/types.js";
import { resumeComing } from "../src/loomwright/coordinator-wake.js";
import { LANE_QUESTION_NOTIFIED_EVENT } from "../src/loomwright/lane-view.js";
import { resolvedPath } from "../src/protected-paths.js";
import { SessionManager } from "../src/sessions/index.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { fakeSessions, makePluginDir, stubProvider } from "./session-fakes.js";

const T0 = new Date("2026-12-11T19:19:09.000Z");
const RUN = "automate-2026-12-09-005520";
const MANAGER = "lwm";
const CATALOG: CatalogRead = { ok: true, version: "18.16.1", rows: parseCatalog("LP-SAVE-NOTE\tauto\tSave and exit|Discard\tp") };
const UNAVAILABLE: LoomwrightSummary = { ok: false, reason: "not_installed (test)" };
const OPTIONS = ["Save and exit", "Discard"];
const L8_TOOL = "toolu_01L5kyuth6X747zY45Lbmaox";
const L9_TOOL = "toolu_01Re3bE4n8erjRqTHK5C3CPm";

let tmp: string;
let store: Store;
let manager: SessionManager;
let fakes: ReturnType<typeof fakeSessions>;
let checkout: string;
let ws: number;
let laneRun: number;
let clock: Date;

const runDir = (): string => join(checkout, ".supervisor", "automate");

beforeEach(() => {
  resetRunFileSweep();
  clock = T0;
  tmp = mkdtempSync(join(tmpdir(), "studio-d75-"));
  store = new Store({ dataDir: join(tmp, "data") });
  const home = join(tmp, "home");
  mkdirSync(home);
  checkout = join(tmp, "work", "loomwright");
  mkdirSync(runDir(), { recursive: true });
  writeFileSync(join(runDir(), `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: running\n## Run Config\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  // The owner's own Manager: `sessions_at_once: 1`, as the live lw-manager's charter reads.
  const charter = {
    id: MANAGER,
    display_name: "LW Manager",
    avatar: { shape: "turtle", hue: "crew-teal" },
    persona: "The Manager for a Loomwright project.",
    duties: ["Keep track of the project's runs."],
    boundaries: ["Never merges."],
    model: "claude-sonnet-5-5",
    permission_mode: "default",
    tool_policy: { allowedTools: ["Read", ...allowedToolsForJobs(buildToolCatalogue(QUESTION_TOOLS), ["answer_run_questions"])], allowedBashPrefixes: [], never: ["gh_api_write"] },
    limits: { sessions_at_once: 1 },
    workspaces: [checkout],
  };
  expect(createAgent(store, store.dataDir, charter, { by: "owner" }, T0).ok).toBe(true);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  // The live project's Automate mode is Ask (workspace 3), so the kernel's lane watcher (D63) is armed; Manual disarms it.
  store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'automate', 'ask', ?, 'owner')").run(ws, T0.toISOString());
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], answer_cap: null, auto_mode: true }, CATALOG, new Date("2026-12-11T00:00:00.000Z"))).toEqual({ ok: true });
  const provider = stubProvider();
  const budget = new Budget({ store, authProvider: provider, agentLimits: agentLimitsFor(store.dataDir) }, { now: () => clock });
  fakes = fakeSessions();
  manager = new SessionManager(
    { store, authProvider: provider, loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, admission: admissionFor(budget, provider.id) },
    { ...fakes.deps, homeDir: home, now: () => clock },
  );
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** A kernel run session of the Manager (a coordinator), as the `automate-run` step records one. */
function runSession(status: string, launch: Record<string, unknown> = { kind: "resume", run_id: RUN, checkout, repo: "o/r", workspace_id: ws }): number {
  const id = Number(store.prepare("INSERT INTO sessions (agent, status, cwd, started_at) VALUES (?, ?, ?, ?)").run(MANAGER, status, checkout, T0.toISOString()).lastInsertRowid);
  if (status === "completed") store.prepare("UPDATE sessions SET ended_at = ? WHERE id = ?").run(new Date(T0.getTime() + 1000).toISOString(), id);
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify({ agent: MANAGER, [AUTOMATE_RUN_KEY]: launch })).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  return id;
}

function linkLanes(coordinator: number): void {
  laneRun = Number(
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(resolvedPath(checkout), RUN, coordinator, MANAGER, "/loomwright:automate --backlog b --parallel 3", T0.toISOString()).lastInsertRowid,
  );
}

const question = (text: string, header = "LP-SAVE-NOTE", options = OPTIONS): OwnerQuestion => ({ question: text, header, multiSelect: false, options: options.map((label) => ({ label, description: "" })) });

/** A lane's question as the cockpit's lane-inbox read records it: its Approvals card and its `lane_question_notified`. */
function laneQuestion(coordinator: number, lane: string, toolUseId: string, header = "LP-SAVE-NOTE", options = OPTIONS): number {
  const qs = [question(`Launch Pad brief for lane ${lane}: save the brief?`, header, options)];
  const card = requestApproval(store, { agent: MANAGER, sessionId: null, action: `Lane ${lane} asks: ${header}`, payload: { ...questionPayload(qs), lane, lane_run: laneRun, parent_run_id: RUN }, source: "tool", notify: false }, clock).id;
  appendEvent(
    store,
    LANE_QUESTION_NOTIFIED_EVENT,
    { sessionId: coordinator, taskId: null },
    { lane_run: laneRun, parent_run_id: RUN, lane, tool_use_id: toolUseId, header, question: qs[0]?.question, options, approval_id: card },
    clock.toISOString(),
  );
  return card;
}

/** The coordinator's own AskUserQuestion card (approval 131's shape). */
function coordinatorCard(coordinator: number, text: string, options = OPTIONS): number {
  const qs = [question(text, "LP-SAVE-NOTE", options)];
  return requestApproval(store, { agent: MANAGER, sessionId: coordinator, action: questionAction(qs), payload: questionPayload(qs), source: "rail" }, clock).id;
}

function laneAnswered(lane: string, toolUseId: string, label: string, by: string): void {
  appendEvent(store, "lane_answered", { sessionId: null, taskId: null }, { by, lane_run: laneRun, parent_run_id: RUN, lane, tool_use_id: toolUseId, label, ok: true }, clock.toISOString());
}

const wakes = (): { id: number; source_ref: string; payload_json: string }[] =>
  store.prepare<[], { id: number; source_ref: string; payload_json: string }>("SELECT id, source_ref, payload_json FROM event_queue WHERE source_ref LIKE 'lw-manager-%' ORDER BY id").all();
const wakeOf = (ref: string): { id: number; text: string } => {
  const row = wakes().find((w) => w.source_ref === ref);
  expect(row, `a wake ${ref}`).toBeDefined();
  return { id: (row as { id: number }).id, text: (JSON.parse((row as { payload_json: string }).payload_json) as { text: string }).text };
};

function eventCtx(id: number): EventContext {
  const row = getQueueRow(store, id);
  return {
    event: toQueuedEvent(row as NonNullable<typeof row>, "message"),
    store,
    runStep: (name, fn, opts) => runStep(store, `event:${id}:${name}`, fn, opts),
    runStepAsync: (name, fn, opts) => runStepAsync(store, `event:${id}:${name}`, fn, opts),
    sessions: manager,
  };
}

/** One delivery of queue row `id`, as the loop makes it; answers the error it threw (an admission refusal parks it). */
async function deliver(id: number): Promise<unknown> {
  try {
    await brainMessageHandler({ now: () => clock, timeZone: () => "UTC", loomwright: () => UNAVAILABLE })(eventCtx(id));
    return undefined;
  } catch (err) {
    return err;
  }
}

const managerSessions = (): number[] => store.prepare<[string], number>("SELECT id FROM sessions WHERE agent = ? ORDER BY id").pluck().all(MANAGER);

describe("a lane question raised while the Manager's own coordinator runs is answered then (D78)", () => {
  it("reproduces the live gate: the owner's limit of 1 refused the wake while coordinator 487 ran; now the wake starts at once", async () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    laneQuestion(coordinator, "L8", L8_TOOL);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const wake = wakeOf(`lw-manager-lane:${laneRun}:L8:${L8_TOOL}`);
    expect(isManagerWakeRef(`lw-manager-lane:${laneRun}:L8:${L8_TOOL}`)).toBe(true);
    // The first delivery (the loop takes it on the sweep's tick, well inside a minute) starts the Manager's session.
    expect(await deliver(wake.id)).toBeUndefined();
    const msg = getBrainMessageByQueueId(store, wake.id);
    expect(msg?.status).toBe("running");
    expect(managerSessions()).toEqual([coordinator, msg?.session_id]);
    expect(store.prepare("SELECT COUNT(*) FROM events WHERE kind = 'admission_refused'").pluck().get()).toBe(0);
  });

  it("keeps the owner's limit for everything else: a plain message, and a second Manager wake while the first runs, are refused", async () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    // Not a Manager wake (no kernel `lw-manager-*` ref): counted against the coordinator, as before.
    const plain = enqueueEvent(store, { kind: "message", payload: { agent: MANAGER, text: "How is the run going?" } }, clock).id;
    expect(String(await deliver(plain))).toMatch(/agent_sessions_at_once/);
    laneQuestion(coordinator, "L8", L8_TOOL);
    laneQuestion(coordinator, "L9", L9_TOOL);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const first = wakeOf(`lw-manager-lane:${laneRun}:L8:${L8_TOOL}`);
    const second = wakeOf(`lw-manager-lane:${laneRun}:L9:${L9_TOOL}`);
    expect(await deliver(first.id)).toBeUndefined();
    // Beside the run, the Manager's own sessions still number at most its limit: L9's waits for L8's to end.
    expect(String(await deliver(second.id))).toMatch(/agent_sessions_at_once/);
    expect(getBrainMessageByQueueId(store, second.id)?.status).toBe("parked");
  });

  it("a run session still starting (no done step yet) counts, so a wake never slips past an unlinked coordinator", async () => {
    store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'starting', ?)").run(MANAGER, checkout);
    const coordinator = runSession("completed");
    linkLanes(coordinator);
    laneQuestion(coordinator, "L8", L8_TOOL);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(String(await deliver(wakeOf(`lw-manager-lane:${laneRun}:L8:${L8_TOOL}`).id))).toMatch(/agent_sessions_at_once/);
  });
});

describe("a wake whose question is no longer pending starts no session (D78)", () => {
  it("a lane question the owner decided on its card, or answered on the Lanes page, while the wake waited", async () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    const card130 = laneQuestion(coordinator, "L8", L8_TOOL);
    laneQuestion(coordinator, "L9", L9_TOOL);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const l8 = wakeOf(`lw-manager-lane:${laneRun}:L8:${L8_TOOL}`);
    const l9 = wakeOf(`lw-manager-lane:${laneRun}:L9:${L9_TOOL}`);
    decideApproval(store, { id: card130, decision: "once", by: "owner", answers: { "Launch Pad brief for lane L8: save the brief?": "Save and exit" } }, clock);
    laneAnswered("L9", L9_TOOL, "Save and exit", "owner");
    for (const w of [l8, l9]) {
      expect(await deliver(w.id)).toBeUndefined();
      expect(getBrainMessageByQueueId(store, w.id)).toMatchObject({ status: "failed", detail: expect.stringMatching(/^stale_wake: lane L[89]'s question is no longer pending/) });
    }
    expect(managerSessions()).toEqual([coordinator]);
    // Nothing new is queued for them either.
    resetRunFileSweep();
    const before = wakes().length;
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(wakes().length).toBe(before);
  });

  it("a card the owner decided while its wake waited (approval 134's case)", async () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    const card = coordinatorCard(coordinator, "AUT-OVERLAP for L7? Serialize or continue.", ["Serialize", "Continue in parallel"]);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const w = wakeOf(`lw-manager-question:${card}`);
    expect(staleManagerWake(store, `lw-manager-question:${card}`)).toBeUndefined();
    decideApproval(store, { id: card, decision: "once", by: "owner", answers: { "AUT-OVERLAP for L7? Serialize or continue.": "Serialize" } }, clock);
    expect(await deliver(w.id)).toBeUndefined();
    expect(getBrainMessageByQueueId(store, w.id)).toMatchObject({ status: "failed", detail: `stale_wake: approval ${card} is approved` });
    expect(managerSessions()).toEqual([coordinator]);
  });

  it("a stop whose run's resume was queued after it (session 491's case)", async () => {
    const coordinator = runSession("completed");
    linkLanes(coordinator);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const w = wakeOf(`lw-manager-stop:${coordinator}`);
    // Coordinator wake 13499: the run's own resume, queued a second after the stop's wake.
    enqueueEvent(store, { kind: "message", payload: { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, checkout, repo: "o/r", workspace_id: ws, coordinator_wake: 2 } }, sourceRef: `lw-coordinator-wake:${laneRun}:39` }, clock);
    expect(await deliver(w.id)).toBeUndefined();
    expect(getBrainMessageByQueueId(store, w.id)).toMatchObject({ status: "failed", detail: expect.stringMatching(/^stale_wake: the run moved on: its launch \(queue \d+\) is queued/) });
    expect(managerSessions()).toEqual([coordinator]);
  });
});

describe("the Manager calls a run stalled only when nothing will resume it (D78)", () => {
  it("a stop while the lane watcher is armed says the run is not stalled", () => {
    const coordinator = runSession("completed");
    linkLanes(coordinator);
    expect(resumeComing(store, checkout, RUN)).toBe(`watcher_armed: linked run ${laneRun}`);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const { text } = wakeOf(`lw-manager-stop:${coordinator}`);
    expect(text).toContain("This run is not stalled: the kernel watches its lanes and resumes the coordinator on their next event");
    expect(text).toContain("Never tell the owner it is stalled");
    expect(text).not.toContain("you may tell the owner it is stalled");
  });

  it("no stop wake at all while a coordinator runs or its resume is queued; the watcher, the lock and a live coordinator each count", () => {
    const stopped = runSession("completed");
    linkLanes(stopped);
    const live = runSession("running");
    expect(resumeComing(store, checkout, RUN)).toBe(`coordinator_live: run session ${live}`);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(wakes().filter((w) => w.source_ref.startsWith("lw-manager-stop:"))).toEqual([]);
  });

  it("a queued resume counts; with no watcher, no lock and no coordinator the wake may say stalled", () => {
    const coordinator = runSession("completed");
    // No linked lanes: nothing watches the run.
    expect(resumeComing(store, checkout, RUN)).toBeUndefined();
    const q = enqueueEvent(store, { kind: "message", payload: { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, checkout, repo: "o/r", workspace_id: ws } } }, clock).id;
    expect(resumeComing(store, checkout, RUN)).toBe(`resume_queued: queue ${q}`);
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(wakeOf(`lw-manager-stop:${coordinator}`).text).toContain("Nothing is set to resume this run without the owner");
  });

  it("the owner's Stop of the coordinator disarms the watcher: the run is the owner's again", () => {
    const coordinator = runSession("completed");
    linkLanes(coordinator);
    expect(resumeComing(store, checkout, RUN)).toBe(`watcher_armed: linked run ${laneRun}`);
    appendEvent(store, "session_status", { sessionId: coordinator, taskId: null }, { status: "completed", reason: "owner_stop" }, clock.toISOString());
    expect(resumeComing(store, checkout, RUN)).toBeUndefined();
  });

  it("Manual mode disarms the watcher too (the owner drives the run)", () => {
    const coordinator = runSession("completed");
    linkLanes(coordinator);
    store.prepare("UPDATE loomwright_action_modes SET mode = 'manual' WHERE workspace_id = ?").run(ws);
    expect(resumeComing(store, checkout, RUN)).toBeUndefined();
  });
});

describe("the coordinator's copy of a lane's question folds into the lane's (approval 131, D78)", () => {
  const COPY = "Launch Pad brief for 'host limits in commands[]' (lane L8): Plan Review PASSED on attempt 3/3. Save the brief?";

  it("gets no wake of its own, and is decided with the lane's answer once Loomwright accepted it", async () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    laneQuestion(coordinator, "L8", L8_TOOL);
    const copy = coordinatorCard(coordinator, COPY);
    expect(laneTwinOf(store, copy)).toMatchObject({ laneRun, lane: "L8", toolUseId: L8_TOOL });
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(wakes().map((w) => w.source_ref)).toEqual([`lw-manager-lane:${laneRun}:L8:${L8_TOOL}`]);
    // A wake queued for it before the lane's question was recorded is dropped when delivered.
    expect(staleManagerWake(store, `lw-manager-question:${copy}`)).toMatch(/^stale_wake: approval \d+ re-asks lane L8's question/);
    // The Manager answers the lane (D64's lane path records `lane_answered`); the next sweep folds the copy.
    laneAnswered("L8", L8_TOOL, "Save and exit", MANAGER);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const row = getApproval(store, copy);
    expect(row).toMatchObject({ status: "approved", decided_by: MANAGER });
    const folded = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'owner_question_folded'").pluck().get() as string) as Record<string, unknown>;
    expect(folded).toMatchObject({ approval_id: copy, lane: "L8", tool_use_id: L8_TOOL, label: "Save and exit", by: MANAGER });
  });

  it("an answer by the owner folds as the owner's; a label the copy does not offer leaves it the owner's", () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    laneQuestion(coordinator, "L8", L8_TOOL);
    const copy = coordinatorCard(coordinator, COPY);
    laneAnswered("L8", L8_TOOL, "Refine further", "owner");
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(getApproval(store, copy)?.status).toBe("pending");
    laneAnswered("L8", L8_TOOL, "Discard", "owner");
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(getApproval(store, copy)).toMatchObject({ status: "approved", decided_by: "owner" });
  });

  it("is no twin of a lane question answered before it was asked: the old answer never decides a new card", () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    laneQuestion(coordinator, "L8", L8_TOOL);
    laneAnswered("L8", L8_TOOL, "Save and exit", MANAGER);
    // A minute later the coordinator asks the same gate again, naming L8.
    clock = new Date(T0.getTime() + 60_000);
    const later = coordinatorCard(coordinator, COPY);
    expect(laneTwinOf(store, later)).toBeUndefined();
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(getApproval(store, later)?.status).toBe("pending");
    expect(store.prepare("SELECT COUNT(*) FROM events WHERE kind = 'owner_question_folded'").pluck().get()).toBe(0);
    expect(wakes().map((w) => w.source_ref)).toContain(`lw-manager-question:${later}`);
  });

  it("is no twin of a lane question whose lane card was decided before it was asked", () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    const card = laneQuestion(coordinator, "L8", L8_TOOL);
    decideApproval(store, { id: card, decision: "once", by: "owner", answers: { "Launch Pad brief for lane L8: save the brief?": "Save and exit" } }, clock);
    clock = new Date(T0.getTime() + 60_000);
    const later = coordinatorCard(coordinator, COPY);
    expect(laneTwinOf(store, later)).toBeUndefined();
  });

  it("folds only an owner question: an approval card (a push, a PR) with the same text is never a copy, and stays pending", () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    laneQuestion(coordinator, "L8", L8_TOOL);
    const push = requestApproval(store, { agent: MANAGER, sessionId: coordinator, action: "git push (lane L8)", payload: { tool: "Bash", input: { command: "git push origin feature/x" } }, source: "rail" }, clock).id;
    expect(laneTwinOf(store, push)).toBeUndefined();
    laneAnswered("L8", L8_TOOL, "Save and exit", MANAGER);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(getApproval(store, push)?.status).toBe("pending");
  });

  it("is no twin when it names no lane, names two that ask the same gate, or asks another gate: it stays a card of its own", () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    laneQuestion(coordinator, "L8", L8_TOOL);
    laneQuestion(coordinator, "L9", L9_TOOL);
    const unnamed = coordinatorCard(coordinator, "Save the brief?");
    const both = coordinatorCard(coordinator, "Lanes L8 and L9: save the briefs?");
    const other = coordinatorCard(coordinator, "Lane L8: keep or drop?", ["Keep", "Drop"]);
    const l18 = coordinatorCard(coordinator, "Lane L18: save the brief?");
    for (const id of [unnamed, both, other, l18]) expect(laneTwinOf(store, id)).toBeUndefined();
    // S1's own rule still matches with no lane named: the lane's text, quoted.
    const quoted = coordinatorCard(coordinator, `A lane asks: "Launch Pad brief for lane L9: save the brief?" Answer for it.`);
    expect(laneTwinOf(store, quoted)).toMatchObject({ lane: "L9", toolUseId: L9_TOOL });
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const refs = wakes().map((w) => w.source_ref);
    for (const id of [unnamed, both, other, l18]) expect(refs).toContain(`lw-manager-question:${id}`);
  });

  // The real store, no mocks: a temp trigger on the copy's row stands in for what happens between the fold's read and
  // decideApproval's write. RAISE(IGNORE) makes the guarded UPDATE change nothing, which decideApproval reports as
  // approval_not_pending, exactly as when the owner decided the card meanwhile; RAISE(ABORT) is a store failure.
  function onDecide(copy: number, action: string): void {
    store.prepare(`CREATE TEMP TRIGGER fold_race BEFORE UPDATE ON main.approvals WHEN old.id = ${copy} BEGIN SELECT ${action}; END`).run();
  }
  const foldEvents = (kind: string): Record<string, unknown>[] =>
    (store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind) as string[]).map((j) => JSON.parse(j) as Record<string, unknown>);

  it("a copy decided by the owner between the match and the fold (approval_not_pending) is skipped quietly, and the sweep goes on", () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    laneQuestion(coordinator, "L8", L8_TOOL);
    const copy = coordinatorCard(coordinator, COPY);
    laneAnswered("L8", L8_TOOL, "Save and exit", MANAGER);
    onDecide(copy, "RAISE(IGNORE)");
    expect(() => wakeManagersOnRunEvents(store, clock, CATALOG)).not.toThrow();
    expect(getApproval(store, copy)?.status).toBe("pending");
    expect(foldEvents("owner_question_folded")).toEqual([]);
    expect(foldEvents("owner_question_fold_failed")).toEqual([]);
  });

  it("any other failure leaves the copy the owner's, is recorded once per card, and never stops the sweep's wakes", () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    laneQuestion(coordinator, "L9", L9_TOOL);
    laneQuestion(coordinator, "L8", L8_TOOL);
    const copy = coordinatorCard(coordinator, COPY);
    laneAnswered("L8", L8_TOOL, "Save and exit", MANAGER);
    onDecide(copy, `RAISE(ABORT, 'disk on fire ${"x".repeat(600)}')`);
    expect(() => wakeManagersOnRunEvents(store, clock, CATALOG)).not.toThrow();
    // The wakes after the fold still ran: lane L9's question, still unanswered, has its wake.
    expect(wakes().map((w) => w.source_ref)).toContain(`lw-manager-lane:${laneRun}:L9:${L9_TOOL}`);
    expect(getApproval(store, copy)?.status).toBe("pending");
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const failed = foldEvents("owner_question_fold_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]?.approval_id).toBe(copy);
    expect(String(failed[0]?.error)).toMatch(/^disk on fire x/);
    expect(String(failed[0]?.error).length).toBeLessThanOrEqual(501);
    // Once the cause is gone, the next sweep folds it.
    store.prepare("DROP TRIGGER temp.fold_race").run();
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(getApproval(store, copy)).toMatchObject({ status: "approved", decided_by: MANAGER });
  });
});
