// D169: the advice a card held for the owner carries: a plain summary, one plain line per option, and one recommended
// option the owner can take with one click. This module only stores and reads it (an append-only event per advice, the
// latest wins); `../automate/card-advice.ts` wakes the Manager for it, checks it and records it.
//
// Advice is never an answer: the card stays pending until the owner decides it, and a click on "Use recommended" is
// the owner's own decision through the owner's route (`by: owner`, `via: recommended`). The advice is untrusted model
// text (invariant 3): the app shows it as text and the kernel checks it again before the click applies.
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";

/** The event that records one card's advice (the latest per card wins). */
export const CARD_ADVICE_EVENT = "card_advice_recorded";

/** Who wrote the advice: the project's Manager (an advise wake), or Loomwright's own "(Recommended)" mark. */
export type AdviceBy = "manager" | "loomwright";

/** One option of one question, with what picking it will do, in plain words ("" when the advice gives none). */
export interface AdviceOption {
  readonly label: string;
  readonly says: string;
}

/** The recommended answer to one question: an option label exactly, its note when it takes one, and the finding numbers a Fix selected fixes. */
export interface AdvicePick {
  readonly label: string;
  readonly note?: string;
  /** D152: an AUT-DISMISS "Fix selected" sends these as `findings` (the kernel makes the note those numbers). */
  readonly findings?: readonly number[];
}

/** The advice for one question of the card, in card order. */
export interface AdviceQuestion {
  /** The question text it was written for (the card's own key for answers). */
  readonly question: string;
  readonly options: readonly AdviceOption[];
  /** `null`: no recommendation for this question. */
  readonly recommended: AdvicePick | null;
}

/** Whether the owner gets the one-click button, and why not. */
export type OneClick = { readonly ok: true } | { readonly ok: false; readonly why: string };

export interface CardAdvice {
  readonly approval_id: number;
  readonly by: AdviceBy;
  /** The Manager that wrote it (`null` for Loomwright's mark). */
  readonly manager: string | null;
  /** The advise session (`null` for Loomwright's mark). */
  readonly session: number | null;
  /** At most three short sentences: what happened and what is being decided (`""` when only Loomwright's mark). */
  readonly summary: string;
  readonly questions: readonly AdviceQuestion[];
  /** One line on why the recommendation (`""` when there is none). */
  readonly reason: string;
  /** The kernel's own lines, always shown beside the button (a D105 finding the pick leaves for the owner's ruling). */
  readonly rulings: readonly string[];
  readonly one_click: OneClick;
  readonly at: string;
}

/** Record `advice` for its card (one event). */
export function recordCardAdvice(store: Store, advice: Omit<CardAdvice, "at">, now: Date): CardAdvice {
  const at = now.toISOString();
  const full: CardAdvice = { ...advice, at };
  appendEvent(store, CARD_ADVICE_EVENT, { sessionId: advice.session, taskId: null }, full as unknown as Record<string, unknown>, at);
  return full;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The latest advice of card `approvalId` (by `by`, when given), or `undefined`. Reads only. */
export function cardAdviceOf(store: Store, approvalId: number, by?: AdviceBy): CardAdvice | undefined {
  const raw = store
    .prepare<[string, number], string>(
      `SELECT payload_json FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.approval_id') = ?${by === undefined ? "" : ` AND json_extract(payload_json, '$.by') = '${by === "manager" ? "manager" : "loomwright"}'`} ORDER BY id DESC LIMIT 1`,
    )
    .pluck()
    .get(CARD_ADVICE_EVENT, approvalId);
  if (raw === undefined) return undefined;
  const p = JSON.parse(raw) as unknown;
  return isRecord(p) && typeof p.approval_id === "number" && Array.isArray(p.questions) && isRecord(p.one_click) ? (p as unknown as CardAdvice) : undefined;
}

/**
 * The advice a card shows: the Manager's (which already carries Loomwright's recommendation for any question it left
 * without one, `../automate/card-advice.ts`), else Loomwright's alone. `undefined` when there is none. Reads only.
 */
export function shownAdviceOf(store: Store, approvalId: number): CardAdvice | undefined {
  return cardAdviceOf(store, approvalId, "manager") ?? cardAdviceOf(store, approvalId, "loomwright");
}
