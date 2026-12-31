// D304: a run Loomwright stopped because the setup or an instruction file differs from what the owner approved (D225),
// read from its run file. Two forms:
//
//   `- pause_reason: config_integrity_refused` with `- config_integrity: <why>` in `## Current`: refused before it picked
//   an item. Its `## Progress` line is `<time> config-integrity: <why> (<kind>:<name>)`.
//
//   `<time> ran /autonomous … no PR: supervisor_failed_other (… config_integrity_drift …)` as the last thing the run did:
//   the change came after the item was picked. Such a file still reads `running`. The words in the brackets are the
//   run's own, so a run that doesn't name the reason there isn't recognised, and shows as any other stopped run.
//
// Only a stop an approval can end counts as waiting for one: Loomwright also stops for a Claude tool that is too old and
// for hooks that didn't load, and a yes changes neither. Run-file text is untrusted data: only the words below are kept.
// Pure.

/** The run file's `pause_reason` for this stop, and a stopped lane's state word. */
export const SETUP_REFUSED = "config_integrity_refused";
/** The reason a run that had already picked its item gives. */
export const SETUP_DRIFT = "config_integrity_drift";

export type SetupStopWhy = "drift" | "unreadable" | "cli_below_min" | "hooks_not_loaded" | "unknown";

export interface SetupStop {
  readonly why: SetupStopWhy;
  /** When it stopped, as the run file says it: the same run stopping again has another. */
  readonly at: string | null;
}

const WORDS: readonly string[] = ["drift", "unreadable", "cli_below_min", "hooks_not_loaded"];
const whyOf = (word: string | undefined): SetupStopWhy => (word !== undefined && WORDS.includes(word) ? (word as SetupStopWhy) : "unknown");
const LINE = /^- (\d{4}-\d\d-\d\dT[0-9:.]+Z) (.*)$/;

/** The setup stop of a run file with these `lines`, or undefined when it isn't in one. */
export function setupStopIn(lines: readonly string[], status: string, pauseReason: string | null): SetupStop | undefined {
  if (status === "paused" && pauseReason === SETUP_REFUSED) {
    const start = lines.findIndex((l) => l.trim() === "## Current");
    const block = lines.slice(start + 1);
    const end = block.findIndex((l) => l.startsWith("## "));
    const detail = (end < 0 ? block : block.slice(0, end)).find((l) => l.startsWith("- config_integrity:"));
    const said = lines.findLast((l) => LINE.exec(l)?.[2]?.startsWith("config-integrity: ") === true);
    return { why: whyOf(detail?.slice("- config_integrity:".length).trim()), at: said === undefined ? null : (LINE.exec(said)?.[1] ?? null) };
  }
  if (status !== "running") return undefined;
  const last = lines.findLast((l) => /^(?:picked |ran \/autonomous )/.test(LINE.exec(l)?.[2] ?? ""));
  const [, at, text] = (last === undefined ? null : LINE.exec(last)) ?? [];
  return at !== undefined && /^ran \/autonomous \S+ no PR: supervisor_failed_other \(.*\bconfig_integrity_drift\b/.test(text ?? "") ? { why: "drift", at } : undefined;
}

/** Whether an approval can end this stop. */
export const waitsForApproval = (stop: SetupStop | undefined): stop is SetupStop => stop !== undefined && stop.why !== "cli_below_min" && stop.why !== "hooks_not_loaded";

/** This stop for a sentence. */
export function setupStopWords(stop: SetupStop | undefined): string {
  switch (stop?.why) {
    case "cli_below_min":
      return "the Claude tool on this computer is too old for Loomwright";
    case "hooks_not_loaded":
      return "Loomwright's own checks didn't load when it started";
    case "unreadable":
      return "Loomwright couldn't read your setup";
    default:
      return "your setup or instructions changed, and it waits for your yes";
  }
}

/** What a wake says of a run stopped this way: it is the owner's alone. */
export const SETUP_STOP_LINE =
  "This run did not fail and is not stalled: its setup or an instruction file changed since the owner approved it, and only the owner's press lets it go on: the card in Approvals, or Resume when there is no card. Don't resume it, don't read or explain the change, and never tell the owner to run a command.";
