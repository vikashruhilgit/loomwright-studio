// D188, D193: what this checkout's runs are doing now, read once for the tabs that show it (Runs and Requirements).
import type { RunQueueResponse, StudioBridge } from "../../api/contract";
import type { FailedReply } from "../../components/Failure/ReadFailure";
import { readFailureOf } from "../../components/Failure/failure-model";
import { type Reply, replyOf, resultOf } from "../schedules/model";
import { readPausedRuns } from "../tasks/ParkedRunCard";
import { readLanes, readRunQueue, usePolledRead } from "./cockpit-api";
import { Note } from "./parts";
import type { PlanRunReads } from "./planRun";
import { READS, type ReadRoute, Unreadable } from "./reads";

const NO_READS: PlanRunReads = { paused: [], lanes: [], running: null, known: false };

interface FailedRunRead {
  readonly what: string;
  readonly route: ReadRoute;
  readonly reply: FailedReply;
}
type RunReadsFailed = readonly [FailedRunRead, ...FailedRunRead[]];

/** The line for the reads that failed: the first one's error in the details, and the other's code beside it. */
export function RunReadsProblem({ problem, testId }: { readonly problem: RunReadsFailed | null; readonly testId: string }) {
  if (problem === null) return null;
  const [first, ...rest] = problem;
  const more = rest.map(({ route, reply }) => ["Also", `${READS[route]}: ${readFailureOf(resultOf(reply), { action: READS[route], request: route }).report.code}`] as const);
  return (
    <Unreadable latest={first.reply} route={first.route} more={more}>
      {(why) => <Note testId={testId}>{`Studio can't read ${problem.map((p) => p.what).join(" or ")} right now (${why}), so a run's card may be missing what it waits for.`}</Note>}
    </Unreadable>
  );
}

export interface RunReads {
  readonly reads: PlanRunReads;
  readonly queue: RunQueueResponse | undefined;
  /** Reads that failed; the cards then show what the others said. */
  readonly problem: RunReadsFailed | null;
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
      const parked = replyOf(paused);
      const failed: FailedRunRead[] = [];
      if (parked.kind !== "ok") failed.push({ what: "which runs are parked", route: "GET /automate/paused-runs", reply: parked });
      if (lanes.kind !== "ok") failed.push({ what: "the lanes", route: "GET /loomwright/workspaces/:id/lanes", reply: lanes });
      const [first, ...rest] = failed;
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
          problem: first === undefined ? null : [first, ...rest],
        },
      };
    },
    (body) => body.reads.paused.length > 0 || body.reads.running !== null || body.reads.lanes.some((l) => !l.settled) || (body.queue?.queued.length ?? 0) > 0,
    pollMs,
  );
  return { reads: read.lastOk?.reads ?? NO_READS, queue: read.lastOk?.queue, problem: read.lastOk?.problem ?? null, landed: read.lastOk !== undefined, reload };
}
