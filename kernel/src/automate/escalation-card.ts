// D96: a Manager's escalation of a run question that has no card becomes the owner's card, never a notification alone.
//
// Live, 2026-12-14 16:39:42Z, run automate-2026-12-09-005520: Manager session 601 escalated coordinator 600's stop
// question (defer or drop L18) with `kernel_run_question_escalate`, `approval_id: null` (event 122534). A stop question
// and a lane question with no card have nothing in Approvals, so the escalation was notification 402 alone, and the run
// waited on an owner who had no card to act on. Now such an escalation holds ONE kernel card (`source:
// "manager-escalation"`, no requesting session) that shows the question as the run wrote it, the Manager's
// recommendation, why it left it, and the evidence it read (each quote checked verbatim, as an answer's citations are).
//
// - **A stop question** (`session`): Approve sends the Manager's recommendation to the stopped session as the owner's
//   reply (the Reply route's continuation, `continuePayloadOf` + `runReplyPrompt`), so the run goes on; with no
//   recommendation, Approve sends nothing. Deny sends nothing. Either way the owner can still Reply in words on Tasks.
// - **A lane question with no card** (`lane`): the card carries the same lines; the owner answers on the Lanes page,
//   and the card closes once the question is settled (Approve or Deny sends nothing: a lane's answer is one of its own
//   options, chosen there).
// - **Withdrawn** by the kernel when the question moved on without the card: a later run session carries the run, a
//   continuation of the session is queued (the owner's Reply), or the lane's question is settled.
// - One pending card per question: a second escalation of the same question names the card it already has.
//
// The card's decision is the owner's (invariant 3): the Manager never decides it, and a reply sent on Approve is
// recorded `run_reply_sent` with `by: "owner"` and the card. Every other card escalation (an owner-question card, an
// approval explained) already has its card and is unchanged. D91's run-stall net counts this card as pending for the
// run (`run_id` in its payload), so the two never both ask.
import { MANAGER_ESCALATION_CARD_SOURCE, requestApproval } from "../approvals/store.js";
import { SCOPE_HOLD_ID } from "../loomwright/lanes.js";
import { appendEvent } from "../loop/internal.js";
import { enqueueEvent } from "../loop/queue.js";
import type { Store } from "../store/index.js";
import { AUTOMATE_RUN_KEY, continuationQueued, continuePayloadOf, laterRunSessionOf, runLaunchOf, runReplyPrompt } from "./run-sessions.js";
import { laneQuestionSettled } from "./stale-run-wake.js";

export const ESCALATION_CARD_SOURCE = MANAGER_ESCALATION_CARD_SOURCE;
export const ESCALATION_SETTLED_EVENT = "manager_escalation_settled";
/** The most characters of the run's question the card shows. */
const MAX_QUESTION_SHOWN = 2_500;
/** The card's whole display. */
const MAX_DISPLAY = 6_000;

/** The question an escalation names that has no card of its own. */
export type EscalationTarget =
  | { readonly kind: "stop"; readonly session: number }
  | { readonly kind: "lane"; readonly lane_run: number; readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string };

export interface EscalationCardInput {
  readonly manager: string;
  readonly workspace_id: number;
  readonly run_id: string;
  readonly checkout: string;
  readonly target: EscalationTarget;
  /** The question as the run wrote it (data). */
  readonly question: string;
  readonly reason: string;
  readonly ground: string | null;
  readonly recommendation?: string;
  readonly evidence: readonly { readonly file: string; readonly quote: string }[];
}

/** The target's match in a card payload: the session, or the lane question. */
function sameTarget(payload: Record<string, unknown>, t: EscalationTarget): boolean {
  const pt = payload.target as Record<string, unknown> | undefined;
  if (typeof pt !== "object" || pt === null || pt.kind !== t.kind) return false;
  return t.kind === "stop" ? pt.session === t.session : pt.lane_run === t.lane_run && pt.lane === t.lane && pt.tool_use_id === t.tool_use_id;
}

/** Pending escalation cards, with their payloads. */
function pendingCards(store: Store): { readonly id: number; readonly action: string; readonly payload: Record<string, unknown> }[] {
  return store
    .prepare<[string], { id: number; action: string; payload_json: string }>(
      "SELECT id, action, payload_json FROM approvals WHERE status = 'pending' AND requesting_session IS NULL AND json_valid(payload_json) AND json_extract(payload_json, '$.source') = ? ORDER BY id",
    )
    .all(ESCALATION_CARD_SOURCE)
    .map((r) => ({ id: r.id, action: r.action, payload: JSON.parse(r.payload_json) as Record<string, unknown> }));
}

/** The pending escalation card of `target`, if any. */
export function openEscalationCard(store: Store, target: EscalationTarget): number | undefined {
  return pendingCards(store).find((c) => sameTarget(c.payload, target))?.id;
}

/** Text from the run, made single-spaced and bounded (data, shown as written). */
function shown(text: string, max: number): string {
  const t = text.replace(/\r/g, "").trim();
  return t.length > max ? `${t.slice(0, max)} …` : t;
}

/** The card's display. Pure. */
export function escalationDisplay(i: EscalationCardInput): string {
  const where = i.target.kind === "stop" ? `session ${i.target.session}'s last words` : `lane ${i.target.lane}'s question`;
  const decide =
    i.target.kind === "lane"
      ? ["Answer it on the Lanes page (one of its own options). Approve or Deny here sends nothing; the card closes once the lane's question is answered."]
      : i.recommendation === undefined
        ? ["The Manager gives no recommendation: answer it with Reply on the run's card in Tasks. Approve or Deny here sends nothing."]
        : ["Approve: the kernel sends the Manager's recommendation to the run as your reply, and the run goes on.", "Deny: nothing is sent; answer it with Reply on the run's card in Tasks."];
  const head = [
    `${i.manager} left this run question for you${i.ground === null ? "" : ` (${i.ground})`}.`,
    `Run: ${i.run_id} in ${i.checkout}`,
    i.recommendation === undefined ? "Recommendation: none." : `Recommendation: ${i.recommendation}`,
    `Why it is yours: ${shown(i.reason, 1_500)}`,
    i.evidence.length === 0 ? "Evidence: the Manager cited nothing." : "Evidence the Manager read (each quote checked verbatim by the kernel):",
    ...i.evidence.map((e) => `- ${e.file}: "${shown(e.quote, 400)}"`),
    ...decide,
    `The question, as ${where} put it:`,
  ];
  const fixed = head.join("\n").length + 1;
  return [...head, shown(i.question, Math.max(200, Math.min(MAX_QUESTION_SHOWN, MAX_DISPLAY - fixed)))].join("\n").slice(0, MAX_DISPLAY);
}

/** Hold the escalation's card (or name the one the question already has). Answers its id and whether it is new. */
export function requestEscalationCard(store: Store, i: EscalationCardInput, now: Date): { readonly id: number; readonly created: boolean } {
  const existing = openEscalationCard(store, i.target);
  if (existing !== undefined) return { id: existing, created: false };
  const what = i.target.kind === "stop" ? "its coordinator's question" : `lane ${i.target.lane}'s question`;
  const card = requestApproval(
    store,
    {
      agent: i.manager,
      sessionId: null,
      action: `Run ${i.run_id}: ${what} needs you (${i.manager} recommends ${i.recommendation === undefined ? "nothing" : JSON.stringify(shown(i.recommendation, 60))})`.slice(0, 200),
      payload: {
        source: ESCALATION_CARD_SOURCE,
        workspace_id: i.workspace_id,
        run_id: i.run_id,
        checkout: i.checkout,
        target: i.target,
        manager: i.manager,
        ground: i.ground,
        reason: i.reason,
        recommendation: i.recommendation ?? null,
        evidence: i.evidence,
      },
      source: "tool",
      notify: false,
      display: escalationDisplay(i),
    },
    now,
  );
  return { id: card.id, created: true };
}

/** Why the card's question no longer waits on it, or `undefined` while it does. */
function movedOn(store: Store, target: EscalationTarget): string | undefined {
  if (target.kind === "lane") return target.tool_use_id === SCOPE_HOLD_ID ? undefined : laneQuestionSettled(store, target.lane_run, target.lane, target.tool_use_id);
  const launch = runLaunchOf(store, target.session);
  if (launch === undefined) return "not_a_run_session";
  const later = laterRunSessionOf(store, target.session, launch);
  if (later !== undefined) return `run_moved_on: session ${later}`;
  if (continuationQueued(store, target.session)) return "reply_queued";
  return undefined;
}

/**
 * One pass: withdraw each pending card whose question moved on, then act once on each decided card not yet settled
 * (`manager_escalation_settled`): an approved stop card with a recommendation sends it as the owner's reply while the
 * session still carries the run; anything else sends nothing. Answers what it did.
 */
export function settleEscalationCards(store: Store, now: Date): { readonly approval_id: number; readonly outcome: string }[] {
  const at = now.toISOString();
  const out: { approval_id: number; outcome: string }[] = [];
  for (const c of pendingCards(store)) {
    const target = c.payload.target as EscalationTarget;
    const why = movedOn(store, target);
    if (why === undefined) continue;
    store.transaction(() => {
      if (store.prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = 'kernel', decided_at = ? WHERE id = ? AND status = 'pending'").run(at, c.id).changes !== 1) return;
      appendEvent(store, "approval_decided", { sessionId: null, taskId: null }, { id: c.id, decision: "deny", by: "kernel", action: c.action, withdrawn_question: why }, at);
      appendEvent(store, ESCALATION_SETTLED_EVENT, { sessionId: null, taskId: null }, { approval_id: c.id, outcome: "withdrawn", why }, at);
      out.push({ approval_id: c.id, outcome: "withdrawn" });
    });
  }
  const decided = store
    .prepare<[string, string], { id: number; status: string; decided_by: string | null; payload_json: string }>(
      `SELECT a.id, a.status, a.decided_by, a.payload_json FROM approvals a WHERE a.status != 'pending' AND a.requesting_session IS NULL AND json_valid(a.payload_json)
         AND json_extract(a.payload_json, '$.source') = ?
         AND NOT EXISTS (SELECT 1 FROM events e WHERE e.kind = ? AND json_extract(e.payload_json, '$.approval_id') = a.id) ORDER BY a.id`,
    )
    .all(ESCALATION_CARD_SOURCE, ESCALATION_SETTLED_EVENT);
  for (const row of decided) {
    store.transaction(() => {
      const p = JSON.parse(row.payload_json) as { target: EscalationTarget; recommendation: string | null; run_id: string; checkout: string };
      let outcome = "left";
      let queueId: number | undefined;
      // The reply is the stored recommendation exactly, the string the card showed (no re-trim or cut here).
      if (row.status === "approved" && p.target.kind === "stop" && typeof p.recommendation === "string" && p.recommendation !== "") {
        const launch = runLaunchOf(store, p.target.session);
        if (launch === undefined || movedOn(store, p.target) !== undefined) outcome = "moved_on";
        else {
          const payload = { agent: launch.agent, [AUTOMATE_RUN_KEY]: continuePayloadOf(launch, p.target.session, runReplyPrompt(p.recommendation)) };
          queueId = enqueueEvent(store, { kind: "message", payload, sourceRef: `lw-escalation-reply:${row.id}` }, now).id;
          appendEvent(store, "run_reply_sent", { sessionId: p.target.session, taskId: null }, { run_id: p.run_id, checkout: p.checkout, queue_id: queueId, chars: p.recommendation.length, by: "owner", approval_id: row.id }, at);
          outcome = "replied";
        }
      }
      appendEvent(store, ESCALATION_SETTLED_EVENT, { sessionId: null, taskId: null }, { approval_id: row.id, outcome, decided_by: row.decided_by, ...(queueId === undefined ? {} : { queue_id: queueId }) }, at);
      out.push({ approval_id: row.id, outcome });
    });
  }
  return out;
}
