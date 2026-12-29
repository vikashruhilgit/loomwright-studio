// How Wright writes a choice, so that the message box in Chat can offer it (D272). The app reads that form with `choicesOf`
// (`app/src/components/SuggestedReply/choices.ts`), and a test there holds the two together. The product owner's own words
// for it are `CHOICES_NOTE` in `../loomwright/requirement-threads.ts`.
//
// It goes with every message the owner types in Studio's window, a resumed thread's too, so it is as short as it can be.
import type { Store } from "../store/store.js";
import type { BrainMessageRow } from "./messages.js";
import { ownPayloadOf } from "./place.js";

export const CHOICES_LINES = [
  "Only if your answer leaves the owner a choice that no card asks, end it like this, with no other list after it:",
  "Your decision: <the question>",
  "- **<a short reply they can send as it is>** (recommended): <what it leads to>",
  "- **<another, complete without words of their own>**: <what it leads to>",
  "Mark only your pick.",
].join("\n");

/**
 * Whether the answer to `row` may be offered in the message box: the owner typed it to Wright in Studio's window (`typedMark`).
 * So never words said aloud, the command line, Studio's own request for a summary, or what a card, a duty or an agent starts.
 */
export function wantsChoices(store: Store, agent: string, row: Pick<BrainMessageRow, "queue_id" | "source">): boolean {
  return agent === "wright" && ownPayloadOf(store, row)?.typed === true;
}
