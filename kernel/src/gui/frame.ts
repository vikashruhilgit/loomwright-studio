// The `gui` feature's `frame` part (D338): what the Frame page needs before anything can be made.
//
//   GET  /frame           {install, commands, run}: whether Frame is installed, and the install that runs or ran last
//   POST /frame/install   the owner's Install Frame: Claude Code's own two plugin commands, in order
//
// The part also carries the Library's routes (`./frame-library.ts`, D339) and those that make a still (`./frame-make.ts`, D341).
//
// Studio never looks inside Frame's files. It reads Claude Code's record of installed plugins for `frame@atelier`'s
// user-scope entry, as it does for Loomwright (D32). That format is Claude Code's own, so a shape this file doesn't know
// is `unreadable` with a reason, never "not installed".
//
// The install is D62's pattern: the press is the consent, the arguments are the constants below, `claude` is an absolute
// path run without a shell, and the environment carries no credential. A session can't press it. It never starts, and never goes
// on to its second command, while the kill switch is engaged or while Loomwright's own update runs, since both write the same record.
//
// State: the current or last install is in memory. A kernel stopped halfway loses only that; whether Frame is there is
// read again from disk each time.
import { homedir } from "node:os";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { defaultInstalledPluginsPath } from "../loomwright/active-install.js";
import { MARKETPLACE_UPDATE_ARGS, UPDATE_STEP_TIMEOUT_MS, resolveClaudeBinary, runClaudeCommand, updateEnv } from "../loomwright/plugin-update.js";
import type { UpdateRunner } from "../loomwright/plugin-update.js";
import { OTHER_INSTALLS, currentUpdateRun } from "../loomwright/update-state.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { FRAME_PLUGIN, readFrameInstall } from "./frame-install.js";
import type { FrameInstall } from "./frame-install.js";
import { frameDesk } from "./frame-ask.js";
import { createFrameLibraryRoutes } from "./frame-library.js";
import { createFrameMakeRoutes, openMaking } from "./frame-make.js";
import type { GuiPart } from "./types.js";

export const FRAME_INSTALL_ARGS: readonly string[] = Object.freeze(["plugin", "install", FRAME_PLUGIN]);
const STEPS: readonly (readonly string[])[] = Object.freeze([MARKETPLACE_UPDATE_ARGS, FRAME_INSTALL_ARGS]);
/** The two commands as the page shows them before the press. */
export const FRAME_COMMANDS: readonly string[] = Object.freeze(STEPS.map((args) => `claude ${args.join(" ")}`));

export interface FrameInstallStep {
  readonly command: string;
  readonly exit: number | null;
  readonly output: string;
}

export interface FrameInstallRun {
  readonly state: "running" | "installed" | "failed";
  readonly started_at: string;
  readonly finished_at: string | null;
  readonly steps: readonly FrameInstallStep[];
  readonly message: string | null;
}

export interface FrameView {
  readonly install: FrameInstall;
  readonly commands: readonly string[];
  readonly run: FrameInstallRun | null;
  /** The idea that is being made, or waits for the owner's press (D341). */
  readonly making: number | null;
}

export interface FrameDeps {
  readonly installedPluginsPath?: string;
  readonly home?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly isExecutable?: (path: string) => boolean;
  /** Tests give one: the real commands are never run by a test. */
  readonly runner?: UpdateRunner;
}

const isObject = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

const RUNS = new WeakMap<Store, FrameInstallRun>();

const refused = (status: number, error: string, message: string): ContributedRouteResponse => ({ status, body: { error, message } });

/** The part's two routes over `deps` (the real machine's by default). */
export function createFrameRoutes(deps: FrameDeps = {}): readonly ContributedRoute[] {
  const home = deps.home ?? homedir();
  const file = deps.installedPluginsPath ?? defaultInstalledPluginsPath(home);
  const view = (store: Store): FrameView => ({ install: readFrameInstall(file), commands: FRAME_COMMANDS, run: RUNS.get(store) ?? null, making: openMaking(store) });

  const install = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    const { store, now } = req;
    if (req.caller?.client === "session") return refused(403, "session_refused", "Install Frame is the owner's: a session can't install a plugin");
    if (req.body !== undefined && !(isObject(req.body) && Object.keys(req.body).length === 0)) return refused(400, "invalid_body", "send no body");
    if (RUNS.get(store)?.state === "running") return refused(409, "install_running", "Frame is already being installed");
    const before = readFrameInstall(file);
    if (before.state === "installed") return refused(409, "already_installed", "Frame is already installed");
    if (before.state === "off") return refused(409, "switched_off", "Frame is installed, and switched off in Claude's plugin settings");
    // A record nobody can read is not one to add to.
    if (before.state === "unreadable") return refused(409, "plugins_unreadable", before.reason ?? "the list of installed plugins can't be read");
    if (currentUpdateRun(store)?.state === "running") return refused(409, "update_running", "Loomwright is being updated: try again when it is done");
    if (req.killSwitch?.state().engaged !== false) return refused(409, "kill_switch_engaged", "everything is stopped: nothing starts until you resume");
    const env = deps.env ?? process.env;
    const binary = resolveClaudeBinary(env, home, deps.isExecutable);
    if (binary === null) return refused(409, "claude_not_found", "no claude command was found on this computer");

    let run: FrameInstallRun = { state: "running", started_at: now().toISOString(), finished_at: null, steps: [], message: null };
    const set = (patch: Partial<FrameInstallRun>): void => {
      run = { ...run, ...patch };
      RUNS.set(store, run);
    };
    set({});
    OTHER_INSTALLS.add(store);
    appendEvent(store, "frame_install_started", NO_REF, {}, run.started_at);
    void (async (): Promise<string | null> => {
      for (const args of STEPS) {
        // The step before can take minutes, so the kill switch is asked again. Loomwright's update can't start meanwhile (`OTHER_INSTALLS`).
        if (req.killSwitch?.state().engaged !== false) return "everything was stopped before it was done";
        const command = `claude ${args.join(" ")}`;
        const r = await (deps.runner ?? runClaudeCommand)(binary, args, { env: updateEnv(env), timeoutMs: UPDATE_STEP_TIMEOUT_MS });
        set({ steps: [...run.steps, { command, exit: r.exit, output: r.spawn_error === null ? r.output : `${r.output}\n(could not start: ${r.spawn_error})`.trim() }] });
        if (r.exit !== 0) return `${command} ${r.timed_out ? "took too long" : "did not work"}`;
      }
      return readFrameInstall(file).state === "installed" ? null : "both commands ran, and Frame still isn't in the list of installed plugins";
    })()
      .catch((err: unknown) => `the install stopped: ${err instanceof Error ? err.message : String(err)}`)
      .then((message) => {
        OTHER_INSTALLS.delete(store);
        set({ state: message === null ? "installed" : "failed", message, finished_at: now().toISOString() });
        try {
          appendEvent(store, "frame_install_ended", NO_REF, { state: run.state, message }, run.finished_at ?? run.started_at);
        } catch {
          // A closed store (the kernel stopping) loses only the event.
        }
      });
    return { status: 202, body: view(store) };
  };

  return Object.freeze([
    { method: "GET", path: "/frame", handler: (req) => Promise.resolve({ status: 200, body: view(req.store) }) },
    { method: "POST", path: "/frame/install", handler: install },
  ] satisfies ContributedRoute[]);
}

export const frameRoutes = createFrameRoutes();

export const framePart: GuiPart = Object.freeze({ name: "frame", tools: Object.freeze([]), routes: Object.freeze([...frameRoutes, ...createFrameLibraryRoutes(), ...createFrameMakeRoutes(frameDesk())]), handlers: Object.freeze({}) });
