// D143: what this Mac has, read presence-only. Nothing here reads, prints, logs or stores a secret's value:
//   - CLIs are found through the owner's login shell (`$SHELL -ilc`), because the kernel's launchd PATH holds only
//     the folders of the tools `service install` resolved (kernel/src/service/launchd.ts), so `~/.grok/bin` and its
//     like are invisible to the kernel's own PATH;
//   - an environment variable is reported set or not by `printenv NAME >/dev/null` inside that shell: the value goes to
//     /dev/null and never reaches this process;
//   - a CLI's version is the first version-like token of `<cli> --version`'s first line;
//   - a login is the CLI's own status check: `claude auth status` read for its `loggedIn` field only, `gh auth status`
//     by exit code only (never `gh auth token`);
//   - a credential file and an app are checked for existence only;
//   - an MCP config is parsed for its server NAMES only, never their commands, URLs or env.
// Every probe has a time limit and reads "unknown" when it runs past it: a slow shell never blocks the page.
// All async (`execFile`), never `execFileSync`: the kernel's event loop never waits on a probe.
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { DETECT_APPS, DETECT_CLIS, DETECT_ENV_NAMES, DETECT_FILES, DETECT_MCP_SOURCES } from "./catalog.js";
import type { DetectCli, DetectKind } from "./catalog.js";
import { computer } from "../host/current.js";

/** What one command gave: its exit code (null when it was killed or could not start) and the start of its stdout. */
export interface CommandResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly timedOut: boolean;
}

/** Runs one command without a shell between it and its arguments. The seam tests replace. */
export type CommandRunner = (file: string, args: readonly string[], options: { readonly timeoutMs: number; readonly env: NodeJS.ProcessEnv }) => Promise<CommandResult>;

/** The real runner: `execFile`, stdin closed, stderr dropped, stdout capped at 64 KiB. Never throws. */
export const execRunner: CommandRunner = (file, args, options) =>
  new Promise((resolve) => {
    try {
      const child = execFile(file, [...args], { env: options.env, timeout: options.timeoutMs, maxBuffer: 65_536, encoding: "utf8", windowsHide: true }, (err, stdout) => {
        const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: unknown; signal?: unknown }) | null;
        const timedOut = e?.killed === true && e.signal !== null && e.signal !== undefined;
        const code = e === null ? 0 : typeof e.code === "number" ? e.code : null;
        resolve({ code, stdout: typeof stdout === "string" ? stdout : "", timedOut });
      });
      child.stdin?.end();
    } catch {
      resolve({ code: null, stdout: "", timedOut: false });
    }
  });

/** A file system the probe reads: the seam tests replace. */
export interface DetectFs {
  readonly exists: (path: string) => boolean;
  /** The file's text, or undefined when it can't be read. */
  readonly readText: (path: string) => string | undefined;
}

export const realFs: DetectFs = {
  exists: (path) => {
    try {
      return existsSync(path);
    } catch {
      return false;
    }
  },
  readText: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
};

export interface MachineDeps {
  readonly run?: CommandRunner;
  readonly fs?: DetectFs;
  readonly home?: string;
  /** The owner's login shell; default `$SHELL`, else the account's shell, else `/bin/zsh`. */
  readonly shell?: string;
  /** The environment the probes start from; default `process.env`. Credentials are stripped before any CLI runs. */
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly now?: () => Date;
  readonly shellTimeoutMs?: number;
  readonly cliTimeoutMs?: number;
}

export type LoginState = "logged_in" | "not_logged_in" | "unknown";

export interface DetectedCli {
  readonly id: string;
  readonly name: string;
  readonly kind: DetectKind;
  readonly found: boolean;
  /** The folder the binary is in (decision 7 adds it to the service PATH); null when not found. */
  readonly dir: string | null;
  readonly version: string | null;
  /** Null when Studio runs no login check for this CLI (a routed provider's login is Loomwright's to report). */
  readonly login: LoginState | null;
}

export interface MachineReading {
  readonly checked_at: string;
  /** False when the login shell could not be read (timed out, failed): CLIs then read not found, env names unknown. */
  readonly shell_ok: boolean;
  readonly clis: readonly DetectedCli[];
  /** `set` is null when the shell could not be read. */
  readonly env: readonly { readonly name: string; readonly set: boolean | null }[];
  readonly files: readonly { readonly id: string; readonly name: string; readonly present: boolean }[];
  readonly mcp_servers: readonly { readonly source: string; readonly name: string; readonly found: boolean; readonly servers: readonly string[] }[];
  readonly apps: readonly { readonly id: string; readonly name: string; readonly present: boolean }[];
}

const BIN_MARK = "__LWS_BIN";
const ENV_MARK = "__LWS_ENV";

/** The one script the login shell runs. Built from constants only (`catalog.ts`); POSIX sh, so bash and zsh both run it. */
export function probeScript(): string {
  const bins = DETECT_CLIS.map((c) => c.id).join(" ");
  const envs = DETECT_ENV_NAMES.join(" ");
  return [
    `for b in ${bins}; do p=$(command -v "$b" 2>/dev/null); case "$p" in /*) printf '%s %s %s\\n' ${BIN_MARK} "$b" "$p";; esac; done`,
    `for v in ${envs}; do if printenv "$v" >/dev/null 2>&1; then printf '%s %s 1\\n' ${ENV_MARK} "$v"; else printf '%s %s 0\\n' ${ENV_MARK} "$v"; fi; done`,
  ].join("; ");
}

/** The probe's output, read for its own marked lines only: anything a shell's start-up files print is ignored. */
export function parseProbe(stdout: string): { readonly bins: ReadonlyMap<string, string>; readonly env: ReadonlyMap<string, boolean> } {
  const bins = new Map<string, string>();
  const env = new Map<string, boolean>();
  const known = new Set(DETECT_CLIS.map((c) => c.id));
  const names = new Set(DETECT_ENV_NAMES);
  for (const line of stdout.split("\n")) {
    const parts = line.trim().split(" ");
    if (parts[0] === BIN_MARK && parts.length >= 3) {
      const id = parts[1] ?? "";
      const path = parts.slice(2).join(" ");
      if (known.has(id) && path.startsWith("/") && !bins.has(id)) bins.set(id, path);
    } else if (parts[0] === ENV_MARK && parts.length === 3) {
      const name = parts[1] ?? "";
      if (names.has(name) && (parts[2] === "1" || parts[2] === "0")) env.set(name, parts[2] === "1");
    }
  }
  return { bins, env };
}

/**
 * The version a CLI's first line names: its first version-like token (`2.1.333`, `2026.11.22-e9042b2`, `v24.11.1`), so
 * a product name printed beside it never reaches the app (invariant 7: nothing may say "Claude Code"). A line with no
 * such token reads null: the app then shows "found" with no version.
 */
export function versionLine(stdout: string): string | null {
  const first = stdout.split("\n").find((l) => l.trim() !== "");
  if (first === undefined) return null;
  const clean = first.replace(/[^\x20-\x7e]/g, " ");
  const match = /\bv?\d+(?:\.\d+)+(?:[-+][0-9A-Za-z.]+)?/.exec(clean);
  return match === null ? null : match[0].slice(0, 40);
}

/** An MCP server name as shown: printable, at most 64 characters; anything else is dropped. */
const SERVER_NAME = /^[\x21-\x7e][\x20-\x7e]{0,63}$/;

/** The server names of one MCP config's `mcpServers` (and, for Claude Code, each project's), sorted, at most 50. */
export function mcpServerNames(text: string, projects: boolean): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const names = new Set<string>();
  const add = (block: unknown) => {
    if (typeof block !== "object" || block === null || Array.isArray(block)) return;
    for (const key of Object.keys(block)) if (SERVER_NAME.test(key)) names.add(key);
  };
  if (typeof parsed === "object" && parsed !== null) {
    const root = parsed as Record<string, unknown>;
    add(root.mcpServers);
    if (projects && typeof root.projects === "object" && root.projects !== null) {
      for (const project of Object.values(root.projects as Record<string, unknown>)) {
        if (typeof project === "object" && project !== null) add((project as Record<string, unknown>).mcpServers);
      }
    }
  }
  return [...names].sort().slice(0, 50);
}

/** Every credential and billing-routing variable is dropped before a CLI runs, so no probe can send one anywhere. */
export function probeEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "LANG"]) if (base[key] !== undefined) env[key] = base[key];
  return env;
}

function loginShell(deps: MachineDeps): string {
  if (deps.shell !== undefined) return deps.shell;
  const fromEnv = (deps.baseEnv ?? process.env).SHELL;
  if (typeof fromEnv === "string" && fromEnv.startsWith("/")) return fromEnv;
  try {
    const account = userInfo().shell;
    if (typeof account === "string" && account.startsWith("/")) return account;
  } catch {
    // no account shell: the default below
  }
  return process.platform === "darwin" ? "/bin/zsh" : "/bin/bash";
}

async function loginOf(cli: DetectCli, path: string, run: CommandRunner, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<LoginState | null> {
  if (cli.login === null) return null;
  if (cli.login === "gh-auth-status") {
    const r = await run(path, ["auth", "status"], { timeoutMs, env });
    return r.code === 0 ? "logged_in" : r.code === 1 ? "not_logged_in" : "unknown";
  }
  const r = await run(path, ["auth", "status"], { timeoutMs, env });
  try {
    const parsed = JSON.parse(r.stdout) as { loggedIn?: unknown };
    return parsed.loggedIn === true ? "logged_in" : parsed.loggedIn === false ? "not_logged_in" : "unknown";
  } catch {
    return "unknown";
  }
}

/** One reading of this computer (on Windows, of the Linux the kernel runs in). Total: every failure is an absent or unknown value, never a throw. */
export async function readMachine(deps: MachineDeps = {}): Promise<MachineReading> {
  const run = deps.run ?? execRunner;
  const fs = deps.fs ?? realFs;
  const home = deps.home ?? homedir();
  const now = deps.now ?? (() => new Date());
  const base = deps.baseEnv ?? process.env;
  const env = probeEnv(base);
  const cliTimeoutMs = deps.cliTimeoutMs ?? 20_000;

  const shellRun = await run(loginShell(deps), ["-ilc", probeScript()], { timeoutMs: deps.shellTimeoutMs ?? 20_000, env: { ...env, TERM: "dumb" } });
  const shellOk = shellRun.code === 0 && !shellRun.timedOut;
  const probe = parseProbe(shellRun.stdout);

  const clis = await Promise.all(
    DETECT_CLIS.map(async (cli): Promise<DetectedCli> => {
      // A failed or timed-out shell may still have printed some lines; none is trusted, as shell_ok says (review of #529).
      const path = shellOk ? probe.bins.get(cli.id) : undefined;
      if (path === undefined) return { id: cli.id, name: cli.name, kind: cli.kind, found: false, dir: null, version: null, login: cli.login === null ? null : "unknown" };
      const [version, login] = await Promise.all([run(path, cli.versionArgs, { timeoutMs: cliTimeoutMs, env }).then((r) => versionLine(r.stdout)), loginOf(cli, path, run, env, cliTimeoutMs)]);
      return { id: cli.id, name: cli.name, kind: cli.kind, found: true, dir: dirname(path), version, login };
    }),
  );

  const onMac = computer() === "mac";
  const mcp = DETECT_MCP_SOURCES.filter((source) => onMac || source.macOnly !== true).map((source) => {
    const text = fs.readText(join(home, source.path));
    return { source: source.id, name: source.name, found: text !== undefined, servers: text === undefined ? [] : mcpServerNames(text, source.projects) };
  });

  return {
    checked_at: now().toISOString(),
    shell_ok: shellOk,
    clis,
    env: DETECT_ENV_NAMES.map((name) => ({ name, set: shellOk ? (probe.env.get(name) ?? null) : null })),
    files: DETECT_FILES.map((f) => ({ id: f.id, name: f.name, present: fs.exists(join(home, f.path)) })),
    mcp_servers: mcp,
    apps: (onMac ? DETECT_APPS : []).map((a) => ({ id: a.id, name: a.name, present: fs.exists(join("/Applications", `${a.name}.app`)) })),
  };
}
