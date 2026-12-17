// Which lane question an owner-question card mirrors (S1, S10), as pure functions over the card's questions and the lane
// questions' header, text and option labels. Both directions use it: the kernel delivers an approved coordinator card to
// the lane question it mirrors (`./lane-card.ts` `deliverCardAnswer`), and it closes a pending coordinator card as
// answered once the lane question it mirrors has its answer (`./lane-view.ts` `notifyLaneQuestions`). Every text here
// is untrusted data, compared and never run. This module imports nothing but a type, so neither of those modules makes
// an import cycle through it.

import type { OwnerQuestion } from "../sessions/owner-question.js";

/** One question as a lane asked it: what the notified record and the inbox both carry. */
export interface LaneQuestionPart {
  readonly header: string | null;
  readonly question: string | null;
  readonly options: readonly string[];
}

/** D132: a label compared loosely: no trailing "(Recommended)" (any case), whitespace runs as one space, lower case. Pure. */
export function looseLabel(label: string): string {
  return label
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/\s*\(recommended\)$/iu, "")
    .toLowerCase();
}

/** Whether two label lists hold the same labels. Pure. */
function sameLabels(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((v, i) => v === y[i]);
}

/** A text's words, lower-cased, split on everything but letters and digits. Pure. */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== "");
}

/** Whether every word of `card` appears in `lane` in the same order (both already split by `words`). Pure. */
function inOrder(c: readonly string[], l: readonly string[]): boolean {
  if (c.length === 0) return false;
  let i = 0;
  for (const w of l) {
    if (i < c.length && w === c[i]) i += 1;
  }
  return i === c.length;
}

/**
 * Whether `card` restates `lane`: every word of the card text appears in the lane text in the same order, and the card
 * keeps at least half of the lane's words. A coordinator relaying a lane's question often trims it (seen live, cards
 * 136 and 137: the coordinator dropped each "— draft <file>.md" from the lane's AUT-DISMISS text, keeping 91 of its 160
 * words, all in order), so neither the whole text nor a quote of it is there. The share keeps a short question of the
 * coordinator's own (one that happens to use some of the lane's words in order) from reading as a restatement. Pure.
 */
export function restates(card: string, lane: string): boolean {
  const c = words(card);
  const l = words(lane);
  return l.length > 0 && c.length * 2 >= l.length && inOrder(c, l);
}

/**
 * D78: whether `card` names lane `lane` as a word of its own: the lane's name with no letter or digit on either side, any
 * case ("lane L8", "(L8)", "l8's", but not "L18" or "L8b"). Seen live, card 131: coordinator 487 reworded lane L8's
 * LP-SAVE-NOTE question into 66 words of the lane's 137, not in order, saying "(lane L8)"; neither a quote nor a
 * restatement, so before this it was asked as a question of its own and the owner answered both. Pure.
 */
export function namesLane(card: string, lane: string): boolean {
  const name = lane.trim();
  if (name === "") return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "iu").test(card);
}

/**
 * The candidates among `qs` that `card` mirrors: the same header, the same option labels, and the lane's question text:
 * the whole card text, quoted in it (a coordinator may say which lane asks), or restated by it (`restates`). Header and
 * labels alone are not enough: the coordinator may ask the same gate about its own work. An exact text wins over a
 * quoted one, and a quoted one over a restatement; a restatement whose words also run in order through another lane's
 * question returns both (ambiguous). Last (D78), a card that does none of these but names the lane that asks (`namesLane`)
 * mirrors that lane's question: the same header and labels still hold, and a card naming two such lanes returns both
 * (ambiguous). Pure.
 */
export function mirroredOf<T extends LaneQuestionPart & { readonly lane?: string }>(card: OwnerQuestion, qs: readonly T[]): T[] {
  const labels = card.options.map((o) => o.label);
  const same = qs.filter((q) => q.header === card.header && sameLabels(q.options, labels) && q.question !== null && q.question.trim() !== "");
  const exact = same.filter((q) => q.question === card.question);
  if (exact.length > 0) return exact;
  const quoted = same.filter((q) => card.question.includes((q.question as string).trim()));
  if (quoted.length > 0) return quoted;
  if (!same.some((q) => restates(card.question, q.question as string))) return same.filter((q) => q.lane !== undefined && namesLane(card.question, q.lane));
  // A run's lanes ask templated questions (one gate, one set of options, one boilerplate lead). A card whose words run
  // in order through more than one of them can't be told apart, even when it keeps half of only one: every such lane
  // question is returned, so the caller sees the card as ambiguous and leaves it to the owner.
  const c = words(card.question);
  return same.filter((q) => inOrder(c, words(q.question as string)));
}

/** A question's parts: its own `parts`, or itself as its one part (a record from before S10). Pure. */
export function partsOf<P extends LaneQuestionPart>(q: P & { readonly parts?: readonly LaneQuestionPart[] }): readonly LaneQuestionPart[] {
  return q.parts ?? [q];
}

/**
 * S10: the candidates among `qs` that a card with questions `cards` mirrors. One question: `mirroredOf`, among one-part
 * questions only (a card asking one part of a several-part question can't answer it). Several: a question with as many
 * parts, each part mirrored by the card question in the same place. Pure.
 */
export function mirroredPartsOf<T extends LaneQuestionPart & { readonly parts?: readonly LaneQuestionPart[] }>(cards: readonly OwnerQuestion[], qs: readonly T[]): T[] {
  const [first] = cards;
  if (first === undefined) return [];
  if (cards.length === 1) return mirroredOf(first, qs.filter((q) => partsOf(q).length === 1));
  return qs.filter((q) => {
    const parts = partsOf(q);
    return parts.length === cards.length && cards.every((c, i) => mirroredOf(c, [parts[i] as LaneQuestionPart]).length === 1);
  });
}

/**
 * D132: the candidates among `qs` that `card` relays with labels of its own: the same header and the lane's question text
 * (the whole of it, quoted in it, or restated by it, as `mirroredOf` reads text), whatever labels the card offers. Live,
 * card #233 (run automate-2026-12-17-202218): coordinator session 740 relayed lane L4's LP-SAVE-NOTE as "L4: " and the
 * lane's whole text, but offered "Save | Discard" for the lane's "Save and exit | Discard", so `mirroredOf`'s label
 * guard saw no copy. Text alone decides here, and only the strong tiers: a card that only names the lane is not enough
 * without the labels. A restatement that runs through two lanes' questions returns both (ambiguous). Pure.
 */
export function relayedOf<T extends LaneQuestionPart>(card: OwnerQuestion, qs: readonly T[]): T[] {
  const same = qs.filter((q) => q.header === card.header && q.question !== null && q.question.trim() !== "" && q.options.length > 0);
  const exact = same.filter((q) => q.question === card.question);
  if (exact.length > 0) return exact;
  const quoted = same.filter((q) => card.question.includes((q.question as string).trim()));
  if (quoted.length > 0) return quoted;
  if (!same.some((q) => restates(card.question, q.question as string))) return [];
  const c = words(card.question);
  return same.filter((q) => inOrder(c, words(q.question as string)));
}

/** D132: whether `card` offers exactly the labels of lane question part `q` (any order). Pure. */
export function offersLabelsOf(card: OwnerQuestion, q: LaneQuestionPart): boolean {
  return sameLabels(card.options.map((o) => o.label), q.options);
}
