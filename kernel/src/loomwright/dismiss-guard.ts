// D105: which findings of an AUT-DISMISS question no automatic answer may leave unfixed, and whether an answer does.
//
// Loomwright's AUT-DISMISS question lists the review findings a lane's drain left unfixed and offers one fix-now round:
// `Fix none (follow-up all)`, `Fix all listed on this PR`, `Fix selected on this PR` (the note names the numbers). Two
// kinds of finding are flagged here:
// - `needs_ruling`: Loomwright's own marker. A Phase 4.5 `needs_human` issue left unfixed by an ESCALATED heal exit is
//   reported as `escalated_unfixed` with its finding text starting `needs your ruling: ` (Loomwright
//   docs/result-schemas/supervisor-result.md, `heal_dismissed`; skills/self-heal-advisory). The reviewer asked the owner,
//   so it is the owner's decision. Live: card #191 (lane L17, loomwright#1195), findings 3 and 4, HIGH, answered
//   "Fix none" by the Manager in auto mode on 2026-12-14 and never shown to the owner.
// - `introduced_by_pr`: the kernel's own fact (`./dismiss-introduced.ts`): the finding names a commit on the PR's own
//   branch, read from GitHub.
//
// An answer leaves a flagged finding unfixed when it is `Fix none`, or `Fix selected` whose note does not name that
// finding's number. `Fix all` leaves none. Any other label (one this module does not know) is read as leaving them all
// unfixed, so a renamed option holds rather than passes.
//
// The question's text is untrusted data (invariant 3): it is only matched, never run. A finding text that fakes the
// marker can only send a question to the owner, never keep one from them.

import { DISMISS_HEADER, dismissedFindings } from "./dismiss-introduced.js";
import type { IntroducedFacts } from "./dismiss-introduced.js";

export { DISMISS_HEADER };

/** Loomwright's prefix on a `needs_human` finding's text (`heal_dismissed[].finding`). */
export const NEEDS_RULING_PREFIX = "needs your ruling: ";

/** The ground (and hold rule) of an answer that leaves a flagged finding unfixed. */
export const DISMISS_FLAGGED = "dismiss_flagged_finding";

export type FlagReason = "needs_ruling" | "introduced_by_pr";

/** One flagged finding: its number in the question (null when the question numbers none), and why it is flagged. */
export interface FlaggedFinding {
  readonly finding: number | null;
  readonly why: readonly FlagReason[];
}

// The title as the question quotes it: Loomwright's draft title `Dismissed finding: <finding text>`, cut short.
const NEEDS_RULING = /^\s*(?:dismissed finding:\s*)?needs your ruling:/i;

/**
 * The flagged findings of AUT-DISMISS question text `question`; `introduced` is the kernel's fact about that same part
 * (a fact about another part, or an unread one, flags nothing). Pure.
 */
export function flaggedFindings(question: string, introduced: IntroducedFacts | undefined): FlaggedFinding[] {
  const fromPr = introduced?.kind === "read" ? introduced.findings.map((f) => f.finding) : [];
  const out: FlaggedFinding[] = [];
  for (const f of dismissedFindings(question)) {
    const why: FlagReason[] = [];
    if (NEEDS_RULING.test(f.title)) why.push("needs_ruling");
    if (fromPr.includes(f.finding)) why.push("introduced_by_pr");
    if (why.length > 0) out.push({ finding: f.finding, why });
  }
  return out;
}

/** The whole numbers a `Fix selected` note names (`"3, 4"`, `"fix 3 and 4"`). Pure. */
export function noteNumbers(note: string | undefined): number[] {
  return [...(note ?? "").matchAll(/(?<![0-9A-Za-z])(\d{1,3})(?![0-9A-Za-z])/g)].map((m) => Number(m[1]));
}

/**
 * The flagged findings answer `label` (one of the question's options, as offered) with note `note` leaves unfixed; empty
 * when it leaves none. Pure.
 */
export function leftUnfixed(label: string, note: string | undefined, flagged: readonly FlaggedFinding[]): FlaggedFinding[] {
  if (flagged.length === 0) return [];
  const l = label.trim().toLowerCase();
  if (l.startsWith("fix all")) return [];
  if (l.startsWith("fix selected")) {
    const named = noteNumbers(note);
    return flagged.filter((f) => f.finding === null || !named.includes(f.finding));
  }
  return [...flagged];
}

/** A flagged finding in words: `finding 3 (Loomwright marks it "needs your ruling")`. Pure. */
export function flaggedText(f: FlaggedFinding): string {
  const why = f.why.map((w) => (w === "needs_ruling" ? 'Loomwright marks it "needs your ruling"' : "it names a commit on this PR"));
  return `${f.finding === null ? "the finding" : `finding ${f.finding}`} (${why.join("; ")})`;
}

/** The wake line naming the flagged findings before the Manager picks (none: `undefined`). Pure. */
export function flaggedWakeLine(flagged: readonly FlaggedFinding[]): string | undefined {
  if (flagged.length === 0) return undefined;
  const nums = flagged.map((f) => f.finding).filter((n): n is number => n !== null);
  return `The kernel flags ${flagged.map(flaggedText).join(", ")}: an automatic answer must not leave ${flagged.length === 1 ? "it" : "them"} unfixed. Answer "Fix all listed on this PR"${nums.length === flagged.length ? `, or "Fix selected on this PR" with findings naming ${nums.join(", ")}` : ""}, or escalate with your recommendation. "Fix none" (or a selection that leaves one out) is not applied: the kernel holds the card for the owner.`;
}
