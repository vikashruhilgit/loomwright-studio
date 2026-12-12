// The session gate's pin for a parallel coordinator's `lane-sampler.sh` call (2026-12-12, events 98411, 98860, 108450).
// The sampler is admitted only for the run the coordinator's policy is pinned to (`matchLoomwrightScript`); a resume is
// pinned at launch (`automate/launch.ts`), but a new parallel run's id is made by Loomwright after the launch, so the gate
// pins such a call to its checkout's one running parallel run before it decides.
import { laneSamplerRunId } from "../sessions/loomwright-scripts.js";
import type { ToolPolicy } from "../sessions/types.js";
import { soleRunningParallelParent } from "./parallel-parents.js";

/**
 * The policy a call is decided with: `policy` itself, except for an unpinned parallel coordinator's (a new run's)
 * `lane-sampler.sh` call in its one shape, which is decided pinned to `checkout()`'s one running parallel run
 * (`soleRunningParallelParent`), so the sampler can watch only the coordinator's own run. No running parallel run, or
 * two, pins nothing and the call is refused. Reads the disk only for a sampler call.
 */
export function samplerPinnedPolicy(policy: ToolPolicy, command: string | undefined, checkout: () => string | null | undefined): ToolPolicy {
  if (policy.loomwrightLaneCoordinator !== true || policy.loomwrightRunId !== undefined || command === undefined) return policy;
  if (laneSamplerRunId(command, policy.admittedScriptPaths ?? []) === undefined) return policy;
  const dir = checkout();
  const runId = typeof dir === "string" && dir !== "" ? soleRunningParallelParent(dir) : undefined;
  return runId === undefined ? policy : Object.freeze({ ...policy, loomwrightRunId: runId });
}
