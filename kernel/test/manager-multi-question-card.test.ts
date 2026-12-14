// D89: the Manager answers a card that asks several questions, one option per question in card order, each question
// its own gate (as D86's lane parts). The fixture is approval #154's real payload (run automate-2026-12-09-005520,
// 2026-12-13): coordinator session 536 asked AUT-OVERLAP for L11 (4 options) and L10 (3 options) in one
// AskUserQuestion, and the Manager escalated it `cannot_answer` because the kernel answered one question at a time.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cardHold } from "../src/approvals/hold.js";
import { getApproval, requestApproval } from "../src/approvals/store.js";
import { ANSWERED_EVENT, QUESTION_TOOLS, answerRunQuestion, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { ownerQuestionsOf, questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { LIVE_RUN_ID, installRunFiles, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const T0 = new Date("2026-12-09T10:00:00.000Z");
const T1 = new Date("2026-12-09T11:00:00.000Z");
const MANAGER = "lwm";
const BRIEF = ".supervisor/jobs/in-progress/2026-12-09-overlap.md";
const BRIEF_TEXT = "# Brief\n\nEvery shared file is generated, so wave-build regenerates it on the merged tree.\n";
const cite = [{ file: BRIEF, quote: "wave-build regenerates it on the merged tree" }];

/** Approval #154's payload as stored, and its two questions. */
const LIVE_154 = JSON.parse(readFileSync(new URL("./fixtures/owner-questions/approval-154-two-questions.json", import.meta.url), "utf8")) as unknown;
const Q154 = ownerQuestionsOf(LIVE_154) as readonly OwnerQuestion[];
const [L11Q, L10Q] = Q154 as [OwnerQuestion, OwnerQuestion];

/** Loomwright 18.18.0's AUT-OVERLAP row, as the live install prints it: Serialize is not marked optional. */
const LIVE_ROW = "AUT-OVERLAP\thuman-only\tSerialize|Continue in parallel|Defer to next wave|Revise\tp";
/** The same row with Serialize marked optional (`?`), as Loomwright offers it only when exactly one other lane shares files. */
const OPTIONAL_SERIALIZE_ROW = "AUT-OVERLAP\thuman-only\tSerialize?|Continue in parallel|Defer to next wave|Revise\tp";
const catalogOf = (...rows: string[]): CatalogRead => ({ ok: true, version: "18.18.0", rows: parseCatalog([...rows, "AUT-SUMMARY\tallowed\tKeep summary|Drop summary\tp", "AUT-DISMISS\tallowed\tDismiss|Keep\tp"].join("\n")) });
const CATALOG = catalogOf(OPTIONAL_SERIALIZE_ROW);

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
let run: number;

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-d88-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "sandbox");
  installRunFiles(checkout, "live");
  mkdirSync(join(checkout, ".supervisor", "jobs", "in-progress"), { recursive: true });
  writeFileSync(join(checkout, BRIEF), BRIEF_TEXT);
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER, MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  writeManagerSettings(store.dataDir, MANAGER);
  run = runSession();
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function session(status = "running"): number {
  return Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, ?, ?)").run(MANAGER, status, checkout).lastInsertRowid);
}

/** A kernel run session (`runLaunchOf`): an `automate_run` event whose done `automate-run` step names the session. */
function runSession(): number {
  const id = session();
  const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "o/r", workspace_id: ws, backlog: ".supervisor/requirements/x/_BACKLOG.md" } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  return id;
}

const card = (questions: readonly OwnerQuestion[], at = T0): number => requestApproval(store, { agent: MANAGER, sessionId: run, action: questionAction(questions), payload: questionPayload(questions), source: "rail" }, at).id;
const Q = (header: string, labels: readonly string[], question: string, multiSelect = false): OwnerQuestion => ({ question, header, multiSelect, options: labels.map((label) => ({ label, description: "" })) });
const settings = (body: Record<string, unknown>, at = T0): void => expect(setQuestionSettings(store, ws, body, CATALOG, at)).toEqual({ ok: true });
const autoOn = (at = T0): void => settings({ allowed_kinds: [], answer_cap: null, auto_mode: true }, at);
const decided = (): Record<string, unknown>[] => (store.prepare("SELECT payload_json FROM events WHERE kind = 'approval_decided' ORDER BY id").pluck().all() as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);
const answered = (): Record<string, unknown>[] => (store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(ANSWERED_EVENT) as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);

/** Nothing was written for approval `id`: still pending, no decision, no answer record, no notification. */
function nothingWritten(id: number): void {
  expect(getApproval(store, id)?.status).toBe("pending");
  expect(decided()).toEqual([]);
  expect(answered()).toEqual([]);
  expect(store.prepare("SELECT COUNT(*) FROM notifications WHERE source = 'kernel:lw-manager'").pluck().get()).toBe(0);
}

describe("approval #154's real payload", () => {
  it("parses as a two-question owner card: L11 with 4 options, then L10 with 3", () => {
    expect(Q154.map((q) => [q.header, q.options.length, q.multiSelect])).toEqual([
      ["AUT-OVERLAP", 4, false],
      ["AUT-OVERLAP", 3, false],
    ]);
    expect(questionAction(Q154)).toBe("Question: AUT-OVERLAP (+1 more)");
  });

  it("auto mode: answers, one per question in card order, applied as one decision keyed by question text", () => {
    autoOn();
    const id = card(Q154);
    const out = answerRunQuestion(store, session(), { approval_id: id, answers: ["Continue in parallel", "Defer to next wave"], note: "Both from the brief.", citations: cite }, CATALOG, T1);
    expect(out).toMatchObject({ ok: true, answered: "card", approval_id: id, run_id: LIVE_RUN_ID });
    expect(getApproval(store, id)).toMatchObject({ status: "approved", decision: "once", decided_by: MANAGER });
    // The owner's card shape: every question's text to its chosen label, and the note on each question.
    const [d] = decided();
    expect(d?.answers).toEqual({ [L11Q.question]: "Continue in parallel", [L10Q.question]: "Defer to next wave" });
    expect(d?.notes).toEqual({ [L11Q.question]: "Both from the brief.", [L10Q.question]: "Both from the brief." });
    const [rec] = answered();
    expect(rec).toMatchObject({
      by: MANAGER, kind: "AUT-OVERLAP", approval_id: id, answer: "Continue in parallel / Defer to next wave", mode: "auto",
      parts: [
        { kind: "AUT-OVERLAP", question: L11Q.question, answer: "Continue in parallel" },
        { kind: "AUT-OVERLAP", question: L10Q.question, answer: "Defer to next wave" },
      ],
    });
    const note = store.prepare("SELECT title, body FROM notifications WHERE source = 'kernel:lw-manager'").get() as { title: string; body: string };
    expect(note.title).toBe(`${MANAGER} answered AUT-OVERLAP + AUT-OVERLAP for you (auto mode)`);
    expect(note.body).toContain("Question 2 (AUT-OVERLAP)");
    expect(note.body).toContain("Answer: Defer to next wave");
  });

  it("one invalid answer refuses the whole set and writes nothing", () => {
    autoOn();
    const id = card(Q154);
    // L10's question offers no Serialize: answers[1] is not one of its own options, though it is one of L11's.
    expect(answerRunQuestion(store, session(), { approval_id: id, answers: ["Continue in parallel", "Serialize"], citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "not_an_option", message: expect.stringContaining("answers[1]") });
    // The wrong count, either way, and a single answer for a two-question card.
    expect(answerRunQuestion(store, session(), { approval_id: id, answers: ["Continue in parallel"], citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "parts_mismatch" });
    expect(answerRunQuestion(store, session(), { approval_id: id, answers: ["Revise", "Revise", "Revise"], citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "parts_mismatch" });
    expect(answerRunQuestion(store, session(), { approval_id: id, answer: "Revise", citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "parts_mismatch" });
    expect(answerRunQuestion(store, session(), { approval_id: id, answer: "Revise", answers: ["Revise", "Revise"], citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "invalid_input" });
    // A citation that is not verbatim refuses every answer too.
    expect(answerRunQuestion(store, session(), { approval_id: id, answers: ["Revise", "Revise"], citations: [{ file: BRIEF, quote: "a sentence nowhere in the brief" }] }, CATALOG, T1)).toMatchObject({ ok: false, error: "citation_refused" });
    nothingWritten(id);
  });

  it("Loomwright 18.18.0's live row (Serialize not optional) refuses question 2's three labels, so the whole set stays the owner's", () => {
    autoOn();
    const id = card(Q154);
    expect(answerRunQuestion(store, session(), { approval_id: id, answers: ["Continue in parallel", "Defer to next wave"], citations: cite }, catalogOf(LIVE_ROW), T1)).toMatchObject({
      ok: false,
      error: "labels_mismatch",
      message: "question 2's options are not exactly AUT-OVERLAP's catalog labels",
    });
    nothingWritten(id);
  });

  it("D83 runs per question on its own gate and lanes: an earlier AUT-OVERLAP answer naming L11 needs its acknowledgement", () => {
    autoOn();
    const earlier = card([L11Q]);
    expect(answerRunQuestion(store, session(), { approval_id: earlier, answer: "Serialize", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    const prior = (store.prepare("SELECT id FROM events WHERE kind = ?").pluck().get(ANSWERED_EVENT) as number);
    const id = card(Q154);
    expect(answerRunQuestion(store, session(), { approval_id: id, answers: ["Serialize", "Revise"], citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "prior_answers_unacknowledged" });
    // "same" is checked by label on each question of that gate: L10's "Revise" is not "Serialize".
    expect(answerRunQuestion(store, session(), { approval_id: id, answers: ["Serialize", "Revise"], prior_answers: [{ id: prior, stance: "same" }], citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "prior_stance_wrong" });
    expect(getApproval(store, id)?.status).toBe("pending");
    const out = answerRunQuestion(store, session(), { approval_id: id, answers: ["Serialize", "Revise"], prior_answers: [{ id: prior, stance: "unrelated", why: "That answer was L11's alone; L10's question is its own decision." }], citations: cite }, CATALOG, T1);
    expect(out).toMatchObject({ ok: true });
    expect(answered()[1]).toMatchObject({ prior_answers: [{ id: prior, stance: "unrelated" }] });
  });
});

describe("an earlier several-question card is a prior per question, on that question's own lanes (PR #468 review)", () => {
  const OVERLAP = ["Serialize", "Continue in parallel", "Defer to next wave", "Revise"];

  it("a later L5 question is checked against the earlier card's L5 answer only, never its L2 answer", () => {
    autoOn();
    const earlier = card([Q("AUT-OVERLAP", OVERLAP, "Lane L2 shares a file: how to go on?"), Q("AUT-OVERLAP", OVERLAP, "Lane L5 shares a file: how to go on?")]);
    expect(answerRunQuestion(store, session(), { approval_id: earlier, answers: ["Serialize", "Revise"], citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    const prior = store.prepare("SELECT id FROM events WHERE kind = ?").pluck().get(ANSWERED_EVENT) as number;
    const later = card([Q("AUT-OVERLAP", OVERLAP, "Lane L5 shares another file: how to go on?")]);
    // Repeating L5's earlier "Revise" is "same", checked by label against L5's part, not L2's "Serialize".
    expect(answerRunQuestion(store, session(), { approval_id: later, answer: "Revise", prior_answers: [{ id: prior, stance: "same" }], citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    // A question about a lane the earlier card did not name has no prior from it.
    const other = card([Q("AUT-OVERLAP", OVERLAP, "Lane L7 shares a file: how to go on?")]);
    expect(answerRunQuestion(store, session(), { approval_id: other, answer: "Serialize", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
  });
});

describe("a held contradiction names the question that differs (PR #468 review)", () => {
  it("only question 2 differs: the escalation records its gate and answer, not question 1's gate and the whole set", () => {
    autoOn();
    const earlier = card([Q("AUT-DISMISS", ["Dismiss", "Keep"], "Lane L5's finding: dismiss it?")]);
    expect(answerRunQuestion(store, session(), { approval_id: earlier, answer: "Keep", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    const prior = store.prepare("SELECT id FROM events WHERE kind = ?").pluck().get(ANSWERED_EVENT) as number;
    const id = card([Q("AUT-SUMMARY", ["Keep summary", "Drop summary"], "Lane L2's summary?"), Q("AUT-DISMISS", ["Dismiss", "Keep"], "Lane L5's finding again: dismiss it?")]);
    const out = answerRunQuestion(store, session(), { approval_id: id, answers: ["Keep summary", "Dismiss"], reason: "The finding is out of the brief's scope now.", prior_answers: [{ id: prior, stance: "differs", why: "The brief changed since: the finding is out of scope." }], citations: cite }, CATALOG, T1);
    expect(out).toMatchObject({ ok: true, applied: false, held: "contradicts_prior", prior_answers: [prior] });
    expect(getApproval(store, id)?.status).toBe("pending");
    const ev = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'run_question_escalated'").pluck().get() as string) as Record<string, unknown>;
    expect(ev).toMatchObject({
      approval_id: id, kind: "AUT-DISMISS", proposed_answer: "Dismiss", proposed_set: "Keep summary / Dismiss",
      conflicting_parts: [{ part: 2, kind: "AUT-DISMISS", answer: "Dismiss", prior_answers: [prior] }],
    });
    expect(ev.reason).toContain('"Dismiss" (part 2)');
    const body = store.prepare("SELECT body FROM notifications WHERE source = 'kernel:lw-manager' ORDER BY id DESC LIMIT 1").pluck().get() as string;
    expect(body).toContain("Proposed now, part 2 (AUT-DISMISS): Dismiss");
    expect(body).not.toContain("part 1");
    expect(body).toContain(`Earlier (answer ${prior}, ${T1.toISOString()}, ${MANAGER}, AUT-DISMISS): Keep`);
  });
});

describe("D92 on a several-question card", () => {
  const MARKED = catalogOf(OPTIONAL_SERIALIZE_ROW, "AUT-CONFLICT\thuman-only\tResolve with my note|Keep parked\tp\tResolve with my note");

  it("an owner-only pick on question 2 applies nothing and holds the whole card; the wake names it per question", () => {
    autoOn(new Date("2026-12-09T09:00:00.000Z"));
    const id = card([Q("AUT-OVERLAP", ["Serialize", "Continue in parallel", "Defer to next wave", "Revise"], "Lane L2 shares a file?"), Q("AUT-CONFLICT", ["Resolve with my note", "Keep parked"], "Lane L5 conflicts with L2?")]);
    wakeManagersOnRunEvents(store, T1, MARKED);
    const wake = (JSON.parse(store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-question:${id}`) as string) as { text: string }).text;
    expect(wake).toContain('Question 2: Loomwright marks "Resolve with my note" owner-only');
    const out = answerRunQuestion(store, session(), { approval_id: id, answers: ["Revise", "Resolve with my note"], citations: cite }, MARKED, T1);
    expect(out).toMatchObject({ ok: true, applied: false, held: "owner_only_option", approval_id: id });
    expect(getApproval(store, id)?.status).toBe("pending");
    expect(cardHold(store, id)).toBe(id);
    expect(decided()).toEqual([]);
    expect(answered()).toEqual([]);
    const ev = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'run_question_escalated'").pluck().get() as string) as Record<string, unknown>;
    expect(ev).toMatchObject({ approval_id: id, kind: "AUT-CONFLICT", ground: "owner_only_option", proposed_answer: "Resolve with my note", held_card: id });
    // Held for the owner: every later automatic answer is refused, the unmarked set included.
    expect(answerRunQuestion(store, session(), { approval_id: id, answers: ["Revise", "Keep parked"], citations: cite }, MARKED, T1)).toMatchObject({ ok: false, error: "owner_hold" });
  });
});

describe("the rules beside auto mode", () => {
  it("off auto mode: answered when the owner allows every question's kind; one kind not allowed refuses the set", () => {
    settings({ allowed_kinds: ["AUT-SUMMARY"], answer_cap: null });
    const both = card([Q("AUT-SUMMARY", ["Keep summary", "Drop summary"], "Lane L1's summary?"), Q("AUT-SUMMARY", ["Keep summary", "Drop summary"], "Lane L2's summary?")]);
    expect(answerRunQuestion(store, session(), { approval_id: both, answers: ["Keep summary", "Drop summary"], citations: cite }, CATALOG, T1)).toMatchObject({ ok: true, answered: "card" });
    expect(answered()[0]).toMatchObject({ mode: "allowed", answer: "Keep summary / Drop summary" });
    const mixed = card([Q("AUT-SUMMARY", ["Keep summary", "Drop summary"], "Keep it?"), Q("AUT-DISMISS", ["Dismiss", "Keep"], "Dismiss it?")]);
    expect(answerRunQuestion(store, session(), { approval_id: mixed, answers: ["Keep summary", "Keep"], citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "kind_not_allowed", message: expect.stringContaining("AUT-DISMISS") });
    expect(getApproval(store, mixed)?.status).toBe("pending");
    expect(answerRunQuestion(store, session(), { approval_id: card(Q154), answers: ["Revise", "Revise"], citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "kind_not_allowed" });
  });

  it("a multi-select question anywhere on the card keeps it the owner's; a dismiss in any question needs the reason", () => {
    autoOn();
    const multi = card([Q("AUT-SUMMARY", ["Keep summary", "Drop summary"], "One?"), Q("AUT-SUMMARY", ["Keep summary", "Drop summary"], "Two?", true)]);
    expect(answerRunQuestion(store, session(), { approval_id: multi, answers: ["Keep summary", "Keep summary"], citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "multi_select" });
    const dismiss = card([Q("AUT-SUMMARY", ["Keep summary", "Drop summary"], "Keep?"), Q("AUT-DISMISS", ["Dismiss", "Keep"], "Dismiss?")]);
    expect(answerRunQuestion(store, session(), { approval_id: dismiss, answers: ["Keep summary", "Dismiss"], citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "reason_required" });
    expect(answerRunQuestion(store, session(), { approval_id: dismiss, answers: ["Keep summary", "Dismiss"], reason: "The brief keeps every summary and drops this finding.", citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
  });

  it("a one-question card still takes answer, or answers with one entry; a stopped session never takes answers", async () => {
    autoOn();
    expect(answerRunQuestion(store, session(), { approval_id: card([L11Q]), answers: ["Revise"], citations: cite }, CATALOG, T1)).toMatchObject({ ok: true });
    expect(answerRunQuestion(store, session(), { session_id: run, answers: ["go on"], citations: cite }, CATALOG, T1)).toMatchObject({ ok: false, error: "invalid_input" });
    const tool = QUESTION_TOOLS.find((t) => t.name === "kernel_run_question_answer");
    const ctx = { store, sessionId: session(), now: () => T1, sessions: {} } as unknown as Parameters<NonNullable<typeof tool>["handler"]>[1];
    await expect(Promise.resolve(tool?.handler({ session_id: run, answers: ["go on"], citations: cite }, ctx))).rejects.toThrow(/invalid_input/);
  });
});

describe("the wake for a several-question card", () => {
  const wakeText = (id: number): string => {
    wakeManagersOnRunEvents(store, T1, CATALOG);
    const row = store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-question:${id}`) as string | undefined;
    expect(row).toBeDefined();
    return (JSON.parse(row as string) as { text: string }).text;
  };

  it("auto mode: shows every question in its own fence and says to pass answers, never to escalate for the count", () => {
    autoOn(new Date("2026-12-09T09:00:00.000Z"));
    const text = wakeText(card(Q154));
    expect(text).toContain("asks 2 questions on one card");
    expect(text).toContain(`Question 1, AUT-OVERLAP: ${L11Q.question}`);
    expect(text).toContain("Options: Continue in parallel | Defer to next wave | Revise");
    expect(text).toContain('pass answers (not answer): 2 options in card order');
    expect(text).toContain("Auto mode is on for this project");
    expect(text).not.toContain("one at a time");
  });

  it("a multi-select question: auto mode escalates it; the owner-allowed wake names a kind not allowed", () => {
    autoOn(new Date("2026-12-09T09:00:00.000Z"));
    const multi = wakeText(card([Q("AUT-SUMMARY", ["Keep summary", "Drop summary"], "One?"), Q("AUT-SUMMARY", ["Keep summary", "Drop summary"], "Two?", true)]));
    expect(multi).toContain('multi-select question, which stays the owner\'s: call kernel_run_question_escalate');
    settings({ allowed_kinds: ["AUT-SUMMARY"], answer_cap: null, auto_mode: false }, new Date("2026-12-09T09:30:00.000Z"));
    const mixed = wakeText(card([Q("AUT-SUMMARY", ["Keep summary", "Drop summary"], "Keep?"), Q("AUT-DISMISS", ["Dismiss", "Keep"], "Dismiss?")], new Date("2026-12-09T09:45:00.000Z")));
    expect(mixed).toContain("The owner has not allowed AUT-DISMISS");
  });
});
