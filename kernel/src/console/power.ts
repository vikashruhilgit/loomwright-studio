// The console's power part (D222, part 4).
//
//   routes  GET /power          {power: PowerView | null, alerts: PowerAlertsSetting}: the power as last read, what the
//                               strip says now, and the owner's setting. Null until the first reading.
//           PUT /power/alerts   body {low_percent: 5..50, alerts: all|low|off}, or {alerts: null} for the default:
//                               the owner's setting; 403 session_refused to a kernel-started session
//   due     the power watch (`../health/power-watch.ts`)
//
// The `studio` CLI loads this part through the feature registry, so it imports only CLI-safe leaves.
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { MAX_LOW_PERCENT, MIN_LOW_PERCENT, POWER_ALERT_CHOICES, isPowerAlerts, readPowerAlerts, writePowerAlerts } from "../health/power-alerts.js";
import { createPowerWatch } from "../health/power-watch.js";
import type { PowerWatchDeps } from "../health/power-watch.js";
import type { ConsolePart } from "./types.js";

export function makePowerPart(deps: PowerWatchDeps = {}): ConsolePart {
  const watch = createPowerWatch(deps);
  const setAlerts = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "The battery alerts are the owner's setting; a session can't change them." } };
    const body = req.body as Record<string, unknown> | null;
    const reset = typeof body === "object" && body !== null && Object.keys(body).length === 1 && body.alerts === null;
    if (!reset && !isPowerAlerts(body)) {
      return { status: 400, body: { error: "invalid_body", message: `the body is {low_percent, alerts}: a whole number from ${MIN_LOW_PERCENT} to ${MAX_LOW_PERCENT}, and one of ${POWER_ALERT_CHOICES.join(", ")}; or {alerts: null} for the default` } };
    }
    return { status: 200, body: { alerts: writePowerAlerts(req.store, isPowerAlerts(body) ? body : null, req.now()) } };
  };
  const routes: ContributedRoute[] = [
    { method: "GET", path: "/power", handler: async (req) => ({ status: 200, body: { power: watch.view(), alerts: readPowerAlerts(req.store.dataDir) } }) },
    { method: "PUT", path: "/power/alerts", handler: setAlerts },
  ];
  return Object.freeze({ name: "power", tools: Object.freeze([]), routes: Object.freeze(routes), handlers: Object.freeze({}), dueWork: Object.freeze([watch.pass]) });
}

/** The shipped part: one watch for the kernel's lifetime. */
export const powerPart: ConsolePart = makePowerPart();
