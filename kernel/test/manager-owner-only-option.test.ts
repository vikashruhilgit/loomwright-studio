// D92: an option Loomwright's gate catalog marks owner-only is never an automatic answer, even in auto mode (D65). The
// Manager may pick any other option; picking a marked one holds the card for the owner (D90's hold, set by the kernel).
//
// Why: the owner's rule is that an automatic answer never throws away a lane's work, or decides how two lanes' work is
// combined, without them. The same class as live card #178 (2026-12-14), where auto mode waived a validation the owner
// wanted checked by hand. Loomwright #1191 (open on 2026-12-14) adds AUT-CONFLICT for a wave-build merge conflict the
// coordinator cannot integrate safely: `Resolve with my note` · `Keep parked`. "Resolve with my note" has the answer note
// write the merge of two contradicting lanes, so the Manager would be choosing whose work survives.
//
// Which options are owner-only is Loomwright's data, not Studio's: the catalog's planned fifth column lists them
// (`code<TAB>policy<TAB>labels<TAB>purpose<TAB>owner-only labels`). A catalog without the column marks nothing, and
// Studio pins no list of its own (invariant 1).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APPROVAL_HELD_EVENT, cardHold, liftApprovalHold } from "../src/approvals/hold.js";
import { approvalRoutes } from "../src/approvals/routes.js";
import { getApproval, requestApproval } from "../src/approvals/store.js";
import { answerLaneQuestion, answerRunQuestion, labelsMatch, ownerOnlyOption, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { LIVE_RUN_ID, installRunFiles, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const T0 = new Date("2026-12-14T02:00:00.000Z");
const T1 = new Date("2026-12-14T02:20:00.000Z");
const MANAGER = "lw-manager";
const RUN = LIVE_RUN_ID;
const BRIEF = ".supervisor/jobs/in-progress/2026-12-14-wave-5.md";
const cite = [{ file: BRIEF, quote: "both lanes rewrote the same bullet of lanes.md" }];
const REASON = "Both lanes' bullets can be kept side by side.";

// #1191's catalog row (loomwright/scripts/lane-policy.sh, `_lp_row AUT-CONFLICT human-only 'Resolve with my note|Keep parked'`),
// its purpose cut short; the fifth column is the planned owner-only marker.
const CONFLICT_PURPOSE = "/automate --parallel coordinator wave build: wave-build STOPPED merge_conflict on a hand-written file and the coordinator cannot integrate both sides safely from the conflict pack";
const ROW_TODAY = `AUT-CONFLICT\thuman-only\tResolve with my note|Keep parked\t${CONFLICT_PURPOSE}`;
const ROW_MARKED = `${ROW_TODAY}\tResolve with my note`;
// LP-SCOPE's Stop drops the lane and checks its Queue row off `# skipped` (automate-lanes.d/scope.sh `_lanes_sg_defer drop`).
const SCOPE_MARKED = "LP-SCOPE\thuman-only\tExtend Touches|Revise plan|Stop\tLaunch Pad scope widening\tStop";
const MARKED: CatalogRead = { ok: true, version: "18.21.0", rows: parseCatalog([ROW_MARKED, SCOPE_MARKED].join("\n")) };
const TODAY: CatalogRead = { ok: true, version: "18.20.0", rows: parseCatalog(ROW_TODAY) };

// The question the coordinator asks, shaped as #1191's lanes.md step 9 says (the lane, its PR, the files and why), on
// wave 5's real conflict: L14 (#1188) and L15 (#1189) each rewrote one bullet of skills/automate-loop/lanes.md.
const CONFLICT_Q =
  "wave-build stopped merging L15 (PR #1189) in loomwright/skills/automate-loop/lanes.md: L14 and L15 each rewrote the same bullet, and the two rewrites contradict, so keeping one loses the other's intent. The conflict pack is .supervisor/wave-conflict/automate-2026-12-09-005520/. How should it be integrated?";

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
let run: number;

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-d92-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  installRunFiles(checkout, "live");
  mkdirSync(join(checkout, ".supervisor", "jobs", "in-progress"), { recursive: true });
  writeFileSync(join(checkout, BRIEF), "# Wave 5\n\nWave 5 stopped: both lanes rewrote the same bullet of lanes.md.\n");
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER, MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  writeManagerSettings(store.dataDir, MANAGER);
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], answer_cap: null, auto_mode: true }, MARKED, T0)).toEqual({ ok: true });
  run = runSession("running");
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function runSession(status: string, endedAt: string | null = null): number {
  const id = Number(store.prepare("INSERT INTO sessions (agent, status, cwd, ended_at) VALUES (?, ?, ?, ?)").run(MANAGER, status, checkout, endedAt).lastInsertRowid);
  const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "o/r", workspace_id: ws, backlog: ".supervisor/requirements/x/_BACKLOG.md" } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  return id;
}
const manager = (): number => Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(MANAGER, checkout).lastInsertRowid);
const Q = (header: string, labels: readonly string[], question: string): OwnerQuestion => ({ question, header, multiSelect: false, options: labels.map((label) => ({ label, description: "" })) });
const card = (q: OwnerQuestion): number => requestApproval(store, { agent: MANAGER, sessionId: run, action: questionAction([q]), payload: questionPayload([q]), source: "rail" }, T0).id;
const conflictCard = (): number => card(Q("AUT-CONFLICT", ["Resolve with my note", "Keep parked"], CONFLICT_Q));
const events = (kind: string): Record<string, unknown>[] => (store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind) as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);
const notifications = (): { title: string; body: string }[] => store.prepare("SELECT title, body FROM notifications ORDER BY id").all() as { title: string; body: string }[];
const route = (path: string) => approvalRoutes.find((r) => r.path === path)!;
const req = (id: number): ContributedRouteRequest => ({ params: { id: String(id) }, query: {}, body: undefined, store, now: () => T1, caller: { client: "app" } });

describe("the catalog's owner-only labels (pure)", () => {
  it("reads the fifth column, markers stripped, only labels the row offers; a four-column row marks nothing", () => {
    expect(parseCatalog(ROW_MARKED)[0]).toMatchObject({ code: "AUT-CONFLICT", labels: ["Resolve with my note", "Keep parked"], owner_only: ["Resolve with my note"] });
    expect(parseCatalog(ROW_TODAY)[0]?.owner_only).toEqual([]);
    expect(parseCatalog("AUT-X\tauto\tGo!|Stop?\tp\tStop?|Not a label|")[0]?.owner_only).toEqual(["Stop"]);
  });

  it("a marked <slot> label matches the text the ask put there, as labelsMatch reads it (PR #473 review)", () => {
    const row = parseCatalog("LP-APPROACH\thuman-only\tKeep <chosen>|Switch to <other>\tp\tKeep <chosen>")[0]!;
    expect(row.owner_only).toEqual(["Keep <chosen>"]);
    expect(labelsMatch(["Keep the table rewrite (Recommended)", "Switch to the view"], row)).toBe(true);
    expect(ownerOnlyOption(row, "Keep the table rewrite (Recommended)")).toBe(true);
    expect(ownerOnlyOption(row, "Switch to the view")).toBe(false);
    expect(ownerOnlyOption(undefined, "Keep the table rewrite")).toBe(false);
  });

  it("a label suffix instead of a column would break label matching in every Studio build that predates it", () => {
    // Why the marker is a column: `catalogLabel` strips only `!` and `?`, so a new suffix reads as part of the label and
    // the card's real options no longer match the row: the card would be escalated `labels_mismatch` in every mode.
    const suffixed = parseCatalog("AUT-CONFLICT\thuman-only\tResolve with my note^|Keep parked\tp")[0]!;
    expect(labelsMatch(["Resolve with my note", "Keep parked"], suffixed)).toBe(false);
    expect(labelsMatch(["Resolve with my note", "Keep parked"], parseCatalog(ROW_MARKED)[0]!)).toBe(true);
  });
});

describe("AUT-CONFLICT in auto mode (loomwright#1191's card)", () => {
  it("Keep parked, the option that changes nothing, is the Manager's to pick", () => {
    const id = conflictCard();
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Keep parked", citations: cite }, MARKED, T1)).toMatchObject({ ok: true, answered: "card" });
    expect(getApproval(store, id)).toMatchObject({ status: "approved", decided_by: MANAGER });
  });

  it("Resolve with my note is not applied: the kernel holds the card for the owner, says why, and nothing automatic answers it", () => {
    const id = conflictCard();
    const out = answerRunQuestion(store, manager(), { approval_id: id, answer: "Resolve with my note", note: "Keep L15's bullet.", reason: REASON, citations: cite }, MARKED, T1);
    expect(out).toMatchObject({ ok: true, applied: false, held: "owner_only_option", escalated: true, approval_id: id });
    expect(getApproval(store, id)).toMatchObject({ status: "pending", decided_by: null });
    expect(cardHold(store, id)).toBe(id);
    expect(events(APPROVAL_HELD_EVENT)).toEqual([expect.objectContaining({ id, by: "kernel", rule: "owner_only_option", kind: "AUT-CONFLICT", option: "Resolve with my note", proposed_by: MANAGER })]);
    expect(events("run_question_escalated")).toEqual([expect.objectContaining({ approval_id: id, kind: "AUT-CONFLICT", ground: "owner_only_option", proposed_answer: "Resolve with my note", reason: REASON })]);
    expect(events("run_question_answered")).toEqual([]);
    const note = notifications().at(-1)!;
    expect(note.title).toContain("left AUT-CONFLICT for you");
    expect(note.body).toContain('Proposed: Resolve with my note');
    expect(note.body).toContain("Keep L15's bullet.");
    // Held: the other option is refused too (the owner decides the card now), and nothing wakes for it.
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Keep parked", citations: cite }, MARKED, T1)).toMatchObject({ ok: false, error: "owner_hold" });
    wakeManagersOnRunEvents(store, T1, MARKED);
    expect(store.prepare("SELECT COUNT(*) FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-question:${id}`)).toBe(0);
  });

  it("the owner answers it; if the owner lets auto mode answer again, the marked option is still refused and held again", async () => {
    const id = conflictCard();
    answerRunQuestion(store, manager(), { approval_id: id, answer: "Resolve with my note", reason: REASON, citations: cite }, MARKED, T1);
    liftApprovalHold(store, { id }, T1);
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Resolve with my note", reason: REASON, citations: cite }, MARKED, T1)).toMatchObject({ held: "owner_only_option" });
    expect(cardHold(store, id)).toBe(id);
    const out = await route("/approvals/:id/approve").handler({ ...req(id), body: { decision: "once", answers: { [CONFLICT_Q]: "Resolve with my note" }, notes: { [CONFLICT_Q]: "Keep both bullets." } } });
    expect(out.status).toBe(200);
    expect(getApproval(store, id)).toMatchObject({ status: "approved", decided_by: "owner" });
  });

  it("the wake tells the Manager which option is the owner's before it picks", () => {
    const id = conflictCard();
    wakeManagersOnRunEvents(store, T1, MARKED);
    const wake = store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-question:${id}`) as string;
        expect((JSON.parse(wake) as { text: string }).text).toContain('Loomwright marks "Resolve with my note" owner-only');
  });

  it("a catalog without the column marks nothing: Studio keeps no list of its own", () => {
    const id = conflictCard();
    expect(answerRunQuestion(store, manager(), { approval_id: id, answer: "Resolve with my note", reason: REASON, citations: cite }, TODAY, T1)).toMatchObject({ ok: true, answered: "card" });
  });
});

describe("outside auto mode", () => {
  it("an allowed code's owner-only option is held too; its other options are answered", () => {
    const allowed: CatalogRead = { ok: true, version: "18.21.0", rows: parseCatalog("AUT-QUEUE\tallowed\tDrain|Drop the rest\tp\tDrop the rest") };
    expect(setQuestionSettings(store, ws, { allowed_kinds: ["AUT-QUEUE"], answer_cap: null, auto_mode: false }, allowed, T0)).toEqual({ ok: true });
    const drop = card(Q("AUT-QUEUE", ["Drain", "Drop the rest"], "queue?"));
    expect(answerRunQuestion(store, manager(), { approval_id: drop, answer: "Drop the rest", citations: cite }, allowed, T1)).toMatchObject({ held: "owner_only_option" });
    const drain = card(Q("AUT-QUEUE", ["Drain", "Drop the rest"], "queue again?"));
    expect(answerRunQuestion(store, manager(), { approval_id: drain, answer: "Drain", citations: cite }, allowed, T1)).toMatchObject({ ok: true, answered: "card" });
  });
});

describe("a lane question (LP-SCOPE Stop drops the lane's item)", () => {
  const TOOL = "toolu_01LpScopeStopAaaaaaaaaaa";
  const SCOPE_Q = "L7's Launch Pad wants to widen Touches to src/shared.ts. Extend Touches, revise the plan, or stop the lane?";
  let coord: number;
  const calls: string[][] = [];
  let inbox: Record<string, unknown>[];
  const scripts: ScriptRun = async (_script, args) => {
    calls.push([...args]);
    if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes: [] })}\n`, stderr: "" };
    if (args[0] === "lane-answer") return { code: 0, stdout: "lane-answer: answered L7\n", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const installOf = (id: number): string | undefined => (id === coord ? "/lw-install" : undefined);
  const deps = () => ({ run: scripts, installOf, envOf: () => ({ PATH: "/usr/bin" }), now: () => T1 });
  const lane = { parent_run_id: RUN, lane: "L7", tool_use_id: TOOL };
  let laneCard: number;

  beforeEach(async () => {
    calls.length = 0;
    coord = runSession("running");
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(resolvedPath(checkout), RUN, coord, MANAGER, `/loomwright:automate --resume ${RUN}`, T0.toISOString());
    inbox = [{ lane: "L7", tool_use_id: TOOL, question: SCOPE_Q, asked_at: "2026-12-14T02:10:00Z", header: "LP-SCOPE", options: ["Extend Touches", "Revise plan", "Stop"] }];
    const laneDir = join(lanesRootOf(resolvedPath(checkout), RUN), "L7");
    mkdirSync(join(laneDir, ".supervisor", "jobs"), { recursive: true });
    writeFileSync(join(laneDir, ".supervisor", "jobs", "brief.md"), "both lanes rewrote the same bullet of lanes.md\n");
    await notifyLaneQuestions(store, { run: scripts, installOf, now: () => T1 });
    laneCard = store.prepare("SELECT id FROM approvals WHERE requesting_session IS NULL AND status = 'pending'").pluck().get() as number;
    expect(laneCard).toBeGreaterThan(0);
  });

  it("Stop is not applied: no lane-answer runs and the lane's card is held for the owner", async () => {
    const out = await answerLaneQuestion(store, manager(), { ...lane, answer: "Stop", reason: REASON, citations: cite }, MARKED, deps());
    expect(out).toMatchObject({ ok: true, applied: false, held: "owner_only_option", escalated: true, approval_id: laneCard });
    expect(calls.some((c) => c[0] === "lane-answer")).toBe(false);
    expect(cardHold(store, laneCard)).toBe(laneCard);
    expect(events(APPROVAL_HELD_EVENT)).toEqual([expect.objectContaining({ id: laneCard, by: "kernel", kind: "LP-SCOPE", option: "Stop", lane: "L7" })]);
    expect(await answerLaneQuestion(store, manager(), { ...lane, answer: "Revise plan", citations: cite }, MARKED, deps())).toMatchObject({ ok: false, error: "owner_hold" });
  });

  it("the lane's wake names Stop as the owner's", () => {
    wakeManagersOnRunEvents(store, T1, MARKED);
    const wake = store.prepare("SELECT payload_json FROM event_queue WHERE source_ref LIKE 'lw-manager-lane:%'").pluck().get() as string;
    expect((JSON.parse(wake) as { text: string }).text).toContain('Loomwright marks "Stop" owner-only');
  });

  it("Revise plan is answered", async () => {
    expect(await answerLaneQuestion(store, manager(), { ...lane, answer: "Revise plan", citations: cite }, MARKED, deps())).toMatchObject({ ok: true, answered: "lane" });
    expect(calls.some((c) => c[0] === "lane-answer")).toBe(true);
  });
});
