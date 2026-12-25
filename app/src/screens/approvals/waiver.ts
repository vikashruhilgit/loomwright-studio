// D215: an AUT-WAIVE "Waive this step" answer needs a note, wherever it is answered.
//
// Loomwright records a waiver only in the answer's note, and asks again without one (live: run
// automate-2026-12-17-202218, card #373 then #374). The kernel refuses such an answer (`waiverNeedsNote` in
// `kernel/src/loomwright/answer-picks.ts`); this mirrors that rule so the forms ask for the note first
// (`kernel-mirror.test.ts` fails if the two drift).

/** The gate code of Loomwright's validation waiver. */
export const WAIVE_HEADER = "AUT-WAIVE";

/** Whether a question (its header) with answer `label` is a waiver, whose note is the owner's reason. */
export function isWaiver(header: string | null, label: string): boolean {
  return header?.trim() === WAIVE_HEADER && /\bwaiv/i.test(label);
}

/** Whether `note` has a word in it (not only spaces, numbers or marks). */
export function hasWords(note: string | undefined): boolean {
  return /\p{L}/u.test(note ?? "");
}

export const WAIVER_NOTE_LABEL = "Why you are waiving it (required)";
export const WAIVER_NOTE_WHY = "Loomwright records your note as the reason for the waiver, and asks again without one.";
/** Said when a waiver is sent with no note. */
export const WAIVER_NOTE_MISSING = "Write why you are waiving it first. Nothing was sent.";
