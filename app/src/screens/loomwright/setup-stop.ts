// D304: the words for a run or lanes that stopped because the setup or an instruction file changed: what they wait for, in
// place of Loomwright's own words, which tell a person to run a command. Pure.
import type { PausedRunView, RunSetupStop } from "../../api/contract";
import { safe } from "../settings/model";

/** The stops that one answer ends, or that have the same reason and no card. */
export interface SetupStopPart {
  readonly text: string;
  /** The card that answers it, once Studio has read what changed. */
  readonly card: number | undefined;
}

export interface SetupStopped {
  readonly parts: readonly SetupStopPart[];
  /** Whether the run itself stopped, not only some of its lanes. */
  readonly whole: boolean;
  /** Whether a card waits for any of it. */
  readonly carded: boolean;
  /** Whether the owner's approval ends any of it. */
  readonly waits: boolean;
  /** The lanes that `parts` names with the same reason as their own row gives. */
  readonly lanes: readonly string[];
}

type Stopped = Pick<PausedRunView, "setup_stop" | "setup_cards" | "lane_runs">;

const canWait = (stop: RunSetupStop): boolean => stop.why !== "cli_below_min" && stop.why !== "hooks_not_loaded";

/** The same stop on a lane's own row, in a few words. */
export function laneStopWords(stop: RunSetupStop): string {
  if (stop.why === "cli_below_min") return "stopped, the Claude tool is too old";
  if (stop.why === "hooks_not_loaded") return "stopped, Loomwright's checks didn't load";
  return stop.why === "unreadable" ? "stopped, its setup couldn't be read" : "stopped, its setup changed";
}

/** What this run says of a setup stop, or undefined when it has none. */
export function setupStopped(run: Stopped): SetupStopped | undefined {
  const cardFor = (lane: string | null, stop: RunSetupStop): number | undefined => (canWait(stop) ? run.setup_cards?.find((c) => c.lane === lane)?.card : undefined);
  const whole = run.setup_stop !== undefined;
  // Lanes are said together only where one card answers them all, or where none has a card and the reason is the same.
  const groups = new Map<string, { readonly stop: RunSetupStop; readonly card: number | undefined; readonly lanes: string[] }>();
  const said: string[] = [];
  if (run.setup_stop !== undefined) groups.set("", { stop: run.setup_stop, card: cardFor(null, run.setup_stop), lanes: [] });
  else {
    for (const l of run.lane_runs ?? []) {
      if (l.setup_stop === undefined || l.put_off !== undefined) continue;
      const card = cardFor(l.lane, l.setup_stop);
      const key = card === undefined ? l.setup_stop.why : `card ${card}`;
      const group = groups.get(key);
      if (group === undefined) groups.set(key, { stop: l.setup_stop, card, lanes: [safe(l.lane)] });
      else group.lanes.push(safe(l.lane));
      if (laneStopWords(group?.stop ?? l.setup_stop) === laneStopWords(l.setup_stop)) said.push(l.lane);
    }
  }
  const all = [...groups.values()];
  if (all.length === 0) return undefined;
  return { whole, lanes: said, carded: all.some((g) => g.card !== undefined), waits: all.some((g) => canWait(g.stop)), parts: all.map((g) => ({ card: g.card, text: words(g.stop, g.lanes, g.card !== undefined) })) };
}

function words(stop: RunSetupStop, lanes: readonly string[], card: boolean): string {
  const who = lanes.length === 0 ? "This run" : lanes.length === 1 ? `Lane ${lanes[0]}` : `Lanes ${lanes.slice(0, -1).join(", ")} and ${lanes.at(-1)}`;
  if (stop.why === "cli_below_min") return `${who} stopped: the Claude tool on this computer is too old for Loomwright. Update it, then resume.`;
  if (stop.why === "hooks_not_loaded") return `${who} stopped: Loomwright's own checks didn't load. Resume to try again.`;
  const one = lanes.length > 1 ? ` One answer covers ${lanes.length === 2 ? "both" : `all ${lanes.length}`} lanes.` : "";
  const why = stop.why === "unreadable" ? "Loomwright couldn't read your setup" : "your setup or instructions changed";
  if (!card) return `${who} stopped: ${why}. If no card for it comes up in Approvals, resume it yourself.`;
  return `${lanes.length > 0 ? `${who} ${lanes.length > 1 ? "are" : "is"} waiting` : "Waiting"} for your yes: ${why}.${one}`;
}
