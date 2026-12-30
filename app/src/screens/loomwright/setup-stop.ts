// D304: the words for a run or lanes that stopped because the setup or an instruction file changed: what they wait for, in
// place of Loomwright's own words, which tell a person to run a command. Pure.
import type { PausedRunView, RunSetupStop } from "../../api/contract";
import { safe } from "../settings/model";

export interface SetupStopped {
  readonly text: string;
  /** Whether the run itself stopped, not only some of its lanes. */
  readonly whole: boolean;
  /** The card that answers it, once Studio has read what changed. */
  readonly card: number | undefined;
  /** Whether the owner's approval ends it. */
  readonly waits: boolean;
}

type Stopped = Pick<PausedRunView, "setup_stop" | "setup_card" | "lane_runs">;

/** What this run says of a setup stop, or undefined when it has none. */
export function setupStopped(run: Stopped): SetupStopped | undefined {
  const lanes = (run.lane_runs ?? []).flatMap((l) => (l.setup_stop === undefined || l.put_off !== undefined ? [] : [{ lane: safe(l.lane), stop: l.setup_stop }]));
  const stop = run.setup_stop ?? lanes[0]?.stop;
  if (stop === undefined) return undefined;
  const whole = run.setup_stop !== undefined;
  return { whole, card: run.setup_card, waits: stop.why !== "cli_below_min" && stop.why !== "hooks_not_loaded", text: words(stop, whole ? [] : lanes.map((l) => l.lane), run.setup_card !== undefined) };
}

function words(stop: RunSetupStop, lanes: readonly string[], card: boolean): string {
  const who = lanes.length === 0 ? "This run" : lanes.length === 1 ? `Lane ${lanes[0]}` : `Lanes ${lanes.slice(0, -1).join(", ")} and ${lanes.at(-1)}`;
  if (stop.why === "cli_below_min") return `${who} stopped: the Claude tool on this computer is too old for Loomwright. Update it, then resume.`;
  if (stop.why === "hooks_not_loaded") return `${who} stopped: Loomwright's own checks didn't load. Resume to try again.`;
  const one = lanes.length > 1 ? ` One answer covers all ${lanes.length} lanes.` : "";
  const why = stop.why === "unreadable" ? "Loomwright couldn't read your setup" : "your setup or instructions changed";
  return card ? `Waiting for your yes: ${why}.${one}` : `${who} stopped: ${why}. If no card for it comes up in Approvals, resume it yourself.`;
}
