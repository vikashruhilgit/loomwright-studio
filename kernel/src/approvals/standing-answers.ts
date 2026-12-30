// D120: the owner's standing answers. "Always answer this kind this way", made by the owner from a question card.
//
// Measured on run automate-2026-12-09-005520 (a copy of `studio.db`, 2026-12-17): the owner decided 29 of its 110
// cards (31.3 h of wall-clock wait), and every one of the owner's LP-SAVE-NOTE (5), LP-SAVE (1) and LP-SCOPE (1) answers
// was the same option ("Save and exit", "Save and exit", "Extend Touches"), the option the Manager also picked on all
// 13 of its LP-SAVE-NOTE and 5 of its LP-SCOPE cards. Those 7 owner cards waited 1.9 h, mostly while the one Manager
// session the owner allows was busy (`agent_sessions_at_once`) or after the per-run answer cap ran out (D100). A
// question the owner answers the same way every time needs no session and no wait, but which questions are routine is
// the owner's policy (invariant 1), so nothing here picks one: the owner makes an answer standing from a card, sees
// every standing answer in the project's settings, and undoes it there.
//
// The mechanism (kernel, deterministic, invariant 2):
//  - A standing answer is one `standing_answers` row (migration 41): a project, optionally one playbook's runs, a kind
//    (the card question's header) and the option label the owner chose. It is made from a card the owner sees, and only
//    with one of that card's own options (`setStandingAnswer`).
//  - Some answers are never standing (`standingRefusal`): a question with no gate code (a turn-ending stop question, a
//    lane question with no header: free text, not a kind), an option Loomwright's catalog marks owner-only (D92), an
//    option that stops, drops or discards work, and one that abandons, deletes, dismisses or waives (D65 asks a reason
//    for each of those, every time). The owner answers those on each card.
//  - Each due-work pass (`applyStandingAnswers`), before the Manager is woken for it, answers a pending question card
//    whose every question has a live standing answer for its project (the playbook's own first, else the project's),
//    through the owner's own decide path (`decideApproval`, `by: owner`), attributed as the owner's standing answer
//    (`answered_by.standing`) so no audit reads it as a fresh click or as the Manager's. A lane card is then delivered
//    to its lane by the kernel's existing card delivery (`../loomwright/lane-card.ts`), as an owner's answer is.
//  - At apply time the same checks run again on the card's real text (`skipReason`): the option must still be offered,
//    the catalog's owner-only mark and D105's AUT-DISMISS check (a finding Loomwright flags for the owner's ruling)
//    must pass, and a card the owner holds (D90), a multi-select question, or a coordinator's copy of a lane question
//    is left alone. A skipped card stays for the Manager or the owner, and one `standing_answer_skipped` event says why.
//  - Every set, undo and apply is an event, so the audit log and the feed show it.
// Approval cards (push, PR, merge, settings) are never question cards and are never touched (invariant 3).
//
// Honest limits: the label is matched as text ("(Recommended)" ignored), so a gate whose option is renamed stops
// matching and goes back to the Manager or the owner. A standing answer cannot be undone for a card it already
// answered: the run has acted on it, as on any owner answer.

import { cardHold } from "./hold.js";
import type { AnsweredBy } from "./provenance.js";
import { ApprovalError, decideApproval, getApproval } from "./store.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { offeredLabel, ownerOnlyOption, readGateCatalog } from "../loomwright/gate-catalog.js";
import { OPTOUT_GATE, isOptoutGate } from "../loomwright/gate-optout-env.js";
import type { CatalogRead } from "../loomwright/gate-catalog.js";
import { appendEvent } from "../loop/internal.js";
import type { DueWorkContext } from "../loop/types.js";
import { resolvedPath } from "../protected-paths.js";
import { ownerQuestionsOf } from "../sessions/owner-question.js";
import type { OwnerQuestion } from "../sessions/owner-question.js";
import type { Store } from "../store/index.js";
import { laneTwinOf } from "../automate/lane-twin.js";
import { OWNER_RULING, asksOwnerRuling } from "../loomwright/owner-ruling.js";
import { LANE_NO_HEADER, RUN_STOP_QUESTION, cardIntroduced, dismissLeftUnfixed, workspaceOfLaunch } from "../automate/question-routing.js";
import { runLaunchOf } from "../automate/run-sessions.js";
import { answerNeeds, picksFindings } from "../loomwright/answer-picks.js";

export const STANDING_ANSWER_SET_EVENT = "standing_answer_set";
export const STANDING_ANSWER_REVOKED_EVENT = "standing_answer_revoked";
export const STANDING_ANSWER_APPLIED_EVENT = "standing_answer_applied";
export const STANDING_ANSWER_SKIPPED_EVENT = "standing_answer_skipped";

/** An option that stops, drops or discards work: never standing, whatever the catalog says. */
export const STOPS_WORK = /\b(stop|stopped|halt|kill|abort|cancel|discard|drop|skip)\b/i;
export const MAX_KIND = 64;
export const MAX_ANSWER = 200;

/** One standing answer, as the routes show it. */
export interface StandingAnswer {
  readonly id: number;
  readonly workspace_id: number;
  /** One playbook's runs only; `null`: every run of the project. */
  readonly playbook: number | null;
  readonly kind: string;
  readonly answer: string;
  readonly from_approval: number | null;
  readonly set_at: string;
  readonly revoked_at: string | null;
  readonly revoked_by: "owner" | "replaced" | null;
  /** How many cards it has answered. */
  readonly applied: number;
  readonly last_applied_at: string | null;
}

/** Why an answer can never be standing, or `undefined`. Pure: `row` is the kind's catalog row, if any. */
export function standingRefusal(kind: string, answer: string, catalog: CatalogRead): { readonly error: string; readonly message: string } | undefined {
  const k = kind.trim();
  if (k === "" || k === RUN_STOP_QUESTION || k === LANE_NO_HEADER) {
    return { error: "no_gate_code", message: "a question with no gate code is free text, not a kind: you answer it on each card" };
  }
  // Fail closed: with no catalog the kernel can't tell an owner-only option (D92) from a routine one, so nothing is
  // made standing and nothing standing is applied (the card stays the owner's) until it reads again. As question-routing's
  // `catalog_unreadable`.
  // D158: AUT-OPTOUT is the owner's on every card, catalog or not.
  if (isOptoutGate(k)) return { error: "owner_only_option", message: `Loomwright makes ${OPTOUT_GATE} yours alone (whether a launch runs with the test-integrity guard off): you choose it on each card` };
  if (!catalog.ok) return { error: "catalog_unreadable", message: `Loomwright's gate catalog can't be read (${catalog.reason}), so Studio can't tell whether an option is yours alone: you answer it on each card` };
  const label = offeredLabel(answer);
  const row = catalog.rows.find((r) => r.code === k);
  if (ownerOnlyOption(row, label)) return { error: "owner_only_option", message: `Loomwright marks "${label}" as yours alone (it throws away or overwrites work): you choose it on each card` };
  if (STOPS_WORK.test(label)) return { error: "owner_only_option", message: `"${label}" stops, drops or discards work: you choose it on each card` };
  // D152: a Fix selected names its drafts, which differ on every question, so it is never one standing answer.
  if (picksFindings(k, label)) return { error: "needs_findings", message: `"${label}" names which drafts to fix, which differ each time: you choose them on each card` };
  const needs = answerNeeds(label);
  if (needs.reason || needs.validation) return { error: "needs_reason", message: `"${label}" abandons, deletes, dismisses or waives, which needs your reason each time` };
  return undefined;
}

/** The project and playbook a question card belongs to, or `undefined` when it belongs to no saved project. */
export function cardScope(store: Store, approvalId: number): { readonly workspaceId: number; readonly playbook: number | null } | undefined {
  const row = store
    .prepare<[number], { requesting_session: number | null; playbook: number | null; payload_json: string }>("SELECT requesting_session, playbook, payload_json FROM approvals WHERE id = ?")
    .get(approvalId);
  if (row === undefined) return undefined;
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(row.payload_json) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  // A lane's card: its run's checkout names the project; its coordinator session the playbook, if any.
  if (typeof payload.lane_run === "number") {
    const lr = store.prepare<[number], { checkout: string; coordinator_session: number }>("SELECT checkout, coordinator_session FROM lane_runs WHERE id = ?").get(payload.lane_run);
    if (lr === undefined) return undefined;
    const ws = store
      .prepare<[], { id: number; path: string }>("SELECT id, path FROM saved_workspaces ORDER BY id")
      .all()
      .find((w) => resolvedPath(w.path) === resolvedPath(lr.checkout));
    if (ws === undefined) return undefined;
    return { workspaceId: ws.id, playbook: row.playbook ?? sessionPlaybook(store, lr.coordinator_session) };
  }
  if (row.requesting_session === null) return undefined;
  const launch = runLaunchOf(store, row.requesting_session);
  if (launch === undefined) return undefined;
  const ws = workspaceOfLaunch(store, launch);
  if (ws === undefined) return undefined;
  return { workspaceId: ws.id, playbook: row.playbook ?? sessionPlaybook(store, row.requesting_session) };
}

function sessionPlaybook(store: Store, sessionId: number): number | null {
  return store.prepare<[number], number | null>("SELECT playbook FROM sessions WHERE id = ?").pluck().get(sessionId) ?? null;
}

/** The live standing answer for `kind` in this scope: the playbook's own first, else the project's. */
export function liveStandingAnswer(store: Store, workspaceId: number, playbook: number | null, kind: string): { readonly id: number; readonly answer: string; readonly playbook: number | null } | undefined {
  return store
    .prepare<[number, string, number], { id: number; answer: string; playbook: number | null }>(
      `SELECT id, answer, playbook FROM standing_answers WHERE workspace_id = ? AND kind = ? AND revoked_at IS NULL
         AND (playbook IS NULL OR playbook = ?) ORDER BY playbook IS NULL, id DESC LIMIT 1`,
    )
    .get(workspaceId, kind, playbook ?? -1);
}

/** Every standing answer of the project, live first, newest first, with how often each answered. */
export function listStandingAnswers(store: Store, workspaceId: number): StandingAnswer[] {
  return store
    .prepare<[{ ev: string; ws: number }], StandingAnswer>(
      `SELECT s.id, s.workspace_id, s.playbook, s.kind, s.answer, s.from_approval, s.set_at, s.revoked_at, s.revoked_by,
              (SELECT COUNT(*) FROM events e WHERE e.kind = @ev AND json_extract(e.payload_json, '$.standing_answer') = s.id) AS applied,
              (SELECT MAX(e.at) FROM events e WHERE e.kind = @ev AND json_extract(e.payload_json, '$.standing_answer') = s.id) AS last_applied_at
         FROM standing_answers s WHERE s.workspace_id = @ws ORDER BY s.revoked_at IS NOT NULL, s.id DESC LIMIT 200`,
    )
    .all({ ev: STANDING_ANSWER_APPLIED_EVENT, ws: workspaceId });
}

export type StandingResult = { readonly ok: true; readonly standing: StandingAnswer } | { readonly ok: false; readonly status: number; readonly error: string; readonly message: string };
const refuse = (status: number, error: string, message: string): StandingResult => ({ ok: false, status, error, message });

/**
 * The owner's "always answer this kind this way", made from card `approvalId` (pending or decided): its question
 * `question` (0-based, default 0), with `answer`, one of that question's own options. `scope`: `project` (every run of
 * the card's project) or `playbook` (only the card's playbook's runs; refused for a card of no playbook). A live
 * standing answer for the same project, playbook and kind is replaced (`revoked_by: replaced`).
 */
export function setStandingAnswer(store: Store, input: { readonly approvalId: number; readonly question?: number; readonly answer: string; readonly scope?: "project" | "playbook" }, catalog: CatalogRead, now: Date): StandingResult {
  const row = getApproval(store, input.approvalId);
  if (row === undefined) return refuse(404, "no_such_approval", `no approval ${input.approvalId}`);
  let questions: readonly OwnerQuestion[] | undefined;
  try {
    questions = ownerQuestionsOf(JSON.parse(row.payload_json) as unknown);
  } catch {
    questions = undefined;
  }
  if (questions === undefined) return refuse(409, "not_a_question", "only a question card's answer can be standing; an approval card is decided each time");
  const q = questions[input.question ?? 0];
  if (q === undefined) return refuse(400, "invalid_input", `the card has ${questions.length} question(s)`);
  if (q.multiSelect) return refuse(409, "multi_select", "a multi-select question is answered on each card");
  const option = q.options.find((o) => o.label === input.answer || offeredLabel(o.label) === offeredLabel(input.answer));
  if (option === undefined) return refuse(400, "not_an_option", `the answer must be one of the question's options: ${q.options.map((o) => JSON.stringify(o.label)).join(", ")}`);
  const kind = q.header.trim();
  const refused = standingRefusal(kind, option.label, catalog);
  if (refused !== undefined) return refuse(409, refused.error, refused.message);
  if (kind.length > MAX_KIND) return refuse(400, "invalid_input", `a kind is at most ${MAX_KIND} characters`);
  const scope = cardScope(store, input.approvalId);
  if (scope === undefined) return refuse(409, "no_project", "the card belongs to no saved project");
  const playbook = input.scope === "playbook" ? scope.playbook : null;
  if (input.scope === "playbook" && playbook === null) return refuse(409, "no_playbook", "the card's run belongs to no playbook: make it standing for the project");
  const answer = offeredLabel(option.label).slice(0, MAX_ANSWER);
  const at = now.toISOString();
  const id = store.transaction(() => {
    const old = store
      .prepare<[number, number, string], number>("SELECT id FROM standing_answers WHERE workspace_id = ? AND COALESCE(playbook, 0) = ? AND kind = ? AND revoked_at IS NULL")
      .pluck()
      .get(scope.workspaceId, playbook ?? 0, kind);
    if (old !== undefined) {
      store.prepare("UPDATE standing_answers SET revoked_at = ?, revoked_by = 'replaced' WHERE id = ?").run(at, old);
      appendEvent(store, STANDING_ANSWER_REVOKED_EVENT, { sessionId: null, taskId: null }, { id: old, workspace_id: scope.workspaceId, kind, by: "replaced" }, at);
    }
    const created = Number(
      store
        .prepare("INSERT INTO standing_answers (workspace_id, playbook, kind, answer, from_approval, set_at, set_by) VALUES (?, ?, ?, ?, ?, ?, 'owner')")
        .run(scope.workspaceId, playbook, kind, answer, input.approvalId, at).lastInsertRowid,
    );
    appendEvent(store, STANDING_ANSWER_SET_EVENT, { sessionId: null, taskId: null }, { id: created, workspace_id: scope.workspaceId, playbook, kind, answer, from_approval: input.approvalId, by: "owner", ...(old === undefined ? {} : { replaced: old }) }, at);
    return created;
  });
  return { ok: true, standing: standingById(store, id) as StandingAnswer };
}

function standingById(store: Store, id: number): StandingAnswer | undefined {
  const ws = store.prepare<[number], number>("SELECT workspace_id FROM standing_answers WHERE id = ?").pluck().get(id);
  return ws === undefined ? undefined : listStandingAnswers(store, ws).find((s) => s.id === id);
}

/** The owner's undo: the standing answer answers nothing from now on. A card it already answered stays answered. */
export function revokeStandingAnswer(store: Store, id: number, now: Date): StandingResult {
  const row = store.prepare<[number], { workspace_id: number; kind: string; revoked_at: string | null }>("SELECT workspace_id, kind, revoked_at FROM standing_answers WHERE id = ?").get(id);
  if (row === undefined) return refuse(404, "no_such_standing_answer", `no standing answer ${id}`);
  if (row.revoked_at !== null) return refuse(409, "already_revoked", `standing answer ${id} was undone at ${row.revoked_at}`);
  const at = now.toISOString();
  store.transaction(() => {
    store.prepare("UPDATE standing_answers SET revoked_at = ?, revoked_by = 'owner' WHERE id = ?").run(at, id);
    appendEvent(store, STANDING_ANSWER_REVOKED_EVENT, { sessionId: null, taskId: null }, { id, workspace_id: row.workspace_id, kind: row.kind, by: "owner" }, at);
  });
  return { ok: true, standing: standingById(store, id) as StandingAnswer };
}

/** Who chose an answer a standing answer gave: the owner, by their standing answer `id`. */
export function standingAnsweredBy(id: number): AnsweredBy {
  return { role: "owner", agent: null, mode: null, standing: id };
}

/** Why the standing answers can't answer this card now, or the labels they give, one per question. */
function skipReason(store: Store, approvalId: number, questions: readonly OwnerQuestion[], picks: readonly { readonly id: number; readonly answer: string }[], catalog: CatalogRead): { readonly skip: string } | { readonly labels: readonly string[] } {
  // D224: a ruling is made on the card in front of the owner, never by an answer they set earlier.
  if (asksOwnerRuling(questions)) return { skip: `${OWNER_RULING}: the card asks for your ruling` };
  const labels: string[] = [];
  for (const [i, q] of questions.entries()) {
    const pick = picks[i] as { id: number; answer: string };
    const option = q.options.find((o) => offeredLabel(o.label) === pick.answer);
    if (option === undefined) return { skip: `not_an_option: ${q.header} no longer offers "${pick.answer}"` };
    const refused = standingRefusal(q.header, option.label, catalog);
    if (refused !== undefined) return { skip: `${refused.error}: ${refused.message}` };
    labels.push(option.label);
  }
  const unfixed = dismissLeftUnfixed(
    questions.map((q) => ({ kind: q.header.trim(), question: q.question })),
    labels,
    undefined,
    cardIntroduced(store, approvalId),
  );
  if (unfixed !== undefined) return { skip: `dismiss_flagged_finding: the card lists findings Loomwright flags for your ruling (${unfixed.left.map((f) => f.finding ?? "?").join(", ")})` };
  return { labels };
}

function skippedBefore(store: Store, approvalId: number): boolean {
  return (
    store
      .prepare<[string, number], number>("SELECT 1 FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ? LIMIT 1")
      .pluck()
      .get(STANDING_ANSWER_SKIPPED_EVENT, approvalId) !== undefined
  );
}

/**
 * One pass: every pending question card whose every question has a live standing answer for its project is answered
 * with them, as the owner's standing answer. Returns the cards answered. Never throws for one card: a card that fails
 * is left for the Manager or the owner.
 */
export function applyStandingAnswers(store: Store, now: Date, catalog: CatalogRead | (() => CatalogRead) = readGateCatalog): number[] {
  const any = store.prepare<[], number>("SELECT 1 FROM standing_answers WHERE revoked_at IS NULL LIMIT 1").pluck().get();
  if (any === undefined) return [];
  const rows = store
    .prepare<[], { id: number; payload_json: string }>(
      `SELECT id, payload_json FROM approvals WHERE status = 'pending' AND json_valid(payload_json)
          AND json_extract(payload_json, '$.kind') = 'owner_question' ORDER BY id`,
    )
    .all();
  const answered: number[] = [];
  for (const row of rows) {
    try {
      const questions = ownerQuestionsOf(JSON.parse(row.payload_json) as unknown);
      if (questions === undefined || questions.length === 0 || questions.some((q) => q.multiSelect)) continue;
      // D90: a card the owner holds is theirs alone. D78: a coordinator's copy of a lane question folds into the lane's card.
      if (cardHold(store, row.id) !== undefined || laneTwinOf(store, row.id) !== undefined) continue;
      const scope = cardScope(store, row.id);
      if (scope === undefined) continue;
      const picks = questions.map((q) => liveStandingAnswer(store, scope.workspaceId, scope.playbook, q.header.trim()));
      if (picks.some((p) => p === undefined)) continue;
      const chosen = picks as { id: number; answer: string; playbook: number | null }[];
      const read = skipReason(store, row.id, questions, chosen, typeof catalog === "function" ? catalog() : catalog);
      const at = now.toISOString();
      if ("skip" in read) {
        if (!skippedBefore(store, row.id)) {
          appendEvent(store, STANDING_ANSWER_SKIPPED_EVENT, { sessionId: null, taskId: null }, { approval_id: row.id, workspace_id: scope.workspaceId, standing_answers: chosen.map((c) => c.id), reason: read.skip }, at);
        }
        continue;
      }
      const first = chosen[0] as { id: number };
      // The one decide call here: a question card only (checked above), always by the owner through their standing answer.
      const answers = Object.fromEntries(questions.map((q, i) => [q.question, read.labels[i] as string]));
      decideApproval(store, { id: row.id, decision: "once", by: "owner", client: "standing_answer", answeredBy: standingAnsweredBy(first.id), answers }, now);
      appendEvent(
        store,
        STANDING_ANSWER_APPLIED_EVENT,
        { sessionId: null, taskId: null },
        { approval_id: row.id, workspace_id: scope.workspaceId, standing_answer: first.id, standing_answers: chosen.map((c) => c.id), kinds: questions.map((q) => q.header.trim()), answers: read.labels.map(offeredLabel) },
        at,
      );
      answered.push(row.id);
    } catch (err) {
      if (err instanceof ApprovalError || err instanceof SyntaxError) continue;
      throw err;
    }
  }
  return answered;
}

/** The due-work entry: one pass per tick, before the Manager's wakes. A failed pass is tried again next tick. */
export function standingAnswersDueWork(ctx: Pick<DueWorkContext, "store" | "now">): void {
  try {
    applyStandingAnswers(ctx.store, ctx.now());
  } catch {
    // Tried again on a later pass.
  }
}

// ---- The owner's routes ------------------------------------------------------------------------------------------

/** D120: whether `method path` writes a standing answer, which the API server refuses to a kernel-started session. */
export function isStandingAnswerWrite(method: string | undefined, path: string): boolean {
  return method === "POST" && (/^\/approvals\/[^/]+\/standing-answer\/?$/.test(path) || /^\/standing-answers\/[^/]+\/revoke\/?$/.test(path));
}

const send = (r: StandingResult): ContributedRouteResponse => (r.ok ? { status: 200, body: { standing_answer: r.standing } } : { status: r.status, body: { error: r.error, message: r.message } });
const positive = (v: string | undefined): number | undefined => (v !== undefined && /^[1-9]\d{0,15}$/.test(v) ? Number(v) : undefined);

const setRoute = (readCatalog: () => CatalogRead) => async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
  const id = positive(req.params.id);
  if (id === undefined) return { status: 400, body: { error: "invalid_id" } };
  const b = req.body as { answer?: unknown; question?: unknown; scope?: unknown } | undefined;
  if (typeof b !== "object" || b === null || Array.isArray(b)) return { status: 400, body: { error: "invalid_body", message: 'needs {"answer": "<option label>"}' } };
  const extra = Object.keys(b).filter((k) => k !== "answer" && k !== "question" && k !== "scope");
  if (extra.length > 0) return { status: 400, body: { error: "invalid_body", message: `unknown field ${extra[0] as string}` } };
  if (typeof b.answer !== "string" || b.answer.trim() === "" || b.answer.length > MAX_ANSWER) return { status: 400, body: { error: "invalid_body", message: "answer must be one of the card's option labels" } };
  if (b.question !== undefined && !(typeof b.question === "number" && Number.isInteger(b.question) && b.question >= 0 && b.question < 16)) return { status: 400, body: { error: "invalid_body", message: "question is the card question's 0-based index" } };
  if (b.scope !== undefined && b.scope !== "project" && b.scope !== "playbook") return { status: 400, body: { error: "invalid_body", message: 'scope is "project" or "playbook"' } };
  return send(setStandingAnswer(req.store, { approvalId: id, answer: b.answer, ...(b.question === undefined ? {} : { question: b.question as number }), ...(b.scope === undefined ? {} : { scope: b.scope as "project" | "playbook" }) }, readCatalog(), req.now()));
};

async function listRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const ws = positive(req.query.workspace_id);
  if (ws === undefined) return { status: 400, body: { error: "invalid_query", message: "needs ?workspace_id=<saved project id>" } };
  return { status: 200, body: { workspace_id: ws, standing_answers: listStandingAnswers(req.store, ws) } };
}

async function revokeRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const id = positive(req.params.id);
  if (id === undefined) return { status: 400, body: { error: "invalid_id" } };
  if (req.body !== undefined && (typeof req.body !== "object" || req.body === null || Array.isArray(req.body) || Object.keys(req.body).length > 0)) {
    return { status: 400, body: { error: "invalid_body", message: "revoke takes no body" } };
  }
  return send(revokeStandingAnswer(req.store, id, req.now()));
}

/** Where a standing answer for a card stands: the live one that would answer each of its questions, and why not. */
const cardRoute = (readCatalog: () => CatalogRead) => async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
  const id = positive(req.params.id);
  if (id === undefined) return { status: 400, body: { error: "invalid_id" } };
  const row = getApproval(req.store, id);
  if (row === undefined) return { status: 404, body: { error: "no_such_approval" } };
  let questions: readonly OwnerQuestion[] | undefined;
  try {
    questions = ownerQuestionsOf(JSON.parse(row.payload_json) as unknown);
  } catch {
    questions = undefined;
  }
  if (questions === undefined) return { status: 409, body: { error: "not_a_question" } };
  const scope = cardScope(req.store, id);
  const catalog = readCatalog();
  return {
    status: 200,
    body: {
      approval_id: id,
      workspace_id: scope?.workspaceId ?? null,
      playbook: scope?.playbook ?? null,
      questions: questions.map((q) => ({
        kind: q.header.trim(),
        live: scope === undefined ? null : (liveStandingAnswer(req.store, scope.workspaceId, scope.playbook, q.header.trim()) ?? null),
        // Each option: whether it may be made standing, and if not, why (shown beside it, never hidden).
        options: q.options.map((o) => {
          const refused = q.multiSelect ? { error: "multi_select", message: "a multi-select question is answered on each card" } : standingRefusal(q.header, o.label, catalog);
          return { label: o.label, ...(refused === undefined ? { allowed: true } : { allowed: false, error: refused.error, message: refused.message }) };
        }),
      })),
    },
  };
};

/**
 * The owner's routes, reading the gate catalog through `readCatalog`: the active install's (`readGateCatalog`) in the
 * kernel, a fixture in a test. An unreadable catalog refuses every option (`catalog_unreadable`, fail closed).
 */
export function standingAnswerRoutes(readCatalog: () => CatalogRead = readGateCatalog): readonly ContributedRoute[] {
  return Object.freeze([
    { method: "GET", path: "/standing-answers", handler: listRoute },
    { method: "POST", path: "/standing-answers/:id/revoke", handler: revokeRoute },
    { method: "GET", path: "/approvals/:id/standing-answer", handler: cardRoute(readCatalog) },
    { method: "POST", path: "/approvals/:id/standing-answer", handler: setRoute(readCatalog) },
  ]);
}

export const STANDING_ANSWER_ROUTES: readonly ContributedRoute[] = standingAnswerRoutes();
