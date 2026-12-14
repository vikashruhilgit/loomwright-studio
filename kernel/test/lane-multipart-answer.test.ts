// S10 (owner, 2026-12-09): a lane question with several parts is answered from Studio, all parts at once. Seen live in
// run automate-2026-12-09-005520: L3's question toolu_01MzHe5ycVhbAJtxBfj9RMyX had 3 parts. `lane-status --inbox --json`
// lists one entry per part (each with the lane and the same tool_use_id), so the Lanes tab showed three rows whose
// buttons each sent `{"answers":{"0":<label>}}`, and the kernel's card held part 1 only. Loomwright's `lane-answer`
// refused both: "need exactly one answer for each of the 3 question(s)" (its `_lanes_validate_answers`, read off the
// installed 18.12.0 `automate-lanes.d/relay.sh`: one key per question index, "0" to "n-1", each one of that part's own
// labels). The owner had to run `lane-answer` in a terminal with `{"answers":{"0":…,"1":…,"2":…}}`.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decideApproval, getApproval } from "../src/approvals/store.js";
import { laneCardsOf, settleLaneCards } from "../src/loomwright/lane-card.js";
import { answerLane, laneAnswerInputOf, notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { lanesRootOf, parseLaneInbox } from "../src/loomwright/lanes.js";
import type { ScriptResult, ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { ownerQuestionsOf } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const T0 = new Date("2026-12-09T15:02:11.000Z");
const RUN = "automate-2026-12-09-005520";
const OWNER_CMD = "/loomwright:automate --backlog b --parallel 3";
const ID = "toolu_01MzHe5ycVhbAJtxBfj9RMyX";

/** The three parts of L3's question, in Loomwright's order (part i is answer key "i"). */
const PARTS = [
  { question: "Which branch should L3 rebase onto?", header: "L3-BASE", options: ["main", "the wave branch"] },
  { question: "Keep the stale finalize marker?", header: "L3-MARKER", options: ["Re-write it", "Delete it", "Keep it"] },
  { question: "Push after the rebase?", header: "L3-PUSH", options: ["Push", "Don't push"] },
] as const;

/** L3's question as `lane-status --inbox --json` lists it: one entry per part, all with the same lane and id. */
const threeParts = (): unknown[] => PARTS.map((p) => ({ lane: "L3", tool_use_id: ID, asked_at: "2026-12-09T15:01:58Z", ...p, options: [...p.options] }));

let tmp: string;
let store: Store;
let checkout: string;
let coord: number;
let inbox: unknown[];
let answers: { args: readonly string[]; input: string | undefined }[];
let laneAnswerResult: ScriptResult;

const run: ScriptRun = async (_script, args, opts) => {
  if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes: [] })}\n`, stderr: "" };
  if (args[0] === "lane-answer") {
    answers.push({ args, input: opts?.input });
    if (laneAnswerResult.code === 0) inbox = inbox.filter((q) => (q as { tool_use_id: string }).tool_use_id !== args[2]);
    return laneAnswerResult;
  }
  return { code: 1, stdout: "", stderr: "unexpected" };
};
const installOf = (): string => "/lw-install";
const notifyDeps = () => ({ run, installOf, now: () => T0 });
const deps = () => ({ run, installOf, envOf: () => ({ PATH: "/usr/bin" }), now: () => T0, boot: "kernel-1" });
const sent = (i = 0): unknown => JSON.parse(answers[i]?.input ?? "null");

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-lane-multipart-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "sandbox");
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('lwm', 'lwm', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  coord = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('lwm', 'completed', ?)").run(checkout).lastInsertRowid);
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lwm', ?, ?)")
    .run(resolvedPath(checkout), RUN, coord, OWNER_CMD, "2026-12-09T00:55:20.000Z");
  inbox = threeParts();
  answers = [];
  laneAnswerResult = { code: 0, stdout: `lane-launch: launched L3 (pid 50112, session 9a1c) (resume after answer ${ID} via cli)\n`, stderr: "" };
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("Loomwright's one-entry-per-part inbox reads as one question with its parts", () => {
  it("groups the entries of one lane and id, in order; the first part stays the question's own text", () => {
    const qs = parseLaneInbox(JSON.stringify({ schema_version: 1, parent_run_id: RUN, questions: threeParts() }));
    expect(qs).toHaveLength(1);
    expect(qs?.[0]).toMatchObject({ lane: "L3", tool_use_id: ID, question: PARTS[0].question, header: "L3-BASE", options: ["main", "the wave branch"] });
    expect(qs?.[0]?.parts).toEqual(PARTS.map((p) => ({ question: p.question, header: p.header, options: [...p.options] })));
  });

  it("a one-part question has one part", () => {
    const qs = parseLaneInbox(JSON.stringify({ questions: [{ lane: "L2", tool_use_id: "toolu_1", question: "Which?", header: "LP-APPROACH", options: ["A", "B"], asked_at: null }] }));
    expect(qs?.[0]?.parts).toEqual([{ question: "Which?", header: "LP-APPROACH", options: ["A", "B"] }]);
  });
});

describe("the owner's route takes one choice per part", () => {
  it("reads `labels`, one per part", () => {
    expect(laneAnswerInputOf({ parent_run_id: RUN, lane: "L3", tool_use_id: ID, label: "main", labels: ["main", "Delete it", "Push"] })).toEqual({ parent_run_id: RUN, lane: "L3", tool_use_id: ID, label: "main", labels: ["main", "Delete it", "Push"] });
    expect(laneAnswerInputOf({ parent_run_id: RUN, lane: "L3", tool_use_id: ID, labels: ["main", "Delete it", "Push"] })).toMatchObject({ label: "main", labels: ["main", "Delete it", "Push"] });
    expect(laneAnswerInputOf({ parent_run_id: RUN, lane: "L3", tool_use_id: ID, labels: [] })).toHaveProperty("error");
    expect(laneAnswerInputOf({ parent_run_id: RUN, lane: "L3", tool_use_id: ID, labels: ["main", 3] })).toHaveProperty("error");
    expect(laneAnswerInputOf({ parent_run_id: RUN, lane: "L3", tool_use_id: ID, label: "Push", labels: ["main", "Delete it", "Push"] })).toHaveProperty("error");
  });

  it("sends every part to lane-answer in the shape it takes, with the note", async () => {
    const out = await answerLane(store, checkout, { parent_run_id: RUN, lane: "L3", tool_use_id: ID, label: "main", labels: ["main", "Delete it", "Push"], note: "rebase first" }, deps());
    expect(out).toMatchObject({ ok: true });
    expect(answers).toHaveLength(1);
    expect(answers[0]?.args).toEqual(["lane-answer", `${lanesRootOf(resolvedPath(checkout), RUN)}/L3`, ID, "--owner-command", OWNER_CMD, "--via", "studio"]);
    expect(sent()).toEqual({ answers: { "0": "main", "1": "Delete it", "2": "Push" }, note: "rebase first" });
    const e = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'lane_answered'").pluck().get() as string) as Record<string, unknown>;
    expect(e).toMatchObject({ lane: "L3", tool_use_id: ID, labels: ["main", "Delete it", "Push"], ok: true });
  });

  it("refuses one choice for a three-part question before Loomwright runs, in plain words", async () => {
    const out = await answerLane(store, checkout, { parent_run_id: RUN, lane: "L3", tool_use_id: ID, label: "main" }, deps());
    expect(out).toMatchObject({ ok: false, error: "parts_mismatch" });
    expect(!out.ok && out.message).toBe("This question has 3 parts. Choose one option for each part.");
    expect(answers).toEqual([]);
  });

  it("refuses a choice that is not that part's own option", async () => {
    // "Push" is part 3's option, not part 2's.
    const out = await answerLane(store, checkout, { parent_run_id: RUN, lane: "L3", tool_use_id: ID, label: "main", labels: ["main", "Push", "Push"] }, deps());
    expect(out).toMatchObject({ ok: false, error: "invalid_label" });
    expect(answers).toEqual([]);
  });
});

describe("the Approvals card mirroring a several-part lane question (S5) answers every part, once", () => {
  it("holds one card with every part as its own question, and one notification", async () => {
    expect(await notifyLaneQuestions(store, notifyDeps())).toBe(1);
    const cards = laneCardsOf(store);
    expect(cards).toHaveLength(1);
    const row = getApproval(store, cards[0]?.approval_id ?? 0);
    expect(ownerQuestionsOf(JSON.parse(row?.payload_json ?? "null"))).toEqual(
      PARTS.map((p) => ({ question: p.question, header: p.header, multiSelect: false, options: p.options.map((label) => ({ label, description: "" })) })),
    );
    expect(store.prepare("SELECT COUNT(*) FROM notifications").pluck().get()).toBe(1);
  });

  it("an approved card sends all three answers in one lane-answer, with the note, and never again", async () => {
    await notifyLaneQuestions(store, notifyDeps());
    const id = laneCardsOf(store)[0]?.approval_id ?? 0;
    decideApproval(
      store,
      { id, decision: "once", by: "owner", client: "app", answers: { [PARTS[0].question]: "the wave branch", [PARTS[1].question]: "Re-write it", [PARTS[2].question]: "Don't push" }, notes: { [PARTS[1].question]: "the marker is stale since 13:27" } },
      T0,
    );
    const out = await settleLaneCards(store, deps());
    expect(out).toEqual([expect.objectContaining({ approval_id: id, kind: "delivered", lane: "L3", tool_use_id: ID })]);
    expect(answers).toHaveLength(1);
    expect(sent()).toEqual({ answers: { "0": "the wave branch", "1": "Re-write it", "2": "Don't push" }, note: "the marker is stale since 13:27" });
    expect(await settleLaneCards(store, deps())).toEqual([]);
    await notifyLaneQuestions(store, notifyDeps());
    expect(answers).toHaveLength(1);
  });

  it("notes on several parts go together, each under its part's header", async () => {
    await notifyLaneQuestions(store, notifyDeps());
    const id = laneCardsOf(store)[0]?.approval_id ?? 0;
    decideApproval(
      store,
      { id, decision: "once", by: "owner", client: "app", answers: { [PARTS[0].question]: "main", [PARTS[1].question]: "Keep it", [PARTS[2].question]: "Push" }, notes: { [PARTS[0].question]: "after #1133", [PARTS[2].question]: "once CI is green" } },
      T0,
    );
    await settleLaneCards(store, deps());
    expect(sent()).toEqual({ answers: { "0": "main", "1": "Keep it", "2": "Push" }, note: "L3-BASE: after #1133\nL3-PUSH: once CI is green" });
  });

  it("answered on the Lanes tab first, the card is withdrawn and sends nothing", async () => {
    await notifyLaneQuestions(store, notifyDeps());
    const id = laneCardsOf(store)[0]?.approval_id ?? 0;
    expect(await answerLane(store, checkout, { parent_run_id: RUN, lane: "L3", tool_use_id: ID, label: "main", labels: ["main", "Delete it", "Push"] }, deps())).toMatchObject({ ok: true });
    await notifyLaneQuestions(store, notifyDeps());
    expect(getApproval(store, id)).toMatchObject({ status: "denied", decided_by: "kernel" });
    expect(answers).toHaveLength(1);
  });
});
