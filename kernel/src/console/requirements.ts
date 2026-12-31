// The console's Requirements part (D135): a project's requirement files and its conversations with Loomwright's
// `/product-owner`, over `../loomwright/requirements.ts` (the reads) and `../loomwright/requirement-threads.ts` (the
// kernel-owned conversation).
//
//   GET  /loomwright/workspaces/:id/requirements                 the lists (requirements, plans, proposed, drafts) and
//                                                                the conversations, newest first
//   GET  /loomwright/workspaces/:id/requirements/file            one file's text for the preview (`?path=&place=meta|checkout`)
//   POST /loomwright/workspaces/:id/requirements/threads         the owner starts a conversation ({text, brainstorm?, refines?, drafts?})
//   GET  /loomwright/requirement-threads/:id                     one conversation: its turns, its files, its live session
//   POST /loomwright/requirement-threads/:id/turns               the owner's reply ({text, spoken?}): a session continuing the last one
//   POST /loomwright/requirement-threads/:id/add                 words the owner said while a spoken turn runs ({turn, text})
//   POST /loomwright/requirement-threads/:id/close               the owner closes it (kept)
//   POST /loomwright/requirement-threads/:id/reopen              the owner opens a closed one again; starts nothing
//   POST /loomwright/requirement-threads/:id/close-drafts        D195: the owner closes the drafts its published requirements
//                                                                cover ({drafts: [{path, became}]}); answers at once
//   POST /loomwright/workspaces/:id/requirements/mark-done       D322: the owner marks an item that looks already built done
//                                                                ({path, pr}); 200 {path, problem}: problem says why it is
//                                                                marked here but not published
//
// The writes start sessions in the owner's name, so each is the owner's command only: a kernel-started session is
// refused 403 `session_refused` (here, and before the body is read by the API server, `isRequirementWrite`). The
// session's own questions and held steps are answered through the existing approval routes. It needs the cockpit's
// engine (`cockpitEngineFor`); with none (the `studio` CLI) every route answers 503 `cockpit_unavailable`.
//
// Imports no Agent SDK and no session manager (the `studio` CLI loads the console).
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { addToRequirementTurn, closeRequirementThread, closeThreadDrafts, getThread, listRequirementThreads, reopenRequirementThread, replyRequirementThread, requirementThreadView, startRequirementThread } from "../loomwright/requirement-threads.js";
import type { RequirementThreadDeps } from "../loomwright/requirement-threads.js";
import { readHoldingRuns } from "../automate/run-history.js";
import { metaReadOf } from "../loomwright/meta-mirror.js";
import { readRequirementFile, requirementsView } from "../loomwright/requirements.js";
import { markRequirementDone } from "../loomwright/mark-done.js";
import { startOutlook } from "../loomwright/actions.js";
import { waitingItems } from "../loomwright/picked-items.js";
import { cockpitEngineFor } from "./loomwright.js";
import { emptyConsolePart } from "./types.js";
import type { ConsolePart } from "./types.js";
import { getSavedWorkspace } from "./workspaces.js";

/** Every route of this part, in order. */
export const REQUIREMENTS_ROUTES: readonly { readonly method: ContributedRoute["method"]; readonly path: string }[] = Object.freeze([
  { method: "GET", path: "/loomwright/workspaces/:id/requirements" },
  { method: "GET", path: "/loomwright/workspaces/:id/requirements/file" },
  { method: "POST", path: "/loomwright/workspaces/:id/requirements/threads" },
  { method: "POST", path: "/loomwright/workspaces/:id/requirements/mark-done" },
  { method: "GET", path: "/loomwright/requirement-threads/:id" },
  { method: "POST", path: "/loomwright/requirement-threads/:id/turns" },
  { method: "POST", path: "/loomwright/requirement-threads/:id/add" },
  { method: "POST", path: "/loomwright/requirement-threads/:id/close" },
  { method: "POST", path: "/loomwright/requirement-threads/:id/reopen" },
  { method: "POST", path: "/loomwright/requirement-threads/:id/close-drafts" },
]);

const UNAVAILABLE: ContributedRouteResponse = Object.freeze({
  status: 503,
  body: Object.freeze({ error: "cockpit_unavailable", message: "the Loomwright cockpit runs only inside the kernel daemon" }),
});
const SESSION_REFUSED: ContributedRouteResponse = Object.freeze({
  status: 403,
  body: Object.freeze({ error: "session_refused", message: "a requirements conversation is the owner's, from the Requirements tab: a session can't start or answer one" }),
});

const BAD_REQUEST: ReadonlySet<string> = new Set(["invalid_input", "invalid_path"]);
const NOT_FOUND: ReadonlySet<string> = new Set(["not_found", "workspace_unknown", "thread_unknown", "action_unknown"]);

function refusal(error: string, message: string): ContributedRouteResponse {
  return { status: BAD_REQUEST.has(error) ? 400 : NOT_FOUND.has(error) ? 404 : 409, body: { error, message } };
}

const POSITIVE_INT = /^[1-9][0-9]{0,15}$/;
function idParam(raw: string | undefined): number | undefined {
  const text = raw ?? "";
  const id = Number(text);
  return POSITIVE_INT.test(text) && Number.isSafeInteger(id) ? id : undefined;
}

const notFound = (what: string, raw: string | undefined): ContributedRouteResponse => refusal("not_found", `no ${what} ${JSON.stringify((raw ?? "").slice(0, 32))}`);

/** Whether `method path` starts or answers a requirements conversation: refused to a kernel-started session (D135). */
export function isRequirementWrite(method: string | undefined, path: string): boolean {
  if (method !== "POST") return false;
  return /^\/loomwright\/workspaces\/[^/]+\/requirements\/(threads|mark-done)$/.test(path) || /^\/loomwright\/requirement-threads\/[^/]+\/(turns|add|close|reopen|close-drafts)$/.test(path);
}

type Handler = (deps: RequirementThreadDeps, req: ContributedRouteRequest) => Promise<ContributedRouteResponse> | ContributedRouteResponse;

function withDeps(handler: Handler, write = false): ContributedRoute["handler"] {
  return async (req) => {
    if (write && req.caller?.client === "session") return SESSION_REFUSED;
    const engine = cockpitEngineFor(req.store);
    return engine === undefined ? UNAVAILABLE : handler(engine, req);
  };
}

const bodyOf = (req: ContributedRouteRequest): Record<string, unknown> | undefined => {
  const body: unknown = req.body ?? {};
  return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
};

const listRoute = withDeps((deps, req) => {
  const id = idParam(req.params.id);
  const ws = id === undefined ? undefined : getSavedWorkspace(req.store, id);
  if (ws === undefined) return notFound("saved workspace", req.params.id);
  const target = deps.actions.targetOf(ws.id);
  // D295: the runs that hold each item, for the mark that says it is in another run too.
  // D194: what ticking an item would do now, and the items already waiting in a queued run. Null: no usable Loomwright here.
  const start = "error" in target ? null : startOutlook(deps.actions, target);
  return { status: 200, body: { ...requirementsView(req.store, ws), start, waiting: waitingItems(req.store, ws), holding_runs: readHoldingRuns(ws.path, metaReadOf(req.store.dataDir, ws).read), threads: listRequirementThreads(deps, ws.id) } };
});

const fileRoute = withDeps((_deps, req) => {
  const id = idParam(req.params.id);
  const ws = id === undefined ? undefined : getSavedWorkspace(req.store, id);
  if (ws === undefined) return notFound("saved workspace", req.params.id);
  const path = typeof req.query.path === "string" ? req.query.path : "";
  const place = req.query.place === "checkout" ? "checkout" : req.query.place === "meta" ? "meta" : undefined;
  if (place === undefined) return refusal("invalid_input", "place must be meta or checkout");
  const read = readRequirementFile(req.store, ws, path, place);
  return read.ok ? { status: 200, body: { path: read.path, place: read.place, title: read.title, text: read.text } } : refusal(read.error, read.message);
});

const startRoute = withDeps(async (deps, req) => {
  const id = idParam(req.params.id);
  if (id === undefined || getSavedWorkspace(req.store, id) === undefined) return notFound("saved workspace", req.params.id);
  const body = bodyOf(req);
  if (body === undefined) return refusal("invalid_input", "the body must be a JSON object {text, brainstorm?, refines?, drafts?}");
  const started = await startRequirementThread(deps, { workspaceId: id, text: body.text, brainstorm: body.brainstorm, refines: body.refines, drafts: body.drafts });
  return started.ok ? { status: 200, body: { thread: started.thread.id, turn: started.turn } } : refusal(started.error, started.message);
}, true);

const threadRoute = withDeps((deps, req) => {
  const id = idParam(req.params.id);
  const thread = id === undefined ? undefined : getThread(req.store, id);
  if (thread === undefined) return notFound("requirements conversation", req.params.id);
  const ws = getSavedWorkspace(req.store, thread.workspace_id);
  if (ws === undefined) return notFound("saved workspace", String(thread.workspace_id));
  return { status: 200, body: { thread: requirementThreadView(deps, thread.id, ws.path) } };
});

const replyRoute = withDeps(async (deps, req) => {
  const id = idParam(req.params.id);
  if (id === undefined) return notFound("requirements conversation", req.params.id);
  const body = bodyOf(req);
  if (body === undefined) return refusal("invalid_input", "the body must be a JSON object {text, spoken?}");
  const sent = await replyRequirementThread(deps, { threadId: id, text: body.text, spoken: body.spoken });
  return sent.ok ? { status: 200, body: { thread: sent.thread.id, turn: sent.turn } } : refusal(sent.error, sent.message);
}, true);

const addRoute = withDeps(async (deps, req) => {
  const id = idParam(req.params.id);
  if (id === undefined) return notFound("requirements conversation", req.params.id);
  const { sessions, serialized } = req;
  if (sessions === undefined || serialized === undefined) return UNAVAILABLE;
  const body = bodyOf(req);
  // Nothing is awaited in there: what is checked is still true when the session is stopped.
  const added = await serialized(async () => addToRequirementTurn(deps, sessions, { threadId: id, turn: body?.turn, text: body?.text }));
  return added.ok ? { status: 200, body: { thread: id, turn: body?.turn, text: added.text, restarts: added.restarts } } : refusal(added.error, added.message);
}, true);

const closeRoute = withDeps((deps, req) => {
  const id = idParam(req.params.id);
  if (id === undefined) return notFound("requirements conversation", req.params.id);
  const closed = closeRequirementThread(deps, id);
  return closed.ok ? { status: 200, body: { thread: closed.thread.id, status: closed.thread.status } } : refusal(closed.error, closed.message);
}, true);

const reopenRoute = withDeps((deps, req) => {
  const id = idParam(req.params.id);
  if (id === undefined) return notFound("requirements conversation", req.params.id);
  const opened = reopenRequirementThread(deps, id);
  return opened.ok ? { status: 200, body: { thread: opened.thread.id, status: opened.thread.status } } : refusal(opened.error, opened.message);
}, true);

const closeDraftsRoute = withDeps((deps, req) => {
  const id = idParam(req.params.id);
  const thread = id === undefined ? undefined : getThread(req.store, id);
  const ws = thread === undefined ? undefined : getSavedWorkspace(req.store, thread.workspace_id);
  if (thread === undefined || ws === undefined) return notFound("requirements conversation", req.params.id);
  const closing = closeThreadDrafts(deps, thread.id, ws.path, bodyOf(req)?.drafts);
  return closing.ok ? { status: 202, body: { thread: thread.id, drafts: closing.drafts } } : refusal(closing.error, closing.message);
}, true);

const markDoneRoute = withDeps(async (deps, req) => {
  const id = idParam(req.params.id);
  if (id === undefined || getSavedWorkspace(req.store, id) === undefined) return notFound("saved workspace", req.params.id);
  const body = bodyOf(req);
  const marked = await markRequirementDone(deps.actions, id, body?.path, body?.pr, () => deps.metaFetch?.(id));
  return marked.ok ? { status: 200, body: { path: body?.path, problem: marked.problem } } : refusal(marked.error, marked.message);
}, true);

const HANDLERS: Readonly<Record<string, ContributedRoute["handler"]>> = {
  "GET /loomwright/workspaces/:id/requirements": listRoute,
  "GET /loomwright/workspaces/:id/requirements/file": fileRoute,
  "POST /loomwright/workspaces/:id/requirements/threads": startRoute,
  "POST /loomwright/workspaces/:id/requirements/mark-done": markDoneRoute,
  "GET /loomwright/requirement-threads/:id": threadRoute,
  "POST /loomwright/requirement-threads/:id/turns": replyRoute,
  "POST /loomwright/requirement-threads/:id/add": addRoute,
  "POST /loomwright/requirement-threads/:id/close": closeRoute,
  "POST /loomwright/requirement-threads/:id/reopen": reopenRoute,
  "POST /loomwright/requirement-threads/:id/close-drafts": closeDraftsRoute,
};

const routes: readonly ContributedRoute[] = Object.freeze(
  REQUIREMENTS_ROUTES.map((r) => Object.freeze({ method: r.method, path: r.path, handler: HANDLERS[`${r.method} ${r.path}`] as ContributedRoute["handler"] })),
);

export const requirementsPart: ConsolePart = Object.freeze({ ...emptyConsolePart("requirements"), routes });
