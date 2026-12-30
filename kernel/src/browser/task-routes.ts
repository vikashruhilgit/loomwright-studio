// What the owner sees of browser tasks, and Stop (D230, step 6):
//
//   GET  /browser/tasks           the running task and the newest ones
//   GET  /browser/tasks/:id       one task with its steps, its report and the message it came from
//   POST /browser/tasks/:id/stop  ends it: the browser first, the session second
//
// The owner's only: a session is refused on all three, so none reads another's report without the wrapper that marks it as
// data. The report and the addresses come from web pages: a reader shows them as plain text.
import { isOwnerSource } from "../brain/context.js";
import { getBrainMessage, pagePartsSent, pageRead, pageSent } from "../brain/messages.js";
import { ownPayloadOf } from "../brain/place.js";
import { getMessageThread, referencesOf } from "../brain/threads.js";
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

/**
 * The owner's message the task came from, for "Start again": enough to send it once more with `POST /ask`.
 *
 * `typed` is false for one that was spoken, came from the command line or a session, or can't be read. What the window sends
 * counts as typed, and typed words may name a model (D255), so the window must not send such a message by itself.
 *
 * `continues` is the message itself when its words lean on more than themselves: it was a reply, brought another chat along,
 * or said what the owner had open. Null for one that began a chat, which can be sent as it was.
 */
function askedOf(store: Store, { agent, asked_message }: LookingRow): Record<string, unknown> | null {
  const row = asked_message === null ? undefined : getBrainMessage(store, asked_message);
  // Not one that sent a page or parts of one (D296, D299, D302): its address is the site's words, and the message box would make them the owner's. A text is gone.
  if (row === undefined || row.agent !== agent || !isOwnerSource(row.source) || pageSent(row) !== undefined || pageRead(row) !== undefined || pagePartsSent(row) !== undefined) return null;
  const payload = ownPayloadOf(store, row);
  const thread = getMessageThread(store, row.id);
  const leans = (thread !== undefined && thread.continues !== null) || referencesOf(thread).length > 0 || payload?.place !== undefined;
  return { text: row.text, typed: payload?.typed === true, continues: leans ? row.id : null, workspace: row.workspace };
}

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
      return row === undefined ? NOT_FOUND : { status: 200, body: { task: { ...taskView(row), report: row.report }, steps: lookingSteps(req.store, row.id), asked: askedOf(req.store, row) } };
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
