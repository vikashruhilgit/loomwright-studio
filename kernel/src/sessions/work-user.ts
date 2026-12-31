// The sessions' own user (D238). In Studio's Linux the kernel runs as `studio`, and everything that works in a project
// as `studio-work`, so nothing there can open what the kernel keeps. The one way from the first to the second is a
// small starter (`windows/linux/as-work.c`). On a Mac there is no second user: everything here is then Node's own call.
//
// The kernel never starts git, gh or a script in a project any other way: git obeys settings kept in the project, and a
// session could have written them (`test/work-user.test.ts` looks for one that does). There each of them also runs in
// the project's own box (D321, `fence/project-box.ts`), as the project's Loomwright runs do.
import { basename } from "node:path";
import { held } from "../loop/holds.js";
import { execFile, execFileSync, spawn } from "node:child_process";
import type { ChildProcess, ExecFileException, ExecFileOptionsWithStringEncoding, ExecFileSyncOptions, ExecFileSyncOptionsWithStringEncoding, SpawnOptions } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripCredentialEnv } from "../auth/credential-env.js";

const STARTER = "/opt/studio/as-work";
/** Studio's own Linux: this very kernel lies in its folder there. So it is known also when the starter is gone. */
const inStudiosLinux = (): boolean => fileURLToPath(import.meta.url).startsWith("/opt/studio/");

/**
 * The starter, or `undefined` on a computer without a second user. In Studio's Linux it is named also when it is missing:
 * whatever goes through it then fails, and nothing runs as the kernel's own user. A parameter below only for the tests.
 */
export function workStarter(): string | undefined {
  return process.platform === "linux" && (inStudiosLinux() || existsSync(STARTER)) ? STARTER : undefined;
}

/** Why nothing can be started through the starter, for the owner; `undefined` when it is as it should be, or there is no second user. */
export function starterFault(starter = workStarter(), others = starter === STARTER): string | undefined {
  if (starter === undefined) return undefined;
  try {
    accessSync(starter, constants.X_OK);
    // Linux starts it as root, and only so can it become the sessions' user.
    const its = statSync(starter);
    if (!others || (its.uid === 0 && (its.mode & 0o4000) !== 0)) return undefined;
  } catch {
    // Missing, or not to be started.
  }
  return "the program that starts everything as the sessions' own user is missing or damaged";
}

/** The home of the sessions' user, or this one's where there is no other. `~` in a session's command is this. */
export function workHome(): string {
  return workStarter() === undefined ? homedir() : "/home/studio-work";
}

/** The user whose programs these are: the kernel's own, or the sessions' where there is one. Undefined when it can't be read. */
export function ownUid(): number | undefined {
  if (workStarter() === undefined) return process.getuid?.();
  try {
    return statSync(workHome()).uid;
  } catch {
    return undefined;
  }
}

/**
 * The folder for what the kernel and a session both use for a short time. The two users share no temporary folder: this
 * is one of the few folders in Studio's own that a session has (`windows/linux/files/opt/studio/views` lists them).
 */
export function sharedTmp(dataDir: string): string {
  if (workStarter() === undefined) return realpathSync(tmpdir());
  const dir = join(dataDir, "session-tmp");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Where a command is started, and what it needs besides the project. */
export interface BoxedPlace {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** The project it has to be in, by any place there: another one, or none, is refused. */
  readonly project?: string;
  /** Folders of Studio's own that it writes in. */
  readonly writes?: readonly string[];
  /** It can start Claude for a run: it has the run's key, or else the box gets the Claude login. No other command gets either. */
  readonly signsIn?: boolean;
  /** A run's own session, not a command of the kernel's. */
  readonly session?: boolean;
  /** Also where there is no project: it then writes only in the folders of its own. Without it, a command there has no box. */
  readonly always?: boolean;
}

/** In a run session's own folder: its number in the box, a line for each start. Loomwright's run lock names its holder by it. */
export const BOX_NUMBERS = "box-numbers";

export interface ProjectBox {
  /** `open`: the owner turned the boxes off, or something that was started without one still runs there. */
  mode(place: string): "box" | "open";
  /** The command in the box of the project `at.cwd` is in, or `undefined` when none is to be around it. Throws when it can't be made. */
  wrap(command: { readonly command: string; readonly args: readonly string[] }, at: BoxedPlace): { readonly command: string; readonly args: string[] } | undefined;
  /**
   * Where the kernel finds what a program in a box calls `place`. Loomwright makes worktrees beside the project and in
   * the temporary folder: in the box both are the project's own. `project`: whose, by any place there.
   */
  seen(place: string, project: string): string;
  /**
   * The number the kernel knows a program by, for the number `pid` that a file in the project at `place` names it by.
   * `undefined`: no such program runs. Throws when that can't be told. `fresh`: looked up now, for what acts on it.
   */
  number(place: string, pid: number, fresh?: boolean): number | undefined;
}

let projectBox: ProjectBox | undefined;
/** Set once at the kernel's start, in Studio's Linux only. */
export function useProjectBox(box: ProjectBox | undefined): void {
  projectBox = box;
}

/** `ProjectBox.number`, which is the number itself where there are no boxes. */
export const programAt = (place: string, pid: number, fresh?: boolean): number | undefined => (projectBox === undefined ? pid : projectBox.number(place, pid, fresh));

let asking: string | undefined;
/**
 * What `look` starts and looks up is for the project at `project` alone: a command of its elsewhere is refused. For what a
 * session asks, where the places are the session's own words. `look` answers before anything else runs.
 */
export function forProject<T>(project: string | null | undefined, look: () => T): T {
  const before = asking;
  asking = project ?? undefined;
  try {
    return look();
  } finally {
    asking = before;
  }
}

/** `ProjectBox.seen` for the project of `forProject`, or the place itself. */
export const seenAt = (place: string): string => (asking === undefined ? place : (projectBox?.seen(place, asking) ?? place));

const OF_RUN = Symbol("a run's own environment");
/** Marks what the kernel made for a run's lanes, copies of it too: its key crosses over with it, as with the run's own session. */
export function runsOwn<E extends object>(env: E, starter = workStarter()): E {
  return starter === undefined ? env : { ...env, [OF_RUN]: true };
}
const isRunsOwn = (env: object | undefined): boolean => (env as { [OF_RUN]?: true } | undefined)?.[OF_RUN] === true;
/** What crosses over: never a credential of the kernel's own. The starter sets the home, the user and the paths. */
const crossingEnv = (env: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv => (env !== undefined && isRunsOwn(env) ? env : stripCredentialEnv(env ?? process.env));

type Started = { readonly file: string; readonly args: readonly string[]; readonly boxed: boolean; readonly cwd?: string };
/** What the kernel starts itself, with the project's box around it when it is started in one. */
function placed(file: string, args: readonly string[], options: { readonly cwd?: string | URL | undefined; readonly env?: NodeJS.ProcessEnv | undefined }, starter: string): Started {
  const fault = starterFault(starter);
  if (fault !== undefined) throw new Error(fault);
  const at = basename(file) === "git" && args[0] === "-C" ? args[1] : options.cwd;
  const box = projectBox === undefined || at === undefined ? undefined : projectBox.wrap({ command: file, args }, { cwd: String(at), env: crossingEnv(options.env), signsIn: isRunsOwn(options.env), ...(asking === undefined ? {} : { project: asking }) });
  return box === undefined ? { file, args, boxed: false } : { file: box.command, args: box.args, boxed: true, cwd: workHome() };
}

const SIGNAL_WITHIN_MS = 2_000;
/** No program has this name. */
const NOWHERE = "/nonexistent/studio";
/** `timeout`'s own answer when it ended the command. */
const TIMED_OUT = 124;

/** Where the box is entered from: the folder itself may be only in there. */
const from = (at: Started): { readonly cwd?: string } => (at.cwd === undefined ? {} : { cwd: at.cwd });

const crossing = <O extends { readonly env?: NodeJS.ProcessEnv | undefined }>(options: O): O => ({ ...options, env: crossingEnv(options.env) });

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

/** The box's own process stands between the kernel and the command, and passes no signal on. Before the command has started, it is all there is. */
function innerOf(pid: number): number {
  try {
    const inner = Number(execFileSync("/bin/ps", ["-o", "pid=", "--ppid", String(pid)], { encoding: "utf8", timeout: SIGNAL_WITHIN_MS, stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n")[0]);
    return Number.isSafeInteger(inner) && inner > 1 ? inner : pid;
  } catch {
    return pid;
  }
}

/** Node's `child.kill` can't reach the sessions' user, and Node calls it itself at a time or size limit. */
function reachable<C extends ChildProcess>(child: C, boxed: boolean): C {
  child.kill = (signal) => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return false;
    try {
      const how = (signal ?? "SIGTERM") as NodeJS.Signals;
      const inner = boxed ? innerOf(child.pid) : child.pid;
      signalWork(inner, how);
      if (how === "SIGKILL" && inner !== child.pid) signalWork(child.pid, how);
      return true;
    } catch {
      return false;
    }
  };
  return child;
}

/** `spawn` as the sessions' user. `C` says which pipes `options.stdio` opens, as `spawn`'s own types would. */
export function spawnWork<C extends ChildProcess>(file: string, args: readonly string[], options: SpawnOptions, starter = workStarter()): C {
  if (starter === undefined) return spawn(file, [...args], options) as C;
  let at: Started;
  try {
    at = placed(file, args, options, starter);
  } catch (err) {
    // As every other failure to start: an `error` event, later.
    const none = spawn(NOWHERE, [], { stdio: options.stdio ?? "pipe" });
    const emit = none.emit.bind(none) as (event: string, ...more: unknown[]) => boolean;
    none.emit = (event: string, ...more: unknown[]) => emit(event, ...(event === "error" ? [err] : more));
    return none as C;
  }
  return reachable(spawn(starter, [at.file, ...at.args], { ...crossing(options), ...from(at) }), at.boxed) as C;
}

/**
 * The launch of a session's own program, or of a step that outlives it, as the sessions' user. Its environment goes
 * along whole: the kernel made it for this session. `key`: file 3 is the pipe with the session's key.
 */
export function asWork(command: string, args: readonly string[], key: boolean, starter = workStarter()): { readonly command: string; readonly args: string[] } {
  return starter === undefined ? { command, args: [...args] } : { command: starter, args: [...(key ? ["--key"] : []), command, ...args] };
}

/** `execFile` as the sessions' user. */
export function execWork(
  file: string,
  args: readonly string[],
  options: ExecFileOptionsWithStringEncoding,
  done: (err: ExecFileException | null, stdout: string, stderr: string) => void,
  starter = workStarter(),
): ChildProcess {
  if (starter === undefined) return execFile(file, [...args], options, done);
  let at: Started;
  try {
    at = placed(file, args, options, starter);
  } catch (err) {
    // As every other failure to start: said to `done`, later.
    return execFile(NOWHERE, [], { encoding: "utf8" }, (none) => done(Object.assign(none as ExecFileException, { message: err instanceof Error ? err.message : String(err) }), "", ""));
  }
  return reachable(execFile(starter, [at.file, ...at.args], { ...crossing(options), ...from(at) }, done), at.boxed);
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
  return held(`${basename(file)} ${args[0] === undefined ? "" : basename(args[0])}`.trim(), () => runWorkSync(file, args, options, starter));
}

function runWorkSync(file: string, args: readonly string[], options: ExecFileSyncOptions & Limited, starter: string | undefined): string | Buffer {
  if (starter === undefined) return execFileSync(file, [...args], options);
  const at = placed(file, args, options, starter);
  try {
    return execFileSync("/bin/sh", ["-c", '"$@"; exit $?', "sh", starter, "timeout", "--kill-after=1", String(options.timeout / 1000), at.file, ...at.args], { ...crossing(options), ...from(at), timeout: options.timeout + 2_000 });
  } catch (err) {
    if ((err as { status?: unknown }).status === TIMED_OUT) throw Object.assign(err as Error, { code: "ETIMEDOUT", signal: "SIGTERM" });
    throw err;
  }
}
