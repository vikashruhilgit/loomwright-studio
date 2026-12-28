// Every process-group operation the kernel performs lives here. Under src/sessions/ only this module and
// `work-user.ts`, which signals as the sessions' user, import node:child_process.
//
// Targets macOS. Until its parent reaps it, a SIGKILLed leader is a zombie
// that still holds the pgid: on macOS `kill(-pgid, 0 | SIGKILL)` on a group
// holding only that zombie fails with EPERM (probed 2026-10-02), on Linux it
// succeeds; both give ESRCH once it is reaped. Node reaps a child before it
// emits `exit`, so callers wait for `exit` before treating a group as gone.
// `ps -o comm=` prints the full executable path on macOS and a name of at
// most 15 characters on Linux. These differences are handled by callers,
// not engineered around here.
//
// One SIGKILL does not empty a group that is forking: on macOS a
// `kill(-pgid, SIGKILL)` that races a fork misses the new child, which then
// survives in the dead group (re-parented to launchd), and `kill(-pgid, …)`
// can answer EPERM during that race even after the leader exited (probed
// 2026-10-02, docs/OPEN_QUESTIONS.md). Every kill the kernel means as "this
// group is gone" therefore goes through `killGroupUntilGone`.
import { execFile, execFileSync, spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { CREDENTIAL_FD } from "./credential-pipe.js";
import { asWork, execWorkSync, signalWork, workStarter } from "./work-user.js";
import type { GroupLeader, ProcessEntry, ProcessTable, SpawnHooks, StderrSink } from "./types.js";

/** The stderr tail kept for failure records (the last 64 KiB). */
export const STDERR_TAIL_BYTES = 64 * 1024;

/** `killGroupUntilGone`: how long to keep re-killing a group before giving up. */
export const KILL_GROUP_DEADLINE_MS = 2_000;
/** `killGroupUntilGone`: the delay between two kill-and-probe rounds. */
export const KILL_GROUP_INTERVAL_MS = 25;
/** After a SIGKILL (or a stream end), how long to wait for the group leader's `exit`. */
export const LEADER_EXIT_WAIT_MS = 1_000;

/**
 * A pgid the kernel may signal: an integer greater than 1. `0` would signal the
 * kernel's own group and `-1` (negated: `1`) every process it may signal.
 */
export function isValidPgid(pgid: unknown): pgid is number {
  return typeof pgid === "number" && Number.isInteger(pgid) && pgid > 1;
}

function assertValidPgid(pgid: number): void {
  if (!isValidPgid(pgid)) throw new RangeError(`refusing to signal process group ${String(pgid)}`);
}

function errnoCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null ? (err as { code?: string }).code : undefined;
}

/** Keeps the last `limit` bytes written to it. */
export class StderrTail implements StderrSink {
  readonly #limit: number;
  #chunks: Buffer[] = [];
  #size = 0;

  constructor(limit: number = STDERR_TAIL_BYTES) {
    this.#limit = limit;
  }

  append(chunk: Buffer | string): void {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    this.#chunks.push(buf);
    this.#size += buf.length;
    while (this.#size > this.#limit && this.#chunks.length > 0) {
      const first = this.#chunks[0] as Buffer;
      const excess = this.#size - this.#limit;
      if (first.length <= excess) {
        this.#chunks.shift();
        this.#size -= first.length;
      } else {
        this.#chunks[0] = first.subarray(excess);
        this.#size -= excess;
      }
    }
  }

  text(): string {
    return Buffer.concat(this.#chunks).toString("utf8");
  }
}

/**
 * The kernel's `spawnClaudeCodeProcess`: runs the CLI as the leader of a NEW
 * process group (`detached: true`), so the kernel can later signal the whole
 * group, including background shells that outlive the leader (Q5).
 *
 * - `onSpawn(pgid)` is called synchronously right after `spawn` returns. The
 *   SDK calls this function synchronously inside `query()` (probed
 *   2026-10-02), so the caller can record the pgid before any message.
 *   When `child.pid` is undefined the spawn failed: `onSpawn` is not called and
 *   the `error` event reaches the SDK.
 * - `options.signal` is NOT passed to `spawn()` (Node would kill only the
 *   leader). It is the SDK's forwarded signal, fired after its own stdin-EOF
 *   and ~2 s grace; on abort the whole group is killed until gone
 *   (`killGroupUntilGone`). The listener is removed once the leader exits
 *   (Node emits `exit` after reaping it), never before: an abort after that
 *   could signal a pgid already reused by an unrelated process. Background
 *   shells that outlive the leader are still killed by the manager's own
 *   post-session kill; this listener was never the only cleanup.
 * - stderr is always drained (a full pipe would block the CLI) into
 *   `stderrTail` when given.
 * - `hooks.credential` is written to file descriptor `CREDENTIAL_FD` and closed (D235): the CLI reads it once, and it is
 *   never in an environment, an argument or a file.
 * - The child is not `unref()`ed.
 */
export function spawnInNewProcessGroup(
  options: SpawnOptions,
  hooks: SpawnHooks = {},
): ChildProcessByStdio<Writable, Readable, Readable> {
  const launch = asWork(options.command, options.args, hooks.credential !== undefined);
  const child = spawn(launch.command, launch.args, {
    cwd: options.cwd,
    env: options.env,
    stdio: hooks.credential === undefined ? ["pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe", "pipe"],
    detached: true,
  }) as ChildProcessByStdio<Writable, Readable, Readable>;
  if (hooks.credential !== undefined) {
    const pipe = child.stdio[CREDENTIAL_FD] as unknown as Writable;
    // A CLI that died first: its exit is the failure to report, not this write.
    pipe.on("error", () => undefined);
    pipe.end(hooks.credential);
  }

  child.stderr.on("data", (chunk: Buffer) => hooks.stderrTail?.append(chunk));

  const pgid = child.pid;
  if (isValidPgid(pgid)) {
    const killGroup = (): void => {
      // A listener cannot record anything: a group that outlives the deadline
      // is left to the manager's own kill, which records it.
      killGroupUntilGone(pgid).catch(() => undefined);
    };
    if (options.signal.aborted) killGroup();
    else {
      options.signal.addEventListener("abort", killGroup, { once: true });
      child.once("exit", () => options.signal.removeEventListener("abort", killGroup));
    }
    hooks.onSpawn?.(pgid);
  }
  return child;
}

/**
 * `kill(-pgid, signal)`. Returns `true` when signalled and `false` when the
 * group is already gone (`ESRCH`); rethrows anything else (`EPERM`: the group
 * exists but is not ours). Throws `RangeError` for a pgid that is not an
 * integer greater than 1.
 */
/**
 * D95: start `command` as the leader of a new process group, its stdout and stderr on `outFd` (a file, so no pipe ties
 * it to the kernel and a kernel restart leaves it running). Returns the leader's pid, which is the group's pgid. Throws when it did not start.
 */
export function spawnDetachedToFd(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, outFd: number): number {
  const launch = asWork(command, args, false);
  const child = spawn(launch.command, launch.args, { cwd, env, detached: true, stdio: ["ignore", outFd, outFd] });
  if (typeof child.pid !== "number") throw new Error(`${command} did not start`);
  return child.pid;
}

export function killProcessGroup(pgid: number, signal: NodeJS.Signals): boolean {
  assertValidPgid(pgid);
  try {
    signalWork(-pgid, signal);
    return true;
  } catch (err) {
    if (errnoCode(err) === "ESRCH") return false;
    throw err;
  }
}

/**
 * Whether any process is in group `pgid`: `kill(-pgid, 0)` succeeds ⇒ `true`;
 * `ESRCH` ⇒ `false`; `EPERM` ⇒ `true` (it exists but cannot be signalled:
 * not ours, or on macOS a group holding only an unreaped zombie, or one
 * racing a fork).
 * Throws `RangeError` for an invalid pgid.
 */
export function isProcessGroupAlive(pgid: number): boolean {
  assertValidPgid(pgid);
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    const code = errnoCode(err);
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    throw err;
  }
}

export interface KillGroupUntilGoneOptions {
  /** Defaults to `KILL_GROUP_DEADLINE_MS`. */
  readonly deadlineMs?: number;
  /** Defaults to `KILL_GROUP_INTERVAL_MS`. */
  readonly intervalMs?: number;
  /** Defaults to `killProcessGroup`. */
  readonly kill?: (pgid: number, signal: NodeJS.Signals) => boolean;
  /** Defaults to `isProcessGroupAlive`. */
  readonly isAlive?: (pgid: number) => boolean;
  /** Defaults to a `setTimeout` delay. It must yield to the event loop, so Node can reap a killed child. */
  readonly sleep?: (ms: number) => Promise<void>;
}

const timerSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * SIGKILL group `pgid` until it is gone: send SIGKILL, probe with
 * `kill(-pgid, 0)`, and while the group still answers, wait `intervalMs` and
 * send SIGKILL again (a child forked during the previous kill is caught by the
 * next one). `EPERM` from either call means "not gone yet", never "gone": on
 * macOS a group holding only an unreaped zombie answers EPERM, and so can a
 * group that is mid-fork. Resolves `true` once the group is gone (`ESRCH`) and
 * `false` when it still exists after about `deadlineMs` (bounded by a round
 * count, not a clock). Rejects on any other error, and with `RangeError` for
 * an invalid pgid. Stops at the first `ESRCH`, so a pgid reused after that is
 * never signalled.
 */
export async function killGroupUntilGone(pgid: number, options: KillGroupUntilGoneOptions = {}): Promise<boolean> {
  assertValidPgid(pgid);
  const kill = options.kill ?? killProcessGroup;
  const isAlive = options.isAlive ?? isProcessGroupAlive;
  const sleep = options.sleep ?? timerSleep;
  const intervalMs = Math.max(1, options.intervalMs ?? KILL_GROUP_INTERVAL_MS);
  const rounds = Math.max(1, Math.ceil((options.deadlineMs ?? KILL_GROUP_DEADLINE_MS) / intervalMs));
  for (let round = 0; ; round++) {
    try {
      if (!kill(pgid, "SIGKILL")) return true;
    } catch (err) {
      if (errnoCode(err) !== "EPERM") throw err;
    }
    if (!isAlive(pgid)) return true;
    if (round >= rounds) return false;
    await sleep(intervalMs);
  }
}

/** `ps` failed: it is missing, crashed, or printed something unparseable. Never "no such process". */
export class LeaderProbeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LeaderProbeError";
  }
}

/** `readGroupLeader` and `readGroupLeaderAsync` give up on `ps` after this long (and throw). */
const PS_TIMEOUT_MS = 2_000;
const PS_ENV = { PATH: "/usr/bin:/bin", TZ: "UTC", LC_ALL: "C" };

function psArgs(pgid: number): string[] {
  return ["-o", "lstart=", "-o", "comm=", "-p", String(pgid)];
}

/**
 * What one `ps` run means: `absent` ONLY for exit status 1 with nothing on
 * stdout or stderr; anything else that failed throws `LeaderProbeError`.
 */
function leaderFromPs(
  pgid: number,
  failure: { readonly status: unknown; readonly message: string } | undefined,
  stdout: string,
  stderr: string,
): GroupLeader {
  if (failure !== undefined) {
    if (failure.status === 1 && stdout.trim() === "" && stderr.trim() === "") return { status: "absent" };
    throw new LeaderProbeError(`ps failed for pid ${pgid}: ${stderr.trim() !== "" ? stderr.trim() : failure.message}`);
  }
  if (stdout.trim() === "") throw new LeaderProbeError(`ps printed nothing for pid ${pgid}`);
  return { status: "present", ...parseLeaderLine(stdout) };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// `lstart` is `ctime(3)`-shaped on macOS and procps alike: "Fri Oct  2 05:30:54 2026".
const PS_LINE = /^[A-Z][a-z]{2}\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})\s+(\S.*)$/;

/** Parse one `ps -o lstart= -o comm=` line printed with `TZ=UTC`. */
export function parseLeaderLine(line: string): { readonly command: string; readonly startedAtMs: number } {
  const m = PS_LINE.exec(line.trim());
  const month = m === null ? -1 : MONTHS.indexOf(m[1] as string);
  if (m === null || month < 0) throw new LeaderProbeError(`unparseable ps output: ${JSON.stringify(line.slice(0, 200))}`);
  const startedAtMs = Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
  return { command: (m[7] as string).trim(), startedAtMs };
}

/**
 * Process `pgid` (the group's leader, when it still runs): its executable and
 * its start time (1 s resolution), read with
 * `TZ=UTC LC_ALL=C ps -o lstart= -o comm= -p <pgid>`, which macOS and Linux
 * procps both support.
 *
 * - `{status: "absent"}` ONLY when `ps` positively reports no such process:
 *   exit status 1 with nothing on stdout or stderr.
 * - Throws `LeaderProbeError` for anything else (`ps` missing, killed or
 *   slower than `PS_TIMEOUT_MS`, any
 *   other status, a message on stderr, unparseable output), so a caller deciding
 *   whether to kill can never read a failure as "the leader exited".
 *
 * macOS prints the full executable path and Linux a short name, so compare
 * `command` with `leaderBasename`.
 */
export function readGroupLeader(pgid: number): GroupLeader {
  assertValidPgid(pgid);
  let out: string;
  try {
    out = execFileSync("/bin/ps", psArgs(pgid), {
      encoding: "utf8",
      env: PS_ENV,
      stdio: ["ignore", "pipe", "pipe"],
      // Runs synchronously (in the reaper and resume's group check): never block the kernel on a hung ps.
      timeout: PS_TIMEOUT_MS,
    });
  } catch (err) {
    const e = err as { status?: number | null; stdout?: unknown; stderr?: unknown; message?: string };
    const stdout = typeof e.stdout === "string" ? e.stdout : "";
    const stderr = typeof e.stderr === "string" ? e.stderr : "";
    return leaderFromPs(pgid, { status: e.status, message: e.message ?? String(err) }, stdout, stderr);
  }
  return leaderFromPs(pgid, undefined, out, "");
}

/**
 * `readGroupLeader` without blocking the event loop: the same `ps` command,
 * env, `PS_TIMEOUT_MS` timeout and parsing, and the same rules (`absent` ONLY
 * for exit status 1 with nothing on stdout or stderr; anything else rejects
 * with `LeaderProbeError`). Rejects with `RangeError` for an invalid pgid.
 * Used for the leader's start time at spawn, which nothing waits for.
 */
export async function readGroupLeaderAsync(pgid: number): Promise<GroupLeader> {
  assertValidPgid(pgid);
  return new Promise<GroupLeader>((resolve, reject) => {
    execFile("/bin/ps", psArgs(pgid), { encoding: "utf8", env: PS_ENV, timeout: PS_TIMEOUT_MS }, (err, stdout, stderr) => {
      try {
        // execFile's `code` is the exit status when ps ran and exited non-zero.
        const failure = err === null ? undefined : { status: (err as { code?: unknown }).code, message: err.message };
        resolve(leaderFromPs(pgid, failure, stdout, stderr));
      } catch (e) {
        reject(e);
      }
    });
  });
}

/**
 * D123: the parent pid of process `pid`, read with `ps -o ppid= -p <pid>`, or `undefined` ONLY when `ps` positively
 * reports no such process (exit status 1 with nothing printed). Throws `LeaderProbeError` for anything else, as
 * `readGroupLeader` does. A CLI that is still the child of the kernel that started it belongs to that live kernel, perhaps
 * one over a copied data dir, and is never another kernel's to reap. A dead kernel's CLI has been given another parent:
 * launchd (pid 1) on a Mac, a process that stays alive in WSL2.
 */
export function readParentPid(pid: number): number | undefined {
  assertValidPgid(pid);
  let out: string;
  try {
    out = execFileSync("/bin/ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8", env: PS_ENV, stdio: ["ignore", "pipe", "pipe"], timeout: PS_TIMEOUT_MS });
  } catch (err) {
    const e = err as { status?: number | null; stdout?: unknown; stderr?: unknown; message?: string };
    if (e.status === 1 && String(e.stdout ?? "").trim() === "" && String(e.stderr ?? "").trim() === "") return undefined;
    throw new LeaderProbeError(`ps failed for pid ${pid}: ${String(e.stderr ?? "").trim() || (e.message ?? "unknown error")}`);
  }
  const t = out.trim();
  if (!/^\d+$/.test(t)) throw new LeaderProbeError(`unparseable ps ppid for pid ${pid}: ${JSON.stringify(t.slice(0, 80))}`);
  return Number(t);
}

/** D123: whether process `pid` runs (`kill(pid, 0)`; `EPERM` is a process of another user, so it runs). */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return errnoCode(err) === "EPERM";
  }
}

/** The basename of a `readGroupLeader` command. */
export function leaderBasename(command: string): string {
  return basename(command.trim());
}

// `pid ppid pgid` then the `lstart` + `comm` tail `parseLeaderLine` reads.
const SNAPSHOT_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*)$/;

/**
 * Parse `ps -A -o pid= -o ppid= -o pgid= -o lstart= -o comm=` printed with
 * `LC_ALL=C TZ=UTC` (so `lstart` is the English `ctime(3)` shape and UTC).
 * `comm` is last because it may contain spaces; everything after `lstart` is
 * the command. Blank lines are ignored. Throws `LeaderProbeError` on any other
 * line it cannot read: a caller never acts on a table it only half understood.
 */
export function parseProcessTable(text: string): ProcessTable {
  const table: ProcessEntry[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const m = SNAPSHOT_LINE.exec(line);
    if (m === null) throw new LeaderProbeError(`unparseable ps -A output: ${JSON.stringify(line.slice(0, 200))}`);
    const { command, startedAtMs } = parseLeaderLine(m[4] as string);
    table.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), startedAtMs, command });
  }
  return table;
}

/** `snapshotProcessTable`'s output can be large on a busy machine. */
const PS_SNAPSHOT_MAX_BUFFER = 16 * 1024 * 1024;

/**
 * Every process on the host, read once without blocking the event loop:
 * `LC_ALL=C TZ=UTC ps -A -o pid= -o ppid= -o pgid= -o lstart= -o comm=`
 * (macOS and Linux procps both support it; `ps -o sess` prints 0 on macOS, so
 * sessions are never read). Rejects with `LeaderProbeError` when `ps` fails,
 * is slower than `PS_TIMEOUT_MS`, or prints anything `parseProcessTable`
 * cannot read: a failed snapshot is never read as "no processes".
 */
export async function snapshotProcessTable(): Promise<ProcessTable> {
  const args = ["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid=", "-o", "lstart=", "-o", "comm="];
  return new Promise<ProcessTable>((resolve, reject) => {
    execFile(
      "/bin/ps",
      args,
      { encoding: "utf8", env: PS_ENV, timeout: PS_TIMEOUT_MS, maxBuffer: PS_SNAPSHOT_MAX_BUFFER },
      (err, stdout, stderr) => {
        if (err !== null) {
          reject(new LeaderProbeError(`ps -A failed: ${stderr.trim() !== "" ? stderr.trim() : err.message}`));
          return;
        }
        try {
          const table = parseProcessTable(stdout);
          if (table.length === 0) throw new LeaderProbeError("ps -A printed no process");
          resolve(table);
        } catch (e) {
          reject(e);
        }
      },
    );
  });
}

/**
 * The process groups `leaderPid`'s descendants run in, other than the leader's
 * own group (`leaderPid` is the CLI, the leader of its group). A descendant is
 * found by walking parent pids down from `leaderPid`, across any session or
 * group a child created (the Bash tool's commands run in a new session and
 * group, outside the CLI's). One entry per group: the group's leader (the
 * process whose pid is the pgid), which is what identifies the group later.
 *
 * A group whose leader is not in `table` (it exited, leaving the rest of its
 * group running) is NOT returned: without the leader's executable and start
 * time nothing could later prove that pgid still names this group rather than
 * an unrelated one that reused it, so it could never be killed safely.
 * A process re-parented away from the tree (its parent exited, so its ppid is
 * now 1) is not reachable by this walk; the caller polls often enough to see
 * it while its parent still lives (see `docs/ARCHITECTURE.md`).
 */
export function descendantGroups(table: ProcessTable, leaderPid: number): ProcessEntry[] {
  const children = new Map<number, ProcessEntry[]>();
  const byPid = new Map<number, ProcessEntry>();
  for (const p of table) {
    byPid.set(p.pid, p);
    const list = children.get(p.ppid) ?? [];
    list.push(p);
    children.set(p.ppid, list);
  }
  const groups = new Map<number, ProcessEntry>();
  const seen = new Set<number>([leaderPid]);
  const queue = [leaderPid];
  while (queue.length > 0) {
    const pid = queue.shift() as number;
    for (const child of children.get(pid) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      queue.push(child.pid);
      if (child.pgid === leaderPid || !isValidPgid(child.pgid) || groups.has(child.pgid)) continue;
      const groupLeader = byPid.get(child.pgid);
      if (groupLeader !== undefined) groups.set(child.pgid, groupLeader);
    }
  }
  return [...groups.values()];
}

/**
 * The pids of the owner's processes whose environment holds `name=value`
 * exactly (D88: which processes still carry a session's `GH_CONFIG_DIR`).
 * Rejects when the process table cannot be read: a failed probe is never read
 * as "nobody holds it" here; the caller decides what a failure means.
 *
 * Linux reads `/proc/<pid>/environ` (NUL-separated, exact). macOS has no
 * `/proc`, and `ps -E` prints a process's environment after its arguments
 * with nothing between them, so an argument that merely names the value would
 * look like a holder. It is read twice instead, `ps -ww -o pid= -o command=`
 * without `-E` and with it, and only what `-E` adds after the arguments is
 * searched (`envTailsFromPs`). A process that started or ended between the two
 * reads is in one of them only and is skipped.
 *
 * macOS hides an Apple platform binary's environment (`/bin/bash`, `/bin/sleep`)
 * from `ps -E` entirely, so a helper run by one is found only by the manager's
 * tool-group tracking (D88). Captured on macOS 26.6.2:
 * `docs/evidence/d88-ps-env-platform-binary-2026-12-13.md`.
 */
export async function pidsHoldingEnv(name: string, value: string): Promise<number[]> {
  if (process.platform === "linux") return pidsHoldingEnvLinux(`${name}=${value}`);
  const uid = String(process.getuid?.() ?? "");
  const read = (env: boolean): Promise<string> =>
    new Promise<string>((resolve, reject) => {
      const args = [...(env ? ["-E"] : []), "-ww", "-U", uid, "-o", "pid=", "-o", "command="];
      execFile("/bin/ps", args, { encoding: "utf8", env: PS_ENV, timeout: PS_TIMEOUT_MS * 5, maxBuffer: PS_SNAPSHOT_MAX_BUFFER * 4 }, (err, stdout, stderr) => {
        if (err !== null) reject(new LeaderProbeError(`ps -U failed: ${stderr.trim() !== "" ? stderr.trim() : err.message}`));
        else resolve(stdout);
      });
    });
  const [plain, withEnv] = await Promise.all([read(false), read(true)]);
  const holders: number[] = [];
  for (const [pid, tail] of envTailsFromPs(plain, withEnv)) if (envTailHolds(tail, `${name}=${value}`)) holders.push(pid);
  return holders;
}

/** A `pid=` `command=` line: the pid, then any run of whitespace (ps pads the pid column), then the command. */
const PS_PID_LINE = /^\s*(\d+)\s+(.*)$/;

/** `pid=` `command=` lines as a map: the text after the pid and the whitespace that follows it. */
function psCommandLines(text: string): Map<number, string> {
  const lines = new Map<number, string>();
  for (const line of text.split("\n")) {
    const m = PS_PID_LINE.exec(line);
    if (m !== null) lines.set(Number(m[1]), m[2] as string);
  }
  return lines;
}

/**
 * For each pid in both reads, what `ps -E` printed after the process's
 * arguments (its environment, space-separated). An environment value may hold
 * a newline, so a `-E` line starts a new process only when its pid is in the
 * plain read and it starts with that process's plain line; a line with no
 * leading pid continues the one before (joined with a space). A pid the plain
 * read lacks, or whose `-E` line does not start with its plain line (it
 * started or exec'd between the reads), is skipped with its continuations.
 */
export function envTailsFromPs(plain: string, withEnv: string): Map<number, string> {
  const before = psCommandLines(plain);
  const tails = new Map<number, string>();
  let current: number | undefined;
  for (const line of withEnv.split("\n")) {
    const m = PS_PID_LINE.exec(line);
    const pid = m === null ? undefined : Number(m[1]);
    const args = pid === undefined ? undefined : before.get(pid);
    if (pid !== undefined && args !== undefined && (m?.[2] as string).startsWith(args)) {
      current = pid;
      tails.set(pid, (m?.[2] as string).slice(args.length));
    } else if (m === null && current !== undefined) {
      tails.set(current, `${tails.get(current) ?? ""} ${line}`);
    } else {
      // A process the plain read does not have (or that exec'd between the reads): skipped, with any line that continues it.
      current = undefined;
    }
  }
  return tails;
}

/** `entry` (`NAME=value`) is one whole whitespace-separated item of `tail`: preceded by whitespace and followed by whitespace or the end. */
export function envTailHolds(tail: string, entry: string): boolean {
  let from = 0;
  for (;;) {
    const at = tail.indexOf(entry, from);
    if (at < 0) return false;
    const after = at + entry.length;
    if (at > 0 && /\s/.test(tail[at - 1] as string) && (after === tail.length || /\s/.test(tail[after] as string))) return true;
    from = at + 1;
  }
}

/**
 * Linux shows a process's environment only to its own user. So the sessions' user looks at its own, and a look that
 * fails throws: "nobody holds it" would let a token be removed while a session uses it.
 */
function pidsHoldingEnvLinux(entry: string): number[] {
  const holders: number[] = [];
  const mine = process.getuid?.();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      if (mine !== undefined && statSync(`/proc/${name}`).uid !== mine) continue;
      if (readFileSync(`/proc/${name}/environ`, "latin1").split("\0").includes(entry)) holders.push(Number(name));
    } catch {
      // Gone between the listing and the read, or not ours to read.
    }
  }
  if (workStarter() !== undefined) {
    const look = 'for p in /proc/[0-9]*; do [ -O "$p" ] && grep -qzxFe "$0" "$p/environ" 2>/dev/null && echo "${p#/proc/}"; done; echo done';
    const said = execWorkSync("/bin/bash", ["-c", look, entry], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n");
    if (said.pop() !== "done") throw new Error("the sessions' processes could not be read");
    holders.push(...said.map(Number));
  }
  return holders;
}
