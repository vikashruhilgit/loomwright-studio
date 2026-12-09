// S1 (owner, 2026-12-09): an owner-question card that mirrors a lane's question is answered to that lane by the kernel.
//
// A lane of a parallel run (D60) asks through Loomwright's lane inbox. Its coordinator sometimes asks the owner the same
// question again as its own `AskUserQuestion` card (28o). The owner's answer on that card went back to the coordinator
// only, and the coordinator can't pass it on: `lane-answer` reads its answer from stdin, and the kernel's policy refuses
// a pipe, a redirect or a heredoc (seen live: card #108, run automate-2026-12-09-005520). So when such a card is
// approved, the kernel delivers the answer itself through the owner's own lane path (`answerLane`: `lane-answer`, with
// the coordinator's lane command env), the same route the Lanes tab buttons take, with the card's note.
//
// Which lane question a card mirrors: the card's session runs in the checkout of an open linked run (`lane_runs`), the
// card asks one single-select question, and exactly one pending question in that run's lane inbox has the card's header,
// the same option labels and its question text (the whole card text, or quoted in it). A scope hold is never one: its re-gate is the
// coordinator's own `lane-scope-decide`, which needs no stdin (D63). Anything else is no mirror, and nothing is sent.
//
// Exactly once, whichever surface answers first: a card is delivered at most once (a `lane_card_delivery` event claims it
// before Loomwright runs), `answerLane` sends only to a question still pending in Loomwright's inbox, and Loomwright
// refuses a second answer to one question itself. A question the Lanes tab (or the Manager's lane path, D64) answered
// first is reported as already answered, with who answered it. Who answered the card is recorded on `lane_answered`
// (`by`: the approval's `decided_by`, the owner or the Manager; `client`; `approval_id`). Mechanism only (invariant 1):
// the kernel never picks an answer; it carries the one the owner (or the Manager the owner allowed) chose. Everything
// read from Loomwright or the card is data (invariant 3).

import { getApproval, ownerAnswersOf } from "../approvals/store.js";
import { appendEvent } from "../loop/internal.js";
import { MAX_NOTIFICATION_BODY, MAX_NOTIFICATION_TITLE, recordNotification } from "../notifications/record.js";
import { resolvedPath } from "../protected-paths.js";
import { ownerQuestionsOf } from "../sessions/owner-question.js";
import type { OwnerQuestion } from "../sessions/owner-question.js";
import type { Store } from "../store/store.js";
import { LANE_QUESTION_NOTIFIED_EVENT, answerLane } from "./lane-view.js";
import type { LaneAnswerDeps } from "./lane-view.js";
import { SCOPE_HOLD_ID, laneInbox, runScript } from "./lanes.js";
import type { LaneQuestion } from "./lanes.js";
import { openLaneRuns } from "./lane-watch.js";
import type { LaneRunRow } from "./lane-watch.js";

/** The event that claims a card's delivery (once per approval, ever) and records what it came to. */
export const LANE_CARD_DELIVERY_EVENT = "lane_card_delivery";
/** The notification source when a mirrored card's answer could not be delivered. */
export const LANE_CARD_SOURCE = "kernel:lane-card";

/** What a card's answer came to. */
export type CardDelivery =
  | { readonly kind: "not_mirrored" }
  | { readonly kind: "delivered"; readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string; readonly line: string }
  | { readonly kind: "already_answered"; readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string; readonly by: string | null; readonly label: string | null }
  | { readonly kind: "ambiguous"; readonly lanes: readonly string[] }
  | { readonly kind: "failed"; readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string; readonly message: string }
  | { readonly kind: "unreadable"; readonly message: string };

/** The deps of a delivery: the lane path's, without who answered (read from the approval itself). */
export type CardDeliveryDeps = Omit<LaneAnswerDeps, "by" | "client" | "approvalId">;

/** Whether two label lists hold the same labels. Pure. */
function sameLabels(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((v, i) => v === y[i]);
}

/**
 * The candidates among `qs` that `card` mirrors: the same header, the same option labels, and the lane's question text,
 * either as the whole card text or quoted in it (a coordinator may say which lane asks). Header and labels alone are not
 * enough: the coordinator may ask the same gate about its own work. An exact text wins over a quoted one. Pure.
 */
export function mirroredOf<T extends { readonly header: string | null; readonly question: string | null; readonly options: readonly string[] }>(card: OwnerQuestion, qs: readonly T[]): T[] {
  const labels = card.options.map((o) => o.label);
  const same = qs.filter((q) => q.header === card.header && sameLabels(q.options, labels) && q.question !== null && q.question.trim() !== "");
  const exact = same.filter((q) => q.question === card.question);
  if (exact.length > 0) return exact;
  return same.filter((q) => card.question.includes((q.question as string).trim()));
}

/** The recorded outcome of an earlier delivery of card `approvalId`, if any. */
function priorDelivery(store: Store, approvalId: number): Record<string, unknown> | undefined {
  const p = store
    .prepare<[string, number], string>(`SELECT payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ? ORDER BY id DESC LIMIT 1`)
    .pluck()
    .get(LANE_CARD_DELIVERY_EVENT, approvalId);
  return p === undefined ? undefined : (JSON.parse(p) as Record<string, unknown>);
}

/** The last accepted answer to lane question `toolUseId` of `lane` in linked run `r`, from `lane_answered`. */
function answeredBefore(store: Store, r: LaneRunRow, lane: string, toolUseId: string): { readonly by: string | null; readonly label: string | null } | undefined {
  const p = store
    .prepare<[number, string, string], string>(
      `SELECT payload_json FROM events WHERE kind = 'lane_answered' AND json_extract(payload_json, '$.lane_run') = ?
         AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ?
         AND json_extract(payload_json, '$.ok') = 1 ORDER BY id DESC LIMIT 1`,
    )
    .pluck()
    .get(r.id, lane, toolUseId);
  if (p === undefined) return undefined;
  const e = JSON.parse(p) as { by?: unknown; label?: unknown };
  return { by: typeof e.by === "string" ? e.by : null, label: typeof e.label === "string" ? e.label : null };
}

/** The questions of linked run `r` the kernel notified (`lane_question_notified`), as data. */
function notifiedQuestions(store: Store, r: LaneRunRow): { readonly lane: string; readonly tool_use_id: string; readonly header: string | null; readonly question: string | null; readonly options: readonly string[] }[] {
  const rows = store
    .prepare<[string, number], string>(`SELECT payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id`)
    .pluck()
    .all(LANE_QUESTION_NOTIFIED_EVENT, r.id);
  const out: { lane: string; tool_use_id: string; header: string | null; question: string | null; options: string[] }[] = [];
  for (const p of rows) {
    const e = JSON.parse(p) as Record<string, unknown>;
    if (typeof e.lane !== "string" || typeof e.tool_use_id !== "string" || e.tool_use_id.startsWith(SCOPE_HOLD_ID)) continue;
    const options = Array.isArray(e.options) ? e.options.filter((o): o is string => typeof o === "string") : [];
    out.push({ lane: e.lane, tool_use_id: e.tool_use_id, header: typeof e.header === "string" ? e.header : null, question: typeof e.question === "string" ? e.question : null, options });
  }
  return out;
}

/** The decision's channel (`app`, `cli`), from its `approval_decided` event, when recorded. */
function clientOf(store: Store, approvalId: number): string | undefined {
  const c = store
    .prepare<[number], string | null>(`SELECT json_extract(payload_json, '$.client') FROM events WHERE kind = 'approval_decided' AND json_extract(payload_json, '$.id') = ? ORDER BY id DESC LIMIT 1`)
    .pluck()
    .get(approvalId);
  return typeof c === "string" ? c : undefined;
}

/** Record the outcome of card `approvalId` (and, when the owner must act, one notification) in one transaction. */
function record(store: Store, approvalId: number, sessionId: number, out: CardDelivery, at: Date, notice?: { readonly title: string; readonly body: string }): CardDelivery {
  store.transaction(() => {
    appendEvent(store, LANE_CARD_DELIVERY_EVENT, { sessionId, taskId: null }, { approval_id: approvalId, ...out }, at.toISOString());
    if (notice !== undefined) {
      recordNotification(store, { source: LANE_CARD_SOURCE, title: notice.title.slice(0, MAX_NOTIFICATION_TITLE), body: notice.body.slice(0, MAX_NOTIFICATION_BODY), sessionId }, at);
    }
  });
  return out;
}

/**
 * Deliver approved owner-question card `approvalId` to the lane question it mirrors, if it mirrors one (see the header).
 * Never throws for Loomwright's or the store's sake: an unreadable inbox or a refused answer is an outcome, told to the
 * owner by one notification. A card already delivered is never sent again; its outcome is answered instead.
 */
export async function deliverCardAnswer(store: Store, approvalId: number, deps: CardDeliveryDeps): Promise<CardDelivery> {
  const row = getApproval(store, approvalId);
  if (row === undefined || row.status !== "approved" || row.requesting_session === null) return { kind: "not_mirrored" };
  const sessionId = row.requesting_session;
  const questions = ownerQuestionsOf(JSON.parse(row.payload_json) as unknown);
  const card = questions?.length === 1 ? questions[0] : undefined;
  if (card === undefined || card.multiSelect) return { kind: "not_mirrored" };
  const owner = ownerAnswersOf(store, approvalId);
  const label = owner?.answers[card.question];
  if (label === undefined) return { kind: "not_mirrored" };
  const note = owner?.notes?.[card.question];

  const prior = priorDelivery(store, approvalId);
  if (prior !== undefined) {
    if (prior.kind === "delivered" || prior.kind === "claimed") {
      return { kind: "already_answered", parent_run_id: String(prior.parent_run_id), lane: String(prior.lane), tool_use_id: String(prior.tool_use_id), by: row.decided_by, label };
    }
    const { approval_id: _id, ...rest } = prior;
    return rest as unknown as CardDelivery;
  }

  const cwd = store.prepare<[number], string | null>("SELECT cwd FROM sessions WHERE id = ?").pluck().get(sessionId);
  if (typeof cwd !== "string") return { kind: "not_mirrored" };
  let checkout: string;
  try {
    checkout = resolvedPath(cwd);
  } catch {
    return { kind: "not_mirrored" };
  }
  const runs = openLaneRuns(store).filter((r) => r.checkout === checkout);
  if (runs.length === 0) return { kind: "not_mirrored" };

  const exec = deps.run ?? runScript;
  const pending: { readonly r: LaneRunRow; readonly q: LaneQuestion }[] = [];
  const unread: string[] = [];
  for (const r of runs) {
    const install = deps.installOf(r.coordinator_session);
    if (install === undefined) {
      unread.push(`${r.parent_run_id}: the coordinator's Loomwright install is not recorded`);
      continue;
    }
    const inbox = await laneInbox(exec, install, r.checkout, r.parent_run_id);
    if (!inbox.ok) {
      unread.push(`${r.parent_run_id}: ${inbox.reason}`);
      continue;
    }
    for (const q of mirroredOf(card, inbox.questions.filter((x) => x.tool_use_id !== SCOPE_HOLD_ID))) pending.push({ r, q });
  }

  const at = deps.now();
  if (pending.length > 1) {
    const lanes = pending.map((p) => p.q.lane);
    return record(store, approvalId, sessionId, { kind: "ambiguous", lanes }, at, {
      title: `Your answer to "${card.header}" was not sent to a lane`,
      body: `Lanes ${lanes.join(", ")} each ask this same question, so Studio can't tell which one your card answered, and sent it to none. Answer each lane on the Loomwright page, Lanes tab.`,
    });
  }

  if (pending.length === 0) {
    // Answered already (the Lanes tab or the Manager's lane path)? The notified record ties the card to the question.
    for (const r of runs) {
      for (const q of mirroredOf(card, notifiedQuestions(store, r))) {
        const before = answeredBefore(store, r, q.lane, q.tool_use_id);
        if (before !== undefined) {
          return record(store, approvalId, sessionId, { kind: "already_answered", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, by: before.by, label: before.label }, at);
        }
      }
    }
    if (unread.length > 0) {
      const message = unread.join("; ").slice(0, 600);
      return record(store, approvalId, sessionId, { kind: "unreadable", message }, at, {
        title: `Studio couldn't check if your "${card.header}" answer is for a lane`,
        body: `Loomwright's lane inbox couldn't be read (${message}). If a lane asked this question, answer it on the Loomwright page, Lanes tab.`,
      });
    }
    return { kind: "not_mirrored" };
  }

  const { r, q } = pending[0] as { r: LaneRunRow; q: LaneQuestion };
  // The claim: once per card, before Loomwright runs, so a second delivery of this card sends nothing.
  const claimed = store.transaction(() => {
    if (priorDelivery(store, approvalId) !== undefined) return false;
    appendEvent(store, LANE_CARD_DELIVERY_EVENT, { sessionId, taskId: null }, { approval_id: approvalId, kind: "claimed", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id }, at.toISOString());
    return true;
  });
  if (!claimed) return { kind: "already_answered", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, by: row.decided_by, label };

  const client = clientOf(store, approvalId);
  const answered = await answerLane(
    store,
    r.checkout,
    { parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, label, ...(note === undefined ? {} : { note }) },
    { ...deps, by: row.decided_by ?? "owner", approvalId, ...(client === undefined ? {} : { client }) },
  );
  const done = deps.now();
  if (answered.ok) return record(store, approvalId, sessionId, { kind: "delivered", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, line: answered.line }, done);
  if (answered.error === "question_not_pending") {
    const before = answeredBefore(store, r, q.lane, q.tool_use_id);
    return record(store, approvalId, sessionId, { kind: "already_answered", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, by: before?.by ?? null, label: before?.label ?? null }, done);
  }
  return record(store, approvalId, sessionId, { kind: "failed", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, message: answered.message.slice(0, 600) }, done, {
    title: `Your answer didn't reach lane ${q.lane}`,
    body: `Studio sent your "${label}" answer on the "${card.header}" card to lane ${q.lane} of run ${r.parent_run_id}, and Loomwright refused it: ${answered.message.slice(0, 400)}. Answer it again on the Loomwright page, Lanes tab, if the lane still asks.`,
  });
}

/**
 * What the waiting coordinator is told with the answer (added to its annotation), so it doesn't try `lane-answer`
 * itself. `undefined` when the card mirrors no lane question. Pure.
 */
export function cardDeliveryNote(d: CardDelivery): string | undefined {
  switch (d.kind) {
    case "not_mirrored":
      return undefined;
    case "delivered":
      return `Studio delivered this answer to lane ${d.lane}'s question ${d.tool_use_id} itself, through Loomwright's lane-answer (${d.line}). Don't run lane-answer for it.`;
    case "already_answered":
      return `Lane ${d.lane}'s question ${d.tool_use_id} was already answered${d.label === null ? "" : ` ("${d.label}"${d.by === null ? "" : `, by ${d.by}`})`}, so Studio sent this answer nowhere. Don't run lane-answer for it.`;
    case "ambiguous":
      return `Lanes ${d.lanes.join(", ")} ask this same question, so Studio sent this answer to none and asked the owner to answer each lane in the Lanes tab. Don't run lane-answer for it.`;
    case "failed":
      return `Studio tried to deliver this answer to lane ${d.lane} and Loomwright refused it: ${d.message}. The owner was told. Don't run lane-answer for it.`;
    case "unreadable":
      return `Studio couldn't read the lane inbox to deliver this answer (${d.message}). The owner was told.`;
  }
}
