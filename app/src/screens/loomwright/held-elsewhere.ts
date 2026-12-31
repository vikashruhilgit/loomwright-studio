// D298: the words for Loomwright's `claimed_elsewhere` pause, the same on every screen that shows it: every item the run
// has left is being built in another run of the same checkout. Which run has what is run-file text: `safe`, text only.
import type { HeldElsewhere } from "../../api/contract";
import { safe } from "../settings/model";

export const CLAIMED_ELSEWHERE = "claimed_elsewhere";

/** Item lines shown under the sentence; the rest are counted. */
const SHOWN = 3;

/** What the pause means and what ends it. Waiting is only the answer while the other run can finish by itself. */
export function heldSentence(held: HeldElsewhere | undefined): string {
  const many = new Set((held?.items ?? []).map((h) => h.run_id).filter((id) => id !== null)).size > 1;
  const where = `Every item left is being built in ${many ? "other runs" : "another run"}`;
  switch (held?.state) {
    case "stopped":
      return many
        ? `${where}, but at least one of them is paused or stopped. Resume or retire that one first, then resume this run once they have all finished or been retired.`
        : `${where}, but that run is paused or stopped too. Resume or retire it first, then resume this one once it has finished or been retired.`;
    case "merge":
      return many ? `${where}, and at least one of them waits for its PR to be merged. Resume once they have all finished.` : `${where}, and that run waits for its PR to be merged. Resume once it is merged.`;
    case "finished":
      return many ? "The runs that had every item left have finished or been retired. You can resume this one now." : "The run that had every item left has finished or been retired. You can resume this one now.";
    default:
      return many ? `${where}. Resume once those runs finish.` : `${where}. Resume once that run finishes.`;
  }
}

/** Requirement paths in a text by their file's name alone. */
const shortName = (text: string): string => text.replace(/[^\s/]*(?:\/[^\s/]+)*\/([^\s/]+)\.md\b/g, "$1");

/** Which run has what, one line an item, from the run file's own words. */
export function heldLines(held: HeldElsewhere | undefined): readonly string[] {
  // Once those runs are over, the line (written at the park) no longer holds.
  if (held === undefined || held.state === "finished") return [];
  const lines = held.items.slice(0, SHOWN).map((h) => (h.item === null ? safe(h.why) : `${shortName(safe(h.item))}: ${shortName(safe(h.why))}`));
  const rest = held.items.length - lines.length + held.more;
  return rest > 0 ? [...lines, `and ${rest} more`] : lines;
}

/** Run-file or kernel text that names the pause, with the name in plain words; any other text as it is. */
export function plainPause(text: string): string {
  // D304: this stop's own lines end in a command for a terminal, which no owner of Studio ever types.
  if (/\bconfig_integrity(?:_refused|_drift)?\b|\bconfig-integrity\b/.test(text)) return "stopped: your setup or instructions changed, or Loomwright couldn't check them";
  return text.replace(/\bparked claimed_elsewhere\b/g, "paused").replace(/\bclaimed_elsewhere\b/g, "every item left is being built in another run");
}
