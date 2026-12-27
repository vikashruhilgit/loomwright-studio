// The console's power part (D222, parts 4 and 5).
//
//   routes  GET /power             {power: PowerView | null, alerts: PowerAlertsSetting, keep_awake: KeepAwakeView}: the
//                                  power as last read, what the strip says now, the owner's alerts setting, and keep
//                                  awake. `power` is null until the first reading.
//           PUT /power/alerts      body {low_percent: 5..50, alerts: all|low|off}, or {alerts: null} for the default:
//                                  the owner's setting; 403 session_refused to a kernel-started session
//           PUT /power/keep-awake  body one of {choice: off|run|hour|until}, {on_battery: pause|low} and
//                                  {offer: "declined"}: the one saved choice, for every place that shows it. Answers
//                                  {keep_awake}; 409 kill_switch or battery_low when an hour or until can't start now;
//                                  403 session_refused to a kernel-started session
//   due     the power watch (`../health/power-watch.ts`) and keep awake (`../health/keep-awake.ts`)
//
// The `studio` CLI loads this part through the feature registry, so it imports only CLI-safe leaves.
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { KEEP_AWAKE_CHOICES, KEEP_AWAKE_PATH, ON_BATTERY_CHOICES, createKeepAwake, isKeepAwakeBody } from "../health/keep-awake.js";
import type { KeepAwakeDeps } from "../health/keep-awake.js";
import { MAX_LOW_PERCENT, MIN_LOW_PERCENT, POWER_ALERT_CHOICES, isPowerAlerts, readPowerAlerts, writePowerAlerts } from "../health/power-alerts.js";
import { createPowerWatch } from "../health/power-watch.js";
import type { PowerWatchDeps } from "../health/power-watch.js";
import { lastAppPid, pidAlive } from "./app-watch.js";
import type { ConsolePart } from "./types.js";

export type PowerPartDeps = Omit<PowerWatchDeps, "keepAwake"> & Partial<Omit<KeepAwakeDeps, "facts">>;

export function makePowerPart(deps: PowerPartDeps = {}): ConsolePart {
  const watch = createPowerWatch({ ...deps, keepAwake: (store) => keepAwake.view(store) });
  const keepAwake = createKeepAwake({ appPid: lastAppPid, isAlive: pidAlive, ...deps, facts: watch.facts });
  const setAlerts = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "The battery alerts are the owner's setting; a session can't change them." } };
    const body = req.body as Record<string, unknown> | null;
    const reset = typeof body === "object" && body !== null && Object.keys(body).length === 1 && body.alerts === null;
    if (!reset && !isPowerAlerts(body)) {
      return { status: 400, body: { error: "invalid_body", message: `the body is {low_percent, alerts}: a whole number from ${MIN_LOW_PERCENT} to ${MAX_LOW_PERCENT}, and one of ${POWER_ALERT_CHOICES.join(", ")}; or {alerts: null} for the default` } };
    }
    return { status: 200, body: { alerts: writePowerAlerts(req.store, isPowerAlerts(body) ? body : null, req.now()) } };
  };
  const setKeepAwake = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "Keep awake is the owner's choice; a session can't change it." } };
    if (!isKeepAwakeBody(req.body)) {
      return { status: 400, body: { error: "invalid_body", message: `the body is one of {choice}: ${KEEP_AWAKE_CHOICES.join(", ")}; {on_battery}: ${ON_BATTERY_CHOICES.join(", ")}; or {offer: "declined"}` } };
    }
    const r = keepAwake.write(req.store, req.body, req.now());
    return r.ok ? { status: 200, body: { keep_awake: r.keep_awake } } : { status: 409, body: { error: r.error, message: r.message } };
  };
  const routes: ContributedRoute[] = [
    { method: "GET", path: "/power", handler: async (req) => ({ status: 200, body: { power: watch.view(), alerts: readPowerAlerts(req.store.dataDir), keep_awake: keepAwake.view(req.store) } }) },
    { method: "PUT", path: "/power/alerts", handler: setAlerts },
    { method: "PUT", path: KEEP_AWAKE_PATH, handler: setKeepAwake },
  ];
  return Object.freeze({
    name: "power",
    tools: Object.freeze([]),
    routes: Object.freeze(routes),
    handlers: Object.freeze({}),
    dueWork: Object.freeze([watch.pass, (ctx) => keepAwake.step(ctx.store, ctx.now())]),
  });
}

/** The shipped part: one watch and one hold for the kernel's lifetime. */
export const powerPart: ConsolePart = makePowerPart();
