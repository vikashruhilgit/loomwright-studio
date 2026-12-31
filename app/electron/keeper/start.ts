// What the log says about a keeper's start, from both sides. Without these lines a keeper that was never started, one
// that ended before its first line, and one that failed on its way look the same.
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

/**
 * Runs the keeper's start. One that fails says why and ends as failed. Without this Electron ends it with 0, as if all
 * was well, and nothing tells of it. The code is Windows' own word (such as EPERM). Its message would name the owner's folder.
 */
export async function orSay(work: () => Promise<void>, log: (line: string) => void, end: () => void): Promise<void> {
  try {
    await work();
  } catch (err) {
    const { code, syscall, name } = err as { code?: string; syscall?: string; name?: string };
    log(`the keeper failed (${[code ?? name ?? "error", syscall].filter(Boolean).join(", ")}) and ends`);
    end();
  }
}
