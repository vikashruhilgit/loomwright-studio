#!/usr/bin/env node
// The `studio` CLI (item 08, AC4): talks to the kernel's loopback API.
//
//   studio status [--json]   a short summary of GET /status (or its raw JSON)
//   studio stop --all        POST /stop-all: the kill switch
//   studio resume            POST /resume: release the kill switch and an
//                            owner pause (phase 5 item 05), saying which
//   studio session abandon <id> [--yes]
//                            POST /sessions/<id>/abandon: release an orphaned
//                            leader_unverified row, or dismiss an interrupted
//                            one (D128) (asks first unless --yes)
//   studio session stop <id> POST /sessions/<id>/stop: stop one session
//                            gracefully (phase 5 item 04)
//   studio session kill <id> [--yes]
//                            POST /sessions/<id>/kill: kill one session at
//                            once, no grace (asks first unless --yes)
//   studio service install   copy the kernel to <dataDir>/app/<version>, write
//                            and load the launchd agent, and check it starts
//                            (item 09, H07, macOS)
//   studio service uninstall unload and remove it and <dataDir>/app/
//
// `service` needs no running daemon to begin with; install's start check then
// reads the new kernel's api.json and the Keychain token, with the same rules
// as the other commands. Those only ever connect to 127.0.0.1 on the port in
// <dataDir>/api.json, and read or send the Keychain token only after checking
// that api.json's pid is alive. The CLI never prints the token.
//
// Later features add subcommands through their contributions
// (`FeatureContribution.subcommands`, merged from `SHIPPED_CONTRIBUTIONS`):
// each is dispatched after the api.json pid check and before the Keychain
// token read, like the phase 1 commands, and its help line is appended to
// the usage text.
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import type { StatusBody } from "../api/server.js";
import { API_TOKEN_KEYCHAIN_SERVICE } from "../api/token.js";
import { shown } from "../approvals/cli.js";
import { startHost } from "../host/index.js";
import { sessionMarkerHeaders } from "../console/away.js";
import { PHASE1_RESERVED, PHASE1_SUBCOMMANDS, mergeContributions } from "../features/contribution.js";
import type { CliApiClient, ContributedSubcommand, FeatureContribution, RouteMethod } from "../features/contribution.js";
import { SHIPPED_CONTRIBUTIONS } from "../features/index.js";
import type { KeychainReader } from "../auth/keychain.js";
import { ServiceError, installService, removeOldKernelApps, uninstallService, verifyServiceStart } from "../service/launchd.js";
import type { ServiceDeps, ServiceOptions } from "../service/launchd.js";
// The leaf modules, not the sessions index: that one loads the Agent SDK.
import { KILL_GROUP_DEADLINE_MS, LEADER_EXIT_WAIT_MS } from "../sessions/spawner.js";
import { DEFAULT_STOP_GRACE_MS, isTerminalStatus } from "../sessions/types.js";
import { resolveDataDir } from "../store/store.js";

const HOST = "127.0.0.1";
const API_INFO_FILENAME = "api.json";
/** How long `status` and `resume` wait for the daemon's answer. */
export const CLI_TIMEOUT_MS = 5_000;
/**
 * Slack on top of one session's worst-case stop for `stop --all`: the loop's
 * in-flight event finishing (`loop.stop()`), the `ps` identity probes and the
 * `stop_all_completed` write.
 */
export const STOP_ALL_MARGIN_MS = 25_000;
/**
 * How long `stop --all` waits. Sessions stop concurrently, and one session's
 * worst case is its stop grace, then the group kill's deadline, then the wait
 * for the killed leader's exit; derived from those constants so it cannot
 * drift below them. A daemon started with a longer `stopGraceMs` than the
 * default needs `CliDeps.stopAllTimeoutMs`.
 */
export const STOP_ALL_TIMEOUT_MS = DEFAULT_STOP_GRACE_MS + KILL_GROUP_DEADLINE_MS + LEADER_EXIT_WAIT_MS + STOP_ALL_MARGIN_MS;

export const USAGE =
  "usage: studio status [--json] | studio stop --all | studio resume | studio session abandon <id> [--yes] | " +
  "studio session stop <id> | studio session kill <id> [--yes] | studio service install|uninstall";

/**
 * Sent with every request (the API's `CLIENT_HEADER`): an abandon and a resume
 * record `via: "cli"`, and the away setting counts a CLI request as the owner
 * seen only on its listed owner acts (D51). Beside it, inside a kernel-started
 * session (`STUDIO_SESSION_ENV` set), the session marker is forwarded
 * (`sessionMarkerHeaders`), and the kernel never counts that request as seen.
 */
const CLIENT_HEADER = "x-studio-client";

/** Where the CLI writes; `process.stdout` / `process.stderr` satisfy it. */
export interface CliOutput {
  write(chunk: string): unknown;
}

export interface CliDeps {
  /** Defaults to `resolveDataDir(process.env)`. */
  readonly dataDir?: string;
  /** Defaults to the saved keys of this computer's host. */
  readonly keychain?: KeychainReader;
  readonly fetch?: typeof fetch;
  /** Defaults to `process.kill(pid, 0)`; `ESRCH` or `EPERM` (another user's process) ⇒ not alive. */
  readonly isPidAlive?: (pid: number) => boolean;
  readonly stdout?: CliOutput;
  readonly stderr?: CliOutput;
  /** `status`, `resume` and `session abandon`. Default `CLI_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /**
   * `stop --all`, `session stop` and `session kill` (a graceful stop outlasts
   * `CLI_TIMEOUT_MS`, and either can queue behind a stop-all). Default `STOP_ALL_TIMEOUT_MS`.
   */
  readonly stopAllTimeoutMs?: number;
  /**
   * `service install|uninstall`: the launchd module's options and deps (exec,
   * uid, homeDir, platform, clock). Install's start check also uses this
   * CLI's `keychain`, `fetch` and `isPidAlive`.
   */
  readonly service?: { readonly options?: ServiceOptions; readonly deps?: ServiceDeps };
  /** `session abandon` and `session kill` without `--yes`: whether a person can answer. Defaults to `process.stdin.isTTY === true`. */
  readonly isInteractive?: () => boolean;
  /** `session abandon` and `session kill` without `--yes`: ask, `true` to proceed. Defaults to `readlineConfirm()` (`y`/`yes`; EOF or an input error is a no). */
  readonly confirm?: (question: string) => Promise<boolean>;
  /** The feature contributions whose subcommands this CLI offers. Defaults to `SHIPPED_CONTRIBUTIONS`. */
  readonly contributions?: readonly FeatureContribution[];
  /** Where the session marker is read from (`STUDIO_SESSION_ENV`, D51). Defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

type Command =
  | { readonly kind: "status"; readonly json: boolean }
  | { readonly kind: "stop-all" }
  | { readonly kind: "resume" }
  | { readonly kind: "abandon"; readonly id: number; readonly yes: boolean }
  | { readonly kind: "session-stop"; readonly id: number }
  | { readonly kind: "session-kill"; readonly id: number; readonly yes: boolean }
  | { readonly kind: "service"; readonly action: "install" | "uninstall" }
  | { readonly kind: "contributed"; readonly subcommand: ContributedSubcommand; readonly args: readonly string[] };

/** A failure that ends the CLI with one stderr line and exit code 1. */
class CliFailure extends Error {}

/** The usage text: phase 1's `USAGE`, then each contributed subcommand's help line. */
export function usageText(subcommands: readonly ContributedSubcommand[]): string {
  return [USAGE, ...subcommands.map((s) => s.help)].join(" | ");
}

function parse(argv: readonly string[], subcommands: readonly ContributedSubcommand[]): Command | undefined {
  const [cmd, ...rest] = argv;
  const contributed = subcommands.find((s) => s.name === cmd);
  if (contributed !== undefined) return { kind: "contributed", subcommand: contributed, args: rest };
  if (cmd === "status" && rest.length === 0) return { kind: "status", json: false };
  if (cmd === "status" && rest.length === 1 && rest[0] === "--json") return { kind: "status", json: true };
  if (cmd === "stop" && rest.length === 1 && rest[0] === "--all") return { kind: "stop-all" };
  if (cmd === "resume" && rest.length === 0) return { kind: "resume" };
  if (cmd === "service" && rest.length === 1 && (rest[0] === "install" || rest[0] === "uninstall")) return { kind: "service", action: rest[0] };
  if (cmd === "session" && rest[0] === "abandon" && (rest.length === 2 || (rest.length === 3 && rest[2] === "--yes"))) {
    const id = sessionId(rest[1] as string);
    if (id !== undefined) return { kind: "abandon", id, yes: rest.length === 3 };
  }
  // `stop` never asks, so it takes no `--yes`.
  if (cmd === "session" && rest[0] === "stop" && rest.length === 2) {
    const id = sessionId(rest[1] as string);
    if (id !== undefined) return { kind: "session-stop", id };
  }
  if (cmd === "session" && rest[0] === "kill" && (rest.length === 2 || (rest.length === 3 && rest[2] === "--yes"))) {
    const id = sessionId(rest[1] as string);
    if (id !== undefined) return { kind: "session-kill", id, yes: rest.length === 3 };
  }
  return undefined;
}

/** A session id as `session abandon` takes it: a positive safe integer, no leading zero. */
function sessionId(raw: string): number | undefined {
  const id = Number(raw);
  return /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(id) ? id : undefined;
}

function defaultIsInteractive(): boolean {
  return process.stdin.isTTY === true;
}

/**
 * The default `confirm`: ask on `input`/`output` (`process.stdin`, and
 * `process.stderr` so stdout stays the command's output). Always settles:
 * `true` only for a `y`/`yes` line; an input that ends (Ctrl-D, EOF) or
 * errors before a line is answered, or had already ended, is a `false`.
 */
export function readlineConfirm(
  input: Readable = process.stdin,
  output: Writable = process.stderr,
): (question: string) => Promise<boolean> {
  return (question) => {
    if (input.readableEnded || input.destroyed) return Promise.resolve(false);
    const rl = createInterface({ input, output });
    return new Promise((resolve) => {
      // The first resolve wins: an answered question closes `rl` after resolving.
      rl.once("close", () => resolve(false));
      rl.once("error", () => {
        resolve(false);
        rl.close();
      });
      rl.question(question, (answer) => {
        resolve(isYes(answer));
        rl.close();
      });
    });
  };
}

function isYes(answer: string): boolean {
  const a = answer.trim().toLowerCase();
  return a === "y" || a === "yes";
}

/** The API's stable error code from an error body, or `unknown`; never any other text from it. */
async function apiErrorCode(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    return typeof body.error === "string" && /^[a-z_]{1,64}$/.test(body.error) ? body.error : "unknown";
  } catch {
    return "unknown";
  }
}

/** A `POST /sessions/<id>/stop|kill` 200 body's `status` and `reason` (`null` when none), or `undefined` when it is not one. */
function sessionControlOutcome(body: unknown): { readonly status: string; readonly reason: string | null } | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const { status, reason } = body as { status?: unknown; reason?: unknown };
  if (typeof status !== "string" || (reason !== null && typeof reason !== "string")) return undefined;
  return { status, reason };
}

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // ESRCH: no such process. EPERM: another user's process, never this
    // user's daemon. Anything else: unknown, so never send the token to it.
    return false;
  }
}

function readApiInfo(dataDir: string): { port: number; pid: number } {
  const path = join(dataDir, API_INFO_FILENAME);
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    throw new CliFailure(`studio: kernel daemon is not running (no ${path})`);
  }
  let info: unknown;
  try {
    info = JSON.parse(raw);
  } catch {
    throw new CliFailure(`studio: kernel daemon is not running (unreadable ${path})`);
  }
  const { port, pid } = (typeof info === "object" && info !== null ? info : {}) as { port?: unknown; pid?: unknown };
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535 || typeof pid !== "number" || !Number.isInteger(pid) || pid < 1) {
    throw new CliFailure(`studio: kernel daemon is not running (unreadable ${path})`);
  }
  return { port, pid };
}

function errorCode(err: unknown): string | undefined {
  for (let e: unknown = err; typeof e === "object" && e !== null; e = (e as { cause?: unknown }).cause) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}

function isTimeout(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { name?: unknown }).name === "TimeoutError";
}

function duration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  const parts = d > 0 ? [`${d}d`, `${h}h`, `${m}m`] : h > 0 ? [`${h}h`, `${m}m`] : m > 0 ? [`${m}m`, `${s % 60}s`] : [`${s}s`];
  return parts.join(" ");
}

/**
 * What a `POST /resume` is about to release, read from `GET /status` just
 * before it, so its line can say so. Best effort: any failure (no answer, a
 * non-2xx, an unreadable body) is `undefined`, and the resume's own request
 * then decides the exit code and error line exactly as without this read. A
 * pause or stop-all another client sends between the two requests is not seen.
 */
async function releasable(
  port: number,
  token: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
  labels: Readonly<Record<string, string>>,
): Promise<{ readonly killSwitch: boolean; readonly paused: boolean } | undefined> {
  try {
    const res = await fetchFn(`http://${HOST}:${port}/status`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, ...labels },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { kill_switch?: { engaged?: unknown }; paused?: unknown } | null;
    return { killSwitch: body?.kill_switch?.engaged === true, paused: body?.paused === true };
  } catch {
    return undefined;
  }
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * Statuses a session can end a kill-switch stop with in which it is known not
 * to be running and its group is not left alive: it had already ended on its
 * own (`completed`, `interrupted`), or ended `failed:auth` and the stop
 * confirmed its group gone. The session manager reports a `failed:auth`
 * session whose group it could not confirm gone as `stop_failed`
 * (`kill_incomplete`), never `failed:auth`, so that one is not confirmed
 * stopped. Reported by status, never counted as `stopped`. Kept for a daemon
 * older than `ended_on_its_own` (see `summarizeStopAll`).
 */
const ALREADY_ENDED: ReadonlySet<string> = new Set(["completed", "interrupted", "failed:auth"]);

/**
 * Summarize `/stop-all`'s per-session outcomes for the kill switch's
 * confirmation line. Only `stopped` counts as stopped. An outcome is "already
 * ended" (listed by status, not counted as stopped) when it carries
 * `ended_on_its_own: true` (the manager's own record that the session had
 * ended before the stop and its group is confirmed gone, e.g. a `failed`
 * result error) OR its status is in `ALREADY_ENDED`. The CLI cannot tell an
 * older daemon (no field) from a newer one, so the rule is that union; it is
 * safe because a newer daemon's really-ended `completed`/`failed:auth`
 * outcomes carry the field anyway, and a `failed:auth` whose group is not
 * confirmed gone is `stop_failed`, never `failed:auth`. Anything else
 * (`failed` without the field, e.g. `kill_incomplete`, `stop_failed`,
 * `orphaned`, or a status this CLI does not know) is "not confirmed stopped"
 * and makes `confirmed` false, so the command exits non-zero. `lanes` is the
 * answer's own field (`stopAllLanes`): a lane that is not stopped, or a run
 * whose lanes were not all reached, is not confirmed either (D240).
 */
export function summarizeStopAll(sessions: unknown, lanes?: unknown): { readonly text: string; readonly confirmed: boolean } {
  type Outcome = { id?: unknown; status?: unknown; ended_on_its_own?: unknown };
  const outcomes = (Array.isArray(sessions) ? sessions : []) as readonly Outcome[];
  const label = (o: Outcome): string => `#${String(o.id ?? "?")} ${String(o.status ?? "unknown")}`;
  const isStopped = (o: Outcome): boolean => o.status === "stopped";
  const hadEnded = (o: Outcome): boolean =>
    !isStopped(o) && (o.ended_on_its_own === true || (typeof o.status === "string" && ALREADY_ENDED.has(o.status)));
  const stopped = outcomes.filter(isStopped);
  const ended = outcomes.filter(hadEnded);
  const unconfirmed = outcomes.filter((o) => !isStopped(o) && !hadEnded(o));
  const parts = [`${plural(stopped.length, "session")} stopped`];
  if (ended.length > 0) parts.push(`${ended.length} already ended (${ended.map(label).join(", ")})`);
  if (unconfirmed.length > 0) {
    parts.push(`${unconfirmed.length} not confirmed stopped (${unconfirmed.map(label).join(", ")}), see studio status`);
  }
  const left = lanesLeft(lanes);
  if (left.length > 0) parts.push(`lanes not confirmed stopped: ${left.join(", ")}`);
  return { text: parts.join("; "), confirmed: unconfirmed.length === 0 && left.length === 0 };
}

/** The lanes `/stop-all`'s answer does not confirm as stopped, by name. */
function lanesLeft(lanes: unknown): string[] {
  if (lanes === undefined || lanes === null) return [];
  if (!Array.isArray(lanes)) return ["all (they could not be read)"];
  return (lanes as readonly { parent_run_id?: unknown; lanes?: unknown; error?: unknown }[]).flatMap((run) => {
    const id = shown(String(run.parent_run_id ?? "?"));
    const left = (Array.isArray(run.lanes) ? (run.lanes as readonly { lane?: unknown; outcome?: unknown }[]) : []).filter((l) => !["removed", "stopped", "not_running"].includes(String(l.outcome)));
    return [...left.map((l) => `${shown(String(l.lane ?? "?"))} of ${id} (${shown(String(l.outcome ?? "unknown"))})`), ...(run.error === undefined ? [] : [`the rest of ${id}`])];
  });
}

/** A short human summary of `/status`. */
export function formatStatus(status: StatusBody): string {
  const lines: string[] = [];
  lines.push(`kernel ${status.kernel.version}, pid ${status.kernel.pid}, up ${duration(status.kernel.uptime_s)}`);
  lines.push(
    status.kill_switch.engaged
      ? `kill switch: ENGAGED since ${status.kill_switch.since ?? "unknown"} (studio resume releases it)`
      : "kill switch: off",
  );
  // A daemon older than item 05 does not send the field: no line.
  if (typeof status.paused === "boolean") {
    // The origin is named only for an away pause (D51); an owner pause's line is unchanged.
    const origin = status.pause_origin === "away" ? " (the away setting paused it: you were not seen)" : "";
    lines.push(
      status.paused
        ? `paused: YES${origin}, no trigger fires and no session starts or resumes (studio unpause or studio resume releases it)`
        : "paused: no",
    );
  }
  for (const p of status.auth) {
    const h = p.health;
    const health =
      h.status === "expiring"
        ? `expiring (${h.days} days left)`
        : h.status === "rejected"
          ? `rejected (the server refused this credential at ${h.at}; replace it)`
          : h.status === "error"
          ? // `?? "unknown"`: a daemon older than this CLI sends `{status: "error"}` with no reason.
            `error (${h.reason ?? "unknown"})`
          : h.status;
    lines.push(`auth: ${p.id} (${p.account ?? "unknown account"}): ${health}`);
  }
  lines.push(`sessions: ${status.sessions.length} running`);
  for (const s of status.sessions) {
    // The cwd is stored text a folder name chose: escaped (`shown`). `?? null`: a daemon older than this CLI does not send the field.
    const cwd = s.cwd ?? null;
    lines.push(`  #${s.id} ${s.agent ?? "-"} ${s.model ?? "-"} ${s.status}, pgid ${s.pgid ?? "-"}, started ${s.started_at ?? "-"}, cwd ${cwd === null ? "-" : shown(cwd)}`);
  }
  // `?? []`: a daemon older than this CLI does not send the field.
  const unconfirmed = status.kill_unconfirmed ?? [];
  if (unconfirmed.length > 0) {
    lines.push(`kill unconfirmed: ${plural(unconfirmed.length, "session")} whose group may still be alive (the reaper retries the kill)`);
    for (const s of unconfirmed) {
      lines.push(`  #${s.id} ${s.agent ?? "-"} ${s.status}, pgid ${s.pgid ?? "-"}, kill gave up at ${s.kill_incomplete_at}`);
      // `?? []`: absent when no tool group (H08) is flagged, and from an older daemon.
      for (const g of s.tool_groups ?? []) {
        lines.push(`    tool group pgid ${g.pgid} (${g.command}), not confirmed gone since ${g.kill_incomplete_at}`);
      }
    }
  }
  // `?? []`: a daemon older than this CLI does not send the field.
  const orphaned = status.orphaned ?? [];
  if (orphaned.length > 0) {
    lines.push(`orphaned: ${plural(orphaned.length, "session")} whose group may still be alive (never resumed while it may be)`);
    for (const s of orphaned) lines.push(`  #${s.id} ${s.agent ?? "-"}, pgid ${s.pgid ?? "-"}, reason ${s.reason ?? "unknown"}`);
    lines.push("  studio session abandon <id> releases a leader_unverified row (the kernel never signals its group)");
  }
  lines.push(`queue: ${plural(status.queue.pending, "pending event")}, ${plural(status.wakeups.pending, "pending wake-up")}`);
  const tokens = status.tokens_today.agents.map((a) => `${a.agent ?? "(none)"} ${a.counted_tokens}`);
  lines.push(`tokens today (${status.tokens_today.day}): ${tokens.length === 0 ? "none" : tokens.join(", ")}`);
  if (status.cap_state.length === 0) lines.push("cap: no state recorded");
  for (const c of status.cap_state) {
    const limits = c.limits.map((l) => `${l.rate_limit_type} ${l.status}${l.resets_at === null ? "" : ` until ${l.resets_at}`}`);
    lines.push(`cap ${c.account}: ${limits.join(", ")}`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Run one CLI command; resolves to the exit code. Bad usage ⇒ usage on
 * stderr, 2. "Daemon not running" (no or unreadable `api.json`, its pid not
 * alive, no API token in the Keychain, a connection error or timeout) or a
 * non-2xx answer ⇒ exactly one stderr line, 1. `stop --all`, `session stop`
 * and `session kill` wait `STOP_ALL_TIMEOUT_MS`, the others `CLI_TIMEOUT_MS`; a `stop --all` that
 * times out says the kill switch may already be engaged (one stderr line, 1).
 * `stop --all` with any session not confirmed stopped (see
 * `summarizeStopAll`) ⇒ its summary on stdout, 1.
 * `resume` reads `GET /status` first (best effort, `releasable`) so its
 * stdout line says whether it released a pause too; that read never changes
 * the exit code or the error line.
 * `service install` copies the kernel and loads the agent (a version-manager
 * `node` ⇒ one warning line on stderr), then runs the start check
 * (`verifyServiceStart`: 15 s, up to 120 s while the new kernel's process is
 * alive): passing ⇒ older install copies removed and one stdout line naming
 * the kernel version, the install copy and the plist, 0; failing ⇒ the
 * check's failure output on stderr (the new agent booted out, the previous
 * one restored and checked, ending with which kernel runs now), 1. `service uninstall` ⇒ one stdout line, 0. Any other
 * failure (not macOS, no built daemon, a protected install target,
 * launchctl failed) ⇒ one stderr line, 1.
 * `session abandon <id>` asks for confirmation after the `api.json` pid check
 * and before the Keychain is read or anything is sent (`y`/`yes` proceeds;
 * anything else, including stdin ending or failing before an answer ⇒ one
 * stderr line, 1, nothing sent); `--yes` skips the
 * question; with no TTY on stdin and no `--yes` it refuses at once (usage, 2)
 * instead of waiting for an answer. A 400/404/409 answer ⇒ one stderr line
 * with the API's stable error code, 1. An abandon that times out or loses its
 * connection after connecting ⇒ one stderr line saying the session may or may
 * not be abandoned and to run `studio status`, 1 (only a refused connection
 * is "not running": nothing was sent).
 * `session stop <id>` (never asks, takes no `--yes`) and `session kill <id>`
 * (asks like abandon, after the pid check and before the Keychain read:
 * `[y/N]`, a no sends nothing, 1; `--yes` skips it; no TTY and no `--yes` ⇒
 * usage, 2) send `POST /sessions/<id>/stop|kill` and print
 * `studio: session <id> <status> (<reason>)` on stdout: 0 for `stopped` or
 * any other ended status but `failed` (a session that completed on its own),
 * 1 for `failed` (`kill_incomplete`: a group may still be alive). A
 * 400/404/409 answer ⇒ one stderr line with the API's stable code, 1. A
 * timeout or a connection lost after connecting ⇒ one stderr line saying
 * the session may or may not be stopped and to run `studio status`, 1.
 * A contributed subcommand (`deps.contributions`, default
 * `SHIPPED_CONTRIBUTIONS`) runs after the `api.json` pid check and before the
 * Keychain token is read: its client reads the token on its first request.
 * It resolves to the exit code (not an integer 0-255 ⇒ one stderr line
 * naming the subcommand, 1); a throw ⇒ one stderr line, 1. Contributions that
 * collide (with each other or a phase 1 command) ⇒ one stderr line naming
 * both owners, 1, before anything else; a malformed one ⇒ one stderr line
 * naming it, 1. The merge reserves `PHASE1_RESERVED` (phase 1's tools,
 * routes and command words), the lists `startKernel` reserves, so the CLI
 * refuses exactly the compositions the daemon refuses to start. A phase 1 command word (`PHASE1_SUBCOMMANDS`) never depends
 * on the merge: when the merge fails, that same line is first written once to
 * stderr as a warning (`studio: warning: …`), then the command runs as in
 * phase 1 (when the merge fails, its usage text lists no contributed line).
 * Never throws, never sets `process.exitCode`, never prints the token.
 */
export async function runCli(argv: readonly string[], deps: CliDeps = {}): Promise<number> {
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  let merged: { readonly subcommands: readonly ContributedSubcommand[] } | { readonly error: string };
  try {
    merged = { subcommands: mergeContributions(deps.contributions ?? SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).subcommands };
  } catch (err) {
    merged = { error: err instanceof Error ? (err.message.split("\n", 1)[0] as string) : String(err) };
  }
  // A phase 1 word never depends on the contributions: no contribution can take
  // one, so a broken composition never blocks `studio stop --all` or `studio
  // service uninstall`. Any other word needs the merge.
  const phase1 = argv[0] !== undefined && PHASE1_SUBCOMMANDS.includes(argv[0]);
  if ("error" in merged) {
    if (!phase1) {
      // A collision or a malformed contribution: one line naming the owners, never a throw.
      stderr.write(`studio: ${merged.error}\n`);
      return 1;
    }
    // The command still runs, but the owner learns why the daemon refuses to
    // start (the same merge fails there): once, before anything is read.
    stderr.write(`studio: warning: ${merged.error}\n`);
  }
  const subcommands = "error" in merged ? [] : merged.subcommands;
  const usage = usageText(subcommands);
  const command = parse(argv, phase1 ? [] : subcommands);
  if (command === undefined) {
    stderr.write(`${usage}\n`);
    return 2;
  }
  if ((command.kind === "abandon" || command.kind === "session-kill") && !command.yes && !(deps.isInteractive ?? defaultIsInteractive)()) {
    // Nobody can answer the question: refuse rather than wait for stdin.
    stderr.write(`studio: session ${command.kind === "abandon" ? "abandon" : "kill"} needs a terminal to confirm, or --yes\n${usage}\n`);
    return 2;
  }
  try {
    if (command.kind === "service") {
      // Needs no running daemon: dispatched before api.json or the Keychain is read.
      const service = deps.service ?? {};
      const options = deps.dataDir === undefined ? (service.options ?? {}) : { dataDir: deps.dataDir, ...service.options };
      if (command.action === "install") {
        const serviceDeps = { warn: (line: string) => void stderr.write(`${line}\n`), ...service.deps };
        const r = installService(options, serviceDeps);
        const check = await verifyServiceStart(
          { dataDir: r.dataDir, errLogOffset: r.errLogOffset, previous: r.previous },
          { keychain: deps.keychain ?? startHost().secrets, fetch: deps.fetch ?? fetch, isPidAlive: deps.isPidAlive ?? defaultIsPidAlive },
          serviceDeps,
        );
        if (!check.ok) {
          for (const line of check.lines) stderr.write(`${line}\n`);
          return 1;
        }
        // Only now: a failed start keeps the previous version's copy.
        for (const left of removeOldKernelApps(r.dataDir, r.version)) stderr.write(`studio service: warning: could not remove ${left}\n`);
        stdout.write(
          `studio: service ${r.label} installed and loaded: kernel ${check.version} (pid ${check.pid}) running from ${r.appDir} (${r.plistPath}); its runs use ${serviceToolsText(r.tools)}\n`,
        );
      } else {
        const r = uninstallService(options, service.deps);
        stdout.write(`studio: service ${r.label} unloaded and removed (${r.plistPath}, ${r.appRoot})\n`);
      }
      return 0;
    }
    const dataDir = deps.dataDir ?? resolveDataDir(process.env);
    const { port, pid } = readApiInfo(dataDir);
    // Before the token is read or sent: a stale api.json (left by a `kill -9`)
    // must never send it to whatever now holds that port.
    if (!(deps.isPidAlive ?? defaultIsPidAlive)(pid)) {
      throw new CliFailure(`studio: kernel daemon is not running (pid ${pid} in ${join(dataDir, API_INFO_FILENAME)} is gone)`);
    }
    if (command.kind === "abandon" && !command.yes) {
      const question =
        `Abandon session ${command.id}? It becomes abandoned for good and the kernel never signals its process group, ` +
        "which may still be running: check its pgid (studio status) first. [y/N] ";
      if (!(await (deps.confirm ?? readlineConfirm())(question))) {
        throw new CliFailure(`studio: session ${command.id} not abandoned (not confirmed)`);
      }
    }
    if (command.kind === "session-kill" && !command.yes) {
      const question =
        `Kill session ${command.id} now? Its process group and every tool group it started are killed at once, with no grace. [y/N] `;
      if (!(await (deps.confirm ?? readlineConfirm())(question))) {
        throw new CliFailure(`studio: session ${command.id} not killed (not confirmed)`);
      }
    }
    const readToken = (): string => {
      let token: string | undefined;
      try {
        token = (deps.keychain ?? startHost().secrets).read(API_TOKEN_KEYCHAIN_SERVICE);
      } catch (err) {
        // KeychainError carries the service and exit status only.
        throw new CliFailure(`studio: ${err instanceof Error ? err.message : "Keychain read failed"}`);
      }
      if (token === undefined || token === "") {
        throw new CliFailure(`studio: kernel daemon is not running (no API token in Keychain item "${API_TOKEN_KEYCHAIN_SERVICE}")`);
      }
      return token;
    };
    // On every request: the CLI's label and, inside a kernel-started session, its marker (D51).
    const labels: Readonly<Record<string, string>> = { [CLIENT_HEADER]: "cli", ...sessionMarkerHeaders(deps.env ?? process.env) };
    if (command.kind === "contributed") {
      // After the pid check, before any token read: the client reads the token on its first call.
      const client = apiClient(port, readToken, deps.fetch ?? fetch, deps.timeoutMs ?? CLI_TIMEOUT_MS, labels);
      const code: unknown = await command.subcommand.run(command.args, client, { stdout, stderr });
      if (typeof code === "number" && Number.isInteger(code) && code >= 0 && code <= 255) return code;
      // Never a silent 1: the value itself is not echoed (it could be anything).
      throw new CliFailure(`studio: subcommand ${command.subcommand.name} did not resolve to an exit code 0-255`);
    }
    const token = readToken();

    const method = command.kind === "status" ? "GET" : "POST";
    const path =
      command.kind === "status"
        ? "/status"
        : command.kind === "stop-all"
          ? "/stop-all"
          : command.kind === "abandon"
            ? `/sessions/${command.id}/abandon`
            : command.kind === "session-stop"
              ? `/sessions/${command.id}/stop`
              : command.kind === "session-kill"
                ? `/sessions/${command.id}/kill`
                : "/resume";
    // A graceful stop (grace, group-kill deadline, leader waits) outlasts
    // CLI_TIMEOUT_MS, and a stop or kill can queue behind a stop-all.
    const stopping = command.kind === "stop-all" || command.kind === "session-stop" || command.kind === "session-kill";
    const timeoutMs = stopping ? (deps.stopAllTimeoutMs ?? STOP_ALL_TIMEOUT_MS) : (deps.timeoutMs ?? CLI_TIMEOUT_MS);
    const before = command.kind === "resume" ? await releasable(port, token, deps.fetch ?? fetch, timeoutMs, labels) : undefined;
    let res: Response;
    try {
      res = await (deps.fetch ?? fetch)(`http://${HOST}:${port}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...labels },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (isTimeout(err) && command.kind === "stop-all") {
        // The daemon engages the kill switch before it stops anything, so a
        // slow answer is not "daemon down": the switch may already be on.
        throw new CliFailure(
          `studio: kernel daemon did not answer ${method} ${path} within ${timeoutMs / 1_000} s (${HOST}:${port}); the kill switch may already be engaged, run studio status`,
        );
      }
      const code = errorCode(err);
      if (command.kind === "abandon" && (isTimeout(err) || code !== "ECONNREFUSED")) {
        // Sent, but no answer: the daemon skips an abandon whose client has
        // gone before its turn, yet one already applied (or applied just as the
        // wait ran out) stays applied. Only a refused connection sent nothing.
        const what = isTimeout(err)
          ? `kernel daemon did not answer ${method} ${path} within ${timeoutMs / 1_000} s (${HOST}:${port})`
          : `connection to the kernel daemon failed during ${method} ${path} (${HOST}:${port}${code === undefined ? "" : `: ${code}`})`;
        throw new CliFailure(`studio: ${what}; session ${command.id} may or may not be abandoned, run studio status`);
      }
      if ((command.kind === "session-stop" || command.kind === "session-kill") && (isTimeout(err) || code !== "ECONNREFUSED")) {
        // Sent, but no answer: the daemon still runs the stop or kill when its
        // turn comes (a contributed route cannot see the client go). Only a
        // refused connection sent nothing.
        const what = isTimeout(err)
          ? `kernel daemon did not answer ${method} ${path} within ${timeoutMs / 1_000} s (${HOST}:${port})`
          : `connection to the kernel daemon failed during ${method} ${path} (${HOST}:${port}${code === undefined ? "" : `: ${code}`})`;
        throw new CliFailure(`studio: ${what}; session ${command.id} may or may not be stopped, run studio status`);
      }
      if (isTimeout(err)) throw new CliFailure(`studio: kernel daemon did not answer within ${timeoutMs / 1_000} s (${HOST}:${port})`);
      throw new CliFailure(`studio: kernel daemon is not running (cannot connect to ${HOST}:${port}${code === undefined ? "" : `: ${code}`})`);
    }
    if (command.kind === "abandon" && (res.status === 400 || res.status === 404 || res.status === 409)) {
      throw new CliFailure(`studio: session ${command.id} not abandoned: ${await apiErrorCode(res)}`);
    }
    if ((command.kind === "session-stop" || command.kind === "session-kill") && (res.status === 400 || res.status === 404 || res.status === 409)) {
      throw new CliFailure(`studio: session ${command.id} not ${command.kind === "session-stop" ? "stopped" : "killed"}: ${await apiErrorCode(res)}`);
    }
    if (!res.ok) throw new CliFailure(`studio: kernel API answered ${res.status} to ${method} ${path}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new CliFailure(`studio: kernel API sent an unreadable answer to ${method} ${path}`);
    }

    if (command.kind === "status") {
      stdout.write(command.json ? `${JSON.stringify(body, null, 2)}\n` : formatStatus(body as StatusBody));
    } else if (command.kind === "stop-all") {
      const summary = summarizeStopAll((body as { sessions?: unknown }).sessions, (body as { lanes?: unknown }).lanes);
      stdout.write(`kill switch engaged: ${summary.text}; the event loop is halted until studio resume\n`);
      return summary.confirmed ? 0 : 1;
    } else if (command.kind === "abandon") {
      stdout.write(`studio: session ${command.id} abandoned; the kernel will never signal its process group\n`);
    } else if (command.kind === "session-stop" || command.kind === "session-kill") {
      const outcome = sessionControlOutcome(body);
      if (outcome === undefined) throw new CliFailure(`studio: kernel API sent an unreadable answer to ${method} ${path}`);
      stdout.write(`studio: session ${command.id} ${shown(outcome.status)} (${shown(outcome.reason ?? "no reason")})\n`);
      // Stopped, or ended on its own (completed, abandoned): nothing is left running. `failed`
      // (kill_incomplete: a group may still be alive) or anything else is not confirmed.
      return isTerminalStatus(outcome.status) && outcome.status !== "failed" && outcome.status !== "failed:auth" ? 0 : 1;
    } else if (before?.paused === true) {
      // `{engaged: false}` says nothing of the pause: the status read before the resume does.
      stdout.write(
        before.killSwitch
          ? "kill switch off and pause released: the event loop is running and new work runs\n"
          : "pause released: new work runs (the kill switch was already off)\n",
      );
    } else {
      stdout.write("kill switch off: the event loop is running\n");
    }
    return 0;
  } catch (err) {
    stderr.write(`${err instanceof CliFailure || err instanceof ServiceError ? err.message : `studio: ${err instanceof Error ? err.message.split("\n", 1)[0] : String(err)}`}\n`);
    return 1;
  }
}

/**
 * The authenticated client a contributed subcommand gets. The token is read
 * (once) on the first request, never before; it is never printed. A request
 * that gets no answer (connection error, timeout) rejects with one line.
 */
function apiClient(port: number, readToken: () => string, fetchFn: typeof fetch, timeoutMs: number, labels: Readonly<Record<string, string>>): CliApiClient {
  let token: string | undefined;
  return {
    async request(method: RouteMethod, path: string, body?: unknown) {
      if (!path.startsWith("/")) throw new CliFailure(`studio: API path ${JSON.stringify(path)} must start with /`);
      token ??= readToken();
      let res: Response;
      try {
        res = await fetchFn(`http://${HOST}:${port}${path}`, {
          method,
          headers: { Authorization: `Bearer ${token}`, ...labels, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        if (isTimeout(err)) throw new CliFailure(`studio: kernel daemon did not answer ${method} ${path} within ${timeoutMs / 1_000} s (${HOST}:${port})`);
        const code = errorCode(err);
        throw new CliFailure(`studio: connection to the kernel daemon failed during ${method} ${path} (${HOST}:${port}${code === undefined ? "" : `: ${code}`})`);
      }
      const text = await res.text().catch(() => "");
      let parsed: unknown;
      try {
        parsed = text === "" ? undefined : (JSON.parse(text) as unknown);
      } catch {
        parsed = undefined;
      }
      return { status: res.status, body: parsed };
    },
  };
}

/** True only when this module is the process entry point (`realpath` resolves npm's `bin` symlink). */
function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

/** 23h: where install found each tool a kernel-started run uses, as `gh <path>, git <path>` (`not found` for a missing one). */
export function serviceToolsText(tools: Readonly<Record<string, string | null>>): string {
  return Object.entries(tools)
    .map(([tool, at]) => `${tool} ${at ?? "not found"}`)
    .join(", ");
}
