// D90: the owner's per-card hold ("Leave for me").
//
// Seen live 2026-12-13 (run automate-2026-12-09-005520): the owner left L10's lane card #164 ("Re-plan?") unanswered on
// purpose, waiting for a Loomwright fix. When the owner stopped coordinator 549, the kernel woke the Manager (auto
// mode, D65) on the stop; session 550 answered the stop question "Re-plan now", and the resumed coordinator (551) ran
// `lane-answer … --answer 'Re-plan now' --via lw-manager` itself, which closed #164. The owner's choice to wait existed
// nowhere Studio could read.
//
// So the owner can hold a pending question card: `approvals.owner_hold_at` (migration 39), set by the owner's API routes
// (`POST /approvals/:id/hold`, `/release`, refused to a kernel-started session), or by the kernel when the Manager picks
// an option Loomwright marks owner-only (D92, below); only the owner lifts it. Each is an event (`approval_held`,
// `approval_hold_lifted`). While a card is held, every automatic answer path refuses it with
// `owner_hold` and nothing is written: the Manager's card, stop-question and lane answers
// (`../automate/question-routing.ts`), its wakes (`../automate/run-events.ts`, read again on delivery by
// `staleManagerWake`), and a kernel session's own `lane-answer` call (the session gate, `../sessions/manager.ts`). A hold
// covers the question, not only the card: a held lane question card holds the coordinator's copy of it (`laneTwinOf`)
// and a held copy holds the lane's own question. The owner still answers it on any surface, which ends the hold with the
// card. Mechanism only (invariant 1): nothing ships held.
//
// D92 (amends D90, under which only the owner's routes set a hold): the kernel holds a card in one case, when the
// Manager picks an option Loomwright's gate catalog marks owner-only (`kernelHoldApproval`): the answer is not applied and the card
// waits for the owner, its `approval_held` event `by: "kernel"` with the rule, the option and who proposed it. Which
// options are owner-only is Loomwright's catalog data; the kernel only applies the mark. The owner lifts it as any hold.
// D224: a question that asks for the owner's ruling (`../loomwright/owner-ruling.ts`) is held as soon as its card exists,
// before the Manager is asked; the owner lifting that hold is the owner handing it over (`handedToManager`).
//
// Beside it stands the timed hold of "Help me decide" (`./help-hold.ts`): `cardHold`, `heldLaneQuestions` and all that
// read them honour both, and `holdCode` / `holdText` say which one it is. "Leave for me" replaces a help hold; lifting
// ends either.

import { appendEvent } from "../loop/internal.js";
import { laneCardTargetOf } from "../loomwright/lane-view.js";
import { laneTwinOf } from "../automate/lane-twin.js";
import { SCOPE_HOLD_ID } from "../loomwright/lanes.js";
import { ownerQuestionsOf } from "../sessions/owner-question.js";
import type { Store } from "../store/store.js";
import { OWNER_HELP, endHelpHold, helpHoldOf, helpHoldText } from "./help-hold.js";
import { ApprovalError, getApproval } from "./store.js";
import type { ApprovalRow } from "./store.js";

export const APPROVAL_HELD_EVENT = "approval_held";
export const APPROVAL_HOLD_LIFTED_EVENT = "approval_hold_lifted";

/** The refusal code every automatic answer path gives a held card. */
export const OWNER_HOLD = "owner_hold";

/** The words every refusal and wake line uses. */
export function ownerHoldText(approvalId: number): string {
  return `card ${approvalId} is held for the owner to answer ("Leave for me", an option only the owner picks, D92, or a question that asks for the owner's ruling, D224): no automatic answer, not even through the run or the lane`;
}

/** The card whose help hold covers card `approvalId` (itself, or the same lane question's other card), or itself. */
const helpHeldCard = (store: Store, approvalId: number): number => {
  const holder = cardHold(store, approvalId);
  return holder !== undefined && helpHoldOf(store, holder) !== undefined ? holder : approvalId;
};

/** What an automatic answer to card `approvalId`, which something holds, is refused with: the owner's hold wins over a help hold. */
export const holdCode = (store: Store, approvalId: number): typeof OWNER_HOLD | typeof OWNER_HELP => (ownerHoldOf(store, approvalId) === undefined && helpHoldOf(store, approvalId) !== undefined ? OWNER_HELP : OWNER_HOLD);
export const holdText = (store: Store, approvalId: number): string => (holdCode(store, approvalId) === OWNER_HELP ? helpHoldText(approvalId) : ownerHoldText(approvalId));

/** The time a pending card was held, or `undefined` when it is not pending or not held. */
export function ownerHoldOf(store: Store, approvalId: number): string | undefined {
  const at = store.prepare<[number], string | null>("SELECT owner_hold_at FROM approvals WHERE id = ? AND status = 'pending'").pluck().get(approvalId);
  return typeof at === "string" ? at : undefined;
}

/** A lane question as a hold names it: its linked run, lane and question id (a scope hold's key read as `scope_hold`). */
export interface HeldLaneQuestion {
  readonly approval_id: number;
  readonly lane_run: number;
  readonly lane: string;
  readonly tool_use_id: string;
}

/** `scope_hold@<key>` (a lane-question record's key) read as `scope_hold`; any other id as given. Pure. */
export function baseQuestionId(id: string): string {
  return id.startsWith(`${SCOPE_HOLD_ID}@`) ? SCOPE_HOLD_ID : id;
}

/** Every pending held card's lane question (the owner's hold, or a help hold): a lane question card's own, or a coordinator card's lane twin. */
export function heldLaneQuestions(store: Store): HeldLaneQuestion[] {
  const rows = store
    .prepare<[], { id: number; payload_json: string }>("SELECT id, payload_json FROM approvals WHERE status = 'pending' AND (owner_hold_at IS NOT NULL OR id IN (SELECT approval_id FROM card_help_holds)) ORDER BY id")
    .all();
  const out: HeldLaneQuestion[] = [];
  for (const row of rows) {
    let payload: unknown;
    try {
      payload = JSON.parse(row.payload_json);
    } catch {
      continue;
    }
    const own = laneCardTargetOf(payload);
    if (own !== undefined) {
      out.push({ approval_id: row.id, lane_run: own.lane_run, lane: own.lane, tool_use_id: own.tool_use_id });
      continue;
    }
    const twin = laneTwinOf(store, row.id);
    if (twin !== undefined) out.push({ approval_id: row.id, lane_run: twin.laneRun, lane: twin.lane, tool_use_id: baseQuestionId(twin.toolUseId) });
  }
  return out;
}

/** The held card that holds lane question (`laneRun`, `lane`, `toolUseId`), if any. */
export function laneQuestionHold(store: Store, laneRun: number, lane: string, toolUseId: string): number | undefined {
  const id = baseQuestionId(toolUseId);
  return heldLaneQuestions(store).find((h) => h.lane_run === laneRun && h.lane === lane && h.tool_use_id === id)?.approval_id;
}

/**
 * The held card that holds card `approvalId`: the card itself when the owner held it or is being helped with it, or, for
 * a lane question's card or a coordinator's copy of one, a held card on the same lane question. `undefined` when nothing holds it.
 */
export function cardHold(store: Store, approvalId: number): number | undefined {
  if (ownerHoldOf(store, approvalId) !== undefined || helpHoldOf(store, approvalId) !== undefined) return approvalId;
  const row = getApproval(store, approvalId);
  if (row === undefined || row.status !== "pending") return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    return undefined;
  }
  const own = laneCardTargetOf(payload);
  if (own !== undefined) return laneQuestionHold(store, own.lane_run, own.lane, own.tool_use_id);
  const twin = laneTwinOf(store, approvalId);
  return twin === undefined ? undefined : laneQuestionHold(store, twin.laneRun, twin.lane, twin.toolUseId);
}

/** The lanes of linked runs `laneRuns` that a held card holds a question of, each with the card. */
export function heldLanesOf(store: Store, laneRuns: readonly number[]): { readonly lane: string; readonly approval_id: number }[] {
  return heldLaneQuestions(store)
    .filter((h) => laneRuns.includes(h.lane_run))
    .map((h) => ({ lane: h.lane, approval_id: h.approval_id }));
}

/** Who held or lifted it, and through which channel (`app`, `cli`), as the API route knows it. */
export interface HoldInput {
  readonly id: number;
  readonly client?: string;
}

/** A pending question card, or the refusal: `no_such_approval`, `approval_not_pending`, `not_a_question`. */
function pendingQuestion(store: Store, id: number): ApprovalRow {
  const row = getApproval(store, id);
  if (row === undefined) throw new ApprovalError("no_such_approval", `no approval ${id}`);
  if (row.status !== "pending") throw new ApprovalError("approval_not_pending", `approval ${id} is not pending (it is ${row.status})`);
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    payload = undefined;
  }
  // An approval card (push, PR, merge, settings) is the owner's already (invariant 3): only a question takes a hold.
  if (ownerQuestionsOf(payload) === undefined) throw new ApprovalError("not_a_question", "only a question card can be held: an approval card is always the owner's");
  return row;
}

/**
 * The owner holds pending question card `id`: no automatic path answers it until the owner lifts the hold or answers
 * it. Holding a held card changes nothing and writes nothing. Throws `ApprovalError` (`no_such_approval`,
 * `approval_not_pending`, `not_a_question`), writing nothing.
 */
export function holdApproval(store: Store, input: HoldInput, now: Date): ApprovalRow {
  const at = now.toISOString();
  return store.transaction(() => {
    const row = pendingQuestion(store, input.id);
    if (ownerHoldOf(store, input.id) !== undefined) return row;
    endHelpHold(store, helpHeldCard(store, input.id), "kept_for_owner", now);
    store.prepare("UPDATE approvals SET owner_hold_at = ? WHERE id = ? AND status = 'pending'").run(at, input.id);
    appendEvent(store, APPROVAL_HELD_EVENT, { sessionId: row.requesting_session, taskId: null }, { id: input.id, by: "owner", ...(input.client === undefined ? {} : { client: input.client }), action: row.action }, at);
    return getApproval(store, input.id) as ApprovalRow;
  });
}

/** D190: the rule that holds a question asked again because the answer Loomwright kept for it (`option`) never reached the lane. */
export const HELD_ANSWER_LOST = "held_answer_lost";

/** Why the kernel held a card: by default D92's (the Manager picked an option the catalog marks owner-only), else `rule`'s. */
export interface KernelHoldInput {
  readonly id: number;
  /** The rule that held it (`owner_only_option`; D190: `HELD_ANSWER_LOST`; D224: `OWNER_RULING`). */
  readonly rule: string;
  /** The gate code, and the option the Manager picked (absent when the kernel held the card before any pick, D224). */
  readonly kind: string;
  readonly option?: string;
  /** The Manager that proposed it (absent with no pick). */
  readonly proposed_by?: string;
  /** A lane question's lane, when the card is one. */
  readonly lane?: string;
}

/**
 * D92: the kernel holds pending question card `id` for the owner, as the owner's hold does (every automatic path then
 * refuses it `owner_hold`), recorded `by: "kernel"`. A card already held changes nothing and writes nothing. Throws as
 * `holdApproval`, writing nothing.
 */
export function kernelHoldApproval(store: Store, input: KernelHoldInput, now: Date): ApprovalRow {
  const at = now.toISOString();
  return store.transaction(() => {
    const row = pendingQuestion(store, input.id);
    if (ownerHoldOf(store, input.id) !== undefined) return row;
    endHelpHold(store, helpHeldCard(store, input.id), "kept_for_owner", now);
    store.prepare("UPDATE approvals SET owner_hold_at = ? WHERE id = ? AND status = 'pending'").run(at, input.id);
    appendEvent(
      store,
      APPROVAL_HELD_EVENT,
      { sessionId: row.requesting_session, taskId: null },
      { id: input.id, by: "kernel", rule: input.rule, kind: input.kind, ...(input.option === undefined ? {} : { option: input.option }), ...(input.proposed_by === undefined ? {} : { proposed_by: input.proposed_by }), ...(input.lane === undefined ? {} : { lane: input.lane }), action: row.action },
      at,
    );
    return getApproval(store, input.id) as ApprovalRow;
  });
}

/** D224: whether the owner lifted a hold on card `id` ("Let auto mode answer"): their own act, so the Manager may answer it. */
export function handedToManager(store: Store, id: number): boolean {
  return (
    store
      .prepare<[string, number], number>("SELECT 1 FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.id') = ? AND json_extract(payload_json, '$.by') = 'owner' LIMIT 1")
      .pluck()
      .get(APPROVAL_HOLD_LIFTED_EVENT, id) !== undefined
  );
}

/**
 * The owner lifts the hold on pending card `id`: "Leave for me", or a help hold ("Let LW Manager answer now"). Lifting a
 * card that is not held writes nothing. Throws as `holdApproval`.
 */
export function liftApprovalHold(store: Store, input: HoldInput, now: Date): ApprovalRow {
  const at = now.toISOString();
  return store.transaction(() => {
    const row = pendingQuestion(store, input.id);
    endHelpHold(store, helpHeldCard(store, input.id), "let_manager_answer", now);
    const held = ownerHoldOf(store, input.id);
    if (held === undefined) return row;
    store.prepare("UPDATE approvals SET owner_hold_at = NULL WHERE id = ? AND status = 'pending'").run(input.id);
    appendEvent(
      store,
      APPROVAL_HOLD_LIFTED_EVENT,
      { sessionId: row.requesting_session, taskId: null },
      { id: input.id, by: "owner", ...(input.client === undefined ? {} : { client: input.client }), action: row.action, held_at: held },
      at,
    );
    return getApproval(store, input.id) as ApprovalRow;
  });
}
