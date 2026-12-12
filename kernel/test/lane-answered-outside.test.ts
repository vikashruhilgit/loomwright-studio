// Item 11 (live 2026-12-10, cards 114, 115 and 116): a lane question answered outside Studio, through Loomwright's own
// `lane-answer` CLI, left its Approvals card pending; the next lane-inbox pass saw the question gone and withdrew the
// card as a kernel denial, so Chat read "Approval 114 denied: Lane L5 asks: LP-SAVE-NOTE" although the lane had its
// answer ("Save and exit"). The answer is in the lane's inbox, `answers/<tool_use_id>.json` (Loomwright's documented
// inbox contract, `docs/result-schemas/automate-run/parallel-lanes.md`): the card now records it as answered there,
// with the label, and Chat says so.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approvalView, getApproval } from "../src/approvals/store.js";
import type { ApprovalView } from "../src/approvals/store.js";
import { readThreadPage } from "../src/console/threads.js";
import { laneCardsOf } from "../src/loomwright/lane-card.js";
import { answerLane, notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { lanesRootOf, readLaneAnswer } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const T0 = new Date("2026-12-10T13:07:00.000Z");
const RUN = "automate-2026-12-09-005520";
const ID = "toolu_01NLZDKdBCSbReFzTjArZKZb";
const TEXT = "The brief passed Plan Review on attempt 3/3 with one MEDIUM note. Save it and exit, or discard it?";
const OPTIONS = ["Save and exit", "Discard"];

let tmp: string;
let store: Store;
let checkout: string;
let inbox: unknown[];
let keepAnswer = false;

const run: ScriptRun = async (_script, args) => {
  if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes: [] })}\n`, stderr: "" };
  if (args[0] === "lane-answer") {
    // Exit 4: Loomwright kept the answer for later (held for load); the question stays pending until it delivers it.
    if (keepAnswer) return { code: 4, stdout: "lane-answer: answer kept pending — the next /automate --resume poll delivers it\n", stderr: "" };
    inbox = [];
    return { code: 0, stdout: `lane-launch: launched L5 (pid 1, session s) (resume after answer ${ID} via app)\n`, stderr: "" };
  }
  return { code: 1, stdout: "", stderr: "unexpected" };
};
const deps = () => ({ run, installOf: () => "/lw-install", envOf: () => ({ PATH: "/usr/bin" }), now: () => T0 });

/** Writes the lane's answer file as Loomwright's `lane-answer` (or its relay hook) does. */
function answerFile(body: Record<string, unknown>, id = ID): void {
  const dir = join(lanesRootOf(checkout, RUN), "L5", ".supervisor", "inbox", "answers");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.json`), JSON.stringify(body, null, 2));
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-lane-answered-outside-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('lw-manager', 'LW Manager', 'turtle', 'crew-teal', 'active', 'owner', '{}')").run();
  const coord = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('lw-manager', 'completed', ?)").run(checkout).lastInsertRowid);
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', ?, ?)")
    .run(resolvedPath(checkout), RUN, coord, "/loomwright:automate --backlog b --parallel 3", "2026-12-10T10:00:00.000Z");
  keepAnswer = false;
  inbox = [{ lane: "L5", tool_use_id: ID, question: TEXT, asked_at: "2026-12-10T13:00:00Z", header: "LP-SAVE-NOTE", options: OPTIONS }];
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const getApprovalView = (_s: Store, id: number): ApprovalView | undefined => {
  const row = getApproval(store, id);
  return row === undefined ? undefined : approvalView(store, row);
};
const cardId = (): number => laneCardsOf(store)[0]?.approval_id ?? 0;
const threadLines = (): string[] =>
  readThreadPage(store, "lw-manager", null, 50)
    .items.filter((i) => i.type === "event")
    .map((i) => (i as { summary: string }).summary);

describe("a lane question answered outside Studio closes its card as answered, not denied (item 11)", () => {
  it("records Loomwright's answer and its label, and Chat says 'answered outside Studio: <label>'", async () => {
    await notifyLaneQuestions(store, deps());
    const id = cardId();
    // Answered with `lane-answer` in a terminal: the question leaves the inbox, its answer file stays.
    answerFile({ answers: { [TEXT]: "Save and exit" }, note: "fix the LOW in the build", source: "human", via: "cli", at: "2026-12-10T13:06:00Z" });
    inbox = [];
    await notifyLaneQuestions(store, deps());
    const view = getApprovalView(store, id);
    // Recorded as an answer, never a deny (live card 136): approved once, by the kernel that read an answer given outside Studio.
    expect(view).toMatchObject({
      status: "approved",
      decision: "once",
      decided_by: "kernel",
      withdrawn_question: "lane_question_answered",
      answered_elsewhere: { label: "Save and exit", source: "human", via: "cli", studio_by: null },
      answers: { [TEXT]: "Save and exit" },
      notes: { [TEXT]: "fix the LOW in the build" },
    });
    expect(threadLines()).toContain(`Approval ${id} answered outside Studio: Save and exit (Lane L5 asks: LP-SAVE-NOTE)`);
    expect(threadLines().some((l) => l.startsWith(`Approval ${id} denied`))).toBe(false);
  });

  it("a policy answer is said to be Loomwright's policy", async () => {
    await notifyLaneQuestions(store, deps());
    answerFile({ answers: { [TEXT]: "Save and exit" }, note: null, source: "policy", via: "policy", at: "2026-12-10T13:06:00Z", policy_sha: "ab12", gate: "LP-SAVE-NOTE" });
    inbox = [];
    await notifyLaneQuestions(store, deps());
    expect(getApprovalView(store, cardId())?.answered_elsewhere).toEqual({ label: "Save and exit", source: "policy", via: "policy", studio_by: null });
    expect(threadLines()).toContain(`Approval ${cardId()} answered by Loomwright's policy: Save and exit (Lane L5 asks: LP-SAVE-NOTE)`);
  });

  it("an answer Studio itself sent (the Lanes tab, the Manager) says who answered it in Studio", async () => {
    await notifyLaneQuestions(store, deps());
    expect(await answerLane(store, checkout, { parent_run_id: RUN, lane: "L5", tool_use_id: ID, label: "Save and exit" }, deps())).toMatchObject({ ok: true });
    answerFile({ answers: { [TEXT]: "Save and exit" }, note: null, source: "human", via: "app", at: "2026-12-10T13:06:00Z" });
    await notifyLaneQuestions(store, deps());
    expect(getApprovalView(store, cardId())).toMatchObject({ status: "approved", decision: "once", decided_by: "owner", answered_elsewhere: { label: "Save and exit", source: "human", via: "app", studio_by: "owner" } });
    expect(threadLines()).toContain(`Approval ${cardId()} answered in Studio by owner: Save and exit (Lane L5 asks: LP-SAVE-NOTE)`);
  });

  it("an answer Loomwright kept for later and then delivered still counts as Studio's (kept, not only ok)", async () => {
    await notifyLaneQuestions(store, deps());
    keepAnswer = true;
    expect(await answerLane(store, checkout, { parent_run_id: RUN, lane: "L5", tool_use_id: ID, label: "Save and exit" }, deps())).toMatchObject({ ok: true, status: "kept" });
    // The coordinator's poll delivers it later: the question leaves the inbox and its answer file is written.
    inbox = [];
    answerFile({ answers: { [TEXT]: "Save and exit" }, note: null, source: "human", via: "app", at: "2026-12-10T13:06:00Z" });
    await notifyLaneQuestions(store, deps());
    expect(getApprovalView(store, cardId())?.answered_elsewhere).toEqual({ label: "Save and exit", source: "human", via: "app", studio_by: "owner" });
  });

  it("every text field from the answer file is stored cut: source and via as well as label and note (review of 2438282c)", async () => {
    await notifyLaneQuestions(store, deps());
    // Within the 64 KiB file limit, a crafted file's source and via could each be tens of KB.
    answerFile({ answers: { [TEXT]: "Save and exit" }, note: null, source: "s".repeat(30_000), via: "v".repeat(30_000), at: "x" });
    inbox = [];
    await notifyLaneQuestions(store, deps());
    const e = getApprovalView(store, cardId())?.answered_elsewhere;
    expect(e?.source?.length).toBe(200);
    expect(e?.via?.length).toBe(200);
    expect(e?.label).toBe("Save and exit");
  });

  it("a question gone with no answer file (asked again, lane removed) is still withdrawn as gone", async () => {
    await notifyLaneQuestions(store, deps());
    inbox = [];
    await notifyLaneQuestions(store, deps());
    const view = getApprovalView(store, cardId());
    expect(view).toMatchObject({ status: "denied", withdrawn_question: "lane_question_gone" });
    expect(view?.answered_elsewhere).toBeUndefined();
  });
});

describe("readLaneAnswer reads Loomwright's answer file by its contract, and nothing else", () => {
  const laneDir = () => join(lanesRootOf(checkout, RUN), "L5");
  it("joins a multi-part answer's labels in file order", () => {
    answerFile({ answers: { "Part one?": "A", "Part two?": "B,C" }, note: null, source: "human", via: "cli", at: "x" });
    expect(readLaneAnswer(laneDir(), ID)).toEqual({ answers: { "Part one?": "A", "Part two?": "B,C" }, label: "A / B,C", note: null, source: "human", via: "cli", at: "x" });
  });
  it("is undefined for no file, a bad id, unreadable JSON, or answers that are not all text", () => {
    expect(readLaneAnswer(laneDir(), ID)).toBeUndefined();
    expect(readLaneAnswer(laneDir(), "../../etc/passwd")).toBeUndefined();
    answerFile({ answers: { q: 1 } });
    expect(readLaneAnswer(laneDir(), ID)).toBeUndefined();
    answerFile({ answers: {} });
    expect(readLaneAnswer(laneDir(), ID)).toBeUndefined();
    const dir = join(laneDir(), ".supervisor", "inbox", "answers");
    writeFileSync(join(dir, `${ID}.json`), "{not json");
    expect(readLaneAnswer(laneDir(), ID)).toBeUndefined();
  });
});
