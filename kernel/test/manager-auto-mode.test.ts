// D65: the owner's per-project auto mode. With it on, the project's Manager answers every run question (a Loomwright
// human-only code, a coordinator's ad-hoc header, a lane question), escalates only a risky one or a diversion, gives a
// reason for an abandon/delete/dismiss/waive answer and a tracked post-merge check for a waive, may cite the run's whole
// checkout, its lane checkouts, Loomwright's state and PR facts, and never decides an approval card. Off by default.
// Also D65's truthful attribution: an approval's decision records its channel, and a session's decision is refused.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approvalRoutes, isApprovalDecideWrite } from "../src/approvals/routes.js";
import { getApproval, requestApproval } from "../src/approvals/store.js";
import {
  ANSWERED_EVENT,
  LOOMWRIGHT_STATE_ROOT,
  POST_MERGE_TASK_KIND,
  answerLaneQuestion,
  answerRunQuestion,
  escalateRunQuestion,
  openPostMergeFollowUps,
  parseCatalog,
  questionSettings,
  setQuestionSettings,
  settingsView,
} from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { answerNeeds } from "../src/loomwright/answer-picks.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { LOOMWRIGHT_STATE_DIR } from "../src/sessions/manager.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { LIVE_RUN_ID, installRunFiles, installRunFilesOpen, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const T0 = new Date("2026-12-09T10:00:00.000Z");
const T1 = new Date("2026-12-09T11:00:00.000Z");
const MANAGER = "lwm";
const BRIEF = ".supervisor/jobs/in-progress/2026-12-09-kazoo.md";
const BRIEF_TEXT = "# Brief\n\nThe owner wants every finding recorded, and the release notes are out of scope.\n";
const cite = [{ file: BRIEF, quote: "the release notes are out of scope" }];

/** Loomwright catalog rows (`lane-policy.sh catalog` shape): one allowed, several human-only, one policy-exempt. */
const CATALOG: CatalogRead = {
  ok: true,
  version: "18.11.4",
  rows: parseCatalog(
    [
      "AUT-SUMMARY\tallowed\tKeep summary|Drop summary\tp",
      "LP-CLARIFY\thuman-only\tAnswer|Skip\tp",
      "AUT-WAIVE\thuman-only\tWaive this step|Run it now|Abandon item\tp",
      "AUT-DISMISS\thuman-only\tDismiss|Keep\tp",
      "LP-SAVE-NOTE\tauto\tSave and exit!|Refine further?|Edit sections?|Discard\tp",
    ].join("\n"),
  ),
};

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
let run: number;

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-d65-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "sandbox");
  installRunFiles(checkout, "live");
  mkdirSync(join(checkout, ".supervisor", "jobs", "in-progress"), { recursive: true });
  writeFileSync(join(checkout, BRIEF), BRIEF_TEXT);
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  for (const id of [MANAGER, "other"]) {
    store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(id, id);
  }
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  writeManagerSettings(store.dataDir, MANAGER);
  run = runSession(MANAGER, "running");
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function session(agentId: string, status: string, endedAt: string | null = null): number {
  return Number(store.prepare("INSERT INTO sessions (agent, status, cwd, ended_at) VALUES (?, ?, ?, ?)").run(agentId, status, checkout, endedAt).lastInsertRowid);
}

/** A kernel run session (`runLaunchOf`): an `automate_run` event whose done `automate-run` step names the session. */
function runSession(agentId: string, status: string, endedAt: string | null = null): number {
  const id = session(agentId, status, endedAt);
  const payload = { agent: agentId, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "o/r", workspace_id: ws, backlog: ".supervisor/requirements/x/_BACKLOG.md" } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  return id;
}

const Q = (header: string, labels: readonly string[], question = `${header}?`): OwnerQuestion => ({ question, header, multiSelect: false, options: labels.map((label) => ({ label, description: "" })) });
const card = (questions: readonly OwnerQuestion[]): number => requestApproval(store, { agent: MANAGER, sessionId: run, action: questionAction(questions), payload: questionPayload(questions), source: "rail" }, T0).id;
const manager = (): number => session(MANAGER, "running");

function settings(body: Record<string, unknown>, at = T0): void {
  expect(setQuestionSettings(store, ws, body, CATALOG, at)).toEqual({ ok: true });
}
const autoOn = (at = T0): void => settings({ allowed_kinds: [], auto_mode: true }, at);

describe("the switch (owner-set, off by default)", () => {
  it("ships off; the owner turns it on; a save without auto_mode keeps it; anything but a boolean is refused", () => {
    expect(settingsView(store, ws, CATALOG)).toMatchObject({ auto_mode: false, answers_nothing: true });
    settings({ allowed_kinds: ["AUT-SUMMARY"] });
    expect(questionSettings(store, ws)?.auto_mode).toBe(false);
    autoOn();
    // An empty allowed list answers everything while auto mode is on.
    expect(settingsView(store, ws, CATALOG)).toMatchObject({ auto_mode: true, answers_nothing: false });
    settings({ allowed_kinds: ["AUT-SUMMARY"] });
    expect(questionSettings(store, ws)).toMatchObject({ auto_mode: true });
    expect(questionSettings(store, ws)).not.toHaveProperty("answer_cap");
    expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: "yes" }, CATALOG, T0)).toMatchObject({ ok: false, error: "invalid_input" });
    expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: true, extra: 1 }, CATALOG, T0)).toMatchObject({ ok: false, error: "invalid_input" });
    // Human-only codes still can't be put in the allowed list: auto mode is the switch, not a list entry.
    expect(setQuestionSettings(store, ws, { allowed_kinds: ["LP-CLARIFY"], auto_mode: true }, CATALOG, T0)).toMatchObject({ ok: false, error: "human_only_code" });
    settings({ allowed_kinds: [], auto_mode: false });
    expect(settingsView(store, ws, CATALOG)).toMatchObject({ auto_mode: false, answers_nothing: true });
    const set = store.prepare("SELECT payload_json FROM events WHERE kind = 'question_settings_set' ORDER BY id DESC LIMIT 1").pluck().get() as string;
    expect(JSON.parse(set)).toMatchObject({ auto_mode: false });
  });
});

describe("auto mode answers what D57 never could", () => {
  it("a Loomwright human-only code: refused off, answered on, decided by the Manager and logged as auto", () => {
    settings({ allowed_kinds: ["AUT-SUMMARY"] });
    const id = card([Q("LP-CLARIFY", ["Answer", "Skip"])]);
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Skip", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "kind_not_allowed" });
    autoOn();
    const out = answerRunQuestion(store, manager(), { approval_id: id, answer: "Skip", citations: cite }, CATALOG, T1);
    expect(out).toMatchObject({ ok: true, answered: "card", run_id: LIVE_RUN_ID });
    expect(getApproval(store, id)).toMatchObject({ status: "approved", decision: "once", decided_by: MANAGER });
    const ev = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = ?").pluck().get(ANSWERED_EVENT) as string);
    expect(ev).toMatchObject({ by: MANAGER, kind: "LP-CLARIFY", answer: "Skip", mode: "auto", citations: cite });
    const note = store.prepare("SELECT title FROM notifications WHERE source = 'kernel:lw-manager'").pluck().get() as string;
    expect(note).toContain("(auto mode)");
  });

  it("a policy-exempt code too, but a catalog code keeps its own labels", () => {
    autoOn();
    const exempt = card([Q("LP-SAVE-NOTE", ["Save and exit (Recommended)", "Refine further", "Edit sections", "Discard"])]);
    expect(answerRunQuestion(store, manager(), { approval_id: exempt, answer: "Save and exit", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    const odd = card([Q("LP-CLARIFY", ["Answer", "Skip", "Merge it now"], "odd?")]);
    expect(answerRunQuestion(store, manager(), { approval_id: odd, answer: "Answer", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "labels_mismatch" });
  });

  it("a coordinator's ad-hoc header (no catalog code): answered on, with one of its own options; refused off", () => {
    settings({ allowed_kinds: ["AUT-SUMMARY"] });
    const id = card([Q("L1-ADOPT", ["Adopt L1's branch", "Start L1 again"])]);
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Adopt L1's branch", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "not_a_gate_code" });
    autoOn();
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Merge everything", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "not_an_option" });
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Adopt L1's branch", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true, answered: "card" });
    expect(getApproval(store, id)?.decided_by).toBe(MANAGER);
  });

  it("keeps the citation, a single-select single question, and refuses a run session and another crew member; no cap (D100)", () => {
    settings({ allowed_kinds: [], auto_mode: true });
    const sess = manager();
    expect(answerRunQuestion(store, sess, { approval_id: card([Q("LP-CLARIFY", ["Answer", "Skip"], "uncited?")]), answer: "Skip", citations: [{ file: BRIEF, quote: "a sentence nowhere in it" }] }, CATALOG, T1)).toMatchObject({ ok: false, error: "citation_refused" });
    // D89: a card with two questions takes answers, one per question; a single answer is the wrong count.
    expect(answerRunQuestion(store, sess, { approval_id: card([Q("LP-CLARIFY", ["Answer", "Skip"], "a?"), Q("LP-CLARIFY", ["Answer", "Skip"], "b?")]), answer: "Skip", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "parts_mismatch" });
    const id = card([Q("LP-CLARIFY", ["Answer", "Skip"], "c?")]);
    expect(answerRunQuestion(store, run, { approval_id: id, answer: "Skip", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "run_session_refused" });
    expect(answerRunQuestion(store, session("other", "running"), { approval_id: id, answer: "Skip", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "not_the_manager" });
    expect(answerRunQuestion(store, sess, { approval_id: id, answer: "Skip", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    expect(answerRunQuestion(store, sess, { approval_id: card([Q("LP-CLARIFY", ["Answer", "Skip"], "d?")]), answer: "Skip", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
  });
});

describe("abandon, delete, dismiss and waive need a reason; a waive needs a tracked post-merge check", () => {
  it("names the words that need what (pure)", () => {
    expect(answerNeeds("Waive this step")).toEqual({ reason: true, validation: true });
    expect(answerNeeds("Abandon item")).toEqual({ reason: true, validation: false });
    expect(answerNeeds("Dismiss")).toEqual({ reason: true, validation: false });
    expect(answerNeeds("delete the stale lane")).toEqual({ reason: true, validation: false });
    expect(answerNeeds("Keep summary")).toEqual({ reason: false, validation: false });
  });

  it("a dismiss without a reason is refused; with one, the reason is shown and logged", () => {
    autoOn();
    const id = card([Q("AUT-DISMISS", ["Dismiss", "Keep"])]);
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Dismiss", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "reason_required" });
    expect(getApproval(store, id)?.status).toBe("pending");
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Dismiss", reason: "The release notes are out of scope per the brief.", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    const ev = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = ?").pluck().get(ANSWERED_EVENT) as string);
    expect(ev).toMatchObject({ reason: "The release notes are out of scope per the brief.", mode: "auto" });
    expect(store.prepare("SELECT body FROM notifications WHERE source = 'kernel:lw-manager'").pluck().get()).toContain("Why: The release notes are out of scope");
  });

  it("with no note, the card's answer carries the reason as its note (a waive's note is its waiver words); a note wins", () => {
    autoOn();
    const notesOf = (): unknown[] => (store.prepare("SELECT payload_json FROM events WHERE kind = 'approval_decided' ORDER BY id").pluck().all() as string[]).map((p) => JSON.parse(p).notes);
    const a = card([Q("AUT-DISMISS", ["Dismiss", "Keep"])]);
    expect(answerRunQuestion(store, manager(), { approval_id: a, answer: "Dismiss", note: " ", reason: "The release notes are out of scope per the brief.", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    const b = card([Q("AUT-DISMISS", ["Dismiss", "Keep"])]);
    expect(answerRunQuestion(store, manager(), { approval_id: b, answer: "Dismiss", note: "Out of scope.", reason: "The release notes are out of scope per the brief.", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    const q = "AUT-DISMISS?";
    expect(notesOf()).toEqual([{ [q]: "The release notes are out of scope per the brief." }, { [q]: "Out of scope." }]);
  });

  it("a waive needs its reason and post-merge validation, which becomes a tracked follow-up the finished run's wake lists", () => {
    autoOn(new Date("2026-12-06T00:00:00.000Z"));
    const id = card([Q("AUT-WAIVE", ["Waive this step", "Run it now", "Abandon item"])]);
    const sess = manager();
    const ask = (extra: Record<string, string>) => answerRunQuestion(store, sess, { approval_id: id, answer: "Waive this step", citations: cite, ...extra }, CATALOG, T1);
    expect(ask({})).toMatchObject({ ok: false, error: "reason_required" });
    expect(ask({ reason: "The e2e needs the deployed app." })).toMatchObject({ ok: false, error: "post_merge_validation_required" });
    const out = ask({ reason: "The e2e needs the deployed app.", post_merge_validation: "Run the app e2e against main after the merge" });
    expect(out).toMatchObject({ ok: true, answered: "card" });
    const task = (out as unknown as { follow_up_task: number }).follow_up_task;
    const row = store.prepare("SELECT kind, state, assignee_agent, links_json FROM tasks WHERE id = ?").get(task) as { kind: string; state: string; assignee_agent: string; links_json: string };
    expect(row).toMatchObject({ kind: POST_MERGE_TASK_KIND, state: "after_merge", assignee_agent: MANAGER });
    expect(JSON.parse(row.links_json)).toMatchObject({ workspace_id: ws, run_id: LIVE_RUN_ID, question_ref: `approval:${id}`, validation: "Run the app e2e against main after the merge", reason: "The e2e needs the deployed app." });
    const ev = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = ?").pluck().get(ANSWERED_EVENT) as string);
    expect(ev).toMatchObject({ follow_up_task: task, post_merge_validation: "Run the app e2e against main after the merge", reason: "The e2e needs the deployed app." });
    expect(store.prepare("SELECT body FROM notifications WHERE source = 'kernel:lw-manager'").pluck().get()).toContain(`Validate after the merge: Run the app e2e against main after the merge (follow-up task ${task})`);
    expect(openPostMergeFollowUps(store, ws, LIVE_RUN_ID)).toEqual([{ id: task, validation: "Run the app e2e against main after the merge" }]);
    // The run finishes: its wake asks the Manager to run the check, and to draft a fix item if it fails. D144: the
    // sweep saw it running first.
    installRunFilesOpen(checkout, "done");
    wakeManagersOnRunEvents(store, new Date(), CATALOG);
    resetRunFileSweep();
    installRunFiles(checkout, "done");
    store.prepare("UPDATE tasks SET links_json = json_set(links_json, '$.run_id', ?) WHERE id = ?").run(doneRunId(), task);
    wakeManagersOnRunEvents(store, new Date(), CATALOG);
    const done = store.prepare("SELECT payload_json FROM event_queue WHERE source_ref LIKE 'lw-manager-run:%:done'").pluck().get() as string | undefined;
    expect(done).toBeDefined();
    const text = (JSON.parse(done as string) as { text: string }).text;
    expect(text).toContain(`task ${task}: Run the app e2e against main after the merge`);
    expect(text).toContain("draft a fix item");
  });
});

/** The finished run's id in the `done` fixture (the run file the sweep reads). */
function doneRunId(): string {
  const md = readdirSync(join(checkout, ".supervisor", "automate")).find((f) => f.endsWith(".md")) as string;
  return md.replace(/\.md$/, "");
}

describe("wider evidence in auto mode", () => {
  it("cites a lane checkout, the whole checkout, Loomwright's state and a PR fact; never outside them, and not while off", () => {
    const laneDir = join(lanesRootOf(checkout, LIVE_RUN_ID), "L2");
    mkdirSync(laneDir, { recursive: true });
    writeFileSync(join(laneDir, "lane.log"), "L2: CI green on 4f1c2d0, the adoption is safe\n");
    const laneCite = [{ file: join(laneDir, "lane.log"), quote: "CI green on 4f1c2d0, the adoption is safe" }];
    settings({ allowed_kinds: ["AUT-SUMMARY"] });
    const offCard = card([Q("AUT-SUMMARY", ["Keep summary", "Drop summary"], "off?")]);
    expect(answerRunQuestion(store, manager(), { approval_id: offCard, answer: "Keep summary", citations: laneCite }, CATALOG, T1)).toMatchObject({ ok: false, error: "citation_refused" });
    autoOn();
    expect(answerRunQuestion(store, manager(), { approval_id: card([Q("L2-ADOPT", ["Adopt", "Redo"])]), answer: "Adopt", citations: laneCite }, CATALOG, T1)).toMatchObject({ ok: true });
    writeFileSync(join(checkout, "README.md"), "The kazoo module ships behind a flag.\n");
    expect(answerRunQuestion(store, manager(), { approval_id: card([Q("L3-NEXT", ["Go", "Wait"])]), answer: "Go", citations: [{ file: "README.md", quote: "ships behind a flag" }] }, CATALOG, T1)).toMatchObject({ ok: true });
    const state = join(store.dataDir, LOOMWRIGHT_STATE_ROOT, "session-7");
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "supervisor.md"), "phase: FINALIZE, children settled\n");
    expect(answerRunQuestion(store, manager(), { approval_id: card([Q("AUT-LANES", ["Close lanes", "Keep lanes"])]), answer: "Close lanes", citations: [{ file: join(state, "supervisor.md"), quote: "children settled" }] }, CATALOG, T1)).toMatchObject({ ok: true });
    store.prepare("INSERT INTO pr_tracks (repo, number, head_sha, state, ci_state) VALUES ('o/r', 42, 'abc123', 'awaiting_merge', 'success')").run();
    expect(answerRunQuestion(store, manager(), { approval_id: card([Q("L4-CI", ["CI is fine", "Rerun"])]), answer: "CI is fine", citations: [{ file: "pr:o/r#42", quote: "ci_state: success" }] }, CATALOG, T1)).toMatchObject({ ok: true });
    // A PR of another repo, a PR fact not held, and a file outside every root are refused.
    const refused = (citations: { file: string; quote: string }[]) => answerRunQuestion(store, manager(), { approval_id: card([Q("L5-X", ["A", "B"], `${Math.random()}?`)]), answer: "A", citations }, CATALOG, T1);
    expect(refused([{ file: "pr:other/r#42", quote: "ci_state: success" }])).toMatchObject({ ok: false, error: "citation_refused" });
    expect(refused([{ file: "pr:o/r#42", quote: "ci_state: failure" }])).toMatchObject({ ok: false, error: "citation_refused" });
    writeFileSync(join(tmp, "outside.md"), "ships behind a flag\n");
    expect(refused([{ file: join(tmp, "outside.md"), quote: "ships behind a flag" }])).toMatchObject({ ok: false, error: "citation_refused" });
  });

  it("names the same Loomwright state root as the session manager", () => {
    expect(LOOMWRIGHT_STATE_ROOT).toBe(LOOMWRIGHT_STATE_DIR);
  });
});

describe("escalation and approval cards", () => {
  it("in auto mode an escalation names its ground; the question stays the owner's", () => {
    autoOn();
    const id = card([Q("SUP-OVERLAP", ["Serialize", "Continue"])]);
    expect(escalateRunQuestion(store, manager(), { approval_id: id, reason: "both lanes rewrite the store" }, T1)).toMatchObject({ ok: false, error: "ground_required" });
    expect(escalateRunQuestion(store, manager(), { approval_id: id, reason: "both lanes rewrite the store schema", ground: "risky" }, T1)).toMatchObject({ ok: true, escalated: true });
    expect(getApproval(store, id)?.status).toBe("pending");
    const ev = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'run_question_escalated'").pluck().get() as string);
    expect(ev).toMatchObject({ by: MANAGER, approval_id: id, ground: "risky", reason: "both lanes rewrite the store schema" });
    expect(store.prepare("SELECT title FROM notifications WHERE source = 'kernel:lw-manager'").pluck().get()).toContain("(risky)");
    // Off, the ground stays optional (D57's escalation is unchanged).
    settings({ allowed_kinds: [], auto_mode: false });
    expect(escalateRunQuestion(store, manager(), { approval_id: id, reason: "left to you" }, T1)).toMatchObject({ ok: true });
  });

  it("an approval card is never decided, wakes the Manager once to explain it, and the explanation leaves it pending", () => {
    autoOn(new Date("2026-12-09T09:00:00.000Z"));
    const push = requestApproval(store, { agent: MANAGER, sessionId: run, action: "git push", payload: { tool: "Bash", command: "git push -u origin feat/x", cwd: checkout }, source: "rail" }, T0).id;
    expect(answerRunQuestion(store, manager(), { approval_id: push, answer: "yes", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "not_a_question" });
    wakeManagersOnRunEvents(store, T1, CATALOG);
    const wake = store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-approval:${push}`) as string | undefined;
    expect(wake).toBeDefined();
    expect((JSON.parse(wake as string) as { text: string }).text).toContain("Only the owner decides an approval card, even in auto mode");
    expect(wakeManagersOnRunEvents(store, T1, CATALOG)).toBe(0);
    expect(escalateRunQuestion(store, manager(), { approval_id: push, reason: "It pushes the lane branch the PR needs.", ground: "explain_approval" }, T1)).toMatchObject({ ok: true });
    expect(getApproval(store, push)?.status).toBe("pending");
    expect(store.prepare("SELECT title FROM notifications WHERE source = 'kernel:lw-manager' ORDER BY id DESC LIMIT 1").pluck().get()).toBe(`${MANAGER} explains approval ${push} for you`);
    // explain_approval is only for an approval card, not a question.
    const q = card([Q("LP-CLARIFY", ["Answer", "Skip"])]);
    expect(escalateRunQuestion(store, manager(), { approval_id: q, reason: "x", ground: "explain_approval" }, T1)).toMatchObject({ ok: false, error: "invalid_input" });
  });

  it("auto mode wakes the Manager for a card of any kind, with the auto standing; off, an approval card wakes nobody", () => {
    settings({ allowed_kinds: ["AUT-SUMMARY"] }, new Date("2026-12-09T09:00:00.000Z"));
    const push = requestApproval(store, { agent: MANAGER, sessionId: run, action: "git push", payload: { tool: "Bash", command: "git push", cwd: checkout }, source: "rail" }, T0).id;
    const human = card([Q("AUT-LEFTOVER", ["Clean up", "Keep"])]);
    wakeManagersOnRunEvents(store, T1, CATALOG);
    expect(store.prepare("SELECT COUNT(*) FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-approval:${push}`)).toBe(0);
    const offText = (JSON.parse(store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-question:${human}`) as string) as { text: string }).text;
    expect(offText).toContain("The owner has not allowed AUT-LEFTOVER");
    autoOn(new Date("2026-12-09T09:00:00.000Z"));
    wakeManagersOnRunEvents(store, T1, CATALOG);
    // D100: the card the settings blocked is offered again once auto mode lifts the block.
    const onText = (JSON.parse(store.prepare("SELECT payload_json FROM event_queue WHERE source_ref LIKE ?").pluck().get(`lw-manager-question:${human}#reoffer:%`) as string) as { text: string }).text;
    expect(onText).toMatch(/^Offered again: .*kind_not_allowed/);
    expect(onText).toContain("Auto mode is on for this project");
    expect(onText).toContain('ground "risky"');
    expect(onText).toContain(`${lanesRootOf(checkout, LIVE_RUN_ID)}/L*`);
    expect(store.prepare("SELECT COUNT(*) FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-approval:${push}`)).toBe(1);
  });
});

describe("a lane question in auto mode (D64's path)", () => {
  const RUN = "automate-2026-12-09-005520";
  let inbox: unknown[];
  let coord: number;
  const scripts: ScriptRun = async (_script, args) => {
    if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes: [] })}\n`, stderr: "" };
    if (args[0] === "lane-answer") return { code: 0, stdout: "lane-answer: answered L3 toolu_next; relaunched L3\n", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const installOf = (id: number): string | undefined => (id === coord ? "/lw-install" : undefined);
  const deps = () => ({ run: scripts, installOf, envOf: () => ({ PATH: "/usr/bin" }), now: () => T1 });

  beforeEach(() => {
    coord = session(MANAGER, "completed");
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(resolvedPath(checkout), RUN, coord, MANAGER, "/loomwright:automate --backlog b --parallel 3", T0.toISOString());
    inbox = [{ lane: "L3", tool_use_id: "toolu_next", question: "L3 finished its item: pick the next one?", asked_at: "2026-12-09T10:30:00Z", header: "L3-NEXT", options: ["Take item 7", "Stop the lane"] }];
  });

  it("an ad-hoc lane header wakes the Manager and is answered from the lane's own checkout; off, it does neither", async () => {
    const laneDir = join(lanesRootOf(resolvedPath(checkout), RUN), "L3");
    mkdirSync(laneDir, { recursive: true });
    writeFileSync(join(laneDir, "NEXT.md"), "Item 7 is unblocked now that item 4 merged.\n");
    const laneCite = [{ file: join(laneDir, "NEXT.md"), quote: "Item 7 is unblocked now that item 4 merged" }];
    const lane = { parent_run_id: RUN, lane: "L3", tool_use_id: "toolu_next" };
    settings({ allowed_kinds: ["AUT-SUMMARY"] });
    await notifyLaneQuestions(store, { run: scripts, installOf, now: () => T1 });
    wakeManagersOnRunEvents(store, T1, CATALOG);
    expect(store.prepare("SELECT COUNT(*) FROM event_queue WHERE source_ref LIKE 'lw-manager-lane:%'").pluck().get()).toBe(0);
    expect(await answerLaneQuestion(store, manager(), { ...lane, answer: "Take item 7", citations: laneCite }, CATALOG, deps())).toMatchObject({ ok: false, error: "not_a_gate_code" });
    autoOn();
    wakeManagersOnRunEvents(store, T1, CATALOG);
    const wake = store.prepare("SELECT payload_json FROM event_queue WHERE source_ref LIKE 'lw-manager-lane:%'").pluck().get() as string | undefined;
    expect(wake).toBeDefined();
    expect((JSON.parse(wake as string) as { text: string }).text).toContain("Auto mode is on for this project");
    const out = await answerLaneQuestion(store, manager(), { ...lane, answer: "Take item 7", citations: laneCite }, CATALOG, deps());
    expect(out).toMatchObject({ ok: true, answered: "lane", lane: "L3", run_id: RUN });
    const answered = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'lane_answered'").pluck().get() as string);
    expect(answered).toMatchObject({ by: MANAGER, label: "Take item 7" });
    const ev = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = ?").pluck().get(ANSWERED_EVENT) as string);
    expect(ev).toMatchObject({ by: MANAGER, kind: "L3-NEXT", mode: "auto", lane: "L3" });
  });
});

describe("truthful attribution", () => {
  const route = (path: string) => approvalRoutes.find((r) => r.path === path)!;
  const req = (id: number, body: unknown, client?: "app" | "cli"): ContributedRouteRequest => ({ params: { id: String(id) }, query: {}, body, store, now: () => T1, ...(client === undefined ? {} : { caller: { client } }) });

  it("an owner's decision records the channel it came in on; a session's decision is refused before it reaches the route", async () => {
    const viaApp = card([Q("LP-CLARIFY", ["Answer", "Skip"], "app?")]);
    const viaCli = requestApproval(store, { agent: MANAGER, sessionId: run, action: "git push", payload: { tool: "Bash", command: "git push", cwd: checkout }, source: "rail" }, T0).id;
    expect((await route("/approvals/:id/approve").handler(req(viaApp, { decision: "once", answers: { "app?": "Skip" } }, "app"))).status).toBe(200);
    expect((await route("/approvals/:id/deny").handler(req(viaCli, {}, "cli"))).status).toBe(200);
    const decided = (id: number) => JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'approval_decided' AND json_extract(payload_json, '$.id') = ?").pluck().get(id) as string);
    expect(decided(viaApp)).toMatchObject({ by: "owner", client: "app" });
    expect(decided(viaCli)).toMatchObject({ by: "owner", client: "cli" });
    expect(isApprovalDecideWrite("POST", "/approvals/12/approve")).toBe(true);
    expect(isApprovalDecideWrite("POST", "/approvals/12/deny")).toBe(true);
    expect(isApprovalDecideWrite("GET", "/approvals")).toBe(false);
    expect(isApprovalDecideWrite("POST", "/approvals/grants/3/revoke")).toBe(false);
  });

  it("the Manager's own answer is never recorded as the owner's", () => {
    autoOn();
    const id = card([Q("LP-CLARIFY", ["Answer", "Skip"])]);
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Skip", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    expect(getApproval(store, id)?.decided_by).toBe(MANAGER);
    const decided = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'approval_decided'").pluck().get() as string);
    expect(decided.by).toBe(MANAGER);
    expect(decided.client).toBeUndefined();
  });
});
