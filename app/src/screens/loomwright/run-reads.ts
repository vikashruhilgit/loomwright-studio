// D188, D193: what this checkout's runs are doing now, read once for the tabs that show it (Runs and Requirements).
import type { RunQueueResponse, StudioBridge } from "../../api/contract";
import type { Reply } from "../schedules/model";
import { readPausedRuns } from "../tasks/ParkedRunCard";
import { readLanes, readRunQueue, usePolledRead } from "./cockpit-api";
import type { PlanRunReads } from "./planRun";

const NO_READS: PlanRunReads = { paused: [], lanes: [], running: null, known: false };

export interface RunReads {
  readonly reads: PlanRunReads;
  readonly queue: RunQueueResponse | undefined;
  /** Reads that failed, in words; the cards then show what the others said. */
  readonly problem: string | null;
}

/**
 * What this checkout's runs are doing now: which are parked (`GET /automate/paused-runs`), their lanes and the running
 * session. Read again while any run is unfinished.
 */
export function useRunReads(api: StudioBridge, workspace: number, checkout: string, pollMs: number): RunReads & { readonly landed: boolean; readonly reload: () => void } {
  const { read, reload } = usePolledRead(
    `plan-run-reads:${workspace}`,
    async (): Promise<Reply<RunReads>> => {
      const [paused, lanes, queue] = await Promise.all([readPausedRuns(api), readLanes(api, workspace), readRunQueue(api)]);
      const failed = [paused.ok ? null : "which runs are parked", lanes.kind === "ok" ? null : "the lanes"].filter((w): w is string => w !== null);
      return {
        kind: "ok",
        status: 200,
        body: {
          reads: {
            paused: paused.ok ? paused.body.runs.filter((r) => r.checkout === checkout) : [],
            lanes: lanes.kind === "ok" ? lanes.body.runs : [],
            running: queue.kind === "ok" ? (queue.body.checkouts.find((c) => c.checkout === checkout)?.running ?? null) : null,
            known: paused.ok,
          },
          queue: queue.kind === "ok" ? queue.body : undefined,
          problem: failed.length === 0 ? null : `Studio can't read ${failed.join(" or ")} right now, so a run's card may be missing what it waits for.`,
        },
      };
    },
    (body) => body.reads.paused.length > 0 || body.reads.running !== null || body.reads.lanes.some((l) => !l.settled) || (body.queue?.queued.length ?? 0) > 0,
    pollMs,
  );
  return { reads: read.lastOk?.reads ?? NO_READS, queue: read.lastOk?.queue, problem: read.lastOk?.problem ?? null, landed: read.lastOk !== undefined, reload };
}
