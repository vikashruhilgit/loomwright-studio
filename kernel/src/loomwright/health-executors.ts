// D70: the process-level half of the machine watcher's approved proposal (`../automate/health-propose.ts` holds the card
// and checks it; the automate feature starts no process itself). The cockpit registers these with `setHealthExecutors`
// (`../console/loomwright.ts`). Each runs only after the owner's Allow once on the card, and never throws.
//
// - The run hold: Loomwright's own `automate-hold.sh hold|release <run file>` (D70: Studio never holds, signals or
//   relaunches a lane itself). Its interface is the D70 requirement draft's and is NEEDS VERIFICATION until Loomwright
//   ships it; the card is never offered while the active install lacks the script.
//
// The kill is not here: it is System health's one guarded kill (`../health/kill.ts`), registered as the `kill` executor
// once it lands, so Studio keeps one kill path.
import { join } from "node:path";
import { HOLD_SCRIPT } from "../automate/health-propose.js";
import type { HealthExecutors } from "../automate/health-propose.js";
import { clip } from "../loop/internal.js";
import { parentRunFileOf, runScript } from "./lanes.js";
import type { ScriptRun } from "./lanes.js";

/** The process seam the hold uses (tests replace it). */
export interface ProcessDeps {
  readonly run: ScriptRun;
}

export const realProcessDeps: ProcessDeps = { run: runScript };

/** `automate-hold.sh hold|release` for one run, as the owner (the card's approval is the owner's command). */
export function holdReleaseWith(deps: Pick<ProcessDeps, "run">): HealthExecutors["holdRelease"] {
  return async (install, workspacePath, action, runId, ownerCommand, reason) => {
    const args =
      action === "hold_run"
        ? ["hold", parentRunFileOf(runId), "--by", "owner", "--reason", clip(reason, 200), "--owner-command", ownerCommand]
        : ["release", parentRunFileOf(runId), "--owner-command", ownerCommand];
    try {
      const r = await deps.run(join(install, HOLD_SCRIPT), args, { cwd: workspacePath, timeoutMs: 120_000 });
      const last = `${r.stdout}\n${r.stderr}`.split("\n").map((l) => l.trim()).filter((l) => l !== "").pop() ?? "";
      return r.code === 0 ? `done: ${clip(last === "" ? "automate-hold.sh exited 0" : last, 300)}` : `failed: automate-hold.sh exited ${r.code ?? "on a signal"}: ${clip(last, 300)}`;
    } catch (err) {
      return `failed: ${clip(err instanceof Error ? err.message : String(err), 300)}`;
    }
  };
}
