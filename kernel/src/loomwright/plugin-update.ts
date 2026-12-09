// D62: the owner's "Update Loomwright". One click on the Loomwright page runs, in order, Claude Code's own plugin
// commands for the user-scope install:
//
//   claude plugin marketplace update atelier
//   claude plugin update loomwright@atelier      (only when the marketplace's version differs from the installed one)
//
// and shows what each printed. Studio edits none of Loomwright's or Claude Code's files itself (invariant 4, D53): the
// two commands are Claude Code's, the arguments are the constants below (never text from a request, a charter or a
// report), and the binary is an absolute path resolved here and run with `execFile` (never a shell string).
//
// Who starts it: only the owner's `POST /loomwright/plugin-update`. The API server refuses it to a kernel-started
// session (`isPluginUpdateStart`), no tool or `studio` subcommand reaches it, and no signal, mode or schedule starts
// it. The click is the consent (D62 says why there is no approval card).
//
// When it refuses: while one is already running; while the kill switch is engaged; and while anything runs in a saved
// workspace (`updateCheck`): a Loomwright run that is running (the run lock held by a live process), a run state that
// can't be read (fail closed), a kernel session working in it, or a cockpit action run. An update mid-run would start
// the run's next session on a new version. A paused or stranded run (its file reads `running` with no live lock holder)
// runs nothing, so it doesn't block: the page names it, since it resumes on whatever version is installed then. The
// check runs before each of the two commands.
//
// What it reads (read only, bounded): the installed version from `~/.claude/plugins/installed_plugins.json`
// (`loomwright@atelier`, its user-scope entry) and the marketplace's from
// `~/.claude/plugins/marketplaces/atelier/.claude-plugin/marketplace.json` (`plugins[name=loomwright].version`). Both
// are Claude Code's internal formats, so a shape this module does not know reads as `null` with a reason, never a
// guess.
//
// After an update: the version watcher (`./version-note.ts`) is asked to check now, so its note
// (`memory/shared/loomwright-updates/<old>-to-<new>.md`) and notification exist when the page says the update is done.
// The answer also says whether Studio has a cockpit pin for the new version (`isExactCockpitPin`); without one the page
// falls back to Catch up and treats every command as outward until a pin is written
// (`docs/evidence/pin-loomwright-18.11.0.md`).
//
// State: the current or last update is kept in memory per store. A kernel stopped mid-update loses only that record
// (invariant 2); the versions are re-read from disk on every view.
import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { stripCredentialEnv } from "../auth/credential-env.js";
import { readActiveRunState } from "../automate/retired-runs.js";
import { lanesInFlight } from "../automate/run-state.js";
import type { RunStateRead } from "../automate/run-state.js";
import type { Store } from "../store/store.js";
import { readBounded } from "./bounded-read.js";
import { workspaceRunningOf } from "./catalogue.js";
import { isExactCockpitPin } from "./pin-adoption.js";
import { VERSION_NOTES_DIR, VERSION_NOTE_SOURCE, safeVersionComponent } from "./version-note.js";

/** The marketplace the update refreshes. A constant: never taken from a request. */
export const UPDATE_MARKETPLACE = "atelier";
/** The plugin the update updates. A constant: never taken from a request. */
export const UPDATE_PLUGIN = "loomwright@atelier";
/** The plugin's name inside the marketplace's `marketplace.json`. */
const MARKETPLACE_PLUGIN_NAME = "loomwright";

/** The two steps' argv after the binary, in order. */
export const MARKETPLACE_UPDATE_ARGS: readonly string[] = Object.freeze(["plugin", "marketplace", "update", UPDATE_MARKETPLACE]);
export const PLUGIN_UPDATE_ARGS: readonly string[] = Object.freeze(["plugin", "update", UPDATE_PLUGIN]);

/** How long one of the two commands may take before it is killed. */
export const UPDATE_STEP_TIMEOUT_MS = 180_000;
/** The most output kept per step (its tail). */
export const MAX_STEP_OUTPUT = 8_000;
const MAX_READ_BYTES = 4 * 1024 * 1024;

/**
 * Tokens the two commands never need beyond the kernel's canonical credential strip (`stripCredentialEnv`, which drops
 * every `ANTHROPIC_*` variable and the Claude Code credential, login-selection and provider switches): Studio's own API
 * token and the GitHub tokens.
 */
const EXTRA_DROPPED_ENV: readonly string[] = ["STUDIO_API_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"];

/** Where Claude Code keeps the atelier marketplace's catalogue. */
export function defaultMarketplaceJsonPath(home: string = homedir()): string {
  return join(home, ".claude", "plugins", "marketplaces", UPDATE_MARKETPLACE, ".claude-plugin", "marketplace.json");
}

/** Where Claude Code records installed plugins (as `./active-install.ts`'s `defaultInstalledPluginsPath`). */
export function defaultInstalledPluginsJsonPath(home: string = homedir()): string {
  return join(home, ".claude", "plugins", "installed_plugins.json");
}

// ---- The binary ----------------------------------------------------------------------------------------------------

/** Where `claude` is looked for after `PATH` (an app started from the Dock gets a short `PATH`). Absolute only. */
export function claudeFallbackDirs(home: string): readonly string[] {
  return [join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", join(home, ".claude", "local")];
}

const defaultIsExecutable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * The absolute path of the `claude` binary the update runs: the first executable `claude` in `PATH`'s absolute
 * entries, then in `claudeFallbackDirs`. `null` when there is none. A relative `PATH` entry is never used.
 */
export function resolveClaudeBinary(env: Readonly<Record<string, string | undefined>>, home: string, isExecutable: (path: string) => boolean = defaultIsExecutable): string | null {
  const fromPath = (env.PATH ?? "").split(delimiter).filter((d) => d !== "" && isAbsolute(d));
  for (const dir of [...fromPath, ...claudeFallbackDirs(home)]) {
    const candidate = join(dir, "claude");
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

// ---- The versions --------------------------------------------------------------------------------------------------

/** A version read from one of Claude Code's files, or why there is none. */
export interface VersionRead {
  readonly version: string | null;
  readonly reason: string | null;
}

const VERSION_TEXT = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(file: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly reason: string } {
  const read = readBounded(file, MAX_READ_BYTES);
  if (read.kind === "missing") return { ok: false, reason: `${file} is missing` };
  if (read.kind === "too_large") return { ok: false, reason: `${file} is over ${MAX_READ_BYTES} bytes` };
  if (read.kind === "error") return { ok: false, reason: `${file} can't be read (${read.detail})` };
  try {
    return { ok: true, value: JSON.parse(read.text) };
  } catch {
    return { ok: false, reason: `${file} is not JSON` };
  }
}

const versionOf = (raw: unknown, file: string, where: string): VersionRead =>
  typeof raw === "string" && VERSION_TEXT.test(raw) ? { version: raw, reason: null } : { version: null, reason: `${file}: ${where} has no usable version` };

/** The user-scope `loomwright@atelier` entry's `version` in `installed_plugins.json`. */
export function readInstalledVersion(file: string): VersionRead {
  const json = readJson(file);
  if (!json.ok) return { version: null, reason: json.reason };
  const plugins = isObject(json.value) ? json.value.plugins : undefined;
  if (!isObject(plugins)) return { version: null, reason: `${file}: no plugins object` };
  const entries = plugins[UPDATE_PLUGIN];
  if (entries === undefined) return { version: null, reason: `${UPDATE_PLUGIN} is not installed` };
  if (!Array.isArray(entries)) return { version: null, reason: `${file}: ${UPDATE_PLUGIN} is not a list` };
  const user = entries.find((e) => isObject(e) && e.scope === "user");
  if (!isObject(user)) return { version: null, reason: `${UPDATE_PLUGIN} has no user-scope install` };
  return versionOf(user.version, file, `${UPDATE_PLUGIN}'s user-scope entry`);
}

/** The `loomwright` plugin's `version` in the atelier marketplace's `marketplace.json`. */
export function readMarketplaceVersion(file: string): VersionRead {
  const json = readJson(file);
  if (!json.ok) return { version: null, reason: json.reason };
  const plugins = isObject(json.value) ? json.value.plugins : undefined;
  if (!Array.isArray(plugins)) return { version: null, reason: `${file}: no plugins list` };
  const entry = plugins.find((p) => isObject(p) && p.name === MARKETPLACE_PLUGIN_NAME);
  if (!isObject(entry)) return { version: null, reason: `${file}: no ${MARKETPLACE_PLUGIN_NAME} entry` };
  return versionOf(entry.version, file, `the ${MARKETPLACE_PLUGIN_NAME} entry`);
}

// ---- The runner ----------------------------------------------------------------------------------------------------

/** How one command ended. `exit` is null when it was killed (`signal`) or could not start (`spawn_error`). */
export interface StepRun {
  readonly exit: number | null;
  readonly signal: string | null;
  readonly timed_out: boolean;
  readonly spawn_error: string | null;
  readonly output: string;
}

/** Runs `file args` (never a shell), stdin closed; resolves however it ends. Injectable: tests never run the real update. */
export type UpdateRunner = (file: string, args: readonly string[], options: { readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number }) => Promise<StepRun>;

const tail = (text: string): string => (text.length > MAX_STEP_OUTPUT ? `…${text.slice(-MAX_STEP_OUTPUT)}` : text);

/** The real runner: `execFile`, no shell, stdin ignored (a prompt can't wait for input), with a timeout. */
export const runClaudeCommand: UpdateRunner = (file, args, options) =>
  new Promise((done) => {
    const child = execFile(file, [...args], { env: options.env, timeout: options.timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: "utf8", shell: false }, (err, stdout, stderr) => {
      const output = tail([stdout, stderr].filter((s) => s !== "").join("\n").trim());
      if (err === null) {
        done({ exit: 0, signal: null, timed_out: false, spawn_error: null, output });
        return;
      }
      const e = err as NodeJS.ErrnoException & { code?: unknown; signal?: unknown; killed?: boolean };
      const exit = typeof e.code === "number" ? e.code : null;
      const signal = typeof e.signal === "string" ? e.signal : null;
      const spawnError = exit === null && signal === null ? (typeof e.code === "string" ? e.code : e.message) : null;
      done({ exit, signal, timed_out: e.killed === true && signal !== null, spawn_error: spawnError, output });
    });
    child.stdin?.end();
  });

/**
 * The commands' environment: the kernel's own through the canonical credential strip (`stripCredentialEnv`), minus
 * `EXTRA_DROPPED_ENV`. `CLAUDE_CONFIG_DIR` is among the stripped names, so the commands act on `~/.claude`, the same
 * folder this module reads the versions from.
 */
export function updateEnv(base: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = stripCredentialEnv(base);
  for (const k of EXTRA_DROPPED_ENV) delete env[k];
  return env;
}

// ---- What blocks it ------------------------------------------------------------------------------------------------

/** One thing that refuses an update now. */
export interface UpdateBlocker {
  readonly workspace_id: number | null;
  readonly text: string;
}

/**
 * Runs not marked done in one workspace that nothing is running now: a paused run, or a stranded one (its file reads
 * `running` while the run lock has no live holder, so the session that ran it ended mid-item). They don't block an
 * update; whichever resumes does so on the version installed then, so the page names them.
 */
export interface UpdateWaitingRuns {
  readonly workspace_id: number;
  readonly path: string;
  readonly stranded: readonly string[];
  readonly paused: readonly string[];
  /**
   * S6: lanes that wait on the owner's answer, as `<run_id> <lane>`. Such a lane's `_lane-run` process has ended (a
   * live one reads `running`), so it runs nothing: `lane-answer` relaunches it through the active install's lane
   * script, on whichever version is installed then, as a paused run resumes.
   */
  readonly lanes_awaiting_input: readonly string[];
}

/** What blocks an update now, and the runs that will resume on whichever version is installed. */
export interface UpdateCheck {
  readonly blockers: readonly UpdateBlocker[];
  readonly waiting: readonly UpdateWaitingRuns[];
}

const MAX_NAMED_RUNS = 5;

/**
 * S6: the lanes of `run` that block an update: a live `_lane-run` process (`running`), or an answer written so recently
 * that its relaunch may be starting (`resuming`, Loomwright's answer-relaunch grace). Never a lane awaiting the owner's
 * input: its process has ended (`../loomwright/lanes.ts` `readLanesOf` reads a live process as `running` first), and
 * its answer relaunches it through the active install, as a paused run resumes on the version installed then.
 */
export function lanesRunning(run: Pick<RunStateRead & { ok: true }, "runs">["runs"][number]): readonly { readonly lane: string; readonly state: "running" | "resuming" }[] {
  return lanesInFlight(run).flatMap((l) => (l.state === "awaiting_input" ? [] : [{ lane: l.lane, state: l.state }]));
}

/**
 * Work that is running now, which an update would change the version under, per saved workspace: a held run lock (its
 * recorded holder is alive, so a run is executing; this covers `/automate` started outside Studio), a run state that
 * can't be read (fail closed), and the kernel sessions working in it; then every running cockpit action run. A run
 * file that reads `running` with no live lock holder is stranded, not running: like a paused run it goes in `waiting`,
 * never in `blockers` (the same rule as Resume's `stranded`, `../automate/run-state.ts`), unless it has lanes in
 * flight: a parallel run's coordinator ends while its lanes go on, and those are a blocker. Reads only.
 */
export function updateCheck(
  store: Store,
  workspaces: readonly { readonly id: number; readonly path: string }[],
  readRunState?: (checkout: string) => RunStateRead,
): UpdateCheck {
  const blockers: UpdateBlocker[] = [];
  const waiting: UpdateWaitingRuns[] = [];
  for (const ws of workspaces) {
    // One read per workspace: the run lock and run files below, and the sessions through `workspaceRunningOf`.
    const read = (readRunState ?? ((checkout: string) => readActiveRunState(store, checkout)))(ws.path);
    const running = workspaceRunningOf(store, ws.path, () => read);
    if (!read.ok) {
      if ("error" in running.loomwright) blockers.push({ workspace_id: ws.id, text: `${ws.path}: ${running.loomwright.message}` });
    } else if (read.lock.held) {
      const ids = read.runs.filter((r) => r.status === "running").map((r) => r.run_id);
      blockers.push({ workspace_id: ws.id, text: `${ws.path}: a Loomwright run is running${ids.length > 0 ? ` (${ids.slice(0, 3).join(", ")})` : ""} (the run lock is held${read.lock.pid === null ? "" : ` by pid ${read.lock.pid}`})` });
    } else {
      // A parallel run's lanes whose process runs, or was just answered and is about to relaunch (`resuming`), are work
      // running now, whether or not its coordinator still holds the lock. A lane awaiting the owner's input is not (S6).
      for (const r of read.runs) {
        const busy = lanesRunning(r);
        if (busy.length > 0) blockers.push({ workspace_id: ws.id, text: `${ws.path}: Loomwright run ${r.run_id} has lanes running (${busy.map((l) => `${l.lane} ${l.state}`).join(", ")})` });
      }
      const stranded = read.runs.filter((r) => r.status === "running" && lanesInFlight(r).length === 0).map((r) => r.run_id);
      const paused = read.runs.filter((r) => r.status === "paused").map((r) => r.run_id);
      const awaiting = read.runs.flatMap((r) => lanesInFlight(r).filter((l) => l.state === "awaiting_input").map((l) => `${r.run_id} ${l.lane}`));
      if (stranded.length + paused.length + awaiting.length > 0) {
        waiting.push({ workspace_id: ws.id, path: ws.path, stranded: stranded.slice(0, MAX_NAMED_RUNS), paused: paused.slice(0, MAX_NAMED_RUNS), lanes_awaiting_input: awaiting.slice(0, MAX_NAMED_RUNS) });
      }
    }
    if (running.sessions.length > 0) {
      const ids = running.sessions.slice(0, 3).map((s) => `#${s.id} ${s.agent}`);
      blockers.push({ workspace_id: ws.id, text: `${ws.path}: ${running.sessions.length} kernel session${running.sessions.length === 1 ? "" : "s"} running (${ids.join(", ")})` });
    }
  }
  const actionRuns = store.prepare<[], { id: number; workspace_id: number; action: string }>("SELECT id, workspace_id, action FROM loomwright_action_runs WHERE status = 'running' ORDER BY id").all();
  for (const r of actionRuns) blockers.push({ workspace_id: r.workspace_id, text: `cockpit action ${r.action} is running (run ${r.id})` });
  return { blockers, waiting };
}

/** `updateCheck`'s blockers only. */
export function updateBlockers(
  store: Store,
  workspaces: readonly { readonly id: number; readonly path: string }[],
  readRunState?: (checkout: string) => RunStateRead,
): UpdateBlocker[] {
  return [...updateCheck(store, workspaces, readRunState).blockers];
}

// ---- The update ----------------------------------------------------------------------------------------------------

export type UpdateStepName = "marketplace" | "plugin";

/** One of the two commands as it ran. */
export interface UpdateStepRecord {
  readonly step: UpdateStepName;
  /** The command as the owner would type it (display only; the run never goes through a shell). */
  readonly command: string;
  readonly exit: number | null;
  readonly timed_out: boolean;
  readonly output: string;
}

/**
 * The current or last update. `running` until it ends; then `updated` (the installed version changed),
 * `up_to_date` (the marketplace's version equals the installed one, so the plugin update did not run), `unchanged`
 * (the plugin update ran and the installed version did not change), `refused` (something started to run between the
 * steps) or `failed` (a command failed, or a version could not be read).
 */
export interface UpdateRun {
  readonly state: "running" | "updated" | "up_to_date" | "unchanged" | "refused" | "failed";
  readonly started_at: string;
  readonly finished_at: string | null;
  /** The step running now; null once it ended. */
  readonly step: UpdateStepName | null;
  readonly before: string | null;
  readonly marketplace: string | null;
  readonly after: string | null;
  readonly steps: readonly UpdateStepRecord[];
  readonly message: string | null;
  /** The version watcher's note and notification for this update (`updated` only); null when none was found. */
  readonly note: { readonly path: string | null; readonly notification_id: number | null } | null;
  /** Whether Studio has a cockpit pin for `after` (`updated` only). */
  readonly pinned: boolean | null;
}

/** `GET /loomwright/plugin-update`: what the page shows before and after the owner's click. */
export interface PluginUpdateView {
  readonly plugin: string;
  readonly marketplace_name: string;
  readonly installed: VersionRead;
  /** The marketplace's version as it reads now (before the click, the copy last fetched). */
  readonly marketplace: VersionRead;
  /** The installed version has an exact cockpit pin in this build. */
  readonly installed_pinned: boolean | null;
  readonly binary: string | null;
  readonly commands: readonly string[];
  readonly blockers: readonly UpdateBlocker[];
  /** Paused and stranded runs, per workspace: they don't block, and resume on whichever version is installed then. */
  readonly waiting: readonly UpdateWaitingRuns[];
  /** A configured Loomwright folder wins over the user install (D32): an update then doesn't change what Studio runs. */
  readonly configured_dir: string | null;
  readonly run: UpdateRun | null;
}

export interface PluginUpdateDeps {
  readonly store: Store;
  readonly now: () => Date;
  /** The saved workspaces to check for live work (the console passes `listSavedWorkspaces`). */
  readonly workspaces: () => readonly { readonly id: number; readonly path: string }[];
  readonly homeDir?: () => string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly runner?: UpdateRunner;
  readonly isExecutable?: (path: string) => boolean;
  readonly readRunState?: (checkout: string) => RunStateRead;
  readonly killSwitchEngaged: () => boolean;
  readonly installedPluginsPath?: string;
  readonly marketplacePath?: string;
  /** A configured Loomwright folder (the kernel's install settings), shown on the page. */
  readonly configuredDir?: string;
  /** Ask the version watcher to check now; answers its note and notification when it wrote them. */
  readonly checkVersionNow?: () => { readonly note_path: string | null; readonly notification_id: number | null } | null;
}

const RUNS = new WeakMap<Store, UpdateRun>();

const displayCommand = (args: readonly string[]): string => ["claude", ...args].join(" ");

/** The two commands as the page shows them. */
export const UPDATE_COMMANDS: readonly string[] = Object.freeze([displayCommand(MARKETPLACE_UPDATE_ARGS), displayCommand(PLUGIN_UPDATE_ARGS)]);

function pathsOf(deps: PluginUpdateDeps): { readonly installed: string; readonly marketplace: string; readonly home: string } {
  const home = (deps.homeDir ?? homedir)();
  return { home, installed: deps.installedPluginsPath ?? defaultInstalledPluginsJsonPath(home), marketplace: deps.marketplacePath ?? defaultMarketplaceJsonPath(home) };
}

/** The page's read: versions, binary, what blocks an update now, and the current or last update. Reads only. */
export function pluginUpdateView(deps: PluginUpdateDeps): PluginUpdateView {
  const paths = pathsOf(deps);
  const installed = readInstalledVersion(paths.installed);
  const configured = deps.configuredDir !== undefined && deps.configuredDir.trim() !== "" ? deps.configuredDir : null;
  return {
    plugin: UPDATE_PLUGIN,
    marketplace_name: UPDATE_MARKETPLACE,
    installed,
    marketplace: readMarketplaceVersion(paths.marketplace),
    installed_pinned: installed.version === null ? null : isExactCockpitPin(installed.version),
    binary: resolveClaudeBinary(deps.env ?? process.env, paths.home, deps.isExecutable),
    commands: UPDATE_COMMANDS,
    ...updateCheck(deps.store, deps.workspaces(), deps.readRunState),
    configured_dir: configured,
    run: RUNS.get(deps.store) ?? null,
  };
}

export type StartPluginUpdate =
  | { readonly ok: true; readonly run: UpdateRun; readonly done: Promise<UpdateRun> }
  | { readonly ok: false; readonly error: "update_running" | "kill_switch_engaged" | "busy" | "claude_not_found"; readonly message: string; readonly blockers?: readonly UpdateBlocker[] };

/** The version watcher's note for `before` → `after`, when it exists (a watcher tick may have written it first). */
function findNote(store: Store, before: string | null, after: string): { readonly path: string | null; readonly notification_id: number | null } | null {
  const notification = store
    .prepare<[string, string], number>("SELECT id FROM notifications WHERE source = ? AND title LIKE ? ORDER BY id DESC LIMIT 1")
    .pluck()
    .get(VERSION_NOTE_SOURCE, `%→ ${after}`);
  let path: string | null = null;
  if (before !== null) {
    const candidate = join(store.dataDir, VERSION_NOTES_DIR, `${safeVersionComponent(before)}-to-${safeVersionComponent(after)}.md`);
    if (existsSync(candidate)) path = candidate;
  }
  return notification === undefined && path === null ? null : { path, notification_id: notification ?? null };
}

/**
 * The owner's click. Refuses (nothing runs) while an update runs, while the kill switch is engaged, without a `claude`
 * binary, or while `updateBlockers` names anything. Otherwise answers the `running` record at once and runs the two
 * steps in the background (`done`).
 */
export function startPluginUpdate(deps: PluginUpdateDeps): StartPluginUpdate {
  const current = RUNS.get(deps.store);
  if (current?.state === "running") return { ok: false, error: "update_running", message: "an update of Loomwright is already running" };
  if (deps.killSwitchEngaged()) return { ok: false, error: "kill_switch_engaged", message: "the kill switch is engaged: nothing starts until it is released" };
  const paths = pathsOf(deps);
  const binary = resolveClaudeBinary(deps.env ?? process.env, paths.home, deps.isExecutable);
  if (binary === null) return { ok: false, error: "claude_not_found", message: `no claude binary in PATH or ${claudeFallbackDirs(paths.home).join(", ")}` };
  const blockers = updateBlockers(deps.store, deps.workspaces(), deps.readRunState);
  if (blockers.length > 0) return { ok: false, error: "busy", message: `Loomwright is in use: ${blockers.map((b) => b.text).join("; ")}`, blockers };

  const before = readInstalledVersion(paths.installed).version;
  let run: UpdateRun = { state: "running", started_at: deps.now().toISOString(), finished_at: null, step: "marketplace", before, marketplace: null, after: null, steps: [], message: null, note: null, pinned: null };
  RUNS.set(deps.store, run);
  const set = (patch: Partial<UpdateRun>): UpdateRun => {
    run = { ...run, ...patch };
    RUNS.set(deps.store, run);
    return run;
  };
  const end = (state: UpdateRun["state"], message: string | null, patch: Partial<UpdateRun> = {}): UpdateRun => set({ ...patch, state, message, step: null, finished_at: deps.now().toISOString() });
  const runner = deps.runner ?? runClaudeCommand;
  const env = updateEnv(deps.env ?? process.env);

  const step = async (name: UpdateStepName, args: readonly string[]): Promise<UpdateStepRecord> => {
    set({ step: name });
    const r = await runner(binary, args, { env, timeoutMs: UPDATE_STEP_TIMEOUT_MS });
    const record: UpdateStepRecord = { step: name, command: displayCommand(args), exit: r.exit, timed_out: r.timed_out, output: r.spawn_error === null ? r.output : `${r.output}\n(could not start: ${r.spawn_error})`.trim() };
    set({ steps: [...run.steps, record] });
    return record;
  };
  const failedText = (r: UpdateStepRecord): string => `${r.command} ${r.timed_out ? `timed out after ${UPDATE_STEP_TIMEOUT_MS / 1000}s` : r.exit === null ? "could not run" : `exited ${r.exit}`}`;

  const done = (async (): Promise<UpdateRun> => {
    try {
      const market = await step("marketplace", MARKETPLACE_UPDATE_ARGS);
      if (market.exit !== 0) return end("failed", failedText(market));
      const offered = readMarketplaceVersion(paths.marketplace);
      set({ marketplace: offered.version });
      if (offered.version === null) return end("failed", `the marketplace's version can't be read: ${offered.reason ?? "unknown"}`);
      if (before !== null && offered.version === before) return end("up_to_date", `Loomwright ${before} is the marketplace's version: the plugin update did not run`, { after: before });
      // The marketplace refresh took time: re-check that nothing started before the scripts are swapped.
      const now = updateBlockers(deps.store, deps.workspaces(), deps.readRunState);
      if (now.length > 0) return end("refused", `something started while the marketplace updated, so the plugin update did not run: ${now.map((b) => b.text).join("; ")}`);
      if (deps.killSwitchEngaged()) return end("refused", "the kill switch was engaged while the marketplace updated, so the plugin update did not run");
      const plugin = await step("plugin", PLUGIN_UPDATE_ARGS);
      const after = readInstalledVersion(paths.installed).version;
      if (plugin.exit !== 0) return end("failed", failedText(plugin), { after });
      if (after === null) return end("failed", "the installed version can't be read after the update", { after });
      if (after === before) return end("unchanged", `the plugin update ran and Loomwright still reads ${after}`, { after });
      let note: UpdateRun["note"] = null;
      try {
        const checked = deps.checkVersionNow?.() ?? null;
        note = checked !== null && (checked.note_path !== null || checked.notification_id !== null) ? { path: checked.note_path, notification_id: checked.notification_id } : null;
      } catch {
        // The watcher's own due work checks again within a minute; the note is looked up below either way.
      }
      note ??= findNote(deps.store, before, after);
      return end("updated", `Loomwright ${before ?? "(unknown)"} → ${after}`, { after, note, pinned: isExactCockpitPin(after) });
    } catch (err) {
      return end("failed", `the update stopped: ${err instanceof Error ? err.message : String(err)}`);
    }
  })();
  return { ok: true, run, done };
}

/** Whether `method path` is the owner's update click: refused to a kernel-started session by the API server. */
export function isPluginUpdateStart(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && path === "/loomwright/plugin-update";
}

/** Tests only: forget `store`'s update record. */
export function resetPluginUpdateForTests(store: Store): void {
  RUNS.delete(store);
}
