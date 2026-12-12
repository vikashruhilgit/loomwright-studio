// D78, seen live 2026-12-11 19:37Z in automate-2026-12-09-005520: lane L8 asked LP-SAVE-NOTE (card 130) and
// coordinator 487 asked the owner its own reworded copy (card 131), naming "(lane L8)". The copy keeps 66 of the lane's
// 137 words, not in order, so S1's rule (exact, quoted, restated) did not match it and the owner answered both. The
// one matcher (`lane-mirror.ts` `mirroredOf`) now also takes a card that names the lane, with the same guards: the
// same run, header and labels, and two candidates leave it to the owner. Texts are the live cards', verbatim. Never a
// real Loomwright.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approvalView, decideApproval, getApproval, requestApproval } from "../src/approvals/store.js";
import { deliverCardAnswer } from "../src/loomwright/lane-card.js";
import { mirroredOf, namesLane, restates } from "../src/loomwright/lane-mirror.js";
import { notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-09-005520";
const HEADER = "LP-SAVE-NOTE";
const OPTIONS = ["Save and exit", "Discard"];
const L8_ID = "toolu_01L5kyuth6X747zY45Lbmaox";
const L9_ID = "toolu_01Re3bE4n8erjRqTHK5C3CPm";
/** Lane L8's question, as its `lane_question_notified` recorded it (card 130's text). */
const LANE_TEXT =
  "Launch Pad brief for 'host limits in commands[], from one entry-point pin rule' (lane L8): Plan Review PASSED on attempt 3/3 with one deferred MEDIUM note. The (CD) leg's want_probe exact-equality pin gains host_limit/host_limits, but the Pin mutations table has no row for that change; the worker still has to update the pin. Plan: one subtask over 5 files, all inside Touches. A single pin rule (HOST_LIMIT_RULE + jq def host_limit_of) lives in build-capabilities.sh. It adds --host-limit and --host-limit-rule probe modes and publishes commands[].host_limit/host_limits. The rule-form check lives in the test, because a generation-time check would break test-bump-version.sh. No review attempts are left, so Refine/Edit are not available. Save the brief?";
/** Coordinator 487's copy (card 131's text). */
const COPY_TEXT =
  "Launch Pad brief for 'host limits in commands[], from one entry-point pin rule' (lane L8): Plan Review PASSED on attempt 3/3 with one deferred MEDIUM note (the want_probe pin change has no row in the Pin mutations table; the worker must update it). One subtask, 5 files, all inside Touches. No review attempts left, so Refine/Edit are not available. Save the brief?";
/** Another lane's question at the same gate (the run's lanes ask templated questions). */
const L9_TEXT = "Launch Pad brief for 'lane-merge overlap guard' (lane L9): Plan Review PASSED on attempt 1/3. Save the brief?";

const T_NOTIFIED = new Date("2026-12-11T19:37:04.325Z");
const T_ASKED = new Date("2026-12-11T19:37:17.492Z");
const T_ANSWERED = new Date("2026-12-11T19:38:11.000Z");
const T_PASS = new Date("2026-12-11T19:38:20.000Z");

const card = (text: string): OwnerQuestion => ({ question: text, header: HEADER, multiSelect: false, options: OPTIONS.map((label) => ({ label, description: "" })) });
const lanePart = (lane: string, question: string, header = HEADER, options = OPTIONS) => ({ lane, question, header, options });

describe("mirroredOf: a card that names the lane (live card 131)", () => {
  it("card 131 is neither a quote nor a restatement of lane L8's question, and now mirrors it by naming the lane", () => {
    expect(LANE_TEXT.includes(COPY_TEXT)).toBe(false);
    expect(restates(COPY_TEXT, LANE_TEXT)).toBe(false);
    expect(mirroredOf(card(COPY_TEXT), [lanePart("L8", LANE_TEXT), lanePart("L9", L9_TEXT)]).map((q) => q.lane)).toEqual(["L8"]);
  });

  it("keeps the guards: another header or other labels, another lane named, two lanes named, or a name inside another word", () => {
    expect(mirroredOf(card(COPY_TEXT), [lanePart("L8", LANE_TEXT, "LP-SAVE")])).toEqual([]);
    expect(mirroredOf(card(COPY_TEXT), [lanePart("L8", LANE_TEXT, HEADER, ["Save and exit", "Refine"])])).toEqual([]);
    // Names L9, but only L8 asks this gate here.
    expect(mirroredOf(card(COPY_TEXT.replace("(lane L8)", "(lane L9)")), [lanePart("L8", LANE_TEXT)])).toEqual([]);
    // Names both lanes that ask the same gate: both come back, so the caller leaves it to the owner.
    expect(mirroredOf(card("Lanes L8 and L9: save both briefs?"), [lanePart("L8", LANE_TEXT), lanePart("L9", L9_TEXT)]).map((q) => q.lane)).toEqual(["L8", "L9"]);
    expect(namesLane("Lane L18: save?", "L8")).toBe(false);
    expect(namesLane("lane L8b: save?", "L8")).toBe(false);
    expect(namesLane("lane l8's brief", "L8")).toBe(true);
    expect(namesLane("anything", "")).toBe(false);
    // A part without a lane (a several-part question's part) never matches by name.
    expect(mirroredOf(card(COPY_TEXT), [{ question: LANE_TEXT.replace("(lane L8)", ""), header: HEADER, options: OPTIONS }])).toEqual([]);
  });

  it("an exact text, a quote or a restatement still wins over a name", () => {
    expect(mirroredOf(card(`Lane L9 asks: "${LANE_TEXT}"`), [lanePart("L8", LANE_TEXT), lanePart("L9", L9_TEXT)]).map((q) => q.lane)).toEqual(["L8"]);
  });
});

let tmp: string;
let store: Store;
let checkout: string;
let coord: number;
let inbox: Record<string, unknown>[];
let clock = T_NOTIFIED;

const inboxQuestion = (lane: string, id: string, text: string) => ({ lane, tool_use_id: id, question: text, asked_at: T_NOTIFIED.toISOString(), header: HEADER, options: OPTIONS });

function answerFile(lane: string, id: string, text: string, label: string): void {
  const dir = join(lanesRootOf(checkout, RUN), lane, ".supervisor", "inbox", "answers");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ answers: { [text]: label }, note: null, source: "human", via: "cli", at: T_ANSWERED.toISOString() }));
}

const lanesAnswered: string[] = [];
const run: ScriptRun = async (_script, args) => {
  if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes: [] })}\n`, stderr: "" };
  if (args[0] === "lane-answer") {
    lanesAnswered.push(`${(args[1] as string).split("/").pop() as string}:${args[2] as string}`);
    return { code: 0, stdout: "lane-launch: launched\n", stderr: "" };
  }
  return { code: 1, stdout: "", stderr: "unexpected" };
};
const deps = () => ({ run, installOf: (id: number) => (id === coord ? "/lw-install" : undefined), envOf: () => ({ PATH: "/usr/bin" }), now: () => clock, boot: "kernel-1" });
const askCopy = (text: string): number => {
  const qs = [card(text)];
  return requestApproval(store, { agent: "lw-manager", sessionId: coord, action: questionAction(qs), payload: questionPayload(qs), source: "rail" }, T_ASKED).id;
};
const view = (id: number) => {
  const row = getApproval(store, id);
  return row === undefined ? undefined : approvalView(store, row);
};

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-lane-names-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('lw-manager', 'LW Manager', 'turtle', 'crew-teal', 'active', 'owner', '{}')").run();
  coord = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('lw-manager', 'running', ?)").run(checkout).lastInsertRowid);
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', ?, ?)")
    .run(resolvedPath(checkout), RUN, coord, `/loomwright:automate --resume ${RUN}`, "2026-12-11T19:19:09.000Z");
  inbox = [inboxQuestion("L8", L8_ID, LANE_TEXT)];
  lanesAnswered.length = 0;
  clock = T_NOTIFIED;
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the inbox pass closes a copy that names the lane (live cards 130, 131)", () => {
  it("card 131 closes as answered with lane L8's answer once L8 is answered, keyed by its own text", async () => {
    await notifyLaneQuestions(store, deps());
    const copy = askCopy(COPY_TEXT);
    answerFile("L8", L8_ID, LANE_TEXT, "Save and exit");
    inbox = [];
    clock = T_PASS;
    await notifyLaneQuestions(store, deps());
    expect(view(copy)).toMatchObject({ status: "approved", decision: "once", answers: { [COPY_TEXT]: "Save and exit" }, lane_twin_of: { parent_run_id: RUN, lane: "L8", tool_use_id: L8_ID } });
    expect(store.prepare("SELECT COUNT(*) FROM approvals WHERE status = 'pending'").pluck().get()).toBe(0);
  });

  it("an owner answer on card 131 while L8 waits reaches lane L8 (S1's delivery, by the same matcher)", async () => {
    await notifyLaneQuestions(store, deps());
    const copy = askCopy(COPY_TEXT);
    decideApproval(store, { id: copy, decision: "once", by: "owner", client: "app", answers: { [COPY_TEXT]: "Discard" } }, T_ANSWERED);
    expect(await deliverCardAnswer(store, copy, deps())).toMatchObject({ kind: "delivered", lane: "L8", tool_use_id: L8_ID });
    expect(lanesAnswered).toEqual([`L8:${L8_ID}`]);
  });

  it("a card of the same run that names a different lane stays pending when L8 is answered", async () => {
    await notifyLaneQuestions(store, deps());
    const other = askCopy(COPY_TEXT.replace("(lane L8)", "(lane L9)"));
    answerFile("L8", L8_ID, LANE_TEXT, "Save and exit");
    inbox = [];
    clock = T_PASS;
    await notifyLaneQuestions(store, deps());
    expect(view(other)?.status).toBe("pending");
  });

  it("a card naming two lanes that ask the same gate stays the owner's when both are answered", async () => {
    inbox = [inboxQuestion("L8", L8_ID, LANE_TEXT), inboxQuestion("L9", L9_ID, L9_TEXT)];
    await notifyLaneQuestions(store, deps());
    const both = askCopy("Lanes L8 and L9 both finished Plan Review. Save the briefs?");
    answerFile("L8", L8_ID, LANE_TEXT, "Save and exit");
    answerFile("L9", L9_ID, L9_TEXT, "Save and exit");
    inbox = [];
    clock = T_PASS;
    await notifyLaneQuestions(store, deps());
    expect(view(both)?.status).toBe("pending");
  });
});
