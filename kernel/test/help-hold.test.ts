// D206: the timed hold behind "Help me decide": LW Manager waits while the owner is being helped, and never for good.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_HELP_HOLD_MINUTES, HELP_HOLD_ENDED_EVENT, endDueHelpHolds, helpArrived, helpHoldMinutes, helpHoldOf, placeHelpHold, setHelpHoldMinutes, undoHelpHold } from "../src/approvals/help-hold.js";
import { cardHold, holdApproval, laneQuestionHold, liftApprovalHold, ownerHoldOf } from "../src/approvals/hold.js";
import { decideApproval, requestApproval } from "../src/approvals/store.js";
import { cardProject, managerMayAnswer, ownersNow, pendingQuestionCards } from "../src/automate/card-advice.js";
import type { CardProject, HeldCard } from "../src/automate/card-advice.js";
import { ESCALATED_EVENT, answerLaneQuestion, answerRunQuestion, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { staleManagerWake } from "../src/automate/stale-run-wake.js";
import { OWNER_STOP_REASON } from "../src/loomwright/lane-owner-stop.js";
import { notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { appendEvent } from "../src/loop/internal.js";
import { resolvedPath } from "../src/protected-paths.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { LIVE_RUN_ID, installRunFiles, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const T0 = new Date("2026-12-25T15:00:00.000Z");
const at = (min: number): Date => new Date(T0.getTime() + min * 60_000);
const CHECK_MS = 3 * 60_000;
const MANAGER = "lw-manager";
const RUN = LIVE_RUN_ID;
const BRIEF = ".supervisor/jobs/in-progress/2026-12-13-profile.md";
const cite = [{ file: BRIEF, quote: "the saved brief is still the plan" }];
const CATALOG: CatalogRead = { ok: true, version: "19.1.0", rows: parseCatalog(["LP-CLARIFY\thuman-only\tAnswer|Skip\tp"].join("\n")) };
const TOOL_ID = "toolu_01U38L1vvjauRwWPqCyqzQML";

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
let run: number;

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-d206-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  installRunFiles(checkout, "live");
  mkdirSync(join(checkout, ".supervisor", "jobs", "in-progress"), { recursive: true });
  writeFileSync(join(checkout, BRIEF), "# Brief\n\nRe-planning is not needed: the saved brief is still the plan.\n");
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER, MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  writeManagerSettings(store.dataDir, MANAGER);
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: true }, CATALOG, T0)).toEqual({ ok: true });
  run = runSession("running");
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function runSession(status: string): number {
  const id = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, ?, ?)").run(MANAGER, status, checkout).lastInsertRowid);
  const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "o/r", workspace_id: ws, backlog: ".supervisor/requirements/x/_BACKLOG.md" } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  return id;
}
const manager = (): number => Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(MANAGER, checkout).lastInsertRowid);
const Q = (header: string, labels: readonly string[], question: string): OwnerQuestion => ({ question, header, multiSelect: false, options: labels.map((label) => ({ label, description: "" })) });
const card = (): number => {
  const q = Q("LP-CLARIFY", ["Answer", "Skip"], "clarify?");
  return requestApproval(store, { agent: MANAGER, sessionId: run, action: questionAction([q]), payload: questionPayload([q]), source: "rail" }, T0).id;
};
const events = (kind: string): Record<string, unknown>[] => (store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind) as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);
const wakes = (base: string): string[] => store.prepare<[string, string], string>("SELECT source_ref FROM event_queue WHERE source_ref = ? OR source_ref LIKE ? ORDER BY id").pluck().all(base, `${base}#%`);
const notices = (): { title: string; body: string }[] => store.prepare<[], { title: string; body: string }>("SELECT title, body FROM notifications WHERE source = 'kernel:help-hold' ORDER BY id").all();
/** The wake was delivered and its session is over. */
const deliver = (base: string): void => void store.prepare("UPDATE event_queue SET status = 'done' WHERE source_ref = ? OR source_ref LIKE ?").run(base, `${base}#%`);
const place = (id: number, min: number, managerWaits = true) => placeHelpHold(store, { approvalId: id, workspaceId: ws, manager: MANAGER, managerWaits, checkMs: CHECK_MS }, at(min));
const answer = (id: number, min: number) => answerRunQuestion(store, manager(), { approval_id: id, answer: "Skip", citations: cite }, CATALOG, at(min));

const kindsCatalog = (): CatalogRead => ({ ok: true, version: "19.1.0", rows: parseCatalog(["LP-CLARIFY\thuman-only\tAnswer|Skip\tp", "LP-SCOPE\tallowed\tExtend Touches|Stop\tp", "AUT-X\tallowed\tA|B\tp"].join("\n")) });
const allow = (kinds: readonly string[], auto = false): void => expect(setQuestionSettings(store, ws, { allowed_kinds: kinds, auto_mode: auto }, kindsCatalog(), T0)).toEqual({ ok: true });

describe("a run's card", () => {
  it("is refused to the Manager while the owner is being helped, and offered to it once more when the time is up", () => {
    const id = card();
    const ref = `lw-manager-question:${id}`;
    wakeManagersOnRunEvents(store, at(0), CATALOG);
    expect(wakes(ref)).toEqual([ref]);
    place(id, 0);
    // The Manager's answer raced the press: its wake was delivered before, its answer comes after.
    deliver(ref);
    const late = answer(id, 1);
    expect(late).toMatchObject({ ok: false, error: "owner_help" });
    expect(late).toMatchObject({ message: expect.stringContaining("offered to you again") });
    expect(store.prepare("SELECT status FROM approvals WHERE id = ?").pluck().get(id)).toBe("pending");
    // The check took 1 minute: 15 more from there, not from the 3 it might have taken.
    helpArrived(store, id, at(1));
    expect(helpHoldOf(store, id)?.until_at).toBe(at(16).toISOString());
    for (const m of [2, 8, 15.9]) {
      expect(endDueHelpHolds(store, at(m))).toEqual([]);
      wakeManagersOnRunEvents(store, at(m), CATALOG);
    }
    expect(wakes(ref)).toEqual([ref]);
    expect(endDueHelpHolds(store, at(16))).toEqual([id]);
    for (const m of [16, 17, 30]) {
      expect(endDueHelpHolds(store, at(m))).toEqual([]);
      wakeManagersOnRunEvents(store, at(m), CATALOG);
    }
    expect(wakes(ref)).toHaveLength(2);
    expect(store.prepare("SELECT payload_json FROM event_queue ORDER BY id DESC LIMIT 1").pluck().get()).toContain("asked for help deciding it");
    expect(notices()).toEqual([{ title: `Card ${id} is still waiting`, body: expect.stringContaining("LW Manager may answer it again") }]);
    expect(answer(id, 31)).toMatchObject({ ok: true });
  });

  it("a wake still queued is stale while the hold stands, and one that never ran out needs no second offer", () => {
    const id = card();
    const ref = `lw-manager-question:${id}`;
    wakeManagersOnRunEvents(store, at(0), CATALOG);
    place(id, 0);
    expect(staleManagerWake(store, ref)).toMatch(/^stale_wake: the owner asked for help deciding card/);
    liftApprovalHold(store, { id }, at(1));
    expect(staleManagerWake(store, ref)).toBeUndefined();
    wakeManagersOnRunEvents(store, at(1), CATALOG);
    expect(wakes(ref)).toEqual([ref]);
    expect(events("run_question_blocked")).toEqual([]);
    expect(notices()).toEqual([]);
  });

  it("\"Let LW Manager answer now\" ends it at once and offers the spent question again", () => {
    const id = card();
    const ref = `lw-manager-question:${id}`;
    wakeManagersOnRunEvents(store, at(0), CATALOG);
    place(id, 0);
    deliver(ref);
    liftApprovalHold(store, { id }, at(2));
    expect(cardHold(store, id)).toBeUndefined();
    expect(events(HELP_HOLD_ENDED_EVENT)).toEqual([{ id, why: "let_manager_answer", manager_waits: true }]);
    wakeManagersOnRunEvents(store, at(2), CATALOG);
    expect(wakes(ref)).toHaveLength(2);
  });

  it("\"Keep it for me\" turns it into the owner's hold, which no clock ends", () => {
    const id = card();
    wakeManagersOnRunEvents(store, at(0), CATALOG);
    place(id, 0);
    deliver(`lw-manager-question:${id}`);
    holdApproval(store, { id }, at(2));
    expect(helpHoldOf(store, id)).toBeUndefined();
    expect(ownerHoldOf(store, id)).toBe(at(2).toISOString());
    expect(endDueHelpHolds(store, at(600))).toEqual([]);
    wakeManagersOnRunEvents(store, at(600), CATALOG);
    expect(wakes(`lw-manager-question:${id}`)).toHaveLength(1);
    expect(answer(id, 600)).toMatchObject({ ok: false, error: "owner_hold" });
    expect(notices()).toEqual([]);
  });

  it("a card the Manager had left to the owner goes back to the owner, and to nobody else", () => {
    const id = card();
    wakeManagersOnRunEvents(store, at(0), CATALOG);
    deliver(`lw-manager-question:${id}`);
    appendEvent(store, ESCALATED_EVENT, { sessionId: null, taskId: null }, { approval_id: id, reason: "risky" }, at(1).toISOString());
    const c = pendingQuestionCards(store)[0]!;
    const project = cardProject(store, c)!;
    expect(managerMayAnswer(store, c, project, at(2))).toBe(false);
    place(id, 2, false);
    // Its advice is still worth having while the owner reads.
    expect(ownersNow(store, c, project, at(3))).toBe("escalated");
    expect(endDueHelpHolds(store, at(20))).toEqual([id]);
    wakeManagersOnRunEvents(store, at(20), CATALOG);
    expect(wakes(`lw-manager-question:${id}`)).toHaveLength(1);
    expect(notices()).toEqual([{ title: `Card ${id} is still waiting`, body: expect.stringContaining("still yours to answer") }]);
  });

  it("answered meanwhile, by the owner: the hold is gone and nothing is said", () => {
    const id = card();
    place(id, 0);
    decideApproval(store, { id, decision: "once", by: "owner", answers: { "clarify?": "Answer" } }, at(1));
    expect(helpHoldOf(store, id)).toBeUndefined();
    helpArrived(store, id, at(1));
    expect(endDueHelpHolds(store, at(60))).toEqual([]);
    expect(store.prepare("SELECT COUNT(*) FROM card_help_holds").pluck().get()).toBe(0);
    expect(notices()).toEqual([]);
  });

  it("a kill -9 in the middle leaves an end that still comes", () => {
    const id = card();
    place(id, 0);
    store.close();
    store = new Store({ dataDir: join(tmp, "data") });
    expect(cardHold(store, id)).toBe(id);
    expect(helpHoldOf(store, id)?.until_at).toBe(at(18).toISOString());
    // Down past its end: help that turns up late does not bring it back.
    helpArrived(store, id, at(40));
    expect(endDueHelpHolds(store, at(40))).toEqual([id]);
    expect(cardHold(store, id)).toBeUndefined();
  });

  it("whether the Manager may still answer is read from its own wake: open, spent, blocked, or not sent yet", () => {
    const id = card();
    const c = pendingQuestionCards(store)[0]!;
    const project = cardProject(store, c)!;
    expect(managerMayAnswer(store, c, project, at(0.5))).toBe(true);
    wakeManagersOnRunEvents(store, at(0.5), CATALOG);
    expect(managerMayAnswer(store, c, project, at(60))).toBe(true);
    deliver(`lw-manager-question:${id}`);
    expect(managerMayAnswer(store, c, project, at(1))).toBe(false);
    setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: false }, CATALOG, at(1));
    expect(managerMayAnswer(store, c, project, at(1))).toBe(false);
  });

  it("a card the Manager's answer would be refused on is never said to wait for it", () => {
    const catalog = kindsCatalog();
    const c = (id: number) => pendingQuestionCards(store).find((x) => x.id === id)!;
    const project = cardProject(store, c(card()))!;
    const ask = (q: OwnerQuestion): number => requestApproval(store, { agent: MANAGER, sessionId: run, action: questionAction([q]), payload: questionPayload([q]), source: "rail" }, T0).id;
    const other = card();
    allow(["LP-SCOPE"]);
    // Another kind is allowed: false before the sweep and after it, and the catalog isn't even read.
    const unread = () => { throw new Error("read"); };
    expect(managerMayAnswer(store, c(other), project, at(0.5), unread)).toBe(false);
    wakeManagersOnRunEvents(store, at(0.5), catalog);
    expect(managerMayAnswer(store, c(other), project, at(0.6), unread)).toBe(false);
    // This kind is allowed, until the catalog stops letting a policy answer it.
    const scope = ask(Q("LP-SCOPE", ["Extend Touches", "Stop"], "scope?"));
    expect(managerMayAnswer(store, c(scope), project, at(0.7), () => catalog)).toBe(true);
    expect(managerMayAnswer(store, c(scope), project, at(0.7), () => ({ ok: true, version: "19.1.0", rows: parseCatalog("LP-SCOPE\thuman-only\tExtend Touches|Stop\tp") }))).toBe(false);
    expect(managerMayAnswer(store, c(scope), project, at(0.7), () => ({ ok: false, reason: "gone" }))).toBe(false);
    // A run's multi-select question is the owner's in either mode.
    const multi = ask({ ...Q("LP-SCOPE", ["Extend Touches", "Stop"], "which?"), multiSelect: true });
    expect(managerMayAnswer(store, c(multi), project, at(0.7), () => catalog)).toBe(false);
    allow([], true);
    wakeManagersOnRunEvents(store, at(0.7), catalog);
    expect(managerMayAnswer(store, c(other), project, at(0.7), unread)).toBe(true);
    expect(managerMayAnswer(store, c(multi), project, at(0.7), unread)).toBe(false);
  });

  it("a refused check puts back what was there, and an answer refused in that moment is offered again", () => {
    const id = card();
    const ref = `lw-manager-question:${id}`;
    wakeManagersOnRunEvents(store, at(0), CATALOG);
    const before = place(id, 0);
    deliver(ref);
    expect(answer(id, 0)).toMatchObject({ error: "owner_help" });
    undoHelpHold(store, id, before, at(0));
    expect(cardHold(store, id)).toBeUndefined();
    wakeManagersOnRunEvents(store, at(0.1), CATALOG);
    expect(wakes(ref)).toHaveLength(2);
    place(id, 5);
    const first = helpHoldOf(store, id);
    undoHelpHold(store, id, place(id, 9), at(9));
    expect(helpHoldOf(store, id)).toEqual(first);
  });
});

describe("the owner's minutes", () => {
  it("are 15 unless the owner sets a whole number in range for the project", () => {
    const id = card();
    expect(helpHoldMinutes(store, ws)).toBe(DEFAULT_HELP_HOLD_MINUTES);
    expect(DEFAULT_HELP_HOLD_MINUTES).toBe(15);
    for (const bad of [undefined, {}, { minutes: 4 }, { minutes: 241 }, { minutes: 10.5 }, { minutes: "30" }, { minutes: 30, more: 1 }]) expect(setHelpHoldMinutes(store, ws, bad, at(0)).ok).toBe(false);
    expect(helpHoldMinutes(store, ws)).toBe(15);
    expect(setHelpHoldMinutes(store, ws, { minutes: 30 }, at(0))).toEqual({ ok: true });
    place(id, 0);
    helpArrived(store, id, at(1));
    expect(helpHoldOf(store, id)).toMatchObject({ minutes: 30, until_at: at(31).toISOString() });
  });
});

describe("a lane's card", () => {
  let inbox: Record<string, unknown>[];
  let coord: number;
  let laneRun: number;
  let laneCard: number;
  let duringRead: () => void;
  const calls: string[][] = [];
  const scripts: ScriptRun = async (_script, args) => {
    calls.push([...args]);
    if (args[0] === "lane-status") {
      duringRead();
      return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes: [] })}\n`, stderr: "" };
    }
    if (args[0] === "lane-answer") return { code: 0, stdout: "lane-answer: answered L10; relaunched L10\n", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const installOf = (id: number): string | undefined => (id === coord ? "/lw-install" : undefined);
  const deps = () => ({ run: scripts, installOf, envOf: () => ({ PATH: "/usr/bin" }), now: () => at(5) });
  const lane = { parent_run_id: RUN, lane: "L10", tool_use_id: TOOL_ID, answer: "Re-plan now", citations: cite };
  const ref = (): string => `lw-manager-lane:${laneRun}:L10:${TOOL_ID}`;

  beforeEach(async () => {
    calls.length = 0;
    duringRead = () => undefined;
    coord = runSession("completed");
    laneRun = Number(
      store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)").run(resolvedPath(checkout), RUN, coord, MANAGER, `/loomwright:automate --resume ${RUN}`, T0.toISOString()).lastInsertRowid,
    );
    inbox = [{ lane: "L10", tool_use_id: TOOL_ID, question: "Lane L10: plan again?", asked_at: T0.toISOString(), header: "Re-plan?", options: ["Re-plan now", "Stop the lane"] }];
    const dir = join(lanesRootOf(resolvedPath(checkout), RUN), "L10", ".supervisor", "jobs");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "brief.md"), "the saved brief is still the plan\n");
    await notifyLaneQuestions(store, { run: scripts, installOf, now: () => at(4) });
    laneCard = store.prepare("SELECT id FROM approvals WHERE requesting_session IS NULL AND status = 'pending'").pluck().get() as number;
    wakeManagersOnRunEvents(store, at(4), CATALOG);
    expect(wakes(ref())).toEqual([ref()]);
  });

  it("the press lands while the Manager's answer is reading the lane: nothing is sent, and it is offered again once", async () => {
    deliver(ref());
    duringRead = () => void (helpHoldOf(store, laneCard) === undefined && place(laneCard, 5));
    expect(await answerLaneQuestion(store, manager(), lane, CATALOG, deps())).toMatchObject({ ok: false, error: "owner_help" });
    expect(calls.some((c) => c[0] === "lane-answer")).toBe(false);
    duringRead = () => undefined;
    expect(laneQuestionHold(store, laneRun, "L10", TOOL_ID)).toBe(laneCard);
    expect(endDueHelpHolds(store, at(30))).toEqual([laneCard]);
    wakeManagersOnRunEvents(store, at(30), CATALOG);
    wakeManagersOnRunEvents(store, at(31), CATALOG);
    expect(wakes(ref())).toHaveLength(2);
    expect(await answerLaneQuestion(store, manager(), lane, CATALOG, deps())).toMatchObject({ ok: true, answered: "lane" });
  });

  it("D208: on a lane the owner stopped the Manager never answers, so nobody waits and the card says it is theirs", () => {
    const held = pendingQuestionCards(store).find((c) => c.id === laneCard)!;
    const project = cardProject(store, held)!;
    expect(managerMayAnswer(store, held, project, at(5))).toBe(true);
    const file = join(checkout, ".supervisor", "automate", `${RUN}.L10.hold`);
    writeFileSync(file, `held | by: owner | since: ${T0.toISOString()} | reason: ${OWNER_STOP_REASON}\n`);
    expect(managerMayAnswer(store, held, project, at(5))).toBe(false);
    rmSync(file);
    expect(managerMayAnswer(store, held, project, at(5))).toBe(true);
  });

  it("a lane question waits for the Manager only when its own kind may be answered", async () => {
    const catalog = kindsCatalog();
    allow(["LP-SCOPE"]);
    const asked = async (tool_use_id: string, header: string | null) => {
      inbox = [{ lane: "L10", tool_use_id, question: `${tool_use_id}?`, asked_at: at(4).toISOString(), header, options: ["Extend Touches", "Stop"] }];
      await notifyLaneQuestions(store, { run: scripts, installOf, now: () => at(4) });
      const c = pendingQuestionCards(store).find((x) => x.payload.tool_use_id === tool_use_id)!;
      return { c, project: cardProject(store, c)! };
    };
    const may = (x: { c: HeldCard; project: CardProject }, min = 4.5) => managerMayAnswer(store, x.c, x.project, at(min), () => catalog);
    const other = await asked("toolu_other", "LP-CLARIFY");
    expect(may(other)).toBe(false);
    wakeManagersOnRunEvents(store, at(4.5), catalog);
    expect(may(other)).toBe(false);
    const mine = await asked("toolu_mine", "LP-SCOPE");
    expect(may(mine)).toBe(true);
    // Unlike a run's card, a lane's multi-select question is the Manager's to answer (D152).
    expect(may({ ...mine, c: { ...mine.c, questions: mine.c.questions.map((q) => ({ ...q, multiSelect: true })) } })).toBe(true);
    const bare = await asked("toolu_bare", null);
    expect(may(bare)).toBe(false);
    // A held lane's card, as the inbox pass writes it: its gate is its question's header.
    const target = { source: "lane-question", lane_run: laneRun, lane: "L10", parent_run_id: RUN, tool_use_id: "scope_hold", hold_key: "k" };
    const q = Q("LP-SCOPE", ["Extend Touches", "Stop"], "L10 plans more files.");
    const id = requestApproval(store, { agent: MANAGER, sessionId: null, action: "Lane L10 is held", payload: { ...questionPayload([q]), ...target }, source: "tool" }, at(4)).id;
    const c = pendingQuestionCards(store).find((x) => x.id === id)!;
    const held = { c, project: cardProject(store, c)! };
    expect(may(held)).toBe(true);
    allow(["AUT-X"], false);
    expect(may(held)).toBe(false);
    allow([], true);
    expect(may(bare)).toBe(true);
  });

  it("a stop question that names the lane is refused as held, and is not offered again when the hold ends", () => {
    const stopped = runSession("completed");
    store.prepare("UPDATE sessions SET ended_at = ? WHERE id = ?").run(at(4).toISOString(), stopped);
    store.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (?, 1, 'assistant_text', ?)").run(stopped, JSON.stringify({ text: "L10 has a question open. I'll read it from the inbox." }));
    const stopRef = `lw-manager-stop:${stopped}`;
    wakeManagersOnRunEvents(store, at(4), CATALOG);
    expect(wakes(stopRef)).toEqual([stopRef]);
    place(laneCard, 5);
    deliver(stopRef);
    deliver(ref());
    expect(ownerHoldOf(store, laneCard)).toBeUndefined();
    const refused = answerRunQuestion(store, manager(), { session_id: stopped, answer: "Re-plan now", citations: cite }, CATALOG, at(6));
    expect(refused).toMatchObject({ ok: false, error: "owner_hold", message: expect.stringContaining(`the owner asked for help deciding card ${laneCard}`) });
    expect(wakes(`lw-manager-reply:${stopped}`)).toEqual([]);
    expect(calls.some((c) => c[0] === "lane-answer")).toBe(false);
    expect(endDueHelpHolds(store, at(30))).toEqual([laneCard]);
    for (const m of [30, 31, 60]) wakeManagersOnRunEvents(store, at(m), CATALOG);
    // The lane's own question comes back; the stop question does not.
    expect(wakes(ref())).toHaveLength(2);
    expect(wakes(stopRef)).toEqual([stopRef]);
  });

  it("covers the coordinator's copy of the question, from either card", () => {
    const q = Q("Re-plan?", ["Re-plan now", "Stop the lane"], "Lane L10: plan again?");
    const copy = requestApproval(store, { agent: MANAGER, sessionId: coord, action: questionAction([q]), payload: questionPayload([q]), source: "rail" }, at(4.5)).id;
    place(laneCard, 5);
    expect(cardHold(store, copy)).toBe(laneCard);
    expect(answerRunQuestion(store, manager(), { approval_id: copy, answer: "Re-plan now", citations: cite }, CATALOG, at(6))).toMatchObject({ ok: false, error: "owner_help" });
    liftApprovalHold(store, { id: copy }, at(6));
    expect(helpHoldOf(store, laneCard)).toBeUndefined();
  });
});
