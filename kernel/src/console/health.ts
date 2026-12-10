// The console's System health part (D70): the machine and what is using it, for the System health page and the Dock.
//
//   routes  GET /health           {health: HealthReading}: load, CPUs, memory and swap, disks, the top processes
//                                  each with its owner and whether a kill card is offered, and Loomwright's own
//                                  admission state, labelled as Loomwright's
//           GET /health/summary   {summary: HealthSummary}: the Dock's numbers only (no process table)
//
// Read-only: nothing here signals, holds or deletes. Mechanism only (invariant 1): no threshold ships, so the answer is
// numbers and facts. One sample is shared for `HEALTH_MIN_INTERVAL_MS` by every reader (`HealthSampler`), the machine
// watch included (`HEALTH_SAMPLER`).
//
// The `studio` CLI loads this part through the feature registry, so it imports only CLI-safe leaves (`node:*`, the
// health module, `./types.js`): never the Agent SDK.
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { HealthSampler, healthContextOf, summaryOf } from "../health/index.js";
import type { HealthDeps } from "../health/index.js";
import { emptyConsolePart } from "./types.js";
import type { ConsolePart } from "./types.js";

/** One machine sample serves every reader for this long. */
export const HEALTH_MIN_INTERVAL_MS = 4_000;

export interface HealthPartOptions {
  readonly deps?: HealthDeps;
  readonly minIntervalMs?: number;
  /** The sampler to share; default a new one. The shipped part shares `HEALTH_SAMPLER` with the machine watch. */
  readonly sampler?: HealthSampler;
}

export function makeHealthPart(options: HealthPartOptions = {}): ConsolePart {
  const sampler = options.sampler ?? new HealthSampler(options.minIntervalMs ?? HEALTH_MIN_INTERVAL_MS, options.deps);
  const read = (req: ContributedRouteRequest, withoutProcesses: boolean) => {
    let loomwright;
    try {
      loomwright = req.status?.loomwright();
    } catch {
      loomwright = undefined;
    }
    return sampler.read(healthContextOf(req.store, loomwright, withoutProcesses), req.now().getTime());
  };
  const routes: ContributedRoute[] = [
    {
      method: "GET",
      path: "/health",
      async handler(req): Promise<ContributedRouteResponse> {
        return { status: 200, body: { health: await read(req, false) } };
      },
    },
    {
      method: "GET",
      path: "/health/summary",
      async handler(req): Promise<ContributedRouteResponse> {
        return { status: 200, body: { summary: summaryOf(await read(req, true)) } };
      },
    },
  ];
  return Object.freeze({ ...emptyConsolePart("health"), routes: Object.freeze(routes) });
}

/**
 * The one sampler the shipped part and the machine watch read (D70): `startKernel` registers it as the watch's source
 * (`healthWatchSource`, `setMachineHealthSource`), so the page and the watch never sample twice or disagree.
 */
export const HEALTH_SAMPLER = new HealthSampler(HEALTH_MIN_INTERVAL_MS);

export const healthPart: ConsolePart = makeHealthPart({ sampler: HEALTH_SAMPLER });
