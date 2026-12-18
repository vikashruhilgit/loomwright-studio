// D153: a pending lane card raised before a fix keeps up with its question's shape.
//
// Live, run automate-2026-12-17-202218 (vikashruhilgit/loomwright, lane L3), read with `sqlite3 -readonly` from studio.db
// on 2026-12-18: card #244 ("Which fixes", requested 10:23:31Z) was raised while the kernel still hard-coded
// `multiSelect: false` in `laneCardPayload`. L3's own AskUserQuestion (`toolu_01LXKuDr2nbddJ6uMxrA1ZfD`) asked with
// `multiSelect: true`. D152 (#539) fixed the build at 11:50Z, but #244's stored payload kept `false`, so the card showed
// radio buttons and the owner could not give the three picks L3 needs. STORED_244 is #244's payload, as stored then,
// and its `lane_question_notified` event had no multi-select mark (event 136467).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decideApproval, getApproval, requestApproval } from "../src/approvals/store.js";
import { parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { appendEvent } from "../src/loop/internal.js";
import { deliverCardAnswer } from "../src/loomwright/lane-card.js";
import { LANE_CARD_REFRESHED_EVENT, LANE_QUESTION_NOTIFIED_EVENT, notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { Store } from "../src/store/index.js";
import { LIVE_RUN_ID, installRunFiles, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const CARD_244 =
  "You chose \"Fix selected on this PR\" for PR #1245's dismissed findings, but no draft numbers came with it. Which ones should the single fix pass handle? Unpicked drafts become follow-ups. (Note: #4 is the Loomwright ground-truth docs, which needs a loomwright/ edit plus a changelog.d fragment. The plan ruled that out for this selvedge-only PR.)";
const WHICH_OPTIONS = ["1. describeSource text", "2. Deferred follow-ups", "3. Approve-hint re-review", "4. Loomwright ground-truth docs"];
const PICKS = ["1. describeSource text", "2. Deferred follow-ups", "3. Approve-hint re-review"];
const TOOL_244 = "toolu_01LXKuDr2nbddJ6uMxrA1ZfD";
const T0 = new Date("2026-12-18T10:00:00.000Z");
const T_244 = new Date("2026-12-18T10:23:31.975Z");
const T1 = new Date("2026-12-18T12:00:00.000Z");
const MANAGER = "lw-manager";
const RUN = LIVE_RUN_ID;
const CATALOG: CatalogRead = { ok: true, version: "18.28.0", rows: parseCatalog("AUT-DISMISS\thuman-only\tFix none (follow-up all)|Fix all listed on this PR|Fix selected on this PR?\tdismissed findings") };

/** #244's stored payload, as the pre-D152 kernel built it (`multiSelect: false`), for this test's run and lane run. */
const stored244 = (laneRun: number): Record<string, unknown> => ({
  kind: "owner_question",
  lane: "L3",
  lane_run: laneRun,
  parent_run_id: RUN,
  questions: [{ header: "Which fixes", multiSelect: false, options: WHICH_OPTIONS.map((label) => ({ description: "", label })), question: CARD_244 }],
  source: "lane-question",
  tool: "AskUserQuestion",
  tool_use_id: TOOL_244,
});

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
let coord: number;
let laneRun: number;
const calls: { args: string[]; input: string | undefined }[] = [];
let pending: { tool: string; header: string; question: string; options: string[]; multiSelect: boolean }[] = [];
const scripts: ScriptRun = async (_s, args, opts) => {
  calls.push({ args: [...args], input: opts.input });
  if (args[0] === "lane-status") {
    const questions = pending.map((p) => ({ lane: "L3", tool_use_id: p.tool, question: p.question, asked_at: "2026-12-18T10:23:19Z", header: p.header, options: p.options }));
    const doc = args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions } : { lanes: [{ lane: "L3", path: laneDir(), state: "awaiting_input", questions: pending.map((p) => p.tool) }] };
    return { code: 0, stdout: `${JSON.stringify(doc)}\n`, stderr: "" };
  }
  if (args[0] === "lane-answer") {
    pending = pending.filter((p) => p.tool !== args[2]);
    return { code: 0, stdout: "lane-launch: launched L3 (pid 92774) (resume after answer via studio)\n", stderr: "" };
  }
  return { code: 1, stdout: "", stderr: "unexpected" };
};
const laneDir = (): string => join(lanesRootOf(resolvedPath(checkout), RUN), "L3");
const questionFile = (tool: string): string => join(laneDir(), ".supervisor", "inbox", "questions", `${tool}.json`);
const installOf = (id: number): string | undefined => (id === coord ? "/lw-install" : undefined);
const laneDeps = () => ({ run: scripts, installOf, envOf: () => ({ PATH: "/usr/bin" }), now: () => T1 });
const events = (kind: string): Record<string, unknown>[] => (store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind) as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);
const laneAnswers = (): { args: string[]; body: Record<string, unknown> }[] => calls.filter((c) => c.args[0] === "lane-answer").map((c) => ({ args: c.args, body: JSON.parse(c.input ?? "{}") as Record<string, unknown> }));
const cards = (): { id: number; status: string; payload: { questions: { multiSelect: boolean; options: { label: string }[] }[] } }[] =>
  (store.prepare("SELECT id, status, payload_json FROM approvals WHERE requesting_session IS NULL AND json_extract(payload_json, '$.tool_use_id') = ? ORDER BY id").all(TOOL_244) as { id: number; status: string; payload_json: string }[]).map((r) => ({
    id: r.id,
    status: r.status,
    payload: JSON.parse(r.payload_json) as { questions: { multiSelect: boolean; options: { label: string }[] }[] },
  }));
const notify = () => notifyLaneQuestions(store, { run: scripts, installOf, now: () => T1, prCommits: () => async () => [] });

/** L3's question file, as the lane wrote it (multi-select). */
function ask(multiSelect: boolean, options = WHICH_OPTIONS): void {
  pending = [{ tool: TOOL_244, header: "Which fixes", question: CARD_244, options, multiSelect }];
  mkdirSync(dirname(questionFile(TOOL_244)), { recursive: true });
  const doc = { id: TOOL_244, asked_at: "2026-12-18T10:23:19Z", questions: [{ question: CARD_244, header: "Which fixes", options: options.map((label) => ({ label, description: label })), multiSelect }] };
  writeFileSync(questionFile(TOOL_244), `${JSON.stringify(doc)}\n`);
}

/** Card #244 and its notice as the pre-D152 kernel recorded them: the card `multiSelect: false`, the event with no mark. */
function seed244(): number {
  const id = requestApproval(store, { agent: MANAGER, sessionId: null, action: "Lane L3 asks: Which fixes", payload: stored244(laneRun), source: "tool", notify: false }, T_244).id;
  appendEvent(
    store,
    LANE_QUESTION_NOTIFIED_EVENT,
    { sessionId: coord, taskId: null },
    { lane_run: laneRun, parent_run_id: RUN, lane: "L3", tool_use_id: TOOL_244, header: "Which fixes", notification_id: 1, approval_id: id, question: CARD_244, options: WHICH_OPTIONS },
    T_244.toISOString(),
  );
  return id;
}

beforeEach(() => {
  resetRunFileSweep();
  calls.length = 0;
  pending = [];
  tmp = mkdtempSync(join(tmpdir(), "studio-d153-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  installRunFiles(checkout, "live");
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER, MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  writeManagerSettings(store.dataDir, MANAGER);
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: true }, CATALOG, T0)).toEqual({ ok: true });
  coord = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(MANAGER, checkout).lastInsertRowid);
  const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "o/r", workspace_id: ws, backlog: ".supervisor/requirements/x/_BACKLOG.md" } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: coord }));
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

describe("card #244 replayed: raised multiSelect false before D152, L3 asks multiSelect true", () => {
  it("one reconcile pass refreshes it in place: one pending card, same id, multi-select, nothing raised or notified again", async () => {
    ask(true);
    const id = seed244();
    const notices = (store.prepare("SELECT COUNT(*) FROM notifications").pluck().get() as number);
    expect(await notify()).toBe(0);
    const after = cards();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id, status: "pending" });
    expect(after[0]?.payload.questions[0]?.multiSelect).toBe(true);
    expect(after[0]?.payload.questions[0]?.options.map((o) => o.label)).toEqual(WHICH_OPTIONS);
    // The dedupe key and the card-to-lane link are untouched.
    expect(after[0]?.payload).toMatchObject({ source: "lane-question", lane_run: laneRun, parent_run_id: RUN, lane: "L3", tool_use_id: TOOL_244 });
    expect(events(LANE_CARD_REFRESHED_EVENT)).toEqual([
      expect.objectContaining({ id, reason: "lane_question_reshaped", lane_run: laneRun, lane: "L3", tool_use_id: TOOL_244, before: [expect.objectContaining({ multiSelect: false })] }),
    ]);
    expect(events(LANE_QUESTION_NOTIFIED_EVENT)).toHaveLength(1);
    expect(store.prepare("SELECT COUNT(*) FROM notifications").pluck().get()).toBe(notices);
    // A second pass finds it current and writes nothing.
    await notify();
    expect(events(LANE_CARD_REFRESHED_EVENT)).toHaveLength(1);
    expect(cards()).toHaveLength(1);
  });

  it("the owner's answer with the three picks then reaches L3 in one lane-answer carrying all three", async () => {
    ask(true);
    const id = seed244();
    await notify();
    decideApproval(store, { id, decision: "once", by: "owner", client: "app", answers: { [CARD_244]: PICKS } }, T1);
    expect(await deliverCardAnswer(store, id, laneDeps())).toMatchObject({ kind: "delivered", lane: "L3", tool_use_id: TOOL_244 });
    const sent = laneAnswers();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.args.slice(0, 3)).toEqual(["lane-answer", laneDir(), TOOL_244]);
    expect(sent[0]?.body).toEqual({ answers: { "0": "1. describeSource text,2. Deferred follow-ups,3. Approve-hint re-review" } });
  });

  it("without the refresh the stored card refuses the three picks (the live block)", () => {
    ask(true);
    const id = seed244();
    expect(() => decideApproval(store, { id, decision: "once", by: "owner", client: "app", answers: { [CARD_244]: PICKS } }, T1)).toThrow();
    expect(getApproval(store, id)?.status).toBe("pending");
  });

  it("the Manager's lane wake reads the refreshed card's mark, though #244's notice event has none", async () => {
    ask(true);
    seed244();
    await notify();
    wakeManagersOnRunEvents(store, T1, CATALOG);
    const text = (JSON.parse(store.prepare("SELECT payload_json FROM event_queue WHERE source_ref LIKE 'lw-manager-lane:%'").pluck().get() as string) as { text: string }).text;
    expect(text).toContain("This question is multi-select");
  });

  it("a changed option is refreshed the same way", async () => {
    const options = [...WHICH_OPTIONS.slice(0, 3), "4. Ground-truth docs (follow-up)"];
    ask(true, options);
    const id = seed244();
    await notify();
    expect(cards()).toHaveLength(1);
    expect(cards()[0]?.payload.questions[0]?.options.map((o) => o.label)).toEqual(options);
    expect(getApproval(store, id)?.status).toBe("pending");
  });

  it("a decided card is never touched, and no second card is raised for its question", async () => {
    ask(true);
    const id = seed244();
    decideApproval(store, { id, decision: "deny", by: "owner", client: "app" }, T1);
    const before = getApproval(store, id)?.payload_json;
    await notify();
    expect(cards()).toHaveLength(1);
    expect(getApproval(store, id)?.payload_json).toBe(before);
    expect(events(LANE_CARD_REFRESHED_EVENT)).toEqual([]);
  });

  it("a card already in the lane's shape is left alone", async () => {
    ask(false);
    seed244();
    await notify();
    expect(events(LANE_CARD_REFRESHED_EVENT)).toEqual([]);
    expect(cards()[0]?.payload.questions[0]?.multiSelect).toBe(false);
  });
});
