// D304: starting one lane again that Loomwright stopped for its setup, after the owner approved that setup. It is the
// lane's own way back, as the owner's Retry of a lane stopped on the network uses it (`./lane-network-retry.ts`):
//
//   lane-launch <lane> --owner-command <cmd> --resume-run <lane run>
//
// Loomwright checks the setup again when the lane starts, so a lane whose own files still differ stops again. A lane the
// owner stopped carries Loomwright's hold and isn't started: approving a setup is no word on that. Never throws.
import { killSwitchState } from "../api/kill-switch.js";
import { withoutGateOptout } from "./gate-optout-env.js";
import { isRunId } from "../automate/run-state.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { isLaneDirOf, laneProcAlive, laneScriptOf, psRead, realStopDeps, readLaneTable, readLanesOf, runScript } from "./lanes.js";
import type { PsRead, ScriptRun, StopLaneDeps } from "./lanes.js";
import { networkRetryOutcome } from "./lane-network-retry.js";
import { stopIfOwnerStopped } from "./lane-one-stop.js";
import { laneStopUnderWay, startedAfter, stopRunLanes } from "./lane-stops.js";
import { lanesStopSince } from "./lane-watch.js";
import type { LaneRunRow, LaneWatchSessions } from "./lane-watch.js";
import { pageRunRemoved } from "./removed-project.js";

/** The most time a lane's start gets. One that outlives its kernel has no such limit: when it takes longer than this, a Stop made before its lane is there misses it. */
export const LAUNCH_MS = 180_000;

export interface SetupLaneDeps {
  readonly run?: ScriptRun;
  readonly installOf: (checkout: string) => string;
  /** `SessionManager.laneCommandEnv` for the run's coordinator session. */
  readonly envOf: (sessionId: number) => NodeJS.ProcessEnv;
  readonly ps?: PsRead;
  readonly stop?: StopLaneDeps;
}

/** The folder of `lane` of run `runId`, or undefined when the run's own table names none inside its lanes folder. */
export function laneFolderOf(checkout: string, runId: string, lane: string): string | undefined {
  const row = readLaneTable(checkout, runId)?.find((t) => t.lane === lane);
  return row !== undefined && isLaneDirOf(row.path, checkout, runId) ? row.path : undefined;
}

/** `held`: Loomwright said it started nothing for now: the computer is busy, or the lane is on hold. `no`: it didn't start it, or wasn't asked. */
export type LaneRestart = "started" | "held" | "no";

/**
 * End `lane` when it was stopped while it was being started: a Stop then finds no process of it yet, and would leave the
 * one that comes. By now the lane table names it, so a Stop from here on finds it by itself. Answers whether it was stopped.
 */
async function stoppedMeanwhile(store: Store, run: LaneRunRow, lane: string, at: string, began: string, deps: SetupLaneDeps, now: () => Date): Promise<boolean> {
  const stop = deps.stop ?? realStopDeps;
  // One under way read the lanes before this start was through, and is written down when it ends.
  for (let work = laneStopUnderWay(store, run); work !== undefined; work = laneStopUnderWay(store, run)) await work;
  const all = lanesStopSince(store, run, at);
  if (all === undefined) return stopIfOwnerStopped(store, run, lane, deps.installOf(run.checkout), began, { now, stop });
  if (all.tried === null) return true;
  const sessions: Pick<LaneWatchSessions, "getSession"> = {
    getSession: (id) => store.prepare<[number], { status: string; loomwright_path: string | null; agent: string | null }>("SELECT status, loomwright_path, agent FROM sessions WHERE id = ?").get(id),
  };
  // The whole run was stopped, so the whole run is stopped once more, but for what the owner started since (while Stop all is on, that counts for nothing): a record of this lane alone would read as the run's.
  await stopRunLanes(store, sessions, run, all.mode, all.why, stop, { now, ...(killSwitchState(store).engaged ? {} : { spare: { after: all.tried, but: lane } }) });
  return true;
}

/**
 * The same look for a start that a kernel ended in the middle of: `wait`'s lane, begun at `began`. Loomwright's command can
 * outlive that kernel, so while its time lasts and the lane table names no process of it, there is no answer yet.
 * A process from after that time is not its own: the lane was started anew outside Studio, and is left alone. Throws when
 * the lane can't be looked at now. Answers what became of the start, or undefined to be asked again.
 */
export async function endStoppedOrphan(store: Store, workspace: number, wait: { readonly run_id: string; readonly lane: string }, began: string, deps: SetupLaneDeps, now: () => Date): Promise<"started" | "moved_on" | "not_started" | undefined> {
  const path = store.prepare<[number, number], string>("SELECT path FROM saved_workspaces WHERE id = ? UNION ALL SELECT path FROM removed_workspaces WHERE id = ? LIMIT 1").pluck().get(workspace, workspace);
  const run = path === undefined ? undefined : linkedRun(store, path, wait.run_id);
  if (run === undefined) return "not_started";
  if (ranSince(run.checkout, wait.run_id, wait.lane, began, LAUNCH_MS)) return "moved_on";
  const there = ranSince(run.checkout, wait.run_id, wait.lane, began, SAME_SECOND_MS);
  if (run.settled_at !== null) return there ? "started" : "moved_on";
  if (!there && now().getTime() - Date.parse(began) <= LAUNCH_MS) return undefined;
  const stopped = await stoppedMeanwhile(store, run, wait.lane, began, began, deps, now);
  if (stopped) return "not_started";
  // Loomwright may have started it by itself, just before.
  const row = there ? undefined : readLaneTable(run.checkout, wait.run_id)?.find((t) => t.lane === wait.lane);
  return there || (row !== undefined && laneProcAlive(row, (deps.stop ?? realStopDeps).ps)) ? "started" : "not_started";
}

/** Whether the lane table names a process of `lane` from `ms` after `began` or later. */
function ranSince(checkout: string, runId: string, lane: string, began: string, ms: number): boolean {
  const row = readLaneTable(checkout, runId)?.find((t) => t.lane === lane);
  return row !== undefined && startedAfter(row, new Date(Date.parse(began) + ms).toISOString());
}
/** `ps` gives whole seconds, so a start in the same second reads a little earlier. */
const SAME_SECOND_MS = -3_000;

const linkedRun = (store: Store, checkout: string, runId: string): LaneRunRow | undefined =>
  store
    .prepare<[string, string], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE checkout = ? AND parent_run_id = ?")
    .get(resolvedPath(checkout), runId);

/** Start `lane` of the linked run `runId` again, which stopped for its setup at `at`. */
export async function restartSetupLane(store: Store, checkout: string, runId: string, lane: string, at: string | null, deps: SetupLaneDeps, now: () => Date): Promise<LaneRestart> {
  try {
    const run = linkedRun(store, checkout, runId);
    if (run === undefined || run.settled_at !== null || run.owner_command === "") return "no";
    // D313: nothing of a removed project starts. D311: nor does a lane that was stopped since, or whose stop is still tried.
    if (pageRunRemoved(store, run.coordinator_session) || lanesStopSince(store, run, at ?? "") !== undefined) return "no";
    const row = readLaneTable(run.checkout, runId)?.find((t) => t.lane === lane);
    if (row === undefined || !isRunId(row.run_id) || !isLaneDirOf(row.path, run.checkout, runId)) return "no";
    // A lane that was held keeps that word until it starts.
    if (row.state !== "held_for_load" && readLanesOf(run.checkout, runId, deps.ps ?? psRead)?.states.find((s) => s.lane === lane)?.state !== "stopped") return "no";
    const args = ["lane-launch", row.path, "--owner-command", run.owner_command, "--resume-run", row.run_id];
    const began = now().toISOString();
    const out = await (deps.run ?? runScript)(laneScriptOf(deps.installOf(run.checkout)), args, { cwd: run.checkout, env: withoutGateOptout(deps.envOf(run.coordinator_session)), timeoutMs: LAUNCH_MS });
    const end = networkRetryOutcome(lane, out.code, out.stdout, out.stderr);
    // Loomwright may start a lane it held by itself, between the look above and this call.
    const started = end.ok || / — already running \(/.test(end.line ?? "");
    // One that gave no answer may have started it.
    if ((started || out.code === null) && store.isOpen && (await stoppedMeanwhile(store, run, lane, at ?? "", began, deps, now))) return "no";
    if (started || (out.code === null && ranSince(run.checkout, runId, lane, began, SAME_SECOND_MS))) return "started";
    // Also under a hold, the owner's or Studio's own for want of a free slot: asking again starts nothing while it stands.
    return end.error === "lane_launch_held" ? "held" : "no";
  } catch {
    return "no";
  }
}
