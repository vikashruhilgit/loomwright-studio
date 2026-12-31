// The Loomwright cockpit's readiness check (lc-2, D53, AC11-AC12): is a saved workspace ready for the cockpit, and
// if not, what fixes it. Started without blocking when the owner saves a workspace (`POST /workspaces`, 18c), on
// demand (`POST /loomwright/workspaces/:id/readiness`), and again after any of its fixes ends.
//
// Each check reads `ok | missing | partial | unknown` (`READINESS_STATES`) with one line of evidence and its fix: a
// cockpit action (with args) or a plain manual step. The checks, in order:
// - `install`: a Loomwright install resolves for this cwd (`resolveLoomwrightInstall` with the workspace as project).
// - `not_protected`: the cwd is not in a macOS-protected folder (D31, `isProtectedPath`).
// - `github_remote`: the checkout has a GitHub remote and `gh repo view <repo>` can read it.
// - `base_branch`: `.supervisor/config.json` pins `base_branch` (the key `setup-base-branch.sh` writes).
// - `required_checks`: the default branch has required checks, read from the repo policy's detection exactly as
//   `required-checks.ts` reads them (`detectedChecks`).
// - `setup:<module>`: each setup module. A contract that declares `setup` is read from its status report's cached
//   body; otherwise the pinned per-version status scripts (`PINNED_SETUP_STATUS`, 18.3.0's `setup-*.sh status`).
// - `reports_first_run`: the install's reports have run once: the check starts each that never ran and waits for it
//   (and for one running now, which it joins), then reads each one's row.
//
// A check that cannot run reads `unknown`, never `ok`: every check runs in its own try/catch, a subprocess that
// can't start is `unknown`, and nothing runs a subprocess while the kill switch is engaged. Nothing in the checkout
// changes: every check reads only, the setup scripts run are their read-only `status` / `check` subcommands (the
// lc-2 host-mode probe recorded `git status --porcelain` unchanged for each, `docs/evidence/lc-2-cockpit-engine.md`),
// under the contract's host switch, and `setup-providers.sh check` is never run (its smoke starts each provider's CLI
// headless, which can spend tokens).
//
// Results live in memory per store (`readinessOf`), keyed by workspace id and path, so a reused id never inherits
// one; a kernel restart forgets them until the next run (the checks read only, so a re-run rebuilds the same answer).
//
// Mechanism only (invariant 1): readiness reports what it reads and proposes fixes; it never applies one. Every
// script line it reads is untrusted data (invariant 3): clipped to one line, never run or followed. Value imports are
// CLI-safe leaves (`node:*`, the Loomwright adapter, `../automate/checkout.js`, `../protected-paths.js`, the kill
// switch reader): never the Agent SDK, the session manager or `kernel.ts`.
import { readRunText } from "../fence/read-plain.js";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { stripCredentialEnv } from "../auth/credential-env.js";
import type { BaseEnv } from "../auth/types.js";
import { readWorkspaceRepos } from "../automate/checkout.js";
import type { WorkspaceRepos } from "../automate/checkout.js";
import type { LoomwrightInstallSettings } from "../loop/types.js";
import { isInsideResolved, isProtectedPath, protectsFolders } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { execWork } from "../sessions/work-user.js";
import { resolveLoomwrightInstall } from "./active-install.js";
import { resolveInstallCockpit } from "./pin-adoption.js";
import type { ResolvedCockpitContract } from "./cockpit-contract.js";
import type { LoomwrightHostSwitch } from "./contract.js";
import {
  HOST_MODE_UNSAFE_REPORTS,
  LOOMWRIGHT_REPORTS_STATE_DIR,
  clipReportReason,
  isHostModeUnsafe,
  isReportRunning,
  readCachedReportBody,
  readReportResults,
  reportEnv,
  runReportScript,
} from "./reports.js";
import type { RefreshAnswer, ReportInstall, ReportRunner, ReportWorkspace } from "./reports.js";
import { LOOMWRIGHT_CONFIG, detectedChecks } from "./required-checks.js";

// ---- Closed sets ------------------------------------------------------------------------------------------------

/** A check's state: `ok`, `missing` (not set up), `partial` (set up in part) or `unknown` (the check could not run). */
export const READINESS_STATES = Object.freeze(["ok", "missing", "partial", "unknown"] as const);
export type ReadinessState = (typeof READINESS_STATES)[number];

/** The fixed checks, in order; each setup module adds `setup:<module>` between `required_checks` and `reports_first_run`. */
export const READINESS_CHECKS = Object.freeze(["install", "not_protected", "github_remote", "base_branch", "required_checks", "reports_first_run"] as const);

/** How long `gh repo view` may take. */
export const READINESS_GH_TIMEOUT_MS = 30_000;
/** How long one setup status script may take. */
export const READINESS_SETUP_TIMEOUT_MS = 120_000;
/** The most a setup status script may print. */
const SETUP_MAX_BYTES = 256 * 1024;

// ---- Shapes -----------------------------------------------------------------------------------------------------

/**
 * What fixes a check: a cockpit action the owner can start (in its mode); a place in Studio that does it (`studio`:
 * the repo's policy on Integrations, or the cockpit's own report refresh), which the page shows as a button; or a plain
 * step only the owner can take, whose words say why Studio can't take it.
 */
export type ReadinessFix =
  | { readonly kind: "action"; readonly action: string; readonly args: readonly string[]; readonly step: string }
  | { readonly kind: "studio"; readonly place: "repo_policy" | "refresh_reports"; readonly step: string }
  | { readonly kind: "manual"; readonly step: string };

/** One check's answer. */
export interface ReadinessCheck {
  /** `install`, `not_protected`, `github_remote`, `base_branch`, `required_checks`, `setup:<module>` or `reports_first_run`. */
  readonly id: string;
  readonly state: ReadinessState;
  /** One line (script text inside it is untrusted, clipped). */
  readonly evidence: string;
  /** `null` when `ok`. */
  readonly fix: ReadinessFix | null;
}

/** One readiness run of a workspace. */
export interface ReadinessResult {
  readonly workspace_id: number;
  readonly path: string;
  readonly started_at: string;
  readonly finished_at: string;
  readonly checks: readonly ReadinessCheck[];
}

/** Runs `gh <args>` in `cwd`; resolves stdout, rejects as `execFile` does (a numeric `code` for a non-zero exit). */
export type GhRunner = (args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<string>;

/** The real `gh`. */
export const runGh: GhRunner = (args, cwd, env, timeoutMs) =>
  new Promise((done, fail) => {
    execWork("gh", [...args], { cwd, env, encoding: "utf8", timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) =>
      err === null ? done(stdout) : fail(Object.assign(err, { stderr })),
    );
  });

/** What a readiness run reads from outside; every field but `store` and `now` has a default. */
export interface ReadinessDeps {
  readonly store: Store;
  readonly now: () => Date;
  /** The kernel's Loomwright install settings. */
  readonly loomwright?: LoomwrightInstallSettings;
  /** The home dir the D31 folders are under; default `os.homedir()`. */
  readonly homeDir?: () => string;
  /** The install for a workspace; default `resolveLoomwrightInstall` with the workspace as `projectPath`. Throws when none resolves. */
  readonly resolveInstall?: (workspacePath: string) => ReportInstall;
  /** Default `readWorkspaceRepos`. */
  readonly readRepos?: (workspace: string) => WorkspaceRepos;
  /** Default `runGh`. */
  readonly gh?: GhRunner;
  /** Runs a setup status script; default `runReportScript`. */
  readonly runScript?: ReportRunner;
  /** Default `process.env` (credentials stripped for every subprocess). */
  readonly baseEnv?: BaseEnv;
  /** The reports engine's refresh (`refreshReports`), for the reports' first run; absent: the check reads the stored rows only. */
  readonly refresh?: (workspace: ReportWorkspace, names: readonly string[]) => RefreshAnswer;
  /** Default `isKillSwitchEngaged(store)`. */
  readonly killSwitchEngaged?: () => boolean;
  /** Default `HOST_MODE_UNSAFE_REPORTS`. */
  readonly unsafeReports?: Readonly<Record<string, readonly string[]>>;
  /**
   * Setup modules adopted by the owner's catch-up, for a version with no exact setup pin. Absent, or an empty
   * list: the check reads that Studio pins none for this version.
   */
  readonly adoptedSetup?: (pluginVersion: string, installPath: string) => readonly PinnedSetupStatus[] | undefined;
}

// ---- The pinned setup status scripts ----------------------------------------------------------------------------

/** One setup module's status script, as pinned for an exact Loomwright version (none: never run). */
export interface PinnedSetupStatus {
  readonly module: string;
  /** Install-relative; `null`: the module is never run (`skip` says why). */
  readonly script: string | null;
  readonly args: readonly string[];
  readonly skip: string | null;
  /** The module's state from the script's stdout (untrusted). */
  readonly judge: (stdout: string) => { readonly state: ReadinessState; readonly evidence: string };
}

/** The first line of `text` that starts with `prefix`, without it, or `undefined`. */
function lineAfter(text: string, prefix: string): string | undefined {
  const found = text.split("\n").find((l) => l.startsWith(prefix));
  return found === undefined ? undefined : found.slice(prefix.length).trim();
}

/** A `<Name> readiness: <verdict>` line as a state: `configured` ok, `not configured` missing, `unknown…` unknown, anything else partial. */
function verdictJudge(prefix: string): PinnedSetupStatus["judge"] {
  return (stdout) => {
    const verdict = lineAfter(stdout, prefix);
    if (verdict === undefined) return { state: "unknown", evidence: `no "${prefix}" line in its output` };
    const evidence = `${prefix} ${verdict}`;
    if (verdict === "configured") return { state: "ok", evidence };
    if (verdict === "not configured") return { state: "missing", evidence };
    if (verdict.startsWith("unknown")) return { state: "unknown", evidence };
    return { state: "partial", evidence };
  };
}

/** A `config .<key>: <cell>` line as a state: `absent…` missing, `NOT A …` partial, any other value ok. */
function configCellJudge(key: string): PinnedSetupStatus["judge"] {
  return (stdout) => {
    const cell = lineAfter(stdout, `config .${key}:`);
    if (cell === undefined) return { state: "unknown", evidence: `no "config .${key}:" line in its output` };
    const evidence = `config .${key}: ${cell}`;
    if (cell.startsWith("absent")) return { state: "missing", evidence };
    if (cell.startsWith("NOT A")) return { state: "partial", evidence };
    return { state: "ok", evidence };
  };
}

/**
 * The setup status scripts by exact Loomwright version, for an install whose contract declares no `setup` (18.3.0
 * has no single setup status). Read from each script's header in the install; each was run by the lc-2 host-mode
 * probe with and without the host switch, and left `git status --porcelain` (and `--ignored`) unchanged.
 */
const SETUP_STATUS_18_3_0 = Object.freeze<PinnedSetupStatus[]>([
  // setup-base-branch.sh:17 "status  read-only for the config"; prints `config .base_branch: <cell>`.
  { module: "base-branch", script: "scripts/setup-base-branch.sh", args: ["status"], skip: null, judge: configCellJudge("base_branch") },
  // setup-memory.sh `check` (report.sh:324): `Memory readiness: configured | not configured | partial … | gated … | unknown …`.
  { module: "memory", script: "scripts/setup-memory.sh", args: ["check"], skip: null, judge: verdictJudge("Memory readiness:") },
  // setup-routing.sh:35 "status  Read-only"; prints `config .routing: <cell>` (absent: every seat uses Claude).
  { module: "providers-routing", script: "scripts/setup-routing.sh", args: ["status"], skip: null, judge: configCellJudge("routing") },
  // setup-statusline.sh:49 "check  read-only ... Writes nothing"; `Statusline readiness: configured | not configured | foreign … | unknown …`.
  { module: "statusline", script: "scripts/setup-statusline.sh", args: ["check"], skip: null, judge: verdictJudge("Statusline readiness:") },
  // setup-providers.sh `check` runs each provider CLI's headless smoke: it can spend tokens, so readiness never runs it.
  {
    module: "providers",
    script: null,
    args: [],
    skip: "not run: setup-providers.sh check starts each provider's CLI headless to test it, which can spend tokens",
    judge: () => ({ state: "unknown" as const, evidence: "not run" }),
  },
]);

export const PINNED_SETUP_STATUS: Readonly<Record<string, readonly PinnedSetupStatus[]>> = Object.freeze({
  "18.3.0": SETUP_STATUS_18_3_0,
  // 18.7.1: every setup-*.sh above is byte-identical to 18.3.0's (`docs/evidence/pin-loomwright-18.7.1.md`).
  "18.7.1": SETUP_STATUS_18_3_0,
  // 18.11.0: setup-base-branch.sh and setup-statusline.sh and what they run are byte-identical; setup-routing.sh's
  // change is on `apply` only, and setup-memory.sh's is in scripts `check` does not run. Each `status`/`check` above
  // printed the same lines as on 18.7.1 (`docs/evidence/pin-loomwright-18.11.0.md`).
  "18.11.0": SETUP_STATUS_18_3_0,
  // 18.11.4: the four setup scripts and everything they run are byte-identical to 18.11.0 (closure digests), and each
  // `status`/`check` printed the same lines, bar the install path in setup-statusline's (`docs/evidence/pin-loomwright-18.11.4.md`).
  "18.11.4": SETUP_STATUS_18_3_0,
});

// ---- The checks -------------------------------------------------------------------------------------------------

const manual = (step: string): ReadinessFix => ({ kind: "manual", step });

/** The cockpit's `setup` command as a fix for `module`, when the install lists it; else a plain step. */
function setupFix(cockpit: ResolvedCockpitContract | null, module: string, needsOwner: boolean): ReadinessFix {
  const step = `Run Loomwright's setup for ${module} in this project`;
  if (needsOwner || cockpit === null || !cockpit.commands.some((c) => c.name === "setup")) return manual(`${step} yourself (/loomwright:setup ${module}): ${needsOwner ? "it asks for your input, which only you give" : "this Loomwright lists no setup command Studio can start"}.`);
  return { kind: "action", action: "setup", args: [module], step: `${step}.` };
}

const check = (id: string, state: ReadinessState, evidence: string, fix: ReadinessFix | null): ReadinessCheck => ({
  id,
  state,
  evidence: clipReportReason(evidence),
  fix: state === "ok" ? null : fix,
});

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A check that threw reads `unknown`, never `ok`. */
async function guarded(id: string, fix: ReadinessFix | null, run: () => ReadinessCheck | Promise<ReadinessCheck>): Promise<ReadinessCheck> {
  try {
    return await run();
  } catch (err) {
    return check(id, "unknown", `the check could not run: ${messageOf(err)}`, fix);
  }
}

interface Ctx {
  readonly deps: ReadinessDeps;
  readonly workspace: ReportWorkspace;
  readonly install: ReportInstall | null;
  readonly installError: string | null;
  readonly cockpit: ResolvedCockpitContract | null;
  readonly killSwitch: boolean;
  readonly env: NodeJS.ProcessEnv;
}

const KILL_SWITCH = "not run: the kill switch is engaged, so readiness starts no process";

function installCheck(ctx: Ctx): ReadinessCheck {
  const fix = manual("Install Loomwright for this project (or for your user) in Claude Code, then run the readiness check again. Studio updates an installed Loomwright but never installs a plugin: which plugins a project runs is yours to choose.");
  if (ctx.install === null) return check("install", "missing", `no Loomwright install resolves for this folder: ${ctx.installError ?? "unknown"}`, fix);
  return check("install", "ok", `Loomwright ${ctx.install.contract.plugin_version} at ${ctx.install.installPath}`, fix);
}

function protectedCheck(ctx: Ctx): ReadinessCheck {
  if (!protectsFolders()) return check("not_protected", "ok", `${ctx.workspace.path} can be used: no folder is closed to Studio on this computer`, manual("Nothing to do."));
  const home = (ctx.deps.homeDir ?? homedir)();
  const fix = manual("Move or clone the project outside Documents, Desktop, Downloads and iCloud Drive, then save that folder instead. Studio never moves your files.");
  return isProtectedPath(ctx.workspace.path, home)
    ? check("not_protected", "missing", `${ctx.workspace.path} is in a folder macOS protects from background apps (D31)`, fix)
    : check("not_protected", "ok", `${ctx.workspace.path} is outside the folders macOS protects`, fix);
}

/** The checkout's first GitHub remote, or why there is none (`missing` / `unknown`). */
function repoOf(ctx: Ctx): { readonly repo: string } | { readonly state: "missing" | "unknown"; readonly why: string } {
  const read = (ctx.deps.readRepos ?? readWorkspaceRepos)(ctx.workspace.path);
  if (read.kind === "unreadable") return { state: "unknown", why: `the checkout can't be read: ${read.detail}` };
  if (read.kind === "not_checkout") return { state: "missing", why: `it is not a git checkout: ${read.detail}` };
  const repo = read.repos[0];
  return repo === undefined ? { state: "missing", why: "the checkout has no GitHub remote" } : { repo };
}

async function remoteCheck(ctx: Ctx): Promise<ReadinessCheck> {
  const fixRemote = manual("Add the project's GitHub repository as a remote (git remote add origin <url>). Studio never changes a checkout's git config: which repository it pushes to is yours.");
  const found = repoOf(ctx);
  if (!("repo" in found)) return check("github_remote", found.state, found.why, fixRemote);
  const fixGh = manual(`Sign gh in to GitHub with an account that can read ${found.repo} (check it with gh auth status), then run the readiness check again. Signing in takes your GitHub credentials, which Studio never handles.`);
  if (ctx.killSwitch) return check("github_remote", "unknown", `remote ${found.repo}; ${KILL_SWITCH}`, fixGh);
  try {
    await (ctx.deps.gh ?? runGh)(["repo", "view", found.repo, "--json", "name"], ctx.workspace.path, ctx.env, READINESS_GH_TIMEOUT_MS);
    return check("github_remote", "ok", `remote ${found.repo}; gh can read it`, fixGh);
  } catch (err) {
    const e = (typeof err === "object" && err !== null ? err : {}) as { code?: unknown; killed?: unknown; stderr?: unknown };
    // gh ran and refused (a non-zero exit): the remote exists, gh can't read it. Anything else: the check could not run.
    if (typeof e.code === "number" && e.killed !== true) {
      const line = typeof e.stderr === "string" ? (e.stderr.split("\n").find((l) => l.trim() !== "") ?? "") : "";
      return check("github_remote", "partial", `remote ${found.repo}; gh can't read it (exit ${e.code}${line === "" ? "" : `: ${line}`})`, fixGh);
    }
    return check("github_remote", "unknown", `remote ${found.repo}; gh could not run: ${messageOf(err)}`, fixGh);
  }
}

function baseBranchCheck(ctx: Ctx): ReadinessCheck {
  const fix = setupFix(ctx.cockpit, "base-branch", false);
  const path = join(ctx.workspace.path, LOOMWRIGHT_CONFIG);
  let text: string;
  try {
    text = readRunText(path);
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return check("base_branch", "missing", `no ${LOOMWRIGHT_CONFIG}, so no base branch is pinned`, fix);
    return check("base_branch", "unknown", `${LOOMWRIGHT_CONFIG} can't be read (${typeof code === "string" ? code : "error"})`, fix);
  }
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    return check("base_branch", "unknown", `${LOOMWRIGHT_CONFIG} is not JSON`, fix);
  }
  if (typeof config !== "object" || config === null || Array.isArray(config)) return check("base_branch", "unknown", `${LOOMWRIGHT_CONFIG} is not a JSON object`, fix);
  if (!Object.hasOwn(config, "base_branch")) return check("base_branch", "missing", `${LOOMWRIGHT_CONFIG} pins no base_branch`, fix);
  const branch = (config as Record<string, unknown>).base_branch;
  if (typeof branch !== "string" || branch.trim() === "") return check("base_branch", "partial", `${LOOMWRIGHT_CONFIG} has a base_branch that is not a branch name`, fix);
  return check("base_branch", "ok", `base branch ${branch} is pinned`, fix);
}

function requiredChecksCheck(ctx: Ctx): ReadinessCheck {
  const found = repoOf(ctx);
  const detect: ReadinessFix = { kind: "studio", place: "repo_policy", step: "Detect the repo's policy on Integrations, so Studio reads the default branch's protection." };
  if (!("repo" in found)) return check("required_checks", "unknown", `no GitHub repo to read: ${found.why}`, detect);
  const require = manual(`Add required status checks to ${found.repo}'s default branch protection on GitHub (a GitHub setting only you change), then detect the repo's policy in Studio again.`);
  const detected = detectedChecks(ctx.deps.store, found.repo);
  if ("checks" in detected) return check("required_checks", "ok", `${found.repo}'s default branch requires ${detected.checks.join(", ")}`, require);
  if (!detected.definite) {
    return check("required_checks", "unknown", detected.reason === "no_detection" ? `Studio has not detected ${found.repo}'s policy` : `${found.repo}'s branch protection could not be read`, detect);
  }
  return check(
    "required_checks",
    "missing",
    detected.reason === "not_protected" ? `${found.repo}'s default branch is not protected` : `${found.repo}'s default branch is protected but requires no checks`,
    require,
  );
}

/** One module's state in a contract setup report's body: `modules` as `[{name, state}]` or `{<name>: state | {state}}`. */
function moduleStateIn(body: unknown, module: string): ReadinessState | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const modules = (body as { modules?: unknown }).modules;
  const word = (v: unknown): ReadinessState | undefined => (typeof v === "string" && (READINESS_STATES as readonly string[]).includes(v) ? (v as ReadinessState) : undefined);
  const ofEntry = (v: unknown): ReadinessState | undefined =>
    word(v) ?? (typeof v === "object" && v !== null ? (word((v as { state?: unknown }).state) ?? word((v as { status?: unknown }).status)) : undefined);
  if (Array.isArray(modules)) {
    const entry = modules.find((m) => typeof m === "object" && m !== null && (m as { name?: unknown }).name === module);
    return entry === undefined ? undefined : ofEntry(entry);
  }
  if (typeof modules === "object" && modules !== null && Object.hasOwn(modules, module)) return ofEntry((modules as Record<string, unknown>)[module]);
  return undefined;
}

/** The setup modules: the contract's (from its status report's cached body), else the pinned status scripts. */
async function setupChecks(ctx: Ctx): Promise<ReadinessCheck[]> {
  if (ctx.install === null || ctx.cockpit === null) return [check("setup", "unknown", "no Loomwright install resolves, so its setup can't be read", null)];
  const { cockpit, install } = ctx;
  if (cockpit.setup !== null) {
    const setup = cockpit.setup;
    const row = setup.report === null ? undefined : readReportResults(ctx.deps.store, ctx.workspace.id).find((r) => r.report === setup.report);
    const cached = row === undefined ? undefined : readCachedReportBody(ctx.deps.store.dataDir, row);
    return setup.modules.map((m) => {
      const fix = m.fix === null ? manual(`Set up Loomwright's ${m.name} module yourself: this Loomwright names no setup step Studio can start for it.`) : m.input_is_secret || m.needs_owner_input ? manual(`Run Loomwright's ${m.fix} yourself: it needs your input.`) : { kind: "action" as const, action: m.fix, args: [], step: `Run Loomwright's ${m.fix}.` };
      if (setup.report === null) return check(`setup:${m.name}`, "unknown", "the contract names no setup status report", fix);
      if (cached === undefined) return check(`setup:${m.name}`, "unknown", `the setup report ${setup.report} has no good result yet`, fix);
      const state = moduleStateIn(cached.body, m.name);
      return state === undefined ? check(`setup:${m.name}`, "unknown", `the setup report does not state ${m.name} as ok, missing, partial or unknown`, fix) : check(`setup:${m.name}`, state, `the setup report reads ${state}`, fix);
    });
  }
  const exact = Object.hasOwn(PINNED_SETUP_STATUS, cockpit.plugin_version) ? PINNED_SETUP_STATUS[cockpit.plugin_version] : undefined;
  const adopted = exact === undefined ? ctx.deps.adoptedSetup?.(cockpit.plugin_version, install.installPath) : undefined;
  const pinned = exact ?? (adopted !== undefined && adopted.length > 0 ? adopted : undefined);
  if (pinned === undefined) return [check("setup", "unknown", `Loomwright ${cockpit.plugin_version} declares no setup and Studio pins none for it`, null)];
  const hostSwitch = install.contract.host_switch;
  const out: ReadinessCheck[] = [];
  for (const s of pinned) {
    const id = `setup:${s.module}`;
    const fix = setupFix(cockpit, s.module, false);
    out.push(
      await guarded(id, fix, async () => {
        if (s.script === null) return check(id, "unknown", s.skip ?? "not run", fix);
        if (ctx.killSwitch) return check(id, "unknown", KILL_SWITCH, fix);
        if (hostSwitch === null) return check(id, "unknown", `not run: Loomwright ${cockpit.plugin_version} has no host switch`, fix);
        const script = resolve(install.installPath, s.script);
        if (!isInsideResolved(script, install.installPath)) return check(id, "unknown", "not run: the script is outside the install", fix);
        const stdout = await runSetupScript(ctx, hostSwitch, script, s.args);
        if (typeof stdout !== "string") return check(id, "unknown", `the status script failed: ${stdout.why}`, fix);
        const judged = s.judge(stdout);
        return check(id, judged.state, judged.evidence, fix);
      }),
    );
  }
  return out;
}

async function runSetupScript(ctx: Ctx, hostSwitch: LoomwrightHostSwitch, script: string, args: readonly string[]): Promise<string | { readonly why: string }> {
  const stateDir = join(ctx.deps.store.dataDir, LOOMWRIGHT_REPORTS_STATE_DIR, String(ctx.workspace.id));
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  try {
    return await (ctx.deps.runScript ?? runReportScript)(script, args, ctx.workspace.path, {
      env: reportEnv(ctx.deps.baseEnv ?? process.env, hostSwitch, stateDir),
      timeoutMs: READINESS_SETUP_TIMEOUT_MS,
      maxBytes: SETUP_MAX_BYTES,
    });
  } catch (err) {
    const e = (typeof err === "object" && err !== null ? err : {}) as { code?: unknown; killed?: unknown };
    return { why: e.killed === true ? "timed out" : typeof e.code === "number" ? `exit ${e.code}` : messageOf(err) };
  }
}

async function firstRunCheck(ctx: Ctx): Promise<ReadinessCheck> {
  const fix: ReadinessFix = { kind: "studio", place: "refresh_reports", step: "Refresh this workspace's reports; a report that fails says why on its row." };
  if (ctx.cockpit === null) return check("reports_first_run", "unknown", "no Loomwright install resolves, so its reports can't run", fix);
  const cockpit = ctx.cockpit;
  const unsafe = ctx.deps.unsafeReports ?? HOST_MODE_UNSAFE_REPORTS;
  const runnable = cockpit.reports.filter((r) => !isHostModeUnsafe(r, cockpit.plugin_version, unsafe)).map((r) => r.name);
  if (runnable.length === 0) return check("reports_first_run", "unknown", `Loomwright ${cockpit.plugin_version} declares no report Studio runs`, fix);
  const ran = (): Map<string, { status: string; reason: string | null }> => new Map(readReportResults(ctx.deps.store, ctx.workspace.id).filter((r) => runnable.includes(r.report)).map((r) => [r.report, r]));
  // A report with no row has never run; one running now (in this kernel) has not finished its run. The check waits
  // for both: it starts the first and joins the second (`refreshReports` never starts a running report twice).
  const pending = (): string[] => {
    const rows = ran();
    return runnable.filter((n) => !rows.has(n) || isReportRunning(ctx.deps.store, ctx.workspace.id, n));
  };
  const waitFor = pending();
  if (waitFor.length > 0) {
    if (ctx.killSwitch) return check("reports_first_run", "unknown", `${waitFor.join(", ")} not run yet; ${KILL_SWITCH}`, fix);
    if (ctx.deps.refresh !== undefined) {
      const answer = ctx.deps.refresh(ctx.workspace, waitFor);
      if (!answer.ok) return check("reports_first_run", "unknown", `the first refresh did not start: ${answer.message}`, fix);
      await answer.done;
    }
  }
  const rows = ran();
  if (rows.size === 0) return check("reports_first_run", "missing", "no report has run in this workspace yet", fix);
  const good = runnable.filter((n) => rows.get(n)?.status === "ok");
  if (good.length === runnable.length) return check("reports_first_run", "ok", `all ${runnable.length} reports ran: ${good.join(", ")}`, fix);
  const bad = runnable.filter((n) => rows.get(n)?.status !== "ok").map((n) => {
    const row = rows.get(n);
    return row === undefined ? `${n} has not run` : `${n} ${row.status}${row.reason === null ? "" : ` (${row.reason})`}`;
  });
  return check("reports_first_run", good.length === 0 ? "missing" : "partial", `${good.length} of ${runnable.length} reports ran ok; ${bad.join("; ")}`, fix);
}

/**
 * Every readiness check of `workspace`, in order (see the file header). Never throws: a check that throws reads
 * `unknown`. Writes nothing in the checkout; may start the reports' first refresh (`deps.refresh`) and waits for it.
 */
export async function runReadiness(deps: ReadinessDeps, workspace: ReportWorkspace): Promise<ReadinessResult> {
  const startedAt = deps.now().toISOString();
  let install: ReportInstall | null = null;
  let installError: string | null = null;
  try {
    install = (deps.resolveInstall ?? ((p: string) => resolveLoomwrightInstall({ ...deps.loomwright, projectPath: p })))(workspace.path);
  } catch (err) {
    installError = messageOf(err);
  }
  let cockpit: ResolvedCockpitContract | null = null;
  try {
    cockpit = install === null ? null : resolveInstallCockpit(install.contract, install.installPath, deps.store.dataDir);
  } catch {
    cockpit = null;
  }
  let killSwitch = true;
  try {
    killSwitch = (deps.killSwitchEngaged ?? (() => isKillSwitchEngaged(deps.store)))();
  } catch {
    // Unreadable: treated as engaged, so nothing starts.
  }
  const ctx: Ctx = { deps, workspace, install, installError, cockpit, killSwitch, env: stripCredentialEnv(deps.baseEnv ?? process.env) };
  const checks: ReadinessCheck[] = [
    await guarded("install", null, () => installCheck(ctx)),
    await guarded("not_protected", null, () => protectedCheck(ctx)),
    await guarded("github_remote", null, () => remoteCheck(ctx)),
    await guarded("base_branch", null, () => baseBranchCheck(ctx)),
    await guarded("required_checks", null, () => requiredChecksCheck(ctx)),
    ...(await setupChecks(ctx).catch((err: unknown) => [check("setup", "unknown", `the check could not run: ${messageOf(err)}`, null)])),
    await guarded("reports_first_run", null, () => firstRunCheck(ctx)),
  ];
  return { workspace_id: workspace.id, path: workspace.path, started_at: startedAt, finished_at: deps.now().toISOString(), checks };
}

// ---- Per-store state: the latest result, a run in flight, re-runs ----------------------------------------------

/** A workspace's readiness as the routes serve it: the latest finished result (null: none yet) and whether one runs now. */
export interface WorkspaceReadiness {
  readonly running: boolean;
  readonly result: ReadinessResult | null;
}

interface Entry {
  readonly path: string;
  result: ReadinessResult | null;
  running: Promise<ReadinessResult> | null;
  /** A start arrived while one ran: run once more when it ends (a fix ended mid-run). */
  again: boolean;
}

interface StoreState {
  deps: ReadinessDeps | undefined;
  readonly entries: Map<number, Entry>;
}

const STATE = new WeakMap<Store, StoreState>();

function stateOf(store: Store): StoreState {
  let s = STATE.get(store);
  if (s === undefined) {
    s = { deps: undefined, entries: new Map() };
    STATE.set(store, s);
  }
  return s;
}

/** The entry for `workspace` (a different path under the same id starts fresh: a reused id inherits nothing). */
function entryOf(state: StoreState, workspace: ReportWorkspace): Entry {
  const found = state.entries.get(workspace.id);
  if (found !== undefined && found.path === workspace.path) return found;
  const fresh: Entry = { path: workspace.path, result: null, running: null, again: false };
  state.entries.set(workspace.id, fresh);
  return fresh;
}

/** Register the readiness deps for `deps.store` (the kernel does, through `registerLoomwrightCockpit`); answers the unregister. */
export function registerReadiness(deps: ReadinessDeps): () => void {
  const state = stateOf(deps.store);
  state.deps = deps;
  return () => {
    if (state.deps === deps) state.deps = undefined;
  };
}

/**
 * Start `workspace`'s readiness run, or join the one running (it then runs once more when it ends). `undefined` when
 * no deps are registered for `store` (the `studio` CLI). The promise never rejects.
 */
export function startReadiness(store: Store, workspace: ReportWorkspace): { readonly joined: boolean; readonly done: Promise<ReadinessResult> } | undefined {
  const state = stateOf(store);
  const deps = state.deps;
  if (deps === undefined) return undefined;
  const entry = entryOf(state, workspace);
  if (entry.running !== null) {
    entry.again = true;
    return { joined: true, done: entry.running };
  }
  const run = (): Promise<ReadinessResult> => {
    const p = runReadiness(deps, workspace)
      .catch((err: unknown): ReadinessResult => {
        const at = new Date().toISOString();
        return { workspace_id: workspace.id, path: workspace.path, started_at: at, finished_at: at, checks: [check("readiness", "unknown", `the readiness run failed: ${messageOf(err)}`, null)] };
      })
      .then((result) => {
      if (state.entries.get(workspace.id) === entry) entry.result = result;
      if (entry.again && state.deps === deps && store.isOpen) {
        entry.again = false;
        entry.running = run();
      } else {
        entry.running = null;
      }
      return result;
    });
    return p;
  };
  entry.running = run();
  return { joined: false, done: entry.running };
}

/** Start `workspace`'s readiness in the background, never throwing and never awaited (the `POST /workspaces` kick-off). */
export function kickReadiness(store: Store, workspace: ReportWorkspace): void {
  try {
    startReadiness(store, workspace)?.done.catch(() => undefined);
  } catch {
    // The save answers whatever readiness does.
  }
}

/** `workspace`'s readiness now. */
export function readinessOf(store: Store, workspace: ReportWorkspace): WorkspaceReadiness {
  const found = STATE.get(store)?.entries.get(workspace.id);
  if (found === undefined || found.path !== workspace.path) return { running: false, result: null };
  return { running: found.running !== null, result: found.result };
}

/** Forget `workspaceId`'s readiness (the workspace was removed). */
export function dropReadiness(store: Store, workspaceId: number): void {
  STATE.get(store)?.entries.delete(workspaceId);
}

/** The action names `result` offers as fixes: a run of one of them ending re-runs readiness (AC12). */
export function readinessFixActions(result: ReadinessResult | null): ReadonlySet<string> {
  const out = new Set<string>();
  for (const c of result?.checks ?? []) if (c.fix?.kind === "action") out.add(c.fix.action);
  return out;
}
