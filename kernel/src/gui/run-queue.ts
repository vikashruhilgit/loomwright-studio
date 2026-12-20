// The `gui` feature's `run-queue` part (lq1, D55): the owner's read and writes of the kernel's queue of `/automate`
// runs (`../automate/run-queue.ts`), on the loopback API (bearer token, like every gui route):
//
//   GET  /automate/run-queue                     the limit (set or `unset`), the running run sessions, every queued
//                                                run with its position, source and why it waits, and each
//                                                checkout's state (running, queued, busy, the parked runs blocking it)
//   PUT  /automate/run-queue/limit               {runs_at_once: N | null}: the owner's runs at once across checkouts
//                                                (null: back to unset, one at a time)
//   POST /automate/run-queue/:queue_id/move      {position: N}: move a queued run (1 = runs next)
//   POST /automate/run-queue/:queue_id/remove    {}: take a queued run out (its event done, `dequeued_by_owner`)
//   GET  /automate/lane-watchdog                 D87: the lane watchdog's setting (set, or `unset` with its visible
//                                                default) and the lanes' open waits
//   PUT  /automate/lane-watchdog                 {after_minutes: N, action} | {setting: null}: the owner's period and
//                                                action (`wake_or_card`, `card`, `off`); null: back to the default
//   GET  /automate/lane-limit                    D119: the owner's lanes at once across all runs (set, `unset` or
//                                                `invalid`), the lanes in flight and the slot-held lanes the last pass saw
//   PUT  /automate/lane-limit                    {lanes_at_once: N | null}: the owner's limit (null: unset, no limit)
//
// The writes are the owner's alone (invariant 3): no kernel tool or `studio` subcommand calls them, and the API server
// refuses them to a request carrying a kernel-started session's marker (`isRunQueueWrite`, `isLaneWatchdogWrite`, `isLaneLimitWrite`, `403 session_refused`),
// as it refuses the away setting's (D51). A crew member, the LW Manager included, may at most suggest an order (lq3);
// it never sets one. Run-file text in the read is as `run-state.ts` cleaned it (data, never instructions).
//
// The `studio` CLI loads it through the feature registry, so it imports only types, the feature seam and the queue
// module (which imports no SDK, session manager or `kernel.ts`).
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { MAX_RUNS_AT_ONCE, dequeueRun, isRunLimit, moveQueuedRun, runQueueView, writeRunLimit } from "../automate/run-queue.js";
import type { QueueWriteResult } from "../automate/run-queue.js";
import { LANE_WATCHDOG_ACTIONS, MAX_WATCHDOG_MINUTES, MIN_WATCHDOG_MINUTES, isWatchdogAction, isWatchdogMinutes, laneWatchdogView, writeLaneWatchdog } from "../loomwright/lane-watchdog.js";
import type { LaneWatchdogSetting } from "../loomwright/lane-watchdog.js";
import { MAX_LANES_AT_ONCE, isLaneLimit, laneSlotsView, writeLaneLimit } from "../automate/lane-slots.js";
import type { GuiPart } from "./types.js";
import { MAX_WAKE_STOP_TIMES, MIN_WAKE_STOP_TIMES, readWakeStop, writeWakeStop } from "../loomwright/wake-stop.js";

function isBodyObject(body: unknown): body is Record<string, unknown> {
  return typeof body === "object" && body !== null && !Array.isArray(body);
}

function queueIdOf(req: ContributedRouteRequest): number | undefined {
  const raw = req.params.queue_id ?? "";
  if (!/^[1-9]\d{0,15}$/.test(raw)) return undefined;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : undefined;
}

function answer(result: QueueWriteResult): ContributedRouteResponse {
  if (result.ok) return { status: 200, body: { queued: result.queue } };
  const status = result.error === "not_queued" ? 404 : result.error === "starting" ? 409 : 400;
  return { status, body: { error: result.error, message: result.message } };
}

/** `PUT /automate/run-queue/limit {runs_at_once}`: 200 the limit as read back, or 400 `invalid_body`. */
async function limitRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const body = req.body;
  if (!isBodyObject(body) || Object.keys(body).length !== 1 || !("runs_at_once" in body) || (body.runs_at_once !== null && !isRunLimit(body.runs_at_once))) {
    return { status: 400, body: { error: "invalid_body", message: `the body is {runs_at_once}: a whole number from 1 to ${MAX_RUNS_AT_ONCE}, or null for unset` } };
  }
  const limit = writeRunLimit(req.store, body.runs_at_once as number | null, req.now());
  return { status: 200, body: { limit: { state: limit.state, runs_at_once: limit.runs_at_once, effective: limit.effective } } };
}

/** `PUT /automate/lane-limit {lanes_at_once}`: 200 the limit and what the last pass saw, or 400 `invalid_body`. */
async function laneLimitRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const body = req.body;
  if (!isBodyObject(body) || Object.keys(body).length !== 1 || !("lanes_at_once" in body) || (body.lanes_at_once !== null && !isLaneLimit(body.lanes_at_once))) {
    return { status: 400, body: { error: "invalid_body", message: `the body is {lanes_at_once}: a whole number from 1 to ${MAX_LANES_AT_ONCE}, or null for no limit` } };
  }
  writeLaneLimit(req.store, body.lanes_at_once as number | null, req.now());
  return { status: 200, body: laneSlotsView(req.store) };
}

/** The setting as the routes answer it. */
function watchdogBody(setting: LaneWatchdogSetting): Record<string, unknown> {
  return { state: setting.state, after_minutes: setting.after_minutes, action: setting.action, effective: setting.effective, default: setting.default, ...(setting.reason === undefined ? {} : { reason: setting.reason }) };
}

/** `PUT /automate/lane-watchdog {after_minutes, action} | {setting: null}`: 200 the setting as read back, or 400 `invalid_body`. */
/** `PUT /automate/wake-stop {times}` (or `{times: null}`: no limit): 200 the setting; 400 a bad body. */
async function wakeStopRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const body = req.body;
  if (!isBodyObject(body) || Object.keys(body).length !== 1 || !("times" in body)) return { status: 400, body: { error: "invalid_body", message: `the body is {times}: a whole number from ${MIN_WAKE_STOP_TIMES} to ${MAX_WAKE_STOP_TIMES}, or null for no limit` } };
  try {
    return { status: 200, body: { setting: writeWakeStop(req.store, body.times === null ? null : { times: body.times as number }, req.now()) } };
  } catch (err) {
    if (err instanceof RangeError) return { status: 400, body: { error: "invalid_body", message: err.message } };
    throw err;
  }
}

async function watchdogRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const body = req.body;
  const reset = isBodyObject(body) && Object.keys(body).length === 1 && "setting" in body && body.setting === null;
  const valid = isBodyObject(body) && Object.keys(body).length === 2 && isWatchdogMinutes(body.after_minutes) && isWatchdogAction(body.action);
  if (!reset && !valid) {
    return { status: 400, body: { error: "invalid_body", message: `the body is {after_minutes, action}: a whole number from ${MIN_WATCHDOG_MINUTES} to ${MAX_WATCHDOG_MINUTES}, and one of ${LANE_WATCHDOG_ACTIONS.join(", ")}; or {setting: null} for the default` } };
  }
  const b = body as { after_minutes: number; action: (typeof LANE_WATCHDOG_ACTIONS)[number] };
  const setting = writeLaneWatchdog(req.store, reset ? null : { after_minutes: b.after_minutes, action: b.action }, req.now());
  return { status: 200, body: { setting: watchdogBody(setting) } };
}

/** `POST /automate/run-queue/:queue_id/move {position}`: 200 the queue in its new order; 400, 404 `not_queued`. */
async function moveRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const id = queueIdOf(req);
  if (id === undefined) return { status: 400, body: { error: "invalid_queue_id" } };
  const body = req.body;
  if (!isBodyObject(body) || Object.keys(body).length !== 1 || typeof body.position !== "number") {
    return { status: 400, body: { error: "invalid_body", message: "the body is {position}: 1 runs it next" } };
  }
  return answer(moveQueuedRun(req.store, id, body.position, req.now()));
}

/** `POST /automate/run-queue/:queue_id/remove {}`: 200 the queue without it; 404 `not_queued`; 409 `starting`. */
async function removeRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const id = queueIdOf(req);
  if (id === undefined) return { status: 400, body: { error: "invalid_queue_id" } };
  if (req.body !== undefined && req.body !== null && (!isBodyObject(req.body) || Object.keys(req.body).length !== 0)) {
    return { status: 400, body: { error: "invalid_body", message: "the body is {}" } };
  }
  return answer(dequeueRun(req.store, id, req.now()));
}

export const runQueueRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/automate/run-queue", handler: async (req: ContributedRouteRequest) => ({ status: 200, body: runQueueView(req.store) }) },
  { method: "PUT", path: "/automate/run-queue/limit", handler: limitRoute },
  { method: "POST", path: "/automate/run-queue/:queue_id/move", handler: moveRoute },
  { method: "POST", path: "/automate/run-queue/:queue_id/remove", handler: removeRoute },
  {
    method: "GET",
    path: "/automate/lane-watchdog",
    handler: async (req: ContributedRouteRequest) => {
      const view = laneWatchdogView(req.store);
      return { status: 200, body: { setting: watchdogBody(view.setting), waits: view.waits } };
    },
  },
  { method: "PUT", path: "/automate/lane-watchdog", handler: watchdogRoute },
  { method: "GET", path: "/automate/lane-limit", handler: async (req: ContributedRouteRequest) => ({ status: 200, body: laneSlotsView(req.store) }) },
  { method: "PUT", path: "/automate/lane-limit", handler: laneLimitRoute },
  // D162: the owner's limit on a repeating coordinator wake.
  { method: "GET", path: "/automate/wake-stop", handler: async (req: ContributedRouteRequest) => ({ status: 200, body: { setting: readWakeStop(req.store.dataDir) } }) },
  { method: "PUT", path: "/automate/wake-stop", handler: wakeStopRoute },
]);

/** The run-queue part (lq1): one read and three owner writes, D87's lane watchdog read and owner write, D119's lane limit read and owner write, and D162's repeat-wake limit read and owner write; no tool, no handler. */
export const runQueuePart: GuiPart = Object.freeze({
  name: "run-queue",
  tools: Object.freeze([]),
  routes: runQueueRoutes,
  handlers: Object.freeze({}),
});
