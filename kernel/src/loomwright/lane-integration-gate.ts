// The parallel coordinator's lane-integration merge (2026-12-12, run automate-2026-12-09-005520, session 499, events
// 111967 / 111970 / 112019). For a lane held `serialize --after <other lane>`, Loomwright's `lane-scope-decide` fetches the
// other lane's exact PR head into the held lane's checkout and prints, rather than runs, the merge (its AG6 guard: no lane
// subcommand merges): `integrate — … in <lane dir> run the next line … then re-run this command`, then
// `git merge --no-ff <sha> -m "Merge lane …"` (`automate-lanes.d/scope.sh`, Loomwright 18.16.1). The session gate's 25c
// confinement refused it twice over (the lane is a clone beside the checkout, not one of its worktrees; the operand is a
// commit, not a local branch), so a serialized lane could never be released without the owner.
//
// Admitted here for the coordinator alone, as exactly `git -C <lane dir> merge --no-ff <40-hex sha> -m <message>`, where
// `<lane dir>` is a live lane of a run this session coordinates: a resume's own run (`runLaunchOf`) or a run the lane
// watch or the launch linked to this session (`lane_runs.coordinator_session`, unsettled; D82, `./coordinator-link.ts`), and the lane row is in that run's `.lanes`
// table under the same path. No other git verb, option or directory is widened; a merge bringing tracked run state is
// refused as any merge is (`refTracksRunState`).
import type { Store } from "../store/store.js";
import { runLaunchOf } from "../automate/run-sessions.js";
import { isRunId } from "../automate/run-state.js";
import { splitGitC } from "../sessions/run-confinement.js";
import { parseBashCommand } from "../sessions/shell-words.js";
import { linkedCoordinatorOf, linkedRunsOf } from "./coordinator-link.js";
import { isLaneDirOf, readLaneTable } from "./lanes.js";
import type { CheckoutConfinement } from "./run-state-checkout.js";
import { physicalPath, refTracksRunState } from "./run-state-checkout.js";

/** A full commit id as `lane-scope-decide` prints it (it refuses any PR head that is not exactly 40 hex). */
const FULL_SHA = /^[0-9a-f]{40}$/;

/** Lane table states whose checkout is gone or no longer the run's (`automate-lanes.sh`'s removal and defer). */
const ENDED_LANE_STATES: ReadonlySet<string> = new Set(["removed", "abandoned"]);

/**
 * The `-C` directory and commit of `command` when it is exactly `git -C <dir> merge --no-ff <sha> -m <message>` (the
 * `--no-ff` and the `-m <message>` pair in either order, each once, one literal 40-hex operand, nothing else), else
 * `undefined`. Pure.
 */
export function laneIntegrationForm(command: string): { readonly dir: string; readonly sha: string } | undefined {
  const parsed = parseBashCommand(command);
  if (parsed.kind !== "words") return undefined;
  const split = splitGitC(parsed.words);
  if (split.kind !== "split" || split.words[1] !== "merge") return undefined;
  const rest = split.words.slice(2);
  let noFf = 0;
  let messages = 0;
  const operands: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const w = rest[i] as string;
    if (w === "--no-ff") noFf += 1;
    else if (w === "-m") {
      if (rest[i + 1] === undefined) return undefined;
      messages += 1;
      i += 1;
    } else operands.push(w);
  }
  const sha = operands[0];
  if (noFf !== 1 || messages !== 1 || operands.length !== 1 || sha === undefined || !FULL_SHA.test(sha)) return undefined;
  return { dir: split.dir, sha };
}

/** The parallel runs `sessionId` coordinates in `checkout`: its resume's run, and every unsettled run linked to it. */
function coordinatedRuns(store: Store, sessionId: number, checkout: string): string[] {
  const runs = new Set<string>();
  const launch = runLaunchOf(store, sessionId);
  // A resume's own run, until a link names another session: a newer coordinator's link replaces it (D82).
  if (launch !== undefined && launch.run.kind === "resume" && isRunId(launch.run.run_id)) {
    const linked = linkedCoordinatorOf(store, checkout, launch.run.run_id);
    if (linked === undefined || linked === sessionId) runs.add(launch.run.run_id);
  }
  // D82: every coordinator session the kernel starts is linked at its start (`./coordinator-link.ts`), a relay's included.
  for (const row of linkedRunsOf(store, sessionId, checkout)) if (isRunId(row.parentRunId)) runs.add(row.parentRunId);
  return [...runs];
}

/**
 * The session gate's confinement answer for a parallel coordinator's lane-integration merge, or `undefined` when
 * `command` is not that form or `<dir>` is not a live lane of a run this session coordinates (the caller then confines
 * it as any `git -C`, which refuses it). `ok` runs git in the lane; a commit whose tree tracks run state is
 * `loomwright_run_state`, as for any merge.
 */
export function coordinatorLaneMerge(
  command: string,
  hookCwd: unknown,
  store: Store,
  sessionId: number,
  checkout: () => unknown,
): CheckoutConfinement | undefined {
  const form = laneIntegrationForm(command);
  if (form === undefined) return undefined;
  const root = checkout();
  if (typeof root !== "string" || !root.startsWith("/") || typeof hookCwd !== "string" || !hookCwd.startsWith("/")) return undefined;
  // Both sides resolved on disk, segment by segment, as the gate resolves every `-C` directory.
  const lane = physicalPath(hookCwd, form.dir);
  const realRoot = physicalPath("/", root);
  for (const runId of coordinatedRuns(store, sessionId, root)) {
    if (!isLaneDirOf(lane, realRoot, runId)) continue;
    const rows = readLaneTable(root, runId) ?? [];
    const row = rows.find((r) => r.path.startsWith("/") && physicalPath("/", r.path) === lane);
    if (row === undefined || (row.state !== null && ENDED_LANE_STATES.has(row.state))) continue;
    if (refTracksRunState(lane, form.sha)) return { kind: "deny", reason: "loomwright_run_state" };
    return { kind: "ok", gitCwd: lane };
  }
  return undefined;
}
