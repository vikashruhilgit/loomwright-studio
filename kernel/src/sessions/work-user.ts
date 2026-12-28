// The sessions' own user (D238). In Studio's Linux the kernel runs as `studio`, and everything that works in a project
// as `studio-work`, so nothing there can open what the kernel keeps. The one way from the first to the second is a
// small starter (`windows/linux/as-work.c`). On a Mac there is no second user, and nothing here does anything.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

export const STARTER = "/opt/studio/as-work";
const SIGNAL_WITHIN_MS = 2_000;

/** What `signalWork` needs from the computer; the seam tests replace. */
export interface SignalDeps {
  readonly kill: (pid: number, signal: NodeJS.Signals | 0) => void;
  readonly hasStarter: () => boolean;
  /** Sends the signal as the sessions' user. Throws when it was not sent. */
  readonly killAsWork: (pid: number, signal: NodeJS.Signals) => void;
}

const real: SignalDeps = {
  kill: (pid, signal) => void process.kill(pid, signal),
  hasStarter: () => process.platform === "linux" && existsSync(STARTER),
  killAsWork: (pid, signal) => void execFileSync(STARTER, ["/bin/kill", "-s", signal.replace(/^SIG/, ""), "--", String(pid)], { env: {}, stdio: "ignore", timeout: SIGNAL_WITHIN_MS }),
};

/**
 * `process.kill(pid, signal)`, also for a process of the sessions' user: Linux refuses one user's signal to another's
 * process, so it is sent as that user, who can reach only its own. Throws as `process.kill` does: `ESRCH` when there is
 * no such process, `EPERM` when it is neither the kernel's nor the sessions'.
 */
export function signalWork(pid: number, signal: NodeJS.Signals, deps: SignalDeps = real): void {
  try {
    deps.kill(pid, signal);
  } catch (err) {
    if ((err as { code?: string }).code !== "EPERM" || !deps.hasStarter()) throw err;
    try {
      deps.killAsWork(pid, signal);
    } catch {
      // It may have ended in between: that is ESRCH from here. Still there: the first answer stands.
      deps.kill(pid, 0);
      throw err;
    }
  }
}
