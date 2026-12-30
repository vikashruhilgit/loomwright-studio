// lq3 (D57): the project's LW Manager answers the kinds of a run's question the owner allowed for that project.
//
// Mechanism only (invariant 1): no kind is allowed until the owner saves the project's settings
// (`PUT /loomwright/workspaces/:id/manager/questions`, an owner route the API server refuses to a session); an
// empty list answers nothing. D100: there is no per-run answer cap (it superseded D57's, D64's and D65's cap clauses).
// The kernel never picks an answer. It checks the Manager's:
// - the kind: a Loomwright gate-catalog code the active install marks policy-answerable (`allowed`, or `auto` and not
//   in Loomwright's `_LP_POLICY_EXEMPT`), read from `lane-policy.sh catalog` by exact install path, or Studio's
//   `run_stop_question` for a turn that ended on a question with no held call; human-only is never answerable
//   (Loomwright's own invariant, invariant 4);
// - the card: one single-select question whose offered labels are exactly the catalog row's (Loomwright's `label`
//   trigger rule), answered with one of them. D86: a `(free text)` row names no labels, so any the ask offers match it,
//   and a `<slot>` in a row label (LP-APPROACH's `Keep <chosen>`) matches the text the ask put there; the answer is
//   still one of the question's own options;
// - the source: every quoted span is found verbatim in its file, which lies in the run's checkout under
//   `.supervisor/requirements/` or `.supervisor/jobs/` (the backlog item and the Launch Pad brief) or in the
//   Manager's own memory directory.
// A parallel run's lane question (Loomwright's lane inbox, `../loomwright/lane-view.ts`) passes the same checks, with
// its header as the kind and the parent run as the run, and is answered through the owner's own lane-answer path
// (`answerLane`: `lane-answer`, a held lane's `scope_hold` included, D79), recorded `by` the Manager. D86: a lane
// question with several parts is answered with `answers`, one option per part in order; each part is its own kind,
// checked against its own catalog row, its own options and the earlier answers on its own gate, and all parts go in
// one `lane-answer`.
// An accepted card answer decides the run's held owner-question approval `once`, `decided_by` the Manager, and the
// waiting session gets it inline (28o); a turn-ending question is continued through D47's `continue`. The Manager
// never decides any other approval (an outward or persistent call is never an owner question), and its answer grants
// nothing: the run's next outward call is held for the owner as always. Every answer is an event and an owner
// notification.
//
// D65, auto mode (owner-set per project, off by default): the Manager answers EVERY run question, whatever its header
// (a human-only or policy-exempt catalog code, a coordinator's ad-hoc header, a lane question with none), and escalates
// only a risky one or a diversion (`ground`). The shape checks stay (one single-select question per card, an offered
// option for each part, a catalog code's own labels as D86 reads them); an answer that abandons, deletes, dismisses or waives needs a `reason`, and a waive needs
// `post_merge_validation`, recorded as a tracked follow-up (`tasks`, kind `post_merge_validation`). Citations may then
// come from the run's whole checkout, its lane checkouts, Loomwright's host state under the data dir, and the kernel's
// PR facts (`pr:<repo>#<n>`). Approval cards stay the owner's: only an owner question is ever decided, in either mode.
//
// D92: an option Loomwright's gate catalog marks owner-only (its fifth column: an option that throws away or overwrites a
// lane's work, or decides how two lanes' work is combined, such as AUT-CONFLICT's "Resolve with my note") is never an
// automatic answer, in either mode: it is not applied, the kernel holds the card for the owner (D90's hold, `by:
// "kernel"`), and the escalation is an event and an owner notification (ground `owner_only_option`). Which options are
// marked is the catalog's data; the kernel keeps no list of its own.
//
// D83: an answer acknowledges every earlier Manager answer in the run on the same gate and lane (`prior_answers`:
// same, differs or unrelated); a `differs` answer is not applied but held for the owner (ground `contradicts_prior`).
// See `prior-answers.ts`.
//
// Every text here is untrusted data (question text, model output, ticket text): checked and shown, never run.

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { z } from "zod";
import { agentMemoryDir } from "../agents/memory.js";
import { readAgentSettings } from "../agents/settings.js";
import { helpHoldMinutes } from "../approvals/help-hold.js";
import { OWNER_HOLD, baseQuestionId, cardHold, handedToManager, heldLanesOf, kernelHoldApproval, holdCode, holdText, laneQuestionHold } from "../approvals/hold.js";
import { managerAnsweredBy } from "../approvals/provenance.js";
import { ApprovalError, decideApproval, getApproval } from "../approvals/store.js";
import { KERNEL_TOOL_PREFIX } from "../features/catalogue.js";
import { defineTool } from "../features/contribution.js";
import type { ContributedTool } from "../features/contribution.js";
import { catalogLabel, labelsMatch, offeredLabel, ownerOnlyPick, pickRefusal, policyAnswerable, readGateCatalog } from "../loomwright/gate-catalog.js";
import { FIX_SELECTED_LABEL, MAX_FINDINGS, answerNeeds, checkFindings, findingsNote, joinPicks, picksFindings, pickOptions } from "../loomwright/answer-picks.js";
import type { CatalogRead } from "../loomwright/gate-catalog.js";
import { requestEscalationCard } from "./escalation-card.js";
import { prsAskedOf, settledPrsMessage, settledPrsOf, trackedSettledPrsOf } from "./escalation-prs.js";
import type { PullStateRead, SettledPr } from "./escalation-prs.js";
import type { GitHubClient } from "../integrations/types.js";
import { createResolvingGitHubClient } from "../integrations/github/connector.js";
import { requireReach } from "../integrations/github/tools.js";
import { ownerStepIn } from "./owner-words.js";
import { DISMISS_FLAGGED, DISMISS_HEADER, flaggedFindings, flaggedText, leftUnfixed } from "../loomwright/dismiss-guard.js";
import { OWNER_RULING, asksOwnerRuling } from "../loomwright/owner-ruling.js";
import type { FlaggedFinding } from "../loomwright/dismiss-guard.js";
import { INTRODUCED_FIELD, introducedFactsOf } from "../loomwright/dismiss-introduced.js";
import type { IntroducedFacts } from "../loomwright/dismiss-introduced.js";
import { isBlockCode, recordBlock } from "./question-blocks.js";
import type { BlockTarget } from "./question-blocks.js";
import { ANSWER_HELD, LANE_QUESTION_NOTIFIED_EVENT, MAX_LANE_PARTS, answerLane, heldAnswerText, installOfSession, laneCardsOf, scopeGateOf, scopeWaitOf } from "../loomwright/lane-view.js";
import { SCOPE_HOLD_ID, isLaneName, isToolUseId, laneInbox, lanesRootOf, readHeldAnswer, runScript } from "../loomwright/lanes.js";
import type { LaneQuestionPart, ScriptRun } from "../loomwright/lanes.js";
import type { LaneRunRow } from "../loomwright/lane-watch.js";
import { ownerStopSince, ownerStoppedAsked, ownerStoppedIn, ownerStoppedRefusal } from "../loomwright/lane-owner-stop.js";
import { projectManager } from "../loomwright/project-crew.js";
import { resolvedPath } from "../protected-paths.js";
import { appendEvent } from "../loop/internal.js";
import { enqueueEvent } from "../loop/queue.js";
import type { NotificationAbout } from "../notifications/about.js";
import { MAX_NOTIFICATION_BODY, MAX_NOTIFICATION_TITLE, recordNotification } from "../notifications/record.js";
import { ownerQuestionsOf } from "../sessions/owner-question.js";
import type { OwnerQuestion } from "../sessions/owner-question.js";
import { CONTINUABLE_STATUSES } from "../sessions/types.js";
import type { Store } from "../store/index.js";
import { readActiveRunState } from "./retired-runs.js";
import { isRunId } from "./run-state.js";
import { AUTOMATE_RUN_KEY, RUN_REPLY_MAX, continuationQueued, continuePayloadOf, lastSessionMessage, laterRunSessionOf, runLaunchOf } from "./run-sessions.js";
import type { RunLaunch } from "./run-sessions.js";
import { CONTRADICTS_PRIOR, MAX_PRIOR_ANSWERS, PRIOR_STANCES, checkPriorAcks, lanesNamed, priorAnswers } from "./prior-answers.js";
import type { PriorAck, PriorAnswer, QuestionScope } from "./prior-answers.js";

/** Studio's one kind with no gate code: a run session's turn that ended on a question with no held call. */
export const RUN_STOP_QUESTION = "run_stop_question";

// The catalog reader lives with the kernel's other Loomwright reads (`../loomwright/gate-catalog.ts`); re-exported here.
export { POLICY_EXEMPT_CODES, labelsMatch, offeredLabel, ownerOnlyOption, parseCatalog, policyAnswerable, readGateCatalog } from "../loomwright/gate-catalog.js";
export type { CatalogRead, CatalogRow } from "../loomwright/gate-catalog.js";


/** Bounds on the owner's settings and the Manager's calls. */
export const MAX_ALLOWED_KINDS = 64;
export const MAX_CITATIONS = 5;
export const MIN_QUOTE = 12;
export const MAX_QUOTE = 2000;
export const MAX_CITED_FILE_BYTES = 1_048_576;
export const MAX_REASON = 1000;
/** D65: the shortest reason an abandon, delete, dismiss or waive answer takes, and the post-merge check a waive takes. */
export const MIN_REASON = 12;
export const MAX_VALIDATION = 2000;
/**
 * D65: Loomwright's host state root under the Studio data dir, the session manager's `LOOMWRIGHT_STATE_DIR` (this module
 * may not import the session manager: `kernel/test/feature-seams.test.ts`; a test pins the two equal).
 */
export const LOOMWRIGHT_STATE_ROOT = "loomwright-state";
/** D65: the follow-up task a waive records. */
export const POST_MERGE_TASK_KIND = "post_merge_validation";
/** D65: why the Manager hands a question to the owner (required in auto mode). */
export const ESCALATION_GROUNDS = ["risky", "diversion", "cannot_answer", "explain_approval"] as const;
export type EscalationGround = (typeof ESCALATION_GROUNDS)[number];
/** D65: the kind a lane question with no header answers as, in auto mode. */
export const LANE_NO_HEADER = "lane_question";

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
  readonly set_at: string;
  /** D65: the owner's auto mode (off unless the owner switched it on). */
  readonly auto_mode: boolean;
}

/** The project's saved settings, or `undefined` when the owner saved none. */
export function questionSettings(store: Store, workspaceId: number): QuestionSettings | undefined {
  const row = store
    .prepare<[number], { workspace_id: number; allowed_kinds: string; set_at: string; auto_mode: number }>(
      "SELECT workspace_id, allowed_kinds, set_at, auto_mode FROM project_question_settings WHERE workspace_id = ?",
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
  return { workspace_id: row.workspace_id, allowed_kinds: allowed, set_at: row.set_at, auto_mode: row.auto_mode === 1 };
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

/** What the owner's settings route shows: the saved kinds with their state now, auto mode, and what may be chosen. */
export function settingsView(store: Store, workspaceId: number, catalog: CatalogRead): Record<string, unknown> {
  const s = questionSettings(store, workspaceId);
  const managerOf = projectManager(store, workspaceId)?.manager;
  const selectable = [RUN_STOP_QUESTION, ...(catalog.ok ? catalog.rows.filter(policyAnswerable).map((r) => r.code) : [])];
  return {
    workspace_id: workspaceId,
    allowed_kinds: (s?.allowed_kinds ?? []).map((kind) => ({ kind, state: kindState(kind, catalog) })),
    set_at: s?.set_at ?? null,
    // D65: auto mode answers every run question (human-only codes included) and escalates only a risky one or a diversion.
    auto_mode: s?.auto_mode ?? false,
    // Only an empty allowed list answers nothing (and only while auto mode is off); D100: no answer cap per run.
    answers_nothing: s === undefined || (!s.auto_mode && s.allowed_kinds.length === 0),
    // The answer tools the project's Manager's own charter does not grant (`[]` with none missing or no Manager): while
    // any is missing the permission check refuses the call, so the Manager is never woken (`managerCanAct`).
    // D206: how long the Manager waits after "Help me decide" brings its help.
    help_hold_minutes: helpHoldMinutes(store, workspaceId),
    manager_grant_missing: managerOf === undefined ? [] : managerGrantMissing(store, managerOf),
    selectable,
    catalog: catalog.ok ? { version: catalog.version, codes: catalog.rows.map((r) => ({ code: r.code, policy: r.policy, labels: r.labels.map(catalogLabel), purpose: r.purpose })) } : { error: catalog.reason },
  };
}

export type SettingsWrite = { readonly ok: true } | { readonly ok: false; readonly error: string; readonly message: string };

/**
 * The owner's write of a project's settings, `{allowed_kinds, auto_mode?}` (`auto_mode` absent keeps the saved value,
 * off for a new row: D65). D100: there is no per-run answer cap; an older app's `answer_cap: null` (its "no limit") is
 * taken and ignored, and a number is refused, so no save can bring a cap back. Refused, writing nothing: `invalid_input`;
 * `human_only_code` / `policy_exempt_code` for a code Loomwright never lets a policy answer; `unknown_kind` for a code
 * the active catalog lacks; `catalog_unreadable` when a code is given and the catalog can't be read.
 */
export function setQuestionSettings(store: Store, workspaceId: number, body: unknown, catalog: CatalogRead, at: Date): SettingsWrite {
  const bad = (message: string): SettingsWrite => ({ ok: false, error: "invalid_input", message });
  if (typeof body !== "object" || body === null || Array.isArray(body)) return bad("the body is {allowed_kinds, auto_mode?}");
  const keys = Object.keys(body).filter((k) => k !== "auto_mode" && k !== "answer_cap");
  if (keys.length !== 1 || keys[0] !== "allowed_kinds") return bad("the body is exactly {allowed_kinds} and an optional auto_mode");
  const { allowed_kinds: kinds, auto_mode: autoRaw } = body as { allowed_kinds: unknown; auto_mode?: unknown };
  if ("answer_cap" in body && (body as { answer_cap?: unknown }).answer_cap !== null) return bad("Studio has no per-run answer cap (D100): leave answer_cap out (null is taken as no limit)");
  if (autoRaw !== undefined && typeof autoRaw !== "boolean") return bad("auto_mode is true or false");
  const auto = autoRaw ?? questionSettings(store, workspaceId)?.auto_mode ?? false;
  if (!Array.isArray(kinds) || kinds.length > MAX_ALLOWED_KINDS || kinds.some((k) => typeof k !== "string" || k === "")) return bad(`allowed_kinds is a list of at most ${MAX_ALLOWED_KINDS} kinds`);
  if (new Set(kinds).size !== kinds.length) return bad("allowed_kinds names a kind twice");
  for (const kind of kinds as string[]) {
    const state = kindState(kind, catalog);
    if (state === "human_only") return { ok: false, error: "human_only_code", message: `${kind} is human-only in Loomwright's catalog: only the owner answers it` };
    if (state === "policy_exempt") return { ok: false, error: "policy_exempt_code", message: `Loomwright never lets a policy answer ${kind}` };
    if (state === "unknown") return { ok: false, error: "unknown_kind", message: `${kind} is not a gate code in the active Loomwright catalog, nor ${RUN_STOP_QUESTION}` };
    if (state === "catalog_unreadable") return { ok: false, error: "catalog_unreadable", message: `Loomwright's gate catalog can't be read (${catalog.ok ? "" : catalog.reason})` };
  }
  store
    .prepare(
      `INSERT INTO project_question_settings (workspace_id, allowed_kinds, set_at, auto_mode) VALUES (?, ?, ?, ?)
       ON CONFLICT (workspace_id) DO UPDATE SET allowed_kinds = excluded.allowed_kinds, set_at = excluded.set_at, auto_mode = excluded.auto_mode`,
    )
    .run(workspaceId, JSON.stringify(kinds), at.toISOString(), auto ? 1 : 0);
  appendEvent(store, "question_settings_set", { sessionId: null, taskId: null }, { workspace_id: workspaceId, allowed_kinds: kinds, auto_mode: auto }, at.toISOString());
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
 * D140: how long a run session's question card the Manager answers in auto mode waits before it notifies the owner.
 * Live (studio.db, to 2026-12-17), the Manager decided each of the 19 coordinator cards it answered 15 to 84 seconds after
 * it was held (median 28 s, 90th percentile 43 s), and the owner answered theirs about an hour after on average: two
 * minutes covers every live Manager answer, and delays a card the Manager doesn't answer by less than the owner's own
 * reaction time.
 */
export const QUESTION_NOTICE_DEFER_MS = 120_000;

/**
 * D140: whether session `sessionId`'s question cards are the project Manager's to answer in auto mode now: the session
 * is a run of a saved Loomwright project whose Manager has auto mode on (D65) and holds every answer tool (a Manager
 * missing one is never woken, `managerGrantMissing`). The question hold defers such a card's notification
 * (`QUESTION_NOTICE_DEFER_MS`). Reads only; never throws (a failed read is `false`: the card notifies at once).
 */
export function managerAnswersInAutoMode(store: Store, sessionId: number): boolean {
  try {
    const ctx = runContextOf(store, sessionId);
    if ("error" in ctx) return false;
    return questionSettings(store, ctx.workspaceId)?.auto_mode === true && managerGrantMissing(store, ctx.manager).length === 0;
  } catch {
    return false;
  }
}

/**
 * The run in `checkout` a question belongs to: the one run file reading `running` (single drain: at most one), else
 * the one `paused`, else `undefined` (several paused, or none: the answer can't be recorded against a run, so the Manager escalates).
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
 * D65: the wider roots auto mode cites from: the run's whole checkout, its lane checkouts (`<checkout>-lanes/<run>`),
 * and Loomwright's host state dirs under the Studio data dir. The Manager's memory is always a root.
 */
export function autoCitationRoots(store: Store, checkout: string, runId: string): string[] {
  return [checkout, lanesRootOf(checkout, runId), join(store.dataDir, LOOMWRIGHT_STATE_ROOT)];
}

/** D65: a run's lane checkouts root (`<checkout>-lanes/<run>`), for the Manager's wake text. */
export function lanesRootFor(checkout: string, runId: string): string {
  return lanesRootOf(checkout, runId);
}

/** D65: a PR fact's citation name, `pr:<owner>/<repo>#<n>`. */
const PR_FACT = /^pr:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([1-9][0-9]{0,9})$/;

/** D65: the kernel's facts about a tracked PR, one `field: value` line each, as a PR citation is quoted from. */
export function prFactsText(row: Readonly<Record<string, unknown>>): string {
  const fields = ["repo", "number", "state", "head_sha", "ci_state", "approvals", "required", "owner_kind", "ticket_ref", "run_file", "item_id", "merged_by_gate", "updated"];
  return fields.map((f) => `${f}: ${row[f] === null || row[f] === undefined ? "" : String(row[f])}`).join("\n");
}

/** The PR facts a `pr:` citation names, or why not (D65: only the project's own repo, only a PR the kernel tracks). */
function prFactsOf(store: Store, name: string, repo: string | null): string | { readonly problem: string } {
  const m = PR_FACT.exec(name);
  if (m === null) return { problem: `${name} is not a PR fact name (pr:<owner>/<repo>#<number>)` };
  if (repo === null || m[1]?.toLowerCase() !== repo.toLowerCase()) return { problem: `${name} is not a PR of this project's repo` };
  const row = store.prepare<[string, number], Record<string, unknown>>("SELECT * FROM pr_tracks WHERE repo = ? COLLATE NOCASE AND number = ?").get(m[1] as string, Number(m[2]));
  if (row === undefined) return { problem: `the kernel holds no facts about ${name}` };
  return prFactsText(row);
}

/** D65: what auto mode adds to a citation check: the wider roots, and the project's repo for `pr:` facts. */
export interface WiderEvidence {
  readonly roots: readonly string[];
  readonly repo: string | null;
}

/**
 * Why `citations` are refused, or `undefined`: each file resolves (symlinks followed) inside a root, and holds its quote
 * verbatim. `extraRoots`: a lane's own `.supervisor/requirements/` and `.supervisor/jobs/` for a lane question (D64).
 * `wider` (D65, auto mode only): more roots, and `pr:<repo>#<n>` facts quoted from the kernel's `pr_tracks` row.
 */
export function citationProblem(store: Store, citations: readonly Citation[], checkout: string, manager: string, extraRoots: readonly string[] = [], wider?: WiderEvidence): string | undefined {
  if (citations.length === 0) return "an answer needs at least one citation; with nothing to cite, escalate";
  const roots = citationRoots(store, checkout, manager, [...extraRoots, ...(wider?.roots ?? [])]);
  for (const c of citations) {
    if (c.quote.trim().length < MIN_QUOTE) return `a quote is at least ${MIN_QUOTE} characters`;
    if (wider !== undefined && c.file.startsWith("pr:")) {
      const facts = prFactsOf(store, c.file, wider.repo);
      if (typeof facts !== "string") return facts.problem;
      if (!facts.includes(c.quote)) return `the quote is not found verbatim in the kernel's facts about ${c.file}`;
      continue;
    }
    let real: string;
    try {
      real = realpathSync(isAbsolute(c.file) ? c.file : join(checkout, c.file));
    } catch {
      return `${c.file} does not exist`;
    }
    if (!roots.some((r) => real === r || real.startsWith(r + sep))) {
      return wider === undefined
        ? `${c.file} is not the run's backlog item or brief (under .supervisor/requirements/ or .supervisor/jobs/) or the Manager's memory`
        : `${c.file} is not in the run's checkout, its lane checkouts, Loomwright's state under the Studio data dir, or the Manager's memory`;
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

/** Whether a `continue` of `sessionId` is queued and not yet handled (moved to `./run-sessions.ts` for D96's card). */
export { continuationQueued };

/**
 * Whether the project's settings let its Manager answer `kind` now: settings saved with a
 * non-empty allowed list naming `kind`, and `kind` still policy-answerable in the active catalog. `undefined` = yes.
 * A catalog given as a function is read only when the settings leave it to decide.
 */
export function kindRefusal(settings: QuestionSettings | undefined, kind: string, catalog: CatalogRead | (() => CatalogRead)): ManagerResult | undefined {
  // D65: auto mode answers every kind, human-only and policy-exempt codes and ad-hoc headers included.
  if (settings?.auto_mode === true) return undefined;
  if (settings === undefined || settings.allowed_kinds.length === 0) return no("answers_nothing", "the owner has not allowed any kind for this project");
  if (!settings.allowed_kinds.includes(kind)) return no("kind_not_allowed", `the owner has not allowed ${kind} for this project`);
  const state = kindState(kind, typeof catalog === "function" ? catalog() : catalog);
  if (state !== "selectable") return no(state === "human_only" ? "human_only_code" : state, `${kind} reads ${state} in the active Loomwright catalog`);
  return undefined;
}

/**
 * Lane answers in flight (D64, PR #401 review): a lane answer awaits Loomwright before its `run_question_answered`
 * event, so each call claims its question first and a second answer to the same question in flight is refused.
 * In-process only: the kernel is one process, and a restart leaves no answer in flight. (D100 removed the per-run cap,
 * and with it the per-run slots its count needed.)
 */
const inFlight = new WeakMap<Store, Set<string>>();
function inFlightOf(store: Store): Set<string> {
  let f = inFlight.get(store);
  if (f === undefined) {
    f = new Set();
    inFlight.set(store, f);
  }
  return f;
}

/** The checks every answer shares: the caller is the run's Manager, the kind is allowed, and the run is known (D100: no cap). */
function gate(store: Store, ctx: RunContext, agent: string, kind: string, catalog: CatalogRead): { runId: string; settings: QuestionSettings } | ManagerResult {
  if (agent !== ctx.manager) return no("not_the_manager", `only the project's Manager (${ctx.manager}) answers its runs' questions`);
  const s = questionSettings(store, ctx.workspaceId);
  const refused = kindRefusal(s, kind, catalog);
  if (refused !== undefined || s === undefined) return refused ?? no("answers_nothing", "no settings");
  const runId = activeRunId(store, ctx.checkout);
  if (runId === undefined) return no("run_unknown", "which run the question belongs to can't be read, so the answer can't be recorded against it");
  return { runId, settings: s };
}

function notifyOwner(store: Store, title: string, lines: readonly string[], about: NotificationAbout, at: Date): void {
  recordNotification(store, { source: QUESTION_NOTIFICATION_SOURCE, about, title: title.slice(0, MAX_NOTIFICATION_TITLE), body: lines.join("\n").slice(0, MAX_NOTIFICATION_BODY) }, at);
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

/** D152: one answer value: a label, or for a multi-select question several (a list, or one text joined with commas). */
export type Pick = string | readonly string[];

export interface AnswerInput {
  readonly approval_id?: number;
  readonly session_id?: number;
  /** One option for a one-question card, or a stop question's reply. D152: several (a list, or comma-joined) for a multi-select lane question. */
  readonly answer?: Pick;
  /** D89: a card's answers, one of each question's own options in card order (any card; required for several questions). */
  readonly answers?: readonly Pick[];
  /** D152: the draft numbers an AUT-DISMISS "Fix selected on this PR" answer fixes; Loomwright gets them as the note. */
  readonly findings?: readonly number[];
  readonly note?: string;
  readonly citations: readonly Citation[];
  /** D65: why, required (auto mode) for an answer that abandons, deletes, dismisses or waives. */
  readonly reason?: string;
  /** D65: what to validate after the merge, required (auto mode) for a waive; recorded as a tracked follow-up. */
  readonly post_merge_validation?: string;
  /** D83: one acknowledgement per earlier answer in the run on the same gate and lane (the wake lists them). */
  readonly prior_answers?: readonly PriorAck[];
}

/**
 * The note Loomwright gets with an answer: the Manager's note, else its reason, else none. AUT-WAIVE's question says its
 * answer note "is recorded verbatim as the waiver words". Observed live (automate-2026-12-09-005520, lane L6, 2026-12-11):
 * two noteless waives were saved with `"note": None` at 06:10:31Z and 06:11:34Z, and the lane parked escalated
 * `validation_unrun` at 06:11:50Z (docs/OPEN_QUESTIONS.md, the lane-answer note entry).
 */
function noteFor(input: { readonly note?: string; readonly reason?: string }): string | undefined {
  return [input.note, input.reason].map((t) => t?.trim() ?? "").find((t) => t !== "");
}

interface AnswerExtras {
  readonly reason?: string;
  readonly validation?: string;
}

/** D65 (auto mode): the reason and post-merge validation `text` needs, or the refusal. Outside auto mode none is checked. */
function extrasOf(auto: boolean, text: string, input: { readonly reason?: string; readonly post_merge_validation?: string }): AnswerExtras | ManagerResult {
  const reason = input.reason?.trim() ?? "";
  const validation = input.post_merge_validation?.trim() ?? "";
  if (!auto) return reason === "" ? {} : { reason: reason.slice(0, MAX_REASON) };
  const needs = answerNeeds(text);
  if (needs.reason && reason.length < MIN_REASON) return no("reason_required", `an answer that abandons, deletes, dismisses or waives needs a reason of at least ${MIN_REASON} characters`);
  if (needs.validation && validation.length < MIN_REASON) {
    return no("post_merge_validation_required", "waive is for validation: validate before the merge when you can; waive only what can be checked only after the merge, and say what to check (post_merge_validation)");
  }
  return { ...(reason === "" ? {} : { reason: reason.slice(0, MAX_REASON) }), ...(needs.validation ? { validation: validation.slice(0, MAX_VALIDATION) } : {}) };
}

/**
 * D65: a waive's post-merge validation as a tracked follow-up: one `tasks` row of kind `post_merge_validation`, assigned
 * to the Manager, linked to the run and the question (one per question: its `dedupe_key`), and a `task_created` event.
 */
export function recordPostMergeFollowUp(
  store: Store,
  f: { readonly agent: string; readonly callerSession: number; readonly workspaceId: number; readonly runId: string; readonly ref: string; readonly question: string; readonly answer: string; readonly validation: string; readonly reason?: string },
  at: string,
): number {
  const key = `post-merge:${f.workspaceId}:${f.runId}:${f.ref}`;
  const existing = store.prepare<[string, string], number>("SELECT id FROM tasks WHERE kind = ? AND dedupe_key = ?").pluck().get(POST_MERGE_TASK_KIND, key);
  if (existing !== undefined) return existing;
  const title = `Validate after merge (run ${f.runId}): ${f.validation}`.slice(0, 300);
  const links = {
    workspace_id: f.workspaceId, run_id: f.runId, question_ref: f.ref, question: f.question.slice(0, 1000), answer: f.answer, validation: f.validation,
    ...(f.reason === undefined ? {} : { reason: f.reason }), on_failure: "a failed check becomes a fix item for the owner",
  };
  const id = Number(
    store
      .prepare("INSERT INTO tasks (title, kind, state, assignee_agent, links_json, dedupe_key, created_at, updated_at) VALUES (?, ?, 'after_merge', ?, ?, ?, ?, ?)")
      .run(title, POST_MERGE_TASK_KIND, f.agent, JSON.stringify(links), key, at, at).lastInsertRowid,
  );
  appendEvent(store, "task_created", { sessionId: f.callerSession, taskId: id }, { title, state: "after_merge", kind: POST_MERGE_TASK_KIND }, at);
  return id;
}

/** The open post-merge follow-ups of run `runId` (D65), oldest first. */
export function openPostMergeFollowUps(store: Store, workspaceId: number, runId: string): { readonly id: number; readonly validation: string }[] {
  return store
    .prepare<[string, number, string], { id: number; links_json: string }>(
      `SELECT id, links_json FROM tasks WHERE kind = ? AND state = 'after_merge' AND json_valid(links_json)
         AND json_extract(links_json, '$.workspace_id') = ? AND json_extract(links_json, '$.run_id') = ? ORDER BY id`,
    )
    .all(POST_MERGE_TASK_KIND, workspaceId, runId)
    .map((r) => ({ id: r.id, validation: String((JSON.parse(r.links_json) as { validation?: unknown }).validation ?? "") }));
}

/** The answer record's and notification's D65 parts. */
function extrasRecord(auto: boolean, extras: AnswerExtras, task: number | undefined): Record<string, unknown> {
  return { mode: auto ? "auto" : "allowed", ...(extras.reason === undefined ? {} : { reason: extras.reason }), ...(extras.validation === undefined ? {} : { post_merge_validation: extras.validation }), ...(task === undefined ? {} : { follow_up_task: task }) };
}
function extrasLines(extras: AnswerExtras, task: number | undefined): string[] {
  return [...(extras.reason === undefined ? [] : [`Why: ${extras.reason}`]), ...(extras.validation === undefined ? [] : [`Validate after the merge: ${extras.validation} (follow-up task ${task ?? "?"})`])];
}

/** The project's repo (for D65's `pr:` facts). */
function repoOf(store: Store, workspaceId: number): string | null {
  return store.prepare<[number], string | null>("SELECT repo FROM saved_workspaces WHERE id = ?").pluck().get(workspaceId) ?? null;
}

/** D83: where a held contradiction's question is: the card, the stopped session, or the lane question. */
type HeldRef = { readonly approval_id: number } | { readonly session: number } | { readonly lane: string; readonly tool_use_id: string };

/**
 * D83: the priors of a question of `scope` in run `runId` checked against the Manager's acknowledgements: the
 * acknowledgements to record, or the refusal, or (`held`) an answer that differs from a prior, recorded as an escalation
 * the owner answers (ground `contradicts_prior`) and never applied.
 */
function priorGate(
  store: Store,
  f: {
    readonly agent: string; readonly sessionId: number; readonly workspaceId: number; readonly runId: string; readonly scope: QuestionScope; readonly answer: string; readonly acks: readonly PriorAck[] | undefined; readonly ref: HeldRef; readonly where: string;
    /** S10: a lane question's parts, each checked against the priors on its own gate (absent: the one `scope.kind` and `answer`). D89: a card's questions, each on its own lanes too. */
    readonly parts?: readonly { readonly kind: string; readonly answer: string; readonly lanes?: readonly string[] }[];
  },
  now: Date,
): { readonly acks: readonly PriorAck[] } | ManagerResult {
  const acks = new Map<number, PriorAck>();
  const differs = new Map<number, PriorAnswer>();
  const conflicts: Conflict[] = [];
  for (const [i, part] of (f.parts ?? [{ kind: f.scope.kind, answer: f.answer }]).entries()) {
    const priors = priorAnswers(store, f.workspaceId, f.runId, { kind: part.kind, lanes: part.lanes ?? f.scope.lanes });
    const checked = checkPriorAcks(priors, f.acks, { kind: part.kind, answer: part.answer });
    if (!checked.ok) return no(checked.error, checked.message);
    for (const a of checked.acks) if (!acks.has(a.id)) acks.set(a.id, a);
    for (const p of checked.differs) differs.set(p.id, p);
    if (checked.differs.length > 0) conflicts.push({ part: i + 1, kind: part.kind, answer: part.answer, prior_answers: checked.differs.map((p) => p.id) });
  }
  if (differs.size === 0) return { acks: [...acks.values()] };
  return holdContradiction(store, { ...f, several: f.parts !== undefined }, conflicts, [...differs.values()], [...acks.values()], now);
}

/** D83 (PR #468 review): one part (a lane question's part, a card's question) whose answer differs from its own earlier answers. */
interface Conflict {
  /** 1-based, in Loomwright's part order or the card's question order. */
  readonly part: number;
  readonly kind: string;
  readonly answer: string;
  readonly prior_answers: readonly number[];
}

function holdContradiction(
  store: Store,
  f: { readonly agent: string; readonly sessionId: number; readonly workspaceId: number; readonly runId: string; readonly scope: QuestionScope; readonly answer: string; readonly ref: HeldRef; readonly where: string; readonly several: boolean },
  conflicts: readonly Conflict[],
  differs: readonly PriorAnswer[],
  acks: readonly PriorAck[],
  now: Date,
): ManagerResult {
  const why = acks.filter((a) => a.stance === "differs").map((a) => a.why ?? "").join(" ").slice(0, MAX_REASON);
  const ids = differs.map((p) => p.id);
  // With several parts, name the parts that differ (their own gates and answers), not part 1's gate and the whole set.
  const kind = f.several ? [...new Set(conflicts.map((c) => c.kind))].join(" + ") : f.scope.kind;
  const proposed = f.several ? conflicts.map((c) => c.answer).join(" / ") : f.answer;
  const reason = `It would answer "${proposed.slice(0, 300)}"${f.several ? ` (part${conflicts.length === 1 ? "" : "s"} ${conflicts.map((c) => c.part).join(", ")})` : ""}, which differs from earlier answer${ids.length === 1 ? "" : "s"} ${ids.join(", ")} in this run. ${why}`.slice(0, MAX_REASON);
  appendEvent(
    store,
    ESCALATED_EVENT,
    { sessionId: f.sessionId, taskId: null },
    {
      by: f.agent, workspace_id: f.workspaceId, run_id: f.runId, ...f.ref, kind, reason, ground: CONTRADICTS_PRIOR, proposed_answer: proposed,
      ...(f.several ? { conflicting_parts: conflicts, proposed_set: f.answer } : {}), prior_answers: acks,
    },
    now.toISOString(),
  );
  const proposedLines = f.several ? [...conflicts.map((c) => `Proposed now, part ${c.part} (${c.kind}): ${c.answer.slice(0, 500)}`), `The whole answer, not applied: ${f.answer.slice(0, 500)}`] : [`Proposed now: ${f.answer.slice(0, 500)}`];
  notifyOwner(
    store,
    `${f.agent} left a run's question for you (it contradicts an earlier answer)`,
    [`Run ${f.runId}: ${f.where}`, ...proposedLines, ...differs.map((p) => `Earlier (answer ${p.id}, ${p.at}, ${p.by}${f.several ? `, ${p.kind}` : ""}): ${p.answer.slice(0, 500)}`), `Why it differs: ${why}`],
    { project: f.workspaceId, run: f.runId, ...("approval_id" in f.ref ? { card: f.ref.approval_id } : "lane" in f.ref ? { lane: f.ref.lane } : {}) },
    now,
  );
  return { ok: true, applied: false, held: CONTRADICTS_PRIOR, escalated: true, prior_answers: ids, message: "not applied: it differs from an earlier answer in this run, so the owner decides; the question stays open for the owner" };
}

const priorRecord = (acks: readonly PriorAck[]): Record<string, unknown> => (acks.length === 0 ? {} : { prior_answers: acks });

/** D92: the ground (and held reason) of an answer the catalog marks owner-only. */
export const OWNER_ONLY_OPTION = "owner_only_option";

/** D92: the pending lane question card of lane question (`laneRun`, `lane`, `toolUseId`), if the kernel holds one. */
function pendingLaneCard(store: Store, laneRun: number, lane: string, toolUseId: string): number | undefined {
  const id = baseQuestionId(toolUseId);
  const pending = new Set(store.prepare<[], number>("SELECT id FROM approvals WHERE status = 'pending'").pluck().all());
  return laneCardsOf(store).find((c) => pending.has(c.approval_id) && c.lane_run === laneRun && c.lane === lane && baseQuestionId(c.tool_use_id) === id)?.approval_id;
}

/**
 * D92: the Manager picked an option the catalog marks owner-only. Nothing is applied: the kernel holds the question's
 * card (when there is one) for the owner, and records the escalation (ground `owner_only_option`, with the proposed
 * answer, note and reason) and an owner notification. The held card then refuses every automatic answer (D90).
 */
function holdOwnerOnly(
  store: Store,
  f: {
    readonly agent: string; readonly sessionId: number; readonly workspaceId: number; readonly runId: string; readonly kind: string; readonly option: string; readonly card: number | undefined;
    readonly ref: HeldRef; readonly lane?: string; readonly question: string; readonly input: { readonly note?: string; readonly reason?: string };
  },
  now: Date,
  rule: HoldRule = ownerOnlyRule(f.option),
): ManagerResult {
  if (f.card !== undefined) {
    try {
      kernelHoldApproval(store, { id: f.card, rule: rule.ground, kind: f.kind, option: f.option, proposed_by: f.agent, ...(f.lane === undefined ? {} : { lane: f.lane }) }, now);
    } catch (err) {
      if (err instanceof ApprovalError) return no(err.code, err.message);
      throw err;
    }
  }
  const note = f.input.note?.trim() ?? "";
  const reason = f.input.reason?.trim() ?? "";
  appendEvent(
    store,
    ESCALATED_EVENT,
    { sessionId: f.sessionId, taskId: null },
    {
      by: f.agent, workspace_id: f.workspaceId, run_id: f.runId, ...f.ref, kind: f.kind, ground: rule.ground, proposed_answer: f.option,
      ...(note === "" ? {} : { proposed_note: note.slice(0, MAX_REASON) }), ...(reason === "" ? {} : { reason: reason.slice(0, MAX_REASON) }), ...(f.card === undefined ? {} : { held_card: f.card }),
      ...(rule.record ?? {}),
    },
    now.toISOString(),
  );
  notifyOwner(
    store,
    `${f.agent} left ${f.kind} for you (${rule.title})`,
    [
      `Run ${f.runId}${f.lane === undefined ? "" : `, lane ${f.lane}`}: ${f.question.slice(0, 500)}`,
      `Proposed: ${f.option}`,
      ...(note === "" ? [] : [`Its note: ${note.slice(0, 500)}`]),
      ...(reason === "" ? [] : [`Why: ${reason.slice(0, 500)}`]),
      `${rule.line}${f.card === undefined ? "" : ` Card ${f.card} is held for you.`}`,
    ],
    { card: f.card, project: f.workspaceId, run: f.runId, lane: f.lane },
    now,
  );
  return {
    ok: true, applied: false, held: rule.ground, escalated: true, ...(f.card === undefined ? {} : { approval_id: f.card }),
    message: `not applied: ${rule.because}; ${f.card === undefined ? "the question stays open for the owner" : `card ${f.card} is held for the owner`}`,
  };
}

/** Why the kernel holds a Manager's pick for the owner: D92's owner-only option, D105's flagged dismissed finding or D224's ruling. */
interface HoldRule {
  readonly ground: string;
  /** The notification title's reason, in brackets. */
  readonly title: string;
  /** The notification's last line. */
  readonly line: string;
  /** The tool result's reason. */
  readonly because: string;
  /** Extra fields of the escalation event. */
  readonly record?: Record<string, unknown>;
}

function ownerOnlyRule(option: string): HoldRule {
  return {
    ground: OWNER_ONLY_OPTION,
    title: "an option only you choose",
    line: `Loomwright marks "${option}" owner-only: it can throw away or overwrite a lane's work, or decide how two lanes' work is combined, so no automatic answer picks it.`,
    because: `Loomwright marks "${option}" owner-only, so only the owner picks it`,
  };
}

/** D105: the hold rule for an AUT-DISMISS answer that leaves `left` (flagged findings) unfixed. */
function flaggedDismissRule(option: string, left: readonly FlaggedFinding[]): HoldRule {
  const which = left.map(flaggedText).join(", ");
  return {
    ground: DISMISS_FLAGGED,
    title: "a finding it may not leave unfixed",
    line: `"${option}" would leave ${which} unfixed. A finding Loomwright marks for your ruling, or one this PR's own commits introduced, is fixed or decided by you, never followed up automatically.`,
    because: `"${option}" would leave ${which} unfixed, so the owner decides`,
    record: { flagged_findings: left },
  };
}

/** D224: the hold rule for any answer to a question that asks for the owner's ruling. */
const RULING_RULE: HoldRule = {
  ground: OWNER_RULING,
  title: "it asks for your ruling",
  line: "Part of this question asks for your ruling, so the whole question is yours: it takes one answer.",
  because: "part of this question asks for the owner's ruling, so the owner answers all of it",
};

/** D152: the refusal text for a pick `pickOptions` refused. Pure. */
function picksRefusal(e: "not_an_option" | "ambiguous_option" | "one_option" | "repeated_option", which: string, options: readonly string[], multiSelect: boolean): string {
  if (e === "one_option") return `single-select: pick one of ${which} options, given as a text, not a list`;
  if (e === "repeated_option") return "the answer names an option twice";
  const base = pickRefusal(e, which, options);
  return multiSelect ? `${base}. This question takes several: give them as a list (answer: ["A", "B"]) or joined with commas` : base;
}

/** D152: what an answer's AUT-DISMISS Fix selected came to: the part it is (`index`, -1 for none) and the note Loomwright gets. */
interface FixSelected {
  readonly index: number;
  readonly findings?: readonly number[];
  readonly note?: string;
}

/**
 * D152: the Fix selected among `parts` (`labels[i]` answers part i): its draft numbers (`input.findings`, else a note
 * of numbers alone, Loomwright's own form) checked against the question, and the note they make; findings with no Fix
 * selected, or a Fix selected with none, are refused. Pure.
 */
function fixSelectedOf(parts: readonly { readonly kind: string; readonly question: string }[], labels: readonly string[], input: { readonly findings?: readonly number[]; readonly note?: string }): FixSelected | ManagerResult {
  const index = parts.findIndex((p, i) => picksFindings(p.kind, labels[i] as string));
  // One note goes with an answer (a lane-answer carries one), so only one part can name its drafts in it.
  if (parts.filter((p, i) => picksFindings(p.kind, labels[i] as string)).length > 1) {
    return no("invalid_input", `only one part of an answer can be "${FIX_SELECTED_LABEL}": its draft numbers are the answer's one note. Escalate with your recommendation`);
  }
  if (index < 0) return input.findings === undefined ? { index } : no("invalid_input", `findings go only with "${FIX_SELECTED_LABEL}" on an AUT-DISMISS question`);
  const checked = checkFindings((parts[index] as { question: string }).question, input.findings, input.note);
  if ("error" in checked) return no(checked.error, checked.message);
  return { index, findings: checked.findings, note: findingsNote(checked.findings) };
}

/** D152: the record fields of a Fix selected answer: its findings, and the Manager's note when Loomwright got only the numbers. Pure. */
function fixRecord(fix: FixSelected, input: { readonly note?: string; readonly reason?: string }): Record<string, unknown> {
  if (fix.findings === undefined) return {};
  const own = noteFor(input);
  return { findings: fix.findings, ...(own !== undefined && own !== fix.note ? { note_not_sent: own } : {}) };
}

/** D152: what the Manager is told of a Fix selected answer: the numbers Loomwright got, and that its own note stayed in Studio's record. Pure. */
function fixResult(fix: FixSelected, input: { readonly note?: string; readonly reason?: string }): Record<string, unknown> {
  if (fix.findings === undefined) return {};
  const own = noteFor(input);
  return { findings: fix.findings, ...(own !== undefined && own !== fix.note ? { note_not_sent: `Fix selected sends Loomwright the draft numbers (${fix.note ?? ""}) as its note; your note is in Studio's record` } : {}) };
}

/**
 * D105: the flagged findings an AUT-DISMISS pick leaves unfixed, for each part (`parts[i]`, `labels[i]`) whose kind is
 * AUT-DISMISS; `introduced` is the kernel's recorded fact for the question. The first part that leaves any, or
 * `undefined`.
 */
export function dismissLeftUnfixed(
  parts: readonly { readonly kind: string; readonly question: string }[],
  labels: readonly string[],
  note: string | undefined,
  introduced: IntroducedFacts | undefined,
): { readonly index: number; readonly left: FlaggedFinding[] } | undefined {
  for (const [i, p] of parts.entries()) {
    if (p.kind !== DISMISS_HEADER) continue;
    const flagged = flaggedFindings(p.question, introduced?.part === i ? introduced : undefined);
    const left = leftUnfixed(offeredLabel(labels[i] as string), note, flagged);
    if (left.length > 0) return { index: i, left };
  }
  return undefined;
}

/** D105: the "introduced by this PR" fact the kernel recorded on card `approvalId`'s payload, if any. */
export function cardIntroduced(store: Store, approvalId: number): IntroducedFacts | undefined {
  const raw = store.prepare<[number], string>("SELECT payload_json FROM approvals WHERE id = ?").pluck().get(approvalId);
  if (raw === undefined) return undefined;
  try {
    return introducedFactsOf((JSON.parse(raw) as Record<string, unknown>)[INTRODUCED_FIELD]);
  } catch {
    return undefined;
  }
}

/** D105: the fact the kernel recorded with lane question (`laneRun`, `lane`, `toolUseId`)'s newest notice, if any. */
function laneIntroduced(store: Store, laneRun: number, lane: string, toolUseId: string): IntroducedFacts | undefined {
  const raw = store
    .prepare<[string, number, string, string], string | null>(
      `SELECT json_extract(payload_json, '$.${INTRODUCED_FIELD}') FROM events WHERE kind = ? AND json_valid(payload_json)
         AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ?
         AND json_extract(payload_json, '$.${INTRODUCED_FIELD}') IS NOT NULL ORDER BY id DESC LIMIT 1`,
    )
    .pluck()
    .get(LANE_QUESTION_NOTIFIED_EVENT, laneRun, lane, toolUseId);
  if (raw === undefined || raw === null) return undefined;
  try {
    return introducedFactsOf(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/** D92: the wake line naming the options of `kind` the catalog marks owner-only among `options` (none: `undefined`). Pure. */
export function ownerOnlyWakeLine(catalog: CatalogRead, kind: string, options: readonly string[]): string | undefined {
  const row = catalog.ok ? catalog.rows.find((r) => r.code === kind) : undefined;
  const marked = options.filter((o) => ownerOnlyPick(kind, row, o)).map(offeredLabel);
  if (marked.length === 0) return undefined;
  return `Loomwright marks ${marked.map((m) => JSON.stringify(m)).join(" and ")} owner-only: never pick ${marked.length === 1 ? "it" : "them"} (the kernel would not apply it and would hold the card for the owner). Pick another option if the sources back one; otherwise escalate.`;
}

/** The Manager's answer to a run's question (a held card by `approval_id`, or a turn-ending question by `session_id`). */
export function answerRunQuestion(store: Store, callerSession: number, input: AnswerInput, catalog: CatalogRead, now: Date): ManagerResult {
  const agent = callerAgent(store, callerSession);
  if (typeof agent !== "string") return agent;
  if ((input.approval_id === undefined) === (input.session_id === undefined)) return no("invalid_input", "name the question by exactly one of approval_id, session_id or lane");
  if ((input.answer === undefined) === (input.answers === undefined)) return no("invalid_input", "give exactly one of answer (one option) or answers (one option per question, in order)");
  if (input.approval_id !== undefined) return blocked(store, { card: input.approval_id }, answerCard(store, callerSession, agent, input.approval_id, input, catalog, now), now);
  if (input.answer === undefined || typeof input.answer !== "string") return no("invalid_input", "a stopped session takes one answer, a text: answers is for a card or a lane question");
  if (input.findings !== undefined) return no("invalid_input", "findings go only with \"Fix selected on this PR\" on an AUT-DISMISS question");
  return blocked(store, { stop: input.session_id as number }, answerStopQuestion(store, callerSession, agent, input.session_id as number, input.answer, input, catalog, now), now);
}

/** D100: a refusal that is a block (`./question-blocks.ts`) is recorded against its question, so the sweep offers it again once it clears. */
function blocked(store: Store, target: BlockTarget, result: ManagerResult, now: Date): ManagerResult {
  if (!result.ok) recordBlock(store, target, result.error, result.message, now);
  return result;
}

/**
 * The Manager's answer to a held card (D57, D65). D89: a card asks 1-4 questions, and `answers` gives one option per
 * question in card order (`answer` stays the shape for one). Each question is its own gate, checked as D86 checks a lane
 * question's part: its header is its kind (each must be answerable now), a catalog code's question keeps its own labels
 * (`labelsMatch`, with D86's `(free text)` and `<slot>` rules) and each answer must be one of its own question's
 * options; D83's prior check runs per question on its own gate and lanes. Any refusal refuses the whole set and writes
 * nothing; the set is applied as one approval decision, keyed by question text as the owner's card sends it.
 */
function answerCard(store: Store, callerSession: number, agent: string, approvalId: number, input: AnswerInput, catalog: CatalogRead, now: Date): ManagerResult {
  const at = now.toISOString();
  // D90: a card held for the owner (or one asking the same lane question as a held card) is the owner's alone.
  const holder = cardHold(store, approvalId);
  if (holder !== undefined) return no(holdCode(store, holder), holdText(store, holder));
  const card = questionCard(store, approvalId);
  if ("ok" in card) return card;
  const { questions, ctx, session } = card;
  const one = questions.length === 1;
  const picks = input.answers ?? (input.answer === undefined ? [] : [input.answer]);
  if (picks.length !== questions.length) {
    return no("parts_mismatch", one ? "this card asks one question: give one option as answer (or answers with one entry)" : `this card asks ${questions.length} questions: give answers, one option of each question in card order (question 1 first)`);
  }
  if (questions.some((q) => q.multiSelect)) return no("multi_select", "a multi-select question stays the owner's");
  const auto = questionSettings(store, ctx.workspaceId)?.auto_mode === true;
  const kinds = questions.map((q) => (q.header.trim() === "" ? "(no header)" : q.header));
  // D57: a catalog code only. D65 (auto mode): any header; a catalog code still keeps its own labels.
  if (!auto && !catalog.ok) return no("catalog_unreadable", `Loomwright's gate catalog can't be read (${catalog.reason})`);
  const rows = kinds.map((kind) => (catalog.ok ? catalog.rows.find((r) => r.code === kind) : undefined));
  if (!auto && rows.some((r) => r === undefined)) return no("not_a_gate_code", "a question whose header is not a catalog code is always the owner's");
  const g = gate(store, ctx, agent, kinds[0] as string, catalog);
  if ("ok" in g) return g;
  for (const kind of kinds.slice(1)) {
    const refused = kindRefusal(g.settings, kind, catalog);
    if (refused !== undefined) return refused;
  }
  const labels: string[] = [];
  for (const [i, q] of questions.entries()) {
    const which = one ? "the card's" : `question ${i + 1}'s`;
    const row = rows[i];
    if (row !== undefined && !labelsMatch(q.options.map((o) => o.label), row)) return no("labels_mismatch", `${which} options are not exactly ${kinds[i] as string}'s catalog labels`);
    // D132: the label as given, or loosely (case, spacing, a trailing "(Recommended)"), and never one that fits two.
    const picked = pickOptions(q.options.map((o) => o.label), picks[i] as Pick, false);
    if ("error" in picked) return no(picked.error, `${one ? "" : `answers[${i}]: `}${picksRefusal(picked.error, which, q.options.map((o) => o.label), false)}`);
    labels.push(picked.labels[0] as string);
  }
  // D152: an AUT-DISMISS Fix selected carries its draft numbers; the note it sends is exactly those numbers.
  const fix = fixSelectedOf(questions.map((q, i) => ({ kind: kinds[i] as string, question: q.question })), labels, input);
  if ("ok" in fix) return fix;
  // D92: an option the catalog marks owner-only, on any question, is never applied: the whole card is held for the owner.
  const marked = questions.findIndex((_q, i) => ownerOnlyPick(kinds[i], rows[i], labels[i] as string));
  if (marked >= 0) {
    const mq = questions[marked] as OwnerQuestion;
    return holdOwnerOnly(store, { agent, sessionId: session, workspaceId: ctx.workspaceId, runId: g.runId, kind: kinds[marked] as string, option: offeredLabel(labels[marked] as string), card: approvalId, ref: { approval_id: approvalId }, question: mq.question, input }, now);
  }
  // D105: an AUT-DISMISS pick that leaves a flagged finding unfixed is never applied: the card is held for the owner.
  const unfixed = dismissLeftUnfixed(questions.map((q, i) => ({ kind: kinds[i] as string, question: q.question })), labels, fix.note ?? noteFor(input), cardIntroduced(store, approvalId));
  if (unfixed !== undefined) {
    const option = offeredLabel(labels[unfixed.index] as string);
    const uq = questions[unfixed.index] as OwnerQuestion;
    return holdOwnerOnly(store, { agent, sessionId: session, workspaceId: ctx.workspaceId, runId: g.runId, kind: DISMISS_HEADER, option, card: approvalId, ref: { approval_id: approvalId }, question: uq.question, input }, now, flaggedDismissRule(option, unfixed.left));
  }
  const label = labels.join(" / ");
  // D224: no pick at all answers a question that asks for the owner's ruling, "Fix all" included.
  if (asksOwnerRuling(questions) && !handedToManager(store, approvalId)) {
    return holdOwnerOnly(store, { agent, sessionId: session, workspaceId: ctx.workspaceId, runId: g.runId, kind: kinds.join(" + "), option: label, card: approvalId, ref: { approval_id: approvalId }, question: questions.map((q) => q.question).join("\n\n"), input }, now, RULING_RULE);
  }
  const extras = extrasOf(auto, label, input);
  if ("ok" in extras) return extras;
  const problem = citationProblem(store, input.citations, ctx.checkout, agent, [], auto ? { roots: autoCitationRoots(store, ctx.checkout, g.runId), repo: repoOf(store, ctx.workspaceId) } : undefined);
  if (problem !== undefined) return no("citation_refused", problem);
  const kind = kinds.join(" + ");
  const question = questions.map((q) => q.question).join("\n\n");
  const ownerStopped = ownerStoppedAsked(ownerStoppedIn(store, ctx.checkout, g.runId), question, label, lanesNamed);
  if (ownerStopped !== undefined) return no(OWNER_HOLD, ownerStoppedRefusal(ownerStopped));
  const prior = priorGate(
    store,
    {
      agent, sessionId: session, workspaceId: ctx.workspaceId, runId: g.runId, scope: { kind: kinds[0] as string, lanes: lanesNamed(...questions.flatMap((q) => [q.header, q.question])) }, answer: label, acks: input.prior_answers,
      ref: { approval_id: approvalId }, where: `approval ${approvalId} (${kind}) waits in Approvals: ${question.slice(0, 400)}`,
      ...(one ? {} : { parts: questions.map((q, i) => ({ kind: kinds[i] as string, answer: labels[i] as string, lanes: lanesNamed(q.header, q.question) })) }),
    },
    now,
  );
  if ("ok" in prior) return prior;
  const note = noteFor(input);
  // D152: the Fix selected question's note is its draft numbers alone; any other question keeps the Manager's note.
  const notes = Object.fromEntries(
    questions.flatMap((q, i) => {
      const n = i === fix.index ? fix.note : note;
      return n === undefined ? [] : [[q.question, n] as const];
    }),
  );
  try {
    decideApproval(
      store,
      { id: approvalId, decision: "once", by: agent, answeredBy: managerAnsweredBy(agent, auto), answers: Object.fromEntries(questions.map((q, i) => [q.question, labels[i] as string])), ...(Object.keys(notes).length === 0 ? {} : { notes }) },
      now,
    );
  } catch (err) {
    if (err instanceof ApprovalError) return no(err.code, err.message);
    throw err;
  }
  const task = extras.validation === undefined ? undefined : recordPostMergeFollowUp(store, { agent, callerSession, workspaceId: ctx.workspaceId, runId: g.runId, ref: `approval:${approvalId}`, question, answer: label, validation: extras.validation, ...(extras.reason === undefined ? {} : { reason: extras.reason }) }, at);
  const record = {
    by: agent, kind: kinds[0] as string, workspace_id: ctx.workspaceId, run_id: g.runId, session, approval_id: approvalId, question, answer: label,
    ...(one ? {} : { parts: questions.map((q, i) => ({ kind: kinds[i] as string, question: q.question, answer: labels[i] as string })) }), ...fixRecord(fix, input),
    citations: input.citations, ...priorRecord(prior.acks), ...extrasRecord(auto, extras, task),
  };
  appendEvent(store, ANSWERED_EVENT, { sessionId: session, taskId: task ?? null }, record, at);
  const answerLines = one ? [`Run ${g.runId}: ${questions[0]?.question ?? ""}`, `Answer: ${label}`] : [`Run ${g.runId}:`, ...questions.map((q, i) => `Question ${i + 1} (${kinds[i] as string}): ${q.question.slice(0, 200)} Answer: ${labels[i] as string}`)];
  notifyOwner(store, `${agent} answered ${kind} for you${auto ? " (auto mode)" : ""}`, [...answerLines, ...extrasLines(extras, task), ...input.citations.map((c) => `Source: ${c.file}: "${c.quote}"`)], { card: approvalId, project: ctx.workspaceId, run: g.runId }, now);
  return { ok: true, answered: "card", approval_id: approvalId, run_id: g.runId, ...(task === undefined ? {} : { follow_up_task: task }), ...fixResult(fix, input) };
}

/** The Manager's reply to a run session that ended its turn on a question (`RUN_STOP_QUESTION`). */
function answerStopQuestion(store: Store, callerSession: number, agent: string, sessionId: number, reply: string, input: AnswerInput, catalog: CatalogRead, now: Date): ManagerResult {
  const at = now.toISOString();
  const stopped = stoppedSession(store, sessionId);
  if ("ok" in stopped) return stopped;
  const { ctx } = stopped;
  const g = gate(store, ctx, agent, RUN_STOP_QUESTION, catalog);
  if ("ok" in g) return g;
  const answer = reply.trim();
  if (answer === "" || answer.length > RUN_REPLY_MAX) return no("invalid_input", `the answer is 1 to ${RUN_REPLY_MAX} characters`);
  const auto = g.settings.auto_mode;
  const extras = extrasOf(auto, answer, input);
  if ("ok" in extras) return extras;
  const problem = citationProblem(store, input.citations, ctx.checkout, agent, [], auto ? { roots: autoCitationRoots(store, ctx.checkout, g.runId), repo: repoOf(store, ctx.workspaceId) } : undefined);
  if (problem !== undefined) return no("citation_refused", problem);
  const question = lastSessionMessage(store, sessionId) ?? "";
  // D90: a stop question about a lane whose question is held for the owner is the owner's (live 2026-12-13: card #164's
  // question was answered through the stopped coordinator's "L10 has a question open" and the coordinator's relay).
  const heldNamed = heldLanesOfRun(store, ctx.checkout, g.runId).find((h) => lanesNamed(question).includes(h.lane));
  if (heldNamed !== undefined) return no(OWNER_HOLD, `session ${sessionId}'s question is about lane ${heldNamed.lane}, and ${holdText(store, heldNamed.approval_id)}`);
  // D224: words that ask for the owner's ruling (live: a coordinator that ended its turn on an AUT-DISMISS list). There is
  // no card to hold, so the escalation makes one (D96).
  if (asksOwnerRuling([{ header: null, question }])) return no(OWNER_RULING, `session ${sessionId}'s question asks for the owner's ruling: call kernel_run_question_escalate with session_id ${sessionId} and your recommendation, and the owner gets it as a card`);
  // A lane the owner stopped is theirs alone (live, L35 of run automate-2026-12-17-202218: "Restart L35" was applied).
  const ownerStopped = ownerStoppedAsked(ownerStoppedIn(store, ctx.checkout, g.runId), question, answer, lanesNamed);
  if (ownerStopped !== undefined) return no(OWNER_HOLD, ownerStoppedRefusal(ownerStopped));
  const prior = priorGate(
    store,
    { agent, sessionId, workspaceId: ctx.workspaceId, runId: g.runId, scope: { kind: RUN_STOP_QUESTION, lanes: lanesNamed(question) }, answer, acks: input.prior_answers, ref: { session: sessionId }, where: `session ${sessionId} waits for your Reply: ${question.slice(0, 400)}` },
    now,
  );
  if ("ok" in prior) return prior;
  const payload = { agent: ctx.launch.agent, [AUTOMATE_RUN_KEY]: continuePayloadOf(ctx.launch, sessionId, managerReplyPrompt(agent, answer)) };
  const queued = enqueueEvent(store, { kind: "message", payload, sourceRef: `lw-manager-reply:${sessionId}` }, now);
  if (!queued.created) return no("continuation_queued", "this session was already answered");
  const task = extras.validation === undefined ? undefined : recordPostMergeFollowUp(store, { agent, callerSession, workspaceId: ctx.workspaceId, runId: g.runId, ref: `session:${sessionId}`, question, answer: answer.slice(0, 1000), validation: extras.validation, ...(extras.reason === undefined ? {} : { reason: extras.reason }) }, at);
  const record = { by: agent, kind: RUN_STOP_QUESTION, workspace_id: ctx.workspaceId, run_id: g.runId, session: sessionId, question, answer, citations: input.citations, ...priorRecord(prior.acks), ...extrasRecord(auto, extras, task) };
  appendEvent(store, ANSWERED_EVENT, { sessionId, taskId: task ?? null }, record, at);
  notifyOwner(store, `${agent} answered a run's question for you${auto ? " (auto mode)" : ""}`, [`Run ${g.runId}: ${question.slice(0, 500)}`, `Answer: ${answer.slice(0, 1000)}`, ...extrasLines(extras, task), ...input.citations.map((c) => `Source: ${c.file}: "${c.quote}"`)], { project: ctx.workspaceId, run: g.runId }, now);
  return { ok: true, answered: "stop_question", session_id: sessionId, queue_id: queued.id, run_id: g.runId };
}

/** D90: the held lane questions of run `runId`'s open linked runs in `checkout`, each with its card. */
function heldLanesOfRun(store: Store, checkout: string, runId: string): { readonly lane: string; readonly approval_id: number }[] {
  const ids = store
    .prepare<[string], { id: number; checkout: string }>("SELECT id, checkout FROM lane_runs WHERE parent_run_id = ? AND settled_at IS NULL")
    .all(runId)
    .filter((r) => resolvedPath(r.checkout) === resolvedPath(checkout))
    .map((r) => r.id);
  return ids.length === 0 ? [] : heldLanesOf(store, ids);
}

// ---- A parallel run's lane question (D64) -----------------------------------------------------------------------

/** A lane question, named as the Lanes page names it. `after` is accepted and ignored since D79: Loomwright's rebuilt scope question names the lane a Serialize waits for. */
export interface LaneRef {
  readonly parent_run_id: string;
  readonly lane: string;
  readonly tool_use_id: string;
  readonly after?: string;
}

/**
 * A lane answer as the Manager gives it (D64), with D65's reason and post-merge validation: `answer` for a one-part
 * question, or `answers`, one of each part's own options in Loomwright's part order (S10), for any question.
 */
export type LaneAnswerFull = LaneRef & { readonly answer?: Pick; readonly answers?: readonly Pick[]; readonly findings?: readonly number[]; readonly note?: string; readonly citations: readonly Citation[]; readonly reason?: string; readonly post_merge_validation?: string; readonly prior_answers?: readonly PriorAck[] };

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

/** The lane question's kind: its header, or for a scope hold the gate it answers. `auto` (D65): a question with no header answers as `lane_question`. */
export function laneQuestionKind(q: { readonly tool_use_id: string; readonly header: string | null; readonly question: string | null; readonly lane: string; readonly options: readonly string[] }, auto = false): string | ManagerResult {
  if (q.tool_use_id === SCOPE_HOLD_ID) {
    // A decided Serialize waits on another lane, not on an answer: no one is asked. Its coordinator re-runs Loomwright's
    // own `lane-scope-decide … serialize --after` once that lane is ready for release (Loomwright 18.17.0's `scope_wait`).
    if (scopeWaitOf(q) !== null) return no("scope_wait", `${q.lane} waits for ${scopeWaitOf(q) as string} after Serialize: there is nothing to answer`);
    const gate = scopeGateOf(q);
    return gate ?? no("not_a_gate_code", `${q.lane} is held, but Loomwright names no gate it answers`);
  }
  return q.header ?? (auto ? LANE_NO_HEADER : no("not_a_gate_code", "a lane question with no header is always the owner's"));
}

/** One part of a lane question as the Manager answers it: its kind (gate), text and own options. */
interface LanePart {
  readonly kind: string;
  readonly question: string | null;
  readonly options: readonly string[];
  /** D152: whether the part takes several of its labels (the lane's question file says so). */
  readonly multiSelect: boolean;
  /** D158: the options Loomwright's inbox marks owner-only (`owner_only`), when it marks any. */
  readonly ownerOnly?: readonly string[];
}

/**
 * A lane question's parts, each with its kind (S10): part 0's kind is `kind` (the question's header, or a scope hold's
 * gate); a later part's is its own header, or with none `lane_question` in auto mode (D65) and the owner's otherwise.
 * Live, automate-2026-12-09-005520 L11 (approval 147): part 1 LP-NO-GO and part 2 LP-CLARIFY, each with its own options.
 */
export function laneParts(q: { readonly tool_use_id: string; readonly parts: readonly LaneQuestionPart[]; readonly question: string | null; readonly options: readonly string[] }, kind: string, auto: boolean): readonly LanePart[] | ManagerResult {
  const marks = (p: LaneQuestionPart | undefined): { readonly ownerOnly?: readonly string[] } => (p?.ownerOnly === undefined ? {} : { ownerOnly: p.ownerOnly });
  if (q.tool_use_id === SCOPE_HOLD_ID || q.parts.length <= 1) return [{ kind, question: q.question, options: q.options, multiSelect: q.tool_use_id !== SCOPE_HOLD_ID && q.parts[0]?.multiSelect === true, ...(q.tool_use_id === SCOPE_HOLD_ID ? {} : marks(q.parts[0])) }];
  const out: LanePart[] = [];
  for (const [i, p] of q.parts.entries()) {
    const header = p.header?.trim() ?? "";
    if (i > 0 && header === "" && !auto) return no("not_a_gate_code", `part ${i + 1} of the question has no header, so it is the owner's`);
    out.push({ kind: i === 0 ? kind : header === "" ? LANE_NO_HEADER : header, question: p.question, options: p.options, multiSelect: p.multiSelect === true, ...marks(p) });
  }
  return out;
}

/**
 * The Manager's answer to a parallel run's lane question (D64): the same checks as a card (the caller is the project's
 * Manager, the kind is an allowed, policy-answerable catalog code, the question's options are exactly the catalog
 * row's and the answer is one of them, every citation is verbatim), then the owner's
 * own lane path (`answerLane`: `lane-answer`, a held lane's `scope_hold` included), recorded `by` the Manager.
 */
export async function answerLaneQuestion(store: Store, callerSession: number, input: LaneAnswerFull, catalog: CatalogRead, deps: LaneAnswerPathDeps): Promise<ManagerResult> {
  const agent = callerAgent(store, callerSession);
  if (typeof agent !== "string") return agent;
  if (!isRunId(input.parent_run_id) || !isLaneName(input.lane) || !isToolUseId(input.tool_use_id) || (input.after !== undefined && !isLaneName(input.after))) {
    return no("invalid_input", "lane is {parent_run_id, lane (L1 to L99), tool_use_id, after?}");
  }
  if ((input.answer === undefined) === (input.answers === undefined)) return no("invalid_input", "give exactly one of answer (one option) or answers (one option per part, in order)");
  const found = laneRunOf(store, input.parent_run_id, agent);
  if ("ok" in found) return found;
  const flight = inFlightOf(store);
  const questionKey = `${found.run.id}\u0000${input.lane}\u0000${input.tool_use_id}`;
  if (flight.has(questionKey)) return no("answer_in_flight", `an answer to ${input.lane}'s question ${input.tool_use_id} is already in flight`);
  flight.add(questionKey);
  try {
    const result = await answerClaimedLaneQuestion(store, callerSession, agent, found, input, catalog, deps);
    // D100: the block is recorded against the question's notified key (a scope hold's is `scope_hold@<asked_at>`).
    if (!result.ok && isBlockCode(result.error)) {
      const key = input.tool_use_id === SCOPE_HOLD_ID ? latestScopeHoldKey(store, found.run.id, input.lane) : input.tool_use_id;
      if (key !== undefined) recordBlock(store, { lane_run: found.run.id, lane: input.lane, key }, result.error, result.message, deps.now());
    }
    return result;
  } finally {
    flight.delete(questionKey);
  }
}

/** The newest notified scope hold of `lane` in linked run `laneRun` (its `scope_hold@<asked_at>` key), if any. */
function latestScopeHoldKey(store: Store, laneRun: number, lane: string): string | undefined {
  return store
    .prepare<[number, string, string], string>(
      `SELECT json_extract(payload_json, '$.tool_use_id') FROM events WHERE kind = 'lane_question_notified' AND json_valid(payload_json)
         AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') LIKE ? ORDER BY id DESC LIMIT 1`,
    )
    .pluck()
    .get(laneRun, lane, `${SCOPE_HOLD_ID}@%`);
}

/** `answerLaneQuestion` once its question is claimed. */
async function answerClaimedLaneQuestion(
  store: Store,
  callerSession: number,
  agent: string,
  found: { run: LaneRunRow; workspaceId: number; checkout: string },
  input: LaneAnswerFull,
  catalog: CatalogRead,
  deps: LaneAnswerPathDeps,
): Promise<ManagerResult> {
  const { run: lr, workspaceId, checkout } = found;
  if (lr.settled_at !== null) return no("question_not_pending", `run ${lr.parent_run_id} is settled`);
  // D90: a lane question held for the owner (its card, or the coordinator's copy of it) is the owner's alone.
  const holder = laneQuestionHold(store, lr.id, input.lane, input.tool_use_id);
  if (holder !== undefined) return no(holdCode(store, holder), holdText(store, holder));
  const stoppedSince = ownerStopSince(lr.checkout, lr.parent_run_id, input.lane);
  if (stoppedSince !== undefined) return no(OWNER_HOLD, ownerStoppedRefusal({ lane: input.lane, since: stoppedSince }));
  const settings = questionSettings(store, workspaceId);
  const auto = settings?.auto_mode === true;
  const install = deps.installOf(lr.coordinator_session);
  if (install === undefined) return no("loomwright_unavailable", "the coordinator session's Loomwright install is not recorded");
  const run = deps.run ?? runScript;
  const inbox = await laneInbox(run, install, lr.checkout, lr.parent_run_id);
  if (!inbox.ok) return no("lane_inbox_unreadable", inbox.reason);
  const q = inbox.questions.find((x) => x.lane === input.lane && x.tool_use_id === input.tool_use_id);
  if (q === undefined) return no("question_not_pending", `${input.lane} has no pending question ${input.tool_use_id}`);
  const kind = laneQuestionKind(q, auto);
  if (typeof kind !== "string") return kind;
  // S10: each part is its own gate with its own options (part 0 is the question's own header, or a scope hold's gate).
  const parts = laneParts(q, kind, auto);
  if ("ok" in parts) return parts;
  const picks = input.answers ?? (input.answer === undefined ? [] : [input.answer]);
  if (picks.length !== parts.length) {
    return no("parts_mismatch", parts.length === 1 ? "this question has one part: give one option as answer (or answers with one entry)" : `this question has ${parts.length} parts: give answers, one option of each part in order (part 1 first)`);
  }
  // D57/D64: a catalog code only. D65 (auto mode): any header; a catalog code still keeps its own labels.
  if (!auto && !catalog.ok) return no("catalog_unreadable", `Loomwright's gate catalog can't be read (${catalog.reason})`);
  const rows = parts.map((p) => (catalog.ok ? catalog.rows.find((r) => r.code === p.kind) : undefined));
  if (!auto && rows.some((r) => r === undefined)) return no("not_a_gate_code", "a question whose header is not a catalog code is always the owner's");
  for (const p of parts) {
    const refused = kindRefusal(settings, p.kind, catalog);
    if (refused !== undefined) return refused;
  }
  if (settings === undefined) return no("answers_nothing", "no settings");
  // D152: a multi-select part takes several of its labels (`picked[i]`); its answer is them all, in Loomwright's comma-joined form.
  const picked: (readonly string[])[] = [];
  for (const [i, p] of parts.entries()) {
    const which = parts.length === 1 ? "the question's" : `part ${i + 1}'s`;
    const row = rows[i];
    if (row !== undefined && !labelsMatch(p.options, row)) return no("labels_mismatch", `${which} options are not exactly ${p.kind}'s catalog labels`);
    const got = pickOptions(p.options, picks[i] as Pick, p.multiSelect);
    if ("error" in got) return no(got.error, `${parts.length === 1 ? "" : `answers[${i}]: `}${picksRefusal(got.error, which, p.options, p.multiSelect)}`);
    picked.push(got.labels);
  }
  const labels = picked.map((ls) => ls.join(", "));
  // D158: Loomwright's own inbox marks count too, and AUT-OPTOUT is pinned (`ownerOnlyPick`), so an unreadable catalog never lets one through.
  const lanePick = (i: number, l: string): boolean => ownerOnlyPick((parts[i] as LanePart).kind, rows[i], l) || ((parts[i] as LanePart).ownerOnly ?? []).includes(l);
  const marked = parts.findIndex((_p, i) => (picked[i] ?? []).some((l) => lanePick(i, l)));
  if (marked >= 0) {
    const part = parts[marked] as LanePart;
    return holdOwnerOnly(
      store,
      {
        agent, sessionId: lr.coordinator_session, workspaceId, runId: lr.parent_run_id, kind: part.kind, option: offeredLabel((picked[marked] ?? []).find((l) => lanePick(marked, l)) ?? (labels[marked] as string)), card: pendingLaneCard(store, lr.id, q.lane, q.tool_use_id),
        ref: { lane: q.lane, tool_use_id: q.tool_use_id }, lane: q.lane, question: part.question ?? q.question ?? "", input,
      },
      deps.now(),
    );
  }
  // D105: an AUT-DISMISS pick that leaves a flagged finding unfixed runs no lane-answer: the lane's card is held for the owner.
  const fix = fixSelectedOf(parts.map((p) => ({ kind: p.kind, question: p.question ?? q.question ?? "" })), labels, input);
  if ("ok" in fix) return fix;
  const unfixed = dismissLeftUnfixed(parts.map((p) => ({ kind: p.kind, question: p.question ?? q.question ?? "" })), labels, fix.note ?? noteFor(input), laneIntroduced(store, lr.id, q.lane, q.tool_use_id));
  if (unfixed !== undefined) {
    const option = offeredLabel(labels[unfixed.index] as string);
    const part = parts[unfixed.index] as LanePart;
    return holdOwnerOnly(
      store,
      {
        agent, sessionId: lr.coordinator_session, workspaceId, runId: lr.parent_run_id, kind: DISMISS_HEADER, option, card: pendingLaneCard(store, lr.id, q.lane, q.tool_use_id),
        ref: { lane: q.lane, tool_use_id: q.tool_use_id }, lane: q.lane, question: part.question ?? q.question ?? "", input,
      },
      deps.now(),
      flaggedDismissRule(option, unfixed.left),
    );
  }
  const label = labels.join(" / ");
  // D224: no pick at all answers a question that asks for the owner's ruling, "Fix all" included.
  if (asksOwnerRuling(parts.map((p) => ({ header: p.kind, question: p.question ?? q.question })))) {
    const card = pendingLaneCard(store, lr.id, q.lane, q.tool_use_id);
    if (card === undefined || !handedToManager(store, card)) {
      return holdOwnerOnly(
        store,
        { agent, sessionId: lr.coordinator_session, workspaceId, runId: lr.parent_run_id, kind, option: label, card, ref: { lane: q.lane, tool_use_id: q.tool_use_id }, lane: q.lane, question: q.question ?? "", input },
        deps.now(),
        RULING_RULE,
      );
    }
  }
  const extras = extrasOf(auto, label, input);
  if ("ok" in extras) return extras;
  const wider = auto ? { roots: autoCitationRoots(store, lr.checkout, lr.parent_run_id), repo: repoOf(store, workspaceId) } : undefined;
  const problem = citationProblem(store, input.citations, checkout, agent, laneCitationRoots(lr.checkout, lr.parent_run_id, q.lane), wider);
  if (problem !== undefined) return no("citation_refused", problem);
  const prior = priorGate(
    store,
    {
      agent, sessionId: lr.coordinator_session, workspaceId, runId: lr.parent_run_id, scope: { kind, lanes: [q.lane] }, answer: label, acks: input.prior_answers, ref: { lane: q.lane, tool_use_id: q.tool_use_id },
      where: `lane ${q.lane} waits on the Lanes page: ${(q.question ?? "").slice(0, 400)}`, ...(parts.length === 1 ? {} : { parts: parts.map((p, i) => ({ kind: p.kind, answer: labels[i] as string })) }),
    },
    deps.now(),
  );
  if ("ok" in prior) return prior;
  const envOf = deps.envOf;
  if (envOf === undefined) return no("lane_env_unavailable", "the kernel has no session manager to build the lane command env");
  // Loomwright's `lane-answer` takes a note (`noteFor`: the Manager's note, else its reason). A held lane's scope
  // decision carries none, so none is sent there; the note stays in Studio's record below.
  const scopeHold = q.tool_use_id === SCOPE_HOLD_ID;
  // D152: a Fix selected sends its draft numbers as the note, and nothing else (Loomwright reads the note as them).
  const note = fix.note ?? noteFor(input);
  // D90: read again after the inbox read's await: the owner may have held the card meanwhile.
  const heldNow = laneQuestionHold(store, lr.id, q.lane, q.tool_use_id);
  if (heldNow !== undefined) return no(holdCode(store, heldNow), holdText(store, heldNow));
  // The owner's own path: the same inbox re-read, label check, Loomwright command and `lane_answered` event.
  const answered = await answerLane(
    store,
    lr.checkout,
    {
      parent_run_id: lr.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, label: joinPicks(picked[0] ?? []), ...(picked.length === 1 ? {} : { labels: picked.map(joinPicks) }),
      ...(input.after === undefined ? {} : { after: input.after }), ...(scopeHold || note === undefined ? {} : { note }),
    },
    { run, installOf: deps.installOf, envOf, now: deps.now, by: agent, answeredBy: managerAnsweredBy(agent, auto) },
  );
  if (!answered.ok) return no(answered.error, answered.message);
  const now = deps.now();
  const at = now.toISOString();
  const task =
    extras.validation === undefined
      ? undefined
      : recordPostMergeFollowUp(store, { agent, callerSession, workspaceId, runId: lr.parent_run_id, ref: `lane:${q.lane}:${q.tool_use_id}`, question: q.question ?? "", answer: label, validation: extras.validation, ...(extras.reason === undefined ? {} : { reason: extras.reason }) }, at);
  const record = {
    by: agent, kind, workspace_id: workspaceId, run_id: lr.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, question: q.question ?? "",
    answer: label, after: input.after ?? null, ...(parts.length === 1 ? {} : { parts: parts.map((p, i) => ({ kind: p.kind, question: p.question ?? "", answer: labels[i] as string })) }),
    ...(input.note === undefined || input.note.trim() === "" ? {} : { note: input.note }), citations: input.citations, line: answered.line,
    ...priorRecord(prior.acks), ...extrasRecord(auto, extras, task), ...fixRecord(fix, input), ...(picked.some((ls) => ls.length > 1) ? { picks: picked } : {}),
  };
  appendEvent(store, ANSWERED_EVENT, { sessionId: lr.coordinator_session, taskId: task ?? null }, record, at);
  const answerLines = parts.length === 1 ? [`Answer: ${label}`] : parts.map((p, i) => `Part ${i + 1} (${p.kind}): ${(p.question ?? "").slice(0, 200)} Answer: ${labels[i] as string}`);
  notifyOwner(store, `${agent} answered ${parts.map((p) => p.kind).join(" + ")} for lane ${q.lane}${auto ? " (auto mode)" : ""}`, [`Run ${lr.parent_run_id}, lane ${q.lane}: ${(q.question ?? "").slice(0, 500)}`, ...answerLines, answered.line, ...extrasLines(extras, task), ...input.citations.map((c) => `Source: ${c.file}: "${c.quote}"`)], { project: workspaceId, run: lr.parent_run_id, lane: q.lane }, now);
  return { ok: true, answered: "lane", lane: q.lane, run_id: lr.parent_run_id, line: answered.line, ...(answered.status === undefined ? {} : { status: answered.status }), ...(task === undefined ? {} : { follow_up_task: task }), ...(scopeHold && (input.note?.trim() ?? "") !== "" ? { note_not_sent: "a held lane's decision takes no note: Loomwright got the decision only; the note is in Studio's record" } : {}), ...fixResult(fix, input) };
}

/** D65: the ground a project's settings need on an escalation, or the refusal: required in auto mode, `explain_approval` only for an approval card. */
function groundProblem(store: Store, workspaceId: number, ground: EscalationGround | undefined, approval: { readonly question: boolean } | undefined): ManagerResult | undefined {
  if (ground === undefined) {
    return questionSettings(store, workspaceId)?.auto_mode === true ? no("ground_required", `in auto mode an escalation names its ground: ${ESCALATION_GROUNDS.join(", ")}`) : undefined;
  }
  if (!(ESCALATION_GROUNDS as readonly string[]).includes(ground)) return no("invalid_input", `ground is one of ${ESCALATION_GROUNDS.join(", ")}`);
  if (ground === "explain_approval" && (approval === undefined || approval.question)) return no("invalid_input", "explain_approval is for an approval card (a push, PR, merge or settings change) named by approval_id");
  return undefined;
}

/** How an escalation's ground reads to the owner. */
function groundText(ground: EscalationGround | undefined): string {
  switch (ground) {
    case "risky":
      return " (risky)";
    case "diversion":
      return " (a diversion from the plan)";
    case "cannot_answer":
      return " (it can't answer it)";
    case "explain_approval":
      return " (an approval card only you decide)";
    default:
      return "";
  }
}

/**
 * The Manager hands a run's question to the owner: one event and one owner notification; the question stays as it is.
 * D65: in auto mode it names its `ground` (risky, diversion, cannot_answer); `explain_approval` explains an approval card
 * the owner alone decides, which stays pending.
 */
export function escalateRunQuestion(
  store: Store,
  callerSession: number,
  input: EscalationInput,
  now: Date,
  /** D167: the PRs the escalation asks about that GitHub reads settled (`escalateRunQuestionChecked`); absent: the kernel's tracker alone. */
  settled?: readonly SettledPr[],
): ManagerResult {
  const agent = callerAgent(store, callerSession);
  if (typeof agent !== "string") return agent;
  if ([input.approval_id, input.session_id, input.lane].filter((v) => v !== undefined).length !== 1) return no("invalid_input", "name the question by exactly one of approval_id, session_id or lane");
  const ground = input.ground;
  const why = groundText(ground);
  if (input.lane !== undefined) {
    if (!isRunId(input.lane.parent_run_id) || !isLaneName(input.lane.lane) || !isToolUseId(input.lane.tool_use_id)) return no("invalid_input", "lane is {parent_run_id, lane (L1 to L99), tool_use_id}");
    const found = laneRunOf(store, input.lane.parent_run_id, agent);
    if ("ok" in found) return found;
    const refused = groundProblem(store, found.workspaceId, ground, undefined) ?? ownerFacingProblem(store, found.workspaceId, input, settled);
    if (refused !== undefined) return refused;
    const { lane, tool_use_id } = input.lane;
    // D190: a question whose answer Loomwright keeps is not the owner's to answer again.
    const kept = readHeldAnswer(found.run, input.lane);
    if (kept !== undefined) return no(ANSWER_HELD, heldAnswerText(lane, kept.label));
    const reason = input.reason.trim().slice(0, MAX_REASON);
    // D96: the escalation reaches the owner as a card. A lane question with a card of its own names it; one without gets one.
    // D190: the newest one, as a question whose answer was lost is asked again on a new card.
    const laneCard = laneCardsOf(store).filter((c) => c.lane_run === found.run.id && c.lane === lane && c.tool_use_id === tool_use_id).at(-1)?.approval_id;
    const target = { kind: "lane" as const, lane_run: found.run.id, parent_run_id: found.run.parent_run_id, lane, tool_use_id };
    const carried = escalationEvidence(store, input, ground, found.workspaceId, found.checkout, found.run.parent_run_id, agent, laneCard === undefined, laneCitationRoots(found.run.checkout, found.run.parent_run_id, lane));
    if ("ok" in carried) return carried;
    const card =
      laneCard !== undefined
        ? { id: laneCard, created: false }
        : requestEscalationCard(store, { manager: agent, workspace_id: found.workspaceId, run_id: found.run.parent_run_id, checkout: found.checkout, target, question: laneQuestionText(store, found.run.id, lane, tool_use_id), reason, ground: ground ?? null, ...carried }, now);
    appendEvent(store, ESCALATED_EVENT, { sessionId: found.run.coordinator_session, taskId: null }, { by: agent, workspace_id: found.workspaceId, run_id: found.run.parent_run_id, lane, tool_use_id, reason, ground: ground ?? null, card: card.id, ...escalationRecord(carried) }, now.toISOString());
    notifyOwner(store, `${agent} left lane ${lane}'s question for you${why}`, [`Run ${found.run.parent_run_id}, lane ${lane}: approval ${card.id} waits in Approvals with the Manager's recommendation and evidence; answer it on the Lanes page.`, `Why: ${reason}`, ...recommendationLines(carried)], { card: card.id, project: found.workspaceId, run: found.run.parent_run_id, lane }, now);
    return { ok: true, escalated: true, approval_id: card.id, card_created: card.created };
  }
  const approval = input.approval_id === undefined ? undefined : getApproval(store, input.approval_id);
  const sessionId = input.approval_id !== undefined ? approval?.requesting_session : input.session_id;
  if (sessionId === undefined || sessionId === null) return no("not_found", "no such question");
  const ctx = runContextOf(store, sessionId);
  if ("error" in ctx) return no(ctx.error, ctx.message);
  if (agent !== ctx.manager) return no("not_the_manager", `only the project's Manager (${ctx.manager}) escalates its runs' questions`);
  const isQuestion = approval === undefined ? undefined : { question: ownerQuestionsOf(JSON.parse(approval.payload_json) as unknown) !== undefined };
  const refused = groundProblem(store, ctx.workspaceId, ground, isQuestion) ?? ownerFacingProblem(store, ctx.workspaceId, input, settled);
  if (refused !== undefined) return refused;
  const reason = input.reason.trim().slice(0, MAX_REASON);
  const runId = (typeof ctx.launch.run.run_id === "string" ? ctx.launch.run.run_id : undefined) ?? activeRunId(store, ctx.checkout) ?? "(run unknown)";
  // D96 (live, event 122534 / notification 402): a stop question has no card, so its escalation was a notification
  // alone. While the session still waits (`stoppedSession`), the kernel holds the owner a card for it.
  const waits = input.approval_id === undefined && !("ok" in stoppedSession(store, sessionId));
  const carried = escalationEvidence(store, input, ground, ctx.workspaceId, ctx.checkout, runId, agent, waits, []);
  if ("ok" in carried) return carried;
  const card = waits
    ? requestEscalationCard(store, { manager: agent, workspace_id: ctx.workspaceId, run_id: runId, checkout: ctx.checkout, target: { kind: "stop", session: sessionId }, question: lastSessionMessage(store, sessionId) ?? "(the session left no words)", reason, ground: ground ?? null, ...carried }, now)
    : undefined;
  appendEvent(
    store,
    ESCALATED_EVENT,
    { sessionId, taskId: null },
    { by: agent, workspace_id: ctx.workspaceId, session: sessionId, approval_id: input.approval_id ?? null, reason, ground: ground ?? null, ...(card === undefined ? {} : { card: card.id }), ...escalationRecord(carried) },
    now.toISOString(),
  );
  const where =
    card !== undefined
      ? `Session ${sessionId} waits on you: approval ${card.id} in Approvals carries the Manager's recommendation and the evidence it read.`
      : input.approval_id === undefined
        ? `Session ${sessionId} waits for your Reply.`
        : ground === "explain_approval"
          ? `Approval ${input.approval_id} waits in Approvals: only you decide it.`
          : `Approval ${input.approval_id} waits in Approvals.`;
  notifyOwner(store, ground === "explain_approval" ? `${agent} explains approval ${input.approval_id} for you` : `${agent} left a run's question for you${why}`, [where, `${ground === "explain_approval" ? "Explanation" : "Why"}: ${reason}`, ...recommendationLines(carried)], { card: card?.id ?? input.approval_id, project: ctx.workspaceId, run: runId }, now);
  return { ok: true, escalated: true, ...(card === undefined ? {} : { approval_id: card.id, card_created: card.created }) };
}

/** What `kernel_run_question_escalate` takes. */
export interface EscalationInput {
  readonly approval_id?: number;
  readonly session_id?: number;
  readonly lane?: LaneRef;
  readonly reason: string;
  readonly ground?: EscalationGround;
  readonly recommendation?: string;
  readonly evidence?: readonly Citation[];
}

/** D167: the refusal code of a recommendation that hands the owner an engineer's step. */
export const OWNER_STEP_REFUSED = "recommendation_owner_step";
/** D167: the refusal code of an escalation that asks the owner to merge or review a settled PR. */
export const SETTLED_PR_REFUSED = "pr_already_settled";

/** D167: what each kind of engineer's step is, in the refusal. */
const STEP_WORDS = { env: "an environment variable or exported setting", shell: "a shell, terminal or command line", command: "a command to run" } as const;

/**
 * D167: an escalation's owner-facing text checked, or `undefined` when it passes: the recommendation hands the owner no
 * engineer's step (`ownerStepIn`: the owner uses Studio, never a terminal, D137), and neither it nor the reason asks the
 * owner to merge or review a PR the kernel reads merged or closed (`settled` from GitHub, else the tracker).
 */
function ownerFacingProblem(store: Store, workspaceId: number, input: EscalationInput, settled: readonly SettledPr[] | undefined): ManagerResult | undefined {
  const step = input.recommendation === undefined ? undefined : ownerStepIn(input.recommendation);
  if (step !== undefined) {
    return no(
      OWNER_STEP_REFUSED,
      `the recommendation hands the owner ${STEP_WORDS[step.kind]} ("${step.sentence.slice(0, 200)}"). The owner uses Studio, never a terminal: name the Studio control that does it (Reply, Resume, Retry, Approve or Deny on a card, a lane's question on the Lanes page, merge the pull request), or say plainly that Studio or Loomwright needs a fix and what it blocks. A lane that needs the test-integrity guard's opt-out asks the owner for it itself (AUT-OPTOUT, on the Lanes page), so never tell anyone to set it.`,
    );
  }
  const asked = prsAskedOf(input.recommendation, input.reason);
  const found = settled ?? trackedSettledPrsOf(store, repoOf(store, workspaceId), asked);
  const named = found.filter((p) => asked.includes(p.number));
  return named.length === 0 ? undefined : no(SETTLED_PR_REFUSED, settledPrsMessage(named));
}

/** D167: the project repo an escalation's question belongs to, or `null` (the refusals then come from `escalateRunQuestion`). */
function escalationRepo(store: Store, callerSession: number, input: EscalationInput): string | null {
  const agent = callerAgent(store, callerSession);
  if (typeof agent !== "string") return null;
  if (input.lane !== undefined) {
    if (!isRunId(input.lane.parent_run_id)) return null;
    const found = laneRunOf(store, input.lane.parent_run_id, agent);
    return "ok" in found ? null : repoOf(store, found.workspaceId);
  }
  const sessionId = input.approval_id !== undefined ? getApproval(store, input.approval_id)?.requesting_session : input.session_id;
  if (sessionId === undefined || sessionId === null) return null;
  const ctx = runContextOf(store, sessionId);
  // Only the project's Manager escalates (`escalateRunQuestion` refuses anyone else), so no one else's call reads GitHub.
  return "error" in ctx || ctx.manager !== agent ? null : repoOf(store, ctx.workspaceId);
}

/**
 * D167: `escalateRunQuestion` after reading, through `read` (GitHub, read-only), the state of each PR its
 * recommendation or reason asks the owner to merge or review that the kernel's tracker does not hold settled. A failed
 * read judges nothing (honest limit, `escalation-prs.ts`).
 */
export async function escalateRunQuestionChecked(store: Store, callerSession: number, input: EscalationInput, now: Date, read?: PullStateRead): Promise<ManagerResult> {
  const asked = prsAskedOf(input.recommendation, input.reason);
  const settled = asked.length === 0 ? [] : await settledPrsOf(store, escalationRepo(store, callerSession, input), asked, read);
  return escalateRunQuestion(store, callerSession, input, now, settled);
}

/**
 * D167: the kernel's read-only GitHub read of a PR's state, for the project's repo when the connector reaches it. One
 * client per escalation call, built on its first read (as `integrations/github/tools.ts` caches its client).
 */
function githubPullStates(store: Store): PullStateRead {
  let client: GitHubClient | undefined;
  return async (repo, number) => {
    requireReach(store, repo);
    client ??= createResolvingGitHubClient();
    const res = await client.getPull(repo, number);
    if (!res.ok) return undefined;
    return res.data.merged === true ? "merged" : res.data.state === "closed" ? "closed" : res.data.state === "open" ? "open" : undefined;
  };
}

/** D96: an escalation's recommendation and evidence, checked, as the card and the event carry them. */
type CarriedEvidence = { readonly recommendation?: string; readonly evidence: readonly Citation[] };

/**
 * The most an escalation's recommendation may say: the card shows it whole, and Approve sends exactly what it shows
 * (D96), so one limit bounds both.
 */
export const ESCALATION_RECOMMENDATION_MAX = 1_000;

/**
 * The roots a lane question's citations may come from beyond the run's checkout and the Manager's memory: the lane's
 * own `.supervisor/requirements/` and `.supervisor/jobs/`. The lane answer and the lane escalation (D96) both read
 * them here, so the escalation's evidence check is the answer's.
 */
function laneCitationRoots(checkout: string, parentRunId: string, lane: string): string[] {
  const laneDir = `${lanesRootOf(checkout, parentRunId)}/${lane}`;
  return [join(laneDir, ".supervisor", "requirements"), join(laneDir, ".supervisor", "jobs")];
}

/**
 * D96: the recommendation and evidence an escalation carries, or the refusal. Evidence quotes are checked verbatim as an
 * answer's citations are (auto mode: D65's wider roots). An escalation that holds the owner a new card (`carded`) on the
 * ground risky or diversion must say what it recommends and cite what it read: the owner decides from the card.
 */
function escalationEvidence(
  store: Store,
  input: { readonly recommendation?: string; readonly evidence?: readonly Citation[] },
  ground: EscalationGround | undefined,
  workspaceId: number,
  checkout: string,
  runId: string,
  agent: string,
  carded: boolean,
  laneRoots: readonly string[],
): CarriedEvidence | ManagerResult {
  // One normal form, stored once: the card shows this string and Approve sends this string (D96).
  const recommendation = input.recommendation?.replace(/\r/g, "").trim();
  if (recommendation !== undefined && recommendation.length > ESCALATION_RECOMMENDATION_MAX) {
    return no("recommendation_too_long", `a recommendation is at most ${ESCALATION_RECOMMENDATION_MAX} characters (this one is ${recommendation.length}): the owner's card shows it whole and Approve sends exactly that, so say it shorter`);
  }
  const evidence = input.evidence ?? [];
  if (carded && (ground === "risky" || ground === "diversion")) {
    if (recommendation === undefined || recommendation === "") return no("recommendation_required", `a ${ground} escalation becomes the owner's card: say what you recommend (recommendation) and what you read (evidence)`);
    if (evidence.length === 0) return no("evidence_required", `a ${ground} escalation becomes the owner's card: cite what you read (evidence, each {file, quote} verbatim)`);
  }
  if (evidence.length > 0) {
    const auto = questionSettings(store, workspaceId)?.auto_mode === true;
    const problem = citationProblem(store, evidence, checkout, agent, laneRoots, auto ? { roots: autoCitationRoots(store, checkout, runId), repo: repoOf(store, workspaceId) } : undefined);
    if (problem !== undefined) return no("citation_refused", problem);
  }
  return { ...(recommendation === undefined || recommendation === "" ? {} : { recommendation }), evidence };
}

function escalationRecord(c: CarriedEvidence): Record<string, unknown> {
  return { ...(c.recommendation === undefined ? {} : { recommendation: c.recommendation }), ...(c.evidence.length === 0 ? {} : { evidence: c.evidence }) };
}

function recommendationLines(c: CarriedEvidence): string[] {
  return [...(c.recommendation === undefined ? [] : [`Recommendation: ${c.recommendation}`]), ...c.evidence.map((e) => `Source: ${e.file}: "${e.quote}"`)];
}

/** D96: the lane question's text as the kernel recorded it (`lane_question_notified`), for its escalation card. */
function laneQuestionText(store: Store, laneRun: number, lane: string, toolUseId: string): string {
  const row = store
    .prepare<[string, number, string, string], { q: string | null; o: string | null }>(
      `SELECT json_extract(payload_json, '$.question') AS q, json_extract(payload_json, '$.options') AS o FROM events WHERE kind = ? AND json_valid(payload_json)
         AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(LANE_QUESTION_NOTIFIED_EVENT, laneRun, lane, toolUseId);
  if (row === undefined) return "(the kernel recorded no text for this question)";
  let options = "";
  try {
    const o = JSON.parse(row.o ?? "[]") as unknown;
    if (Array.isArray(o)) options = `\nOptions: ${o.filter((x) => typeof x === "string").join(" | ")}`;
  } catch {
    // no options shown
  }
  return `${row.q ?? "(no question text)"}${options}`;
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
  notifyOwner(store, `${agent} suggests a run to start next`, [`Queued run ${input.queue_id} in ${ws.path}.`, `Why: ${reason}`, "Only you change the queue's order."], { project: ws.id }, now);
  return { ok: true, suggested: input.queue_id };
}

/** The project's Manager answers, newest first (the owner's list); with `before`, those older than that answer. */
export function managerAnswers(store: Store, workspaceId: number, limit = MANAGER_ANSWERS_MAX, before: number = Number.MAX_SAFE_INTEGER): Record<string, unknown>[] {
  return store
    .prepare<[string, number, number, number], { id: number; at: string; payload_json: string }>(
      "SELECT id, at, payload_json FROM events WHERE kind = ? AND id < ? AND json_valid(payload_json) AND json_extract(payload_json, '$.workspace_id') = ? ORDER BY id DESC LIMIT ?",
    )
    .all(ANSWERED_EVENT, before, workspaceId, limit)
    .map((r) => ({ id: r.id, at: r.at, ...(JSON.parse(r.payload_json) as Record<string, unknown>) }));
}

/** The most answers one read gives, and what it gives when no size is asked for. */
export const MANAGER_ANSWERS_MAX = 100;

/**
 * D203: one page of the project's Manager answers, with what a page alone can't say: how many answers there are in all,
 * when the first was given, and how many questions the Manager handed back to the owner. The next page starts `before`
 * the oldest answer shown, so an answer given meanwhile moves nothing. Read only.
 */
export function managerAnswersPage(
  store: Store,
  workspaceId: number,
  page: { readonly limit: number; readonly before?: number },
): { readonly answers: Record<string, unknown>[]; readonly total: number; readonly first_at: string | null; readonly handed: number } {
  const count = store.prepare<[string, number], { n: number; first_at: string | null }>(
    "SELECT COUNT(*) AS n, MIN(at) AS first_at FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.workspace_id') = ?",
  );
  const given = count.get(ANSWERED_EVENT, workspaceId);
  return {
    answers: managerAnswers(store, workspaceId, page.limit, page.before),
    total: given?.n ?? 0,
    first_at: given?.first_at ?? null,
    handed: count.get(ESCALATED_EVENT, workspaceId)?.n ?? 0,
  };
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
/** D83: one acknowledgement of an earlier answer in the run on the same gate and lane. */
const priorAckShape = z.object({ id: z.number().int().positive(), stance: z.enum(PRIOR_STANCES), why: z.string().max(MAX_REASON).optional() }).strict();
/** The most acknowledgements one answer carries: each part of a lane question has up to `MAX_PRIOR_ANSWERS` priors of its own (D86). */
export const MAX_PRIOR_ACKS = MAX_PRIOR_ANSWERS * MAX_LANE_PARTS;
/** D152: the most labels one multi-select answer names (an ask offers at most four, Loomwright's lanes the same). */
const MAX_PICKS = 10;
const pickShape = z.union([z.string().min(1).max(RUN_REPLY_MAX), z.array(z.string().min(1).max(RUN_REPLY_MAX)).min(1).max(MAX_PICKS)]);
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
    description: "Manager: answer a run question (approval_id, session_id or lane): answer, or answers = one per part/question; verbatim citations {file, quote}; the rest per the wake.",
    shape: {
      approval_id: z.number().int().positive().optional(),
      session_id: z.number().int().positive().optional(),
      lane: laneShape.optional(),
      // D152: a multi-select lane question takes several labels: a list, or one text joined with commas.
      answer: pickShape.optional(),
      answers: z.array(pickShape).min(1).max(MAX_LANE_PARTS).optional(),
      // D152: AUT-DISMISS "Fix selected on this PR": the draft numbers to fix (Loomwright gets them as the answer's note).
      findings: z.array(z.number().int().min(1).max(999)).min(1).max(MAX_FINDINGS).optional(),
      note: z.string().max(2000).optional(),
      citations: z.array(citationShape).min(1).max(MAX_CITATIONS),
      reason: z.string().max(MAX_REASON).optional(),
      post_merge_validation: z.string().max(MAX_VALIDATION).optional(),
      // Each part of a lane question is checked against up to MAX_PRIOR_ANSWERS priors on its own gate (D83, D86).
      prior_answers: z.array(priorAckShape).max(MAX_PRIOR_ACKS).optional(),
    },
    handler: async (args, ctx) => {
      const { lane, answers, answer: one, ...rest } = args;
      if ((one === undefined) === (answers === undefined)) return result(no("invalid_input", "give exactly one of answer (one option) or answers (one option per card question or lane part, in order)"));
      if (lane === undefined) {
        return result(answerRunQuestion(ctx.store, ctx.sessionId, { ...rest, ...(one === undefined ? {} : { answer: one }), ...(answers === undefined ? {} : { answers }) }, readGateCatalog(), ctx.now()));
      }
      if (rest.approval_id !== undefined || rest.session_id !== undefined) return result(no("invalid_input", "name the question by exactly one of approval_id, session_id or lane"));
      const { approval_id: _a, session_id: _s, ...other } = rest;
      const answer = { ...other, ...(one === undefined ? {} : { answer: one }), ...(answers === undefined ? {} : { answers }) };
      return result(await answerLaneQuestion(ctx.store, ctx.sessionId, { ...lane, ...answer }, readGateCatalog(), laneDepsOf(ctx)));
    },
  }),
  defineTool({
    name: "kernel_run_question_escalate",
    job: "answer_run_questions",
    description: "Manager: leave a run question to the owner, with why and its ground.",
    shape: {
      approval_id: z.number().int().positive().optional(),
      session_id: z.number().int().positive().optional(),
      lane: laneShape.optional(),
      reason: z.string().min(1).max(MAX_REASON),
      ground: z.enum(ESCALATION_GROUNDS).optional(),
      // D96: what the owner's card shows: the answer you would give, and what you read (each quote checked verbatim).
      recommendation: z.string().max(RUN_REPLY_MAX).optional(),
      evidence: z.array(citationShape).max(MAX_CITATIONS).optional(),
    },
    handler: async (args, ctx) => result(await escalateRunQuestionChecked(ctx.store, ctx.sessionId, args, ctx.now(), githubPullStates(ctx.store))),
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
