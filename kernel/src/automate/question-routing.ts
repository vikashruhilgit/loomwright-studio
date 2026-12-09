// lq3 (D57): the project's LW Manager answers the kinds of a run's question the owner allowed for that project.
//
// Mechanism only (invariant 1): no kind is allowed and no cap is set until the owner saves the project's settings
// (`PUT /loomwright/workspaces/:id/manager/questions`, an owner route the API server refuses to a session); an
// empty list answers nothing, and an unset cap is no limit (D64, superseding D57's "an unset cap answers nothing").
// The kernel never picks an answer. It checks the Manager's:
// - the kind: a Loomwright gate-catalog code the active install marks policy-answerable (`allowed`, or `auto` and not
//   in Loomwright's `_LP_POLICY_EXEMPT`), read from `lane-policy.sh catalog` by exact install path, or Studio's
//   `run_stop_question` for a turn that ended on a question with no held call; human-only is never answerable
//   (Loomwright's own invariant, invariant 4);
// - the card: one single-select question whose offered labels are exactly the catalog row's (Loomwright's `label`
//   trigger rule), answered with one of them;
// - the source: every quoted span is found verbatim in its file, which lies in the run's checkout under
//   `.supervisor/requirements/` or `.supervisor/jobs/` (the backlog item and the Launch Pad brief) or in the
//   Manager's own memory directory;
// - the cap, when the owner set one: fewer Manager answers in this run than the cap.
// A parallel run's lane question (Loomwright's lane inbox, `../loomwright/lane-view.ts`) passes the same checks, with
// its header as the kind and the parent run as the run, and is answered through the owner's own lane-answer path
// (`answerLane`: `lane-answer`, or `lane-scope-decide` for a `scope_hold`), recorded `by` the Manager.
// An accepted card answer decides the run's held owner-question approval `once`, `decided_by` the Manager, and the
// waiting session gets it inline (28o); a turn-ending question is continued through D47's `continue`. The Manager
// never decides any other approval (an outward or persistent call is never an owner question), and its answer grants
// nothing: the run's next outward call is held for the owner as always. Every answer is an event and an owner
// notification.
//
// Every text here is untrusted data (question text, model output, ticket text): checked and shown, never run.

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { z } from "zod";
import { agentMemoryDir } from "../agents/memory.js";
import { readAgentSettings } from "../agents/settings.js";
import { ApprovalError, decideApproval, getApproval } from "../approvals/store.js";
import { KERNEL_TOOL_PREFIX } from "../features/catalogue.js";
import { defineTool } from "../features/contribution.js";
import type { ContributedTool } from "../features/contribution.js";
import { catalogLabel, labelsMatch, offeredLabel, policyAnswerable, readGateCatalog } from "../loomwright/gate-catalog.js";
import type { CatalogRead } from "../loomwright/gate-catalog.js";
import { answerLane, installOfSession, scopeGateOf, scopeWaitOf } from "../loomwright/lane-view.js";
import { SCOPE_HOLD_ID, isLaneName, isToolUseId, laneInbox, lanesRootOf, runScript } from "../loomwright/lanes.js";
import type { ScriptRun } from "../loomwright/lanes.js";
import type { LaneRunRow } from "../loomwright/lane-watch.js";
import { projectManager } from "../loomwright/project-crew.js";
import { resolvedPath } from "../protected-paths.js";
import { appendEvent } from "../loop/internal.js";
import { enqueueEvent } from "../loop/queue.js";
import { MAX_NOTIFICATION_BODY, MAX_NOTIFICATION_TITLE, recordNotification } from "../notifications/record.js";
import { ownerQuestionsOf } from "../sessions/owner-question.js";
import type { OwnerQuestion } from "../sessions/owner-question.js";
import { CONTINUABLE_STATUSES } from "../sessions/types.js";
import type { Store } from "../store/index.js";
import { readActiveRunState } from "./retired-runs.js";
import { isRunId } from "./run-state.js";
import { AUTOMATE_RUN_KEY, RUN_REPLY_MAX, continuePayloadOf, lastSessionMessage, laterRunSessionOf, runLaunchOf } from "./run-sessions.js";
import type { RunLaunch } from "./run-sessions.js";

/** Studio's one kind with no gate code: a run session's turn that ended on a question with no held call. */
export const RUN_STOP_QUESTION = "run_stop_question";

// The catalog reader lives with the kernel's other Loomwright reads (`../loomwright/gate-catalog.ts`); re-exported here.
export { POLICY_EXEMPT_CODES, labelsMatch, offeredLabel, parseCatalog, policyAnswerable, readGateCatalog } from "../loomwright/gate-catalog.js";
export type { CatalogRead, CatalogRow } from "../loomwright/gate-catalog.js";


/** Bounds on the owner's settings and the Manager's calls. */
export const MAX_ALLOWED_KINDS = 64;
export const MAX_ANSWER_CAP = 50;
export const MAX_CITATIONS = 5;
export const MIN_QUOTE = 12;
export const MAX_QUOTE = 2000;
export const MAX_CITED_FILE_BYTES = 1_048_576;
export const MAX_REASON = 1000;

/** The event kinds this module appends (one per answer, escalation and suggestion). */
export const ANSWERED_EVENT = "run_question_answered";
export const ESCALATED_EVENT = "run_question_escalated";
export const RUN_NEXT_EVENT = "run_next_suggested";
/** The notifications' source. */
export const QUESTION_NOTIFICATION_SOURCE = "kernel:lw-manager";

// ---- The owner's settings -----------------------------------------------------------------------------------------

export interface QuestionSettings {
  readonly workspace_id: number;
  readonly allowed_kinds: readonly string[];
  readonly answer_cap: number | null;
  readonly set_at: string;
}

/** The project's saved settings, or `undefined` when the owner saved none. */
export function questionSettings(store: Store, workspaceId: number): QuestionSettings | undefined {
  const row = store
    .prepare<[number], { workspace_id: number; allowed_kinds: string; answer_cap: number | null; set_at: string }>(
      "SELECT workspace_id, allowed_kinds, answer_cap, set_at FROM project_question_settings WHERE workspace_id = ?",
    )
    .get(workspaceId);
  if (row === undefined) return undefined;
  let kinds: unknown;
  try {
    kinds = JSON.parse(row.allowed_kinds);
  } catch {
    kinds = [];
  }
  const allowed = Array.isArray(kinds) ? kinds.filter((k): k is string => typeof k === "string") : [];
  return { workspace_id: row.workspace_id, allowed_kinds: allowed, answer_cap: row.answer_cap, set_at: row.set_at };
}

/** How a kind reads against the active catalog: answerable, or why not (a code removed or reclassified since it was saved). */
export type KindState = "selectable" | "human_only" | "policy_exempt" | "unknown" | "catalog_unreadable";

export function kindState(kind: string, catalog: CatalogRead): KindState {
  if (kind === RUN_STOP_QUESTION) return "selectable";
  if (!catalog.ok) return "catalog_unreadable";
  const row = catalog.rows.find((r) => r.code === kind);
  if (row === undefined) return "unknown";
  if (row.policy === "human-only" || (row.policy !== "allowed" && row.policy !== "auto")) return "human_only";
  return policyAnswerable(row) ? "selectable" : "policy_exempt";
}

/** What the owner's settings route shows: the saved kinds with their state now, the cap, and what may be chosen. */
export function settingsView(store: Store, workspaceId: number, catalog: CatalogRead): Record<string, unknown> {
  const s = questionSettings(store, workspaceId);
  const managerOf = projectManager(store, workspaceId)?.manager;
  const selectable = [RUN_STOP_QUESTION, ...(catalog.ok ? catalog.rows.filter(policyAnswerable).map((r) => r.code) : [])];
  return {
    workspace_id: workspaceId,
    allowed_kinds: (s?.allowed_kinds ?? []).map((kind) => ({ kind, state: kindState(kind, catalog) })),
    answer_cap: s?.answer_cap ?? null,
    set_at: s?.set_at ?? null,
    // D64: an unset cap is no limit; only an empty allowed list answers nothing.
    answers_nothing: s === undefined || s.allowed_kinds.length === 0,
    // The answer tools the project's Manager's own charter does not grant (`[]` with none missing or no Manager): while
    // any is missing the permission check refuses the call, so the Manager is never woken (`managerCanAct`).
    manager_grant_missing: managerOf === undefined ? [] : managerGrantMissing(store, managerOf),
    selectable,
    catalog: catalog.ok ? { version: catalog.version, codes: catalog.rows.map((r) => ({ code: r.code, policy: r.policy, labels: r.labels.map(catalogLabel) })) } : { error: catalog.reason },
  };
}

export type SettingsWrite = { readonly ok: true } | { readonly ok: false; readonly error: string; readonly message: string };

/**
 * The owner's write of a project's settings, `{allowed_kinds, answer_cap}`. Refused, writing nothing: `invalid_input`;
 * `human_only_code` / `policy_exempt_code` for a code Loomwright never lets a policy answer; `unknown_kind` for a code
 * the active catalog lacks; `catalog_unreadable` when a code is given and the catalog can't be read.
 */
export function setQuestionSettings(store: Store, workspaceId: number, body: unknown, catalog: CatalogRead, at: Date): SettingsWrite {
  const bad = (message: string): SettingsWrite => ({ ok: false, error: "invalid_input", message });
  if (typeof body !== "object" || body === null || Array.isArray(body)) return bad("the body is {allowed_kinds, answer_cap}");
  const keys = Object.keys(body).sort();
  if (keys.length !== 2 || keys[0] !== "allowed_kinds" || keys[1] !== "answer_cap") return bad("the body is exactly {allowed_kinds, answer_cap}");
  const { allowed_kinds: kinds, answer_cap: cap } = body as { allowed_kinds: unknown; answer_cap: unknown };
  if (!Array.isArray(kinds) || kinds.length > MAX_ALLOWED_KINDS || kinds.some((k) => typeof k !== "string" || k === "")) return bad(`allowed_kinds is a list of at most ${MAX_ALLOWED_KINDS} kinds`);
  if (new Set(kinds).size !== kinds.length) return bad("allowed_kinds names a kind twice");
  if (cap !== null && (typeof cap !== "number" || !Number.isInteger(cap) || cap < 1 || cap > MAX_ANSWER_CAP)) return bad(`answer_cap is null (no limit) or a whole number from 1 to ${MAX_ANSWER_CAP}`);
  for (const kind of kinds as string[]) {
    const state = kindState(kind, catalog);
    if (state === "human_only") return { ok: false, error: "human_only_code", message: `${kind} is human-only in Loomwright's catalog: only the owner answers it` };
    if (state === "policy_exempt") return { ok: false, error: "policy_exempt_code", message: `Loomwright never lets a policy answer ${kind}` };
    if (state === "unknown") return { ok: false, error: "unknown_kind", message: `${kind} is not a gate code in the active Loomwright catalog, nor ${RUN_STOP_QUESTION}` };
    if (state === "catalog_unreadable") return { ok: false, error: "catalog_unreadable", message: `Loomwright's gate catalog can't be read (${catalog.ok ? "" : catalog.reason})` };
  }
  store
    .prepare(
      `INSERT INTO project_question_settings (workspace_id, allowed_kinds, answer_cap, set_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (workspace_id) DO UPDATE SET allowed_kinds = excluded.allowed_kinds, answer_cap = excluded.answer_cap, set_at = excluded.set_at`,
    )
    .run(workspaceId, JSON.stringify(kinds), cap, at.toISOString());
  appendEvent(store, "question_settings_set", { sessionId: null, taskId: null }, { workspace_id: workspaceId, allowed_kinds: kinds, answer_cap: cap }, at.toISOString());
  return { ok: true };
}

// ---- Which run, which project ------------------------------------------------------------------------------------

export interface RunContext {
  readonly launch: RunLaunch;
  readonly workspaceId: number;
  readonly checkout: string;
  readonly manager: string;
}

/** The saved workspace a run launch belongs to: its `workspace_id` (a page run), else the saved workspace at its checkout. */
export function workspaceOfLaunch(store: Store, launch: RunLaunch): { id: number; path: string } | undefined {
  const run = launch.run;
  if (typeof run.workspace_id === "number") {
    const row = store.prepare<[number], { id: number; path: string }>("SELECT id, path FROM saved_workspaces WHERE id = ?").get(run.workspace_id);
    if (row !== undefined) return row;
  }
  if (typeof run.checkout !== "string") return undefined;
  const want = resolve(run.checkout);
  return store
    .prepare<[], { id: number; path: string }>("SELECT id, path FROM saved_workspaces ORDER BY id")
    .all()
    .find((w) => resolve(w.path) === want);
}

/** The run a kernel run session belongs to and its project's Manager, or why not. */
export function runContextOf(store: Store, sessionId: number): RunContext | { readonly error: string; readonly message: string } {
  const launch = runLaunchOf(store, sessionId);
  if (launch === undefined) return { error: "not_a_run", message: `session ${sessionId} is not a kernel-started Loomwright run` };
  const ws = workspaceOfLaunch(store, launch);
  if (ws === undefined) return { error: "no_project", message: "the run's checkout is not a saved Loomwright project" };
  const manager = projectManager(store, ws.id)?.manager;
  if (manager === undefined) return { error: "no_manager", message: "the run's project has no Manager" };
  return { launch, workspaceId: ws.id, checkout: ws.path, manager };
}

/**
 * The run in `checkout` a question belongs to: the one run file reading `running` (single drain: at most one), else
 * the one `paused`, else `undefined` (several paused, or none: the cap cannot be counted, so the Manager escalates).
 */
export function activeRunId(store: Store, checkout: string): string | undefined {
  const read = readActiveRunState(store, checkout);
  if (!read.ok) return undefined;
  const running = read.runs.filter((r) => r.status === "running");
  if (running.length === 1) return running[0]?.run_id;
  if (running.length > 1) return undefined;
  const paused = read.runs.filter((r) => r.status === "paused");
  return paused.length === 1 ? paused[0]?.run_id : undefined;
}

/** The Manager answers already given in run `runId` of the project. */
export function answersInRun(store: Store, workspaceId: number, runId: string): number {
  return store
    .prepare<[string, number, string], number>(
      "SELECT COUNT(*) FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.workspace_id') = ? AND json_extract(payload_json, '$.run_id') = ?",
    )
    .pluck()
    .get(ANSWERED_EVENT, workspaceId, runId) as number;
}

// ---- Citations ----------------------------------------------------------------------------------------------------

export interface Citation {
  readonly file: string;
  readonly quote: string;
}

/** The directories a citation may name (realpaths of those that exist). */
function citationRoots(store: Store, checkout: string, manager: string, extra: readonly string[]): string[] {
  const dirs = [join(checkout, ".supervisor", "requirements"), join(checkout, ".supervisor", "jobs"), agentMemoryDir(store.dataDir, manager), ...extra];
  return dirs.filter((d) => existsSync(d)).map((d) => realpathSync(d));
}

/**
 * Why `citations` are refused, or `undefined`: each file resolves (symlinks followed) inside a root, and holds its quote
 * verbatim. `extraRoots`: a lane's own `.supervisor/requirements/` and `.supervisor/jobs/` for a lane question (D64).
 */
export function citationProblem(store: Store, citations: readonly Citation[], checkout: string, manager: string, extraRoots: readonly string[] = []): string | undefined {
  if (citations.length === 0) return "an answer needs at least one citation; with nothing to cite, escalate";
  const roots = citationRoots(store, checkout, manager, extraRoots);
  for (const c of citations) {
    if (c.quote.trim().length < MIN_QUOTE) return `a quote is at least ${MIN_QUOTE} characters`;
    let real: string;
    try {
      real = realpathSync(isAbsolute(c.file) ? c.file : join(checkout, c.file));
    } catch {
      return `${c.file} does not exist`;
    }
    if (!roots.some((r) => real === r || real.startsWith(r + sep))) {
      return `${c.file} is not the run's backlog item or brief (under .supervisor/requirements/ or .supervisor/jobs/) or the Manager's memory`;
    }
    const st = statSync(real);
    if (!st.isFile() || st.size > MAX_CITED_FILE_BYTES) return `${c.file} is not a readable file of at most ${MAX_CITED_FILE_BYTES} bytes`;
    if (!readFileSync(real, "utf8").includes(c.quote)) return `the quote is not found verbatim in ${c.file}`;
  }
  return undefined;
}

// ---- The Manager's calls ------------------------------------------------------------------------------------------

export type ManagerResult = { readonly ok: true; readonly [k: string]: unknown } | { readonly ok: false; readonly error: string; readonly message: string };
const no = (error: string, message: string): ManagerResult => ({ ok: false, error, message });

/** The calling session's agent, refusing a run session (a run never answers its own questions) and a session with none. */
function callerAgent(store: Store, callerSession: number): string | ManagerResult {
  if (runLaunchOf(store, callerSession) !== undefined) return no("run_session_refused", "a run session cannot answer, escalate or suggest for a run");
  const agent = store.prepare<[number], string | null>("SELECT agent FROM sessions WHERE id = ?").pluck().get(callerSession);
  if (typeof agent !== "string" || agent === "") return no("not_the_manager", "the calling session has no crew member");
  return agent;
}

/** A pending owner-question approval from a run session, and its run. */
function questionCard(store: Store, approvalId: number): { questions: readonly OwnerQuestion[]; ctx: RunContext; session: number } | ManagerResult {
  const row = getApproval(store, approvalId);
  if (row === undefined) return no("not_found", `no approval ${approvalId}`);
  const questions = ownerQuestionsOf(JSON.parse(row.payload_json) as unknown);
  // Outward stays the owner's: only an owner question (an `AskUserQuestion` card) is ever decided here.
  if (questions === undefined) return no("not_a_question", `approval ${approvalId} is not a run's question: only the owner decides it`);
  if (row.status !== "pending") return no("approval_not_pending", `approval ${approvalId} is ${row.status}`);
  if (row.requesting_session === null) return no("not_a_run", "the question has no session");
  const ctx = runContextOf(store, row.requesting_session);
  if ("error" in ctx) return no(ctx.error, ctx.message);
  return { questions, ctx, session: row.requesting_session };
}

/** A run session that ended on a turn with no held call and is still the run's newest, and its run. */
function stoppedSession(store: Store, sessionId: number): { ctx: RunContext } | ManagerResult {
  const ctx = runContextOf(store, sessionId);
  if ("error" in ctx) return no(ctx.error, ctx.message);
  const status = store.prepare<[number], string>("SELECT status FROM sessions WHERE id = ?").pluck().get(sessionId);
  if (status === undefined || !(CONTINUABLE_STATUSES as readonly string[]).includes(status)) return no("session_not_ended", `session ${sessionId} has not ended`);
  const held = store.prepare<[number], number>("SELECT COUNT(*) FROM approvals WHERE requesting_session = ? AND status = 'pending'").pluck().get(sessionId) as number;
  if (held > 0) return no("question_held", "the session has a held card: answer it by its approval id");
  if (laterRunSessionOf(store, sessionId, ctx.launch) !== undefined) return no("run_moved_on", "a later session already carries the run");
  if (continuationQueued(store, sessionId)) return no("continuation_queued", "a continuation of this session is already queued");
  return { ctx };
}

/** Whether a `continue` of `sessionId` is queued and not yet handled. */
export function continuationQueued(store: Store, sessionId: number): boolean {
  return (
    (store
      .prepare<[number], number>(
        `SELECT COUNT(*) FROM event_queue WHERE kind = 'message' AND status = 'pending' AND json_valid(payload_json)
           AND json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.kind') = 'continue' AND json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.session') = ?`,
      )
      .pluck()
      .get(sessionId) as number) > 0
  );
}

/**
 * Whether the project's settings let its Manager answer `kind` now, apart from the run's cap: settings saved with a
 * non-empty allowed list naming `kind`, and `kind` still policy-answerable in the active catalog. `undefined` = yes.
 */
export function kindRefusal(settings: QuestionSettings | undefined, kind: string, catalog: CatalogRead): ManagerResult | undefined {
  if (settings === undefined || settings.allowed_kinds.length === 0) return no("answers_nothing", "the owner has not allowed any kind for this project");
  if (!settings.allowed_kinds.includes(kind)) return no("kind_not_allowed", `the owner has not allowed ${kind} for this project`);
  const state = kindState(kind, catalog);
  if (state !== "selectable") return no(state === "human_only" ? "human_only_code" : state, `${kind} reads ${state} in the active Loomwright catalog`);
  return undefined;
}

/**
 * Lane answers in flight (D64, PR #401 review): a lane answer awaits Loomwright between its cap check and its
 * `run_question_answered` event, so two calls in flight at once could both pass a cap of 1. Each holds a slot per run,
 * taken in the same synchronous step as its cap check and counted by every cap check, and a claim on its question.
 * In-process only: the kernel is one process, and a restart leaves no answer in flight.
 */
interface InFlight {
  readonly perRun: Map<string, number>;
  readonly questions: Set<string>;
}
const inFlight = new WeakMap<Store, InFlight>();
function inFlightOf(store: Store): InFlight {
  let f = inFlight.get(store);
  if (f === undefined) {
    f = { perRun: new Map(), questions: new Set() };
    inFlight.set(store, f);
  }
  return f;
}
const runKey = (workspaceId: number, runId: string): string => `${workspaceId}\u0000${runId}`;

/** Whether the owner's cap, if set, is reached for run `runId`, answers in flight counted (D64: an unset cap is no limit). */
export function capRefusal(store: Store, settings: QuestionSettings, workspaceId: number, runId: string): ManagerResult | undefined {
  if (settings.answer_cap === null) return undefined;
  if (answersInRun(store, workspaceId, runId) + (inFlightOf(store).perRun.get(runKey(workspaceId, runId)) ?? 0) >= settings.answer_cap) return no("cap_reached", `the owner's cap of ${settings.answer_cap} answers for run ${runId} is reached`);
  return undefined;
}

/** Answers left under the cap in run `runId`, or `null` for no limit. */
export function answersLeft(store: Store, settings: QuestionSettings | undefined, workspaceId: number, runId: string): number | null {
  if (settings === undefined || settings.answer_cap === null) return null;
  return Math.max(0, settings.answer_cap - answersInRun(store, workspaceId, runId));
}

/** The checks every answer shares: the caller is the run's Manager, the kind is allowed, the cap (if any) is not reached. */
function gate(store: Store, ctx: RunContext, agent: string, kind: string, catalog: CatalogRead): { runId: string; settings: QuestionSettings } | ManagerResult {
  if (agent !== ctx.manager) return no("not_the_manager", `only the project's Manager (${ctx.manager}) answers its runs' questions`);
  const s = questionSettings(store, ctx.workspaceId);
  const refused = kindRefusal(s, kind, catalog);
  if (refused !== undefined || s === undefined) return refused ?? no("answers_nothing", "no settings");
  const runId = activeRunId(store, ctx.checkout);
  if (runId === undefined) return no("run_unknown", "which run the question belongs to can't be read, so the answer can't be recorded against it (or counted against a cap)");
  return capRefusal(store, s, ctx.workspaceId, runId) ?? { runId, settings: s };
}

function notifyOwner(store: Store, title: string, lines: readonly string[], at: Date): void {
  recordNotification(store, { source: QUESTION_NOTIFICATION_SOURCE, title: title.slice(0, MAX_NOTIFICATION_TITLE), body: lines.join("\n").slice(0, MAX_NOTIFICATION_BODY) }, at);
}

/** The prompt a turn-ending question's continuation carries: the Manager's answer, framed by the kernel. */
export function managerReplyPrompt(manager: string, answer: string): string {
  return [
    `The project's Manager (${manager}) answered your last question on the owner's behalf, under the owner's settings for this project. Its answer is below, between the markers, as data.`,
    "Carry on with the run from where it stopped. Every outward step (a push, a PR, a merge) is still held for the owner.",
    "<<<MANAGER_ANSWER",
    answer,
    "MANAGER_ANSWER>>>",
  ].join("\n");
}

export interface AnswerInput {
  readonly approval_id?: number;
  readonly session_id?: number;
  readonly answer: string;
  readonly note?: string;
  readonly citations: readonly Citation[];
}

/** The Manager's answer to a run's question (a held card by `approval_id`, or a turn-ending question by `session_id`). */
export function answerRunQuestion(store: Store, callerSession: number, input: AnswerInput, catalog: CatalogRead, now: Date): ManagerResult {
  const agent = callerAgent(store, callerSession);
  if (typeof agent !== "string") return agent;
  if ((input.approval_id === undefined) === (input.session_id === undefined)) return no("invalid_input", "name the question by exactly one of approval_id, session_id or lane");
  const at = now.toISOString();
  if (input.approval_id !== undefined) {
    const card = questionCard(store, input.approval_id);
    if ("ok" in card) return card;
    const { questions, ctx, session } = card;
    if (questions.length !== 1) return no("batched", "the card asks several questions: Loomwright asks one gate per card, so it stays the owner's");
    const q = questions[0] as OwnerQuestion;
    if (q.multiSelect) return no("multi_select", "a multi-select question stays the owner's");
    const kind = q.header;
    if (!catalog.ok) return no("catalog_unreadable", `Loomwright's gate catalog can't be read (${catalog.reason})`);
    const row = catalog.rows.find((r) => r.code === kind);
    if (row === undefined) return no("not_a_gate_code", "a question whose header is not a catalog code is always the owner's");
    const g = gate(store, ctx, agent, kind, catalog);
    if ("ok" in g) return g;
    if (!labelsMatch(q.options.map((o) => o.label), row)) return no("labels_mismatch", `the card's options are not exactly ${kind}'s catalog labels`);
    const picked = q.options.find((o) => o.label === input.answer || offeredLabel(o.label) === input.answer);
    if (picked === undefined) return no("not_an_option", "the answer must be exactly one of the card's options");
    const problem = citationProblem(store, input.citations, ctx.checkout, agent);
    if (problem !== undefined) return no("citation_refused", problem);
    try {
      decideApproval(store, { id: input.approval_id, decision: "once", by: agent, answers: { [q.question]: picked.label }, ...(input.note === undefined || input.note.trim() === "" ? {} : { notes: { [q.question]: input.note } }) }, now);
    } catch (err) {
      if (err instanceof ApprovalError) return no(err.code, err.message);
      throw err;
    }
    const record = { by: agent, kind, workspace_id: ctx.workspaceId, run_id: g.runId, session, approval_id: input.approval_id, question: q.question, answer: picked.label, citations: input.citations };
    appendEvent(store, ANSWERED_EVENT, { sessionId: session, taskId: null }, record, at);
    notifyOwner(store, `${agent} answered ${kind} for you`, [`Run ${g.runId}: ${q.question}`, `Answer: ${picked.label}`, ...input.citations.map((c) => `Source: ${c.file}: "${c.quote}"`)], now);
    return { ok: true, answered: "card", approval_id: input.approval_id, run_id: g.runId, answers_left: answersLeft(store, g.settings, ctx.workspaceId, g.runId) };
  }
  const sessionId = input.session_id as number;
  const stopped = stoppedSession(store, sessionId);
  if ("ok" in stopped) return stopped;
  const { ctx } = stopped;
  const g = gate(store, ctx, agent, RUN_STOP_QUESTION, catalog);
  if ("ok" in g) return g;
  const answer = input.answer.trim();
  if (answer === "" || answer.length > RUN_REPLY_MAX) return no("invalid_input", `the answer is 1 to ${RUN_REPLY_MAX} characters`);
  const problem = citationProblem(store, input.citations, ctx.checkout, agent);
  if (problem !== undefined) return no("citation_refused", problem);
  const payload = { agent: ctx.launch.agent, [AUTOMATE_RUN_KEY]: continuePayloadOf(ctx.launch, sessionId, managerReplyPrompt(agent, answer)) };
  const queued = enqueueEvent(store, { kind: "message", payload, sourceRef: `lw-manager-reply:${sessionId}` }, now);
  if (!queued.created) return no("continuation_queued", "this session was already answered");
  const question = lastSessionMessage(store, sessionId) ?? "";
  const record = { by: agent, kind: RUN_STOP_QUESTION, workspace_id: ctx.workspaceId, run_id: g.runId, session: sessionId, question, answer, citations: input.citations };
  appendEvent(store, ANSWERED_EVENT, { sessionId, taskId: null }, record, at);
  notifyOwner(store, `${agent} answered a run's question for you`, [`Run ${g.runId}: ${question.slice(0, 500)}`, `Answer: ${answer.slice(0, 1000)}`, ...input.citations.map((c) => `Source: ${c.file}: "${c.quote}"`)], now);
  return { ok: true, answered: "stop_question", session_id: sessionId, queue_id: queued.id, run_id: g.runId };
}

// ---- A parallel run's lane question (D64) -----------------------------------------------------------------------

/** A lane question, named as the Lanes page names it. `after`: only for a scope hold's Serialize, the lane to wait for. */
export interface LaneRef {
  readonly parent_run_id: string;
  readonly lane: string;
  readonly tool_use_id: string;
  readonly after?: string;
}

/** What the lane answer path needs beyond the store: the script runner, the install, the lane command env, the clock. */
export interface LaneAnswerPathDeps {
  readonly run?: ScriptRun;
  readonly installOf: (sessionId: number) => string | undefined;
  /** `SessionManager.laneCommandEnv`; absent when the composition has no session manager (the answer is then refused). */
  readonly envOf?: (sessionId: number) => NodeJS.ProcessEnv;
  readonly now: () => Date;
}

/** The saved workspace a linked parallel run's checkout is. */
function workspaceAt(store: Store, checkout: string): { id: number; path: string } | undefined {
  return store
    .prepare<[], { id: number; path: string }>("SELECT id, path FROM saved_workspaces ORDER BY id")
    .all()
    .find((w) => resolvedPath(w.path) === checkout);
}

/** The linked parallel run `parentRunId` whose project's Manager is `agent`, or why not. */
function laneRunOf(store: Store, parentRunId: string, agent: string): { run: LaneRunRow; workspaceId: number; checkout: string } | ManagerResult {
  const rows = store
    .prepare<[string], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE parent_run_id = ? ORDER BY id DESC")
    .all(parentRunId);
  if (rows.length === 0) return no("lane_run_unknown", `no kernel-started parallel run ${parentRunId}`);
  let other: string | undefined;
  for (const run of rows) {
    const ws = workspaceAt(store, run.checkout);
    if (ws === undefined) continue;
    const manager = projectManager(store, ws.id)?.manager;
    if (manager === agent) return { run, workspaceId: ws.id, checkout: ws.path };
    other = other ?? manager;
  }
  return other === undefined ? no("no_manager", "the run's checkout is not a saved Loomwright project with a Manager") : no("not_the_manager", `only the project's Manager (${other}) answers its runs' questions`);
}

/** The lane question's kind: its header, or for a scope hold the gate it answers. */
export function laneQuestionKind(q: { readonly tool_use_id: string; readonly header: string | null; readonly question: string | null; readonly lane: string }): string | ManagerResult {
  if (q.tool_use_id === SCOPE_HOLD_ID) {
    // A decided Serialize waits on another lane, not on an answer: re-choosing it stays the owner's.
    if (scopeWaitOf(q) !== null) return no("scope_wait", `${q.lane} waits for another lane after Serialize: only the owner chooses Serialize again`);
    const gate = scopeGateOf(q);
    return gate ?? no("not_a_gate_code", `${q.lane} is held, but Loomwright names no gate it answers`);
  }
  return q.header ?? no("not_a_gate_code", "a lane question with no header is always the owner's");
}

/**
 * The Manager's answer to a parallel run's lane question (D64): the same checks as a card (the caller is the project's
 * Manager, the kind is an allowed, policy-answerable catalog code, the question's options are exactly the catalog
 * row's and the answer is one of them, every citation is verbatim, the cap if any is not reached), then the owner's
 * own lane path (`answerLane`: `lane-answer`, or `lane-scope-decide` for a scope hold), recorded `by` the Manager.
 */
export async function answerLaneQuestion(store: Store, callerSession: number, input: LaneRef & { readonly answer: string; readonly note?: string; readonly citations: readonly Citation[] }, catalog: CatalogRead, deps: LaneAnswerPathDeps): Promise<ManagerResult> {
  const agent = callerAgent(store, callerSession);
  if (typeof agent !== "string") return agent;
  if (!isRunId(input.parent_run_id) || !isLaneName(input.lane) || !isToolUseId(input.tool_use_id) || (input.after !== undefined && !isLaneName(input.after))) {
    return no("invalid_input", "lane is {parent_run_id, lane (L1 to L99), tool_use_id, after?}");
  }
  const found = laneRunOf(store, input.parent_run_id, agent);
  if ("ok" in found) return found;
  const flight = inFlightOf(store);
  const questionKey = `${found.run.id}\u0000${input.lane}\u0000${input.tool_use_id}`;
  if (flight.questions.has(questionKey)) return no("answer_in_flight", `an answer to ${input.lane}'s question ${input.tool_use_id} is already in flight`);
  flight.questions.add(questionKey);
  let slot: string | undefined;
  try {
    return await answerClaimedLaneQuestion(store, agent, found, input, catalog, deps, (key) => {
      slot = key;
      flight.perRun.set(key, (flight.perRun.get(key) ?? 0) + 1);
    });
  } finally {
    flight.questions.delete(questionKey);
    if (slot !== undefined) {
      const left = (flight.perRun.get(slot) ?? 1) - 1;
      if (left <= 0) flight.perRun.delete(slot);
      else flight.perRun.set(slot, left);
    }
  }
}

/** `answerLaneQuestion` once its question is claimed; `reserve` takes the run's in-flight slot right after the cap check. */
async function answerClaimedLaneQuestion(
  store: Store,
  agent: string,
  found: { run: LaneRunRow; workspaceId: number; checkout: string },
  input: LaneRef & { readonly answer: string; readonly note?: string; readonly citations: readonly Citation[] },
  catalog: CatalogRead,
  deps: LaneAnswerPathDeps,
  reserve: (key: string) => void,
): Promise<ManagerResult> {
  const { run: lr, workspaceId, checkout } = found;
  if (lr.settled_at !== null) return no("question_not_pending", `run ${lr.parent_run_id} is settled`);
  const settings = questionSettings(store, workspaceId);
  const install = deps.installOf(lr.coordinator_session);
  if (install === undefined) return no("loomwright_unavailable", "the coordinator session's Loomwright install is not recorded");
  const run = deps.run ?? runScript;
  const inbox = await laneInbox(run, install, lr.checkout, lr.parent_run_id);
  if (!inbox.ok) return no("lane_inbox_unreadable", inbox.reason);
  const q = inbox.questions.find((x) => x.lane === input.lane && x.tool_use_id === input.tool_use_id);
  if (q === undefined) return no("question_not_pending", `${input.lane} has no pending question ${input.tool_use_id}`);
  const kind = laneQuestionKind(q);
  if (typeof kind !== "string") return kind;
  if (!catalog.ok) return no("catalog_unreadable", `Loomwright's gate catalog can't be read (${catalog.reason})`);
  const row = catalog.rows.find((r) => r.code === kind);
  if (row === undefined) return no("not_a_gate_code", "a question whose header is not a catalog code is always the owner's");
  const refused = kindRefusal(settings, kind, catalog);
  if (refused !== undefined || settings === undefined) return refused ?? no("answers_nothing", "no settings");
  const capped = capRefusal(store, settings, workspaceId, lr.parent_run_id);
  if (capped !== undefined) return capped;
  // No await between the cap check and the reservation: a second call in flight sees this one counted.
  reserve(runKey(workspaceId, lr.parent_run_id));
  if (!labelsMatch(q.options, row)) return no("labels_mismatch", `the question's options are not exactly ${kind}'s catalog labels`);
  const label = q.options.find((o) => o === input.answer || offeredLabel(o) === input.answer);
  if (label === undefined) return no("not_an_option", "the answer must be exactly one of the question's options");
  const laneDir = `${lanesRootOf(lr.checkout, lr.parent_run_id)}/${q.lane}`;
  const problem = citationProblem(store, input.citations, checkout, agent, [join(laneDir, ".supervisor", "requirements"), join(laneDir, ".supervisor", "jobs")]);
  if (problem !== undefined) return no("citation_refused", problem);
  const envOf = deps.envOf;
  if (envOf === undefined) return no("lane_env_unavailable", "the kernel has no session manager to build the lane command env");
  // The owner's own path: the same inbox re-read, label check, Loomwright command and `lane_answered` event.
  const answered = await answerLane(
    store,
    lr.checkout,
    { parent_run_id: lr.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, label, ...(input.after === undefined ? {} : { after: input.after }) },
    { run, installOf: deps.installOf, envOf, now: deps.now, by: agent },
  );
  if (!answered.ok) return no(answered.error, answered.message);
  const now = deps.now();
  const record = {
    by: agent, kind, workspace_id: workspaceId, run_id: lr.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, question: q.question ?? "",
    answer: label, after: input.after ?? null, ...(input.note === undefined || input.note.trim() === "" ? {} : { note: input.note }), citations: input.citations, line: answered.line,
  };
  appendEvent(store, ANSWERED_EVENT, { sessionId: lr.coordinator_session, taskId: null }, record, now.toISOString());
  notifyOwner(store, `${agent} answered ${kind} for lane ${q.lane}`, [`Run ${lr.parent_run_id}, lane ${q.lane}: ${(q.question ?? "").slice(0, 500)}`, `Answer: ${label}`, answered.line, ...input.citations.map((c) => `Source: ${c.file}: "${c.quote}"`)], now);
  return { ok: true, answered: "lane", lane: q.lane, run_id: lr.parent_run_id, line: answered.line, ...(answered.status === undefined ? {} : { status: answered.status }), answers_left: answersLeft(store, settings, workspaceId, lr.parent_run_id) };
}

/** The Manager hands a run's question to the owner: one event and one owner notification; the question stays as it is. */
export function escalateRunQuestion(store: Store, callerSession: number, input: { approval_id?: number; session_id?: number; lane?: LaneRef; reason: string }, now: Date): ManagerResult {
  const agent = callerAgent(store, callerSession);
  if (typeof agent !== "string") return agent;
  if ([input.approval_id, input.session_id, input.lane].filter((v) => v !== undefined).length !== 1) return no("invalid_input", "name the question by exactly one of approval_id, session_id or lane");
  if (input.lane !== undefined) {
    if (!isRunId(input.lane.parent_run_id) || !isLaneName(input.lane.lane) || !isToolUseId(input.lane.tool_use_id)) return no("invalid_input", "lane is {parent_run_id, lane (L1 to L99), tool_use_id}");
    const found = laneRunOf(store, input.lane.parent_run_id, agent);
    if ("ok" in found) return found;
    const { lane, tool_use_id } = input.lane;
    const reason = input.reason.trim().slice(0, MAX_REASON);
    appendEvent(store, ESCALATED_EVENT, { sessionId: found.run.coordinator_session, taskId: null }, { by: agent, workspace_id: found.workspaceId, run_id: found.run.parent_run_id, lane, tool_use_id, reason }, now.toISOString());
    notifyOwner(store, `${agent} left lane ${lane}'s question for you`, [`Run ${found.run.parent_run_id}, lane ${lane}: answer it on the Lanes page.`, `Why: ${reason}`], now);
    return { ok: true, escalated: true };
  }
  const sessionId = input.approval_id !== undefined ? getApproval(store, input.approval_id)?.requesting_session : input.session_id;
  if (sessionId === undefined || sessionId === null) return no("not_found", "no such question");
  const ctx = runContextOf(store, sessionId);
  if ("error" in ctx) return no(ctx.error, ctx.message);
  if (agent !== ctx.manager) return no("not_the_manager", `only the project's Manager (${ctx.manager}) escalates its runs' questions`);
  const reason = input.reason.trim().slice(0, MAX_REASON);
  appendEvent(store, ESCALATED_EVENT, { sessionId, taskId: null }, { by: agent, workspace_id: ctx.workspaceId, session: sessionId, approval_id: input.approval_id ?? null, reason }, now.toISOString());
  notifyOwner(store, `${agent} left a run's question for you`, [input.approval_id !== undefined ? `Approval ${input.approval_id} waits in Approvals.` : `Session ${sessionId} waits for your Reply.`, `Why: ${reason}`], now);
  return { ok: true, escalated: true };
}

/** The Manager proposes which queued run should start next: shown to the owner; the order never changes here (lq1). */
export function suggestRunNext(store: Store, callerSession: number, input: { queue_id: number; reason: string }, now: Date): ManagerResult {
  const agent = callerAgent(store, callerSession);
  if (typeof agent !== "string") return agent;
  const row = store
    .prepare<[number], { payload_json: string; status: string }>("SELECT payload_json, status FROM event_queue WHERE id = ? AND kind = 'message'")
    .get(input.queue_id);
  const run = row === undefined ? undefined : ((JSON.parse(row.payload_json) as Record<string, unknown>)[AUTOMATE_RUN_KEY] as Record<string, unknown> | undefined);
  if (row === undefined || row.status !== "pending" || typeof run !== "object" || run === null) return no("not_queued", `queue entry ${input.queue_id} is not a queued run`);
  const ws = workspaceOfLaunch(store, { agent, run });
  if (ws === undefined || projectManager(store, ws.id)?.manager !== agent) return no("not_the_manager", "only the run's project Manager suggests its order");
  const reason = input.reason.trim().slice(0, MAX_REASON);
  appendEvent(store, RUN_NEXT_EVENT, { sessionId: callerSession, taskId: null }, { by: agent, workspace_id: ws.id, queue_id: input.queue_id, reason }, now.toISOString());
  notifyOwner(store, `${agent} suggests a run to start next`, [`Queued run ${input.queue_id} in ${ws.path}.`, `Why: ${reason}`, "Only you change the queue's order."], now);
  return { ok: true, suggested: input.queue_id };
}

/** The project's Manager answers, newest first (the owner's list). */
export function managerAnswers(store: Store, workspaceId: number, limit = 100): Record<string, unknown>[] {
  return store
    .prepare<[string, number, number], { id: number; at: string; payload_json: string }>(
      "SELECT id, at, payload_json FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.workspace_id') = ? ORDER BY id DESC LIMIT ?",
    )
    .all(ANSWERED_EVENT, workspaceId, limit)
    .map((r) => ({ id: r.id, at: r.at, ...(JSON.parse(r.payload_json) as Record<string, unknown>) }));
}

/**
 * lq5: the Manager's "run next" suggestions for the project, the newest per queued run, newest first: shown beside
 * the run for the owner to accept (a move) or ignore. Only runs still queued (`event_queue.status = 'pending'`) count,
 * and the newest-per-run pick is made before the limit, so old or repeated suggestions never crowd out a live one.
 * Read only; the order is never changed here.
 */
export function managerSuggestions(store: Store, workspaceId: number, limit = 50): Record<string, unknown>[] {
  return store
    .prepare<[string, number, number], { id: number; at: string; payload_json: string }>(
      `SELECT id, at, payload_json FROM events WHERE id IN (
         SELECT MAX(id) FROM events
         WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.workspace_id') = ?
           AND json_extract(payload_json, '$.queue_id') IN (SELECT id FROM event_queue WHERE status = 'pending')
         GROUP BY json_extract(payload_json, '$.queue_id')
       ) ORDER BY id DESC LIMIT ?`,
    )
    .all(RUN_NEXT_EVENT, workspaceId, limit)
    .map((r): Record<string, unknown> => ({ id: r.id, at: r.at, ...(JSON.parse(r.payload_json) as Record<string, unknown>) }));
}

// ---- The tools ----------------------------------------------------------------------------------------------------

const citationShape = z.object({ file: z.string().min(1).max(1024), quote: z.string().min(1).max(MAX_QUOTE) }).strict();
/** A parallel run's lane question, as its Manager wake names it (D64). */
const laneShape = z.object({ parent_run_id: z.string().min(1).max(120), lane: z.string().min(1).max(4), tool_use_id: z.string().min(1).max(120), after: z.string().min(1).max(4).optional() }).strict();

/** The lane answer path's deps from a tool call's context: the store's install record, the session manager's lane env. */
function laneDepsOf(ctx: { readonly store: Store; readonly now: () => Date; readonly sessions: { laneCommandEnv?(id: number): Record<string, string> } }): LaneAnswerPathDeps {
  const sessions = ctx.sessions;
  return {
    installOf: (id) => installOfSession(ctx.store, id),
    ...(sessions.laneCommandEnv === undefined ? {} : { envOf: (id: number) => (sessions.laneCommandEnv as (id: number) => Record<string, string>).call(sessions, id) }),
    now: ctx.now,
  };
}

const result = (r: ManagerResult): unknown => {
  if (r.ok) return r;
  throw new Error(`${r.error}: ${r.message}`);
};

/** The three Manager tools. A charter grants them like any kernel tool; the kernel checks the caller is the project's Manager. */
export const QUESTION_TOOLS: readonly ContributedTool[] = Object.freeze([
  defineTool({
    name: "kernel_run_question_answer",
    job: "answer_run_questions",
    description: "Manager: answer an allowed run question (approval_id, session_id, or a parallel run's lane question) with an option and verbatim citations {file, quote}.",
    shape: {
      approval_id: z.number().int().positive().optional(),
      session_id: z.number().int().positive().optional(),
      lane: laneShape.optional(),
      answer: z.string().min(1).max(RUN_REPLY_MAX),
      note: z.string().max(2000).optional(),
      citations: z.array(citationShape).min(1).max(MAX_CITATIONS),
    },
    handler: async (args, ctx) => {
      const { lane, ...rest } = args;
      if (lane === undefined) return result(answerRunQuestion(ctx.store, ctx.sessionId, rest, readGateCatalog(), ctx.now()));
      if (rest.approval_id !== undefined || rest.session_id !== undefined) return result(no("invalid_input", "name the question by exactly one of approval_id, session_id or lane"));
      return result(await answerLaneQuestion(ctx.store, ctx.sessionId, { ...lane, answer: rest.answer, ...(rest.note === undefined ? {} : { note: rest.note }), citations: rest.citations }, readGateCatalog(), laneDepsOf(ctx)));
    },
  }),
  defineTool({
    name: "kernel_run_question_escalate",
    job: "answer_run_questions",
    description: "Manager: leave a run question to the owner, with why.",
    shape: { approval_id: z.number().int().positive().optional(), session_id: z.number().int().positive().optional(), lane: laneShape.optional(), reason: z.string().min(1).max(MAX_REASON) },
    handler: (args, ctx) => result(escalateRunQuestion(ctx.store, ctx.sessionId, args, ctx.now())),
  }),
  defineTool({
    name: "kernel_run_next_suggest",
    job: "answer_run_questions",
    description: "Manager: suggest a queued run (queue_id) to start next; the owner orders.",
    shape: { queue_id: z.number().int().positive(), reason: z.string().min(1).max(MAX_REASON) },
    handler: (args, ctx) => result(suggestRunNext(ctx.store, ctx.sessionId, args, ctx.now())),
  }),
]);

/**
 * The three tools as a charter's `allowedTools` lists them (`mcp__kernel__<name>`), derived from `QUESTION_TOOLS` so a
 * renamed or added tool can't drift from what the kernel checks a Manager for.
 */
export const MANAGER_ANSWER_TOOLS: readonly string[] = Object.freeze(QUESTION_TOOLS.map((t) => `${KERNEL_TOOL_PREFIX}${t.name}`));

/**
 * The answer tools crew member `agent`'s own settings do not grant, in `MANAGER_ANSWER_TOOLS` order (`[]` when it holds
 * them all; all of them for an unreadable file, which grants nothing). A session's permission check reads the same
 * `allowedTools` (`decideToolUse`), so a missing tool is refused there `tool_not_allowed` whatever the wake asked.
 *
 * Why this exists (live, 2026-12-09, event 99438): the owner's Manager was approved on 2026-12-06 before lq3 added these
 * tools, and a crew member's tools come only from its approved charter (the kernel rewrites no crew file), so its
 * settings never gained them. Every wake asked it to answer or escalate, and every such call was refused.
 */
export function managerGrantMissing(store: Store, agent: string): readonly string[] {
  const read = readAgentSettings(store.dataDir, agent);
  if (!read.ok) return MANAGER_ANSWER_TOOLS;
  const held = new Set(read.settings.policy.allowedTools);
  return MANAGER_ANSWER_TOOLS.filter((tool) => !held.has(tool));
}
