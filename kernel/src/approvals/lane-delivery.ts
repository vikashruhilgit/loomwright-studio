// D190: whether an answered lane question's answer has reached its lane.
//
// Loomwright keeps an answer it can't hand over yet (`answer kept pending`: the Mac is too busy to relaunch the lane) and
// delivers it on a later coordinator poll. The question's card is decided the moment it is answered, so nothing that
// counts pending cards counts it, and these events say where the answer stands: `approval_answer_held` while Loomwright
// keeps it, then one `approval_answer_settled` with what became of it. Read from the store only; written by
// `../loomwright/held-answer.ts`. Their `approval_` prefix makes the app refetch Approvals, as for any card change.

import type { Store } from "../store/store.js";
import { answeredByOf } from "./provenance.js";
import type { AnsweredBy } from "./provenance.js";

/** Loomwright keeps the answer to card `id`'s lane question: who answered, what, and since when. */
export const LANE_ANSWER_HELD_EVENT = "approval_answer_held";
/** What became of that kept answer (`outcome`: a `LaneDeliveryState` other than `waiting`). */
export const LANE_ANSWER_SETTLED_EVENT = "approval_answer_settled";

/**
 * Where a kept answer stands: `waiting` for Loomwright to deliver it; `delivered` (the lane's answer file has it); `lost`
 * (Loomwright no longer keeps it and the lane still asks: the question is back with the owner); `gone` (the lane no
 * longer asks, with no answer recorded); `run_closed`.
 */
export type LaneDeliveryState = "waiting" | "delivered" | "lost" | "gone" | "run_closed";
const STATES: readonly LaneDeliveryState[] = ["waiting", "delivered", "lost", "gone", "run_closed"];

export interface LaneDelivery {
  readonly state: LaneDeliveryState;
  /** The kept answer's option(s). Untrusted text. */
  readonly label: string;
  /** Who chose it, as Studio recorded it (D90); absent when Studio did not see who. */
  readonly answered_by?: AnsweredBy;
  /** When Loomwright kept it. */
  readonly held_at: string;
  /** The card that asks the question again, when the answer was lost. */
  readonly returned_as?: number;
}

/** Where the kept answer of card `approvalId` stands, or `undefined` when Loomwright never kept one. Reads only. */
export function laneDeliveryOf(store: Store, approvalId: number): LaneDelivery | undefined {
  const raw = store
    .prepare<[string, string, number], string>(
      "SELECT payload_json FROM events WHERE kind IN (?, ?) AND json_valid(payload_json) AND json_extract(payload_json, '$.id') = ? ORDER BY id DESC LIMIT 1",
    )
    .pluck()
    .get(LANE_ANSWER_HELD_EVENT, LANE_ANSWER_SETTLED_EVENT, approvalId);
  if (raw === undefined) return undefined;
  const e = JSON.parse(raw) as Record<string, unknown>;
  if (typeof e.label !== "string" || typeof e.held_at !== "string") return undefined;
  const state = (STATES as readonly unknown[]).includes(e.outcome) ? (e.outcome as LaneDeliveryState) : "waiting";
  const by = answeredByOf(e.answered_by);
  return { state, label: e.label, held_at: e.held_at, ...(by === undefined ? {} : { answered_by: by }), ...(typeof e.returned_as === "number" ? { returned_as: e.returned_as } : {}) };
}

/** The card whose lost answer made card `approvalId` ask its lane question again, with that answer; `undefined` for any other card. Reads only. */
export function lostAnswerBehind(store: Store, approvalId: number): { readonly card: number; readonly label: string } | undefined {
  return store
    .prepare<[string, number], { card: number; label: string }>(
      "SELECT json_extract(payload_json, '$.id') AS card, json_extract(payload_json, '$.label') AS label FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.returned_as') = ? ORDER BY id DESC LIMIT 1",
    )
    .get(LANE_ANSWER_SETTLED_EVENT, approvalId);
}

/** The cards whose answer Loomwright still keeps (`waiting`), oldest first. Reads only. */
export function cardsAwaitingDelivery(store: Store): number[] {
  return store
    .prepare<[string, string, string], number>(
      `SELECT json_extract(payload_json, '$.id') FROM events WHERE id IN (
         SELECT MAX(id) FROM events WHERE kind IN (?, ?) AND json_valid(payload_json) GROUP BY json_extract(payload_json, '$.id')
       ) AND kind = ? ORDER BY 1`,
    )
    .pluck()
    .all(LANE_ANSWER_HELD_EVENT, LANE_ANSWER_SETTLED_EVENT, LANE_ANSWER_HELD_EVENT);
}
