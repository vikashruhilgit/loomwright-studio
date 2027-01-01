// The kernel as a per-user launchd agent (item 09, AC1; D11): `studio service
// install` writes ONE plist and loads it, `studio service uninstall` unloads
// and removes it. macOS only.
//
// It touches exactly `~/Library/LaunchAgents/com.loomwright.studio.kernel.plist`:
// never a glob, a listing or any other file in `LaunchAgents/`. The plist holds
// absolute paths (launchd's PATH is minimal) and at most three non-secret
// environment variables, never a token: the kernel reads its credentials from
// the Keychain at start.
//
// `PATH` (phase 8 item 23h): every session the kernel starts inherits the
// kernel's environment, and launchd's PATH (`/usr/bin:/bin:/usr/sbin:/sbin`)
// holds no Homebrew `gh`, so a kernel-started Loomwright run parked at its
// first GitHub step. Install resolves `SERVICE_TOOLS` (`gh`, `git`) and
// `RUN_CHECK_TOOLS` (`npm`, `node`: item 27a, so a run can run the `npm test` its
// declared checks admit) and `CLAUDE_CLI_TOOLS` (`claude`: the CLI login's health
// check runs `claude auth status`, and Loomwright starts its lanes and review
// drains as `claude -p` from PATH) through the installing shell's PATH, the one the owner
// uses, and writes the dirs they were found in (in that PATH's order) followed by
// launchd's default. It never copies the installer's PATH: only the dirs holding
// those tools, so each resolves in a session to the same file it does in the
// owner's shell. Install prints what it found; a tool it can't find is a warning,
// not a refusal.
//
// One data dir: `STUDIO_DATA_DIR` in the plist is always the same absolute
// dir its logs go under, so the daemon resolves exactly the dir the installing
// CLI chose, whatever the installer's own environment held.
//
// The kernel runs from an install copy (H07, D31), never from the checkout:
// install copies the built kernel (`dist/`, `package.json` and the production
// `node_modules`) to `<dataDir>/app/<kernel version>/` and the plist runs that
// copy's `dist/daemon.js`. A launchd job can't read a macOS-protected folder
// (`~/Documents`, …), where a checkout may well live; an install target inside
// one is refused (`PROTECTED_LOCATIONS`).
//
// The labels "slow start", "upgrade rollback" and "log window" below name three
// install failures found on 2026-12-10 (fixed in #420), not roadmap items.
//
// Install reports success only on a verified start (`verifyServiceStart`): the
// new kernel answers `GET /status`. A kernel that does not is booted out, so
// launchd can't restart it in a loop or at next login, and the previous agent
// comes back (upgrade rollback): install keeps the plist it overwrote and the same-version
// install copy it replaced until the start check passes, and a failed check (or a
// failed bootstrap) restores both, and the database the new kernel changed
// (`store-copy.ts`), and loads the previous kernel again. With no
// previous agent the plist is removed and the output says no kernel is running.
//
// launchctl's stdout is read only for `launchctl print` in the start check,
// bounded, and only its `pid =` and `last exit code =` lines are parsed. A
// failing launchctl's error carries its exit status and the first line of its
// stderr (H01), which holds no secret (the plist holds none).
import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  closeSync,
  cpSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { API_TOKEN_KEYCHAIN_SERVICE } from "../api/token.js";
import type { KeychainReader } from "../auth/keychain.js";
import { AUTH_PROVIDER_ENV, authProviderFromEnv } from "../auth/provider-env.js";
import { BUILD_CONFIG_FILENAME, carriedBuildValuesWarning, carryBuildConfig, plistDistDir, readBuildConfigObject } from "./build-config.js";
import { isProtectedPath, protectedLocationsText } from "../protected-paths.js";
import { DATA_DIR_ENV, resolveDataDir } from "../store/store.js";
import { keepStore, restoreStore } from "./store-copy.js";

/** The agent's launchd label. */
export const SERVICE_LABEL = "com.loomwright.studio.kernel";

/** launchctl by absolute path: never resolved through PATH. */
export const LAUNCHCTL_PATH = "/bin/launchctl";

/** The daemon argument that selects its launchd exit statuses (`daemon-exit.ts`). */
export const LAUNCHD_ARGUMENT = "--launchd";

/**
 * D146: the plist's `ProcessType`. The kernel backs the app's every screen over HTTP, so `Interactive` ("the same
 * resource limits as apps, that is to say, none", `man launchd.plist`). With no `ProcessType` launchd applies "light
 * resource limits", throttling the kernel's CPU and I/O, and a loaded machine starved it into seconds-long holds the app
 * reported as "Couldn't reach the kernel". `Adaptive` follows activity over XPC connections, and the app talks to
 * the kernel over HTTP on 127.0.0.1, never XPC, so it would never be raised.
 */
export const PROCESS_TYPE = "Interactive";

/** The plist's `ThrottleInterval`: launchd restarts a failing kernel at most once a minute. */
export const THROTTLE_INTERVAL_SECONDS = 60;

/**
 * D322: the plist's `ExitTimeOut`: how long launchd leaves a kernel it asked to stop before it kills it. launchd's own
 * is 20 s. A clean stop ends the tick at hand and every session (a 2 s grace, a 2 s kill and a 1 s wait each, all at
 * once), and one Keychain read in it can hold 10 s; a loaded machine stretches all of that, and a kernel killed on the way
 * leaves its sessions to the next start. An installed agent has it from its next install.
 */
export const EXIT_TIMEOUT_SECONDS = 60;

/** How long `installService` waits for a booted-out agent to be gone before it gives up. */
export const BOOTOUT_WAIT_MS = 5_000;
/** How often it asks `launchctl print` meanwhile. */
export const BOOTOUT_POLL_MS = 200;
/** `launchctl bootout`'s EINPROGRESS (unverified, `docs/OPEN_QUESTIONS.md` 5(a)): taken as "still unloading", so the poll decides. */
export const BOOTOUT_IN_PROGRESS_STATUS = 36;
/** `launchctl bootstrap`'s exit status for an I/O error, e.g. the old job not fully gone: retried once. */
export const BOOTSTRAP_RETRY_STATUS = 5;
/** The wait before that one retry. */
export const BOOTSTRAP_RETRY_DELAY_MS = 1_000;
/** launchctl's stderr line in an error is cut to this many characters. */
export const STDERR_LINE_MAX = 500;

/** Under `<dataDir>/logs/`. */
export const STDOUT_LOG_FILENAME = "kernel.out.log";
export const STDERR_LOG_FILENAME = "kernel.err.log";

/** `<dataDir>/app/`: one dir per installed kernel version (H07). */
export const APP_DIRNAME = "app";

/** How long `verifyServiceStart` waits for the new kernel to answer `GET /status` while the job shows no live process. */
export const START_CHECK_TIMEOUT_MS = 15_000;
/**
 * Its bound while the job's process is alive (slow start): a kernel that started on a loaded machine (load 44 on 12
 * cores, 2026-12-10) can be listening yet slow to answer, and a live process is progress. A crash ends the extra wait
 * at once: with no live process the 15 s bound applies again.
 */
export const START_CHECK_LIVE_TIMEOUT_MS = 120_000;
/** How often it probes meanwhile. */
export const START_CHECK_POLL_MS = 250;
/** One `GET /status` probe's own bound (cut further to the time left): long enough for a slow answer under load. */
export const START_CHECK_FETCH_TIMEOUT_MS = 10_000;
/** A failed start check prints at most this many last lines `kernel.err.log` got during the start. */
export const START_FAILURE_LOG_LINES = 20;
/** Only this many last bytes of `kernel.err.log` are read for them. */
export const LOG_TAIL_MAX_BYTES = 64 * 1024;
/** `launchctl print`'s stdout is captured up to this many bytes; more is a failed probe. */
export const PRINT_STDOUT_MAX_BYTES = 1024 * 1024;

/**
 * Node version-manager dirs under the home dir (H07, A4). A `nodePath` inside
 * one is warned about: the agent breaks when that Node version is removed.
 */
export const VERSION_MANAGER_DIRS: readonly string[] = [".nvm", ".volta", ".asdf", ".fnm", ".nodenv", join(".local", "share", "fnm")];

/** The daemon's `<dataDir>/api.json` (`kernel.ts` `API_INFO_FILENAME`; not imported: that module loads the Agent SDK). */
const API_INFO_FILENAME = "api.json";
/** The API's loopback host (`api/server.ts`). */
const API_HOST = "127.0.0.1";

/** `<homeDir>/Library/LaunchAgents/com.loomwright.studio.kernel.plist`. */
export function plistPath(homeDir: string): string {
  return join(homeDir, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
}

/** A `studio service` failure: one line; at most launchctl's first stderr line, never its stdout. */
export class ServiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServiceError";
  }
}

/** launchd's PATH for an agent: always the tail of the plist's PATH. */
export const LAUNCHD_DEFAULT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/** The tools a kernel-started run must find as the owner's shell does (23h): Loomwright's GitHub steps run both. */
export const SERVICE_TOOLS = ["gh", "git"] as const;
export type ServiceTool = (typeof SERVICE_TOOLS)[number];

/**
 * The tools a run's declared checks (25d) need on its PATH (27a): `npm` for `npm test` / `npm run <name>`, and the
 * `node` npm itself runs on. Resolved exactly as `SERVICE_TOOLS` are.
 */
export const RUN_CHECK_TOOLS = ["npm", "node"] as const;
export type RunCheckTool = (typeof RUN_CHECK_TOOLS)[number];

/**
 * The Claude Code CLI a kernel-started run needs on its PATH: the `cli-login` provider's health is `claude auth status`
 * from the kernel's PATH (`auth/cli-login.ts`), and Loomwright starts a parallel run's lanes and its review drains as
 * `claude -p` looked up on PATH (`automate-lanes.sh`, `dispatch-pr-review.sh`). The standalone installer puts it in
 * `~/.local/bin`, which no other tool's dir covers, so without it the CLI login reads `error` and a lane can't start.
 * Resolved exactly as `SERVICE_TOOLS` are.
 */
export const CLAUDE_CLI_TOOLS = ["claude"] as const;
export type ClaudeCliTool = (typeof CLAUDE_CLI_TOOLS)[number];

/** Every tool install resolves onto the plist's PATH: `SERVICE_TOOLS`, then `RUN_CHECK_TOOLS`, then `CLAUDE_CLI_TOOLS`. */
export type ResolvedTool = ServiceTool | RunCheckTool | ClaudeCliTool;

/**
 * A Node of the kernel's own, beside `dist/` in the kernel to install (`runtime/node`), as Studio's DMG brings it. It is
 * copied with the kernel and the plist runs that copy, so the kernel needs no Node on the Mac, a newer app never takes it
 * away, and a rollback brings back the old kernel with its own.
 */
export const RUNTIME_NODE = join("runtime", "node");
/** Claude's tool inside the kernel's modules, for the Macs Studio is packaged for. */
const BUNDLED_CLAUDE = join("node_modules", "@anthropic-ai", "claude-agent-sdk-darwin-arm64", "claude");

export interface ServiceToolPath {
  /** The plist's PATH: the dirs holding `SERVICE_TOOLS`, `RUN_CHECK_TOOLS` and `CLAUDE_CLI_TOOLS` in the installer's PATH order, then `LAUNCHD_DEFAULT_PATH`, no dir twice. */
  readonly path: string;
  /** Where each tool was found (the PATH entry joined with its name, never a resolved symlink, so an upgrade keeps working), or `null`. */
  readonly found: Readonly<Record<ResolvedTool, string | null>>;
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The plist's PATH from the installing shell's `installerPath` (23h). Each tool
 * is the first executable regular file of its name in an absolute PATH entry
 * (an empty, relative or `..` entry is skipped, as is one with a newline or NUL,
 * which a plist value refuses). Keeping only the found dirs, in the installer's
 * order, means a tool resolves in a session to the very file the installer's
 * shell resolves: any dir before its own is an installer dir that lacks it.
 * `own` is where the kernel itself brings a tool, used for one that isn't on the
 * installer's PATH: after the installer's dirs, so it never hides another.
 */
export function resolveServiceToolPath(installerPath: string | undefined, own: Readonly<Partial<Record<ResolvedTool, string>>> = {}): ServiceToolPath {
  const entries = (installerPath ?? "")
    .split(":")
    .filter((dir) => isAbsolute(dir) && !dir.split("/").includes("..") && !/[\r\n\0]/.test(dir));
  const found = {} as Record<ResolvedTool, string | null>;
  const at = new Set<number>();
  const ownDirs: string[] = [];
  for (const tool of [...SERVICE_TOOLS, ...RUN_CHECK_TOOLS, ...CLAUDE_CLI_TOOLS]) {
    const index = entries.findIndex((dir) => isExecutableFile(join(dir, tool)));
    found[tool] = index < 0 ? (own[tool] ?? null) : join(entries[index] as string, tool);
    if (index >= 0) at.add(index);
    else if (own[tool] !== undefined) ownDirs.push(dirname(own[tool]));
  }
  const dirs = [...at].sort((a, b) => a - b).map((i) => resolve(entries[i] as string));
  dirs.push(...ownDirs, ...LAUNCHD_DEFAULT_PATH.split(":"));
  return { path: [...new Set(dirs)].join(":"), found };
}

/** One warning line for a tool install did not find, naming what a run then can't do. */
export function serviceToolWarning(tool: ServiceTool): string {
  return `studio service: warning: ${tool} is not on this shell's PATH, so a run Studio starts can't use it (Loomwright's GitHub steps park); install it, then run service install again`;
}

/** The declared checks a run can't run without each of `RUN_CHECK_TOOLS` (27a). */
const RUN_CHECK_TOOL_USES: Readonly<Record<RunCheckTool, string>> = Object.freeze({
  npm: "npm test, npm run <name>",
  node: "node <file>, and every npm check, since npm runs on node",
});

/** One warning line for a run-check tool install did not find (27a), naming the declared checks a run then can't run. */
export function runCheckToolWarning(tool: RunCheckTool): string {
  return `studio service: warning: ${tool} is not on this shell's PATH, so a run Studio starts can't run a declared check that uses it (${RUN_CHECK_TOOL_USES[tool]}); install it, then run service install again`;
}

/** One warning line for an agent tool install did not find, naming what then fails. */
export function claudeCliToolWarning(tool: ClaudeCliTool): string {
  return `studio service: warning: ${tool} is not on this shell's PATH, so Settings reads the CLI login as error and a parallel run's lanes can't start; install it, then run service install again`;
}

export interface PlistParams {
  /** Absolute path of the `node` binary. */
  readonly nodePath: string;
  /** Absolute path of the built `daemon.js`. */
  readonly daemonPath: string;
  /** Absolute data dir: the logs go to `<dataDir>/logs/`, and it is always the plist's `STUDIO_DATA_DIR`. */
  readonly dataDir: string;
  /** Read for `STUDIO_AUTH_PROVIDER` only; any other key (`STUDIO_DATA_DIR` included) is ignored. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** The plist's `PATH` (`resolveServiceToolPath(...).path`); absent ⇒ no `PATH` key. Never read from `env`. */
  readonly path?: string;
}

const XML_ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

/** Refuse a newline or NUL (a plist value split over lines, or truncated), then XML-escape. */
function xmlString(name: string, value: string): string {
  if (/[\r\n\0]/.test(value)) throw new ServiceError(`studio service: ${name} contains a newline or NUL character`);
  return `<string>${value.replace(/[&<>"']/g, (c) => XML_ESCAPES[c] ?? c)}</string>`;
}

function absolute(name: string, value: string): string {
  if (!isAbsolute(value)) throw new ServiceError(`studio service: ${name} must be an absolute path`);
  return value;
}

/**
 * The agent's plist (pure): `Label`; `ProgramArguments` = `[nodePath,
 * daemonPath, "--launchd"]`; `RunAtLoad`; `KeepAlive` = `{SuccessfulExit:
 * false}` (launchd restarts the kernel after any non-zero exit: a crash, a
 * `kill -9` or a start failure that may clear; never after exit 0: a graceful
 * stop or a start failure a retry can't fix); `ThrottleInterval` 60 (those
 * restarts at most once a minute); `ProcessType` `Interactive` (D146: no
 * launchd throttling of a kernel the app's screens wait on); stdout/stderr to
 * `<dataDir>/logs/kernel.{out,err}.log`; and
 * `EnvironmentVariables` with only `STUDIO_DATA_DIR` (always: the normalized
 * absolute `dataDir`, the same dir the logs go under, so the daemon's
 * `resolveDataDir` lands there) and `STUDIO_AUTH_PROVIDER` (when
 * `authProviderFromEnv(env)`, the kernel's own check, selects one) and `PATH`
 * (when `path` is given: install always gives `resolveServiceToolPath`'s).
 * Every string is XML-escaped; a newline or NUL in any of them is refused.
 */
export function renderPlist(params: PlistParams): string {
  const env = params.env ?? {};
  // Normalized once: the logs and STUDIO_DATA_DIR derive from this one value.
  const dataDir = resolve(absolute("dataDir", params.dataDir));
  const vars: [string, string][] = [[DATA_DIR_ENV, dataDir]];
  const provider = authProviderFromEnv(env);
  if (provider !== undefined) vars.push([AUTH_PROVIDER_ENV, provider]);
  if (params.path !== undefined) {
    if (params.path.split(":").some((dir) => !isAbsolute(dir))) throw new ServiceError("studio service: PATH must hold absolute dirs only");
    vars.push(["PATH", params.path]);
  }

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  ${xmlString("Label", SERVICE_LABEL)}`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    `    ${xmlString("nodePath", absolute("nodePath", params.nodePath))}`,
    `    ${xmlString("daemonPath", absolute("daemonPath", params.daemonPath))}`,
    `    ${xmlString("argument", LAUNCHD_ARGUMENT)}`,
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <dict>",
    "    <key>SuccessfulExit</key>",
    "    <false/>",
    "  </dict>",
    "  <key>ThrottleInterval</key>",
    `  <integer>${THROTTLE_INTERVAL_SECONDS}</integer>`,
    "  <key>ExitTimeOut</key>",
    `  <integer>${EXIT_TIMEOUT_SECONDS}</integer>`,
    "  <key>ProcessType</key>",
    `  ${xmlString("ProcessType", PROCESS_TYPE)}`,
    "  <key>StandardOutPath</key>",
    `  ${xmlString("dataDir", join(dataDir, "logs", STDOUT_LOG_FILENAME))}`,
    "  <key>StandardErrorPath</key>",
    `  ${xmlString("dataDir", join(dataDir, "logs", STDERR_LOG_FILENAME))}`,
  ];
  lines.push("  <key>EnvironmentVariables</key>", "  <dict>");
  for (const [key, value] of vars) lines.push(`    <key>${key}</key>`, `    ${xmlString(key, value)}`);
  lines.push("  </dict>");
  lines.push("</dict>", "</plist>", "");
  return lines.join("\n");
}

/** A launchctl run: its exit status, its stderr, and its stdout only when asked for. */
export interface ServiceExecResult {
  readonly status: number;
  readonly stderr: string;
  /** Set only when `ServiceExecOptions.captureStdout` was (`launchctl print` in the start check). */
  readonly stdout?: string;
}

export interface ServiceExecOptions {
  /** Capture stdout, at most `PRINT_STDOUT_MAX_BYTES`. Default: stdout is ignored. */
  readonly captureStdout?: boolean;
}

/** Runs `file` with `args`; returns its exit status and stderr (and stdout when asked for). */
export type ServiceExec = (file: string, args: readonly string[], options?: ServiceExecOptions) => ServiceExecResult;

/**
 * Runs the file with stderr captured and stdout ignored, or captured up to
 * `PRINT_STDOUT_MAX_BYTES` when asked for (more ⇒ `ENOBUFS`, thrown). Throws
 * when it can't be run.
 */
export const defaultExec: ServiceExec = (file, args, options = {}) => {
  const capture = options.captureStdout === true;
  const result = spawnSync(file, args, {
    stdio: ["ignore", capture ? "pipe" : "ignore", "pipe"],
    encoding: "utf8",
    maxBuffer: PRINT_STDOUT_MAX_BYTES,
  });
  if (result.error !== undefined) {
    const code = (result.error as { code?: unknown }).code;
    throw new ServiceError(`studio service: cannot run ${file}${typeof code === "string" ? ` (${code})` : ""}`);
  }
  // Killed by a signal: no status. Never 0.
  const status = result.status ?? -1;
  const stderr = result.stderr ?? "";
  return capture ? { status, stderr, stdout: result.stdout ?? "" } : { status, stderr };
};

/** The two keys the start check reads from `launchctl print`; anything else in it is ignored. */
export interface LaunchctlPrintFacts {
  /** The running job's pid; absent while it is not running. */
  readonly pid?: number;
  /** As launchctl prints it (e.g. `1`, `78: EX_CONFIG`, `(never exited)`), cut to 100 characters. */
  readonly lastExitCode?: string;
}

/** Parse `launchctl print`'s first `pid = N` and `last exit code = …` lines (pure). */
export function parseLaunchctlPrint(stdout: string): LaunchctlPrintFacts {
  const pid = /^[ \t]*pid = (\d+)[ \t]*$/m.exec(stdout)?.[1];
  const code = /^[ \t]*last exit code = (.+?)[ \t]*$/m.exec(stdout)?.[1];
  const n = pid === undefined ? undefined : Number(pid);
  return {
    ...(n !== undefined && Number.isSafeInteger(n) && n > 0 ? { pid: n } : {}),
    ...(code === undefined ? {} : { lastExitCode: code.slice(0, 100) }),
  };
}

/** Blocks the thread for `ms` without a busy loop: `installService` stays synchronous. */
function defaultSleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export interface ServiceDeps {
  /** Defaults to `defaultExec`. */
  readonly exec?: ServiceExec;
  /** Defaults to `process.getuid()`. */
  readonly uid?: number;
  /** Defaults to `os.homedir()`. */
  readonly homeDir?: string;
  /** Defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
  /** `installService`'s waits (the bootout poll, the bootstrap retry). Defaults to blocking the thread. */
  readonly sleep?: (ms: number) => void;
  /** Milliseconds, for the bootout poll's and the start check's bounds. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** The start check's wait between probes (it is async). Defaults to a real timer. */
  readonly delay?: (ms: number) => Promise<void>;
  /** Copies one file or dir tree for the install copy. Defaults to `fs.cpSync` (recursive, symlinks kept verbatim). */
  readonly copy?: (from: string, to: string) => void;
  /** A one-line install warning (the version-manager `node`). Defaults to `process.stderr`. */
  readonly warn?: (line: string) => void;
}

export interface ServiceOptions {
  /** Defaults to `resolveDataDir(env, homeDir)`. Either way it is the plist's logs dir parent and its `STUDIO_DATA_DIR`, and the install copy goes under `<dataDir>/app/`. */
  readonly dataDir?: string;
  /** Defaults to the copy of the kernel's own Node (`RUNTIME_NODE`) when it brings one, else `process.execPath`. */
  readonly nodePath?: string;
  /**
   * The built kernel to copy: the dir holding `dist/daemon.js`, `package.json`,
   * `package-lock.json` and `node_modules/`. Defaults to the kernel dir this
   * module was loaded from (`dist/service/` ⇒ two levels up).
   */
  readonly sourceRoot?: string;
  /** Defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface ServiceResult {
  readonly label: typeof SERVICE_LABEL;
  readonly plistPath: string;
}

/** What install replaced, so a failed start can put it back (upgrade rollback). */
export interface PreviousAgent {
  /** The plist's content before install wrote its own; `undefined` when there was none (a first install). */
  readonly plist: string | undefined;
  /** Whether the agent was loaded when install began; only then is the restored plist loaded again. */
  readonly loaded: boolean;
  /** The same-version install copy the new one replaced, kept aside (`previousCopyDir`) until the start check passes. */
  readonly keptCopy: string | undefined;
  /** The new install copy, where `keptCopy` goes back. */
  readonly appDir: string;
}

export interface InstallResult extends ServiceResult {
  /** The data dir the plist names. */
  readonly dataDir: string;
  /** The install copy: `<dataDir>/app/<version>`. */
  readonly appDir: string;
  /** The copied kernel's `package.json` version. */
  readonly version: string;
  /** Where install found each of `SERVICE_TOOLS` (23h), `RUN_CHECK_TOOLS` (27a) and `CLAUDE_CLI_TOOLS`, or `null`. */
  readonly tools: Readonly<Record<ResolvedTool, string | null>>;
  /** The plist's `PATH`, which every kernel-started session inherits. */
  readonly path: string;
  /** What install replaced: `verifyServiceStart` restores it when the new kernel does not start. */
  readonly previous: PreviousAgent;
  /** `kernel.err.log`'s size just before the bootstrap: a failed start shows only what was written after it (log window). */
  readonly errLogOffset: number;
  /** D134: the build values (keys only) taken from the installed copy because the new build lacks them. Absent when none. */
  readonly carriedBuildValues?: readonly string[];
}

export interface UninstallResult extends ServiceResult {
  /** `<dataDir>/app`, removed. */
  readonly appRoot: string;
}

interface Resolved {
  readonly exec: ServiceExec;
  readonly uid: number;
  readonly homeDir: string;
  readonly sleep: (ms: number) => void;
  readonly now: () => number;
  readonly delay: (ms: number) => Promise<void>;
  readonly copy: (from: string, to: string) => void;
  readonly warn: (line: string) => void;
}

function defaultCopy(from: string, to: string): void {
  cpSync(from, to, { recursive: true, verbatimSymlinks: true });
}

function defaultDelay(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/** Platform first: on anything but macOS, nothing is run, read or written. */
function resolveDeps(deps: ServiceDeps): Resolved {
  if ((deps.platform ?? process.platform) !== "darwin") throw new ServiceError("studio service is macOS only");
  const uid = deps.uid ?? process.getuid?.();
  if (uid === undefined || !Number.isInteger(uid) || uid < 0) throw new ServiceError("studio service: cannot determine the user id");
  return {
    exec: deps.exec ?? defaultExec,
    uid,
    homeDir: deps.homeDir ?? homedir(),
    sleep: deps.sleep ?? defaultSleep,
    now: deps.now ?? Date.now,
    delay: deps.delay ?? defaultDelay,
    copy: deps.copy ?? defaultCopy,
    warn: deps.warn ?? ((line) => void process.stderr.write(`${line}\n`)),
  };
}

function serviceTarget(uid: number): string {
  return `gui/${uid}/${SERVICE_LABEL}`;
}

function launchctl(r: Resolved, args: readonly string[], options?: ServiceExecOptions): ServiceExecResult {
  return options === undefined ? r.exec(LAUNCHCTL_PATH, args) : r.exec(LAUNCHCTL_PATH, args, options);
}

/** The first non-empty line of launchctl's stderr, cut to `STDERR_LINE_MAX` characters. */
function stderrLine(stderr: string): string {
  const line = stderr.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== "") ?? "";
  return line.length > STDERR_LINE_MAX ? `${line.slice(0, STDERR_LINE_MAX)}...` : line;
}

/** `… failed (exit status <n>)`, then `: <stderr line>` when launchctl wrote one. */
function launchctlFailed(command: string, result: ServiceExecResult): ServiceError {
  const line = stderrLine(result.stderr);
  return new ServiceError(`studio service: launchctl ${command} failed (exit status ${result.status})${line === "" ? "" : `: ${line}`}`);
}

function isLoaded(r: Resolved): boolean {
  return launchctl(r, ["print", serviceTarget(r.uid)]).status === 0;
}

/**
 * `launchctl bootout`. Exit status 0 or `BOOTOUT_IN_PROGRESS_STATUS` (the
 * unload has started and may finish asynchronously) returns; any other
 * non-zero status throws. Neither return proves the agent is gone: `install`
 * then polls (`waitUntilBootedOut`), `uninstall` does not wait.
 */
function bootout(r: Resolved): void {
  const result = launchctl(r, ["bootout", serviceTarget(r.uid)]);
  if (result.status === 0 || result.status === BOOTOUT_IN_PROGRESS_STATUS) return;
  throw launchctlFailed(`bootout ${serviceTarget(r.uid)}`, result);
}

/**
 * After `bootout`: ask `launchctl print` every `BOOTOUT_POLL_MS` until the
 * agent is gone. Still loaded after `BOOTOUT_WAIT_MS` ⇒ throws: bootstrapping
 * now would start a kernel that finds the old one still holding the store
 * lock, and that start failure is never restarted.
 */
function waitUntilBootedOut(r: Resolved): void {
  const deadline = r.now() + BOOTOUT_WAIT_MS;
  while (isLoaded(r)) {
    const left = deadline - r.now();
    if (left <= 0) {
      throw new ServiceError(
        `studio service: ${SERVICE_LABEL} still loaded ${BOOTOUT_WAIT_MS / 1000} s after bootout; the previous kernel may still be stopping, run service install again`,
      );
    }
    r.sleep(Math.min(BOOTOUT_POLL_MS, left));
  }
}

/** `launchctl bootstrap gui/<uid> <plist>`, retried once after `BOOTSTRAP_RETRY_DELAY_MS` on exit status 5 only. */
function bootstrap(r: Resolved, path: string): void {
  const args = ["bootstrap", `gui/${r.uid}`, path];
  let result = launchctl(r, args);
  if (result.status === BOOTSTRAP_RETRY_STATUS) {
    r.sleep(BOOTSTRAP_RETRY_DELAY_MS);
    result = launchctl(r, args);
  }
  if (result.status !== 0) throw launchctlFailed(`bootstrap gui/${r.uid}`, result);
}

/** Temp file in the same dir, then rename. */
function writeFileAtomic(path: string, content: string): void {
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Temp file in the same dir, then rename: a reader never sees a half-written plist. */
function writePlistAtomic(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, content, { encoding: "utf8", mode: 0o644 });
    // The mode option is masked by umask: launchd needs it readable, never writable by others.
    chmodSync(tmp, 0o644);
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}


/** `path` with symlinks resolved when it exists, else just resolved. */
function realOrResolved(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

function isSameOrInside(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}${sep}`);
}

/** The first line of an error's message, for a one-line `ServiceError`. */
function firstLine(err: unknown): string {
  return err instanceof Error ? (err.message.split("\n", 1)[0] ?? "") : String(err);
}

/** A version usable as one dir name under `<dataDir>/app/`: no separator, no leading dot. */
const VERSION_DIR = /^[0-9A-Za-z][0-9A-Za-z._+-]*$/;

/** The version in `<sourceRoot>/package.json`: what `kernelVersion()` reads in the copy. */
function sourceVersion(sourceRoot: string): string {
  const path = join(sourceRoot, "package.json");
  let version: unknown;
  try {
    const pkg: unknown = JSON.parse(readFileSync(path, "utf8"));
    version = typeof pkg === "object" && pkg !== null ? (pkg as { version?: unknown }).version : undefined;
  } catch {
    throw new ServiceError(`studio service: cannot read the kernel version from ${path}`);
  }
  if (typeof version !== "string" || !VERSION_DIR.test(version)) throw new ServiceError(`studio service: ${path} has no usable version`);
  return version;
}

/**
 * The `node_modules/…` entries the install copy needs, derived offline from
 * `<sourceRoot>/package-lock.json` (lockfile v2 or later): every `packages`
 * entry not marked `"dev": true` that exists on disk (an optional platform
 * package for another system is not installed, so it is skipped), minus one
 * a copied ancestor already holds (a nested `node_modules`). Includes
 * `better-sqlite3` (its compiled `.node`) and the installed
 * `@anthropic-ai/claude-agent-sdk-<platform>` package (the CLI binary). No
 * `npm` run, no network.
 */
export function productionModules(sourceRoot: string): string[] {
  const path = join(sourceRoot, "package-lock.json");
  let packages: unknown;
  try {
    const lock: unknown = JSON.parse(readFileSync(path, "utf8"));
    packages = typeof lock === "object" && lock !== null ? (lock as { packages?: unknown }).packages : undefined;
  } catch {
    throw new ServiceError(`studio service: cannot read ${path} (the install copy's dependencies come from it)`);
  }
  if (typeof packages !== "object" || packages === null) {
    throw new ServiceError(`studio service: ${path} has no packages map (lockfile v2 or later needed)`);
  }
  const keys = Object.entries(packages)
    .filter(([key, entry]) => {
      const segments = key.split("/");
      if (segments[0] !== "node_modules" || segments.includes("..") || segments.includes(".bin")) return false;
      return !(typeof entry === "object" && entry !== null && (entry as { dev?: unknown }).dev === true);
    })
    .map(([key]) => key)
    .sort();
  const chosen: string[] = [];
  for (const key of keys) {
    if (chosen.some((c) => key.startsWith(`${c}/`))) continue;
    if (existsSync(join(sourceRoot, key))) chosen.push(key);
  }
  return chosen;
}

/** Where a same-version install copy that install replaced waits until the start check passes (upgrade rollback). */
export function previousCopyDir(appRoot: string, version: string): string {
  return join(appRoot, `.${version}.previous`);
}

/** `<appRoot>/.previous.plist`: the plist install replaced, kept on disk until the start check passes or it is restored. */
export const PREVIOUS_PLIST_FILENAME = ".previous.plist";

/**
 * `<appRoot>/.previous.none`: a first install's rollback point, "there was no agent before". Without it, a first install
 * interrupted before its check left a plist and copy the next install took, silently, as a verified kernel to restore.
 */
export const NO_PREVIOUS_FILENAME = ".previous.none";

/**
 * D134: install's warning when the current plist does not name a `…/dist/daemon.js` it can read, so the build values
 * it carries are looked for only in this version's installed copy.
 */
export const UNREAD_PLIST_BUILD_VALUES_WARNING =
  "studio service: warning: the current plist names no kernel install can read, so build values (the Slack app) are carried only from this version's installed copy (D134)";

/**
 * Install's warning when it finds a rollback point (a kept copy or a saved plist) an earlier install left: that install
 * was interrupted before its start check ended, so its kernel was never verified and the rollback point stays.
 */
export const INTERRUPTED_INSTALL_WARNING =
  "studio service: warning: an earlier service install was interrupted before its start check ended; if this one fails, it restores the kernel from before that install, not that install's unverified one";

/**
 * Copy the built kernel at `sourceRoot` (`dist/`, `package.json`, every
 * `productionModules` entry and a Node of its own, `RUNTIME_NODE`) to `<appRoot>/<version>` (H07). Atomic: the copy
 * is written to `<appRoot>/.<version>.<pid>.tmp` and renamed into place, so a
 * half-written copy is never used. An existing `<version>` dir (a same-version
 * reinstall) is renamed aside, the new one renamed in, then the old one
 * removed, or with `keepReplaced` kept at `previousCopyDir` (install does, so a
 * failed start can put it back) unless a copy is already kept there: that one,
 * an interrupted install's rollback point, stays and the replaced copy is removed. A failure removes the temp dir and leaves an
 * existing copy as it was. Other versions are never touched here
 * (`removeOldKernelApps`, after a verified start). `buildConfig`, when given, is
 * written as the copy's `dist/build-config.json` before the rename (D134), so the
 * copy is never in place without it. Returns the copy's path.
 */
export function copyKernelApp(
  sourceRoot: string,
  appRoot: string,
  version: string,
  copy: (from: string, to: string) => void = defaultCopy,
  keepReplaced = false,
  buildConfig?: string,
): string {
  if (!VERSION_DIR.test(version)) throw new ServiceError(`studio service: ${JSON.stringify(version)} is not a usable version dir name`);
  const modules = productionModules(sourceRoot);
  const target = join(appRoot, version);
  const tmp = join(appRoot, `.${version}.${process.pid}.tmp`);
  // A kept copy already there is an earlier, unverified install's rollback point: it stays, and the copy being replaced
  // (that install's, never verified) is dropped like any other.
  const keep = keepReplaced && !existsSync(previousCopyDir(appRoot, version));
  const aside = keep ? previousCopyDir(appRoot, version) : join(appRoot, `.${version}.${process.pid}.old`);
  mkdirSync(appRoot, { recursive: true });
  rmSync(tmp, { recursive: true, force: true });
  try {
    mkdirSync(tmp);
    copy(join(sourceRoot, "dist"), join(tmp, "dist"));
    if (buildConfig !== undefined) writeFileSync(join(tmp, "dist", BUILD_CONFIG_FILENAME), buildConfig, { mode: 0o644 });
    copy(join(sourceRoot, "package.json"), join(tmp, "package.json"));
    for (const module of modules) {
      mkdirSync(dirname(join(tmp, module)), { recursive: true });
      copy(join(sourceRoot, module), join(tmp, module));
    }
    if (existsSync(join(sourceRoot, RUNTIME_NODE))) copy(join(sourceRoot, dirname(RUNTIME_NODE)), join(tmp, dirname(RUNTIME_NODE)));
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    throw new ServiceError(`studio service: copying the kernel to ${target} failed: ${firstLine(err)}`);
  }
  rmSync(aside, { recursive: true, force: true });
  const replacing = existsSync(target);
  try {
    if (replacing) renameSync(target, aside);
    renameSync(tmp, target);
  } catch (err) {
    // Put the previous copy back where it was, then drop the new one.
    if (replacing && !existsSync(target) && existsSync(aside)) renameSync(aside, target);
    rmSync(tmp, { recursive: true, force: true });
    throw new ServiceError(`studio service: moving the kernel copy into ${target} failed: ${firstLine(err)}`);
  }
  if (!keep) rmSync(aside, { recursive: true, force: true });
  return target;
}

/**
 * Remove every entry of `<dataDir>/app/` except `keepVersion` (older versions,
 * an interrupted install's temp dir). Called only after the start check
 * passed. Never throws: returns the entries it could not remove.
 */
export function removeOldKernelApps(dataDir: string, keepVersion: string): string[] {
  const appRoot = join(dataDir, APP_DIRNAME);
  let entries: string[];
  try {
    entries = readdirSync(appRoot);
  } catch {
    return [];
  }
  const failed: string[] = [];
  for (const entry of entries) {
    if (entry === keepVersion) continue;
    try {
      rmSync(join(appRoot, entry), { recursive: true, force: true });
    } catch {
      failed.push(join(appRoot, entry));
    }
  }
  return failed;
}

/** The one-line warning for a `nodePath` under a version manager's dir (`VERSION_MANAGER_DIRS`), else `undefined`. */
export function versionManagerWarning(nodePath: string, homeDir: string): string | undefined {
  for (const dir of VERSION_MANAGER_DIRS) {
    if (isSameOrInside(resolve(nodePath), join(resolve(homeDir), dir))) {
      return `studio service: warning: node ${nodePath} is under ~/${dir}; the agent stops working if that Node version is removed (then run service install again with another node)`;
    }
  }
  return undefined;
}

/**
 * Copy the kernel to `<dataDir>/app/<version>` (`copyKernelApp`), write the
 * plist (atomically, mode 0644) to exactly `plistPath(homeDir)` running that
 * copy's `dist/daemon.js`, create `<dataDir>/logs` (mode 0700), boot out the
 * agent when `launchctl print` says it is already loaded (a bootout exiting
 * 36, in progress, is not a failure) and wait (at most `BOOTOUT_WAIT_MS`)
 * until it is gone, then `launchctl bootstrap gui/<uid> <plist>`, retried once
 * on exit status 5. A failing launchctl throws one line naming its exit
 * status and its first stderr line.
 *
 * Refused before anything is copied, written or loaded: no built daemon in
 * `sourceRoot`, an install target inside a protected folder (D31), or a
 * `sourceRoot` that is itself under `<dataDir>/app/` (install runs from the
 * checkout, never copies an installed copy onto itself). A `nodePath` under a
 * version manager is warned about (`deps.warn`), not refused.
 *
 * D134: a build value the installed copy carries (`dist/build-config.json`, the
 * copy the current plist runs, else `<dataDir>/app/<version>`) and the new build
 * lacks is carried into the new copy, with a warning naming the key, never the
 * value. A value the new build carries wins.
 *
 * Loaded is not running: the caller runs `verifyServiceStart` next, and only
 * then removes older versions (`removeOldKernelApps`).
 */
export function installService(options: ServiceOptions = {}, deps: ServiceDeps = {}): InstallResult {
  const r = resolveDeps(deps);
  const env = options.env ?? process.env;
  const dataDir = resolve(absolute("dataDir", options.dataDir ?? resolveDataDir(env, r.homeDir)));
  const sourceRoot = resolve(options.sourceRoot ?? fileURLToPath(new URL("../..", import.meta.url)));
  const builtDaemon = join(sourceRoot, "dist", "daemon.js");
  if (!existsSync(builtDaemon)) throw new ServiceError(`studio service: no built daemon at ${builtDaemon} (run npm run build first)`);
  const version = sourceVersion(sourceRoot);
  const appRoot = join(dataDir, APP_DIRNAME);
  const appDir = join(appRoot, version);
  // D31: refused before anything is copied, written or loaded.
  if (isProtectedPath(appDir, r.homeDir)) {
    throw new ServiceError(
      `studio service: install target ${appDir} is inside a macOS-protected folder (${protectedLocationsText()}) that a launchd agent can't read (D31); set STUDIO_DATA_DIR to a dir outside them`,
    );
  }
  if (isSameOrInside(realOrResolved(sourceRoot), realOrResolved(appRoot))) {
    throw new ServiceError(`studio service: ${sourceRoot} is an installed copy; run service install from the kernel checkout`);
  }
  const ownNode = existsSync(join(sourceRoot, RUNTIME_NODE));
  const nodePath = options.nodePath ?? (ownNode ? join(appDir, RUNTIME_NODE) : process.execPath);
  // Rendered (and validated) before anything is written.
  // A dir of an installed kernel in PATH is gone after the next install, so none is taken from there.
  const shellPath = (env.PATH ?? "").split(":").filter((dir) => !isSameOrInside(resolve(dir), appRoot)).join(":");
  const tools = resolveServiceToolPath(shellPath, {
    ...(ownNode ? { node: join(appDir, RUNTIME_NODE) } : {}),
    ...(ownNode && existsSync(join(sourceRoot, BUNDLED_CLAUDE)) ? { claude: join(appDir, BUNDLED_CLAUDE) } : {}),
  });
  const content = renderPlist({ nodePath, daemonPath: join(appDir, "dist", "daemon.js"), dataDir, env, path: tools.path });
  const warning = versionManagerWarning(nodePath, r.homeDir);
  if (warning !== undefined) r.warn(warning);
  for (const tool of SERVICE_TOOLS) if (tools.found[tool] === null) r.warn(serviceToolWarning(tool));
  for (const tool of RUN_CHECK_TOOLS) if (tools.found[tool] === null) r.warn(runCheckToolWarning(tool));
  for (const tool of CLAUDE_CLI_TOOLS) if (tools.found[tool] === null) r.warn(claudeCliToolWarning(tool));

  const path = plistPath(r.homeDir);
  // The rollback point lives on disk until a verified start removes it (`removeOldKernelApps`) or a rollback uses it,
  // so an install interrupted before its check ends (Ctrl-C, a dropped session) never loses it: the next install finds
  // it, keeps it, and warns.
  const kept = previousCopyDir(appRoot, version);
  const savedPlistPath = join(appRoot, PREVIOUS_PLIST_FILENAME);
  const noPreviousPath = join(appRoot, NO_PREVIOUS_FILENAME);
  const noPrevious = existsSync(noPreviousPath);
  const savedPlist = noPrevious ? undefined : readFileIfPresent(savedPlistPath);
  if (noPrevious || savedPlist !== undefined || existsSync(kept)) r.warn(INTERRUPTED_INSTALL_WARNING);
  // After an interrupted first install, the plist and copy on disk were never verified: there is still nothing to restore.
  const previousPlist = noPrevious ? undefined : (savedPlist ?? readFileIfPresent(path));
  const creating = noPrevious || savedPlist !== undefined ? undefined : previousPlist === undefined ? noPreviousPath : savedPlistPath;
  if (creating !== undefined) {
    mkdirSync(appRoot, { recursive: true });
    writeFileAtomic(creating, previousPlist ?? "");
  }
  // D134: read before the copy replaces the installed one. The installed copy is the one the current plist runs.
  const plistDist = plistDistDir(previousPlist);
  // A previous plist install can't read (not renderPlist's shape) falls back to this version's copy, said aloud: a
  // carry skipped there must never be silent.
  if (previousPlist !== undefined && plistDist === undefined) r.warn(UNREAD_PLIST_BUILD_VALUES_WARNING);
  const installedDist = plistDist ?? join(appDir, "dist");
  const carry = carryBuildConfig(
    readBuildConfigObject(join(installedDist, BUILD_CONFIG_FILENAME)),
    readBuildConfigObject(join(sourceRoot, "dist", BUILD_CONFIG_FILENAME)),
  );
  try {
    // With no previous agent, a copy this replaces is an interrupted install's, never verified: dropped, not kept.
    copyKernelApp(sourceRoot, appRoot, version, r.copy, previousPlist !== undefined, carry?.text);
  } catch (err) {
    // Nothing was replaced: the plist is as it was, so there is no rollback point to keep.
    if (creating !== undefined) rmSync(creating, { force: true });
    throw err;
  }
  if (carry !== undefined) r.warn(carriedBuildValuesWarning(carry.carried));
  const logs = join(dataDir, "logs");
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  chmodSync(logs, 0o700);
  writePlistAtomic(path, content);

  const previous: PreviousAgent = { plist: previousPlist, loaded: isLoaded(r), keptCopy: existsSync(kept) ? kept : undefined, appDir };
  let errLogOffset: number;
  try {
    if (previous.loaded) {
      bootout(r);
      waitUntilBootedOut(r);
    }
    // No kernel runs here: the old one is gone, the new one not started. Without a previous agent there is no kernel to go back to.
    if (previousPlist !== undefined) keepDatabase(dataDir, appRoot);
    errLogOffset = fileSize(join(logs, STDERR_LOG_FILENAME));
    bootstrap(r, path);
  } catch (err) {
    throw new ServiceError(`${firstLine(err)}${restoreAfterFailedLoad(r, dataDir, previous)}`);
  }
  return {
    label: SERVICE_LABEL,
    plistPath: path,
    dataDir,
    appDir,
    version,
    tools: tools.found,
    path: tools.path,
    previous,
    errLogOffset,
    ...(carry === undefined ? {} : { carriedBuildValues: carry.carried }),
  };
}

/** `keepStore` with a failure as one line: it ends the install, which then puts the previous agent back. */
function keepDatabase(dataDir: string, appRoot: string): void {
  try {
    keepStore(dataDir, appRoot);
  } catch (err) {
    throw new ServiceError(`studio service: copying the database before the new kernel starts failed: ${firstLine(err)}`);
  }
}

/** A file's content, or `undefined` when it does not exist. */
function readFileIfPresent(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return undefined;
    throw err;
  }
}

/** A file's size, 0 when it does not exist or can't be read. */
function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/**
 * Put back what install replaced (upgrade rollback): the kept same-version install copy
 * into `appDir`, then the previous plist. Throws when a step fails.
 */
function restorePreviousFiles(r: Resolved, previous: PreviousAgent & { plist: string }): void {
  if (previous.keptCopy !== undefined && existsSync(previous.keptCopy)) {
    rmSync(previous.appDir, { recursive: true, force: true });
    renameSync(previous.keptCopy, previous.appDir);
  }
  writePlistAtomic(plistPath(r.homeDir), previous.plist);
  // Used: the rollback point is gone, so the next install saves what runs now.
  rmSync(join(dirname(previous.appDir), PREVIOUS_PLIST_FILENAME), { force: true });
}

/**
 * Install's own rollback when the bootout or the bootstrap fails after the new
 * plist was written: restore the previous agent's files and, when it was loaded
 * and is gone now, load it again. Returns the clause the error line ends with
 * ("" when there was no previous agent: the new plist stays, as before).
 */
function restoreAfterFailedLoad(r: Resolved, dataDir: string, previous: PreviousAgent): string {
  const { plist } = previous;
  if (plist === undefined) return "";
  const path = plistPath(r.homeDir);
  try {
    restorePreviousFiles(r, { ...previous, plist });
  } catch (err) {
    return `; restoring the previous agent failed too: ${firstLine(err)}`;
  }
  let database: string | undefined;
  try {
    if (isLoaded(r)) return `; restored the previous ${path}; ${previous.loaded ? "the previous kernel is still loaded" : "a kernel is loaded, so the database stays as it is"}`;
    // The new kernel never started, but one from an interrupted install may have changed the database. Also when no kernel
    // ran before: the previous one must be able to open it whenever it is loaded next.
    database = restoreStore(dataDir, dirname(previous.appDir));
    if (previous.loaded) bootstrap(r, path);
  } catch (err) {
    return `; restored the previous ${path}, but ${previous.loaded ? "loading it" : "putting its database back"} failed: ${firstLine(err)}`;
  }
  if (!previous.loaded) return `; restored the previous ${path} (not loaded, as before)${database === undefined ? "" : `; ${database}`}`;
  return `; restored the previous agent (${path}) and loaded it again (not checked: run studio status)${database === undefined ? "" : `; ${database}`}`;
}

/** What `verifyServiceStart` reads to tell the new kernel is answering; the CLI's own deps. */
export interface StartCheckProbe {
  readonly keychain: KeychainReader;
  readonly fetch: typeof fetch;
  /** Checked before the token is read or sent, as the CLI does. */
  readonly isPidAlive: (pid: number) => boolean;
}

export interface StartCheckOptions {
  /** The data dir the plist names (`InstallResult.dataDir`): its `api.json` and `logs/kernel.err.log`. */
  readonly dataDir: string;
  /** Default `START_CHECK_TIMEOUT_MS`: the bound while the job has no live process. */
  readonly timeoutMs?: number;
  /** Default `START_CHECK_LIVE_TIMEOUT_MS`: the bound while it has one. */
  readonly liveTimeoutMs?: number;
  /** Default `START_CHECK_POLL_MS`. */
  readonly pollMs?: number;
  /** `InstallResult.errLogOffset`: a failure shows only `kernel.err.log` lines past it. Default 0 (the whole file). */
  readonly errLogOffset?: number;
  /** `InstallResult.previous`: restored when the new kernel does not start. Absent ⇒ the plist is removed. */
  readonly previous?: PreviousAgent;
}

/** The kernel that answers after a failed start: the restored previous one. */
export interface RunningKernel {
  readonly pid: number;
  readonly version: string;
}

export type StartCheckResult =
  | { readonly ok: true; readonly pid: number; readonly version: string }
  /**
   * The failure output, one entry per line, ending with which kernel runs now; the new agent was booted out and the
   * previous one restored (or, with none, the plist removed). `running`: the restored kernel when it answered.
   */
  | { readonly ok: false; readonly lines: readonly string[]; readonly running?: RunningKernel };

type Probe =
  | { readonly up: true; readonly pid: number; readonly version: string }
  /** `livePid`: the job's pid, when launchd reports one and it is alive (the slow-start progress). */
  | { readonly up: false; readonly why: string; readonly livePid?: number };

/** `<dataDir>/api.json`'s port and pid, or `undefined` when missing or unreadable. */
function readApiInfoFile(dataDir: string): { port: number; pid: number } | undefined {
  try {
    const info: unknown = JSON.parse(readFileSync(join(dataDir, API_INFO_FILENAME), "utf8"));
    const { port, pid } = (typeof info === "object" && info !== null ? info : {}) as { port?: unknown; pid?: unknown };
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) return undefined;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid < 1) return undefined;
    return { port, pid };
  } catch {
    return undefined;
  }
}

/** `launchctl print` with its stdout parsed; `undefined` when it fails or the job is not loaded. */
function printFacts(r: Resolved): LaunchctlPrintFacts | undefined {
  try {
    const result = launchctl(r, ["print", serviceTarget(r.uid)], { captureStdout: true });
    return result.status === 0 ? parseLaunchctlPrint(result.stdout ?? "") : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One probe. The new kernel is up only when `launchctl print` reports the
 * job's pid, `api.json` names that same pid (a stale `api.json` from the
 * previous kernel names another, or a pid launchd no longer runs), that pid
 * is alive, the API token is in the Keychain, and `GET /status` with it
 * answers 200 naming that pid. Everything else is "not up yet", never a
 * failure on its own.
 */
async function probeOnce(r: Resolved, dataDir: string, probe: StartCheckProbe, deadline: number): Promise<Probe> {
  const facts = printFacts(r);
  if (facts === undefined) return { up: false, why: "the agent is not loaded" };
  if (facts.pid === undefined) return { up: false, why: "the agent has no running process" };
  const notYet = (why: string): Probe => (probe.isPidAlive(facts.pid as number) ? { up: false, why, livePid: facts.pid } : { up: false, why });
  const info = readApiInfoFile(dataDir);
  if (info === undefined) return notYet(`no readable ${join(dataDir, API_INFO_FILENAME)}`);
  if (info.pid !== facts.pid) return notYet(`${API_INFO_FILENAME} names pid ${info.pid}, not the agent's pid ${facts.pid}`);
  if (!probe.isPidAlive(info.pid)) return { up: false, why: `pid ${info.pid} is gone` };
  const live = (why: string): Probe => ({ up: false, why, livePid: info.pid });
  let token: string | undefined;
  try {
    token = probe.keychain.read(API_TOKEN_KEYCHAIN_SERVICE);
  } catch {
    return live(`Keychain read of "${API_TOKEN_KEYCHAIN_SERVICE}" failed`);
  }
  if (token === undefined || token === "") return live(`no API token in Keychain item "${API_TOKEN_KEYCHAIN_SERVICE}" yet`);
  const timeoutMs = Math.max(1, Math.min(START_CHECK_FETCH_TIMEOUT_MS, deadline - r.now()));
  let res: Response;
  try {
    res = await probe.fetch(`http://${API_HOST}:${info.port}/status`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return live(`GET /status on ${API_HOST}:${info.port} did not answer`);
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    return live(`GET /status answered ${res.status}`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return live("GET /status sent an unreadable answer");
  }
  const kernel = typeof body === "object" && body !== null ? (body as { kernel?: { version?: unknown; pid?: unknown } }).kernel : undefined;
  if (typeof kernel?.pid === "number" && kernel.pid !== info.pid) return live(`GET /status answered for pid ${kernel.pid}`);
  return { up: true, pid: info.pid, version: typeof kernel?.version === "string" ? kernel.version : "unknown" };
}

/**
 * The last `n` lines `path` got past byte `offset` (log window): only what was written during this start, never an older
 * run's lines. A file now shorter than `offset` was cut (rotated or truncated) and is read from its start. At most
 * `LOG_TAIL_MAX_BYTES` are read, each line cut to `STDERR_LINE_MAX`; `more` when lines were left out. `undefined` when
 * unreadable.
 */
function linesSince(path: string, offset: number, n: number): { lines: string[]; more: boolean } | undefined {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return undefined;
  }
  try {
    const size = fstatSync(fd).size;
    const start = size < offset ? 0 : offset;
    const from = Math.max(start, size - LOG_TAIL_MAX_BYTES);
    const buffer = Buffer.alloc(size - from);
    const read = readSync(fd, buffer, 0, buffer.length, from);
    let lines = buffer.subarray(0, read).toString("utf8").split(/\r?\n/);
    // A read that starts mid-file starts mid-line.
    if (from > start) lines = lines.slice(1);
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    const more = from > start || lines.length > n;
    return { lines: lines.slice(-n).map((l) => (l.length > STDERR_LINE_MAX ? `${l.slice(0, STDERR_LINE_MAX)}...` : l)), more };
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/** A log line about a failed or timed-out Keychain read or write (`KeychainError`, `keychain.ts`). */
function isKeychainFailure(line: string): boolean {
  return /keychain/i.test(line) && /fail|timed? ?out|SIGTERM/i.test(line);
}

/** The hint line a Keychain failure in the log tail adds. */
export const KEYCHAIN_PROMPT_HINT =
  "studio service: hint: a Keychain prompt for /usr/bin/security may be waiting: choose Always Allow, then run studio service install again";

/** The last line when no kernel runs after a failed start (upgrade rollback). */
const NONE_RUNNING = "studio service: no Studio kernel is running now";

type Waited = { readonly up: true; readonly pid: number; readonly version: string } | { readonly up: false; readonly text: string };

/**
 * Probe every `pollMs` until the kernel answers (`probeOnce`). The bound is `timeoutMs` while the job shows no live
 * process and `liveTimeoutMs` while it does (slow start), both from the first probe; a process that dies past
 * `timeoutMs` ends the wait at once. A failure is described as "did not answer GET /status within <s> s".
 */
async function waitForAnswer(r: Resolved, dataDir: string, probe: StartCheckProbe, options: StartCheckOptions): Promise<Waited> {
  const started = r.now();
  const baseDeadline = started + (options.timeoutMs ?? START_CHECK_TIMEOUT_MS);
  const liveDeadline = Math.max(baseDeadline, started + (options.liveTimeoutMs ?? START_CHECK_LIVE_TIMEOUT_MS));
  const pollMs = options.pollMs ?? START_CHECK_POLL_MS;
  for (;;) {
    const result = await probeOnce(r, dataDir, probe, liveDeadline);
    if (result.up) return result;
    const left = (result.livePid === undefined ? baseDeadline : liveDeadline) - r.now();
    if (left <= 0) {
      const seconds = Math.round((r.now() - started) / 1000);
      const alive = result.livePid === undefined ? "" : `; its process (pid ${result.livePid}) was still running`;
      return { up: false, text: `did not answer GET /status within ${seconds} s${alive} (last: ${result.why})` };
    }
    await r.delay(Math.min(pollMs, left));
  }
}

/** The failure's diagnosis: the reason, `last exit code` (read before any bootout), and what the start wrote to `kernel.err.log`. */
function diagnose(r: Resolved, dataDir: string, text: string, errLogOffset: number): string[] {
  const lines = [`studio service: the kernel ${text}`];
  lines.push(`studio service: launchctl print: last exit code = ${printFacts(r)?.lastExitCode ?? "unknown"}`);
  const logPath = join(dataDir, "logs", STDERR_LOG_FILENAME);
  const since = linesSince(logPath, errLogOffset, START_FAILURE_LOG_LINES);
  if (since === undefined || since.lines.length === 0) {
    lines.push(`studio service: nothing was written to ${logPath} during this start`);
  } else {
    const count = since.lines.length;
    const what = since.more ? `last ${count} lines` : count === 1 ? "1 line" : `${count} lines`;
    lines.push(`studio service: ${what} written to ${logPath} during this start:`, ...since.lines.map((l) => `  ${l}`));
    if (since.lines.some(isKeychainFailure)) lines.push(KEYCHAIN_PROMPT_HINT);
  }
  return lines;
}

/**
 * Take the new agent down and put the previous one back (upgrade rollback). Returns the lines, and whether a restored agent
 * was loaded (so it is checked next). With no previous plist (a first install) the new plist is removed, as before:
 * launchd neither restarts a broken kernel in a loop nor starts it at the next login.
 */
function rollBack(r: Resolved, dataDir: string, previous: PreviousAgent | undefined): { lines: string[]; loaded: boolean } {
  const lines: string[] = [];
  const path = plistPath(r.homeDir);
  let unloaded = true;
  try {
    if (isLoaded(r)) bootout(r);
  } catch (err) {
    unloaded = false;
    lines.push(`${firstLine(err)}; run studio service uninstall`);
  }
  const plist = previous?.plist;
  if (previous === undefined || plist === undefined) {
    try {
      rmSync(path, { force: true });
      // Used: the next install starts from "no agent", which is now true.
      if (previous !== undefined && unloaded) rmSync(join(dirname(previous.appDir), NO_PREVIOUS_FILENAME), { force: true });
      lines.push(`studio service: ${unloaded ? `${SERVICE_LABEL} booted out and ` : ""}${path} removed; the install copy and ${dataDir} are kept`);
    } catch (err) {
      lines.push(`studio service: cannot remove ${path}: ${firstLine(err)}`);
    }
    if (unloaded) lines.push(NONE_RUNNING);
    return { lines, loaded: false };
  }
  try {
    restorePreviousFiles(r, { ...previous, plist });
  } catch (err) {
    lines.push(`studio service: restoring the previous agent failed: ${firstLine(err)}`);
    if (unloaded) lines.push(NONE_RUNNING);
    return { lines, loaded: false };
  }
  const restored = `${path}${previous.keptCopy === undefined ? "" : ` and its install copy ${previous.appDir}`}`;
  if (!unloaded) {
    lines.push(`studio service: restored the previous agent's files (${restored}), but the new agent may still be loaded`);
    return { lines, loaded: false };
  }
  let database: string | undefined;
  try {
    waitUntilBootedOut(r);
    database = restoreStore(dataDir, dirname(previous.appDir));
  } catch (err) {
    lines.push(`studio service: restored the previous agent's files (${restored}), but not its database: ${firstLine(err)}`, NONE_RUNNING);
    return { lines, loaded: false };
  }
  if (database !== undefined) lines.push(`studio service: ${database}`);
  if (!previous.loaded) {
    lines.push(`studio service: restored the previous ${restored} (it was not loaded before this install, so it is not loaded now)`, NONE_RUNNING);
    return { lines, loaded: false };
  }
  try {
    bootstrap(r, path);
  } catch (err) {
    lines.push(`studio service: restored the previous agent (${restored}), but loading it failed: ${firstLine(err)}`, NONE_RUNNING);
    return { lines, loaded: false };
  }
  lines.push(`studio service: restored the previous agent: ${restored}, loaded again`);
  return { lines, loaded: true };
}

/**
 * The start check after `installService` (H07): probe every `pollMs` until the new kernel answers `GET /status`
 * (`probeOnce`). It waits `timeoutMs` (15 s) while launchd reports no live process for the job, and up to
 * `liveTimeoutMs` (120 s) while it does (slow start): a live process is a kernel still starting, which a loaded machine
 * slows. A missing or unreadable `api.json`, a pid other than the job's, no API token yet (a first install's kernel
 * creates it), a refused connection or a non-200 answer all mean "not up yet". The deadline is checked between
 * probes; one probe's Keychain read (`security`, at most 10 s, `keychain.ts`) can't be cut short, so a hung read can
 * run past it once.
 *
 * Passing ⇒ `{ok: true, pid, version}` (from `/status`). Failing ⇒ the failure output: the last probe's reason,
 * `launchctl print`'s `last exit code`, the `kernel.err.log` lines written past `errLogOffset` (log window; or that none
 * were) and a Keychain-prompt hint when they show a Keychain failure. Then the new agent is booted out and the
 * previous one restored (upgrade rollback: its plist and its kept install copy, loaded again when it was loaded, then checked
 * the same way), and the output ends by saying which kernel runs now. With no previous agent the plist is removed
 * (the install copy and the data dir are kept), so launchd can't restart a broken kernel in a loop or at the next
 * login.
 */
export async function verifyServiceStart(
  options: StartCheckOptions,
  probe: StartCheckProbe,
  deps: ServiceDeps = {},
): Promise<StartCheckResult> {
  const r = resolveDeps(deps);
  const first = await waitForAnswer(r, options.dataDir, probe, options);
  if (first.up) return { ok: true, pid: first.pid, version: first.version };
  const lines = diagnose(r, options.dataDir, first.text, options.errLogOffset ?? 0);
  const rollback = rollBack(r, options.dataDir, options.previous);
  lines.push(...rollback.lines);
  if (!rollback.loaded) return { ok: false, lines };
  const again = await waitForAnswer(r, options.dataDir, probe, options);
  if (!again.up) {
    lines.push(`studio service: the restored previous kernel ${again.text.replace(/ \(last: /, " either (last: ")}; no Studio kernel is answering now`);
    return { ok: false, lines };
  }
  lines.push(`studio service: the previous kernel is running: kernel ${again.version} (pid ${again.pid}); the new one was not installed`);
  return { ok: false, lines, running: { pid: again.pid, version: again.version } };
}

/**
 * Boot the agent out when `launchctl print` says it is loaded (exit status 0
 * or 36, in progress), then remove `plistPath(homeDir)` if it exists, then
 * `<dataDir>/app/` (the install copies). The data dir's logs, store and
 * everything else stay. Idempotent: nothing loaded, no plist and no app dir
 * is a success. A failing bootout throws and removes nothing.
 */
export function uninstallService(options: Pick<ServiceOptions, "dataDir" | "env"> = {}, deps: ServiceDeps = {}): UninstallResult {
  const r = resolveDeps(deps);
  const env = options.env ?? process.env;
  const dataDir = resolve(absolute("dataDir", options.dataDir ?? resolveDataDir(env, r.homeDir)));
  const path = plistPath(r.homeDir);
  if (isLoaded(r)) bootout(r);
  rmSync(path, { force: true });
  const appRoot = join(dataDir, APP_DIRNAME);
  rmSync(appRoot, { recursive: true, force: true });
  return { label: SERVICE_LABEL, plistPath: path, appRoot };
}
