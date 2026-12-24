// D190: a lane question whose answer Loomwright keeps until it can hand it over.
//
// When Loomwright can't relaunch a lane (the Mac is overloaded), `lane-answer` keeps the checked answer beside the run
// file, `<checkout>/.supervisor/automate/<run>.<lane>.answer-pending.json`, and a later coordinator poll delivers it
// (19.1.0 `automate-lanes.d/relay.sh`). Until then the question stays in the lane's inbox with no answer file, and the
// card closed only on that file. Live, card 356 (run automate-2026-12-17-202218, L31's SUP-PUBLISH, 2026-12-24): the
// Manager answered at 12:22:15Z, Loomwright kept the answer, and the card went on asking the owner.
//
// So a kept answer decides the question's card at once (`noteHeldAnswer`), and the inbox pass follows it
// (`followHeldAnswers`): delivered once the lane's answer file exists, or, when Loomwright no longer keeps it and the
// lane still asks, back to the owner as a new card. A decided card is never reopened: its decision and its one delivery
// stay as they were. The kept file is the truth, so an answer kept by a run session's own `lane-answer`, or before a
// kernel stopped, reads the same. Everything in the file is data (invariant 3); nothing here writes Loomwright's files.

import { LANE_ANSWER_HELD_EVENT, LANE_ANSWER_SETTLED_EVENT, cardsAwaitingDelivery, laneDeliveryOf } from "../approvals/lane-delivery.js";
import type { LaneDeliveryState } from "../approvals/lane-delivery.js";
import type { AnsweredBy } from "../approvals/provenance.js";
import { closeAnsweredLaneCard } from "../approvals/replace.js";
import { LANE_QUESTION_CARD_SOURCE, getApproval } from "../approvals/store.js";
import { appendEvent } from "../loop/internal.js";
import { ownerQuestionsOf } from "../sessions/owner-question.js";
import type { Store } from "../store/store.js";
import type { LaneRunRow } from "./lane-watch.js";
import { lanesRootOf, readHeldAnswer, readLaneAnswer } from "./lanes.js";
import type { HeldAnswer, LaneAnswerFile, LaneQuestionRef } from "./lanes.js";

type RunRef = Pick<LaneRunRow, "id" | "checkout" | "parent_run_id" | "coordinator_session">;

/** The lane's own answer file for `q`: the answer reached it. */
function laneAnswerOf(r: Pick<RunRef, "checkout" | "parent_run_id">, q: LaneQuestionRef): LaneAnswerFile | undefined {
  return readLaneAnswer(`${lanesRootOf(r.checkout, r.parent_run_id)}/${q.lane}`, q.tool_use_id);
}

/** The newest card of lane question `q` in linked run `laneRun`, any status. */
function latestCard(store: Store, laneRun: number, q: LaneQuestionRef): number | undefined {
  return store
    .prepare<[string, number, string, string], number>(
      `SELECT id FROM approvals WHERE requesting_session IS NULL AND json_valid(payload_json) AND json_extract(payload_json, '$.source') = ?
         AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .pluck()
    .get(LANE_QUESTION_CARD_SOURCE, laneRun, q.lane, q.tool_use_id);
}

/** Who sent the kept answer, as Studio recorded it (`answeredBefore`): `by` null when Studio did not see it. */
export interface HeldBy {
  readonly by: string | null;
  readonly answeredBy?: AnsweredBy;
}

/**
 * Record that Loomwright keeps `held` as the answer to `q`, on the question's newest card, once per kept answer, and
 * decide that card with it when it is still pending, so the owner is not asked a question already answered. A card the
 * owner kept for themselves ("Leave for me", D90) stays pending unless the kept answer is the owner's own: the owner's
 * answer then replaces the kept one in Loomwright. A question with no card (a shape no card holds) records nothing.
 */
export function noteHeldAnswer(store: Store, r: RunRef, q: LaneQuestionRef, held: HeldAnswer, who: HeldBy, at: string): void {
  store.transaction(() => {
    const id = latestCard(store, r.id, q);
    const row = id === undefined ? undefined : getApproval(store, id);
    if (id === undefined || row === undefined) return;
    const before = laneDeliveryOf(store, id);
    if (before?.state !== "waiting" || before.held_at !== held.held_at || before.label !== held.label) {
      appendEvent(
        store,
        LANE_ANSWER_HELD_EVENT,
        { sessionId: r.coordinator_session, taskId: null },
        { id, lane_run: r.id, parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, label: held.label, held_at: held.held_at, by: who.by, ...(who.answeredBy === undefined ? {} : { answered_by: who.answeredBy }) },
        at,
      );
    }
    if (row.status !== "pending") return;
    const ownerHeld = store.prepare<[number], string | null>("SELECT owner_hold_at FROM approvals WHERE id = ?").pluck().get(id) != null;
    if (ownerHeld && who.by !== "owner") return;
    // The card's answers are keyed by its own question text; the kept file's by part number.
    const answers: Record<string, string> = {};
    (ownerQuestionsOf(JSON.parse(row.payload_json) as unknown) ?? []).forEach((card, i) => {
      const label = held.answers[String(i)];
      if (label !== undefined) answers[card.question] = label;
    });
    closeAnsweredLaneCard(store, id, { ...held, answers, studio_by: who.by, ...(who.answeredBy === undefined ? {} : { answered_by: who.answeredBy }) }, at);
  });
}

/** A kept answer that never reached its lane, with the card it decided. */
export interface LostAnswer {
  readonly card: number;
  readonly label: string;
  readonly answered_by?: AnsweredBy;
}

/** What the inbox pass knows when it follows the kept answers. */
export interface FollowInput {
  /** Whether linked run `laneRun` is still open. */
  readonly open: (laneRun: number) => boolean;
  /** The run whose inbox was just read; absent, only the closed runs' answers are settled. */
  readonly read?: {
    readonly run: RunRef;
    /** Whether the lane still lists `q` in its inbox. */
    readonly asks: (q: LaneQuestionRef) => boolean;
    /** Whether Studio is answering `q` right now: left for the next pass. */
    readonly answering: (q: LaneQuestionRef) => boolean;
    /** Ask `q` again: raises a new card held for the owner and notifies; answers its id, or `undefined` when no card can hold it. */
    readonly ask: (q: LaneQuestionRef, lost: LostAnswer) => number | undefined;
  };
  readonly at: string;
}

/**
 * Follow every kept answer that waits (`cardsAwaitingDelivery`): delivered once the lane's answer file has it; still
 * waiting while Loomwright keeps it; lost when Loomwright keeps it no more and the lane still asks, and then the
 * question is asked again (a card still pending asks it already); else over with the lane or the run. Never leaves a
 * question that is still asked, and has no answer on its way, on a decided card alone.
 */
export function followHeldAnswers(store: Store, input: FollowInput): void {
  for (const id of cardsAwaitingDelivery(store)) {
    const row = getApproval(store, id);
    const waiting = laneDeliveryOf(store, id);
    if (row === undefined || waiting === undefined) continue;
    const p = JSON.parse(row.payload_json) as { lane_run: number; parent_run_id: string; lane: string; tool_use_id: string };
    const q: LaneQuestionRef = { lane: p.lane, tool_use_id: p.tool_use_id };
    const settle = (outcome: LaneDeliveryState, returnedAs?: number): void => {
      appendEvent(
        store,
        LANE_ANSWER_SETTLED_EVENT,
        { sessionId: input.read?.run.coordinator_session ?? null, taskId: null },
        { id, lane_run: p.lane_run, parent_run_id: p.parent_run_id, ...q, label: waiting.label, held_at: waiting.held_at, outcome, ...(waiting.answered_by === undefined ? {} : { answered_by: waiting.answered_by }), ...(returnedAs === undefined ? {} : { returned_as: returnedAs }) },
        input.at,
      );
    };
    if (!input.open(p.lane_run)) {
      settle("run_closed");
      continue;
    }
    const read = input.read;
    if (read === undefined || read.run.id !== p.lane_run || read.answering(q)) continue;
    if (readHeldAnswer(read.run, q) !== undefined) continue;
    if (laneAnswerOf(read.run, q) !== undefined) settle("delivered");
    else if (!read.asks(q)) settle("gone");
    else {
      store.transaction(() => {
        const pending = row.status === "pending";
        settle("lost", pending ? undefined : read.ask(q, { card: id, label: waiting.label, ...(waiting.answered_by === undefined ? {} : { answered_by: waiting.answered_by }) }));
      });
    }
  }
}
