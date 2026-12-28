// On a PC a boxed session and work outside a box never have the same project at the same time (D259, the owner on
// 2026-12-28: "No, for now"). A Loomwright run has no box yet, and the box is only meant to hold where nothing works
// beside it without one. So the later one waits for the first.
//
// Nothing waits on a Mac (`Fence.alone`).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { retiredRunIds } from "../automate/retired-runs.js";
import { gitDirsOf } from "../fence/git-dirs.js";
import { openLaneRuns } from "../loomwright/lane-watch.js";
import { isInsideResolved, resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { AdmissionRefusedError, PROJECT_BUSY } from "./types.js";
import { execWorkSync } from "./work-user.js";

/** How long until a held start is tried again. */
export const PROJECT_BUSY_RETRY_MS = 30_000;
const LOOK_WITHIN_MS = 5_000;

/** `box`: in a box of its own. `open`: can start programs, and no box is around them. */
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

const WHY = "On a PC, a session in a closed box and work without one, such as a Loomwright run, take turns in a project for now.";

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
}

// Every program a session starts carries the session's folder in its environment (a lane: one inside it), also one that
// outlives the session: a lane, a long step, a server somebody forgot. One in a box has its own numbering of programs,
// and the box itself stands outside with the same environment.
const LOOK = `mine=$(readlink /proc/self/ns/pid)
grep -zoaHE 'loomwright-state/session-[0-9]+(/[^/]*)?$' /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | while IFS=: read -r file is; do
  is=\${is#*/session-}; is=\${is%%/*}
  its=$(readlink "\${file%environ}ns/pid") || continue
  if [ "$its" = "$mine" ] && [ "$(readlink "\${file%environ}exe")" != /usr/bin/bwrap ]; then echo "open $is"; else echo "box $is"; fi
done
echo looked`;

/** What Linux says is running for any session. Throws when it can't be told: "nothing" would be a guess. */
export function runningPrograms(exec: typeof execWorkSync = execWorkSync): RunningFor[] {
  const lines = exec("/bin/bash", ["-c", LOOK], { encoding: "utf8", timeout: LOOK_WITHIN_MS, stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n");
  if (lines.pop() !== "looked") throw new Error("Linux didn't say which programs run");
  return [...new Set(lines)].flatMap((l) => {
    const m = /^(open|box) (\d+)$/.exec(l);
    return m === null ? [] : [{ kind: m[1] as WorkKind, root: Number(m[2]) }];
  });
}

/**
 * The parallel runs that are not finished. One holds its project also while nothing of it runs: an answer, a button or
 * Loomwright itself can start its lanes again at any moment. The owner's Retire ends that.
 */
export function openRuns(store: Store): ProjectWork[] {
  return openLaneRuns(store)
    .filter((r) => existsSync(join(r.checkout, ".supervisor", "automate", `${r.parent_run_id}.md`)) && !retiredRunIds(store, r.checkout).has(r.parent_run_id))
    .map((r) => ({ kind: "open", folders: projectFolders(r.checkout), who: `Loomwright run ${r.parent_run_id}`, or: "If you don't need that run any more, retire it." }));
}
