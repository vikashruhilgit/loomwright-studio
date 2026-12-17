// D132: how Studio raises, answers and withdraws a run's questions, replayed from run automate-2026-12-17-202218
// (2026-12-17). Every case is a scrubbed fixture from the owner's studio.db (read only):
// - item 2: Manager session 737's first answer to L4's LP-CLARIFY was refused `not_an_option`, and it re-sent the label;
// - items 4 and 5: coordinator 740 relayed L4's LP-SAVE-NOTE ("Save and exit | Discard") as card #233 offering "Save |
//   Discard"; it was no twin of the lane's card #232, and Manager session 744's "Save" and "Save and exit" were both
//   refused `labels_mismatch`, so it escalated to the owner;
// - item 6: nothing withdrew #233 once L4 had its answer, so 740 waited on it for 11 minutes.
// The canUseTool hold itself (relabel, fold, release) is replayed end to end in automate-launch.test.ts (D132), and card
// #231's question-by-question delivery in lane-scope-hold.test.ts (D132).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { relayWithdrawText } from "../src/approvals/replace.js";
import { getApproval, requestApproval } from "../src/approvals/store.js";
import { laneCardOfTwin, laneTwinOf, relabelLaneCopies } from "../src/automate/lane-twin.js";
import { answerRunQuestion, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { pickOption } from "../src/loomwright/gate-catalog.js";
import { relayedOf } from "../src/loomwright/lane-mirror.js";
import { LANE_QUESTION_NOTIFIED_EVENT, notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { ownerQuestionsOf, questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { installRunFiles, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

interface Live {
  readonly run_id: string;
  readonly cards: Record<string, { readonly payload: Record<string, unknown>; readonly requested_at: string }>;
  readonly lane_notified: Record<string, { readonly at?: string; readonly payload: { readonly tool_use_id: string; readonly question: string; readonly header: string; readonly options: string[] } }>;
  readonly session_737_refused: { readonly input: { readonly answer: string }; readonly result: string; readonly accepted_input: { readonly answer: string } };
  readonly session_744_refused: readonly { readonly input: { readonly answer: string }; readonly result: string }[];
}
const LIVE = JSON.parse(readFileSync(new URL("./fixtures/owner-questions/2026-12-17-run-202218-relays.json", import.meta.url), "utf8")) as Live;
const RUN = LIVE.run_id;
const Q233 = ownerQuestionsOf(LIVE.cards["233"]?.payload) as readonly OwnerQuestion[];
const L4_SAVE = LIVE.lane_notified["L4_LP-SAVE-NOTE"]?.payload as Live["lane_notified"][string]["payload"];
const L4_CLARIFY = LIVE.lane_notified["L4_LP-CLARIFY"]?.payload as Live["lane_notified"][string]["payload"];

const MANAGER = "lw-manager";
const T0 = new Date("2026-12-17T15:00:00.000Z");
const T_NOTIFIED = new Date("2026-12-17T15:18:52.137Z");
const T_ASKED = new Date(LIVE.cards["233"]?.requested_at ?? "2026-12-17T15:19:11.123Z");
const T_ANSWERED = new Date("2026-12-17T15:19:11.157Z");
const T_PASS = new Date("2026-12-17T15:24:49.305Z");
/** Loomwright 18.28.0's rows for the gates here (LP-CLARIFY is free text). */
const CATALOG: CatalogRead = { ok: true, version: "18.28.0", rows: parseCatalog(["LP-SAVE-NOTE\thuman-only\tSave and exit|Discard\tp", "LP-CLARIFY\thuman-only\t(free text)\tp"].join("\n")) };
const BRIEF = ".supervisor/jobs/in-progress/2026-12-17-scorecard.md";
const cite = [{ file: BRIEF, quote: "the /verify row always reads unavailable" }];

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
let coord: number;
let laneRun: number;

function session(status = "running"): number {
  return Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, ?, ?)").run(MANAGER, status, checkout).lastInsertRowid);
}

/** The run's coordinator (session 740): a kernel run session (`runLaunchOf`) that coordinates the linked run. */
function coordinator(): number {
  const id = session();
  const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "vikashruhilgit/loomwright", workspace_id: ws, backlog: ".supervisor/requirements/_BACKLOG.md", run_id: RUN } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  return id;
}

/** Lane L4's LP-SAVE-NOTE as the lane-question pass recorded it (event 133335), with its lane card (#232). */
function notifyL4(): number {
  const card = requestApproval(store, { agent: MANAGER, sessionId: null, action: "Lane L4 asks: LP-SAVE-NOTE", payload: { ...LIVE.cards["232"]?.payload, lane_run: laneRun }, source: "tool", notify: false }, T_NOTIFIED).id;
  store
    .prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, 'kernel', ?, ?)")
    .run(T_NOTIFIED.toISOString(), LANE_QUESTION_NOTIFIED_EVENT, coord, JSON.stringify({ ...L4_SAVE, lane_run: laneRun, parent_run_id: RUN, approval_id: card }));
  return card;
}

const holdAsLive = (questions: readonly OwnerQuestion[], at = T_ASKED): number =>
  requestApproval(store, { agent: MANAGER, sessionId: coord, action: questionAction(questions), payload: questionPayload(questions), source: "rail" }, at).id;
const autoOn = (): void => expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: true }, CATALOG, T0)).toEqual({ ok: true });
const wakeText = (ref: string): string | undefined => {
  const p = store.prepare<[string], string>("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(ref);
  return p === undefined ? undefined : (JSON.parse(p) as { text: string }).text;
};

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-d131-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  // A live run file, so the kernel reads a run in this checkout (the Manager's answer path needs one).
  installRunFiles(checkout, "live");
  mkdirSync(join(checkout, ".supervisor", "jobs", "in-progress"), { recursive: true });
  writeFileSync(join(checkout, BRIEF), "# Brief\n\nPer the owner's earlier answer, the /verify row always reads unavailable.\n");
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'vikashruhilgit/loomwright', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, 'LW Manager', 'turtle', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  writeManagerSettings(store.dataDir, MANAGER);
  coord = coordinator();
  laneRun = Number(
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(resolvedPath(checkout), RUN, coord, MANAGER, `/loomwright:automate --resume ${RUN}`, T0.toISOString()).lastInsertRowid,
  );
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("item 2: an answer matches its label leniently, never ambiguously, and the wake names the labels to copy", () => {
  const options = L4_CLARIFY.options;
  const clarify = (): OwnerQuestion[] => [{ question: `L4: ${L4_CLARIFY.question}`, header: "LP-CLARIFY", multiSelect: false, options: options.map((label) => ({ label, description: "" })) }];

  it("session 737's first answer (the label with its reasons appended) is still refused, and the refusal says the reasons go in note", () => {
    expect(options[0]).toBe("Keep slot, always unavailable (Recommended)");
    expect(LIVE.session_737_refused.result).toMatch(/^not_an_option: /);
    autoOn();
    const id = holdAsLive(clarify());
    const out = answerRunQuestion(store, session(), { approval_id: id, answer: LIVE.session_737_refused.input.answer, citations: cite }, CATALOG, T_PASS);
    expect(out).toMatchObject({ ok: false, error: "not_an_option" });
    const message = (out as { message: string }).message;
    for (const o of options) expect(message).toContain(JSON.stringify(o));
    expect(message).toContain("put your reasons in note");
  });

  it("the label without (Recommended), in another case or spacing, is the label (it was refused before)", () => {
    autoOn();
    for (const answer of ["keep slot, always unavailable", "  Keep  slot,   always unavailable  (recommended) ", LIVE.session_737_refused.accepted_input.answer]) {
      expect(pickOption(options, answer), answer).toEqual({ label: "Keep slot, always unavailable (Recommended)" });
    }
    const id = holdAsLive(clarify());
    expect(answerRunQuestion(store, session(), { approval_id: id, answer: "keep slot, always unavailable", citations: cite }, CATALOG, T_PASS)).toMatchObject({ ok: true, answered: "card" });
    expect(getApproval(store, id)?.status).toBe("approved");
  });

  it("an answer that fits two options loosely is refused as ambiguous, never guessed", () => {
    expect(pickOption(["Save", "save"], "SAVE")).toEqual({ error: "ambiguous_option" });
    expect(pickOption(["Save", "save"], "save")).toEqual({ label: "save" });
    autoOn();
    const id = holdAsLive([{ question: "Which?", header: "LP-CLARIFY", multiSelect: false, options: [{ label: "Save", description: "" }, { label: "save", description: "" }] }]);
    expect(answerRunQuestion(store, session(), { approval_id: id, answer: "SAVE", citations: cite }, CATALOG, T_PASS)).toMatchObject({ ok: false, error: "ambiguous_option" });
  });

  it("the card's wake names its labels outside the data fence, quoted exactly, with the reasons-go-in-note rule", () => {
    autoOn();
    const id = holdAsLive(clarify());
    wakeManagersOnRunEvents(store, T_PASS, CATALOG);
    const text = wakeText(`lw-manager-question:${id}`) ?? "";
    const after = text.slice(text.indexOf("RUN_TEXT>>>"));
    expect(after).toContain(`The question's options, to copy exactly as the answer (the label alone; reasons go in note): ${options.map((o) => JSON.stringify(o)).join(", ")}.`);
  });
});

describe("items 4 and 5: a relay with its own labels gets the lane question's labels, so it is the lane's twin and its labels pass", () => {
  it("the live card #233 relays L4's question by text, but offers other labels than L4's", () => {
    expect(Q233[0]?.options.map((o) => o.label)).toEqual(["Save", "Discard"]);
    expect(L4_SAVE.options).toEqual(["Save and exit", "Discard"]);
    expect(relayedOf(Q233[0] as OwnerQuestion, [{ ...L4_SAVE, lane: "L4" }])).toHaveLength(1);
  });

  it("as held live it is no twin, and Manager session 744's two answers are refused labels_mismatch, which its wake now says up front", () => {
    autoOn();
    notifyL4();
    const id = holdAsLive(Q233);
    expect(laneTwinOf(store, id)).toBeUndefined();
    for (const r of LIVE.session_744_refused) {
      expect(r.result).toMatch(/^labels_mismatch: /);
      expect(answerRunQuestion(store, session(), { approval_id: id, answer: r.input.answer, citations: cite }, CATALOG, T_PASS)).toMatchObject({ ok: false, error: "labels_mismatch" });
    }
    wakeManagersOnRunEvents(store, T_PASS, CATALOG);
    expect(wakeText(`lw-manager-question:${id}`)).toContain(`The kernel won't take an answer to this card: the options of LP-SAVE-NOTE are not the catalog's labels for that code, so every answer is refused labels_mismatch. Don't try one: call kernel_run_question_escalate with approval_id ${id} and ground "cannot_answer"`);
  });

  it("held now, it offers L4's labels: it is L4's twin, folded into card #232, woken for by nobody, and its labels are the catalog's", () => {
    autoOn();
    const laneCard = notifyL4();
    const relabel = relabelLaneCopies(store, coord, Q233, T_ASKED);
    expect(relabel.relabeled).toEqual([{ question: 0, lane_run: laneRun, lane: "L4", tool_use_id: L4_SAVE.tool_use_id, offered: ["Save", "Discard"], labels: ["Save and exit", "Discard"] }]);
    expect(relabel.questions[0]?.options).toEqual([
      { label: "Save and exit", description: "Save the brief with the open MEDIUM note carried as deferred." },
      { label: "Discard", description: "Discard the brief." },
    ]);
    expect(relabel.questions[0]?.question).toBe(Q233[0]?.question);
    const id = holdAsLive(relabel.questions);
    expect(laneTwinOf(store, id)).toEqual({ laneRun, lane: "L4", toolUseId: L4_SAVE.tool_use_id });
    expect(laneCardOfTwin(store, id)).toBe(laneCard);
    wakeManagersOnRunEvents(store, T_PASS, CATALOG);
    expect(wakeText(`lw-manager-question:${id}`)).toBeUndefined();
    // Had it been answered on its own, 744's label would now pass the catalog check.
    expect(answerRunQuestion(store, session(), { approval_id: id, answer: "Save and exit", citations: cite }, CATALOG, T_PASS)).toMatchObject({ ok: true });
  });

  it("a question of the coordinator's own (asked before the lane asked it), or one that names the lane only, keeps its own labels", () => {
    notifyL4();
    expect(relabelLaneCopies(store, coord, Q233, new Date(T_NOTIFIED.getTime() - 1000)).relabeled).toEqual([]);
    const named: OwnerQuestion = { question: "L4 wants to save its brief. Save it?", header: "LP-SAVE-NOTE", multiSelect: false, options: [{ label: "Save", description: "" }, { label: "Discard", description: "" }] };
    expect(relabelLaneCopies(store, coord, [named], T_ASKED).relabeled).toEqual([]);
  });
});

describe("item 6: a held relay is withdrawn once its lane question is answered elsewhere, and its call is told the lane's answer", () => {
  let inbox: unknown[];
  const run: ScriptRun = async (_script, args) => {
    if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify({ schema_version: 1, parent_run_id: RUN, questions: inbox })}\n`, stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const deps = (at: Date) => ({ run, installOf: (id: number) => (id === coord ? "/lw-install" : undefined), now: () => at });
  const answerFile = (label: string): void => {
    const dir = join(lanesRootOf(resolvedPath(checkout), RUN), "L4", ".supervisor", "inbox", "answers");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${L4_SAVE.tool_use_id}.json`), JSON.stringify({ answers: { [L4_SAVE.question]: label }, note: null, source: "human", via: "studio-manager", at: T_ANSWERED.toISOString() }));
  };

  beforeEach(() => {
    inbox = [{ lane: "L4", tool_use_id: L4_SAVE.tool_use_id, question: L4_SAVE.question, asked_at: "2026-12-17T15:18:40Z", header: "LP-SAVE-NOTE", options: L4_SAVE.options }];
  });

  it("the live card as held (Save | Discard): the Manager answered L4 (session 743), and the next pass withdraws #233 with that answer", async () => {
    notifyL4();
    const id = holdAsLive(Q233);
    await notifyLaneQuestions(store, deps(T_ASKED));
    expect(getApproval(store, id)?.status).toBe("pending");
    store
      .prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'lane_answered', 'kernel', ?, ?)")
      .run(T_ANSWERED.toISOString(), coord, JSON.stringify({ by: MANAGER, answered_by: { role: "manager", agent: MANAGER, mode: "auto" }, via: "studio-manager", lane_run: laneRun, parent_run_id: RUN, lane: "L4", tool_use_id: L4_SAVE.tool_use_id, label: "Save and exit", ok: true }));
    answerFile("Save and exit");
    inbox = [];
    await notifyLaneQuestions(store, deps(T_PASS));
    expect(getApproval(store, id)).toMatchObject({ status: "denied", decided_by: "kernel" });
    const decided = JSON.parse(store.prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'approval_decided' AND json_extract(payload_json, '$.id') = ?").pluck().get(id) as string) as Record<string, unknown>;
    expect(decided).toMatchObject({ withdrawn_question: "relayed_lane_question_answered", relayed_lane: { parent_run_id: RUN, lane: "L4", tool_use_id: L4_SAVE.tool_use_id, label: "Save and exit", by: MANAGER } });
    // What coordinator 740's held AskUserQuestion is told (canUseTool reads it when the card leaves pending).
    expect(relayWithdrawText(store, id)).toBe(`This question relayed lane L4's question ${L4_SAVE.tool_use_id}, which was already answered with "Save and exit" by ${MANAGER}, so Studio withdrew this card. The lane has its answer: don't ask it again and don't run lane-answer for it.`);
    // No later wake starts for it: the card is no longer pending.
    autoOn();
    wakeManagersOnRunEvents(store, T_PASS, CATALOG);
    expect(wakeText(`lw-manager-question:${id}`)).toBeUndefined();
  });

  it("held now (L4's labels), it closes as answered with the lane's answer, which the held call gets", async () => {
    notifyL4();
    const id = holdAsLive(relabelLaneCopies(store, coord, Q233, T_ASKED).questions);
    answerFile("Save and exit");
    inbox = [];
    await notifyLaneQuestions(store, deps(T_PASS));
    expect(getApproval(store, id)).toMatchObject({ status: "approved", decision: "once" });
    const decided = JSON.parse(store.prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'approval_decided' AND json_extract(payload_json, '$.id') = ?").pluck().get(id) as string) as Record<string, unknown>;
    expect(decided).toMatchObject({ withdrawn_question: "lane_question_answered", answers: { [Q233[0]?.question as string]: "Save and exit" }, lane_twin_of: { lane: "L4" } });
  });

  it("a relay whose lane question left with no answer (lane removed) is withdrawn as gone", async () => {
    notifyL4();
    const id = holdAsLive(Q233);
    inbox = [];
    await notifyLaneQuestions(store, deps(T_PASS));
    expect(getApproval(store, id)).toMatchObject({ status: "denied", decided_by: "kernel" });
    expect(relayWithdrawText(store, id)).toMatch(/which the lane no longer asks/);
  });

  it("while the lane still asks, the relay stays pending", async () => {
    notifyL4();
    const id = holdAsLive(Q233);
    await notifyLaneQuestions(store, deps(T_PASS));
    expect(getApproval(store, id)?.status).toBe("pending");
  });
});
