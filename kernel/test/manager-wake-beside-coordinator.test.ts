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
import { foldedLaneTwins, laneCardOfTwin, laneTwinOf } from "../src/automate/lane-twin.js";
import { approvalRoutes } from "../src/approvals/routes.js";
import { dueRefs } from "../src/gateway/gateway.js";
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
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: true }, CATALOG, new Date("2026-12-11T00:00:00.000Z"))).toEqual({ ok: true });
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

  it("a run whose every item left is in another run is never called stalled (D298)", () => {
    const coordinator = runSession("completed");
    writeFileSync(join(runDir(), `${RUN}.md`), `# Automate Run: ${RUN}\n## Status: paused\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: claimed_elsewhere\n`);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const { text } = wakeOf(`lw-manager-stop:${coordinator}`);
    expect(text).toContain("This run did not fail and is not stalled: every item it has left is being built in another run.");
    expect(text).not.toContain("you may tell the owner it is stalled");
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

describe("the coordinator's copy of a lane's question gets no wake of its own (approval 131, D78)", () => {
  const COPY = "Launch Pad brief for 'host limits in commands[]' (lane L8): Plan Review PASSED on attempt 3/3. Save the brief?";

  it("only the lane's question wakes the Manager, and a wake queued for the copy is dropped when delivered", () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    laneQuestion(coordinator, "L8", L8_TOOL);
    const copy = coordinatorCard(coordinator, COPY);
    expect(laneTwinOf(store, copy)).toEqual({ laneRun, lane: "L8", toolUseId: L8_TOOL });
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(wakes().map((w) => w.source_ref)).toEqual([`lw-manager-lane:${laneRun}:L8:${L8_TOOL}`]);
    expect(staleManagerWake(store, `lw-manager-question:${copy}`)).toMatch(/^stale_wake: approval \d+ re-asks lane L8's question/);
    // The sweep decides nothing itself: the inbox pass closes the copy with the lane's answer (item 11).
    laneAnswered("L8", L8_TOOL, "Save and exit", MANAGER);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(getApproval(store, copy)?.status).toBe("pending");
  });

  // D100, live 2026-12-15: lane L19's LP-SAVE-NOTE was card #197 and coordinator session 638's copy was #198, both listed
  // and notified, so the owner saw one decision as two cards for 23 minutes.
  it("the copy folds into the lane's card while that is pending: not notified, not listed, not sent; listed again once it is decided", async () => {
    // Auto mode off, so both cards are the owner's and the gateway sends what is due. With auto mode on (this file's
    // setup), a card whose project resolves is the Manager's first and is not sent until escalated (D65), and whether the
    // lane card's project resolves here depends on the OS: the lane run stores the checkout's realpath, the workspace the
    // tmp path, and on macOS /var is a symlink (#482's first CI run: [] on Linux, the lane card on macOS).
    expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: false }, CATALOG, new Date("2026-12-11T00:00:00.000Z"))).toEqual({ ok: true });
    const coordinator = runSession("running");
    linkLanes(coordinator);
    const lane = laneQuestion(coordinator, "L8", L8_TOOL);
    const qs = [question(COPY)];
    // The rail's own request (`SessionManager` passes `laneCardOfTwin` as `fold`).
    const copy = requestApproval(store, { agent: MANAGER, sessionId: coordinator, action: questionAction(qs), payload: questionPayload(qs), source: "rail", fold: (id) => laneCardOfTwin(store, id) }, clock).id;
    expect(store.prepare("SELECT COUNT(*) FROM notifications WHERE source = 'kernel:approval'").pluck().get()).toBe(0);
    const requested = store.prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'approval_requested' AND json_extract(payload_json, '$.id') = ?").pluck().get(copy) as string;
    expect(JSON.parse(requested)).toMatchObject({ id: copy, folded_into: lane });
    expect([...foldedLaneTwins(store)]).toEqual([[copy, lane]]);
    const listed = async (): Promise<number[]> => {
      const route = approvalRoutes.find((r) => r.method === "GET" && r.path === "/approvals");
      const res = (await route?.handler({ store, query: {} } as never)) as { body: { approvals: { id: number }[] } };
      return res.body.approvals.map((a) => a.id);
    };
    expect(await listed()).toEqual([lane]);
    expect(dueRefs(store, { remote: true, remote_since_event: null, send_after_minutes: null, outcomes: false, digest: false }, clock)).toEqual([`approval:${lane}`]);
    // A copy that re-asks nothing pending is the owner's as any card: notified and listed.
    const push = requestApproval(store, { agent: MANAGER, sessionId: coordinator, action: "git push", payload: { tool: "Bash", command: "git push" }, source: "rail", fold: (id) => laneCardOfTwin(store, id) }, clock).id;
    expect(store.prepare("SELECT COUNT(*) FROM notifications WHERE source = 'kernel:approval'").pluck().get()).toBe(1);
    expect(await listed()).toEqual([lane, push]);
    // The lane card leaves pending without the copy being closed (withdrawn): the copy is listed again, never stranded.
    store.prepare("UPDATE approvals SET status = 'denied', decided_by = 'kernel', decided_at = ? WHERE id = ?").run(clock.toISOString(), lane);
    expect(foldedLaneTwins(store).size).toBe(0);
    expect(await listed()).toEqual([copy, push]);
    expect(dueRefs(store, { remote: true, remote_since_event: null, send_after_minutes: null, outcomes: false, digest: false }, clock)).toEqual([`approval:${copy}`, `approval:${push}`]);
  });

  it("is no twin of a lane question answered before it was asked: that card wakes the Manager as its own", () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    laneQuestion(coordinator, "L8", L8_TOOL);
    laneAnswered("L8", L8_TOOL, "Save and exit", MANAGER);
    // A minute later the coordinator asks the same gate again, naming L8.
    clock = new Date(T0.getTime() + 60_000);
    const later = coordinatorCard(coordinator, COPY);
    expect(laneTwinOf(store, later)).toBeUndefined();
    wakeManagersOnRunEvents(store, clock, CATALOG);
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

  it("an approval card (a push, a PR) naming the lane is never a copy", () => {
    const coordinator = runSession("running");
    linkLanes(coordinator);
    laneQuestion(coordinator, "L8", L8_TOOL);
    const push = requestApproval(store, { agent: MANAGER, sessionId: coordinator, action: "git push (lane L8)", payload: { tool: "Bash", input: { command: "git push origin feature/x" } }, source: "rail" }, clock).id;
    expect(laneTwinOf(store, push)).toBeUndefined();
  });

  it("is no twin when it names no lane, names two that ask the same gate, names another lane, or asks another gate", () => {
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
    expect(refs).not.toContain(`lw-manager-question:${quoted}`);
  });
});

describe("D102: a coordinator that failed on the expired run login is the owner's card, not the Manager's", () => {
  it("651's case: failed:auth on cli-login queues no Manager stop wake; the same failure on the API key still does", () => {
    const failed = runSession("failed:auth");
    store.prepare("UPDATE sessions SET ended_at = ?, auth_provider = 'cli-login' WHERE id = ?").run(new Date(T0.getTime() + 1000).toISOString(), failed);
    linkLanes(failed);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(wakes().filter((w) => w.source_ref.startsWith("lw-manager-stop:"))).toEqual([]);
    store.prepare("UPDATE sessions SET auth_provider = 'api-key' WHERE id = ?").run(failed);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(wakeOf(`lw-manager-stop:${failed}`)).toBeDefined();
  });
});
