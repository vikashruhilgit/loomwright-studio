// The console's app failures part (D240): what the owner was told had failed, kept so it can be found later.
//
//   route   POST /app/failures   body {action, happened, code, at, request?, status?}: the app showed one failure. Appends one
//                                `app_failure` event, which Budget & audit lists. Answers {ok: true}; 400 bad_request on
//                                any other body; 403 to a kernel-started session or the `studio` CLI, as the heartbeat.
//
// Only closed shapes are kept: Studio's own words for the step, a route's declared pattern, a status and a code. A server's
// or the kernel's message, a path, an address or an id is refused by shape, so none can reach the event log through here.
// It is never an owner act (`countsAsOwnerSeen`): the app also sends it later, once the kernel answers again.
import type { ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { ConsolePart } from "./types.js";

export const APP_FAILURES_PATH = "/app/failures";
export const APP_FAILURE_EVENT = "app_failure";

/** Studio's own name for the step: words, no digit, `@` or `/`. */
const ACTION = /^[A-Za-z][A-Za-z ,'’()-]{0,79}$/;
/** A route's declared pattern (`POST /approvals/:id/approve`), never a filled one: no digit fits outside a parameter's name. */
const REQUEST = /^(?:GET|POST|PUT|DELETE) (?:\/(?::[a-z][a-z_]*|[a-z][a-z-]*))+$/;
const CODE = /^[a-z][a-z_]{0,63}$/;
const FIELDS: ReadonlySet<string> = new Set(["action", "happened", "code", "at", "request", "status"]);

const fits = (value: unknown, shape: RegExp): value is string => typeof value === "string" && shape.test(value);
const isTime = (value: unknown): value is string => typeof value === "string" && value.length <= 32 && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
const isStatus = (value: unknown): boolean => typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599;

async function record(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused" } };
  if (req.caller?.client === "cli") return { status: 403, body: { error: "cli_refused" } };
  const body = typeof req.body === "object" && req.body !== null && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};
  const { action, happened, code, at, request, status } = body;
  if (
    !Object.keys(body).every((key) => FIELDS.has(key)) ||
    !fits(action, ACTION) ||
    (happened !== "no" && happened !== "unknown") ||
    !fits(code, CODE) ||
    !isTime(at) ||
    (request !== undefined && !fits(request, REQUEST)) ||
    (status !== undefined && !isStatus(status))
  ) {
    return { status: 400, body: { error: "bad_request" } };
  }
  appendEvent(req.store, APP_FAILURE_EVENT, NO_REF, { action, happened, code, failed_at: at, ...(request === undefined ? {} : { request }), ...(status === undefined ? {} : { status }) }, req.now().toISOString());
  return { status: 200, body: { ok: true } };
}

export const appFailuresPart: ConsolePart = Object.freeze({
  name: "app-failures",
  tools: Object.freeze([]),
  routes: Object.freeze([{ method: "POST" as const, path: APP_FAILURES_PATH, handler: record }]),
  handlers: Object.freeze({}),
});
