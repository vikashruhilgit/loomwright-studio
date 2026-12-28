// On a PC a boxed session and work outside a box never have the same project at the same time (D259, the owner on
// 2026-12-28: "No, for now"). A Loomwright run has no box yet, and the box is only meant to hold where nothing works
// beside it without one. So the later one waits for the first.
//
// Nothing waits on a Mac (`Fence.alone`).
import { gitDirsOf } from "../fence/git-dirs.js";
import { liveLanesOf } from "../loomwright/lanes.js";
import { openLaneRuns } from "../loomwright/lane-watch.js";
import { isInsideResolved, resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { AdmissionRefusedError, PROJECT_BUSY, projectBusyWords } from "./types.js";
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

export function projectBusy(other: ProjectWork, now: Date): AdmissionRefusedError {
  const words = `Waits for ${other.who} to finish in this project, then starts by itself. On a PC, a crew member and a Loomwright run don't work in one project at the same time, for now.`;
  return new AdmissionRefusedError(PROJECT_BUSY, new Date(now.getTime() + PROJECT_BUSY_RETRY_MS).toISOString(), `${PROJECT_BUSY}: ${words}`);
}

/** A program that still runs for the conversation that began with session `root`. */
export interface RunningFor {
  readonly root: number;
  readonly kind: WorkKind;
}

// Every program a session starts carries the session's folder in its environment, also one that outlives the session:
// a lane, a long step, a server somebody forgot. One in a box has its own numbering of programs, and the box itself
// stands outside with the same environment.
const LOOK = `mine=$(readlink /proc/self/ns/pid)
grep -zoaHE 'loomwright-state/session-[0-9]+$' /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | while IFS=: read -r file is; do
  its=$(readlink "\${file%environ}ns/pid") || continue
  if [ "$its" = "$mine" ] && [ "$(readlink "\${file%environ}exe")" != /usr/bin/bwrap ]; then echo "open \${is##*-}"; else echo "box \${is##*-}"; fi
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

/** The lanes of `store`'s runs that wait for an answer: nothing runs for them, but the answer starts them again. */
export function waitingLanes(store: Store): ProjectWork[] {
  return openLaneRuns(store).flatMap((r) =>
    (liveLanesOf(r.checkout, r.parent_run_id) ?? []).some((l) => l.state !== "running") ? [{ kind: "open" as const, folders: projectFolders(r.checkout), who: `Loomwright run ${r.parent_run_id}, which waits for an answer,` }] : [],
  );
}

/**
 * `start`, tried again until its project is free, for a start with no queue behind it. `onWait` gets the words for the
 * owner and answers whether it is still wanted. Any other refusal ends it.
 */
export async function startWhenFree<T>(start: () => Promise<T>, onWait: (words: string) => boolean, retryMs = PROJECT_BUSY_RETRY_MS): Promise<T> {
  for (;;) {
    try {
      return await start();
    } catch (err) {
      const words = err instanceof AdmissionRefusedError ? projectBusyWords(err.message) : undefined;
      if (words === undefined || !onWait(words)) throw err;
      await new Promise((done) => setTimeout(done, retryMs).unref());
      // Asked again right before the next try: the owner may have stopped it meanwhile.
      if (!onWait(words)) throw err;
    }
  }
}
