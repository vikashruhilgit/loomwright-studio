// D70: the process-level half of a watching Manager's approved proposal (`../automate/health-propose.ts` holds the card
// and checks it; the automate feature starts no process itself). The cockpit registers these with `setHealthExecutors`
// (`../console/loomwright.ts`). Each runs only after the owner's Allow once on the card, and never throws.
//
// - The run hold: Loomwright's own `automate-hold.sh hold|release <run file>` (D70: Studio never holds, signals or
//   relaunches a lane itself). Its interface is the D70 requirement draft's and is NEEDS VERIFICATION until Loomwright
//   ships it; the card is never offered while the active install lacks the script.
// - The kill: the pid's start time (`ps -o lstart=`, the lanes' `psRead`) is read again and must equal the one the owner saw, so a reused pid
//   is never signalled; then TERM, and KILL only if the same process still runs `KILL_GRACE_MS` later.
import { join } from "node:path";
import { HOLD_SCRIPT, KILL_GRACE_MS, sameStart } from "../automate/health-propose.js";
import type { HealthExecutors } from "../automate/health-propose.js";
import { clip } from "../loop/internal.js";
import { parentRunFileOf, psRead, runScript } from "./lanes.js";
import type { ScriptRun } from "./lanes.js";

/** The process seams the two executors use (tests replace them). */
export interface ProcessDeps {
  readonly run: ScriptRun;
  /** A pid's `ps -o lstart=` line, or `undefined` when it is not running. */
  readonly lstartOf: (pid: number) => Promise<string | undefined>;
  readonly signal: (pid: number, signal: "SIGTERM" | "SIGKILL") => void;
  readonly sleep: (ms: number) => Promise<void>;
}

export const realProcessDeps: ProcessDeps = {
  run: runScript,
  // The lanes' own `ps -ww -o lstart= -o command= -p <pid>` reader (no second `ps` caller); a `ps` failure throws, which the kill reports as failed.
  lstartOf: async (pid) => psRead(pid)?.lstart,
  signal: (pid, signal) => process.kill(pid, signal),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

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

/** The guarded kill. */
export function killWith(deps: Omit<ProcessDeps, "run">): HealthExecutors["kill"] {
  return async (pid, lstart) => {
    try {
      const before = await deps.lstartOf(pid);
      if (before === undefined) return `not done: pid ${pid} is no longer running`;
      if (!sameStart(before, lstart)) return `not done: pid ${pid} is now a different process (started ${before}, not ${lstart}); nothing was signalled`;
      deps.signal(pid, "SIGTERM");
      for (let waited = 0; waited < KILL_GRACE_MS; waited += 500) {
        await deps.sleep(500);
        const still = await deps.lstartOf(pid);
        if (still === undefined || !sameStart(still, lstart)) return `done: pid ${pid} ended after TERM`;
      }
      const last = await deps.lstartOf(pid);
      if (last === undefined || !sameStart(last, lstart)) return `done: pid ${pid} ended after TERM`;
      deps.signal(pid, "SIGKILL");
      return `done: pid ${pid} did not end ${KILL_GRACE_MS / 1000} s after TERM and was sent KILL`;
    } catch (err) {
      return `failed: ${clip(err instanceof Error ? err.message : String(err), 300)}`;
    }
  };
}
