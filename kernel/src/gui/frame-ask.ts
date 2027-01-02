// How Studio asks Frame something (D339): its own program, found in the record of installed plugins, run without a shell
// in one folder under `~/Frame`, with no credential and a time limit. What was made is never worked out from its files.
import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { defaultInstalledPluginsPath } from "../loomwright/active-install.js";
import { updateEnv } from "../loomwright/plugin-update.js";
import { isNewerRelease } from "../loomwright/update-state.js";
import { locateFrame } from "./frame-install.js";
import type { FrameInstall } from "./frame-install.js";

/** Everything Frame makes is under this folder in the owner's home. */
export const FRAME_HOME = "Frame";
/** What belongs to no film or series. A project's folder can't get this name: theirs have no space. */
export const SHARED_DIR = "Everything else";
/** The first Frame that answers `status --json` and `show --json`, and takes `--sha` with an approval. */
export const FIRST_LISTING_VERSION = "0.5.0";
/** The first Frame that gives a viewer a copy it can open, however large the picture (`brief --json`). */
export const FIRST_COPYING_VERSION = "0.7.0";
/** The form of its answers this file knows. */
export const ANSWER_FORMAT = 1;
export const TIMEOUT_MS = 15_000;
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

/** Whether Frame could be asked what it made. `old`: an installed Frame from before it could answer. `failed`: it was asked, and `reason` says what went wrong. */
export interface FrameMade {
  readonly state: "ok" | "old" | "failed" | Exclude<FrameInstall["state"], "installed">;
  readonly version: string | null;
  readonly reason: string | null;
}

/** `text` is what it printed, also when it failed: Frame says there why it stopped. */
export type FrameRunner = (program: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs?: number) => Promise<{ readonly ok: boolean; readonly text: string; readonly reason: string }>;

export interface FrameAskDeps {
  readonly home?: string;
  readonly installedPluginsPath?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly runner?: FrameRunner;
  /** The computer's Trash, or null where Studio can't use one. A test gives its own. */
  readonly trash?: string | null;
}

export const isObject = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Runs Frame in one folder. Only what it prints on its own output is read. */
export const runFrame: FrameRunner = (program, args, cwd, env, timeoutMs = TIMEOUT_MS) =>
  new Promise((done) => {
    const child = execFile(program, [...args], { cwd, env, timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: MAX_ANSWER_BYTES, encoding: "utf8", shell: false }, (err, stdout) => {
      if (err === null) return done({ ok: true, text: stdout, reason: "" });
      const e = err as { readonly code?: unknown; readonly killed?: boolean };
      done({ ok: false, text: stdout, reason: e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "its answer was too long" : e.killed === true ? "it took too long" : typeof e.code === "number" ? `it stopped with code ${e.code}` : "it could not be started" });
    });
    child.stdin?.end();
  });

/** Frame's answer as an object in the form this Studio knows, or what is wrong with it. */
export function answerOf(text: string): Readonly<Record<string, unknown>> | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return "its answer is not JSON";
  }
  if (!isObject(value) || typeof value.format !== "number") return "its answer has no format";
  return value.format === ANSWER_FORMAT ? value : `it answers in format ${value.format}, and this Studio reads format ${ANSWER_FORMAT}`;
}

/** A real folder, not a link to one. */
export function isRealDir(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

export interface FrameDesk {
  readonly home: string;
  /** Its name in the home folder. */
  readonly rootName: string;
  /** `~/Frame`. */
  readonly root: string;
  isThere(dir: string): boolean;
  /** Frame's program, or why it can't be asked. */
  asker(): { readonly program: string; readonly version: string } | FrameMade;
  /** `dir` is under `~/Frame`. Null: a question about no folder, asked outside it. */
  run(program: string, dir: string | null, args: readonly string[], timeoutMs?: number): ReturnType<FrameRunner>;
}

export function frameDesk(deps: FrameAskDeps = {}): FrameDesk {
  const home = deps.home ?? homedir();
  const plugins = deps.installedPluginsPath ?? defaultInstalledPluginsPath(home);
  const root = join(home, FRAME_HOME);
  return {
    home,
    rootName: FRAME_HOME,
    root,
    isThere: (dir) => isRealDir(root) && isRealDir(join(root, dir)),
    asker() {
      const { install, program } = locateFrame(plugins);
      const { state, version, reason } = install;
      if (state !== "installed") return { state, version, reason };
      if (version === null || program === null || (version !== FIRST_LISTING_VERSION && !isNewerRelease(FIRST_LISTING_VERSION, version))) return { state: "old", version, reason: null };
      return { program, version };
    },
    run(program, dir, args, timeoutMs) {
      const path = dir === null ? tmpdir() : join(root, dir);
      return (deps.runner ?? runFrame)(program, args, path, { ...updateEnv(deps.env ?? process.env), FRAME_PROJECT: path }, timeoutMs);
    },
  };
}
