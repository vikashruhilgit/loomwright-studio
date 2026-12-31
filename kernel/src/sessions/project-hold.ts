// On a PC a crew session in its box and a Loomwright run never have the same project at the same time (D259, the owner
// on 2026-12-28: "No, for now"). A run has a box too since D321, the project's own, but in one project the two would work
// on the same files, and the crew's box is only meant to hold where nothing else does. So the later one waits for the first.
//
// Nothing waits on a Mac (`Fence.alone`).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isRunRetired } from "../automate/retired-runs.js";
import { gitDirsOf } from "../fence/git-dirs.js";
import { openLaneRuns } from "../loomwright/lane-watch.js";
import { isInsideResolved, resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { AdmissionRefusedError, PROJECT_BUSY } from "./types.js";
import { execWorkSync } from "./work-user.js";

/** How long until a held start is tried again. */
export const PROJECT_BUSY_RETRY_MS = 30_000;
const LOOK_WITHIN_MS = 5_000;

/** `box`: a session in a box of its own. `open`: Loomwright's work, in the project's box, or anything that has no box. */
export type WorkKind = "box" | "open";

export interface ProjectWork {
  readonly kind: WorkKind;
  /** The folders it works in: where it runs, the top of its checkout and the git folder all worktrees share. */
  readonly folders: readonly string[];
  /** Who it is, as the owner reads it. */
  readonly who: string;
  /** What else ends it, for the owner. */
  readonly or?: string;
}

export function projectFolders(cwd: string): string[] {
  const git = gitDirsOf(cwd);
  return [...new Set([resolvedPath(cwd), ...(git === undefined ? [] : [git.top, git.common].map(resolvedPath))])];
}

const together = (a: readonly string[], b: readonly string[]): boolean => a.some((x) => b.some((y) => isInsideResolved(x, y) || isInsideResolved(y, x)));

/** The first work of the other kind in the same project. */
export function inTheWay(mine: Pick<ProjectWork, "kind" | "folders">, others: Iterable<ProjectWork>): ProjectWork | undefined {
  for (const o of others) if (o.kind !== mine.kind && together(mine.folders, o.folders)) return o;
  return undefined;
}

const WHY = "On a PC, a session in a closed box of its own and other work, such as a Loomwright run, take turns in a project for now.";

export const UNSEEN = "work that Studio can't see right now";

/** For what the owner starts by hand and nothing starts again. */
export const notNow = (other: ProjectWork): string => `Not now: ${other.who} is still at work in this project. Try again when that has finished. ${WHY}`;

export function projectBusy(other: ProjectWork, now: Date): AdmissionRefusedError {
  const words = `Waits for ${other.who} to finish in this project, then starts by itself.${other.or === undefined ? "" : ` ${other.or}`} ${WHY}`;
  return new AdmissionRefusedError(PROJECT_BUSY, new Date(now.getTime() + PROJECT_BUSY_RETRY_MS).toISOString(), `${PROJECT_BUSY}: ${words}`);
}

/** A program that still runs for the conversation that began with session `root`. */
export interface RunningFor {
  readonly root: number;
  readonly kind: WorkKind;
  /** `open`, and in the project's box. */
  readonly inProjectBox?: true;
}

// Whose is a program? What it says of itself counts only outside a box, where Studio started it or a run did.
// - A box is known by what nothing inside it can change: the box's own process, which stands outside, and what Linux says
//   is mounted in it. So nothing in a box can speak for another session, or hide the box.
// - A project's box (D321) is known the same way: only it has `PROJECT_BOX_MARK` mounted. Its own process outside says so
//   in its environment, which nothing inside can reach. What is in it is a run's, so it counts as `open`.
// - Outside, every program a session starts carries the session's folder in its environment (a lane: one inside it), also
//   one that outlives the session: a lane, a long step, a server somebody forgot. Such a program can change that (D259).
const SESSION = "loomwright-state/session-";
/** What only a project's box has mounted, in Studio's folder: nothing inside can mount or unmount. */
export const PROJECT_BOX_MARK = "in-project-box";
/** In the environment of what enters a project's box (`windows/linux/files/opt/studio/project-box`). */
const PROJECT_BOX_ENV = "STUDIO_PROJECT_BOX";
/** So many programs that their list is longer than this: then it isn't read, and that is no "nothing". */
const MAX_LIST = 64 * 1024 * 1024;

/**
 * Which programs there are, in which numbering, which of them are a box's own process, and which session's folder is
 * mounted there. `$1`: the pattern. Nothing a program could choose is printed, such as its path: it could look like a line.
 */
const LIST = `find /proc/[0-9]*/ns/pid -maxdepth 0 -printf '%p:%l\\n' 2>/dev/null
find /proc/[0-9]*/exe -maxdepth 0 -lname /usr/bin/bwrap -printf '%p:\\n' 2>/dev/null
grep -sHoE "$1" /proc/[0-9]*/mountinfo
echo "looked $$"`;
/** What the programs `$2`… carry. */
const CARRY = `list() { for p; do echo "/proc/$p/environ"; done; }
is=$1; shift
list "$@" | xargs -r grep -szoaHE "$is" | tr '\\0' '\\n'
echo "looked $$"`;

const exactly = (path: string): string => path.replace(/[^\w/-]/g, "\\$&");
const numberIn = (text: string): number => Number(/^\d+/.exec(text.slice(text.indexOf(SESSION) + SESSION.length))?.[0]);

/** What Linux says is running for any session. Throws when it can't be told: "nothing" would be a guess. */
export function runningPrograms(dataDir: string, exec: typeof execWorkSync = execWorkSync): RunningFor[] {
  /** What it printed for each program, and the number of the shell that looked. */
  const ask = (script: string, ...args: string[]): { readonly me: string; readonly said: [pid: string, what: string, says: string][] } => {
    const lines = exec("/bin/bash", ["-c", script, "look", ...args], { encoding: "utf8", timeout: LOOK_WITHIN_MS, maxBuffer: MAX_LIST, stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n");
    const me = /^looked (\d+)$/.exec(lines.pop() ?? "")?.[1];
    if (me === undefined) throw new Error("Linux didn't say which programs run");
    const said = lines.flatMap((l) => {
      const m = /^\/proc\/(\d+)\/([\w/]+):(.*)$/.exec(l);
      return m === null ? [] : [m.slice(1) as [string, string, string]];
    });
    return { me, said };
  };
  const folder = `${exactly(join(dataDir, SESSION))}[0-9]{1,15}`;
  const { me, said } = ask(LIST, ` (/|(/ )?(${folder}|${exactly(join(dataDir, PROJECT_BOX_MARK))})) `);
  const of = (what: string): Map<string, string> => new Map(said.filter((s) => s[1] === what).map(([pid, , says]) => [pid, says]));
  const [numbering, boxes] = [of("ns/pid"), of("exe")];
  const mounted = new Map<string, Set<number>>();
  const inProject = new Set<string>();
  for (const [pid, what, says] of said) {
    if (what !== "mountinfo") continue;
    const sessions = mounted.get(pid) ?? new Set();
    if (says.includes(SESSION)) sessions.add(numberIn(says));
    else if (says.includes(PROJECT_BOX_MARK)) inProject.add(pid);
    mounted.set(pid, sessions);
  }
  const outside = numbering.get(me);
  // The shell that looks is there itself, or this is no list.
  if (outside === undefined || !mounted.has(me)) throw new Error("Linux didn't say which programs run");

  const found = new Map<string, RunningFor>();
  const add = (kind: WorkKind, root: number, inProjectBox = false): void => void found.set(`${kind} ${root} ${inProjectBox}`, { kind, root, ...(inProjectBox ? { inProjectBox: true as const } : {}) });
  for (const [pid, sessions] of mounted) {
    // All of the project's runs have their folder there: the newest is the one that stands for them.
    if (inProject.has(pid)) sessions.forEach((root) => root === Math.max(...sessions) && add("open", root, true));
    else for (const root of sessions) add("box", root);
  }
  // Another numbering with no session's folder mounted: a run made it, and not Studio. One whose mounts can't be read isn't
  // asked: for a box, its own process outside speaks.
  const speaking = [...numbering].flatMap(([pid, its]) => (its === outside || (!inProject.has(pid) && mounted.get(pid)?.size === 0) ? [pid] : []));
  const carried = ask(CARRY, `=${folder}(/[^/]*)?$|^${PROJECT_BOX_ENV}=1$`, ...speaking).said;
  const entering = new Set(carried.flatMap(([pid, , says]) => (says === `${PROJECT_BOX_ENV}=1` ? [pid] : [])));
  for (const [pid, , says] of carried) {
    if (!says.includes(SESSION)) continue;
    const boxed = entering.has(pid);
    add(!boxed && numbering.get(pid) === outside && boxes.has(pid) ? "box" : "open", numberIn(says), boxed);
  }
  return [...found.values()];
}

/**
 * The parallel runs that are not finished. One holds its project also while nothing of it runs: an answer, a button or
 * Loomwright itself can start its lanes again at any moment. The owner's Retire ends that.
 */
export function openRuns(store: Store): ProjectWork[] {
  return openLaneRuns(store)
    .filter((r) => existsSync(join(r.checkout, ".supervisor", "automate", `${r.parent_run_id}.md`)) && !isRunRetired(store, r.checkout, r.parent_run_id))
    .map((r) => ({ kind: "open", folders: projectFolders(r.checkout), who: `Loomwright run ${r.parent_run_id}`, or: "If you don't need that run any more, retire it." }));
}
