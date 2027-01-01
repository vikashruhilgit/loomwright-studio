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
// Who starts it: the owner's `POST /loomwright/plugin-update`, and (D66) the kernel's due work while the owner's
// unattended switch is on (`unattendedUpdateDue`). The API server refuses the `POST` and the switch's `PUT` to a
// kernel-started session (`isPluginUpdateStart`), no tool or `studio` subcommand reaches either, and no signal, mode or
// schedule starts it. The click is the consent (D62 says why there is no approval card); for an unattended update the
// owner's switch is (D66). Both go through `startPluginUpdate`: the same two commands, version reads, refusals and
// events (`plugin_update_started`, `plugin_update_ended`, with `by`).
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
// The answer also says where Studio reads the new version's cockpit from (`installCockpitOf`, D104): the new install's
// own contract when it declares its command effects and sections (Loomwright 18.16.0+ declares effects, 18.19.0+
// reports, actions and signals), else Studio's exact pin, else nowhere. Only then does the page fall back to Catch up
// and treat every command as outward (`docs/evidence/pin-loomwright-18.11.0.md`). It reads the same contract that
// session policy reads (`resolveCockpitContract`), so it reports what policy does and never changes it.
//
// D317: the owner's own press is also their yes to the files it brought, when those are the published ones and nothing else
// changed (`./update-approval.ts`). An unattended update still asks.
//
// D66, the unattended update (S8): an owner switch, `<dataDir>/config/loomwright-unattended-update.json`, absent = off
// (the default; `config/` is protected from every session). While it is on, each loop tick checks for a safe point
// (`updateCheck` names no blocker, no kill switch, no pause, no update running) and starts the same update when the
// local marketplace copy offers a newer release than the installed one, or at most hourly to refresh the marketplace.
// It installs only a newer `MAJOR.MINOR.PATCH` (never a downgrade, never a version it can't read), backs off
// `UNATTENDED_RETRY_MS` after a failed attempt, and notifies the owner of what it installed and why, or once of a
// failure. It never resumes a run: that is Loomwright's (D66).
//
// State: the current or last update is kept in memory per store. A kernel stopped mid-update loses only that record
// (invariant 2); the versions are re-read from disk on every view.
import { readRunText } from "../fence/read-plain.js";
import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { stripCredentialEnv } from "../auth/credential-env.js";
import { readActiveRunState } from "../automate/retired-runs.js";
import { isStranded, lanesInFlight, parkedLanesOf } from "../automate/run-state.js";
import type { RunFile, RunStateRead } from "../automate/run-state.js";
import type { Store } from "../store/store.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { recordNotification } from "../notifications/record.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { readBounded } from "./bounded-read.js";
import { workspaceRunningOf } from "./catalogue.js";
import type { CockpitStatus } from "./cockpit-contract.js";
import { readLoomwrightContract } from "./contract.js";
import { PIN_HASHES, effectsOf, isExactCockpitPin, resolveInstallCockpit } from "./pin-adoption.js";
import type { CatchUpEffects, PinHashes } from "./pin-adoption.js";
import { OTHER_INSTALLS, RUNS, isNewerRelease } from "./update-state.js";
import type { UpdateYes, UpdatedLoomwright } from "./update-approval.js";
import { VERSION_NOTES_DIR, VERSION_NOTE_SOURCE, safeVersionComponent } from "./version-note.js";

export { currentUpdateRun, isNewerRelease } from "./update-state.js";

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

/** The user-scope entry's absolute `installPath`, or null when it can't be read (then only the pin table is asked). */
export function readInstalledPath(file: string): string | null {
  const json = readJson(file);
  if (!json.ok) return null;
  const plugins = isObject(json.value) ? json.value.plugins : undefined;
  const entries = isObject(plugins) ? plugins[UPDATE_PLUGIN] : undefined;
  const user = Array.isArray(entries) ? entries.find((e) => isObject(e) && e.scope === "user") : undefined;
  const path = isObject(user) ? user.installPath : undefined;
  return typeof path === "string" && isAbsolute(path) ? path : null;
}

/**
 * Where Studio reads an install's cockpit from (D104): `effects` is where its command effects come from (`declared` by
 * its contract, an exact `pinned` row, or `unread`, when every command reads outward); `sections` is its reports,
 * actions, setup and signals (`CockpitStatus`). Read from `<installPath>/capabilities.json` through
 * `resolveInstallCockpit`, which the project pages use too (`readiness.ts`, `reports.ts`): the contract, the exact pin,
 * and the owner's Catch up adoption for this install (under `dataDir`), whose scripts still match. Command effects come
 * from the contract or the pin only, never from an adoption, so this reports policy and never changes it. A contract
 * that is missing, unreadable, invalid, or names another `plugin_version` is not trusted: then only the pin table is
 * asked.
 */
export interface InstallCockpit {
  readonly effects: CatchUpEffects;
  readonly sections: CockpitStatus;
}

export function installCockpitOf(installPath: string | null, version: string, dataDir: string, pin: PinHashes = PIN_HASHES): InstallCockpit {
  const pinOnly: InstallCockpit = isExactCockpitPin(version) ? { effects: "pinned", sections: "pinned" } : { effects: "unread", sections: "unchecked" };
  if (installPath === null) return pinOnly;
  try {
    const contract = readLoomwrightContract(installPath, { warn: () => undefined });
    if (contract.plugin_version !== version) return pinOnly;
    return { effects: effectsOf(contract), sections: resolveInstallCockpit(contract, installPath, dataDir, pin).cockpit_status };
  } catch {
    return pinOnly;
  }
}

/** Whether Studio reads an install's command effects (declared or pinned): false means every command reads outward. */
const knowsEffects = (c: InstallCockpit): boolean => c.effects !== "unread";

/**
 * One line for the owner: where the new version's cockpit is read from, and what still falls back. Every pair of
 * `effects` (declared / pinned / unread) and `sections` (declared / pinned / unchecked) has its own words. Only
 * `unread` effects make every command outward, and only `unchecked` sections make project pages fall back to Catch up.
 * `app/src/screens/loomwright/cockpit-text.ts` `cockpitText` gives the same words: both pin `kernel/test/fixtures/loomwright/cockpit-lines-d104.json`.
 */
export function cockpitLine(version: string, c: InstallCockpit): string {
  if (c.effects === "declared" && c.sections === "declared") return `Loomwright ${version} declares its own command effects and cockpit, so Studio reads them from its contract (no pin is needed).`;
  if (c.effects === "pinned" && c.sections === "pinned") return `Studio has a cockpit pin for Loomwright ${version}.`;
  if (c.effects === "unread" && c.sections === "unchecked") return `Studio has no cockpit pin for Loomwright ${version}, and its contract declares no command effects: project pages fall back to Catch up, and every Loomwright command counts as outward until one is written.`;
  const effects =
    c.effects === "declared"
      ? `Loomwright ${version} declares its own command effects, so Studio reads them from its contract`
      : c.effects === "pinned"
        ? `Studio has a cockpit pin for Loomwright ${version}'s command effects`
        : `Studio has no cockpit pin for Loomwright ${version}'s command effects, and its contract declares none, so every Loomwright command counts as outward until one is written`;
  const sections =
    c.sections === "declared"
      ? "its reports, actions and signals come from its contract"
      : c.sections === "pinned"
        ? "its reports, actions and signals come from Studio's pin"
        : "it declares no reports, actions or signals and Studio pins none, so project pages fall back to Catch up";
  return `${effects}; ${sections}.`;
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
  /**
   * D97: lanes of a `running` run that are parked (`parkedLanesOf`: neither in flight, done nor abandoned), as
   * `<run_id> <lane>`. No lane process runs, so they don't block; the run's coordinator resumes them on whichever
   * version is installed then. Such a run is never in `stranded`.
   */
  readonly lanes_parked: readonly string[];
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
export function lanesRunning(run: Pick<RunFile, "lanes">): readonly { readonly lane: string; readonly state: "running" | "resuming" }[] {
  return lanesInFlight(run).flatMap((l) => (l.state === "awaiting_input" ? [] : [{ lane: l.lane, state: l.state }]));
}

/**
 * Work that is running now, which an update would change the version under, per saved workspace: a held run lock (its
 * recorded holder is alive, so a run is executing; this covers `/automate` started outside Studio), a run state that
 * can't be read (fail closed), and the kernel sessions working in it; then every running cockpit action run. A run
 * file that reads `running` with no live lock holder is stranded, not running: like a paused run it goes in `waiting`,
 * never in `blockers` (Resume's own rule, `isStranded` in `../automate/run-state.ts`), unless it has lanes in
 * flight: a parallel run's coordinator ends while its lanes go on, and those are a blocker. A run whose lanes are
 * parked (D97) is not stranded: its parked lanes go in `waiting.lanes_parked`, never in `blockers`. Reads only.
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
      const stranded = read.runs.filter((r) => isStranded(r)).map((r) => r.run_id);
      const paused = read.runs.filter((r) => r.status === "paused").map((r) => r.run_id);
      const awaiting = read.runs.flatMap((r) => lanesInFlight(r).filter((l) => l.state === "awaiting_input").map((l) => `${r.run_id} ${l.lane}`));
      const parked = read.runs.filter((r) => r.status === "running").flatMap((r) => parkedLanesOf(r).map((l) => `${r.run_id} ${l.lane}`));
      if (stranded.length + paused.length + awaiting.length + parked.length > 0) {
        waiting.push({
          workspace_id: ws.id,
          path: ws.path,
          stranded: stranded.slice(0, MAX_NAMED_RUNS),
          paused: paused.slice(0, MAX_NAMED_RUNS),
          lanes_awaiting_input: awaiting.slice(0, MAX_NAMED_RUNS),
          lanes_parked: parked.slice(0, MAX_NAMED_RUNS),
        });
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

/** Who started an update (D66). */
/** Who started an update (D66); `hold`: the owner's Update when ready, once its hold reached a quiet point (D93). */
export type UpdateStartedBy = "owner" | "unattended" | "hold";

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
  /** Who started it: the owner's click, or the kernel at a safe point under the owner's unattended switch (D66). */
  readonly by: UpdateStartedBy;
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
  /**
   * Whether Studio reads `after`'s command effects, from its contract or an exact pin (`updated` only); false: every
   * command reads outward. D104: before, this asked only the pin table.
   */
  readonly pinned: boolean | null;
  /** Where `after`'s cockpit is read from (`updated` only). */
  readonly cockpit: InstallCockpit | null;
  /** D317: whether the owner's press was also the yes to the new files (`updated` only); null when that didn't come up. */
  readonly approval: UpdateYes | null;
}

/** `GET /loomwright/plugin-update`: what the page shows before and after the owner's click. */
export interface PluginUpdateView {
  readonly plugin: string;
  readonly marketplace_name: string;
  readonly installed: VersionRead;
  /** The marketplace's version as it reads now (before the click, the copy last fetched). */
  readonly marketplace: VersionRead;
  /** Studio reads the installed version's command effects (its contract declares them, or an exact pin; D104). */
  readonly installed_pinned: boolean | null;
  /** Where the installed version's cockpit is read from; null when the version can't be read. */
  readonly installed_cockpit: InstallCockpit | null;
  readonly binary: string | null;
  readonly commands: readonly string[];
  readonly blockers: readonly UpdateBlocker[];
  /** Paused and stranded runs, per workspace: they don't block, and resume on whichever version is installed then. */
  readonly waiting: readonly UpdateWaitingRuns[];
  /** A configured Loomwright folder wins over the user install (D32): an update then doesn't change what Studio runs. */
  readonly configured_dir: string | null;
  readonly run: UpdateRun | null;
  /** D66: the owner's unattended switch. */
  readonly unattended: UnattendedUpdateSetting;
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
  /** D317: record the owner's press as their yes to what the update changed. Asked for their own updates only. */
  readonly approveUpdate?: (update: UpdatedLoomwright) => Promise<UpdateYes | null>;
  /** The catch-up pin's script hashes (default `PIN_HASHES`): tests give their fixture scripts' hashes. */
  readonly pinHashes?: PinHashes;
}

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
  const installedCockpit = installed.version === null ? null : installCockpitOf(readInstalledPath(paths.installed), installed.version, deps.store.dataDir, deps.pinHashes);
  const configured = deps.configuredDir !== undefined && deps.configuredDir.trim() !== "" ? deps.configuredDir : null;
  return {
    plugin: UPDATE_PLUGIN,
    marketplace_name: UPDATE_MARKETPLACE,
    installed,
    marketplace: readMarketplaceVersion(paths.marketplace),
    installed_pinned: installedCockpit === null ? null : knowsEffects(installedCockpit),
    installed_cockpit: installedCockpit,
    binary: resolveClaudeBinary(deps.env ?? process.env, paths.home, deps.isExecutable),
    commands: UPDATE_COMMANDS,
    ...updateCheck(deps.store, deps.workspaces(), deps.readRunState),
    configured_dir: configured,
    run: RUNS.get(deps.store) ?? null,
    unattended: readUnattendedUpdate(deps.store.dataDir),
  };
}

/**
 * D93's hold, under the data dir (absent: no hold). Defined here, not in `update-hold.ts`, because the update start
 * reads it: while the owner holds for the update, only the hold starts one.
 */
export const UPDATE_HOLD_FILE = join("config", "loomwright-update-hold.json");

export type StartPluginUpdate =
  | { readonly ok: true; readonly run: UpdateRun; readonly done: Promise<UpdateRun> }
  | { readonly ok: false; readonly error: "update_running" | "hold_on" | "kill_switch_engaged" | "busy" | "claude_not_found"; readonly message: string; readonly blockers?: readonly UpdateBlocker[] };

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

/** How an update is started: by whom, and (D66) whether it may install only a newer release. */
export interface StartOptions {
  readonly by?: UpdateStartedBy;
  /** Install only a `MAJOR.MINOR.PATCH` newer than the installed one (the unattended update). */
  readonly newerOnly?: boolean;
  /** The local marketplace copy's version that made an unattended update pending, for its event; null for a refresh. */
  readonly pending?: string | null;
}

/**
 * The owner's click, or (D66) the unattended update. Refuses (nothing runs) while an update runs, while the kill switch is engaged, without a `claude`
 * binary, or while `updateBlockers` names anything. Otherwise answers the `running` record at once and runs the two
 * steps in the background (`done`).
 */
export function startPluginUpdate(deps: PluginUpdateDeps, opts: StartOptions = {}): StartPluginUpdate {
  const by = opts.by ?? "owner";
  const current = RUNS.get(deps.store);
  if (current?.state === "running") return { ok: false, error: "update_running", message: "an update of Loomwright is already running" };
  if (OTHER_INSTALLS.has(deps.store)) return { ok: false, error: "update_running", message: "another plugin is being installed: try again when it is done" };
  // D93: while the owner holds for the update, the hold alone starts it (at its quiet point). Another start (the page's
  // plain Update, the unattended update, a script) would run an update the hold did not record, and the hold's Cancel or
  // lift could then resume runs mid-install. An unreadable hold file is still a hold (it exists).
  if (by !== "hold" && existsSync(join(deps.store.dataDir, UPDATE_HOLD_FILE)))
    return { ok: false, error: "hold_on", message: "Studio is holding for the update: it installs at the first quiet point, or cancel the hold first" };
  if (deps.killSwitchEngaged()) return { ok: false, error: "kill_switch_engaged", message: "the kill switch is engaged: nothing starts until it is released" };
  const paths = pathsOf(deps);
  const binary = resolveClaudeBinary(deps.env ?? process.env, paths.home, deps.isExecutable);
  if (binary === null) return { ok: false, error: "claude_not_found", message: `no claude binary in PATH or ${claudeFallbackDirs(paths.home).join(", ")}` };
  const blockers = updateBlockers(deps.store, deps.workspaces(), deps.readRunState);
  if (blockers.length > 0) return { ok: false, error: "busy", message: `Loomwright is in use: ${blockers.map((b) => b.text).join("; ")}`, blockers };

  const before = readInstalledVersion(paths.installed).version;
  let run: UpdateRun = { state: "running", by, started_at: deps.now().toISOString(), finished_at: null, step: "marketplace", before, marketplace: null, after: null, steps: [], message: null, note: null, pinned: null, cockpit: null, approval: null };
  RUNS.set(deps.store, run);
  appendEvent(deps.store, UPDATE_STARTED_EVENT, NO_REF, { by, before, pending: opts.pending ?? null }, run.started_at);
  const set = (patch: Partial<UpdateRun>): UpdateRun => {
    run = { ...run, ...patch };
    RUNS.set(deps.store, run);
    return run;
  };
  const end = (state: UpdateRun["state"], message: string | null, patch: Partial<UpdateRun> = {}): UpdateRun => {
    const ended = set({ ...patch, state, message, step: null, finished_at: deps.now().toISOString() });
    try {
      appendEvent(deps.store, UPDATE_ENDED_EVENT, NO_REF, { by, state, before: ended.before, marketplace: ended.marketplace, after: ended.after, message }, ended.finished_at ?? ended.started_at);
    } catch {
      // A closed store (the kernel stopping) loses only the event; the record above is kept.
    }
    return ended;
  };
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
      if (opts.newerOnly === true && (before === null || !isNewerRelease(before, offered.version))) {
        return end("refused", `the marketplace offers ${offered.version}, not newer than the installed ${before ?? "(unreadable)"}: an unattended update installs only a newer version, so the plugin update did not run`, { after: before });
      }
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
      const cockpit = installCockpitOf(readInstalledPath(paths.installed), after, deps.store.dataDir, deps.pinHashes);
      // Before the update ends: a run that waited for it starts after that, and would stop for these very files.
      const approval = by === "unattended" ? null : ((await deps.approveUpdate?.({ started_at: run.started_at, before, after })) ?? null);
      return end("updated", `Loomwright ${before ?? "(unknown)"} → ${after}`, { after, note, pinned: knowsEffects(cockpit), cockpit, approval });
    } catch (err) {
      return end("failed", `the update stopped: ${err instanceof Error ? err.message : String(err)}`);
    }
  })();
  return { ok: true, run, done };
}

/**
 * Whether `method path` is the owner's update click, the unattended switch, or (D93) one of the update hold's acts
 * (`/loomwright/plugin-update/hold`, `/hold/cancel`, `/hold/stop`): each refused to a kernel-started session by the API server.
 */
export function isPluginUpdateStart(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && OWNER_UPDATE_PATHS.includes(path);
}

/** The owner-only paths (`isPluginUpdateStart`): exact, never a prefix. */
const OWNER_UPDATE_PATHS: readonly string[] = ["/loomwright/plugin-update", "/loomwright/plugin-update/unattended", "/loomwright/plugin-update/hold", "/loomwright/plugin-update/hold/cancel", "/loomwright/plugin-update/hold/stop"];

/** Tests only: forget `store`'s update record. */
export function resetPluginUpdateForTests(store: Store): void {
  RUNS.delete(store);
}

// ---- D66: the unattended update ------------------------------------------------------------------------------------

/** Appended when an update starts (payload `{by, before, pending}`), by the owner's click or the unattended update. */
export const UPDATE_STARTED_EVENT = "plugin_update_started";
/** Appended when an update ends (payload `{by, state, before, marketplace, after, message}`). */
export const UPDATE_ENDED_EVENT = "plugin_update_ended";
/** Appended when the owner sets the unattended switch (payload `{enabled}`). */
export const UNATTENDED_SET_EVENT = "plugin_update_unattended_set";
/** The unattended update's notification source. */
export const UPDATE_NOTIFICATION_SOURCE = "kernel:loomwright_update";
/** The owner's switch, under the data dir. Absent: off. */
export const UNATTENDED_UPDATE_FILE = join("config", "loomwright-unattended-update.json");
/** The switch's owner-only route (the API server refuses its write to a session, `isPluginUpdateStart`). */
export const UNATTENDED_ROUTE = "/loomwright/plugin-update/unattended";
/** After an unattended attempt that failed (or ran and changed nothing), the next waits this long. */
export const UNATTENDED_RETRY_MS = 30 * 60_000;
/** With nothing pending, the marketplace is refreshed (the full update) at most this often, from the switch or the last update. */
export const UNATTENDED_REFRESH_MS = 60 * 60_000;

/** The owner's unattended switch. */
export interface UnattendedUpdateSetting {
  readonly enabled: boolean;
  /** When the owner switched it on; null while off. */
  readonly set_at: string | null;
}

/** The switch as `<dataDir>/config/loomwright-unattended-update.json` reads: exactly `{enabled: true, set_at}`, else off. */
export function readUnattendedUpdate(dataDir: string): UnattendedUpdateSetting {
  try {
    const value: unknown = JSON.parse(readRunText(join(dataDir, UNATTENDED_UPDATE_FILE)));
    if (isObject(value) && value.enabled === true && typeof value.set_at === "string" && Object.keys(value).length === 2) return { enabled: true, set_at: value.set_at };
  } catch {
    // Absent or unreadable: off.
  }
  return { enabled: false, set_at: null };
}

/** The owner's write of the switch: on writes the file, off removes it; either appends `plugin_update_unattended_set`. */
export function setUnattendedUpdate(store: Store, enabled: boolean, now: Date): UnattendedUpdateSetting {
  const file = join(store.dataDir, UNATTENDED_UPDATE_FILE);
  const at = now.toISOString();
  if (enabled) writeFileAtomic(file, `${JSON.stringify({ enabled: true, set_at: at })}\n`);
  else rmSync(file, { force: true });
  appendEvent(store, UNATTENDED_SET_EVENT, NO_REF, { enabled }, at);
  return readUnattendedUpdate(store.dataDir);
}

/** The switch's body, exactly `{enabled: boolean}`. */
export function parseUnattendedBody(body: unknown): { readonly ok: true; readonly enabled: boolean } | { readonly ok: false; readonly message: string } {
  if (!isObject(body) || Object.keys(body).length !== 1 || typeof body.enabled !== "boolean") return { ok: false, message: "the body is exactly {enabled: true | false}" };
  return { ok: true, enabled: body.enabled };
}

/** An unattended start's deps: the update's, plus whether the owner paused the kernel. */
export interface UnattendedDeps extends PluginUpdateDeps {
  readonly paused: () => boolean;
}

/** What one tick of the unattended update did. */
/** `blocked`: work that runs now stands in the way (`updateCheck`, which reads every saved project). */
export type UnattendedOutcome =
  | { readonly kind: "off" }
  | { readonly kind: "not_now"; readonly reason: string; readonly blocked?: true }
  | { readonly kind: "started"; readonly run: UpdateRun; readonly done: Promise<UpdateRun> };

interface EndedEvent {
  readonly at: string;
  readonly by: string;
  readonly state: string;
  readonly marketplace: string | null;
}

function lastEnded(store: Store, by?: UpdateStartedBy): EndedEvent | undefined {
  const rows = store
    .prepare<[string], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? ORDER BY id DESC LIMIT 50")
    .all(UPDATE_ENDED_EVENT);
  for (const r of rows) {
    try {
      const p = JSON.parse(r.payload_json) as Record<string, unknown>;
      const e: EndedEvent = { at: r.at, by: String(p.by), state: String(p.state), marketplace: typeof p.marketplace === "string" ? p.marketplace : null };
      if (by === undefined || e.by === by) return e;
    } catch {
      // A row this module did not write: skipped.
    }
  }
  return undefined;
}

/** Attempts that did not install: the next unattended one waits `UNATTENDED_RETRY_MS`. */
const BACKOFF_STATES: ReadonlySet<string> = new Set(["failed", "unchanged"]);

const ms = (iso: string): number => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
};

/**
 * D66: one tick of the unattended update. Off (the default) it reads nothing else and does nothing. On, it starts the
 * same update as the owner's click (`startPluginUpdate`, `by: unattended`, newer releases only) at a safe point, when
 * the local marketplace copy offers a newer release than the installed one (pending) or, with nothing pending, when the
 * last update or the switch is `UNATTENDED_REFRESH_MS` old (the marketplace refresh finds a newer one). Never while the
 * kill switch is engaged, the kernel is paused, an update runs, or `updateCheck` names a blocker: a pending update
 * waits there for the next safe point. When it ends it notifies the owner of what it installed and why, or once per
 * version of a failure.
 */
export function unattendedUpdateDue(deps: UnattendedDeps): UnattendedOutcome {
  const setting = readUnattendedUpdate(deps.store.dataDir);
  if (!setting.enabled) return { kind: "off" };
  if (deps.killSwitchEngaged()) return { kind: "not_now", reason: "the kill switch is engaged" };
  if (deps.paused()) return { kind: "not_now", reason: "the kernel is paused" };
  if (RUNS.get(deps.store)?.state === "running") return { kind: "not_now", reason: "an update is already running" };
  const paths = pathsOf(deps);
  const installed = readInstalledVersion(paths.installed).version;
  if (installed === null) return { kind: "not_now", reason: "the installed version can't be read" };
  const offered = readMarketplaceVersion(paths.marketplace).version;
  const pending = offered !== null && isNewerRelease(installed, offered) ? offered : null;
  const nowMs = deps.now().getTime();
  if (pending !== null) {
    const mine = lastEnded(deps.store, "unattended");
    if (mine !== undefined && BACKOFF_STATES.has(mine.state) && nowMs - ms(mine.at) < UNATTENDED_RETRY_MS) {
      return { kind: "not_now", reason: `the last unattended attempt ${mine.state}; the next retry is ${UNATTENDED_RETRY_MS / 60_000} minutes after it` };
    }
  } else {
    const last = lastEnded(deps.store);
    const since = Math.max(ms(setting.set_at ?? ""), last === undefined ? 0 : ms(last.at));
    if (nowMs - since < UNATTENDED_REFRESH_MS) return { kind: "not_now", reason: "nothing pending, and the marketplace was refreshed within the hour" };
  }
  const check = updateCheck(deps.store, deps.workspaces(), deps.readRunState);
  if (check.blockers.length > 0) return { kind: "not_now", reason: `not a safe point: ${check.blockers.map((b) => b.text).join("; ")}`, blocked: true };
  const started = startPluginUpdate(deps, { by: "unattended", newerOnly: true, pending });
  if (!started.ok) return { kind: "not_now", reason: started.message };
  const done = started.done.then((run) => {
    try {
      notifyUnattended(deps.store, run, setting, check.waiting, deps.now());
    } catch {
      // The events above already record the update; a notification that can't be written is not retried.
    }
    return run;
  });
  return { kind: "started", run: started.run, done };
}

function waitingLines(waiting: readonly UpdateWaitingRuns[]): string[] {
  return waiting.flatMap((w) => [
    ...w.lanes_awaiting_input.map((l) => `- ${w.path}: lane ${l} awaits your answer; it relaunches on the version installed then`),
    ...w.paused.map((r) => `- ${w.path}: paused run ${r}`),
    ...w.stranded.map((r) => `- ${w.path}: stranded run ${r}`),
    ...w.lanes_parked.map((l) => `- ${w.path}: lane ${l} is parked, waiting on its run's coordinator; it carries on on the version installed then`),
  ]);
}

function notifyUnattended(store: Store, run: UpdateRun, setting: UnattendedUpdateSetting, waiting: readonly UpdateWaitingRuns[], now: Date): void {
  const why = `Installed because unattended updates are on (you switched them on ${setting.set_at ?? "earlier"}; D66) and the marketplace offered ${run.marketplace ?? "a newer version"}. It ran at a safe point: nothing was running in a saved workspace.`;
  if (run.state === "updated") {
    const lines = waitingLines(waiting);
    const body = [
      why,
      `The same two commands as Update Loomwright ran: ${UPDATE_COMMANDS.join(", then ")}.`,
      cockpitLine(run.after ?? "(unknown)", run.cockpit ?? { effects: run.pinned === true ? "pinned" : "unread", sections: "unchecked" }),
      ...(lines.length === 0 ? [] : ["Waiting work that resumes on the new version (Loomwright resumes it, not Studio):", ...lines]),
      ...(run.note?.path == null ? [] : [`What changed: ${run.note.path}`]),
    ].join("\n");
    recordNotification(store, { source: UPDATE_NOTIFICATION_SOURCE, title: `Loomwright updated on its own: ${run.before ?? "(unknown)"} → ${run.after ?? "(unknown)"}`, body: clip(body) }, now);
    return;
  }
  if (!BACKOFF_STATES.has(run.state)) return;
  // Once per version: an earlier unattended failure at the same marketplace version already told the owner.
  const sameBefore = store
    .prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id DESC LIMIT 50")
    .pluck()
    .all(UPDATE_ENDED_EVENT)
    .slice(1)
    .some((p) => {
      try {
        const e = JSON.parse(p) as Record<string, unknown>;
        return e.by === "unattended" && typeof e.state === "string" && BACKOFF_STATES.has(e.state) && e.marketplace === run.marketplace;
      } catch {
        return false;
      }
    });
  if (sameBefore) return;
  const body = [`Unattended updates are on, and the update to ${run.marketplace ?? "a newer version"} did not install: ${run.message ?? run.state}.`, `It retries every ${UNATTENDED_RETRY_MS / 60_000} minutes at a safe point; Update Loomwright on the Loomwright page shows each command's output.`].join("\n");
  recordNotification(store, { source: UPDATE_NOTIFICATION_SOURCE, title: `Loomwright did not update on its own (${run.before ?? "(unknown)"} → ${run.marketplace ?? "(unknown)"})`, body: clip(body) }, now);
}

const MAX_BODY = 3_000;
const clip = (text: string): string => (text.length > MAX_BODY ? `${text.slice(0, MAX_BODY - 1)}…` : text);
