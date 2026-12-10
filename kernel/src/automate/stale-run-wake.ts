// Bug 5 (run automate-2026-12-09-005520, 2026-12-10): a Manager wake for a run's park or finish is read again when it
// is delivered. `./run-events.ts` queues the wake at one sweep; admission may park it behind a live session of the same
// agent for minutes, and by then a close-out may have moved the run on (sessions 433–438 read lanes already removed).
// A module of its own so the brain handler (`../brain/handler.ts`) checks it without loading run-events' imports.

import type { Store } from "../store/store.js";
import { readActiveRunState } from "./retired-runs.js";

/** The `source_ref` prefix of a run's park or finish wake (`lw-manager-run:<workspace>:<run_id>:paused:<reason>` / `…:done`). */
export const MANAGER_RUN_REF = "lw-manager-run";

/**
 * Whether the park or finish a `lw-manager-run:` wake was queued for still holds, read again from the run file
 * when the wake is delivered (`../brain/handler.ts`, before it starts a session). A wake is queued at one sweep and may
 * start minutes later (admission parks it behind a live session of the same agent); by then a close-out may have moved
 * the run on. Answers `stale_wake: <why>` when the run is gone, is a lane's own run file, or no longer reads the
 * queued state; `undefined` when it still holds, when the run state can't be read (fail toward the wake, as before),
 * and for every other message (only run-state wakes are checked). Reads only.
 */
export function staleManagerRunWake(store: Store, sourceRef: string | null): string | undefined {
  if (sourceRef === null || !sourceRef.startsWith(`${MANAGER_RUN_REF}:`)) return undefined;
  // `<workspace>:<run_id>:done|paused:<reason>` after the prefix, matched on the rest so the prefix lives only in MANAGER_RUN_REF.
  const m = /^([1-9]\d*):([^:]+):(done|paused:(.*))$/.exec(sourceRef.slice(MANAGER_RUN_REF.length + 1));
  if (m === null) return undefined;
  const path = store.prepare<[number], string>("SELECT path FROM saved_workspaces WHERE id = ?").pluck().get(Number(m[1]));
  if (path === undefined) return "stale_wake: the project is no longer saved";
  const read = readActiveRunState(store, path);
  if (!read.ok) return undefined;
  const runId = m[2] as string;
  const run = read.runs.find((r) => r.run_id === runId);
  if (run === undefined) return `stale_wake: run ${runId} is gone (removed or retired)`;
  if (run.lane_of !== undefined) return `stale_wake: ${runId} is lane ${run.lane_of.lane} of run ${run.lane_of.parent_run_id}, which its coordinator drives`;
  const now = run.status === "done" ? "done" : run.status === "paused" ? `paused:${run.pause_reason ?? "none"}` : run.status;
  if (now !== m[3]) return `stale_wake: run ${runId} now reads ${now}, not ${m[3] as string}`;
  return undefined;
}

