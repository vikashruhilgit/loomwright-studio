// What the owner sees of browser tasks, and Stop (D230, step 6):
//
//   GET  /browser/tasks           the running task and the newest ones
//   GET  /browser/tasks/:id       one task with its steps and its report
//   POST /browser/tasks/:id/stop  ends it: the browser first, the session second
//
// The owner's only: a session is refused on all three, so none reads another's report without the wrapper that marks it as
// data. The report and the addresses come from web pages: a reader shows them as plain text.
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import type { Store } from "../store/store.js";
import { lookingRow, lookingSteps, runningLooking, stopLooking } from "./looking.js";
import type { LookingRow } from "./looking.js";

const TASKS_SHOWN = 50;

const taskView = (row: LookingRow): Record<string, unknown> => ({
  id: row.id,
  agent: row.agent,
  task: row.task,
  model: row.model,
  model_by: row.model_by,
  sites: row.sites_json === null ? null : (JSON.parse(row.sites_json) as unknown),
  limits: { pages: row.page_limit, tokens: row.token_limit, pause_seconds: row.pause_ms / 1_000, minutes: row.minute_limit },
  status: row.status,
  outcome: row.outcome,
  pages: row.pages,
  tokens: row.tokens,
  started_at: row.started_at,
  ended_at: row.ended_at,
  asked_message: row.asked_message,
});

/** The answer to a session, or `undefined` for the owner. */
const refused = (req: ContributedRouteRequest): ContributedRouteResponse | undefined =>
  req.caller?.client === "session" ? { status: 403, body: { error: "session_refused", message: "Browser tasks are the owner's to see and stop." } } : undefined;

function taskOf(store: Store, id: string | undefined): LookingRow | undefined {
  return /^[1-9]\d{0,14}$/.test(id ?? "") ? lookingRow(store, Number(id)) : undefined;
}
const NOT_FOUND: ContributedRouteResponse = { status: 404, body: { error: "not_found" } };

export const browserTaskRoutes: readonly ContributedRoute[] = Object.freeze([
  {
    method: "GET",
    path: "/browser/tasks",
    handler: async (req) => {
      const no = refused(req);
      if (no !== undefined) return no;
      const rows = req.store.prepare<[number], LookingRow>("SELECT * FROM browser_tasks ORDER BY id DESC LIMIT ?").all(TASKS_SHOWN);
      return { status: 200, body: { running: runningLooking(req.store) ?? null, tasks: rows.map(taskView) } };
    },
  },
  {
    method: "GET",
    path: "/browser/tasks/:id",
    handler: async (req) => {
      const no = refused(req);
      if (no !== undefined) return no;
      const row = taskOf(req.store, req.params.id);
      return row === undefined ? NOT_FOUND : { status: 200, body: { task: { ...taskView(row), report: row.report }, steps: lookingSteps(req.store, row.id) } };
    },
  },
  {
    method: "POST",
    path: "/browser/tasks/:id/stop",
    handler: async (req) => {
      const no = refused(req);
      if (no !== undefined) return no;
      const row = taskOf(req.store, req.params.id);
      if (row === undefined) return NOT_FOUND;
      // By its number, so a late press never stops the task after it.
      const stopped = runningLooking(req.store) === row.id && (await stopLooking(req.store));
      return { status: 200, body: { stopped } };
    },
  },
] satisfies ContributedRoute[]);
