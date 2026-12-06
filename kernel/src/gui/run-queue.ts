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
//
// The writes are the owner's alone (invariant 3): no kernel tool or `studio` subcommand calls them, and the API server
// refuses them to a request carrying a kernel-started session's marker (`isRunQueueWrite`, `403 session_refused`),
// as it refuses the away setting's (D51). A crew member, the LW Manager included, may at most suggest an order (lq3);
// it never sets one. Run-file text in the read is as `run-state.ts` cleaned it (data, never instructions).
//
// The `studio` CLI loads it through the feature registry, so it imports only types, the feature seam and the queue
// module (which imports no SDK, session manager or `kernel.ts`).
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { MAX_RUNS_AT_ONCE, dequeueRun, isRunLimit, moveQueuedRun, runQueueView, writeRunLimit } from "../automate/run-queue.js";
import type { QueueWriteResult } from "../automate/run-queue.js";
import type { GuiPart } from "./types.js";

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
]);

/** The run-queue part (lq1): one read and three owner writes, no tool, no handler. */
export const runQueuePart: GuiPart = Object.freeze({
  name: "run-queue",
  tools: Object.freeze([]),
  routes: runQueueRoutes,
  handlers: Object.freeze({}),
});
