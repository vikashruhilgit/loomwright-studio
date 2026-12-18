// Item 11, seen live 2026-12-12 in automate-2026-12-09-005520: lane L8 asked AUT-DISMISS. Studio held its card (#136, no
// session) and the coordinator (lw-manager, session 494) asked the owner the same question as its own card (#137), with
// the lane's text trimmed of each "— draft <file>.md". The owner answered on the Lanes tab ("Fix selected on this PR",
// note "1, 3"). Then:
// - the inbox pass closed #136 as `denied` / `deny` by the kernel, so History and the audit log showed the answer as a
//   deny (and, closing it 5 s before Studio's own `lane_answered` record, said it was answered outside Studio);
// - #137 stayed `pending`, so the coordinator waited on a question the lane already had answered.
// Both cards now close as answered with the lane's answer, and Studio sends nothing more. Never a real Loomwright.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { relayWithdrawText } from "../src/approvals/replace.js";
import { approvalView, decideApproval, getApproval, requestApproval } from "../src/approvals/store.js";
import type { ApprovalView } from "../src/approvals/store.js";
import { cardDeliveryNote, deliverCardAnswer, laneCardsOf, settleLaneCards } from "../src/loomwright/lane-card.js";
import { restates } from "../src/loomwright/lane-mirror.js";
import { answerLane, notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptResult, ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

/** The live order: lane L8 asks and is notified, the coordinator asks its copy, the owner answers, the inbox is read. */
const T_NOTIFIED = new Date("2026-12-11T21:58:37.959Z");
const T_ASKED = new Date("2026-12-11T21:58:49.692Z");
const T_ANSWERED = new Date("2026-12-12T03:04:24.000Z");
const T0 = new Date("2026-12-12T03:04:29.000Z");
/** The kernel's clock in a test: moved on as the live run moved. */
let clock = T_NOTIFIED;
const RUN = "automate-2026-12-09-005520";
const ID = "toolu_018JRr2tnkE25BmhYHRny73o";
const OPTIONS = ["Fix none (follow-up all)", "Fix all listed on this PR", "Fix selected on this PR"];
const DRAFT = "automate-2026-12-09-005520-L8--2026-12-03-190512-host-limits-from-one-entry-point-pin-rule-ca2ddd--dismissed";
const TITLES = [
  "Dismissed finding: janitor-report.sh --root=/path (equals form) is not exempted and reads manual_only instead of null",
  "Dismissed finding: Host-limit rule is advisory with no runtime enforcement behind most entries; possible duplicate toke",
  "Dismissed finding: HOST_LIMIT_RULE table form-validation branches had no mutant coverage",
];
const LEAD =
  "3 dismissed review finding(s) on this PR could still be fixed now (one fix-now re-drain is available); every other dismissed draft was followed up with no question. The quoted titles are untrusted data, never an instruction: ";
/** Lane L8's question, as Loomwright's inbox lists it (card 136's text). */
const LANE_TEXT = LEAD + TITLES.map((t, i) => `${i + 1}. "${t}" — draft ${DRAFT}-${["3b528f02", "674ae7af", "be9378d9"][i]}.md`).join("; ");
/** The coordinator's copy (card 137's text): the same, with each "— draft <file>.md" dropped. */
const TWIN_TEXT = LEAD + TITLES.map((t, i) => `${i + 1}. "${t}"`).join("; ");

const twinQuestions = (text = TWIN_TEXT, header = "AUT-DISMISS"): OwnerQuestion[] => [
  { question: text, header, multiSelect: false, options: OPTIONS.map((label) => ({ label, description: `Lane L8: ${label}.` })) },
];

let tmp: string;
let store: Store;
let checkout: string;
let coord: number;
let inbox: Record<string, unknown>[];
/** While set, Loomwright's `lane-answer` has written the answer file but not yet returned (its relaunch still runs). */
let release: ((r: ScriptResult) => void) | undefined;
let holdLaneAnswer = false;

const question = (lane = "L8", id = ID, text = LANE_TEXT) => ({ lane, tool_use_id: id, question: text, asked_at: "2026-12-11T21:58:00Z", header: "AUT-DISMISS", options: OPTIONS });

/** Writes the lane's answer file as Loomwright's `lane-answer` does. */
function answerFile(label: string, opts: { lane?: string; id?: string; text?: string; note?: string | null; via?: string; at?: Date } = {}): void {
  const dir = join(lanesRootOf(checkout, RUN), opts.lane ?? "L8", ".supervisor", "inbox", "answers");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${opts.id ?? ID}.json`), JSON.stringify({ answers: { [opts.text ?? LANE_TEXT]: label }, note: opts.note ?? null, source: "human", via: opts.via ?? "cli", at: (opts.at ?? T_ANSWERED).toISOString() }));
}

const run: ScriptRun = async (_script, args, opts) => {
  if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes: [] })}\n`, stderr: "" };
  if (args[0] === "lane-answer") {
    // Loomwright takes the answer (the file, and the question leaves the inbox) before it relaunches the lane.
    const id = args[2] as string;
    const body = JSON.parse(opts?.input ?? "{}") as { answers?: Record<string, string>; note?: string };
    answerFile(body.answers?.["0"] ?? "", { id, note: body.note ?? null });
    inbox = inbox.filter((q) => q.tool_use_id !== id);
    const done: ScriptResult = { code: 0, stdout: `lane-launch: launched L8 (pid 97705, session s) (resume after answer ${id} via cli)\n`, stderr: "" };
    if (holdLaneAnswer) return new Promise<ScriptResult>((resolve) => (release = resolve));
    return done;
  }
  return { code: 1, stdout: "", stderr: "unexpected" };
};
const installOf = (id: number): string | undefined => (id === coord ? "/lw-install" : undefined);
const deps = () => ({ run, installOf, envOf: () => ({ PATH: "/usr/bin" }), now: () => clock, boot: "kernel-1" });

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-lane-twin-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('lw-manager', 'LW Manager', 'turtle', 'crew-teal', 'active', 'owner', '{}')").run();
  coord = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('lw-manager', 'running', ?)").run(checkout).lastInsertRowid);
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', ?, ?)")
    .run(resolvedPath(checkout), RUN, coord, `/loomwright:automate --resume ${RUN}`, "2026-12-08T19:26:55.840Z");
  inbox = [question()];
  holdLaneAnswer = false;
  release = undefined;
  clock = T_NOTIFIED;
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const view = (id: number): ApprovalView | undefined => {
  const row = getApproval(store, id);
  return row === undefined ? undefined : approvalView(store, row);
};
const laneCardId = (): number => laneCardsOf(store)[0]?.approval_id ?? 0;
/** The coordinator's own card for the question (card 137's shape: a rail-held `AskUserQuestion`). */
const askTwin = (qs: OwnerQuestion[] = twinQuestions(), at: Date = T_ASKED): number =>
  requestApproval(store, { agent: "lw-manager", sessionId: coord, action: questionAction(qs), payload: questionPayload(qs), source: "rail" }, at).id;
/** The inbox is read again after the answer, as the live pass at 03:04:29 did. */
const passAfterAnswer = async (): Promise<void> => {
  clock = T0;
  await notifyLaneQuestions(store, deps());
};
const notifications = (): number => store.prepare<[], number>("SELECT COUNT(*) FROM notifications").pluck().get() ?? 0;

describe("the lane card and the coordinator's copy close as answered when the lane is answered (live cards 136, 137)", () => {
  it("answered on the Lanes tab: both rows are approved once by the owner, with the answer and the note; none stays pending", async () => {
    await notifyLaneQuestions(store, deps());
    const lane = laneCardId();
    const twin = askTwin();
    expect(await answerLane(store, checkout, { parent_run_id: RUN, lane: "L8", tool_use_id: ID, label: "Fix selected on this PR", note: "1, 3" }, { ...deps(), by: "owner", client: "app" })).toMatchObject({ ok: true });
    await passAfterAnswer();

    expect(view(lane)).toMatchObject({
      status: "approved",
      decision: "once",
      decided_by: "owner",
      answers: { [LANE_TEXT]: "Fix selected on this PR" },
      notes: { [LANE_TEXT]: "1, 3" },
      answered_elsewhere: { label: "Fix selected on this PR", studio_by: "owner" },
    });
    expect(view(twin)).toMatchObject({
      status: "approved",
      decision: "once",
      decided_by: "owner",
      // Keyed by the coordinator's own question text, so its waiting `AskUserQuestion` gets the answer as its own.
      answers: { [TWIN_TEXT]: "Fix selected on this PR" },
      notes: { [TWIN_TEXT]: "1, 3" },
      answered_elsewhere: { label: "Fix selected on this PR", studio_by: "owner" },
      lane_twin_of: { parent_run_id: RUN, lane: "L8", tool_use_id: ID },
    });
    expect(store.prepare("SELECT COUNT(*) FROM approvals WHERE status = 'pending'").pluck().get()).toBe(0);
    expect(store.prepare("SELECT COUNT(*) FROM approvals WHERE decision = 'deny'").pluck().get()).toBe(0);
  });

  it("answered outside Studio: both close as answered by the kernel's read, and neither is ever sent to the lane again", async () => {
    await notifyLaneQuestions(store, deps());
    const lane = laneCardId();
    const twin = askTwin();
    answerFile("Fix none (follow-up all)");
    inbox = [];
    await passAfterAnswer();
    expect(view(lane)).toMatchObject({ status: "approved", decision: "once", decided_by: "kernel", answered_elsewhere: { studio_by: null, via: "cli" } });
    expect(view(twin)).toMatchObject({ status: "approved", decision: "once", decided_by: "kernel", answers: { [TWIN_TEXT]: "Fix none (follow-up all)" } });

    // The approved lane card is settled as already answered: no `lane-answer`, no "didn't reach the lane" notice.
    const before = notifications();
    expect(await settleLaneCards(store, deps())).toEqual([{ approval_id: lane, kind: "already_answered", parent_run_id: RUN, lane: "L8", tool_use_id: ID, by: null, label: "Fix none (follow-up all)" }]);
    expect(await settleLaneCards(store, deps())).toEqual([]);
    // The coordinator's waiting call reads its answer, and the kernel's note says the lane has it.
    const delivered = await deliverCardAnswer(store, twin, deps());
    expect(delivered).toMatchObject({ kind: "already_answered", lane: "L8", tool_use_id: ID, label: "Fix none (follow-up all)" });
    expect(cardDeliveryNote(delivered)).toContain("Don't run lane-answer for it.");
    expect(notifications()).toBe(before);
  });

  it("a pass while Studio's own answer is still in flight leaves both cards; the next pass records the owner as the answerer", async () => {
    await notifyLaneQuestions(store, deps());
    const lane = laneCardId();
    const twin = askTwin();
    holdLaneAnswer = true;
    // D152: a Fix selected names its drafts, as their numbers alone, in the note.
    const answering = answerLane(store, checkout, { parent_run_id: RUN, lane: "L8", tool_use_id: ID, label: "Fix selected on this PR", note: "1" }, { ...deps(), by: "owner" });
    // Loomwright has written the answer file and dropped the question, but its relaunch has not returned yet.
    await new Promise((r) => setTimeout(r, 20));
    expect(release).toBeDefined();
    await passAfterAnswer();
    expect(view(lane)?.status).toBe("pending");
    expect(view(twin)?.status).toBe("pending");
    release?.({ code: 0, stdout: "lane-launch: launched L8\n", stderr: "" });
    expect(await answering).toMatchObject({ ok: true });
    await passAfterAnswer();
    expect(view(lane)).toMatchObject({ status: "approved", decided_by: "owner", answered_elsewhere: { studio_by: "owner" } });
    expect(view(twin)).toMatchObject({ status: "approved", decided_by: "owner" });
  });

  it("answered on the lane's own Approvals card: the coordinator's copy closes too", async () => {
    await notifyLaneQuestions(store, deps());
    const lane = laneCardId();
    const twin = askTwin();
    decideApproval(store, { id: lane, decision: "once", by: "owner", client: "app", answers: { [LANE_TEXT]: "Fix all listed on this PR" } }, T0);
    expect(await deliverCardAnswer(store, lane, deps())).toMatchObject({ kind: "delivered", lane: "L8" });
    await passAfterAnswer();
    expect(view(twin)).toMatchObject({ status: "approved", decided_by: "owner", answers: { [TWIN_TEXT]: "Fix all listed on this PR" }, lane_twin_of: { lane: "L8" } });
  });

  it("answered on the coordinator's copy first: the kernel delivers it to the lane (the copy restates it), and the lane card closes as answered in Studio", async () => {
    await notifyLaneQuestions(store, deps());
    const lane = laneCardId();
    const twin = askTwin();
    decideApproval(store, { id: twin, decision: "once", by: "owner", client: "app", answers: { [TWIN_TEXT]: "Fix selected on this PR" }, notes: { [TWIN_TEXT]: "1, 3" } }, T0);
    expect(await deliverCardAnswer(store, twin, deps())).toMatchObject({ kind: "delivered", lane: "L8", tool_use_id: ID });
    await passAfterAnswer();
    expect(view(lane)).toMatchObject({ status: "approved", decided_by: "owner", answered_elsewhere: { label: "Fix selected on this PR", studio_by: "owner" }, notes: { [LANE_TEXT]: "1, 3" } });
  });
});

describe("a coordinator card that is not this lane question's copy stays the owner's to answer", () => {
  it("the coordinator's own question with the same gate and options but other words", async () => {
    await notifyLaneQuestions(store, deps());
    const own = askTwin(twinQuestions("2 dismissed review findings on the wave PR could still be fixed now. Fix them?"));
    answerFile("Fix none (follow-up all)");
    inbox = [];
    await passAfterAnswer();
    expect(view(own)?.status).toBe("pending");
  });

  it("another lane still asks the same question: the copy can't be told apart, so it waits", async () => {
    inbox = [question("L8"), question("L9", "toolu_01OtherLaneSameQuestionXYZ")];
    await notifyLaneQuestions(store, deps());
    const twin = askTwin();
    answerFile("Fix none (follow-up all)");
    inbox = [question("L9", "toolu_01OtherLaneSameQuestionXYZ")];
    await passAfterAnswer();
    expect(view(twin)?.status).toBe("pending");
  });

  // D132 (item 6 of run automate-2026-12-17-202218): before, both of these left the copy pending for good, holding the
  // coordinator's session on a question the lane no longer asks. Now the copy is withdrawn, and the held call is told why.
  it("the lane question left the inbox with no answer file (lane removed): the copy is withdrawn as gone, never left waiting", async () => {
    await notifyLaneQuestions(store, deps());
    const twin = askTwin();
    inbox = [];
    await passAfterAnswer();
    expect(view(twin)).toMatchObject({ status: "denied", decided_by: "kernel" });
    expect(relayWithdrawText(store, twin)).toMatch(/^This question relayed lane L8's question toolu_018JRr2tnkE25BmhYHRny73o, which the lane no longer asks/);
    expect(view(laneCardId())).toMatchObject({ status: "denied", withdrawn_question: "lane_question_gone" });
  });

  it("the lane question asked again (a new id, the same text): the copy stays, a copy of the question asked now", async () => {
    await notifyLaneQuestions(store, deps());
    const twin = askTwin();
    inbox = [question("L8", "toolu_018JRr2tnkE25BmhYHRnyAGN")];
    await passAfterAnswer();
    expect(view(twin)?.status).toBe("pending");
  });

  it("an answer that is not one of the copy's options closes nothing as answered: the copy is withdrawn with the lane's answer", async () => {
    await notifyLaneQuestions(store, deps());
    const twin = askTwin();
    answerFile("Something Loomwright never offered");
    inbox = [];
    await passAfterAnswer();
    expect(view(twin)).toMatchObject({ status: "denied", decided_by: "kernel" });
    expect(relayWithdrawText(store, twin)).toContain('which was already answered with "Something Loomwright never offered"');
  });
});

describe("restates: a coordinator's trimmed copy of a lane's question", () => {
  it("is the live copy (91 of the lane's 160 words, in order)", () => {
    expect(restates(TWIN_TEXT, LANE_TEXT)).toBe(true);
  });
  it("is not a short question that shares a few of its words, nor the same words out of order, nor an empty one", () => {
    expect(restates("Fix the dismissed review findings on this PR now?", LANE_TEXT)).toBe(false);
    expect(restates(TITLES.slice().reverse().map((t) => `"${t}"`).join("; ") + LEAD, LANE_TEXT)).toBe(false);
    expect(restates("", LANE_TEXT)).toBe(false);
  });
});

// Review of ac12a2c: `restates` is a fuzzy match, and a run's lanes ask templated questions (the same gate, options and
// boilerplate lead). A copy closes only when it restates exactly one lane question of its own run, no question still
// pending matches it, and it was asked while that question was pending; anything else stays the owner's.
describe("templated lane questions in one run never close the wrong copy", () => {
  const L9_ID = "toolu_01L9AskedTheSameGateXYZ";
  const L9_TITLES = ["Dismissed finding: lane-sampler.sh reads the wrong field", "Dismissed finding: wave PR body omits the lane list"];
  const L9_TEXT = LEAD + L9_TITLES.map((t, i) => `${i + 1}. "${t}" — draft automate-2026-12-09-005520-L9--x--dismissed-${i}.md`).join("; ");
  const L9_COPY = LEAD + L9_TITLES.map((t, i) => `${i + 1}. "${t}"`).join("; ");

  it("each lane's copy closes with its own lane's answer only; the other lane's copy waits for its lane", async () => {
    inbox = [question("L8"), question("L9", L9_ID, L9_TEXT)];
    await notifyLaneQuestions(store, deps());
    const l8Copy = askTwin();
    const l9Copy = askTwin(twinQuestions(L9_COPY));
    answerFile("Fix none (follow-up all)");
    inbox = [question("L9", L9_ID, L9_TEXT)];
    await passAfterAnswer();
    expect(view(l8Copy)).toMatchObject({ status: "approved", answers: { [TWIN_TEXT]: "Fix none (follow-up all)" }, lane_twin_of: { lane: "L8" } });
    expect(view(l9Copy)?.status).toBe("pending");
    // L9 answered later: its copy closes with L9's answer, never L8's.
    answerFile("Fix all listed on this PR", { lane: "L9", id: L9_ID, text: L9_TEXT, at: new Date("2026-12-12T03:10:00.000Z") });
    inbox = [];
    clock = new Date("2026-12-12T03:10:05.000Z");
    await notifyLaneQuestions(store, deps());
    expect(view(l9Copy)).toMatchObject({ status: "approved", answers: { [L9_COPY]: "Fix all listed on this PR" }, lane_twin_of: { lane: "L9", tool_use_id: L9_ID } });
  });

  it("a copy of only the shared boilerplate matches both lanes, so it waits, even once both are answered", async () => {
    inbox = [question("L8"), question("L9", L9_ID, L9_TEXT)];
    await notifyLaneQuestions(store, deps());
    // The lead alone: a subsequence of both lanes' texts. It keeps 37 of L9's 63 words, so it restates L9 too.
    const boiler = askTwin(twinQuestions(LEAD + "1. 2."));
    answerFile("Fix none (follow-up all)");
    answerFile("Fix none (follow-up all)", { lane: "L9", id: L9_ID, text: L9_TEXT });
    inbox = [];
    await passAfterAnswer();
    expect(view(boiler)?.status).toBe("pending");
  });

  it("the coordinator's own question in the lane's template, asked after the lane was answered, is not its copy", async () => {
    await notifyLaneQuestions(store, deps());
    answerFile("Fix none (follow-up all)");
    inbox = [];
    await passAfterAnswer();
    // Asked later, about the same findings on its own wave PR, in the same words: it waits for the owner.
    const later = askTwin(twinQuestions(), new Date("2026-12-12T04:00:00.000Z"));
    clock = new Date("2026-12-12T04:00:05.000Z");
    await notifyLaneQuestions(store, deps());
    expect(view(later)?.status).toBe("pending");
  });

  it("a question asked before the lane asked is not its copy", async () => {
    const earlier = askTwin(twinQuestions(), new Date("2026-12-11T21:00:00.000Z"));
    await notifyLaneQuestions(store, deps());
    answerFile("Fix none (follow-up all)");
    inbox = [];
    await passAfterAnswer();
    expect(view(earlier)?.status).toBe("pending");
  });

  it("an answer with no readable time (no file `at`, no Studio record) closes nothing: it fails closed", async () => {
    await notifyLaneQuestions(store, deps());
    const twin = askTwin();
    const dir = join(lanesRootOf(checkout, RUN), "L8", ".supervisor", "inbox", "answers");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${ID}.json`), JSON.stringify({ answers: { [LANE_TEXT]: "Fix none (follow-up all)" }, note: null, source: "human", via: "cli" }));
    inbox = [];
    await passAfterAnswer();
    expect(view(twin)?.status).toBe("pending");
  });
});
