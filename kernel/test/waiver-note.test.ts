// An AUT-WAIVE "Waive this step" answer needs a note, on every path, before Loomwright runs.
//
// Live (2026-12-25, run automate-2026-12-17-202218, lane L34): the owner pressed "Waive this step" on card 373 with no
// note. Studio sent it; Loomwright records a waiver only in the owner's own words (19.2.0 `ns_step_validation`: an empty
// `note` asks once more, a second one parks the PR), so the lane asked again as card 374. Never a real Loomwright here.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decideApproval, getApproval, requestApproval } from "../src/approvals/store.js";
import { adviseWakeText, checkedPick, oneClickOf } from "../src/automate/card-advice.js";
import { EMPTY_DRAFT, draftComplete, renderMessage } from "../src/gateway/render.js";
import type { Draft } from "../src/gateway/render.js";
import type { QuestionCard } from "../src/gateway/cards.js";
import { waiverNeedsNote } from "../src/loomwright/answer-picks.js";
import { answerLane } from "../src/loomwright/lane-view.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { checkOwnerAnswers, questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const T0 = new Date("2026-12-25T09:00:00.000Z");
const RUN = "automate-2026-12-17-202218";
const TOOL = "toolu_01WaiveL34";
const WAIVE = "Waive this step";
const KEEP = "Keep parked";
const TEXT = "The validation gate held this PR back: V3 cannot run before merge. Waive this running-system step (merge, then validate)? Your answer note is recorded verbatim as the waiver words.";
const NOTE = "It can only run on the deployed app, so I will check it after the merge.";
const NEEDS = /"Waive this step" needs a note/;
const question = (header = "AUT-WAIVE", labels = [WAIVE, KEEP]): OwnerQuestion => ({ question: TEXT, header, multiSelect: false, options: labels.map((label) => ({ label, description: "" })) });

describe("the rule", () => {
  it("only AUT-WAIVE's waive option needs a note, and a note with no word in it is none", () => {
    expect(waiverNeedsNote("AUT-WAIVE", WAIVE, undefined)).toBe(true);
    expect(waiverNeedsNote("AUT-WAIVE", "Waive this step (Recommended)", " \n ")).toBe(true);
    expect(waiverNeedsNote("AUT-WAIVE", WAIVE, "1, 2.")).toBe(true);
    expect(waiverNeedsNote("AUT-WAIVE", WAIVE, NOTE)).toBe(false);
    expect(waiverNeedsNote("AUT-WAIVE", WAIVE, "नंतर तपासेन")).toBe(false);
    expect(waiverNeedsNote("AUT-WAIVE", KEEP, undefined)).toBe(false);
    expect(waiverNeedsNote("SUP-PUBLISH", WAIVE, undefined)).toBe(false);
    expect(waiverNeedsNote(null, WAIVE, undefined)).toBe(false);
  });

  it("the owner's answers: refused without one, unchanged with one, and no other answer asks for one", () => {
    const qs = [question()];
    expect(checkOwnerAnswers(qs, { [TEXT]: WAIVE }, undefined)).toEqual({ error: expect.stringMatching(NEEDS) });
    expect(checkOwnerAnswers(qs, { [TEXT]: WAIVE }, { [TEXT]: "  " })).toEqual({ error: expect.stringMatching(NEEDS) });
    expect(checkOwnerAnswers(qs, { [TEXT]: WAIVE }, { [TEXT]: NOTE })).toEqual({ answers: { [TEXT]: WAIVE }, notes: { [TEXT]: NOTE } });
    expect(checkOwnerAnswers(qs, { [TEXT]: KEEP }, undefined)).toEqual({ answers: { [TEXT]: KEEP } });
    expect(checkOwnerAnswers([question("AUT-PENDING", ["Abandon item", KEEP])], { [TEXT]: "Abandon item" }, undefined)).toEqual({ answers: { [TEXT]: "Abandon item" } });
  });
});

describe("before anything reaches Loomwright", () => {
  let tmp: string;
  let store: Store;
  let checkout: string;
  let coord: number;
  let sent: (readonly string[])[];
  let parts: unknown;

  const run: ScriptRun = async (_script, args) => {
    if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify({ schema_version: 1, parent_run_id: RUN, questions: [{ lane: "L34", tool_use_id: TOOL, question: TEXT, asked_at: T0.toISOString(), header: "AUT-WAIVE", options: [WAIVE, KEEP], ...(parts as object) }] })}\n`, stderr: "" };
    sent.push(args);
    return { code: 0, stdout: "lane-answer: L34 answered\n", stderr: "" };
  };
  const answer = (over: Record<string, unknown>) =>
    answerLane(store, checkout, { parent_run_id: RUN, lane: "L34", tool_use_id: TOOL, label: WAIVE, ...over }, { run, installOf: () => "/lw-install", envOf: () => ({ PATH: "/usr/bin" }), now: () => T0 });

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-waiver-"));
    store = new Store({ dataDir: join(tmp, "data") });
    checkout = makeCheckout(tmp, "sandbox");
    store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('lwm', 'lwm', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
    coord = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('lwm', 'running', ?)").run(checkout).lastInsertRowid);
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lwm', '/loomwright:automate', ?)")
      .run(resolvedPath(checkout), RUN, coord, T0.toISOString());
    sent = [];
    parts = {};
  });
  afterEach(() => {
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("card 373: the card stays pending, so the owner can add the note and answer it", () => {
    const { id } = requestApproval(store, { sessionId: coord, agent: "lwm", action: questionAction([question()]), payload: questionPayload([question()]), source: "rail" }, T0);
    expect(() => decideApproval(store, { id, decision: "once", by: "owner", answers: { [TEXT]: WAIVE } }, T0)).toThrow(NEEDS);
    expect(getApproval(store, id)?.status).toBe("pending");
    decideApproval(store, { id, decision: "once", by: "owner", answers: { [TEXT]: WAIVE }, notes: { [TEXT]: NOTE } }, T0);
    expect(getApproval(store, id)?.status).toBe("approved");
  });

  it("the Lanes tab's route and every delivery: lane-answer never runs without a note", async () => {
    expect(await answer({})).toMatchObject({ ok: false, error: "waiver_note_required", message: expect.stringMatching(NEEDS) });
    expect(await answer({ note: "." })).toMatchObject({ ok: false, error: "waiver_note_required" });
    expect(sent).toEqual([]);
    expect(store.prepare("SELECT COUNT(*) FROM events WHERE kind = 'lane_answered'").pluck().get()).toBe(0);
    expect(await answer({ note: NOTE })).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
  });

  it("Keep parked is sent with no note, as before", async () => {
    expect(await answer({ label: KEEP })).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
  });

  it("the advise wake says the waive option needs a note, and only on a card that offers it", () => {
    const wake = (q: OwnerQuestion): string => adviseWakeText(store, { id: 373, questions: [q], payload: {}, requested_at: T0.toISOString(), requesting_session: null } as never, { workspaceId: 1, checkout, manager: "lwm" } as never, "held");
    expect(wake(question())).toContain('"Waive this step" needs a note');
    expect(wake(question("SUP-PUBLISH", ["Push", "Keep local"]))).not.toContain("needs a note");
  });
});

describe("advice that recommends a waiver", () => {
  it("carries a note the owner can edit, and is refused without one", () => {
    expect(checkedPick(question(), 0, { label: WAIVE })).toMatchObject({ ok: false, error: "needs_note" });
    expect(checkedPick(question(), 0, { label: WAIVE, note: "1, 2" })).toMatchObject({ ok: false, error: "needs_note" });
    expect(checkedPick(question(), 0, { label: WAIVE, note: NOTE })).toEqual({ ok: true, pick: { label: WAIVE, note: NOTE } });
    expect(checkedPick(question(), 0, { label: KEEP })).toEqual({ ok: true, pick: { label: KEEP } });
  });

  it("is never taken in one click, note or not", () => {
    expect(oneClickOf([question()], [{ label: WAIVE, note: NOTE }], new Map(), { summary: "", reason: "" }).one_click.ok).toBe(false);
  });
});

describe("a phone channel's card", () => {
  const card = (questions: readonly OwnerQuestion[]): QuestionCard =>
    ({ shape: "questions", kind: "lane_question", ref: "approval:373", questions, extras: [], otherOffered: false, context: { title: "Lane L34 asks: AUT-WAIVE", lines: [], from: "lane L34" } }) as unknown as QuestionCard;
  const draft = (over: Partial<Draft>): Draft => ({ ...EMPTY_DRAFT, ...over });
  const labels = (c: QuestionCard, role: string, view: string, d: Draft): string[] => renderMessage(c, role, view, d, "nonce").message.buttons.flat().map((b) => b.label);

  it("offers no Send for a waiver until it has a note", () => {
    const c = card([question()]);
    const bare = draft({ picks: { 0: [WAIVE] } });
    expect(draftComplete(c, bare)).toBe(false);
    expect(labels(c, "q:0", "confirm", bare)).toEqual(["Add a note", "Back"]);
    expect(renderMessage(c, "q:0", "confirm", bare, "nonce").message.text).toContain("asks again without one");
    const noted = draft({ picks: { 0: [WAIVE] }, notes: { 0: NOTE } });
    expect(draftComplete(c, noted)).toBe(true);
    expect(labels(c, "q:0", "confirm", noted)).toEqual(["Send", "Add a note", "Back"]);
    expect(labels(c, "q:0", "confirm", draft({ picks: { 0: [KEEP] } }))).toEqual(["Send", "Add a note", "Back"]);
    expect(labels(c, "q:0", "confirm", draft({ picks: { 0: [WAIVE] }, declined: true }))).toEqual(["Send", "Back"]);
  });

  it("several questions: the summary offers Send only once the waiver has its note", () => {
    const c = card([question(), { ...question("AUT-PENDING", ["Wait", "Go on"]), question: "Go on?" }]);
    const picks = { 0: [WAIVE], 1: ["Wait"] };
    expect(labels(c, "summary", "pick", draft({ picks }))).toEqual(["Decline"]);
    expect(labels(c, "summary", "pick", draft({ picks, notes: { 0: NOTE } }))).toEqual(["Send", "Decline"]);
  });
});
