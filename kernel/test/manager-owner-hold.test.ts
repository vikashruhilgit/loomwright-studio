// D90: the owner's per-card hold ("Leave for me") and who chose an answer.
//
// Live 2026-12-13, run automate-2026-12-09-005520: the owner held L10's lane card #164 ("Re-plan?") on purpose. The
// owner stopped coordinator 549; the Manager (auto mode) answered the stop question "Re-plan now" (session 550); the
// resumed coordinator 551 ran `lane-answer … --answer 'Re-plan now' --via lw-manager` itself; the kernel closed #164
// with `answered_elsewhere: {source: "human", via: "lw-manager", studio_by: null}`, which reads as the owner's choice.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APPROVAL_HELD_EVENT, APPROVAL_HOLD_LIFTED_EVENT, cardHold, holdApproval, laneQuestionHold, liftApprovalHold } from "../src/approvals/hold.js";
import { answeredByElsewhere } from "../src/approvals/replace.js";
import { approvalRoutes, isApprovalDecideWrite } from "../src/approvals/routes.js";
import { approvalView, getApproval, requestApproval } from "../src/approvals/store.js";
import { answerLaneQuestion, answerRunQuestion, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { staleManagerWake } from "../src/automate/stale-run-wake.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { laneAnswerCallOf, laneAnswerRelayOf, recordLaneAnswerRelay } from "../src/sessions/lane-answer-relay.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { LIVE_RUN_ID, installRunFiles, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const T0 = new Date("2026-12-13T15:00:00.000Z");
const T1 = new Date("2026-12-13T16:00:00.000Z");
const MANAGER = "lw-manager";
// The fixture's live run (its run file is installed in the checkout); live, it was automate-2026-12-09-005520.
const RUN = LIVE_RUN_ID;
const BRIEF = ".supervisor/jobs/in-progress/2026-12-13-profile.md";
const cite = [{ file: BRIEF, quote: "the saved brief is still the plan" }];
const CATALOG: CatalogRead = { ok: true, version: "18.18.0", rows: parseCatalog(["LP-CLARIFY\thuman-only\tAnswer|Skip\tp"].join("\n")) };
const REPLAN = "Lane L10 (per-repo automation profile): the scope hold was released, but the driver wants to re-run Launch Pad. What should happen?";
const L10_ID = "toolu_01U38L1vvjauRwWPqCyqzQML";

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
let run: number;

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-d90-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  installRunFiles(checkout, "live");
  mkdirSync(join(checkout, ".supervisor", "jobs", "in-progress"), { recursive: true });
  writeFileSync(join(checkout, BRIEF), "# Brief\n\nRe-planning is not needed: the saved brief is still the plan.\n");
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER, MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  writeManagerSettings(store.dataDir, MANAGER);
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], answer_cap: null, auto_mode: true }, CATALOG, T0)).toEqual({ ok: true });
  run = runSession("running");
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function runSession(status: string, endedAt: string | null = null): number {
  const id = Number(store.prepare("INSERT INTO sessions (agent, status, cwd, ended_at) VALUES (?, ?, ?, ?)").run(MANAGER, status, checkout, endedAt).lastInsertRowid);
  const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "o/r", workspace_id: ws, backlog: ".supervisor/requirements/x/_BACKLOG.md" } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  return id;
}
const manager = (): number => Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(MANAGER, checkout).lastInsertRowid);
const Q = (header: string, labels: readonly string[], question: string): OwnerQuestion => ({ question, header, multiSelect: false, options: labels.map((label) => ({ label, description: "" })) });
const card = (q: OwnerQuestion): number => requestApproval(store, { agent: MANAGER, sessionId: run, action: questionAction([q]), payload: questionPayload([q]), source: "rail" }, T0).id;
const events = (kind: string): Record<string, unknown>[] => (store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind) as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);
const route = (path: string) => approvalRoutes.find((r) => r.path === path)!;
const req = (id: number, client?: "app" | "cli"): ContributedRouteRequest => ({ params: { id: String(id) }, query: {}, body: undefined, store, now: () => T1, ...(client === undefined ? {} : { caller: { client } }) });

describe("the owner's hold on a card", () => {
  it("is set and lifted only on a pending question card, shown on the card, and recorded as events with the channel", async () => {
    const id = card(Q("LP-CLARIFY", ["Answer", "Skip"], "clarify?"));
    const held = await route("/approvals/:id/hold").handler(req(id, "app"));
    expect(held.status).toBe(200);
    expect((held.body as { approval: { owner_hold?: { held_at: string } } }).approval.owner_hold).toEqual({ held_at: T1.toISOString() });
    // Holding again writes nothing more.
    expect((await route("/approvals/:id/hold").handler(req(id, "app"))).status).toBe(200);
    expect(events(APPROVAL_HELD_EVENT)).toEqual([expect.objectContaining({ id, by: "owner", client: "app" })]);
    const released = await route("/approvals/:id/release").handler(req(id, "cli"));
    expect(released.status).toBe(200);
    expect((released.body as { approval: Record<string, unknown> }).approval.owner_hold).toBeUndefined();
    expect(events(APPROVAL_HOLD_LIFTED_EVENT)).toEqual([expect.objectContaining({ id, by: "owner", client: "cli", held_at: T1.toISOString() })]);
    // An approval card (push) is the owner's already: no hold. A decided card takes none either.
    const push = requestApproval(store, { agent: MANAGER, sessionId: run, action: "git push", payload: { tool: "Bash", command: "git push", cwd: checkout }, source: "rail" }, T0).id;
    expect(await route("/approvals/:id/hold").handler(req(push))).toMatchObject({ status: 409, body: { error: "not_a_question" } });
    expect(await route("/approvals/:id/hold").handler(req(9999))).toMatchObject({ status: 404 });
    // A session can't hold or release: the API server refuses these paths to a kernel-started session.
    expect(isApprovalDecideWrite("POST", "/approvals/12/hold")).toBe(true);
    expect(isApprovalDecideWrite("POST", "/approvals/12/release")).toBe(true);
  });
});

describe("auto mode skips a held card", () => {
  it("wakes nobody for it, refuses the Manager's answer, drops a wake queued before the hold, and answers once released", () => {
    const id = card(Q("LP-CLARIFY", ["Answer", "Skip"], "clarify?"));
    wakeManagersOnRunEvents(store, T1, CATALOG);
    const ref = `lw-manager-question:${id}`;
    expect(store.prepare("SELECT COUNT(*) FROM event_queue WHERE source_ref = ?").pluck().get(ref)).toBe(1);
    holdApproval(store, { id }, T1);
    // The wake queued before the hold no longer stands when it is delivered.
    expect(staleManagerWake(store, ref)).toContain("stale_wake: the owner holds card");
    store.prepare("DELETE FROM event_queue WHERE source_ref = ?").run(ref);
    wakeManagersOnRunEvents(store, T1, CATALOG);
    expect(store.prepare("SELECT COUNT(*) FROM event_queue WHERE source_ref = ?").pluck().get(ref)).toBe(0);
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Skip", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "owner_hold" });
    expect(getApproval(store, id)).toMatchObject({ status: "pending", decided_by: null });
    expect(events("run_question_answered")).toEqual([]);
    // Released: the Manager answers it, recorded as the Manager's own choice in auto mode, never the owner's.
    liftApprovalHold(store, { id }, T1);
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Skip", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true, answered: "card" });
    const decided = events("approval_decided").at(-1);
    expect(decided).toMatchObject({ id, by: MANAGER, answered_by: { role: "manager", agent: MANAGER, mode: "auto" } });
    expect(approvalView(store, getApproval(store, id)!).answered_by).toEqual({ role: "manager", agent: MANAGER, mode: "auto" });
  });

  it("the owner still answers a held card themselves", async () => {
    const id = card(Q("LP-CLARIFY", ["Answer", "Skip"], "mine?"));
    holdApproval(store, { id }, T1);
    const out = await route("/approvals/:id/approve").handler({ ...req(id, "app"), body: { decision: "once", answers: { "mine?": "Answer" } } });
    expect(out.status).toBe(200);
    expect(getApproval(store, id)).toMatchObject({ status: "approved", decided_by: "owner" });
  });
});

describe("a held lane question (the live card #164)", () => {
  let inbox: Record<string, unknown>[];
  let coord: number;
  const calls: string[][] = [];
  const scripts: ScriptRun = async (_script, args) => {
    calls.push([...args]);
    if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes: [] })}\n`, stderr: "" };
    if (args[0] === "lane-answer") return { code: 0, stdout: "lane-answer: answered L10; relaunched L10\n", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const installOf = (id: number): string | undefined => (id === coord ? "/lw-install" : undefined);
  const deps = () => ({ run: scripts, installOf, envOf: () => ({ PATH: "/usr/bin" }), now: () => T1 });
  const lane = { parent_run_id: RUN, lane: "L10", tool_use_id: L10_ID };
  const laneDir = (): string => join(lanesRootOf(resolvedPath(checkout), RUN), "L10");
  let laneRun: number;
  let laneCard: number;

  beforeEach(async () => {
    calls.length = 0;
    coord = runSession("completed", T1.toISOString());
    laneRun = Number(
      store
        .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(resolvedPath(checkout), RUN, coord, MANAGER, `/loomwright:automate --resume ${RUN}`, T0.toISOString()).lastInsertRowid,
    );
    inbox = [{ lane: "L10", tool_use_id: L10_ID, question: REPLAN, asked_at: "2026-12-13T15:10:00Z", header: "Re-plan?", options: ["Re-plan now", "Stop the lane"] }];
    mkdirSync(join(laneDir(), ".supervisor", "jobs"), { recursive: true });
    writeFileSync(join(laneDir(), ".supervisor", "jobs", "brief.md"), "the saved brief is still the plan\n");
    await notifyLaneQuestions(store, { run: scripts, installOf, now: () => T1 });
    laneCard = store.prepare("SELECT id FROM approvals WHERE requesting_session IS NULL AND status = 'pending'").pluck().get() as number;
    expect(laneCard).toBeGreaterThan(0);
    holdApproval(store, { id: laneCard }, T1);
  });

  it("wakes nobody, refuses the Manager's lane answer and its card answer, and runs no lane-answer", async () => {
    wakeManagersOnRunEvents(store, T1, CATALOG);
    expect(store.prepare("SELECT COUNT(*) FROM event_queue WHERE source_ref LIKE 'lw-manager-lane:%' OR source_ref LIKE 'lw-manager-question:%'").pluck().get()).toBe(0);
    expect(laneQuestionHold(store, laneRun, "L10", L10_ID)).toBe(laneCard);
    const out = await answerLaneQuestion(store, manager(), { ...lane, answer: "Re-plan now", citations: cite }, CATALOG, deps());
    expect(out).toMatchObject({ ok: false, error: "owner_hold" });
    expect(answerRunQuestion(store, manager(), { approval_id: laneCard, answer: "Re-plan now", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "owner_hold" });
    expect(calls.some((c) => c[0] === "lane-answer")).toBe(false);
    expect(getApproval(store, laneCard)?.status).toBe("pending");
  });

  it("holds the coordinator's copy of the question too", () => {
    // The coordinator asks the owner the lane's question again on its own card, while the lane waits.
    const q = Q("Re-plan?", ["Re-plan now", "Stop the lane"], REPLAN);
    const copy = requestApproval(store, { agent: MANAGER, sessionId: coord, action: questionAction([q]), payload: questionPayload([q]), source: "rail" }, new Date(T1.getTime() + 1000)).id;
    expect(cardHold(store, copy)).toBe(laneCard);
    expect(answerRunQuestion(store, manager(), { approval_id: copy, answer: "Re-plan now", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "owner_hold" });
  });

  it("refuses the stop question that names the held lane (the live route), and warns the stop wake", () => {
    const stopped = runSession("completed", T1.toISOString());
    store.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (?, 1, 'assistant_text', ?)").run(stopped, JSON.stringify({ text: "L10 has a question open. I'll read it from the inbox." }));
    expect(answerRunQuestion(store, manager(), { session_id: stopped, answer: "Re-plan now", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "owner_hold" });
    expect(store.prepare("SELECT COUNT(*) FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-reply:${stopped}`)).toBe(0);
    wakeManagersOnRunEvents(store, T1, CATALOG);
    const wake = store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-stop:${stopped}`) as string | undefined;
    expect(wake).toBeDefined();
    expect((JSON.parse(wake as string) as { text: string }).text).toContain(`The owner holds lane L10's question (card ${laneCard})`);
  });

  it("a session's own lane-answer on it (the live command) is read as held; released, it is recorded as the Manager's relay", () => {
    const command = `bash /lw-install/scripts/automate-lanes.sh lane-answer ${laneDir()} ${L10_ID} --owner-command '/loomwright:automate --resume ${RUN}' --answer 'Re-plan now' --via lw-manager`;
    expect(laneAnswerCallOf(command)).toEqual({ dir: laneDir(), id: L10_ID, label: "Re-plan now", via: "lw-manager" });
    expect(laneAnswerRelayOf(store, command)).toMatchObject({ target: { lane_run: laneRun, lane: "L10" }, held: laneCard });
    // The D84 stdin form is read the same way; a pending delivery chooses nothing and is not a relay.
    expect(laneAnswerCallOf(`echo '{"answers":{"0":"Re-plan now"}}' | bash /lw-install/scripts/automate-lanes.sh lane-answer ${laneDir()} ${L10_ID} --owner-command x`)).toMatchObject({ id: L10_ID, label: "Re-plan now" });
    expect(laneAnswerCallOf(`bash /lw-install/scripts/automate-lanes.sh lane-answer ${laneDir()} ${L10_ID} --deliver-pending`)).toBeUndefined();
    expect(laneAnswerCallOf("bash /lw-install/scripts/automate-lanes.sh lane-status x --inbox")).toBeUndefined();

    // Released, the relay runs; Loomwright writes its answer file (`source: "human"` whatever sent it) and the next
    // inbox pass closes the card: it must say the Manager chose, in auto mode, through run session `relayer`.
    liftApprovalHold(store, { id: laneCard }, T1);
    const relay = laneAnswerRelayOf(store, command);
    expect(relay?.held).toBeUndefined();
    const relayer = runSession("running");
    recordLaneAnswerRelay(store, relayer, MANAGER, relay!, T1.toISOString());
    mkdirSync(join(laneDir(), ".supervisor", "inbox", "answers"), { recursive: true });
    writeFileSync(join(laneDir(), ".supervisor", "inbox", "answers", `${L10_ID}.json`), JSON.stringify({ answers: { [REPLAN]: "Re-plan now" }, note: null, source: "human", via: "lw-manager", at: T1.toISOString() }));
    inbox = [];
    return notifyLaneQuestions(store, { run: scripts, installOf, now: () => T1 }).then(() => {
      const view = approvalView(store, getApproval(store, laneCard)!);
      expect(view).toMatchObject({ status: "approved", withdrawn_question: "lane_question_answered" });
      expect(view.answered_elsewhere).toMatchObject({ source: "human", via: "lw-manager", studio_by: MANAGER });
      expect(view.answered_by).toEqual({ role: "manager", agent: MANAGER, mode: "auto", session: relayer });
    });
  });

  it("released, the Manager's own lane answer says so to Loomwright (--via studio-manager) and in Studio's record", async () => {
    liftApprovalHold(store, { id: laneCard }, T1);
    expect(await answerLaneQuestion(store, manager(), { ...lane, answer: "Re-plan now", citations: cite }, CATALOG, deps())).toMatchObject({ ok: true, answered: "lane" });
    const answer = calls.find((c) => c[0] === "lane-answer");
    expect(answer).toEqual(["lane-answer", join(laneDir()), L10_ID, "--owner-command", `/loomwright:automate --resume ${RUN}`, "--via", "studio-manager"]);
    expect(events("lane_answered").at(-1)).toMatchObject({ by: MANAGER, via: "studio-manager", answered_by: { role: "manager", agent: MANAGER, mode: "auto" } });
  });
});

describe("who chose, when Studio ran nothing (pure)", () => {
  it("never reads Loomwright's source human as the owner", () => {
    expect(answeredByElsewhere({ label: "x", source: "human", via: "lw-manager", studio_by: null })).toEqual({ role: "outside", agent: null, mode: null });
    expect(answeredByElsewhere({ label: "x", source: "policy", via: "policy", studio_by: null })).toEqual({ role: "loomwright_policy", agent: null, mode: null });
    expect(answeredByElsewhere({ label: "x", source: "human", via: "studio", studio_by: "owner" })).toEqual({ role: "owner", agent: null, mode: null });
  });
});
