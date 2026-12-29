// The app's side of the keeper's start: what it says in the log, and nothing it does about it. Without these lines a
// keeper that was never started, and one that ended before its first line, look the same.
import type { ChildProcess } from "node:child_process";

/** How a keeper ends when another one already has the profile. Its own number, because 0 is what Electron ends with by itself. */
export const ALREADY_KEPT = 3;

/** Writes that a keeper was started, and how it ended while the app is still there to see it. */
export function sayHowItGoes(child: ChildProcess, say: (line: string) => void): void {
  if (child.pid !== undefined) say(`the keeper is started (process ${child.pid})`);
  child.once("error", (err) => say(`the keeper could not be started (${(err as { code?: string }).code ?? err.name})`));
  child.once("exit", (code, signal) => {
    const who = `the keeper with process ${child.pid}`;
    say(code === ALREADY_KEPT ? `${who} ended, because one already runs` : `${who} ended (${code ?? signal})`);
  });
}
