// S5 (owner, 2026-12-09): every lane inbox question is visible to the owner as one Approvals card plus one notification,
// exactly once per question, and the card's answer reaches the lane. S4: a held lane answer is reported as kept, not
// refused. Seen live in run automate-2026-12-09-005520: L3's PUSH-GUARD question (toolu_01A56ByoUdM2R4w3yEwu2vS5)
// waited ~8 hours with only an OS banner (notification 196, delivered 13:27Z), and L3-NEXT was notified three times
// because each coordinator resume (sessions 372, 374, 378) read it as new.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withdrawOwnerQuestions } from "../src/approvals/replace.js";
import { decideApproval, getApproval } from "../src/approvals/store.js";
import { LANE_CARD_SOURCE, laneCardsOf, settleLaneCards } from "../src/loomwright/lane-card.js";
import { LANE_QUESTION_NOTIFIED_EVENT, LANE_QUESTION_SOURCE, answerLane, notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptResult, ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { ownerQuestionsOf } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const T0 = new Date("2026-12-09T13:27:29.000Z");
const RUN = "automate-2026-12-09-005520";
const OWNER_CMD = "/loomwright:automate --backlog b --parallel 3";
const PG = "toolu_01A56ByoUdM2R4w3yEwu2vS5";
const PG_TEXT = "The fix-now worker committed dd64067f but the push to PR #1135 was DENIED by guard-finalize-publish.sh. How should L3 proceed?";
const PG_OPTIONS = ["Re-write finalize marker", "Close stale run as failed", "Don't push; stop here"];

/** L3's PUSH-GUARD question, as `lane-status --inbox --json` lists it. */
const pushGuard = (over: Record<string, unknown> = {}) => ({ lane: "L3", tool_use_id: PG, question: PG_TEXT, asked_at: "2026-12-09T13:27:20Z", header: "PUSH-GUARD", options: PG_OPTIONS, ...over });

let tmp: string;
let store: Store;
let checkout: string;
let coord: number;
let laneRun: number;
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
const cardDeps = () => ({ run, installOf, envOf: () => ({ PATH: "/usr/bin" }), now: () => T0, boot: "kernel-1" });

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-lane-question-card-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "sandbox");
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('lwm', 'lwm', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  coord = session("completed");
  laneRun = Number(
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lwm', ?, ?)")
      .run(resolvedPath(checkout), RUN, coord, OWNER_CMD, "2026-12-08T19:20:00.000Z").lastInsertRowid,
  );
  inbox = [pushGuard()];
  answers = [];
  laneAnswerResult = { code: 0, stdout: `lane-launch: launched L3 (pid 48219, session 358127ee) (resume after answer ${PG} via cli)\n`, stderr: "" };
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function session(status: string): number {
  return Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('lwm', ?, ?)").run(status, checkout).lastInsertRowid);
}

const notifications = () => store.prepare<[], { source: string; title: string }>("SELECT source, title FROM notifications ORDER BY id").all();
const pendingCards = () => laneCardsOf(store).filter((c) => getApproval(store, c.approval_id)?.status === "pending");
const messages = () => store.prepare<[], number>("SELECT COUNT(*) FROM event_queue WHERE kind = 'message'").pluck().get() as number;

function approve(id: number, label: string, note?: string): void {
  decideApproval(store, { id, decision: "once", by: "owner", client: "app", answers: { [PG_TEXT]: label }, ...(note === undefined ? {} : { notes: { [PG_TEXT]: note } }) }, T0);
}

describe("a lane question is surfaced as one Approvals card plus one notification (S5)", () => {
  it("holds one kernel card per pending question, with the lane's own options, and one notification, however many passes read it", async () => {
    expect(await notifyLaneQuestions(store, notifyDeps())).toBe(1);
    expect(await notifyLaneQuestions(store, notifyDeps())).toBe(0);
    const cards = laneCardsOf(store);
    expect(cards).toEqual([{ approval_id: expect.any(Number), lane_run: laneRun, parent_run_id: RUN, lane: "L3", tool_use_id: PG }]);
    const row = getApproval(store, cards[0]?.approval_id ?? 0);
    expect(row).toMatchObject({ status: "pending", requesting_session: null });
    expect(ownerQuestionsOf(JSON.parse(row?.payload_json ?? "null"))).toEqual([
      { question: PG_TEXT, header: "PUSH-GUARD", multiSelect: false, options: PG_OPTIONS.map((label) => ({ label, description: "" })) },
    ]);
    // One notification: the lane question's own words, not a second generic approval notice.
    expect(notifications()).toEqual([{ source: LANE_QUESTION_SOURCE, title: "Lane L3 asks: PUSH-GUARD" }]);
  });

  it("notifies a question once across coordinator resumes (seen live: L3-NEXT notified by sessions 372, 374 and 378)", async () => {
    await notifyLaneQuestions(store, notifyDeps());
    for (let i = 0; i < 3; i += 1) {
      store.prepare("UPDATE lane_runs SET coordinator_session = ? WHERE id = ?").run(session("completed"), laneRun);
      expect(await notifyLaneQuestions(store, notifyDeps())).toBe(0);
    }
    expect(notifications()).toHaveLength(1);
    expect(laneCardsOf(store)).toHaveLength(1);
    expect(store.prepare("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(LANE_QUESTION_NOTIFIED_EVENT)).toBe(1);
  });

  it("gives a question notified before cards existed its card, with no second notification", async () => {
    // What the kernel before this change recorded for PUSH-GUARD: the notified event, no card.
    store
      .prepare("INSERT INTO events (kind, actor, session_id, payload_json) VALUES (?, 'kernel', ?, ?)")
      .run(LANE_QUESTION_NOTIFIED_EVENT, coord, JSON.stringify({ lane_run: laneRun, parent_run_id: RUN, lane: "L3", tool_use_id: PG, header: "PUSH-GUARD", notification_id: 196 }));
    expect(await notifyLaneQuestions(store, notifyDeps())).toBe(0);
    expect(pendingCards()).toHaveLength(1);
    expect(notifications()).toEqual([]);
  });

  it("a scope hold, or a question with fewer than two options, gets the notification only (no card can answer it)", async () => {
    inbox = [
      { lane: "L1", tool_use_id: "scope_hold", question: "L1 may share files with L2", asked_at: "2026-12-09T13:00:00Z", header: "AUT-OVERLAP", options: ["Continue", "Serialize", "Defer", "Drop"] },
      pushGuard({ lane: "L2", tool_use_id: "toolu_one", options: ["OK"] }),
    ];
    expect(await notifyLaneQuestions(store, notifyDeps())).toBe(2);
    expect(laneCardsOf(store)).toEqual([]);
    expect(notifications()).toHaveLength(2);
  });

  it("deciding the card queues no message to any session: the kernel delivers it", async () => {
    await notifyLaneQuestions(store, notifyDeps());
    approve(laneCardsOf(store)[0]?.approval_id ?? 0, "Re-write finalize marker");
    expect(messages()).toBe(0);
  });

  it("a kernel start withdraws a session's stranded question card but never a lane's", async () => {
    await notifyLaneQuestions(store, notifyDeps());
    withdrawOwnerQuestions(store, null, "kernel_start", T0.toISOString());
    expect(pendingCards()).toHaveLength(1);
  });
});

describe("the card's answer reaches the lane, once (S5)", () => {
  it("an approved card runs lane-answer with the owner's label and note, recorded as the owner's with the card", async () => {
    await notifyLaneQuestions(store, notifyDeps());
    const id = laneCardsOf(store)[0]?.approval_id ?? 0;
    approve(id, "Re-write finalize marker", "then push once");
    const out = await settleLaneCards(store, cardDeps());
    expect(out).toEqual([expect.objectContaining({ approval_id: id, kind: "delivered", lane: "L3", tool_use_id: PG })]);
    expect(answers).toHaveLength(1);
    expect(answers[0]?.args).toEqual(["lane-answer", `${lanesRootOf(resolvedPath(checkout), RUN)}/L3`, PG, "--owner-command", OWNER_CMD, "--via", "studio"]);
    expect(JSON.parse(answers[0]?.input ?? "null")).toEqual({ answers: { "0": "Re-write finalize marker" }, note: "then push once" });
    const answered = store.prepare("SELECT payload_json FROM events WHERE kind = 'lane_answered'").pluck().all() as string[];
    expect(answered.map((p) => JSON.parse(p) as unknown)).toEqual([expect.objectContaining({ by: "owner", client: "app", approval_id: id, lane: "L3", tool_use_id: PG, ok: true })]);
    // Settled once: later passes send nothing.
    expect(await settleLaneCards(store, cardDeps())).toEqual([]);
    expect(answers).toHaveLength(1);
  });

  it("D241: a pass that found nothing reads no card again until a row is written, and an approval is sent on the very next pass", async () => {
    await notifyLaneQuestions(store, notifyDeps());
    const id = laneCardsOf(store)[0]?.approval_id ?? 0;
    expect(await settleLaneCards(store, cardDeps())).toEqual([]);
    const read = vi.spyOn(store, "prepare");
    expect(await settleLaneCards(store, cardDeps())).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
    approve(id, "Re-write finalize marker", "then push once");
    expect(await settleLaneCards(store, cardDeps())).toEqual([expect.objectContaining({ approval_id: id, kind: "delivered" })]);
  });

  it("a card the owner has not decided, or declined, sends nothing", async () => {
    await notifyLaneQuestions(store, notifyDeps());
    expect(await settleLaneCards(store, cardDeps())).toEqual([]);
    decideApproval(store, { id: laneCardsOf(store)[0]?.approval_id ?? 0, decision: "deny", by: "owner" }, T0);
    expect(await settleLaneCards(store, cardDeps())).toEqual([]);
    expect(answers).toEqual([]);
  });

  it("a question answered on the Lanes tab withdraws its card on the next pass, and a card answered after that sends nothing", async () => {
    await notifyLaneQuestions(store, notifyDeps());
    const id = laneCardsOf(store)[0]?.approval_id ?? 0;
    expect(await answerLane(store, checkout, { parent_run_id: RUN, lane: "L3", tool_use_id: PG, label: "Re-write finalize marker" }, cardDeps())).toMatchObject({ ok: true });
    await notifyLaneQuestions(store, notifyDeps());
    expect(getApproval(store, id)).toMatchObject({ status: "denied", decided_by: "kernel" });
    expect(answers).toHaveLength(1);
  });

  it("a settled run withdraws its pending lane cards", async () => {
    await notifyLaneQuestions(store, notifyDeps());
    store.prepare("UPDATE lane_runs SET settled_at = ? WHERE id = ?").run("2026-12-09T20:00:00.000Z", laneRun);
    await notifyLaneQuestions(store, notifyDeps());
    expect(pendingCards()).toEqual([]);
  });

  it("a card answered after its question left the inbox is not sent, and the owner is told", async () => {
    await notifyLaneQuestions(store, notifyDeps());
    const id = laneCardsOf(store)[0]?.approval_id ?? 0;
    approve(id, "Don't push; stop here");
    inbox = [];
    expect(await settleLaneCards(store, cardDeps())).toEqual([expect.objectContaining({ approval_id: id, kind: "failed", lane: "L3" })]);
    expect(answers).toEqual([]);
    expect(notifications().filter((n) => n.source === LANE_CARD_SOURCE)).toHaveLength(1);
  });
});

describe("a lane answer Loomwright keeps for later is reported as kept (S4)", () => {
  it("lane-answer exit 4 (held for load) answers ok and says the lane relaunches later, never a refusal", async () => {
    laneAnswerResult = {
      code: 4,
      stdout: `lane-answer: answer kept pending (${RUN}.L3.answer-pending.json) — L3 reads answer_pending; the next /automate --resume poll delivers it (lane-answer <lane_dir> --deliver-pending --owner-command '<cmd>')\n`,
      stderr: "",
    };
    const out = await answerLane(store, checkout, { parent_run_id: RUN, lane: "L3", tool_use_id: PG, label: "Re-write finalize marker" }, cardDeps());
    expect(out).toMatchObject({ ok: true, status: "kept" });
    expect(out.ok && out.line).toMatch(/kept your answer/);
    const answered = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'lane_answered'").pluck().get() as string) as Record<string, unknown>;
    // Not an accepted answer: the question is still pending in Loomwright's inbox until the coordinator delivers it.
    expect(answered).toMatchObject({ ok: false, kept: true });
  });
});
