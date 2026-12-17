// D128: an `interrupted` session of a Loomwright run that is over leaves Parked.
//
// A run session (`./run-sessions.ts`: an `automate-run` step started it, its launch names the run) whose process died
// or whose kernel stopped is `interrupted`: resumable, and the Tasks board parks it. Once the run it drove is over,
// nothing will ever resume it (a Resume of a done run would wake a coordinator with nothing to do), and the owner had
// no way to clear it (live, 2026-12-17: sessions 543 and 546, coordinators of the retired run
// automate-2026-12-09-005520, Parked for four days). This due work settles such a session to `abandoned` (terminal: the
// kernel never resumes it, re-examines it or signals its group) with a `session_status` event naming why:
//
//   {from: "interrupted", to: "abandoned", reason: "run_finished", by: "kernel", run_id, run}
//
// where `run` is how the kernel knows the run is over, read from the kernel's own records and Loomwright's run file,
// never guessed from a title or a time:
// - `retired`: the owner retired it (`./retired-runs.ts`), whatever its run file still reads;
// - `done`: its run file reads `## Status: done`;
// - `no_run`: its checkout exists and holds no run file for that run id (moved away or removed).
//
// The run a session drove is its launch's `run_id` and checkout, else its `lane_runs` link (a parallel run's
// coordinator). A session with neither (a backlog launch before its run had an id, a chat) is left as it is: the
// owner's Dismiss on its card settles it (`SessionManager.abandonSession`). A run that is running, paused or of a
// status the kernel cannot read keeps its sessions Parked: a Resume of it is still meaningful. A run state that cannot
// be read settles nothing (fail closed).
//
// Never a process: an `interrupted` row's group is gone or proven foreign (the reaper's verdict), and the move is one
// conditional UPDATE (`WHERE status = 'interrupted'`), so a session a Resume took in the meantime is never touched.
// Throttled to once a minute per store: the board reads it at most that late.
import { existsSync } from "node:fs";
import type { DueWorkFn } from "../features/contribution.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { Store } from "../store/index.js";
import { retiredRunIds } from "./retired-runs.js";
import { isRunId, readRunState } from "./run-state.js";
import type { RunStateRead } from "./run-state.js";
import { runLaunchOf } from "./run-sessions.js";

/** The `session_status` reason of a run session the kernel settled because its run is over. */
export const RUN_FINISHED_REASON = "run_finished";

/** How the kernel knows the run is over. */
export type RunOver = "retired" | "done" | "no_run";

/** One session this pass settled. */
export interface SettledRunSession {
  readonly session: number;
  readonly run_id: string;
  readonly run: RunOver;
}

/** At most this often per store (the due work runs every loop tick). */
export const FINISHED_RUN_SWEEP_MS = 60_000;

const lastSweep = new WeakMap<Store, number>();

/** The run `sessionId` drove and its checkout: its launch's, else its newest `lane_runs` link; `undefined` for neither. */
export function runDrivenBy(store: Store, sessionId: number): { readonly run_id: string; readonly checkout: string } | undefined {
  const launch = runLaunchOf(store, sessionId);
  const r = launch?.run;
  if (r !== undefined && isRunId(r.run_id) && typeof r.checkout === "string" && r.checkout !== "") return { run_id: r.run_id, checkout: r.checkout };
  const linked = store
    .prepare<[number], { parent_run_id: string; checkout: string }>("SELECT parent_run_id, checkout FROM lane_runs WHERE coordinator_session = ? ORDER BY id DESC LIMIT 1")
    .get(sessionId);
  if (linked !== undefined && isRunId(linked.parent_run_id) && linked.checkout !== "") return { run_id: linked.parent_run_id, checkout: linked.checkout };
  return undefined;
}

/** Whether run `runId` in `checkout` is over, and how; `undefined` while it is not, or when that can't be read. */
function runOver(store: Store, checkout: string, runId: string, read: (checkout: string) => RunStateRead, cache: Map<string, { retired: Set<string>; state: RunStateRead | null }>): RunOver | undefined {
  let seen = cache.get(checkout);
  if (seen === undefined) {
    // A checkout that is gone (a moved workspace, an unmounted disk) proves nothing about its runs: `null`, never `no_run`.
    seen = { retired: retiredRunIds(store, checkout), state: existsSync(checkout) ? read(checkout) : null };
    cache.set(checkout, seen);
  }
  if (seen.retired.has(runId)) return "retired";
  if (seen.state === null || !seen.state.ok) return undefined;
  const run = seen.state.runs.find((r) => r.run_id === runId);
  if (run === undefined) return "no_run";
  return run.status === "done" ? "done" : undefined;
}

/**
 * Settle every `interrupted` run session whose run is over (see the header), each with its `session_status` event, in
 * one transaction per session. Returns what it settled. `read` is the run-state reader (tests pass a stub).
 */
export function settleFinishedRunSessions(store: Store, now: Date, read: (checkout: string) => RunStateRead = readRunState): SettledRunSession[] {
  const ids = store.prepare<[], number>("SELECT id FROM sessions WHERE status = 'interrupted' ORDER BY id").pluck().all();
  const cache = new Map<string, { retired: Set<string>; state: RunStateRead | null }>();
  const settled: SettledRunSession[] = [];
  for (const id of ids) {
    const of = runDrivenBy(store, id);
    if (of === undefined) continue;
    const how = runOver(store, of.checkout, of.run_id, read, cache);
    if (how === undefined) continue;
    const at = now.toISOString();
    const moved = store.transaction(() => {
      const changed = store
        .prepare("UPDATE sessions SET status = 'abandoned', updated_at = ?, ended_at = ?, kill_incomplete_at = NULL WHERE id = ? AND status = 'interrupted'")
        .run(at, at, id).changes;
      if (changed !== 1) return false;
      appendEvent(
        store,
        "session_status",
        { ...NO_REF, sessionId: id },
        { from: "interrupted", to: "abandoned", reason: RUN_FINISHED_REASON, by: "kernel", run_id: of.run_id, run: how },
        at,
      );
      return true;
    });
    if (moved) settled.push({ session: id, run_id: of.run_id, run: how });
  }
  return settled;
}

/** The due work: `settleFinishedRunSessions` at most once per `FINISHED_RUN_SWEEP_MS` per store. */
export const finishedRunSessionsDueWork: DueWorkFn = (ctx) => {
  const nowMs = ctx.now().getTime();
  const last = lastSweep.get(ctx.store);
  if (last !== undefined && nowMs - last < FINISHED_RUN_SWEEP_MS && nowMs >= last) return;
  lastSweep.set(ctx.store, nowMs);
  settleFinishedRunSessions(ctx.store, ctx.now());
};
