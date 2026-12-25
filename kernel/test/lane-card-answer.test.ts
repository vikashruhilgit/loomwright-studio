// S1: an answer on an approval card that mirrors a lane's question reaches that lane, exactly once.
// Seen live in automate-2026-12-09-005520: the coordinator mirrored lane L3's AUT-WAIVE question as card #108, the
// owner answered "Keep parked" with a note at 13:14:46Z, and the coordinator could not pass it on (`lane-answer` reads
// stdin, and the kernel's policy refuses a pipe), so nothing reached L3 and the owner answered again in the Lanes tab.
// The kernel now delivers a mirrored card's answer itself through the owner's own lane path (`answerLane`).
// Never a real Loomwright: the script runner is a fake.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decideApproval, requestApproval } from "../src/approvals/store.js";
import { deliverCardAnswer, recoverCardDeliveries } from "../src/loomwright/lane-card.js";
import { answerLane } from "../src/loomwright/lane-view.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptResult, ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const T0 = new Date("2026-12-09T13:00:00.000Z");
const T1 = new Date("2026-12-09T13:14:46.000Z");
const RUN = "automate-2026-12-09-005520";
const OWNER_CMD = "/loomwright:automate --backlog b --parallel 3";
const WAIVE_TEXT = "The validation gate held this PR back: V2 Running system was not run. Waive this running-system step? Your answer note is recorded verbatim as the waiver words.";
const NOTE = "run Validation 2 first";

/** Lane L3's AUT-WAIVE question, as `lane-status --inbox --json` lists it. */
const waive = (lane = "L3", id = "toolu_0162JAiUQTqr6KLbiLEnxX44", text = WAIVE_TEXT) => ({ lane, tool_use_id: id, question: text, asked_at: "2026-12-09T12:50:00Z", header: "AUT-WAIVE", options: ["Waive this step", "Keep parked"] });

/** The coordinator's mirror of it: the same header, text and labels, with its own descriptions (card #108's shape). */
const mirror = (text = WAIVE_TEXT): OwnerQuestion[] => [
  {
    question: text,
    header: "AUT-WAIVE",
    multiSelect: false,
    options: [
      { label: "Waive this step", description: "Waive the V2 running-system step (lane L3); your note is recorded as the waiver words." },
      { label: "Keep parked", description: "Leave lane L3 parked escalated with validation_unrun." },
    ],
  },
];

let tmp: string;
let store: Store;
let checkout: string;
let coord: number;
let inbox: unknown[];
let answers: { args: readonly string[]; input: string | undefined }[];
let laneAnswerResult: ScriptResult;
/** A kernel killed while `lane-answer` runs: "before" dies before Loomwright takes the answer, "after" once it has. */
let killed: "before" | "after" | undefined;

const run: ScriptRun = async (_script, args, opts) => {
  if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes: [] })}\n`, stderr: "" };
  if (args[0] === "lane-answer") {
    answers.push({ args, input: opts?.input });
    if (killed === "before") return new Promise<ScriptResult>(() => {});
    // Loomwright's own record: once answered, the question leaves the inbox.
    if (laneAnswerResult.code === 0) inbox = inbox.filter((q) => (q as { tool_use_id: string }).tool_use_id !== args[2]);
    if (killed === "after") return new Promise<ScriptResult>(() => {});
    return laneAnswerResult;
  }
  return { code: 1, stdout: "", stderr: "unexpected" };
};
const installOf = (id: number): string | undefined => (id === coord ? "/lw-install" : undefined);
const deps = (boot = "kernel-1") => ({ run, installOf, envOf: () => ({ PATH: "/usr/bin" }), now: () => T1, boot });

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-lane-card-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "sandbox");
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('lwm', 'lwm', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  coord = session("running");
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lwm', ?, ?)")
    .run(resolvedPath(checkout), RUN, coord, OWNER_CMD, T0.toISOString());
  inbox = [waive()];
  answers = [];
  killed = undefined;
  laneAnswerResult = { code: 0, stdout: "lane-answer: note recorded and delivered to the lane as an annotation (never the decision)\nlane-launch: launched L3 (pid 25275)\n", stderr: "" };
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function session(status: string): number {
  return Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('lwm', ?, ?)").run(status, checkout).lastInsertRowid);
}

/** The coordinator's card, held as the session manager holds an `AskUserQuestion` call. */
function card(questions: OwnerQuestion[] = mirror(), sessionId = coord): number {
  return requestApproval(store, { agent: "lwm", sessionId, action: questionAction(questions), payload: questionPayload(questions), source: "rail" }, T0).id;
}

function answer(id: number, label: string, note?: string, by = "owner", text = WAIVE_TEXT): void {
  decideApproval(store, { id, decision: "once", by, client: "app", answers: { [text]: label }, ...(note === undefined ? {} : { notes: { [text]: note } }) }, T1);
}

const laneAnswered = () =>
  (store.prepare("SELECT payload_json FROM events WHERE kind = 'lane_answered' ORDER BY id").pluck().all() as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);

describe("a card that mirrors a lane's question (S1)", () => {
  it("the owner's card answer reaches the lane through lane-answer, with the note, recorded as the owner's", async () => {
    const id = card();
    answer(id, "Keep parked", NOTE);
    const out = await deliverCardAnswer(store, id, deps());
    expect(out).toMatchObject({ kind: "delivered", lane: "L3", tool_use_id: "toolu_0162JAiUQTqr6KLbiLEnxX44" });
    expect(answers).toHaveLength(1);
    expect(answers[0]?.args).toEqual(["lane-answer", `${lanesRootOf(resolvedPath(checkout), RUN)}/L3`, "toolu_0162JAiUQTqr6KLbiLEnxX44", "--owner-command", OWNER_CMD, "--via", "studio"]);
    expect(JSON.parse(answers[0]?.input ?? "null")).toEqual({ answers: { "0": "Keep parked" }, note: NOTE });
    expect(laneAnswered()).toEqual([
      expect.objectContaining({ by: "owner", client: "app", approval_id: id, lane: "L3", tool_use_id: "toolu_0162JAiUQTqr6KLbiLEnxX44", label: "Keep parked", note: NOTE, ok: true }),
    ]);
  });

  it("is delivered exactly once: a second delivery of the same card, or a Lanes tab answer after it, sends nothing more", async () => {
    const id = card();
    answer(id, "Waive this step", NOTE);
    await deliverCardAnswer(store, id, deps());
    // The recorded outcome is answered again; nothing is sent.
    expect(await deliverCardAnswer(store, id, deps())).toMatchObject({ kind: "delivered", lane: "L3" });
    const tab = await answerLane(store, checkout, { parent_run_id: RUN, lane: "L3", tool_use_id: "toolu_0162JAiUQTqr6KLbiLEnxX44", label: "Keep parked" }, deps());
    expect(tab).toMatchObject({ ok: false, error: "question_not_pending" });
    expect(answers).toHaveLength(1);
    expect(laneAnswered()).toHaveLength(1);
  });

  it("a question already answered in the Lanes tab is not answered again by the card, and says who answered it", async () => {
    const id = card();
    const tab = await answerLane(store, checkout, { parent_run_id: RUN, lane: "L3", tool_use_id: "toolu_0162JAiUQTqr6KLbiLEnxX44", label: "Keep parked", note: NOTE }, { ...deps(), client: "app" });
    expect(tab).toMatchObject({ ok: true });
    // S2: the Lanes tab's note goes to lane-answer as its note, and is recorded with the answer.
    expect(JSON.parse(answers[0]?.input ?? "null")).toEqual({ answers: { "0": "Keep parked" }, note: NOTE });
    expect(laneAnswered()[0]).toMatchObject({ by: "owner", client: "app", label: "Keep parked", note: NOTE });
    expect(laneAnswered()[0]).not.toHaveProperty("approval_id");
    answer(id, "Waive this step", NOTE);
    // The lane's question is gone from the inbox; the notified record is what ties the card to it.
    store
      .prepare("INSERT INTO events (at, kind, actor, task_id, session_id, payload_json) VALUES (?, 'lane_question_notified', 'kernel', NULL, ?, ?)")
      .run(T0.toISOString(), coord, JSON.stringify({ lane_run: 1, parent_run_id: RUN, lane: "L3", tool_use_id: "toolu_0162JAiUQTqr6KLbiLEnxX44", header: "AUT-WAIVE", question: WAIVE_TEXT, options: ["Waive this step", "Keep parked"] }));
    expect(await deliverCardAnswer(store, id, deps())).toMatchObject({ kind: "already_answered", lane: "L3", by: "owner", label: "Keep parked" });
    expect(answers).toHaveLength(1);
  });

  it("a card that quotes the lane's question inside its own text is a mirror; one that only shares the header and labels is not", async () => {
    const quoted = `Lane L3 asks: ${WAIVE_TEXT}`;
    const id = card(mirror(quoted));
    answer(id, "Keep parked", undefined, "owner", quoted);
    expect(await deliverCardAnswer(store, id, deps())).toMatchObject({ kind: "delivered", lane: "L3" });
    inbox = [waive("L4", "toolu_c")];
    const own = "The coordinator's own validation gate held its PR. Waive this step?";
    const mine = card(mirror(own));
    answer(mine, "Keep parked", undefined, "owner", own);
    expect(await deliverCardAnswer(store, mine, deps())).toEqual({ kind: "not_mirrored" });
    expect(answers).toHaveLength(1);
  });

  it("a Manager's card answer is delivered and recorded as the Manager's", async () => {
    const id = card();
    answer(id, "Keep parked", undefined, "lwm");
    expect(await deliverCardAnswer(store, id, deps())).toMatchObject({ kind: "delivered" });
    expect(JSON.parse(answers[0]?.input ?? "null")).toEqual({ answers: { "0": "Keep parked" } });
    expect(laneAnswered()[0]).toMatchObject({ by: "lwm", approval_id: id });
  });

  it("a card that mirrors no pending lane question, or one not yet answered, sends nothing", async () => {
    const other = mirror("Something else entirely?");
    const id = card(other);
    decideApproval(store, { id, decision: "once", by: "owner", answers: { "Something else entirely?": "Keep parked" } }, T1);
    expect(await deliverCardAnswer(store, id, deps())).toEqual({ kind: "not_mirrored" });
    const pending = card();
    expect(await deliverCardAnswer(store, pending, deps())).toEqual({ kind: "not_mirrored" });
    // A session outside the run's checkout never reaches its lanes.
    const stranger = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('lwm', 'running', ?)").run(join(tmp, "elsewhere")).lastInsertRowid);
    const far = card(mirror(), stranger);
    answer(far, "Keep parked");
    expect(await deliverCardAnswer(store, far, deps())).toEqual({ kind: "not_mirrored" });
    expect(answers).toHaveLength(0);
  });

  it("only the card's own run is answered: another open run on the same checkout, asking the same question, gets nothing", async () => {
    // Run X was killed before it read done, so its row stays open and its lane L3 still lists the question on disk.
    const OLD = "automate-2026-12-08-220000";
    const other = session("killed");
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lwm', ?, ?)")
      .run(resolvedPath(checkout), OLD, other, OWNER_CMD, T0.toISOString());
    const byRun = run;
    const scoped: ScriptRun = async (script, args, opts) => {
      // This run's lane already answered (gone from its inbox); only the killed run's L3 still lists the question.
      if (args[0] === "lane-status" && args.includes("--inbox")) {
        const id = args.some((a) => a.includes(OLD)) ? OLD : RUN;
        return { code: 0, stdout: `${JSON.stringify({ schema_version: 1, parent_run_id: id, questions: id === OLD ? [waive()] : [] })}\n`, stderr: "" };
      }
      return byRun(script, args, opts);
    };
    const id = card();
    answer(id, "Keep parked");
    expect(await deliverCardAnswer(store, id, { ...deps(), run: scoped, installOf: () => "/lw-install" })).toEqual({ kind: "not_mirrored" });
    expect(answers).toHaveLength(0);
  });

  it("two lanes asking the same question is ambiguous: nothing is sent, and the owner is told to answer in the Lanes tab", async () => {
    inbox = [waive("L2", "toolu_a"), waive("L3", "toolu_b")];
    const id = card();
    answer(id, "Keep parked");
    expect(await deliverCardAnswer(store, id, deps())).toMatchObject({ kind: "ambiguous", lanes: ["L2", "L3"] });
    expect(answers).toHaveLength(0);
    const n = store.prepare("SELECT title, body FROM notifications ORDER BY id DESC LIMIT 1").get() as { title: string; body: string };
    expect(n.title).toContain("not sent");
    expect(n.body).toContain("Lanes");
  });

  it("a refusal from Loomwright is told to the owner, and the card is not tried again", async () => {
    laneAnswerResult = { code: 1, stdout: "", stderr: "lane-answer: refused — L3 is parked on another question\n" };
    const id = card();
    answer(id, "Keep parked");
    expect(await deliverCardAnswer(store, id, deps())).toMatchObject({ kind: "failed", lane: "L3", message: expect.stringContaining("parked on another question") });
    expect(await deliverCardAnswer(store, id, deps())).toMatchObject({ kind: "failed" });
    expect(answers).toHaveLength(1);
    const n = store.prepare("SELECT title FROM notifications ORDER BY id DESC LIMIT 1").pluck().get() as string;
    expect(n).toContain("L3");
  });
});

// Invariant 2: a kernel killed between a card's claim and its outcome loses at most that step. The kernel that starts
// next on the same data finishes the delivery, exactly once: it sends the answer only to a question Loomwright still
// lists as pending, and never a second time to one it already took.
describe("a card delivery cut off by a killed kernel (invariant 2)", () => {
  /** The killed kernel: its delivery claimed the card, then never returned (`lane-answer` hangs, as a kill -9 leaves it). */
  async function killDuringDelivery(id: number, when: "before" | "after"): Promise<void> {
    killed = when;
    void deliverCardAnswer(store, id, deps("kernel-1"));
    await new Promise((r) => setTimeout(r, 20));
    expect(answers).toHaveLength(1);
    killed = undefined;
    const kinds = (store.prepare("SELECT json_extract(payload_json, '$.kind') FROM events WHERE kind = 'lane_card_delivery'").pluck().all() as string[]);
    expect(kinds).toEqual(["claimed"]);
    // The next kernel opens the same data.
    store.close();
    store = new Store({ dataDir: join(tmp, "data") });
  }

  it("killed before Loomwright took the answer: the next kernel's retry delivers it, once", async () => {
    const id = card();
    answer(id, "Keep parked", NOTE);
    await killDuringDelivery(id, "before");
    expect(await deliverCardAnswer(store, id, deps("kernel-2"))).toMatchObject({ kind: "delivered", lane: "L3" });
    expect(answers).toHaveLength(2);
    expect(JSON.parse(answers[1]?.input ?? "null")).toEqual({ answers: { "0": "Keep parked" }, note: NOTE });
    expect(await deliverCardAnswer(store, id, deps("kernel-2"))).toMatchObject({ kind: "delivered" });
    expect(answers).toHaveLength(2);
    expect(laneAnswered()).toEqual([expect.objectContaining({ approval_id: id, label: "Keep parked", ok: true })]);
  });

  it("killed before Loomwright took the answer: the next kernel's start delivers it, once", async () => {
    const id = card();
    answer(id, "Waive this step", NOTE);
    await killDuringDelivery(id, "before");
    const done = await recoverCardDeliveries(store, deps("kernel-2"));
    expect(done).toEqual([expect.objectContaining({ approval_id: id, kind: "delivered", lane: "L3" })]);
    expect(answers).toHaveLength(2);
    expect(await recoverCardDeliveries(store, deps("kernel-2"))).toEqual([]);
    expect(await deliverCardAnswer(store, id, deps("kernel-3"))).toMatchObject({ kind: "delivered" });
    expect(answers).toHaveLength(2);
  });

  it("killed after Loomwright took the answer: nothing is sent again, and the card is not reported as sent nowhere", async () => {
    const id = card();
    answer(id, "Keep parked");
    await killDuringDelivery(id, "after");
    const out = await deliverCardAnswer(store, id, deps("kernel-2"));
    expect(out).toMatchObject({ kind: "interrupted", lane: "L3", message: expect.stringContaining("no longer lists the question as pending") });
    expect(answers).toHaveLength(1);
  });

  it("killed after the kernel recorded Loomwright's acceptance: the retry reports it delivered and sends nothing", async () => {
    const id = card();
    answer(id, "Keep parked");
    // What the killed kernel left: its claim, and `lane_answered` for the card, but no outcome (events are append-only).
    const ev = (kind: string, payload: object) =>
      store.prepare("INSERT INTO events (at, kind, actor, task_id, session_id, payload_json) VALUES (?, ?, 'kernel', NULL, ?, ?)").run(T1.toISOString(), kind, coord, JSON.stringify(payload));
    ev("lane_card_delivery", { approval_id: id, kind: "claimed", boot: "kernel-1", parent_run_id: RUN, lane: "L3", tool_use_id: "toolu_0162JAiUQTqr6KLbiLEnxX44" });
    ev("lane_answered", { by: "owner", approval_id: id, lane_run: 1, parent_run_id: RUN, lane: "L3", tool_use_id: "toolu_0162JAiUQTqr6KLbiLEnxX44", label: "Keep parked", ok: true, line: "lane-answer: delivered" });
    inbox = [];
    expect(await deliverCardAnswer(store, id, deps("kernel-2"))).toMatchObject({ kind: "delivered", lane: "L3", line: "lane-answer: delivered" });
    expect(answers).toHaveLength(0);
  });

  // Review of #407: a kept answer (S4: lane-answer exit 4 or 3, answer-pending.json) records `ok: false, kept: true`.
  // Read back after a stop, it is Loomwright holding the answer for the coordinator's poll, not a refusal.
  it("killed after the kernel recorded a kept answer: the retry reports it delivered (kept), sends nothing and tells no failure", async () => {
    const id = card();
    answer(id, "Keep parked");
    const ev = (kind: string, payload: object) =>
      store.prepare("INSERT INTO events (at, kind, actor, task_id, session_id, payload_json) VALUES (?, ?, 'kernel', NULL, ?, ?)").run(T1.toISOString(), kind, coord, JSON.stringify(payload));
    ev("lane_card_delivery", { approval_id: id, kind: "claimed", boot: "kernel-1", parent_run_id: RUN, lane: "L3", tool_use_id: "toolu_0162JAiUQTqr6KLbiLEnxX44" });
    const kept = `lane-answer: answer kept pending (${RUN}.L3.answer-pending.json) — L3 reads answer_pending; the next /automate --resume poll delivers it`;
    ev("lane_answered", { by: "owner", approval_id: id, lane_run: 1, parent_run_id: RUN, lane: "L3", tool_use_id: "toolu_0162JAiUQTqr6KLbiLEnxX44", label: "Keep parked", ok: false, kept: true, line: kept });
    // A kept answer leaves the question pending in Loomwright's inbox.
    expect(await deliverCardAnswer(store, id, deps("kernel-2"))).toMatchObject({ kind: "delivered", lane: "L3", line: kept });
    expect(answers).toHaveLength(0);
    expect(store.prepare("SELECT COUNT(*) FROM notifications WHERE source = 'kernel:lane-card'").pluck().get()).toBe(0);
  });

  it("a delivery still running in this kernel is never sent a second time", async () => {
    const id = card();
    answer(id, "Keep parked");
    killed = "before";
    void deliverCardAnswer(store, id, deps("kernel-1"));
    await new Promise((r) => setTimeout(r, 20));
    expect(await deliverCardAnswer(store, id, deps("kernel-1"))).toMatchObject({ kind: "already_answered", lane: "L3" });
    expect(await recoverCardDeliveries(store, deps("kernel-1"))).toEqual([]);
    expect(answers).toHaveLength(1);
  });
});
