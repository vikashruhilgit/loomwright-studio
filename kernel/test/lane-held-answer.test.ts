// D190: a lane question whose answer Loomwright keeps (the Mac is too busy to start the lane again) is answered: its card
// is decided at once, says who answered and that the answer waits, and comes back to the owner if the answer is lost.
// Live, card 356 (run automate-2026-12-17-202218, lane L31's SUP-PUBLISH, 2026-12-24): the Manager answered at
// 12:22:15Z, Loomwright kept it (`answer_pending`), and the card went on asking the owner. Never a real Loomwright: the
// script is a fake that writes the files Loomwright 19.1.0's `lane-answer` writes.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { holdApproval, laneQuestionHold } from "../src/approvals/hold.js";
import { managerAnsweredBy } from "../src/approvals/provenance.js";
import { approvalView, decideApproval, getApproval, listApprovals, requestApproval } from "../src/approvals/store.js";
import type { ApprovalView } from "../src/approvals/store.js";
import { laneCardOfTwin } from "../src/automate/lane-twin.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { laneQuestionSettled } from "../src/automate/stale-run-wake.js";
import { boardColumnOf } from "../src/gui/paused-runs.js";
import { laneCardsOf, settleLaneCards } from "../src/loomwright/lane-card.js";
import { answerLane, notifyLaneQuestions, workspaceLanes } from "../src/loomwright/lane-view.js";
import type { LaneAnswerDeps } from "../src/loomwright/lane-view.js";
import { lanesRootOf, readHeldAnswer, readLanesOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { heldAnswerRelayDenial, laneAnswerRelayOf } from "../src/sessions/lane-answer-relay.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-17-202218";
const OWNER_CMD = "/loomwright:automate --backlog b --parallel 3";
const Q = "toolu_01HeldAnswerL31";
const TEXT = "L31's work is ready to publish. Push the branch and open the pull request?";
const PUSH = "Push and open PR";
const KEEP = "Keep local";
const MANAGER = "lwm";

let tmp: string;
let store: Store;
let checkout: string;
let coord: number;
let laneRun: number;
let clock: number;
let inbox: Record<string, unknown>[];
/** Whether Loomwright keeps an answer (admission holds the relaunch) or gives it to the lane. */
let busy: boolean;
let sent: string[];
/** Runs while `lane-answer` runs, after it kept the answer. */
let during: (() => Promise<void>) | undefined;

const now = (): Date => new Date(clock);
const tick = (ms = 15_000): void => {
  clock += ms;
};
const pendingFile = (): string => join(resolvedPath(checkout), ".supervisor", "automate", `${RUN}.L31.answer-pending.json`);
const laneDir = (): string => `${lanesRootOf(resolvedPath(checkout), RUN)}/L31`;

function keep(label: string, via: string, id = Q): void {
  mkdirSync(join(resolvedPath(checkout), ".supervisor", "automate"), { recursive: true });
  writeFileSync(pendingFile(), JSON.stringify({ schema_version: 1, lane: "L31", tool_use_id: id, answers: { "0": label }, note: null, via, held_at: now().toISOString() }));
}
/** Loomwright hands the kept (or a new) answer to the lane: the answer file first, then the kept one is removed. */
function deliver(label: string, via = "studio-manager"): void {
  mkdirSync(join(laneDir(), ".supervisor", "inbox", "answers"), { recursive: true });
  writeFileSync(join(laneDir(), ".supervisor", "inbox", "answers", `${Q}.json`), JSON.stringify({ answers: { [TEXT]: label }, note: null, source: "human", via, at: now().toISOString() }));
  rmSync(pendingFile(), { force: true });
  inbox = [];
}

const run: ScriptRun = async (_script, args, opts) => {
  if (args[0] === "lane-status") {
    return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes: [{ lane: "L31", path: laneDir(), state: "answer_pending" }] })}\n`, stderr: "" };
  }
  if (args[0] === "lane-answer") {
    const label = (JSON.parse(opts.input ?? "{}") as { answers: Record<string, string> }).answers["0"] as string;
    const via = args[args.indexOf("--via") + 1] as string;
    sent.push(label);
    if (!busy) {
      deliver(label, via);
      return { code: 0, stdout: "lane-answer: answered L31\n", stderr: "" };
    }
    keep(label, via);
    await during?.();
    return { code: 4, stdout: "lane-answer: answer kept pending — L31\nlane-launch: HELD (load)\n", stderr: "" };
  }
  return { code: 1, stdout: "", stderr: "unexpected" };
};
const installOf = (): string => "/lw-install";
const pass = (): Promise<number> => {
  tick();
  return notifyLaneQuestions(store, { run, installOf, now });
};
const deps = (over: Partial<LaneAnswerDeps> = {}): LaneAnswerDeps => ({ run, installOf, envOf: () => ({ PATH: "/usr/bin" }), now, ...over });
const asManager = { by: MANAGER, answeredBy: managerAnsweredBy(MANAGER, true) };
const answer = (label: string, over: Partial<LaneAnswerDeps> = {}) => {
  tick();
  return answerLane(store, checkout, { parent_run_id: RUN, lane: "L31", tool_use_id: Q, label }, deps(over));
};
const deliverCards = () => settleLaneCards(store, { run, installOf, envOf: () => ({ PATH: "/usr/bin" }), now, boot: "kernel-1" });

const cardIds = (): number[] => laneCardsOf(store).map((c) => c.approval_id);
const view = (id: number): ApprovalView => approvalView(store, getApproval(store, id)!);
const pendingIds = (): number[] => listApprovals(store).map((a) => a.id);
const titles = (): string[] => store.prepare("SELECT title FROM notifications ORDER BY id").pluck().all() as string[];
const count = (kind: string): number => store.prepare("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(kind) as number;
const ownerAnswers = (id: number, label: string) => decideApproval(store, { id, decision: "once", by: "owner", client: "app", answers: { [TEXT]: label } }, now());
const MANAGER_WHO = { role: "manager", agent: MANAGER, mode: "auto" };

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), "studio-held-answer-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "sandbox");
  clock = Date.parse("2026-12-24T12:21:40.000Z");
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER, MANAGER);
  const ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, now().toISOString(), now().toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, now().toISOString());
  coord = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'completed', ?)").run(MANAGER, checkout).lastInsertRowid);
  const launch = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "o/r", workspace_id: ws, backlog: ".supervisor/requirements/x/_BACKLOG.md" } };
  const queued = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(launch)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${queued}:automate-run`, JSON.stringify({ session_id: coord }));
  laneRun = Number(
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(resolvedPath(checkout), RUN, coord, MANAGER, OWNER_CMD, now().toISOString()).lastInsertRowid,
  );
  inbox = [{ lane: "L31", tool_use_id: Q, question: TEXT, asked_at: now().toISOString(), header: "SUP-PUBLISH", options: [PUSH, KEEP] }];
  busy = true;
  sent = [];
  during = undefined;
  await pass();
  expect(pendingIds()).toHaveLength(1);
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("an answer Loomwright keeps decides the question's card (live: card 356)", () => {
  it("the Manager's: the card stops asking at once, and says who answered, what, and that it waits", async () => {
    const [id] = cardIds() as [number];
    expect(await answer(PUSH, asManager)).toMatchObject({ ok: true, status: "kept", line: expect.stringContaining("kept the answer for L31") });
    expect(pendingIds()).toEqual([]);
    expect(view(id)).toMatchObject({
      status: "approved", decided_by: MANAGER, answers: { [TEXT]: PUSH }, answered_by: MANAGER_WHO,
      lane_delivery: { state: "waiting", label: PUSH, answered_by: MANAGER_WHO },
    });
    // The lane still lists the question: later passes keep the card as it is, ask nothing and notify nothing.
    await pass();
    await pass();
    expect(pendingIds()).toEqual([]);
    expect(count("approval_answer_held")).toBe(1);
    expect(titles()).toEqual(["Lane L31 asks: SUP-PUBLISH"]);
    // Nothing wakes the Manager for it, and the decided card is never sent.
    expect(laneQuestionSettled(store, laneRun, "L31", Q)).toBeDefined();
    await deliverCards();
    expect(sent).toEqual([PUSH]);
  });

  it("one kept before this kernel looked (a run session's own lane-answer, or a stopped kernel) decides it on the next pass", async () => {
    const [id] = cardIds() as [number];
    keep(PUSH, "cli");
    await pass();
    expect(pendingIds()).toEqual([]);
    expect(view(id)).toMatchObject({ status: "approved", answered_by: { role: "outside" }, lane_delivery: { state: "waiting", label: PUSH } });
  });

  it("a question first read with its answer already kept raises no card and no notification, unless that answer is lost", async () => {
    const second = "toolu_01Second";
    inbox = [{ ...inbox[0], tool_use_id: second }];
    keep(PUSH, "cli", second);
    const before = titles().length;
    await pass();
    expect(pendingIds()).toEqual([]);
    expect(titles()).toHaveLength(before);
    rmSync(pendingFile());
    await pass();
    expect(pendingIds()).toHaveLength(1);
    expect(titles()).toHaveLength(before + 1);
  });

  it("a file for another question, or one that does not read, keeps the question with the owner", async () => {
    keep(PUSH, "cli", "toolu_01Other");
    await pass();
    expect(pendingIds()).toHaveLength(1);
    writeFileSync(pendingFile(), "{ not json");
    await pass();
    expect(pendingIds()).toHaveLength(1);
  });

  it("the owner's own card answer behaves the same: decided, waiting, theirs", async () => {
    const [id] = cardIds() as [number];
    ownerAnswers(id, PUSH);
    expect(await deliverCards()).toMatchObject([{ kind: "delivered" }]);
    expect(view(id)).toMatchObject({ status: "approved", decided_by: "owner", lane_delivery: { state: "waiting", label: PUSH, answered_by: { role: "owner" } } });
    await pass();
    expect(pendingIds()).toEqual([]);
  });
});

describe("the kept answer reaches the lane", () => {
  it("the card says delivered, once, and asks nothing more", async () => {
    const [id] = cardIds() as [number];
    await answer(PUSH, asManager);
    deliver(PUSH);
    await pass();
    await pass();
    expect(view(id)).toMatchObject({ status: "approved", lane_delivery: { state: "delivered", label: PUSH } });
    expect(count("approval_answer_settled")).toBe(1);
    expect(cardIds()).toEqual([id]);
    expect(titles()).toHaveLength(1);
  });

  it("an answer Loomwright takes at once has no waiting state", async () => {
    busy = false;
    const [id] = cardIds() as [number];
    await answer(PUSH, asManager);
    await pass();
    expect(view(id).status).toBe("approved");
    expect(view(id)).not.toHaveProperty("lane_delivery");
  });
});

describe("the kept answer is lost while the lane still asks", () => {
  it.each([
    ["the Manager's", () => answer(PUSH, asManager)],
    ["the owner's", async () => {
      ownerAnswers((cardIds() as [number])[0], PUSH);
      await deliverCards();
    }],
  ])("%s: the question comes back as a new card held for the owner, with one notification", async (_who, give) => {
    const [id] = cardIds() as [number];
    await give();
    await pass();
    rmSync(pendingFile());
    await pass();
    await pass();
    const [back] = pendingIds() as [number];
    expect(pendingIds()).toHaveLength(1);
    expect(back).not.toBe(id);
    expect(view(id)).toMatchObject({ status: "approved", lane_delivery: { state: "lost", returned_as: back } });
    expect(view(back)).toMatchObject({ status: "pending", asks_again: { card: id, label: PUSH }, owner_hold: { held_at: expect.any(String) }, payload: { lane: "L31", tool_use_id: Q } });
    expect(titles()).toEqual(["Lane L31 asks: SUP-PUBLISH", "Lane L31 asks again: SUP-PUBLISH"]);
    // Held for the owner: no automatic path answers it; the owner's answer reaches the lane.
    expect(laneQuestionHold(store, laneRun, "L31", Q)).toBe(back);
    busy = false;
    ownerAnswers(back, KEEP);
    expect((await deliverCards()).at(-1)).toMatchObject({ approval_id: back, kind: "delivered" });
    expect(sent.at(-1)).toBe(KEEP);
    await pass();
    expect(pendingIds()).toEqual([]);
  });

  it("the coordinator's copy of the question folds into the new card too", async () => {
    await answer(PUSH, asManager);
    rmSync(pendingFile());
    await pass();
    tick();
    const questions = [{ question: TEXT, header: "SUP-PUBLISH", multiSelect: false, options: [PUSH, KEEP].map((label) => ({ label, description: "" })) }];
    const twin = requestApproval(store, { agent: MANAGER, sessionId: coord, action: questionAction(questions), payload: questionPayload(questions), source: "tool" }, now()).id;
    expect(laneCardOfTwin(store, twin)).toBe(cardIds().at(-1));
  });

  it("a delivery between the two reads is never read as lost", async () => {
    await answer(PUSH, asManager);
    // Loomwright writes the lane's answer before it removes the kept one, and this pass still lists the question.
    const listed = inbox;
    deliver(PUSH);
    inbox = listed;
    await pass();
    expect(pendingIds()).toEqual([]);
    expect(view((cardIds() as [number])[0]).lane_delivery?.state).toBe("delivered");
  });

  it("a lane that stopped asking, or a run that closed, asks nobody", async () => {
    const [id] = cardIds() as [number];
    await answer(PUSH, asManager);
    rmSync(pendingFile());
    store.prepare("UPDATE lane_runs SET settled_at = ? WHERE id = ?").run(now().toISOString(), laneRun);
    await pass();
    expect(view(id).lane_delivery?.state).toBe("run_closed");
    expect(pendingIds()).toEqual([]);
  });
});

describe("a second answer while one waits", () => {
  it("the owner's replaces the Manager's, from the Lanes page", async () => {
    const [id] = cardIds() as [number];
    await answer(PUSH, asManager);
    expect(await answer(KEEP)).toMatchObject({ ok: true, status: "kept", line: expect.stringContaining("kept your answer") });
    expect(readHeldAnswer({ checkout: resolvedPath(checkout), parent_run_id: RUN }, { lane: "L31", tool_use_id: Q })?.label).toBe(KEEP);
    expect(view(id).lane_delivery).toMatchObject({ state: "waiting", label: KEEP, answered_by: { role: "owner" } });
  });

  it("the Manager's, a standing answer's and a run session's never replace the owner's", async () => {
    await answer(KEEP);
    expect(await answer(PUSH, asManager)).toMatchObject({ ok: false, error: "answer_held", message: expect.stringContaining(KEEP) });
    expect(await answer(PUSH, { by: "owner", answeredBy: { role: "owner", agent: null, mode: null, standing: 3 } })).toMatchObject({ ok: false, error: "answer_held" });
    expect(sent).toEqual([KEEP]);
    const cmd = `bash /lw/scripts/automate-lanes.sh lane-answer ${laneDir()} ${Q} --answer '${PUSH}' --owner-command '/x'`;
    expect(heldAnswerRelayDenial(store, laneAnswerRelayOf(store, cmd)!)).toContain("--deliver-pending");
    expect(laneAnswerRelayOf(store, `bash /lw/scripts/automate-lanes.sh lane-answer ${laneDir()} --deliver-pending --owner-command '/x'`)).toBeUndefined();
  });

  it("a card can't be declined or answered again once its answer waits", async () => {
    const [id] = cardIds() as [number];
    await answer(PUSH, asManager);
    expect(() => decideApproval(store, { id, decision: "deny", by: "owner" }, now())).toThrow(/not pending/);
    expect(() => ownerAnswers(id, KEEP)).toThrow(/not pending/);
  });

  it("'Leave for me' set while the Manager's answer was being sent still wins: the card stays, and the owner's answer replaces it", async () => {
    const [id] = cardIds() as [number];
    during = async () => {
      holdApproval(store, { id, client: "app" }, now());
    };
    await answer(PUSH, asManager);
    during = undefined;
    await pass();
    expect(view(id)).toMatchObject({ status: "pending", owner_hold: {}, lane_delivery: { state: "waiting", label: PUSH } });
    ownerAnswers(id, KEEP);
    await deliverCards();
    expect(sent).toEqual([PUSH, KEEP]);
    expect(view(id).lane_delivery).toMatchObject({ state: "waiting", label: KEEP, answered_by: { role: "owner" } });
  });
});

describe("the rest of Studio agrees with the card", () => {
  it("the coordinator's own copy of the question closes with the kept answer, so it can hand that answer over", async () => {
    const questions = [{ question: TEXT, header: "SUP-PUBLISH", multiSelect: false, options: [PUSH, KEEP].map((label) => ({ label, description: "" })) }];
    const twin = requestApproval(store, { agent: MANAGER, sessionId: coord, action: questionAction(questions), payload: questionPayload(questions), source: "tool" }, now()).id;
    await answer(PUSH, asManager);
    await pass();
    expect(view(twin)).toMatchObject({ status: "approved", answers: { [TEXT]: PUSH }, lane_twin_of: { lane: "L31" } });
    expect(pendingIds()).toEqual([]);
  });

  it("the lane's question carries its kept answer and counts as none, and the lane waits on nobody", async () => {
    mkdirSync(join(laneDir(), ".supervisor", "inbox", "questions"), { recursive: true });
    writeFileSync(join(laneDir(), ".supervisor", "inbox", "questions", `${Q}.json`), "{}");
    mkdirSync(join(resolvedPath(checkout), ".supervisor", "automate"), { recursive: true });
    writeFileSync(join(resolvedPath(checkout), ".supervisor", "automate", `${RUN}.lanes`), `L31\t${laneDir()}\titem.md\t-\t-\t-\t-\tactive\n`);
    const lanes = () => readLanesOf(resolvedPath(checkout), RUN, () => undefined, clock)!;
    expect(lanes().counts).toMatchObject({ waiting: 1, running: 0 });
    expect((await workspaceLanes(store, checkout, { run, installOf }))[0]).toMatchObject({ lanes: [{ lane: "L31", questions: 1 }] });
    await answer(PUSH, asManager);
    expect(existsSync(pendingFile())).toBe(true);
    expect(lanes()).toMatchObject({ counts: { waiting: 0, running: 1 }, live: [{ state: "awaiting_input", answer_held: true }] });
    expect(boardColumnOf({ status: "running", lanes: lanes().live }, false)).toBe("working");
    const [viewed] = await workspaceLanes(store, checkout, { run, installOf });
    expect(viewed).toMatchObject({ lanes: [{ lane: "L31", questions: 0 }], questions: [{ held_answer: { label: PUSH, answered_by: MANAGER_WHO } }] });
  });
});
