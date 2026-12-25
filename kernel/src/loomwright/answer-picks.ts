// D152: the two answer shapes one label can't carry, read off Loomwright 18.28.0, and (3) an answer that needs a note.
//
// 1. A multi-select question. A lane's question file (`<lane>/.supervisor/inbox/questions/<id>.json`, Loomwright's
//    inbox contract: `{id, asked_at, questions}`, each question as the lane's ask tool asked it) marks one with
//    `multiSelect: true`. `lane-answer` takes several of its labels in that question's ONE answer value, joined with
//    commas: `_lanes_validate_answers` (`scripts/automate-lanes.d/relay.sh`) tries every way of cutting the value at its
//    commas into known labels (a label may hold a comma itself, and spaces around a cut are trimmed) and accepts exactly
//    one cut. Live (run automate-2026-12-17-202218, card #244, 2026-12-18): L3 asked "Which fixes" with multiSelect
//    true, and Manager session 816 could give only one label, so it escalated a choice it had made (1, 2 and 3).
//
// 2. AUT-DISMISS "Fix selected on this PR". Loomwright reads which drafts to fix from the answer's NOTE, which must be
//    the draft numbers alone: `ns_decide_selection` (`scripts/automate-next-step.sh`) refuses any character but digits,
//    commas and whitespace, and any number outside 1..n (docs/LANE_GATES.md: "Fix selected names the draft numbers in
//    the answer note"). A lane gets a `lane-answer` note as its ask's annotation, and passes it on as `--result`'s
//    `note`. Live (same run, card #243): the owner picked "Fix selected" on a card with no way to name the drafts, so
//    L3 asked again ("no draft numbers came with it"), card #244. So an answer that picks "Fix selected" carries its
//    draft numbers, and the note Loomwright gets is exactly those numbers.
//
// 3. AUT-WAIVE "Waive this step". Loomwright records a waiver only in the answer's note (19.2.0
//    `scripts/automate-next-step.sh`, step `validation`): with an empty note it asks once more, and a second empty one
//    parks the PR. Live (2026-12-25, run automate-2026-12-17-202218, lane L34): the owner's noteless waive on card #373
//    came back as card #374. So a waiver without a note is refused here, before Loomwright runs, whoever answers.
//
// Everything here is pure; the question text and labels are untrusted data, only matched.

import { DISMISS_HEADER, dismissedFindings } from "./dismiss-introduced.js";
import { offeredLabel, pickOption } from "./gate-catalog.js";
import { looseLabel } from "./lane-mirror.js";

/** The AUT-DISMISS option whose note names the drafts to fix. */
export const FIX_SELECTED_LABEL = "Fix selected on this PR";

/** The most drafts one Fix selected names: an AUT-DISMISS question lists at most a few dozen. */
export const MAX_FINDINGS = 50;

/** Whether `label` (as offered or as given) is AUT-DISMISS's Fix selected. Pure. */
export function isFixSelected(label: string): boolean {
  return looseLabel(offeredLabel(label)).startsWith("fix selected");
}

/** Whether a question (its header) with answer `label` is an AUT-DISMISS Fix selected. Pure. */
export function picksFindings(header: string | null, label: string): boolean {
  return header?.trim() === DISMISS_HEADER && isFixSelected(label);
}

/** D65: the words that make an answer need a reason (abandon, delete, dismiss, waive, in any form). */
const NEEDS_REASON = /\b(abandon|delet|dismiss|waiv)/i;
/** D65: a waive, which also needs its post-merge validation. */
const IS_WAIVE = /\bwaiv/i;

/** D65: what an answer's text (the chosen option, or a stop answer) needs beyond its citation. Pure. */
export function answerNeeds(text: string): { readonly reason: boolean; readonly validation: boolean } {
  return { reason: NEEDS_REASON.test(text), validation: IS_WAIVE.test(text) };
}

/** The gate code of Loomwright's validation waiver. */
export const WAIVE_HEADER = "AUT-WAIVE";

/** Whether a question (its header) with answer `label` is an AUT-WAIVE waiver, whose note is the owner's reason. Pure. */
export function isWaiver(header: string | null, label: string): boolean {
  return header?.trim() === WAIVE_HEADER && answerNeeds(label).validation;
}

/** Whether that answer is a waiver and `note` has no word in it (nothing, or only spaces, numbers or marks). Pure. */
export function waiverNeedsNote(header: string | null, label: string, note: string | undefined): boolean {
  return isWaiver(header, label) && !/\p{L}/u.test(note ?? "");
}

/** Why a waiver without a note is refused, for the owner and the Manager alike. Pure. */
export function waiverNoteMessage(label: string): string {
  return `"${offeredLabel(label)}" needs a note, in words, saying why. Loomwright records it as the reason for the waiver, and asks again without one. Nothing was sent.`;
}

/** The draft numbers a note made of numbers alone names (`"1, 3"`, `"2 4"`), Loomwright's own form; else `undefined`. Pure. */
export function numbersOnlyNote(note: string | undefined): number[] | undefined {
  const t = note?.trim() ?? "";
  if (t === "" || !/^[0-9,\s]+$/.test(t)) return undefined;
  const nums = t.split(/[,\s]+/).filter((w) => w !== "").map((w) => Number(w));
  return nums.length === 0 ? undefined : nums;
}

/** The note Loomwright gets for picks `findings`: the numbers in ascending order, once each, comma-separated. Pure. */
export function findingsNote(findings: readonly number[]): string {
  return [...new Set(findings)].sort((a, b) => a - b).join(", ");
}

export type FindingsCheck = { readonly findings: readonly number[] } | { readonly error: "findings_required" | "invalid_findings" | "findings_not_asked"; readonly message: string };

/**
 * The draft numbers an answer to AUT-DISMISS question `question` picks for Fix selected: `given` (an explicit list), else a
 * numbers-only `note`. Each must be a whole number the question lists (1..n as Loomwright numbers them; any positive one
 * when the question lists none it can read), at least one, none twice. `undefined` given and no numbers-only note:
 * `findings_required`. Pure.
 */
export function checkFindings(question: string, given: unknown, note: string | undefined): FindingsCheck {
  const raw = given ?? numbersOnlyNote(note);
  if (raw === undefined) {
    return { error: "findings_required", message: `"${FIX_SELECTED_LABEL}" needs the draft numbers to fix (findings, for example [1, 3]): Loomwright reads them from the answer and asks again without them` };
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_FINDINGS || !raw.every((n) => Number.isInteger(n) && (n as number) >= 1)) {
    return { error: "invalid_findings", message: `findings is a list of 1 to ${MAX_FINDINGS} draft numbers, each a whole number from 1` };
  }
  const nums = raw as number[];
  if (new Set(nums).size !== nums.length) return { error: "invalid_findings", message: "findings names a draft twice" };
  const listed = dismissedFindings(question)
    .map((f) => f.finding)
    .filter((n): n is number => n !== null);
  const outside = listed.length === 0 ? [] : nums.filter((n) => !listed.includes(n));
  if (outside.length > 0) return { error: "invalid_findings", message: `the question lists drafts ${listed.join(", ")}; ${outside.join(", ")} is not one of them` };
  return { findings: [...nums].sort((a, b) => a - b) };
}

export type PicksResult = { readonly labels: readonly string[] } | { readonly error: "not_an_option" | "ambiguous_option" | "one_option" | "repeated_option"; readonly message?: string };

/** The most comma-separated pieces one multi-select text is cut into: an ask offers a few labels, never dozens. */
export const MAX_PIECES = 64;

/**
 * Up to two ways to cut `pieces` (a text split at its commas) into `options` (each piece run trimmed of spaces, compared
 * as `pickOption` does), as Loomwright's `_lanes_validate_answers` cuts a multi-select answer: none, one, or two
 * (ambiguous; a third is never looked for). Memoized by position, so it is polynomial in the pieces. Pure.
 */
function cuts(options: readonly string[], pieces: readonly string[]): string[][] {
  const memo = new Map<number, string[][]>();
  const from = (i: number): string[][] => {
    if (i === pieces.length) return [[]];
    const known = memo.get(i);
    if (known !== undefined) return known;
    const out: string[][] = [];
    for (let k = i + 1; k <= pieces.length && out.length < 2; k++) {
      const head = pieces.slice(i, k).join(",").trim();
      const picked = head === "" ? undefined : pickOption(options, head);
      if (picked === undefined || "error" in picked) continue;
      for (const rest of from(k)) {
        out.push([picked.label, ...rest]);
        if (out.length >= 2) break;
      }
    }
    memo.set(i, out);
    return out;
  };
  return from(0);
}

/**
 * The labels one answer value picks from `options`. Single-select: exactly one (`pickOption`), as before. Multi-select:
 * a list of labels, or one text that is a label or several joined with commas (Loomwright's own form); at least one,
 * none twice. Pure.
 */
export function pickOptions(options: readonly string[], given: string | readonly string[], multiSelect: boolean): PicksResult {
  if (typeof given !== "string") {
    if (!multiSelect) {
      if (given.length !== 1) return { error: "one_option" };
      return pickOptions(options, given[0] as string, false);
    }
    if (given.length === 0) return { error: "not_an_option" };
    const labels: string[] = [];
    for (const g of given) {
      const p = pickOption(options, g);
      if ("error" in p) return { error: p.error, message: g };
      labels.push(p.label);
    }
    return new Set(labels).size === labels.length ? { labels } : { error: "repeated_option" };
  }
  // A text that is one option's label whole is that option, before any cut is tried: Loomwright 18.28.0's
  // `_lanes_validate_answers` does the same (`elif any($labels[]; . == $a) then [$a]` precedes `split(",") | cuts`), so
  // counting the whole text as one more cut here would refuse as ambiguous an answer Loomwright accepts.
  const whole = pickOption(options, given);
  if (!("error" in whole)) return { labels: [whole.label] };
  if (!multiSelect || !given.includes(",")) return whole;
  const pieces = given.split(",");
  if (pieces.length > MAX_PIECES) return { error: "not_an_option", message: `at most ${MAX_PIECES} comma-separated pieces` };
  const found = cuts(options, pieces);
  if (found.length > 1) return { error: "ambiguous_option" };
  const only = found[0];
  if (only === undefined) return { error: "not_an_option" };
  return new Set(only).size === only.length ? { labels: only } : { error: "repeated_option" };
}

/** A multi-select part's labels as `lane-answer` takes them: one value, comma-joined (`label[,label…]`). Pure. */
export function joinPicks(labels: readonly string[]): string {
  return labels.join(",");
}
