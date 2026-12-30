// D222, part 4: which runs are open and which of them work now, for the power watch. "Works" means a lane or a kernel
// step of the run is running; for a run without lanes, its own session. A run that only waits on the owner does not
// work: a parallel run's coordinator does not count by itself, nor does a session with an approval card pending.
// Reads only.
import { liveRunSessions } from "../automate/run-queue.js";
import { readActiveRunState } from "../automate/retired-runs.js";
import { openLaneRuns } from "../loomwright/lane-watch.js";
import { psShared, readLaneTable } from "../loomwright/lanes.js";
import type { PsRead } from "../loomwright/lanes.js";
import { workStarts } from "../loomwright/slowed.js";
import { resolvedPath } from "../protected-paths.js";
import { openRunStepsOf } from "../sessions/run-steps.js";
import type { Store } from "../store/store.js";

export interface OpenRun {
  readonly checkout: string;
  /** Empty for a session whose run file does not exist yet. */
  readonly run_id: string;
  /** The project to open it in, when the checkout is a saved one. */
  readonly workspace_id: number | null;
  readonly parallel: boolean;
  readonly working: boolean;
  /** When each part at work last started, for the sleeps that slowed it. */
  readonly starts: readonly number[];
}

export type OpenRunsRead = (store: Store, now: Date) => readonly OpenRun[];

/** Every open run (running or paused, not finished) in a checkout Studio works in. */
export function readOpenRuns(store: Store, now: Date, ps: PsRead = psShared): readonly OpenRun[] {
  const waiting = new Set(store.prepare<[], number>("SELECT DISTINCT requesting_session FROM approvals WHERE status = 'pending' AND requesting_session IS NOT NULL").pluck().all());
  const sessions = liveRunSessions(store);
  const laneRuns = openLaneRuns(store);
  const saved = store.prepare<[], { id: number; path: string }>("SELECT id, path FROM saved_workspaces ORDER BY id").all();
  const out: OpenRun[] = [];
  for (const checkout of new Set([...laneRuns.map((r) => resolvedPath(r.checkout)), ...sessions.map((s) => s.checkout)])) {
    const workspace_id = saved.find((w) => resolvedPath(w.path) === checkout)?.id ?? null;
    const own = sessions.filter((s) => s.checkout === checkout);
    const sessionWorks = own.some((s) => !waiting.has(s.id));
    const read = readActiveRunState(store, checkout);
    const open = read.ok ? read.runs.filter((r) => (r.status === "running" || r.status === "paused") && r.lane_of === undefined) : [];
    for (const r of open) {
      const parallel = laneRuns.some((l) => l.parent_run_id === r.run_id && resolvedPath(l.checkout) === checkout) || readLaneTable(checkout, r.run_id) !== undefined;
      // `paused` keeps a parallel run's coordinator session out: only its lanes count here.
      const starts = workStarts(store, checkout, { run_id: r.run_id, status: parallel || !sessionWorks ? "paused" : r.status, parallel: parallel ? 1 : null }, now.getTime(), ps);
      const working = starts.length > 0 || openRunStepsOf(store, checkout, r.run_id).length > 0;
      out.push({ checkout, run_id: r.run_id, workspace_id, parallel, working, starts });
    }
    if (open.length === 0 && own.length > 0) {
      out.push({ checkout, run_id: "", workspace_id, parallel: false, working: sessionWorks, starts: own.map((s) => Date.parse(s.started ?? "")) });
    }
  }
  return out;
}
