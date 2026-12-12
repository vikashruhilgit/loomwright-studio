// D83: a Manager wake answering a run question sees the run's earlier answers to the same gate and lane, and either
// repeats one or says why it differs; a differing answer is held for the owner, never applied.
// The live case (run automate-2026-12-09-005520, 2026-12-12): Manager 506 answered coordinator 505's stop question
// "continue anyway" for L7 and L9's drift; Manager 510 then answered card #138 (AUT-DRIFT, L9) "Revise".
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getApproval, requestApproval } from "../src/approvals/store.js";
import { ANSWERED_EVENT, ESCALATED_EVENT, RUN_STOP_QUESTION, answerLaneQuestion, answerRunQuestion, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { ANSWERED_KIND, CONTRADICTS_PRIOR, STOP_KIND, checkPriorAcks, lanesNamed, sameGate } from "../src/automate/prior-answers.js";
import type { PriorAnswer } from "../src/automate/prior-answers.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { LIVE_RUN_ID, installRunFiles, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const T0 = new Date("2026-12-12T04:00:00.000Z");
const T1 = new Date("2026-12-12T04:48:39.000Z");
const T2 = new Date("2026-12-12T05:40:31.000Z");
const MANAGER = "lwm";
/** A stop answer can't be compared by label, so a "same" acknowledgement of one says what it repeats. */
const WHY_SAME = "the stop answer said continue anyway for L9";
const BRIEF = ".supervisor/jobs/in-progress/2026-12-12-l9.md";
const BRIEF_TEXT = "# Brief\n\nThe requirement files on disk are the current owner-approved text.\n";
const cite = [{ file: BRIEF, quote: "the current owner-approved text" }];
const DRIFT = ["Revise", "Continue anyway", "Defer"];
const CATALOG: CatalogRead = { ok: true, version: "18.17.0", rows: parseCatalog(["AUT-DRIFT\thuman-only\tRevise|Continue anyway|Defer\tp"].join("\n")) };

/** The live stop question's shape (session 505's last words), shortened. */
const STOP_TEXT = "**L7 and L9:** both held at `scope_hold`. **L9** (plain-language rule): its requirement also drifted (unrecorded..c37343b20225). **Your decisions:** for L7 and L9, decide whether to revise, continue anyway or defer.";
/** Card #138's question, shortened. */
const DRIFT_Q = "L9 (plain-language-rule-and-glossary) is held. Its requirement changed since the brief was saved (unrecorded..c37343b20225). How should L9 proceed?";

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
let run: number;

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-d83-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "sandbox");
  installRunFiles(checkout, "live");
  mkdirSync(join(checkout, ".supervisor", "jobs", "in-progress"), { recursive: true });
  writeFileSync(join(checkout, BRIEF), BRIEF_TEXT);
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
const card = (q: OwnerQuestion, at = T0): number => requestApproval(store, { agent: MANAGER, sessionId: run, action: questionAction([q]), payload: questionPayload([q]), source: "rail" }, at).id;
const answeredIds = (): number[] => store.prepare("SELECT id FROM events WHERE kind = ? ORDER BY id").pluck().all(ANSWERED_EVENT) as number[];
const wakeText = (ref: string): string => (JSON.parse(store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(ref) as string) as { text: string }).text;

/** A stopped run session whose last words are `text`, answered by the Manager with `answer` (the live 506 answer). */
function answerStop(text: string, answer: string): number {
  const ended = runSession("completed", T1.toISOString());
  store.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (?, 1, 'assistant_text', ?)").run(ended, JSON.stringify({ text }));
  expect(answerRunQuestion(store, manager(), { session_id: ended, answer, citations: cite }, CATALOG, T1)).toMatchObject({ ok: true, answered: "stop_question" });
  return answeredIds().at(-1) as number;
}

describe("the pure parts", () => {
  it("reads lane names from text, once each and in order, and never part of a longer token", () => {
    expect(lanesNamed("L9 shares capabilities.json with L8 and commands/automate.md with L7", "L9 again")).toEqual(["L7", "L8", "L9"]);
    expect(lanesNamed("L1–L6 done; L10 and XL3 and L0 are not lanes here", null)).toEqual(["L1", "L6", "L10"]);
    expect(lanesNamed("no lane at all")).toEqual([]);
  });

  it("reads the same event kinds question-routing.ts writes (it keeps its own literals: importing them would be a cycle)", () => {
    expect(ANSWERED_KIND).toBe(ANSWERED_EVENT);
    expect(STOP_KIND).toBe(RUN_STOP_QUESTION);
  });

  it("a stop question can be any gate; two coded gates match only when equal", () => {
    expect(sameGate("AUT-DRIFT", "AUT-DRIFT")).toBe(true);
    expect(sameGate("run_stop_question", "AUT-DRIFT")).toBe(true);
    expect(sameGate("AUT-DRIFT", "AUT-OVERLAP")).toBe(false);
  });

  it("checks every prior is acknowledged, a why where one is needed, and a coded same gate's label", () => {
    const prior: PriorAnswer = { id: 7, at: T1.toISOString(), by: MANAGER, kind: "AUT-DRIFT", lanes: ["L9"], answer: "Continue anyway (Recommended)" };
    const cur = { kind: "AUT-DRIFT", answer: "Revise" };
    expect(checkPriorAcks([prior], undefined, cur)).toMatchObject({ ok: false, error: "prior_answers_unacknowledged" });
    expect(checkPriorAcks([prior], [{ id: 7, stance: "differs", why: "short" }], cur)).toMatchObject({ ok: false, error: "prior_why_required" });
    expect(checkPriorAcks([prior], [{ id: 7, stance: "same" }], cur)).toMatchObject({ ok: false, error: "prior_stance_wrong" });
    expect(checkPriorAcks([prior], [{ id: 7, stance: "same" }], { kind: "AUT-DRIFT", answer: "Continue anyway" })).toMatchObject({ ok: true, differs: [] });
    expect(checkPriorAcks([prior], [{ id: 7, stance: "differs", why: "the base moved since then" }], cur)).toMatchObject({ ok: true, differs: [prior] });
    // A stop prior's free text can't be compared by label, so a "same" there needs the Manager's why, recorded.
    const stop = { ...prior, kind: "run_stop_question" };
    expect(checkPriorAcks([stop], [{ id: 7, stance: "same" }], cur)).toMatchObject({ ok: false, error: "prior_why_required" });
    expect(checkPriorAcks([stop], [{ id: 7, stance: "same", why: "short" }], cur)).toMatchObject({ ok: false, error: "prior_why_required" });
    expect(checkPriorAcks([stop], [{ id: 7, stance: "same", why: "the stop answer said continue anyway for L9" }], cur)).toMatchObject({ ok: true, differs: [], acks: [{ id: 7, stance: "same", why: "the stop answer said continue anyway for L9" }] });
    // The same holds when the current question is the stop question and the prior a coded gate.
    expect(checkPriorAcks([prior], [{ id: 7, stance: "same" }], { kind: "run_stop_question", answer: "continue anyway" })).toMatchObject({ ok: false, error: "prior_why_required" });
    // No priors: nothing to acknowledge.
    expect(checkPriorAcks([], undefined, cur)).toMatchObject({ ok: true, differs: [], acks: [] });
  });
});

describe("the live case: a stop answer on L9's drift, then L9's AUT-DRIFT card", () => {
  it("the card's wake lists the earlier answer, with who answered and when", () => {
    const prior = answerStop(STOP_TEXT, "Drift: continue anyway for both L7 and L9.");
    const id = card(Q("AUT-DRIFT", DRIFT, DRIFT_Q), T2);
    wakeManagersOnRunEvents(store, T2, CATALOG);
    const text = wakeText(`lw-manager-question:${id}`);
    expect(text).toContain("Earlier answers in this run share this question's gate and lane (D83)");
    expect(text).toContain(`answer ${prior} at ${T1.toISOString()} by ${MANAGER}, run_stop_question on L7, L9: Drift: continue anyway for both L7 and L9.`);
    expect(text).toContain("pass prior_answers");
  });

  it("refuses an answer that leaves the earlier one out, and names it", () => {
    const prior = answerStop(STOP_TEXT, "Drift: continue anyway for both L7 and L9.");
    const id = card(Q("AUT-DRIFT", DRIFT, DRIFT_Q), T2);
    const out = answerRunQuestion(store, manager(), { approval_id: id, answer: "Revise", citations: cite }, CATALOG, T2);
    expect(out).toMatchObject({ ok: false, error: "prior_answers_unacknowledged" });
    expect((out as { message: string }).message).toContain(`answer ${prior} `);
    expect(getApproval(store, id)?.status).toBe("pending");
  });

  it("a differing answer is held for the owner: the card stays pending, nothing is answered, the owner is told both", () => {
    const prior = answerStop(STOP_TEXT, "Drift: continue anyway for both L7 and L9.");
    const id = card(Q("AUT-DRIFT", DRIFT, DRIFT_Q), T2);
    const before = answeredIds();
    const out = answerRunQuestion(store, manager(), { approval_id: id, answer: "Revise", citations: cite, prior_answers: [{ id: prior, stance: "differs", why: "L8 is ready, so the shared files changed since then." }] }, CATALOG, T2);
    expect(out).toMatchObject({ ok: true, applied: false, held: CONTRADICTS_PRIOR, escalated: true, prior_answers: [prior] });
    expect(getApproval(store, id)?.status).toBe("pending");
    expect(answeredIds()).toEqual(before);
    const ev = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = ?").pluck().get(ESCALATED_EVENT) as string);
    expect(ev).toMatchObject({ by: MANAGER, approval_id: id, run_id: LIVE_RUN_ID, kind: "AUT-DRIFT", ground: CONTRADICTS_PRIOR, proposed_answer: "Revise", prior_answers: [{ id: prior, stance: "differs" }] });
    const note = store.prepare("SELECT title, body FROM notifications WHERE source = 'kernel:lw-manager' ORDER BY id DESC LIMIT 1").get() as { title: string; body: string };
    expect(note.title).toContain("contradicts an earlier answer");
    expect(note.body).toContain("Proposed now: Revise");
    expect(note.body).toContain(`Earlier (answer ${prior}, ${T1.toISOString()}, ${MANAGER}): Drift: continue anyway`);
  });

  it("a repeated answer is applied and records which earlier answer it repeats", () => {
    const prior = answerStop(STOP_TEXT, "Drift: continue anyway for both L7 and L9.");
    const id = card(Q("AUT-DRIFT", DRIFT, DRIFT_Q), T2);
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Continue anyway", citations: cite, prior_answers: [{ id: prior, stance: "same", why: WHY_SAME }] }, CATALOG, T2)).toMatchObject({ ok: true, answered: "card" });
    expect(getApproval(store, id)).toMatchObject({ status: "approved", decided_by: MANAGER });
    const ev = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id DESC LIMIT 1").pluck().get(ANSWERED_EVENT) as string);
    expect(ev).toMatchObject({ kind: "AUT-DRIFT", answer: "Continue anyway", prior_answers: [{ id: prior, stance: "same", why: WHY_SAME }] });
  });
});

describe("the same coded gate and lane twice", () => {
  it("the kernel checks a 'same' itself; a second card on the same lane must repeat the label or say it differs", () => {
    const first = card(Q("AUT-DRIFT", DRIFT, "L9 drifted (a..b). How should L9 proceed?"));
    expect(answerRunQuestion(store, manager(), { approval_id: first, answer: "Continue anyway", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    const prior = answeredIds().at(-1) as number;
    const second = card(Q("AUT-DRIFT", DRIFT, "L9 drifted again (b..c). How should L9 proceed?"), T2);
    expect(answerRunQuestion(store, manager(), { approval_id: second, answer: "Revise", citations: cite, prior_answers: [{ id: prior, stance: "same" }] }, CATALOG, T2)).toMatchObject({ ok: false, error: "prior_stance_wrong" });
    // A new drift range is a different decision: unrelated, with why, is applied.
    expect(answerRunQuestion(store, manager(), { approval_id: second, answer: "Revise", citations: cite, prior_answers: [{ id: prior, stance: "unrelated", why: "a new drift range b..c, not the one answered" }] }, CATALOG, T2)).toMatchObject({ ok: true, answered: "card" });
  });
});

describe("a different lane", () => {
  it("an answer on L3 is no prior for L9: the wake lists none and the answer needs no acknowledgement", () => {
    const l3 = card(Q("AUT-DRIFT", DRIFT, "L3 drifted (a..b). How should L3 proceed?"));
    expect(answerRunQuestion(store, manager(), { approval_id: l3, answer: "Continue anyway", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    const l9 = card(Q("AUT-DRIFT", DRIFT, DRIFT_Q), T2);
    wakeManagersOnRunEvents(store, T2, CATALOG);
    expect(wakeText(`lw-manager-question:${l9}`)).not.toContain("PRIOR_ANSWERS");
    expect(answerRunQuestion(store, manager(), { approval_id: l9, answer: "Revise", citations: cite }, CATALOG, T2)).toMatchObject({ ok: true, answered: "card" });
  });

  it("another gate on the same lane is no prior either", () => {
    const overlap = card(Q("AUT-OVERLAP", ["Serialize", "Continue"], "L9 shares files with L8. How should L9 proceed?"));
    expect(answerRunQuestion(store, manager(), { approval_id: overlap, answer: "Serialize", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    const l9 = card(Q("AUT-DRIFT", DRIFT, DRIFT_Q), T2);
    expect(answerRunQuestion(store, manager(), { approval_id: l9, answer: "Revise", citations: cite }, CATALOG, T2)).toMatchObject({ ok: true, answered: "card" });
  });
});

describe("a lane question (D64's path)", () => {
  let inbox: unknown[];
  let coord: number;
  const calls: string[][] = [];
  const scripts: ScriptRun = async (_script, args) => {
    calls.push([...args]);
    if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: LIVE_RUN_ID, questions: inbox } : { lanes: [] })}\n`, stderr: "" };
    if (args[0] === "lane-answer") return { code: 0, stdout: "lane-answer: answered L9 toolu_drift; relaunched L9\n", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const installOf = (id: number): string | undefined => (id === coord ? "/lw-install" : undefined);
  const deps = () => ({ run: scripts, installOf, envOf: () => ({ PATH: "/usr/bin" }), now: () => T2 });
  const lane = { parent_run_id: LIVE_RUN_ID, lane: "L9", tool_use_id: "toolu_drift" };

  beforeEach(() => {
    calls.length = 0;
    coord = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'completed', ?)").run(MANAGER, checkout).lastInsertRowid);
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(resolvedPath(checkout), LIVE_RUN_ID, coord, MANAGER, "/loomwright:automate --backlog b --parallel 3", T0.toISOString());
    inbox = [{ lane: "L9", tool_use_id: "toolu_drift", question: "Its requirement changed since the brief was saved. Revise?", asked_at: "2026-12-12T05:39:00Z", header: "AUT-DRIFT", options: DRIFT }];
  });

  it("the lane's wake lists the earlier answer; a differing answer runs no lane command and is held", async () => {
    const prior = answerStop(STOP_TEXT, "Drift: continue anyway for both L7 and L9.");
    await notifyLaneQuestions(store, { run: scripts, installOf, now: () => T2 });
    wakeManagersOnRunEvents(store, T2, CATALOG);
    const ref = store.prepare("SELECT source_ref FROM event_queue WHERE source_ref LIKE 'lw-manager-lane:%'").pluck().get() as string;
    expect(wakeText(ref)).toContain(`answer ${prior} at ${T1.toISOString()} by ${MANAGER}, run_stop_question on L7, L9`);
    expect(await answerLaneQuestion(store, manager(), { ...lane, answer: "Revise", citations: cite }, CATALOG, deps())).toMatchObject({ ok: false, error: "prior_answers_unacknowledged" });
    const out = await answerLaneQuestion(store, manager(), { ...lane, answer: "Revise", citations: cite, prior_answers: [{ id: prior, stance: "differs", why: "L8 is ready, so the shared files changed." }] }, CATALOG, deps());
    expect(out).toMatchObject({ ok: true, applied: false, held: CONTRADICTS_PRIOR });
    expect(calls.some((c) => c[0] === "lane-answer")).toBe(false);
    const ev = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = ?").pluck().get(ESCALATED_EVENT) as string);
    expect(ev).toMatchObject({ lane: "L9", tool_use_id: "toolu_drift", ground: CONTRADICTS_PRIOR, proposed_answer: "Revise" });
  });

  it("a repeated answer runs the lane command and records the acknowledgement", async () => {
    const prior = answerStop(STOP_TEXT, "Drift: continue anyway for both L7 and L9.");
    const out = await answerLaneQuestion(store, manager(), { ...lane, answer: "Continue anyway", citations: cite, prior_answers: [{ id: prior, stance: "same", why: WHY_SAME }] }, CATALOG, deps());
    expect(out).toMatchObject({ ok: true, answered: "lane", lane: "L9" });
    expect(calls.some((c) => c[0] === "lane-answer")).toBe(true);
    const ev = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id DESC LIMIT 1").pluck().get(ANSWERED_EVENT) as string);
    expect(ev).toMatchObject({ lane: "L9", prior_answers: [{ id: prior, stance: "same", why: WHY_SAME }] });
  });
});
