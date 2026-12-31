// D77 build 2: what the gateway sends, read from the kernel's own records. Every decision that waits for the owner is a
// `Card`, named by a decision ref that never leaves the Mac (a button carries only its message's nonce, §5):
//
//   approval:<id>   a pending `approvals` row: a rail-held call, an agent's request, a run's question (28o), a lane's
//                   question or a lane's scope hold (S5 and D79: both are kernel-held cards on Loomwright 18.15.0+),
//                   a health kill (D70) or a cockpit Ask (lc-2)
//   away:<event>    the away ask (D51), the `away_ask_posted` event of the current away period
//   outcome:<event> one outcome line (C11): a cockpit run's `loomwright_action_ended`
//
// The card's kind decides what buttons it may get. Fail closed (§4.6): a kind this module does not know, a card that
// needs a form (a crew create or update, which can take the owner's tracker ticks, `ownerGrant`), or one the owner
// could not judge in full here gets text and "Open in Studio", never buttons. `CARD_KINDS` and `cardKindOf` are pinned
// against every `requestApproval` call site and the rail's hold by `gateway.test.ts`, so a new kind is a red test.
//
// Everything read here is untrusted data (invariant 3): it is only ever shown, as literal text.
import { resolve } from "node:path";
import { projectOfLaneRun } from "../loomwright/removed-project.js";
import { BROWSER_MODEL_CARD_SOURCE, OWNER_GRANT_ACTIONS, OWNER_MODE_ACTIONS, alwaysRefusal, approvalView, getApproval, heldChoicesOf, DISK_CLEAN_CARD_SOURCE, EMAIL_SEND_CARD_SOURCE, HEALTH_KILL_CARD_SOURCE, KERNEL_HELD_CARD_SOURCE, LIMIT_STOP_CARD_SOURCE, LANE_QUESTION_CARD_SOURCE, LANE_WATCHDOG_CARD_SOURCE, MANAGER_ESCALATION_CARD_SOURCE, RUN_LOGIN_CARD_SOURCE, RUN_STALL_CARD_SOURCE, SETUP_APPROVAL_CARD_SOURCE, STEP_LOOP_CARD_SOURCE } from "../approvals/store.js";
import type { ApprovalRow, ApprovalView } from "../approvals/store.js";
import { ESCALATED_EVENT, questionSettings, runContextOf } from "../automate/question-routing.js";
import { AWAY_ASK_POSTED, readOwnerSeen } from "../console/away.js";
import { pauseOrigin } from "../console/pause.js";
import { SCOPE_HOLD_ID } from "../loomwright/lanes.js";
import { projectManager } from "../loomwright/project-crew.js";
import { ownerQuestionsOf } from "../sessions/owner-question.js";
import type { OwnerQuestion } from "../sessions/owner-question.js";
import type { Store } from "../store/store.js";

/** Every kind of approval card the gateway knows, and the one it never maps (`unknown`). */
export const CARD_KINDS = [
  "rail_call",
  "agent_request",
  "playbook_enable",
  "crew_grant",
  "owner_question",
  "lane_question",
  "scope_hold",
  "health_kill",
  "disk_clean",
  "email_send",
  "setup_approval",
  "browser_model",
  "cockpit_action",
  "lane_watchdog",
  "run_stall",
  "run_step_loop",
  "run_login",
  "limit_stop",
  "manager_escalation",
  "unknown",
] as const;
export type CardKind = (typeof CARD_KINDS)[number];

/** The kinds that are sent as text and "Open in Studio" only, whatever their size: a form (§4.6), an email (D220), a setup change (D304), a pick of a model (D319), or a kind not known. */
export const TEXT_ONLY_KINDS: readonly CardKind[] = Object.freeze(["crew_grant", "email_send", "setup_approval", "browser_model", "unknown"]);

/** One answer an approval-style card takes: its label and the decision it makes. */
export interface CardChoice {
  readonly label: string;
  readonly decision: "once" | "always" | "deny";
  /** D50: a playbook enable's Draft or Live, only on `once`. */
  readonly mode?: "draft" | "live";
  /** The away ask's Keep running: no approval is decided, the owner is marked seen. */
  readonly keep?: true;
}

/** The context lines every message of a card starts with: what it is and where it came from (§4.1). */
export interface CardContext {
  readonly title: string;
  readonly lines: readonly string[];
}

interface CardBase {
  readonly ref: string;
  readonly kind: CardKind | "away" | "outcome";
  readonly context: CardContext;
  /** When the card was held (the timer's clock starts here, or at the Manager's escalation in auto mode, D65). */
  readonly heldAt: string;
}

/** A card answered by one choice: an approval of any non-question kind, or the away ask. */
export interface ChoiceCard extends CardBase {
  readonly shape: "choices";
  /** What the owner would approve, in full: the payload, the display text, the Manager's explanation. */
  readonly body: readonly string[];
  readonly choices: readonly CardChoice[];
}

/** A run's or a lane's question card: 1-4 questions, answered as a whole (`checkOwnerAnswers`). */
export interface QuestionCard extends CardBase {
  readonly shape: "questions";
  readonly questions: readonly OwnerQuestion[];
  /** Fields of the payload besides the questions (a lane's "introduced by this PR" fact), shown as data. */
  readonly extras: readonly string[];
  /** Whether Other (a typed answer) is offered: only when the kernel would take one (`other_refused` absent, D85). */
  readonly otherOffered: boolean;
}

/** A card the gateway shows as text only (§4.6), and why. */
export interface TextCard extends CardBase {
  readonly shape: "text";
  readonly body: readonly string[];
  readonly reason: "form" | "email" | "setup" | "pick" | "unknown_kind";
}

/** One outcome line (C11): no answer, no buttons. */
export interface OutcomeCard extends CardBase {
  readonly shape: "line";
  readonly line: string;
}

export type Card = ChoiceCard | QuestionCard | TextCard | OutcomeCard;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The kind of approval card `view` is. Pure over the view; `requested` is its `approval_requested` event's `source`. */
export function cardKindOf(view: Pick<ApprovalView, "payload" | "requesting_session">, requestedSource: unknown): CardKind {
  const payload = view.payload;
  const questions = ownerQuestionsOf(payload);
  const source = isRecord(payload) ? payload.source : undefined;
  if (questions !== undefined) {
    if (source === LANE_QUESTION_CARD_SOURCE) return isRecord(payload) && payload.tool_use_id === SCOPE_HOLD_ID ? "scope_hold" : "lane_question";
    return view.requesting_session === null ? "unknown" : "owner_question";
  }
  if (view.requesting_session === null) {
    if (source === HEALTH_KILL_CARD_SOURCE) return "health_kill";
    if (source === DISK_CLEAN_CARD_SOURCE) return "disk_clean";
    if (source === EMAIL_SEND_CARD_SOURCE) return "email_send";
    if (source === SETUP_APPROVAL_CARD_SOURCE) return "setup_approval";
    if (source === BROWSER_MODEL_CARD_SOURCE) return "browser_model";
    if (source === LANE_WATCHDOG_CARD_SOURCE) return "lane_watchdog";
    if (source === RUN_STALL_CARD_SOURCE) return "run_stall";
    if (source === STEP_LOOP_CARD_SOURCE) return "run_step_loop";
    if (source === RUN_LOGIN_CARD_SOURCE) return "run_login";
    if (source === LIMIT_STOP_CARD_SOURCE) return "limit_stop";
    if (source === MANAGER_ESCALATION_CARD_SOURCE) return "manager_escalation";
    if (source === KERNEL_HELD_CARD_SOURCE) return "cockpit_action";
    return "unknown";
  }
  if (requestedSource === "tool") return "agent_request";
  if (requestedSource === "rail" && isRecord(payload) && typeof payload.tool === "string") {
    if ((OWNER_MODE_ACTIONS as readonly string[]).includes(payload.tool)) return "playbook_enable";
    if ((OWNER_GRANT_ACTIONS as readonly string[]).includes(payload.tool)) return "crew_grant";
    return "rail_call";
  }
  return "unknown";
}

/** Approval `id`'s `approval_requested` event's `source` (`rail` or `tool`), or undefined. */
function requestedSource(store: Store, id: number): unknown {
  return store
    .prepare<[number], unknown>("SELECT json_extract(payload_json, '$.source') FROM events WHERE kind = 'approval_requested' AND json_extract(payload_json, '$.id') = ? ORDER BY id LIMIT 1")
    .pluck()
    .get(id);
}

/** The latest Manager escalation (D65) for approval `row`: a run's question or approval by `approval_id`, a lane card by its lane and question. */
export function escalationOf(store: Store, row: Pick<ApprovalRow, "id" | "payload_json">): { readonly at: string; readonly ground: string | null; readonly reason: string } | undefined {
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    payload = undefined;
  }
  const lane = isRecord(payload) && payload.source === LANE_QUESTION_CARD_SOURCE ? payload : undefined;
  const found =
    lane === undefined
      ? store
          .prepare<[string, number], { at: string; payload_json: string }>(`SELECT at, payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ? ORDER BY id DESC LIMIT 1`)
          .get(ESCALATED_EVENT, row.id)
      : store
          .prepare<[string, unknown, unknown, unknown], { at: string; payload_json: string }>(
            `SELECT at, payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.run_id') = ? AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ? ORDER BY id DESC LIMIT 1`,
          )
          .get(ESCALATED_EVENT, lane.parent_run_id, lane.lane, lane.tool_use_id);
  if (found === undefined) return undefined;
  const p = JSON.parse(found.payload_json) as { ground?: unknown; reason?: unknown };
  return { at: found.at, ground: typeof p.ground === "string" ? p.ground : null, reason: typeof p.reason === "string" ? p.reason : "" };
}

/**
 * D65: whether question card `row` belongs to an auto-mode project whose Manager answers first: the run session's
 * project (or a lane card's run's checkout, a saved project) has a Manager and auto mode on. Such a question goes out
 * only once the Manager escalates it. An approval card is always the owner's, so this is false for it.
 */
export function managerAnswersFirst(store: Store, row: Pick<ApprovalRow, "requesting_session" | "payload_json">): boolean {
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    return false;
  }
  if (ownerQuestionsOf(payload) === undefined) return false;
  let workspaceId: number | undefined;
  if (row.requesting_session !== null) {
    const ctx = runContextOf(store, row.requesting_session);
    workspaceId = "error" in ctx ? undefined : ctx.workspaceId;
  } else if (isRecord(payload) && typeof payload.lane_run === "number") {
    const ws = projectOfLaneRun(store, payload.lane_run);
    workspaceId = ws === undefined || projectManager(store, ws.id) === undefined ? undefined : ws.id;
  }
  return workspaceId !== undefined && questionSettings(store, workspaceId)?.auto_mode === true;
}

/** Where a card came from: the session and its checkout, or the lane, or the kernel. */
function originLines(store: Store, view: ApprovalView): string[] {
  const lines: string[] = [];
  const p = isRecord(view.payload) ? view.payload : {};
  if (p.source === LANE_QUESTION_CARD_SOURCE) {
    lines.push(`From: ${view.requesting_agent}, run ${String(p.parent_run_id)}, lane ${String(p.lane)}`);
  } else if (view.requesting_session === null) {
    lines.push(`From: ${view.requesting_agent} (held by the kernel, no session)`);
  } else {
    const cwd = store.prepare<[number], string | null>("SELECT cwd FROM sessions WHERE id = ?").pluck().get(view.requesting_session);
    lines.push(`From: ${view.requesting_agent}, session ${view.requesting_session}${typeof cwd === "string" && cwd !== "" ? ` in ${cwd}` : ""}`);
  }
  if (view.playbook !== null) lines.push(`Playbook: ${view.playbook.slug ?? "unknown"}${view.playbook.version === null ? "" : ` v${view.playbook.version}`}`);
  return lines;
}

/** The choices a non-question approval takes, as the app offers them. */
function choicesOf(store: Store, kind: CardKind, row: ApprovalRow): CardChoice[] {
  // D107: a kernel-held card's two answers come from the one table the app draws too.
  const held = heldChoicesOf(row);
  if (held !== undefined) return held.map((c) => ({ label: c.label, decision: c.decision }));
  if (kind === "playbook_enable") return [{ label: "Allow: Draft", decision: "once", mode: "draft" }, { label: "Allow: Live", decision: "once", mode: "live" }, { label: "Deny", decision: "deny" }];
  const always = alwaysRefusal(store, row) === undefined ? [{ label: "Always (this playbook)", decision: "always" as const }] : [];
  return [{ label: "Allow once", decision: "once" }, ...always, { label: "Deny", decision: "deny" }];
}

/** The payload as the owner would approve it: pretty JSON, whole. */
function payloadLines(view: ApprovalView): string[] {
  const text = typeof view.payload === "string" ? view.payload : JSON.stringify(view.payload, null, 2);
  return ["What you would approve:", text];
}

/** An email card away from the Mac (the owner's choice, D212): the mailbox it goes from (D226), who it goes to and its subject, never its text or the service's words about it. */
function emailLines(view: ApprovalView): string[] {
  const email = isRecord(view.payload) && isRecord(view.payload.email) ? view.payload.email : {};
  const mailbox = isRecord(view.payload) && typeof view.payload.mailbox === "string" ? [`From: ${view.payload.mailbox}`] : [];
  const line = (label: string, v: unknown): string[] => (Array.isArray(v) && v.length > 0 ? [`${label}: ${v.map(String).join(", ")}`] : []);
  return [...mailbox, ...line("To", email.to), ...line("Cc", email.cc), ...line("Bcc", email.bcc), `Subject: ${typeof email.subject === "string" && email.subject !== "" ? email.subject : "(none)"}`];
}

/** The card for pending approval `id`, or `undefined` when it is not pending (or gone). */
export function approvalCard(store: Store, id: number): Card | undefined {
  const row = getApproval(store, id);
  if (row === undefined || row.status !== "pending") return undefined;
  const view = approvalView(store, row);
  const kind = cardKindOf(view, requestedSource(store, id));
  const ref = `approval:${id}`;
  const questions = ownerQuestionsOf(view.payload);
  const escalation = escalationOf(store, row);
  const escalated = escalation === undefined ? [] : [escalation.ground === "explain_approval" ? `The Manager's explanation: ${escalation.reason}` : `The Manager handed this to you${escalation.ground === null ? "" : ` (${escalation.ground.replaceAll("_", " ")})`}: ${escalation.reason}`];
  const context: CardContext = { title: questions === undefined ? `Approval: ${view.action}` : /^Question:/.test(view.action) ? view.action : `Question: ${view.action}`, lines: [...originLines(store, view), ...escalated] };
  if (kind === "email_send") return { ref, kind, context, heldAt: view.requested_at, shape: "text", body: emailLines(view), reason: "email" };
  // D304: away from the Mac it only says that something waits, and where to answer it.
  if (kind === "setup_approval") return { ref, kind, context, heldAt: view.requested_at, shape: "text", body: ["Studio shows what changed. Only a press there approves it."], reason: "setup" };
  // Stopping a process that looks stuck is for a press on its card, where the owner can ask what it is (D318).
  if (kind === "health_kill" && isRecord(view.payload) && view.payload.stuck === true) return { ref, kind, context, heldAt: view.requested_at, shape: "text", body: view.display === undefined ? [] : [view.display], reason: "pick" };
  if (kind === "browser_model") return { ref, kind, context, heldAt: view.requested_at, shape: "text", body: view.display === undefined ? [] : [view.display], reason: "pick" };
  if (TEXT_ONLY_KINDS.includes(kind)) {
    return { ref, kind, context, heldAt: view.requested_at, shape: "text", body: [...payloadLines(view), ...(view.display === undefined ? [] : [view.display])], reason: kind === "crew_grant" ? "form" : "unknown_kind" };
  }
  if (questions !== undefined) {
    const p = isRecord(view.payload) ? view.payload : {};
    const known = new Set(["kind", "tool", "questions", "source", "lane_run", "parent_run_id", "lane", "tool_use_id", "hold_key"]);
    const extras = Object.keys(p)
      .filter((k) => !known.has(k))
      .map((k) => `${k}: ${typeof p[k] === "string" ? (p[k] as string) : JSON.stringify(p[k], null, 2)}`);
    return { ref, kind, context, heldAt: view.requested_at, shape: "questions", questions, extras, otherOffered: view.other_refused === undefined };
  }
  return { ref, kind, context, heldAt: view.requested_at, shape: "choices", body: [...payloadLines(view), ...(view.display === undefined ? [] : [view.display])], choices: choicesOf(store, kind, row) };
}

/** The current away period's ask, while its pause has not landed: its event id, when it was asked and when work pauses. */
export function liveAwayAsk(store: Store): { readonly id: number; readonly at: string; readonly seenAt: string; readonly pauseAt: string } | undefined {
  const seen = readOwnerSeen(store.dataDir);
  if (seen === undefined || pauseOrigin(store) === "away") return undefined;
  const row = store
    .prepare<[string, string], { id: number; at: string; pause_at: unknown }>(
      `SELECT id, at, json_extract(payload_json, '$.pause_at') AS pause_at FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.seen_at') = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(AWAY_ASK_POSTED, seen);
  return row === undefined || typeof row.pause_at !== "string" ? undefined : { id: row.id, at: row.at, seenAt: seen, pauseAt: row.pause_at };
}

/** The away ask's card (§4.5), while it is live. */
export function awayCard(store: Store, eventId: number): Card | undefined {
  const ask = liveAwayAsk(store);
  if (ask === undefined || ask.id !== eventId) return undefined;
  return {
    ref: `away:${eventId}`,
    kind: "away",
    context: { title: "Scheduled work will pause while you are away", lines: [] },
    heldAt: ask.at,
    shape: "choices",
    body: [`Studio last saw you at ${ask.seenAt}. Scheduled work pauses at ${ask.pauseAt} unless you act first.`, "Keep running counts as you being here. Once paused, only Unpause or Resume releases it."],
    choices: [{ label: "Keep running", decision: "once", keep: true }],
  };
}

/** The outcome line for a cockpit run's `loomwright_action_ended` event `eventId`, or `undefined` when it is not one. */
export function outcomeCard(store: Store, eventId: number): Card | undefined {
  const e = store.prepare<[number], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE id = ? AND kind = 'loomwright_action_ended'").get(eventId);
  if (e === undefined) return undefined;
  const p = JSON.parse(e.payload_json) as { run_id?: unknown; status?: unknown };
  const run =
    typeof p.run_id === "number"
      ? store.prepare<[number], { action: string; outcome: string | null; path: string | null }>("SELECT r.action, r.outcome, w.path FROM loomwright_action_runs r LEFT JOIN saved_workspaces w ON w.id = r.workspace_id WHERE r.id = ?").get(p.run_id)
      : undefined;
  const status = typeof p.status === "string" ? p.status : "ended";
  const what = run === undefined ? "A Loomwright run" : `Loomwright ${run.action}${run.path === null ? "" : ` in ${run.path}`}`;
  const outcome = run?.outcome === null || run?.outcome === undefined ? "" : `: ${run.outcome.split("\n")[0] ?? ""}`;
  return { ref: `outcome:${eventId}`, kind: "outcome", context: { title: "Run ended", lines: [] }, heldAt: e.at, shape: "line", line: `${what} ended, ${status}${outcome}` };
}

/** The card a decision ref names now, or `undefined` once it is no longer waiting (decided, withdrawn, gone). */
export function cardOf(store: Store, ref: string): Card | undefined {
  const m = /^(approval|away|outcome):([1-9]\d{0,15})$/.exec(ref);
  if (m === null) return undefined;
  const id = Number(m[2]);
  if (m[1] === "approval") return approvalCard(store, id);
  if (m[1] === "away") return awayCard(store, id);
  return outcomeCard(store, id);
}
