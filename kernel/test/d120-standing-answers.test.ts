// D120: the owner's standing answers ("always answer this kind this way"), made from a question card.
//
// Live (a copy of studio.db, read-only, 2026-12-17), run automate-2026-12-09-005520: the owner answered every
// LP-SAVE-NOTE card they decided with "Save and exit" (#130, #131, #133, #197, #198), and the Manager did too on all 13
// of its own. #130 and #131 waited behind the one Manager session the owner allows (`agent_sessions_at_once`), and
// #197/#198 came after the run's answer cap ran out, so the owner answered each by hand (0.07-0.4 h each). A standing
// answer the owner set once answers such a card at the next tick, before any Manager wake, as the owner's own answer.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { holdApproval } from "../src/approvals/hold.js";
import { approvalView, getApproval, requestApproval } from "../src/approvals/store.js";
import { parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { runTiers } from "../src/automate/run-tiers.js";
import {
  STANDING_ANSWER_APPLIED_EVENT,
  STANDING_ANSWER_ROUTES,
  standingAnswerRoutes,
  STANDING_ANSWER_SKIPPED_EVENT,
  applyStandingAnswers,
  isStandingAnswerWrite,
  listStandingAnswers,
  revokeStandingAnswer,
  setStandingAnswer,
  standingRefusal,
} from "../src/approvals/standing-answers.js";
import { AUTOMATE_PARTS } from "../src/automate/index.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { installRunFiles, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const T0 = new Date("2026-12-15T15:00:00.000Z");
const T1 = new Date("2026-12-15T15:41:24.000Z");
const MANAGER = "lw-manager";
const RUN = "automate-2026-12-09-005520";

// The catalog rows as Loomwright 18.24.2 prints them (labels only), and LP-SCOPE with D92's owner-only Stop marked.
const CATALOG: CatalogRead = {
  ok: true,
  version: "18.24.2",
  rows: parseCatalog(
    [
      "LP-SAVE-NOTE\thuman-only\tSave and exit|Discard\tLaunch Pad: save a plan that passed Plan Review with notes",
      "LP-SCOPE\thuman-only\tExtend Touches|Revise plan|Stop\tLaunch Pad scope widening\tStop",
      "AUT-WAIVE\thuman-only\tWaive this step|Keep parked\tA validation step the run can't run",
      "AUT-DISMISS\thuman-only\tFix all|Fix selected on this PR|Fix none (follow-up all)\tDismissed review findings",
      "SUP-OVERLAP\tauto\tproceed-anyway|revise\tSupervisor overlap",
    ].join("\n"),
  ),
};

// #197's question (lane L19, 2026-12-15T15:41:23Z), cut short.
const SAVE_NOTE_Q =
  "Launch Pad plan for 'automate routes each item by tier' passed Plan Review on attempt 3/3 (requirement fit: fulfils). One MEDIUM note stays open and would be saved as deferred. Save it?";

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
let run: number;

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-d120-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  installRunFiles(checkout, "live");
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER, MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  writeManagerSettings(store.dataDir, MANAGER);
  run = runSession();
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function runSession(playbook: number | null = null): number {
  const id = Number(store.prepare("INSERT INTO sessions (agent, status, cwd, playbook) VALUES (?, 'running', ?, ?)").run(MANAGER, checkout, playbook).lastInsertRowid);
  const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "o/r", workspace_id: ws, backlog: ".supervisor/requirements/x/_BACKLOG.md" } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  return id;
}
const Q = (header: string, labels: readonly string[], question: string, multiSelect = false): OwnerQuestion => ({ question, header, multiSelect, options: labels.map((label) => ({ label, description: "" })) });
const card = (qs: readonly OwnerQuestion[], session = run): number => requestApproval(store, { agent: MANAGER, sessionId: session, action: questionAction(qs), payload: questionPayload(qs), source: "rail" }, T0).id;
const saveNote = (session = run): number => card([Q("LP-SAVE-NOTE", ["Save and exit", "Discard"], SAVE_NOTE_Q)], session);
const events = (kind: string): Record<string, unknown>[] => (store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind) as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);
const decided = (id: number): Record<string, unknown> | undefined => events("approval_decided").find((e) => e.id === id);

/** A lane's card as the cockpit's inbox read raises it: no requesting session, the lane run in the payload. */
function laneCard(header: string, labels: readonly string[], question: string): number {
  const coord = runSession();
  const laneRun = Number(
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, '/automate --parallel 3', ?)")
      .run(checkout, RUN, coord, MANAGER, T0.toISOString()).lastInsertRowid,
  );
  const qs = [Q(header, labels, question)];
  const payload = { ...(questionPayload(qs) as unknown as Record<string, unknown>), lane: "L19", lane_run: laneRun, parent_run_id: RUN, source: "lane-question", tool_use_id: "toolu_01NzxxhXpXhcBqCcEeA9g1LQ" };
  return Number(
    store.prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json, requested_at) VALUES (?, NULL, ?, ?, ?)").run(MANAGER, `Lane L19 asks: ${header}`, JSON.stringify(payload), T0.toISOString()).lastInsertRowid,
  );
}

describe("which answers can never be standing (pure)", () => {
  it("a routine save, scope widening or overlap answer can be standing", () => {
    expect(standingRefusal("LP-SAVE-NOTE", "Save and exit", CATALOG)).toBeUndefined();
    expect(standingRefusal("LP-SCOPE", "Extend Touches (Recommended)", CATALOG)).toBeUndefined();
    expect(standingRefusal("SUP-OVERLAP", "proceed-anyway", CATALOG)).toBeUndefined();
  });

  it("an owner-only option (D92's catalog mark, or one that stops, drops or discards work) never is", () => {
    expect(standingRefusal("LP-SCOPE", "Stop", CATALOG)).toMatchObject({ error: "owner_only_option" });
    expect(standingRefusal("LP-SAVE-NOTE", "Discard", CATALOG)).toMatchObject({ error: "owner_only_option" });
    expect(standingRefusal("L1-ADOPT", "Stop here (Recommended)", CATALOG)).toMatchObject({ error: "owner_only_option" });
    expect(standingRefusal("L3-NEXT", "Stay stopped", CATALOG)).toMatchObject({ error: "owner_only_option" });
  });

  it("an answer that waives, dismisses, deletes or abandons needs the owner's reason each time (D65)", () => {
    expect(standingRefusal("AUT-WAIVE", "Waive this step", CATALOG)).toMatchObject({ error: "needs_reason" });
  });

  it("a free-text question (a stop question, a lane question with no header) is no kind", () => {
    expect(standingRefusal("run_stop_question", "anything", CATALOG)).toMatchObject({ error: "no_gate_code" });
    expect(standingRefusal("lane_question", "Save and exit", CATALOG)).toMatchObject({ error: "no_gate_code" });
    expect(standingRefusal("  ", "Save and exit", CATALOG)).toMatchObject({ error: "no_gate_code" });
  });
});

describe("making an answer standing from a card", () => {
  it("only with one of the card's own options, and never one that can't be standing", () => {
    const id = saveNote();
    expect(setStandingAnswer(store, { approvalId: id, answer: "Ship it" }, CATALOG, T0)).toMatchObject({ ok: false, error: "not_an_option" });
    expect(setStandingAnswer(store, { approvalId: id, answer: "Discard" }, CATALOG, T0)).toMatchObject({ ok: false, error: "owner_only_option" });
    const set = setStandingAnswer(store, { approvalId: id, answer: "Save and exit" }, CATALOG, T0);
    expect(set).toMatchObject({ ok: true, standing: { workspace_id: ws, playbook: null, kind: "LP-SAVE-NOTE", answer: "Save and exit", from_approval: id, revoked_at: null, applied: 0 } });
    expect(events("standing_answer_set")).toEqual([expect.objectContaining({ workspace_id: ws, kind: "LP-SAVE-NOTE", answer: "Save and exit", by: "owner" })]);
  });

  it("never while Loomwright's gate catalog can't be read: it can't tell an owner-only option, so it fails closed", () => {
    const unreadable: CatalogRead = { ok: false, reason: "lane-policy.sh exited 1" };
    // LP-APPROACH's Keep/Switch is D92's case: owner-only, and it overwrites work. With no catalog it reads like any label.
    expect(standingRefusal("LP-APPROACH", "Keep", unreadable)).toMatchObject({ error: "catalog_unreadable" });
    expect(standingRefusal("LP-SAVE-NOTE", "Save and exit", unreadable)).toMatchObject({ error: "catalog_unreadable" });
    const id = saveNote();
    expect(setStandingAnswer(store, { approvalId: id, answer: "Save and exit" }, unreadable, T0)).toMatchObject({ ok: false, error: "catalog_unreadable" });
    expect(store.prepare("SELECT count(*) FROM standing_answers").pluck().get()).toBe(0);
    expect(events("standing_answer_set")).toEqual([]);
  });

  it("an approval card (push, PR, merge) is never a question, so it can't be standing (invariant 3)", () => {
    const push = requestApproval(store, { agent: MANAGER, sessionId: run, action: "git push", payload: { tool: "Bash", command: "git push" }, source: "rail" }, T0).id;
    expect(setStandingAnswer(store, { approvalId: push, answer: "once" }, CATALOG, T0)).toMatchObject({ ok: false, error: "not_a_question" });
  });

  it("a playbook scope needs a playbook run; a new answer for the same kind replaces the old one", () => {
    const id = saveNote();
    expect(setStandingAnswer(store, { approvalId: id, answer: "Save and exit", scope: "playbook" }, CATALOG, T0)).toMatchObject({ ok: false, error: "no_playbook" });
    const a = setStandingAnswer(store, { approvalId: id, answer: "Save and exit" }, CATALOG, T0);
    const scope = card([Q("LP-SCOPE", ["Extend Touches", "Revise plan", "Stop"], "Widen L19's Touches?")]);
    setStandingAnswer(store, { approvalId: scope, answer: "Revise plan" }, CATALOG, T0);
    const b = setStandingAnswer(store, { approvalId: scope, answer: "Extend Touches" }, CATALOG, T1);
    expect(a.ok && b.ok).toBe(true);
    const list = listStandingAnswers(store, ws);
    expect(list.filter((s) => s.revoked_at === null).map((s) => [s.kind, s.answer])).toEqual([
      ["LP-SCOPE", "Extend Touches"],
      ["LP-SAVE-NOTE", "Save and exit"],
    ]);
    expect(list.find((s) => s.answer === "Revise plan")).toMatchObject({ revoked_by: "replaced" });
  });
});

describe("a standing answer answers the next card of its kind (live #197's shape)", () => {
  it("answers it as the owner's standing answer, before the Manager is woken, and says so on the card", () => {
    // Auto mode on, as project 3 is: before D120 every such card woke the Manager (or waited for the owner).
    expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: true }, CATALOG, T0)).toEqual({ ok: true });
    const first = saveNote();
    const sa = setStandingAnswer(store, { approvalId: first, answer: "Save and exit" }, CATALOG, T0);
    if (!sa.ok) throw new Error("set");
    store.prepare("UPDATE approvals SET status = 'approved', decision = 'once', decided_by = 'owner', decided_at = ? WHERE id = ?").run(T0.toISOString(), first);
    const next = saveNote();
    expect(applyStandingAnswers(store, T1, CATALOG)).toEqual([next]);
    expect(getApproval(store, next)).toMatchObject({ status: "approved", decided_by: "owner" });
    expect(decided(next)).toMatchObject({ by: "owner", client: "standing_answer", answered_by: { role: "owner", agent: null, mode: null, standing: sa.standing.id }, answers: { [SAVE_NOTE_Q]: "Save and exit" } });
    expect(approvalView(store, getApproval(store, next)!)).toMatchObject({ answered_by: { role: "owner", standing: sa.standing.id } });
    expect(events(STANDING_ANSWER_APPLIED_EVENT)).toEqual([expect.objectContaining({ approval_id: next, standing_answer: sa.standing.id, kinds: ["LP-SAVE-NOTE"], answers: ["Save and exit"] })]);
    expect(listStandingAnswers(store, ws)[0]).toMatchObject({ applied: 1, last_applied_at: T1.toISOString() });
    // The Manager's sweep then finds nothing pending to wake for.
    wakeManagersOnRunEvents(store, T1, CATALOG);
    expect(store.prepare("SELECT COUNT(*) FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-question:${next}`)).toBe(0);
  });

  it("answers a lane's card too (its project read from the lane run), for the kernel's card delivery to carry", () => {
    const first = saveNote();
    setStandingAnswer(store, { approvalId: first, answer: "Save and exit" }, CATALOG, T0);
    const lane = laneCard("LP-SAVE-NOTE", ["Save and exit", "Discard"], SAVE_NOTE_Q);
    expect(applyStandingAnswers(store, T1, CATALOG)).toContain(lane);
    expect(decided(lane)).toMatchObject({ by: "owner", answered_by: { role: "owner", standing: expect.any(Number) } });
  });

  it("the playbook's own standing answer wins over the project's", () => {
    const pb = Number(store.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent, version) VALUES ('p8', 'p8', 'wright', 'Hand tickets over', 1)").run().lastInsertRowid);
    const pbRun = runSession(pb);
    const a = card([Q("SUP-OVERLAP", ["proceed-anyway", "revise"], "Overlap with L7?")], pbRun);
    setStandingAnswer(store, { approvalId: a, answer: "revise" }, CATALOG, T0);
    setStandingAnswer(store, { approvalId: a, answer: "proceed-anyway", scope: "playbook" }, CATALOG, T0);
    store.prepare("UPDATE approvals SET status = 'denied' WHERE id = ?").run(a);
    const inPb = card([Q("SUP-OVERLAP", ["proceed-anyway", "revise"], "Overlap with L9?")], pbRun);
    const outside = card([Q("SUP-OVERLAP", ["proceed-anyway", "revise"], "Overlap with L10?")]);
    expect(applyStandingAnswers(store, T1, CATALOG).sort()).toEqual([inPb, outside].sort());
    expect((decided(inPb)?.answers as Record<string, string>)["Overlap with L9?"]).toBe("proceed-anyway");
    expect((decided(outside)?.answers as Record<string, string>)["Overlap with L10?"]).toBe("revise");
  });

  it("after the owner's undo it answers nothing more; the card it answered stays answered", () => {
    const first = saveNote();
    const sa = setStandingAnswer(store, { approvalId: first, answer: "Save and exit" }, CATALOG, T0);
    if (!sa.ok) throw new Error("set");
    expect(applyStandingAnswers(store, T1, CATALOG)).toEqual([first]);
    expect(revokeStandingAnswer(store, sa.standing.id, T1)).toMatchObject({ ok: true, standing: { revoked_by: "owner", applied: 1 } });
    expect(revokeStandingAnswer(store, sa.standing.id, T1)).toMatchObject({ ok: false, error: "already_revoked" });
    const later = saveNote();
    expect(applyStandingAnswers(store, T1, CATALOG)).toEqual([]);
    expect(getApproval(store, later)).toMatchObject({ status: "pending" });
    expect(getApproval(store, first)).toMatchObject({ status: "approved" });
  });
});

describe("what a standing answer leaves alone", () => {
  function standing(kind: string, labels: readonly string[], answer: string): void {
    const id = card([Q(kind, labels, `seed ${kind}`)]);
    expect(setStandingAnswer(store, { approvalId: id, answer }, CATALOG, T0)).toMatchObject({ ok: true });
    store.prepare("UPDATE approvals SET status = 'denied' WHERE id = ?").run(id);
  }

  it("a card the owner holds (D90)", () => {
    standing("LP-SAVE-NOTE", ["Save and exit", "Discard"], "Save and exit");
    const id = saveNote();
    holdApproval(store, { id, client: "app" }, T0);
    expect(applyStandingAnswers(store, T1, CATALOG)).toEqual([]);
  });

  it("a card with a second question that has no standing answer", () => {
    standing("LP-SAVE-NOTE", ["Save and exit", "Discard"], "Save and exit");
    card([Q("LP-SAVE-NOTE", ["Save and exit", "Discard"], SAVE_NOTE_Q), Q("LP-RULE-OVR", ["record-override", "Revise"], "Record the exception?")]);
    expect(applyStandingAnswers(store, T1, CATALOG)).toEqual([]);
  });

  it("a multi-select question", () => {
    standing("SUP-OVERLAP", ["proceed-anyway", "revise"], "proceed-anyway");
    card([Q("SUP-OVERLAP", ["proceed-anyway", "revise"], "Overlaps?", true)]);
    expect(applyStandingAnswers(store, T1, CATALOG)).toEqual([]);
  });

  it("an option the catalog marks owner-only since, or no longer offered: skipped once, saying why", () => {
    standing("SUP-OVERLAP", ["proceed-anyway", "revise"], "proceed-anyway");
    const renamed = card([Q("SUP-OVERLAP", ["continue", "revise"], "Overlaps with L7?")]);
    const marked: CatalogRead = { ...CATALOG, rows: parseCatalog("SUP-OVERLAP\tauto\tproceed-anyway|revise\tSupervisor overlap\tproceed-anyway") } as CatalogRead;
    const nowMarked = card([Q("SUP-OVERLAP", ["proceed-anyway", "revise"], "Overlaps with L9?")]);
    expect(applyStandingAnswers(store, T1, marked)).toEqual([]);
    expect(applyStandingAnswers(store, T1, marked)).toEqual([]);
    const skipped = events(STANDING_ANSWER_SKIPPED_EVENT);
    expect(skipped).toHaveLength(2);
    expect(skipped.find((e) => e.approval_id === renamed)?.reason).toMatch(/^not_an_option/);
    expect(skipped.find((e) => e.approval_id === nowMarked)?.reason).toMatch(/^owner_only_option/);
  });

  it("every card while the catalog can't be read: skipped once, saying why, and answered once it reads again", () => {
    standing("LP-SAVE-NOTE", ["Save and exit", "Discard"], "Save and exit");
    const id = saveNote();
    const unreadable: CatalogRead = { ok: false, reason: "lane-policy.sh exited 1" };
    expect(applyStandingAnswers(store, T1, unreadable)).toEqual([]);
    expect(applyStandingAnswers(store, T1, unreadable)).toEqual([]);
    expect(getApproval(store, id)).toMatchObject({ status: "pending", decided_by: null });
    const skipped = events(STANDING_ANSWER_SKIPPED_EVENT);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ approval_id: id });
    expect(skipped[0]?.reason).toMatch(/^catalog_unreadable: Loomwright's gate catalog can't be read \(lane-policy\.sh exited 1\)/);
    // The check runs on every tick: once the catalog reads, the standing answer applies.
    expect(applyStandingAnswers(store, T1, CATALOG)).toEqual([id]);
    expect(getApproval(store, id)).toMatchObject({ status: "approved", decided_by: "owner" });
  });

  it.each(["Fix none (follow-up all)", "Fix all"])("an AUT-DISMISS card that asks for the owner's ruling, whatever the standing answer (D224): %s", (answer) => {
    standing("AUT-DISMISS", ["Fix all", "Fix selected on this PR", "Fix none (follow-up all)"], answer);
    // #191's shape (lane L17): finding 1 carries Loomwright's "needs your ruling" marker.
    const q = '2 dismissed review finding(s) on this PR could still be fixed now: 1. "Dismissed finding: needs your ruling: the guard misses a symlinked path" — draft a.md; 2. "Dismissed finding: a typo in a comment" — draft b.md';
    card([Q("AUT-DISMISS", ["Fix all", "Fix selected on this PR", "Fix none (follow-up all)"], q)]);
    expect(applyStandingAnswers(store, T1, CATALOG)).toEqual([]);
    expect(events(STANDING_ANSWER_SKIPPED_EVENT)[0]?.reason).toMatch(/^owner_ruling/);
  });
});

describe("the owner's routes", () => {
  // The fixture catalog, not this machine's install: CI has no Loomwright, and an unreadable catalog refuses every option.
  const routes = standingAnswerRoutes(() => CATALOG);
  const route = (method: string, path: string) => routes.find((r) => r.method === method && r.path === path)!;
  const req = (params: Record<string, string>, body?: unknown, query: Record<string, string> = {}): ContributedRouteRequest => ({ params, query, body, store, now: () => T1, caller: { client: "app" } });

  it("are contributed by the automate feature and refused to a kernel-started session", () => {
    const paths = AUTOMATE_PARTS.flatMap((p) => p.routes.map((r) => `${r.method} ${r.path}`));
    expect(paths).toEqual(expect.arrayContaining(["POST /approvals/:id/standing-answer", "GET /approvals/:id/standing-answer", "GET /standing-answers", "POST /standing-answers/:id/revoke", "GET /automate/tiers/:run_id"]));
    expect(isStandingAnswerWrite("POST", "/approvals/12/standing-answer")).toBe(true);
    expect(isStandingAnswerWrite("POST", "/standing-answers/3/revoke")).toBe(true);
    expect(isStandingAnswerWrite("GET", "/standing-answers")).toBe(false);
  });

  it("the card read says, per option, whether it may be standing and why not", async () => {
    const id = card([Q("LP-SCOPE", ["Extend Touches (Recommended)", "Revise plan", "Stop"], "Widen L19?")]);
    const out = await route("GET", "/approvals/:id/standing-answer").handler(req({ id: String(id) }));
    expect(out.body).toMatchObject({
      approval_id: id,
      workspace_id: ws,
      questions: [{ kind: "LP-SCOPE", live: null, options: [{ label: "Extend Touches (Recommended)", allowed: true }, { label: "Revise plan", allowed: true }, { label: "Stop", allowed: false, error: "owner_only_option" }] }],
    });
  });

  it("with the catalog unreadable, the card read refuses every option and setting is 409 catalog_unreadable (fail closed)", async () => {
    const closed = standingAnswerRoutes(() => ({ ok: false, reason: "no Loomwright install" }));
    const id = saveNote();
    const read = await closed.find((r) => r.method === "GET" && r.path === "/approvals/:id/standing-answer")!.handler(req({ id: String(id) }));
    const options = (read.body as { questions: { options: { allowed: boolean; error?: string }[] }[] }).questions[0]?.options ?? [];
    expect(options.length).toBeGreaterThan(0);
    expect(options.every((o) => o.allowed === false && o.error === "catalog_unreadable")).toBe(true);
    const set = await closed.find((r) => r.method === "POST" && r.path === "/approvals/:id/standing-answer")!.handler(req({ id: String(id) }, { answer: "Save and exit" }));
    expect(set).toMatchObject({ status: 409, body: { error: "catalog_unreadable" } });
  });

  it("set, list and undo", async () => {
    const id = saveNote();
    expect((await route("POST", "/approvals/:id/standing-answer").handler(req({ id: String(id) }, { answer: "Discard" }))).status).toBe(409);
    expect((await route("POST", "/approvals/:id/standing-answer").handler(req({ id: String(id) }, { answer: "Save and exit", extra: 1 }))).status).toBe(400);
    const set = await route("POST", "/approvals/:id/standing-answer").handler(req({ id: String(id) }, { answer: "Save and exit" }));
    expect(set.status).toBe(200);
    const sid = (set.body as { standing_answer: { id: number } }).standing_answer.id;
    const list = await route("GET", "/standing-answers").handler(req({}, undefined, { workspace_id: String(ws) }));
    expect((list.body as { standing_answers: unknown[] }).standing_answers).toHaveLength(1);
    expect((await route("POST", "/standing-answers/:id/revoke").handler(req({ id: String(sid) }))).status).toBe(200);
    expect((await route("POST", "/standing-answers/:id/revoke").handler(req({ id: String(sid) }))).status).toBe(409);
  });
});

describe("phases skipped per item by Loomwright's tier routing (L19, 18.25.0)", () => {
  const file = (config: string, progress: readonly string[]): string => `# Automate Run: t\n## Status: running\n## Run Config\n- mode: safe (source: default) | limit: 5\n${config}## Queue\n- [ ] a.md\n## Current\n- item: a.md\n## Progress\n${progress.map((l) => `- ${l}`).join("\n")}\n`;

  it("a trivial item with its tier brief skipped Launch Pad and Plan Review; standard, risky and a re-routed trivial skipped nothing", () => {
    const t = runTiers(
      file("- tiering: on\n", [
        "2026-12-18T01:00:00Z picked .supervisor/requirements/a.md",
        "2026-12-18T01:00:01Z tier: trivial (1 source, 1 test, 2 total; low risk)",
        "2026-12-18T01:00:02Z tier brief written .supervisor/jobs/pending/2026-12-18-a-trivial.md",
        "2026-12-18T02:00:00Z picked .supervisor/requirements/b.md",
        "2026-12-18T02:00:01Z tier: standard (4 source > 3)",
        "2026-12-18T02:00:05Z launch-pad saved .supervisor/jobs/pending/b.md",
        "2026-12-18T03:00:00Z picked .supervisor/requirements/c.md",
        "2026-12-18T03:00:01Z tier: trivial (1 source, 0 test, 1 total; low risk)",
        "2026-12-18T03:00:02Z tier brief written .supervisor/jobs/pending/2026-12-18-c-trivial.md",
        "2026-12-18T03:20:00Z ran /autonomous — no PR: tier_exceeded (outside Touches: other.ts)",
        "2026-12-18T03:20:01Z tier: trivial → standard (outside Touches: other.ts)",
        "2026-12-18T04:00:00Z picked .supervisor/requirements/d.md",
        "2026-12-18T04:00:01Z tier: risky (touches a protected path)",
      ]),
    );
    expect(t.tiering).toBe("on");
    expect(t.items.map((i) => [i.item.split("/").at(-1), i.tier, i.rerouted, i.phases_skipped])).toEqual([
      ["a.md", "trivial", false, ["launch_pad", "plan_review"]],
      ["b.md", "standard", false, []],
      ["c.md", "standard", true, []],
      ["d.md", "risky", false, []],
    ]);
    expect([t.items_skipping, t.phases_skipped]).toEqual([1, 2]);
    expect(t.line).toBe("1 of 4 tiered items skipped Launch Pad and Plan Review (2 phases skipped).");
  });

  it("a run with no tiering line (the live parallel run, started on 18.11) says it is not tiered, never zero", () => {
    const t = runTiers(file("- parallel: 3\n", ["2026-12-09T00:55:20Z run created from backlog x (43 items, limit 43, parallel 3)"]));
    expect(t).toMatchObject({ tiering: "absent", items: [], phases_skipped: 0 });
    expect(t.line).toMatch(/^Not tiered/);
    expect(runTiers(file("- tiering: off\n", [])).line).toMatch(/off/);
  });

  it("the route reads the run file from the project's checkout", async () => {
    mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
    writeFileSync(join(checkout, ".supervisor", "automate", "2026-12-18-010000-t.md"), file("- tiering: on\n", ["2026-12-18T01:00:00Z picked a.md", "2026-12-18T01:00:01Z tier: trivial (x)", "2026-12-18T01:00:02Z tier brief written b.md"]));
    const tiers = AUTOMATE_PARTS.flatMap((p) => p.routes).find((r) => r.path === "/automate/tiers/:run_id")!;
    const ok = await tiers.handler({ params: { run_id: "2026-12-18-010000-t" }, query: { workspace_id: String(ws) }, body: undefined, store, now: () => T1 });
    expect(ok).toMatchObject({ status: 200, body: { tiering: "on", items_skipping: 1, phases_skipped: 2 } });
    const missing = await tiers.handler({ params: { run_id: "2026-12-18-020000-none" }, query: { workspace_id: String(ws) }, body: undefined, store, now: () => T1 });
    expect(missing).toMatchObject({ status: 404, body: { error: "run_file_missing" } });
  });
});

describe("the standing-answers module stays inert (D120)", () => {
  it("names no merge, no process and no network call: it decides question cards and writes its own table and events, nothing else", () => {
    // It lives in approvals/ (its routes write, which automate/'s merge scan forbids there), so it carries automate's scan itself.
    const text = readFileSync(new URL("../src/approvals/standing-answers.ts", import.meta.url), "utf8");
    for (const pattern of [/\/merge(?![\w-])/, /gh\s+pr\s+merge/, /mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest/i, /\.merge\s*\(|\bmergePull|\bmerge_pull/, /\bchild_process\b|\bexecFile|\bexecSync\b|\bspawn(Sync)?\b|\bfork\s*\(/, /\bfetch\s*\(|\bhttps?\.request\b|node:https?\b/]) {
      expect(pattern.test(text), String(pattern)).toBe(false);
    }
    // Its only writes: its own table, and the decide call the decideApproval pin counts (brain-memory-propose.test.ts).
    const writes = [...text.matchAll(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+(\w+)/g)].map((m) => m[2]);
    expect(new Set(writes)).toEqual(new Set(["standing_answers"]));
  });
});
