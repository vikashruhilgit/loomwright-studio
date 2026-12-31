// D140: the follow-ups D132 left (Studio PR #519), replayed from run automate-2026-12-17-202218 (2026-12-17). Every case
// starts from a scrubbed fixture of the owner's studio.db (read only):
// - item 1: the owner answered coordinator 740's card #233 "Save"; 740's own `lane-answer` six seconds later was recorded
//   as the Manager's (event 133503). The gate replay (with and without the kernel's sender) is in
//   coordinator-wave-replay.test.ts (D140); here, a Manager-decided relay of card #231's L1 hold gets the Manager's flags.
// - item 2: card #231 relayed L2's LP-RULE-OVR and the AUT-OVERLAP holds of L3 and L1, and nothing withdrew it as a whole.
//   The hold-to-withdraw replay through the real kernel is in automate-launch.test.ts (D140); here, the card stays while
//   any one of its lanes still asks, and a card with a question of the coordinator's own is never withdrawn whole.
// - item 4: in auto mode every coordinator card notified the owner at once, though the Manager answered each of the 19 it
//   decided within 84 seconds (median 28 s); the notice now waits `QUESTION_NOTICE_DEFER_MS` and goes out only if the card
//   is still pending then.
// - item 3: a relay of one part of a several-part lane question was never relabelled, withdrawn or credited to its
//   decider. No live run had one: the several-part question here joins L4's two live questions (LP-SAVE-NOTE and
//   LP-CLARIFY) into one, as Loomwright's S10 inbox lists a several-part question.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { relayWithdrawText } from "../src/approvals/replace.js";
import { APPROVAL_NOTICE_RELEASED_EVENT, decideApproval, getApproval, releaseDeferredNotices, requestApproval } from "../src/approvals/store.js";
import { OWNER_QUESTION_RELAYS_EVENT, relabelLaneCopies } from "../src/automate/lane-twin.js";
import { QUESTION_NOTICE_DEFER_MS, managerAnswersInAutoMode, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import { wakeManagersDueWork } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { relaySentNote, sendRelayedCardAnswer } from "../src/loomwright/lane-card.js";
import { LANE_QUESTION_NOTIFIED_EVENT, answerLane, heldScopesOf, notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { laneAnswerRelayOf, ownerClaimDenial, recordLaneAnswerRelay, relayedCardOf } from "../src/sessions/lane-answer-relay.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

interface LaneNotified {
  readonly tool_use_id: string;
  readonly question: string;
  readonly header: string;
  readonly options: string[];
}
const LIVE = JSON.parse(readFileSync(new URL("./fixtures/owner-questions/2026-12-17-run-202218-relays.json", import.meta.url), "utf8")) as {
  readonly run_id: string;
  readonly cards: Record<string, { readonly payload: Record<string, unknown> }>;
  readonly lane_notified: Record<string, { readonly payload: LaneNotified }>;
  readonly session_740_held: { readonly card_231: { readonly questions: OwnerQuestion[] } };
  readonly session_740_relay_bash: string[];
};
const RUN = LIVE.run_id;
const L4_SAVE = LIVE.lane_notified["L4_LP-SAVE-NOTE"]?.payload as LaneNotified;
const L4_CLARIFY = LIVE.lane_notified["L4_LP-CLARIFY"]?.payload as LaneNotified;
const Q231 = LIVE.session_740_held.card_231.questions;
const MANAGER = "lw-manager";
const OWNER_CMD = `/loomwright:automate --resume ${RUN}`;
const T_NOTIFIED = new Date("2026-12-17T15:18:52.137Z");
const T_ASKED = new Date("2026-12-17T15:19:11.123Z");
const T_DECIDED = new Date("2026-12-17T15:30:20.148Z");
const T_PASS = new Date("2026-12-17T15:31:00.000Z");
/** The S10 lane question: L4's two live questions as the two parts of one. */
const TWO_PART_ID = "toolu_d140_two_part";

let tmp: string;
let store: Store;
let checkout: string;
let install: string;
let coord: number;
let laneRun: number;
let ws: number;
let inbox: unknown[];
let calls: { args: readonly string[]; input: string | undefined }[];

const run: ScriptRun = async (_script, args, opts) => {
  calls.push({ args, input: opts?.input });
  if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify({ schema_version: 1, parent_run_id: RUN, questions: inbox })}\n`, stderr: "" };
  if (args[0] === "lane-answer") {
    const lane = (args[1] as string).split("/").pop() as string;
    inbox = inbox.filter((q) => !((q as { lane: string }).lane === lane && (q as { tool_use_id: string }).tool_use_id === args[2]));
    return { code: 0, stdout: `lane-answer: ${lane} — ok\n`, stderr: "" };
  }
  return { code: 1, stdout: "", stderr: "unexpected" };
};
const deps = (at: Date) => ({ run, installOf: (id: number) => (id === coord ? install : undefined), envOf: () => ({ PATH: "/usr/bin" }), now: () => at });
const laneDir = (lane: string): string => `${lanesRootOf(resolvedPath(checkout), RUN)}/${lane}`;
const events = (kind: string): Record<string, unknown>[] => (store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind) as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d140-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  install = join(tmp, "lw", "18.28.0");
  mkdirSync(join(install, ".claude-plugin"), { recursive: true });
  writeFileSync(join(install, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "loomwright", version: "18.28.0" }));
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'vikashruhilgit/loomwright', ?, ?)").run(checkout, T_NOTIFIED.toISOString(), T_NOTIFIED.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, 'LW Manager', 'turtle', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T_NOTIFIED.toISOString());
  // The run's coordinator (session 740): a kernel run session that coordinates the linked run.
  coord = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(MANAGER, checkout).lastInsertRowid);
  const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "vikashruhilgit/loomwright", workspace_id: ws, backlog: ".supervisor/requirements/_BACKLOG.md", run_id: RUN } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: coord }));
  laneRun = Number(
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(resolvedPath(checkout), RUN, coord, MANAGER, OWNER_CMD, T_NOTIFIED.toISOString()).lastInsertRowid,
  );
  inbox = [];
  calls = [];
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** The notified record of a lane question, as the lane-question pass writes it. */
function notify(lane: string, toolUseId: string, part: LaneNotified, parts?: readonly LaneNotified[]): void {
  store
    .prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, 'kernel', ?, ?)")
    .run(
      T_NOTIFIED.toISOString(),
      LANE_QUESTION_NOTIFIED_EVENT,
      coord,
      JSON.stringify({ lane_run: laneRun, parent_run_id: RUN, lane, tool_use_id: toolUseId, header: part.header, question: part.question, options: part.options, ...(parts === undefined ? {} : { parts: parts.map((p) => ({ header: p.header, question: p.question, options: p.options })) }) }),
    );
}

/** A card held as the canUseTool hold now holds it: relabelled, with the relays it records. */
function hold(questions: readonly OwnerQuestion[], scopes: Parameters<typeof relabelLaneCopies>[4] = []): { id: number; questions: OwnerQuestion[] } {
  const held = relabelLaneCopies(store, coord, questions, T_ASKED, scopes);
  const id = requestApproval(store, { agent: MANAGER, sessionId: coord, action: questionAction(held.questions), payload: questionPayload(held.questions), source: "rail" }, T_ASKED).id;
  if (held.relays.length > 0) {
    store
      .prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, 'kernel', ?, ?)")
      .run(T_ASKED.toISOString(), OWNER_QUESTION_RELAYS_EVENT, coord, JSON.stringify({ approval_id: id, questions: held.questions.length, relays: held.relays }));
  }
  return { id, questions: held.questions };
}

const savePart: OwnerQuestion = { question: `L4: ${L4_SAVE.question}`, header: L4_SAVE.header, multiSelect: false, options: [{ label: "Save", description: "Keep it." }, { label: "Discard", description: "" }] };
const clarifyPart: OwnerQuestion = { question: `L4: ${L4_CLARIFY.question}`, header: L4_CLARIFY.header, multiSelect: false, options: L4_CLARIFY.options.map((label) => ({ label, description: "" })) };

describe("item 3: a relay of one part of a several-part lane question", () => {
  beforeEach(() => notify("L4", TWO_PART_ID, L4_SAVE, [L4_SAVE, L4_CLARIFY]));

  it("is relabelled from its own part (the labels lane-answer takes for that part), and records which part it relays", () => {
    const out = relabelLaneCopies(store, coord, [savePart], T_ASKED);
    expect(out.questions[0]?.options).toEqual([
      { label: "Save and exit", description: "Keep it." },
      { label: "Discard", description: "" },
    ]);
    expect(out.relabeled).toEqual([{ question: 0, lane_run: laneRun, lane: "L4", tool_use_id: TWO_PART_ID, part: 0, offered: ["Save", "Discard"], labels: ["Save and exit", "Discard"] }]);
    expect(out.relays).toEqual([{ question: 0, lane_run: laneRun, lane: "L4", tool_use_id: TWO_PART_ID, part: 0 }]);
  });

  it("is withdrawn once its lane question is answered elsewhere, told its own part's answer, and stays while the lane asks", async () => {
    const { id } = hold([savePart]);
    inbox = [{ lane: "L4", tool_use_id: TWO_PART_ID, question: L4_SAVE.question, header: L4_SAVE.header, asked_at: "2026-12-17T15:18:40Z", options: L4_SAVE.options, parts: [L4_SAVE, L4_CLARIFY] }];
    await notifyLaneQuestions(store, deps(T_PASS));
    expect(getApproval(store, id)?.status).toBe("pending");
    const dir = join(laneDir("L4"), ".supervisor", "inbox", "answers");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${TWO_PART_ID}.json`), JSON.stringify({ answers: { [L4_SAVE.question]: "Save and exit", [L4_CLARIFY.question]: L4_CLARIFY.options[0] }, note: null, source: "human", via: "studio", at: T_DECIDED.toISOString() }));
    inbox = [];
    await notifyLaneQuestions(store, deps(T_PASS));
    expect(getApproval(store, id)).toMatchObject({ status: "denied", decided_by: "kernel" });
    expect(relayWithdrawText(store, id)).toBe(`This question relayed lane L4's question ${TWO_PART_ID}, which was already answered with "Save and exit", so Studio withdrew this card. The lane has its answer: don't ask it again and don't run lane-answer for it.`);
  });

  it("parts relayed on separate cards, all decided by the owner, credit the owner on the coordinator's lane-answer; mixed deciders credit nobody's card", () => {
    const a = hold([savePart]);
    const b = hold([clarifyPart]);
    decideApproval(store, { id: a.id, decision: "once", by: "owner", answers: { [savePart.question]: "Save and exit" } }, T_DECIDED);
    decideApproval(store, { id: b.id, decision: "once", by: "owner", answers: { [clarifyPart.question]: L4_CLARIFY.options[0] } }, new Date(T_DECIDED.getTime() + 1000));
    const stdin = JSON.stringify({ answers: { "0": "Save and exit", "1": L4_CLARIFY.options[0] } });
    const command = `echo '${stdin}' | bash ${install}/scripts/automate-lanes.sh lane-answer ${laneDir("L4")} ${TWO_PART_ID} --owner-command '${OWNER_CMD}'`;
    mkdirSync(laneDir("L4"), { recursive: true });
    const relay = laneAnswerRelayOf(store, command);
    expect(relay?.call.labels).toEqual(["Save and exit", L4_CLARIFY.options[0]]);
    expect(relayedCardOf(store, coord, relay!)).toEqual({ approval_id: b.id, decided_by: "owner", answered_by: { role: "owner", agent: null, mode: null }, questions: [0] });
    recordLaneAnswerRelay(store, coord, MANAGER, relay!, T_PASS.toISOString());
    expect(events("lane_answer_relayed").at(-1)).toMatchObject({ by: "owner", approval_id: b.id, answered_by: { role: "owner", session: coord } });
    // Had the Manager decided one part, no one card's decider chose the whole answer: the session's own, as before.
    store.prepare("UPDATE approvals SET decided_by = ? WHERE id = ?").run(MANAGER, a.id);
    expect(relayedCardOf(store, coord, relay!)).toBeUndefined();
  });
});

describe("item 1: a relay of a Manager-decided card's answer is sent with the Manager's flags", () => {
  it("card #231's L1 hold, relayed by coordinator 740, goes out --via studio-manager --answered-by 'manager, auto mode'", async () => {
    // The card as the hold now records it: each question names the lane question it relays.
    const holdKey = (q: OwnerQuestion): string => ["2026-12-17T15:14:47Z", q.header, ...q.options.map((o) => o.label)].join("|");
    const scope = (lane: string, q: OwnerQuestion) => ({ lane_run: laneRun, lane, hold_key: holdKey(q), header: q.header, question: q.question, options: q.options.map((o) => o.label) });
    notify("L2", (LIVE.lane_notified["L2_LP-RULE-OVR"]?.payload as LaneNotified).tool_use_id, LIVE.lane_notified["L2_LP-RULE-OVR"]?.payload as LaneNotified);
    const card = hold(Q231, [scope("L3", Q231[1] as OwnerQuestion), scope("L1", Q231[2] as OwnerQuestion)]);
    expect(events(OWNER_QUESTION_RELAYS_EVENT)[0]?.relays).toHaveLength(3);
    const answers = Object.fromEntries(Q231.map((q, i) => [q.question, ["honor-rule (Recommended)", "Serialize", "Continue in parallel"][i] as string]));
    decideApproval(store, { id: card.id, decision: "once", by: MANAGER, answeredBy: { role: "manager", agent: MANAGER, mode: "auto" }, answers }, T_DECIDED);
    // The live relay command, on this test's install and lanes.
    mkdirSync(laneDir("L1"), { recursive: true });
    const command = (LIVE.session_740_relay_bash[0] as string).replace("<install>", install).replace(`<lanes>/${RUN}/L1`, laneDir("L1"));
    const relay = laneAnswerRelayOf(store, command);
    const found = relayedCardOf(store, coord, relay!);
    // Question 3 (L1's) is the one the record names; question 2 also names L1 in its text, but relays L3.
    expect(found).toEqual({ approval_id: card.id, decided_by: MANAGER, answered_by: { role: "manager", agent: MANAGER, mode: "auto" }, questions: [2] });
    inbox = [{ lane: "L1", tool_use_id: "scope_hold", question: Q231[2]?.question, header: "AUT-OVERLAP", asked_at: "2026-12-17T15:14:47Z", options: Q231[2]?.options.map((o) => o.label) }];
    const relayInput = { lane_run: laneRun, parent_run_id: RUN, lane: "L1", tool_use_id: "scope_hold", labels: ["Continue in parallel"], ...found! };
    const sent = await sendRelayedCardAnswer(store, coord, relayInput, deps(T_PASS));
    expect(sent.kind).toBe("delivered");
    expect(calls.filter((c) => c.args[0] === "lane-answer").map((c) => c.args)).toEqual([
      ["lane-answer", laneDir("L1"), "scope_hold", "--owner-command", OWNER_CMD, "--via", "studio-manager", "--answered-by", "manager, auto mode"],
    ]);
    expect(events("lane_answered").at(-1)).toMatchObject({ by: MANAGER, approval_id: card.id, answered_by: { role: "manager", agent: MANAGER, mode: "auto" }, lane: "L1", label: "Continue in parallel" });
    expect(relaySentNote(relayInput, sent)).toMatch(new RegExp(`^kernel_relay: this lane-answer carries ${MANAGER}'s answer on card #${card.id}, so Studio sent it to lane L1's question scope_hold itself`));
    // Sent again (the coordinator retries): Loomwright no longer lists it, so nothing more is sent.
    expect(await sendRelayedCardAnswer(store, coord, relayInput, deps(T_PASS))).toMatchObject({ kind: "already_answered", label: "Continue in parallel", by: MANAGER });
    expect(calls.filter((c) => c.args[0] === "lane-answer")).toHaveLength(1);
  });
});

describe("item 2: a card relaying several lanes' questions", () => {
  const holdKey = (q: OwnerQuestion): string => ["2026-12-17T15:14:47Z", q.header, ...q.options.map((o) => o.label)].join("|");
  const scope = (lane: string, q: OwnerQuestion) => ({ lane_run: laneRun, lane, hold_key: holdKey(q), header: q.header, question: q.question, options: q.options.map((o) => o.label) });
  const L2 = LIVE.lane_notified["L2_LP-RULE-OVR"]?.payload as LaneNotified;
  const asHeld = (lane: string, q: OwnerQuestion) => ({ lane, tool_use_id: "scope_hold", question: q.question, header: q.header, asked_at: "2026-12-17T15:14:47Z", options: q.options.map((o) => o.label) });

  it("the hold reads a held lane's question from the inbox (scope gates only, on an install that answers them)", async () => {
    inbox = [asHeld("L3", Q231[1] as OwnerQuestion), { ...asHeld("L9", Q231[1] as OwnerQuestion), question: "L9 waits for L8 (Serialize): L8 holds selvedge/README.md." }];
    const scopes = await heldScopesOf(store, coord, deps(T_ASKED));
    expect(scopes.map((x) => x.lane)).toEqual(["L3"]);
    expect(scopes[0]).toEqual(scope("L3", Q231[1] as OwnerQuestion));
    expect(await heldScopesOf(store, coord + 1, deps(T_ASKED))).toEqual([]);
  });

  it("stays while any lane it relays still asks, and is withdrawn once all are settled, with an event naming each", async () => {
    notify("L2", L2.tool_use_id, L2);
    const { id } = hold(Q231, [scope("L3", Q231[1] as OwnerQuestion), scope("L1", Q231[2] as OwnerQuestion)]);
    inbox = [asHeld("L1", Q231[2] as OwnerQuestion)];
    await notifyLaneQuestions(store, deps(T_PASS));
    expect(getApproval(store, id)?.status).toBe("pending");
    inbox = [];
    await notifyLaneQuestions(store, deps(T_PASS));
    expect(getApproval(store, id)).toMatchObject({ status: "denied", decided_by: "kernel" });
    expect(events("approval_decided").at(-1)).toMatchObject({
      id,
      withdrawn_question: "relayed_lane_questions_settled",
      relayed_lanes: [
        { question: 1, lane: "L2", tool_use_id: L2.tool_use_id, label: null, by: null },
        { question: 2, lane: "L3", tool_use_id: "scope_hold", label: null, by: null },
        { question: 3, lane: "L1", tool_use_id: "scope_hold", label: null, by: null },
      ],
    });
    expect(relayWithdrawText(store, id)).toContain("question 3 relayed lane L1's question scope_hold, which the lane no longer asks (no answer recorded)");
  });

  it("a card with a question of the coordinator's own is never withdrawn whole: the coordinator needs that answer", async () => {
    notify("L2", L2.tool_use_id, L2);
    const own: OwnerQuestion = { question: "Run the wave build now?", header: "AUT-WAVE", multiSelect: false, options: [{ label: "Build", description: "" }, { label: "Wait", description: "" }] };
    const { id } = hold([Q231[0] as OwnerQuestion, own]);
    expect(events(OWNER_QUESTION_RELAYS_EVENT)[0]).toMatchObject({ questions: 2, relays: [{ question: 0, lane: "L2" }] });
    inbox = [];
    await notifyLaneQuestions(store, deps(T_PASS));
    expect(getApproval(store, id)?.status).toBe("pending");
  });
});

describe("item 4: a card the Manager answers in auto mode notifies the owner only if it is still pending after the deferral", () => {
  const notices = (id: number): number => store.prepare<[string], number>("SELECT COUNT(*) FROM notifications WHERE source = 'kernel:approval' AND title LIKE ?").pluck().get(`Approval ${id}:%`) as number;
  const autoOn = (on: boolean): void => {
    expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: on }, { ok: true, version: "18.28.0", rows: parseCatalog("LP-SAVE-NOTE\thuman-only\tSave and exit|Discard\tp") }, T_NOTIFIED)).toEqual({ ok: true });
  };
  const askAt = (at: Date): number =>
    requestApproval(store, { agent: MANAGER, sessionId: coord, action: questionAction([savePart]), payload: questionPayload([savePart]), source: "rail", ...(managerAnswersInAutoMode(store, coord) ? { noticeAfter: new Date(at.getTime() + QUESTION_NOTICE_DEFER_MS) } : {}) }, at).id;

  it("the hold defers only for a run of a project whose Manager has auto mode on and every answer tool", () => {
    expect(managerAnswersInAutoMode(store, coord)).toBe(false);
    autoOn(true);
    expect(managerAnswersInAutoMode(store, coord)).toBe(false);
    writeManagerSettings(store.dataDir, MANAGER);
    expect(managerAnswersInAutoMode(store, coord)).toBe(true);
    autoOn(false);
    expect(managerAnswersInAutoMode(store, coord)).toBe(false);
    // A session that is no run of the project: never deferred.
    expect(managerAnswersInAutoMode(store, coord + 99)).toBe(false);
  });

  it("answered by the Manager in time: the owner is never notified; still pending after the bound: notified once, by the due work", async () => {
    writeManagerSettings(store.dataDir, MANAGER);
    autoOn(true);
    const answered = askAt(T_ASKED);
    const waiting = askAt(T_ASKED);
    expect(notices(answered)).toBe(0);
    expect(notices(waiting)).toBe(0);
    // The Manager answers the first within its live median.
    decideApproval(store, { id: answered, decision: "once", by: MANAGER, answeredBy: { role: "manager", agent: MANAGER, mode: "auto" }, answers: { [savePart.question]: "Save" } }, new Date(T_ASKED.getTime() + 28_000));
    // Before the bound, nothing.
    expect(releaseDeferredNotices(store, new Date(T_ASKED.getTime() + QUESTION_NOTICE_DEFER_MS - 1))).toBe(0);
    // At the bound, through the due work every pass runs: the pending card is notified, the answered one never.
    const ctx = { store, now: () => new Date(T_ASKED.getTime() + QUESTION_NOTICE_DEFER_MS) } as unknown as Parameters<typeof wakeManagersDueWork>[0];
    await wakeManagersDueWork(ctx);
    expect(notices(waiting)).toBe(1);
    expect(notices(answered)).toBe(0);
    // Once: a later pass adds nothing.
    await wakeManagersDueWork(ctx);
    expect(notices(waiting)).toBe(1);
    expect(events(APPROVAL_NOTICE_RELEASED_EVENT)).toEqual([{ id: waiting }]);
  });

  it("turning auto mode off never leaves a deferred card unannounced; one the Manager escalated meanwhile gets no second notice", () => {
    writeManagerSettings(store.dataDir, MANAGER);
    autoOn(true);
    const kept = askAt(T_ASKED);
    const escalated = askAt(T_ASKED);
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'run_question_escalated', 'kernel', ?, ?)").run(T_ASKED.toISOString(), coord, JSON.stringify({ approval_id: escalated, by: MANAGER, ground: "cannot_answer" }));
    autoOn(false);
    expect(releaseDeferredNotices(store, new Date(T_ASKED.getTime() + QUESTION_NOTICE_DEFER_MS))).toBe(1);
    expect(notices(kept)).toBe(1);
    expect(notices(escalated)).toBe(0);
    expect(events(APPROVAL_NOTICE_RELEASED_EVENT)).toEqual([{ id: kept }, { id: escalated, skipped: "escalated" }]);
  });

  it("with auto mode off the card notifies at once, as before", () => {
    const id = askAt(T_ASKED);
    expect(notices(id)).toBe(1);
  });
});

// Loomwright 19.5.3 (loomwright#1373) tells a lane who answered, on every question, and "who answered was not recorded"
// when nobody says. An older one refuses the flag on an ordinary question.
describe("who answered goes to Loomwright with every answer", () => {
  const TOOL = "toolu_who_answered";
  const HOLD = { lane: "L1", tool_use_id: "scope_hold", question: Q231[2]?.question, header: "AUT-OVERLAP", asked_at: "2026-12-17T15:14:47Z", options: Q231[2]?.options.map((o) => o.label) };
  const ASK = { lane: "L4", tool_use_id: TOOL, question: L4_SAVE.question, header: L4_SAVE.header, asked_at: "2026-12-17T15:18:40Z", options: L4_SAVE.options };
  const onVersion = (version: string): void => writeFileSync(join(install, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "loomwright", version }));
  const sentBy = async (q: typeof ASK | typeof HOLD, label: string, over: Record<string, unknown> = {}): Promise<string | undefined> => {
    inbox = [q];
    calls = [];
    expect(await answerLane(store, checkout, { parent_run_id: RUN, lane: q.lane, tool_use_id: q.tool_use_id, label }, { ...deps(T_PASS), ...over })).toMatchObject({ ok: true });
    const args = calls.find((c) => c.args[0] === "lane-answer")?.args ?? [];
    return args.includes("--answered-by") ? args[args.indexOf("--answered-by") + 1] : undefined;
  };
  const auto = { by: MANAGER, answeredBy: { role: "manager", agent: MANAGER, mode: "auto" } };
  const standing = { by: "owner", answeredBy: { role: "owner", agent: null, mode: null, standing: 7 } };

  it("19.5.3 and later: the owner by name, on an ordinary question and on a held lane", async () => {
    for (const version of ["19.5.3", "19.6.0", "20.0.0"]) {
      onVersion(version);
      expect(await sentBy(ASK, "Save and exit"), version).toBe("owner");
      expect(await sentBy(HOLD, "Continue in parallel"), version).toBe("owner");
    }
    // The owner's standing answer is the owner's own (D120).
    expect(await sentBy(ASK, "Save and exit", standing)).toBe("owner");
  });

  it("19.5.3: the Manager and an agent in Studio's words, never the owner, also when only their name is known", async () => {
    onVersion("19.5.3");
    expect(await sentBy(ASK, "Save and exit", auto)).toBe("manager, auto mode");
    expect(await sentBy(HOLD, "Continue in parallel", auto)).toBe("manager, auto mode");
    expect(await sentBy(ASK, "Save and exit", { by: MANAGER })).toBe("manager");
    expect(events("lane_answered").at(-1)).toMatchObject({ by: MANAGER, answered_by: { role: "manager", agent: MANAGER } });
    // Studio's record names nobody: Loomwright is told nobody.
    expect(await sentBy(ASK, "Save and exit", { by: "kernel" })).toBeUndefined();
    expect(events("lane_answered").at(-1)).not.toHaveProperty("answered_by");
  });

  it("before 19.5.3: nothing on an ordinary question, and on a held lane only somebody who isn't the owner", async () => {
    for (const version of ["18.28.0", "19.5.2"]) {
      onVersion(version);
      expect(await sentBy(ASK, "Save and exit"), version).toBeUndefined();
      expect(await sentBy(ASK, "Save and exit", auto), version).toBeUndefined();
      expect(await sentBy(HOLD, "Continue in parallel"), version).toBeUndefined();
      expect(await sentBy(HOLD, "Continue in parallel", auto), version).toBe("manager, auto mode");
    }
  });

  it("a session can't call its own answer the owner's: only a card the owner decided makes it theirs", () => {
    notify("L4", TOOL, L4_SAVE);
    mkdirSync(laneDir("L4"), { recursive: true });
    const relay = (flags: string) => laneAnswerRelayOf(store, `bash ${install}/scripts/automate-lanes.sh lane-answer ${laneDir("L4")} ${TOOL} --owner-command '${OWNER_CMD}' --answer 'Save and exit'${flags}`)!;
    expect(ownerClaimDenial(store, coord, relay(" --answered-by owner"))).toMatch(/^not_the_owners_answer: .*without --answered-by owner/);
    expect(ownerClaimDenial(store, coord, relay(" --answered-by=owner"))).toMatch(/^not_the_owners_answer/);
    // The last one is the one Loomwright reads.
    expect(ownerClaimDenial(store, coord, relay(" --answered-by manager --answered-by owner"))).toMatch(/^not_the_owners_answer/);
    expect(ownerClaimDenial(store, coord, relay(" --answered-by manager"))).toBeUndefined();
    expect(ownerClaimDenial(store, coord, relay(""))).toBeUndefined();
    const card = hold([savePart]);
    decideApproval(store, { id: card.id, decision: "once", by: "owner", answers: { [savePart.question]: "Save and exit" } }, T_DECIDED);
    expect(ownerClaimDenial(store, coord, relay(" --answered-by owner"))).toBeUndefined();
  });
});
