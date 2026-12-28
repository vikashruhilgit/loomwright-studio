// The sessions' own user (D238). In Studio's Linux the kernel runs as `studio`, and everything that works in a project
// as `studio-work`, so nothing there can open what the kernel keeps. The one way from the first to the second is a
// small starter (`windows/linux/as-work.c`). On a Mac there is no second user: everything here is then Node's own call.
//
// The kernel never starts git, gh or a script in a project any other way: git obeys settings kept in the project, and a
// session could have written them (`test/work-user.test.ts` looks for one that does).
import { execFile, execFileSync, spawn } from "node:child_process";
import type { ChildProcess, ExecFileException, ExecFileOptionsWithStringEncoding, ExecFileSyncOptions, ExecFileSyncOptionsWithStringEncoding, SpawnOptions } from "node:child_process";
import { existsSync } from "node:fs";
import { stripCredentialEnv } from "../auth/credential-env.js";

/** The starter, or `undefined` on a computer without a second user. A parameter below only for the tests. */
export function workStarter(): string | undefined {
  const path = "/opt/studio/as-work";
  return process.platform === "linux" && existsSync(path) ? path : undefined;
}

const SIGNAL_WITHIN_MS = 2_000;
/** `timeout`'s own answer when it ended the command. */
const TIMED_OUT = 124;

/** What crosses over: never a credential of the kernel's own. The starter sets the home, the user and the paths. */
const crossing = <O extends { readonly env?: NodeJS.ProcessEnv | undefined }>(options: O): O => ({ ...options, env: stripCredentialEnv(options.env ?? process.env) });

const codeOf = (err: unknown): unknown => (err as { code?: unknown }).code;

/** Bash's own `kill`: the program of that name reads a process group differently from one Linux to the next. */
export const killArgs = (pid: number, signal: NodeJS.Signals): string[] => ["/bin/bash", "-c", 'kill -s "$0" -- "$1"', signal.replace(/^SIG/, ""), String(pid)];

/** What `signalWork` needs from the computer; the seam tests replace. */
export interface SignalDeps {
  readonly kill: (pid: number, signal: NodeJS.Signals | 0) => void;
  readonly hasStarter: () => boolean;
  /** Sends the signal as the sessions' user. Throws when it was not sent. */
  readonly killAsWork: (pid: number, signal: NodeJS.Signals) => void;
}

const real: SignalDeps = {
  kill: (pid, signal) => void process.kill(pid, signal),
  hasStarter: () => workStarter() !== undefined,
  killAsWork: (pid, signal) => void execWorkSync("/bin/bash", killArgs(pid, signal).slice(1), { stdio: "ignore", timeout: SIGNAL_WITHIN_MS }),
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
    if (codeOf(err) !== "EPERM" || !deps.hasStarter()) throw err;
    try {
      deps.killAsWork(pid, signal);
    } catch {
      // It may have ended in between: that is ESRCH from here. Still there: the first answer stands.
      deps.kill(pid, 0);
      throw err;
    }
  }
}

/** Node's `child.kill` can't reach the sessions' user, and Node calls it itself at a time or size limit. */
function reachable<C extends ChildProcess>(child: C): C {
  child.kill = (signal) => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return false;
    try {
      signalWork(child.pid, (signal ?? "SIGTERM") as NodeJS.Signals);
      return true;
    } catch {
      return false;
    }
  };
  return child;
}

/** `spawn` as the sessions' user. `C` says which pipes `options.stdio` opens, as `spawn`'s own types would. */
export function spawnWork<C extends ChildProcess>(file: string, args: readonly string[], options: SpawnOptions, starter = workStarter()): C {
  return (starter === undefined ? spawn(file, [...args], options) : reachable(spawn(starter, [file, ...args], crossing(options)))) as C;
}

/** `execFile` as the sessions' user. */
export function execWork(
  file: string,
  args: readonly string[],
  options: ExecFileOptionsWithStringEncoding,
  done: (err: ExecFileException | null, stdout: string, stderr: string) => void,
  starter = workStarter(),
): ChildProcess {
  return starter === undefined ? execFile(file, [...args], options, done) : reachable(execFile(starter, [file, ...args], crossing(options), done));
}

/**
 * `execFileSync` as the sessions' user. Node waits here for as long as the command runs, and it aborts the whole kernel
 * when it may not stop its own child. So that child is a shell of the kernel's own, and the time limit is kept by
 * `timeout` on the other side, a little before Node's.
 */
type Limited = { readonly timeout: number };
export function execWorkSync(file: string, args: readonly string[], options: ExecFileSyncOptionsWithStringEncoding & Limited, starter?: string): string;
export function execWorkSync(file: string, args: readonly string[], options: ExecFileSyncOptions & Limited, starter?: string): string | Buffer;
export function execWorkSync(file: string, args: readonly string[], options: ExecFileSyncOptions & Limited, starter = workStarter()): string | Buffer {
  if (starter === undefined) return execFileSync(file, [...args], options);
  try {
    return execFileSync("/bin/sh", ["-c", '"$@"; exit $?', "sh", starter, "timeout", "--kill-after=1", String(options.timeout / 1000), file, ...args], { ...crossing(options), timeout: options.timeout + 2_000 });
  } catch (err) {
    if ((err as { status?: unknown }).status === TIMED_OUT) throw Object.assign(err as Error, { code: "ETIMEDOUT", signal: "SIGTERM" });
    throw err;
  }
}
