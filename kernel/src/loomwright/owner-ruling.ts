// D224: which run questions ask for the owner's ruling, so no automatic answer may take one.
//
// Loomwright has no field for it (19.2.0): the inbox's `owner_only` marks options, not a finding, and is empty on
// AUT-DISMISS. What it sends is a fixed prefix on the finding's text, `needs your ruling: ` (`heal_dismissed[].finding`,
// Loomwright docs/result-schemas/supervisor-result.md; `./dismiss-guard.ts` `NEEDS_RULING_PREFIX`), which the question's
// list keeps. It is matched anywhere in the text, not only at the start of a quoted title: a coordinator also writes the
// list without quotes (live, card #372, lane L34), and D105's per-finding read misses that. A lane's follow-up about one
// ruling names it in its header instead (live, card #306, "AC18 ruling").
//
// Question text is untrusted data (invariant 3). A match only ever sends a question to the owner; nothing here, and no
// text, makes a question more automatic. No match leaves every other check as it was.

/** The rule (`approval_held.rule`), escalation ground and refusal code of a question that asks for the owner's ruling. */
export const OWNER_RULING = "owner_ruling";

const MARKER = /\bneeds your ruling\b/i;
const RULING_HEADER = /\bruling\b/i;

/** Whether any part of a question asks for the owner's ruling. One such part makes the whole question the owner's: it takes one answer. Pure. */
export function asksOwnerRuling(parts: readonly { readonly header: string | null; readonly question: string | null }[]): boolean {
  return parts.some((p) => MARKER.test(p.question ?? "") || RULING_HEADER.test(p.header ?? ""));
}
