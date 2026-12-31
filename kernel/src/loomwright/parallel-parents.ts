// A checkout's parallel parent runs, read from disk: each `<run_id>.lanes` table under `.supervisor/automate/` whose run
// file reads and says `parallel`. A leaf module (fs and the run-file readers only) so the session gate can read it
// (`sessions/manager.ts`, the coordinator's `lane-sampler.sh` pin) as the lane watch does (`lane-watch.ts`).
import { readRunText } from "../fence/read-plain.js";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { isRunId, parseRunFile } from "../automate/run-state.js";
import { runFileParallel } from "../automate/run-flags.js";

/** The checkout's parallel parent runs: each `<run_id>.lanes` table whose run file reads and says `parallel`. */
export function parallelParents(checkout: string): { readonly runId: string; readonly status: string }[] {
  const dir = join(checkout, ".supervisor", "automate");
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".lanes"));
  } catch {
    return [];
  }
  const out: { runId: string; status: string }[] = [];
  for (const name of names) {
    const runId = name.slice(0, -".lanes".length);
    if (!isRunId(runId)) continue;
    try {
      const text = readRunText(join(dir, `${runId}.md`));
      const run = parseRunFile(runId, text);
      if (run !== undefined && runFileParallel(text) !== null) out.push({ runId, status: run.status });
    } catch {
      // No run file: not a parent this watch can attribute.
    }
  }
  return out;
}

/**
 * The one parallel run in `checkout` that reads `running`, or `undefined` when there is none or more than one (fail
 * closed: two running parents cannot say which is this coordinator's). Run-lock makes one live run per checkout, so a
 * new coordinator's wave is that one run (`linkLaneRuns`' attribution, read at the call instead of on the watch's timer).
 */
export function soleRunningParallelParent(checkout: string): string | undefined {
  const running = parallelParents(checkout).filter((p) => p.status === "running");
  return running.length === 1 ? running[0]?.runId : undefined;
}
