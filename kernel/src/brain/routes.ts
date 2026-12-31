// The brain's routes on the loopback API (reached only with the bearer
// token): what `studio ask` and `studio messages` call.
//
//   POST /ask            body {text, agent?, workspace?, continues?, references?, place?, spoken?, heard?, around?, humour?} (text 1-8000 characters, not blank)
//                        202 {message_id, queue_id}
//   GET  /messages/:id   200 the `brain_messages` row (status, session_id, reply_text, detail, …)
//   GET  /messages       200 {messages: [...]}, newest last: the 50 newest rows
//                        (`?all=1`: at most `MAX_MESSAGES_LIST`); `?agent=<id>` only that agent's
//   POST /messages/:id/add  body {text}: words the owner added while Wright answers (D280, `./join.ts`)
//                        200 {message_id, text, restarts}; 409 {error} when it can't join: the words are a message of their own
//   POST /messages/:id/take-back   the owner takes back a message whose answer hasn't begun (D322, `./take-back.ts`)
//                        200 {message_id, text, continues, references}; 409 already_begun / not_yours
//
// `POST /ask` refuses, queueing nothing: `400 invalid_body`; `409
// kill_switch_engaged`; `404 no_such_agent` (an `agent` that is neither
// `wright` nor a registered crew member); `409 agent_off`; `409 model_unset`
// with the settings `file` and `field: "model"` (Wright's file is created
// first when absent, so the refusal names one that exists); `409
// settings_invalid` with the `file`; `409 settings_missing` with the `file`
// (a crew member's file is never created here: this route only reads);
// `409 workspace_not_listed` (a `workspace` not in the agent's settings
// `workspaces`; Wright lists none; a `continues` with no `workspace` inherits
// the continued row's workspace, checked the same way, so a reply in a
// workspace thread resumes in that folder); `409 continues_invalid` with `reason`
// `no_such_message`, `other_agent` or `never_started` (a `continues` row that
// is missing, another agent's, or never had a session; `400 invalid_body` when
// it is not a positive integer); `409 history_too_large` with `{thread, size,
// bound}` (a reference past `MAX_THREAD_HISTORY_CHARS`, or all of them past
// `MAX_THREAD_HISTORY_TOTAL_CHARS`, `thread` null; `400 invalid_body` for
// malformed `references` or one naming no thread). `place` is what
// the owner had open when they wrote (`./place.ts`, D216): `400 invalid_body` when it is
// not in that grammar, or when the message is not for Wright (a crew member sees
// only its own items). `spoken: true` says the owner said it out loud (`./spoken.ts`), so the
// kernel holds each change its session tries until the owner's spoken yes: `400 invalid_body` for any other value, or
// when the message is not for Wright. `heard: true` says the owner heard the whole answer it `continues`, so a yes can
// count: `400` without `spoken` and `continues`. `around` is what the Mac noticed about how it was said (`parseAround`). `humour` is how much of it the owner chose for a talk (`parseHumour`), only with `spoken`. A kernel-started session sends neither (`403 session_refused`). `agent` absent is Wright,
// answered exactly as before crew members existed. Otherwise it queues the
// message for the agent (payload `{text, agent}`, plus `workspace`, `place`, `spoken`, `heard`, `around` and `humour` when
// given, and `typed` when the owner typed it in the app: `typedMark`) and writes its row (`queued`, source `ask`, `from_agent` null, depth
// 0) in ONE transaction, the queue row first (the row's `queue_id` references
// it), with its thread data (`./threads.ts`) when it carries `continues` or
// `references`. A body with neither writes exactly what it did before threads.
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { getAgent } from "../agents/registry.js";
import { readAgentSettings } from "../agents/settings.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse, RouteCaller } from "../features/contribution.js";
import { enqueueEvent } from "../loop/queue.js";
import { MAX_MESSAGE_CHARS } from "./context.js";
import { listedWorkspace } from "./handler.js";
import { addToMessage } from "./join.js";
import { takeBackMessage } from "./take-back.js";
import { ensureBrainMessage, getBrainMessage, listBrainMessages } from "./messages.js";
import { parsePlace } from "./place.js";
import type { MessagePlace } from "./place.js";
import { readWrightSettings } from "./settings.js";
import { parseAround, parseHumour } from "./spoken.js";
import { continuesCheck, parseReferences, recordMessageThread, referenceProblem, referencesHistory } from "./threads.js";
import type { ThreadReference } from "./threads.js";

const ID = /^[1-9]\d*$/;

/** The agent `studio ask` talks to when it names none. */
export const ASK_AGENT = "wright";

/** How many rows `GET /messages` answers without `all`: a display bound, not a policy. */
export const DEFAULT_MESSAGES_LIST = 50;
/** The most rows `GET /messages?all=1` answers. */
export const MAX_MESSAGES_LIST = 200;

/** The text `POST /ask` accepts: a string of 1 to `MAX_MESSAGE_CHARS` characters that is not blank. */
export function askTextProblem(text: unknown): string | undefined {
  if (typeof text !== "string") return "text must be a string";
  if (text.trim() === "") return "text must not be blank";
  if (text.length > MAX_MESSAGE_CHARS) return `text must be at most ${MAX_MESSAGE_CHARS} characters`;
  return undefined;
}

/**
 * The payload's mark on text the owner typed in Studio's window: only that can change a browser task's model (D255).
 * Absent for a session, the CLI, a caller nobody named and spoken words, so a message without it never counts. It rests
 * on the caller's label, which is not a credential (`ContributedRouteRequest.caller`).
 */
export function typedMark(caller: RouteCaller | undefined, spoken = false): { readonly typed?: true } {
  return caller?.client === "app" && !spoken ? { typed: true } : {};
}

/** The settings a message for `agent` would run with: its `workspaces`, or the refusal `POST /ask` answers. Reads only (Wright's file excepted: created when absent). */
function askSettings(dataDir: string, agent: string): { readonly ok: true; readonly workspaces: readonly string[] } | ContributedRouteResponse {
  if (agent === ASK_AGENT) {
    const settings = readWrightSettings(dataDir);
    if (settings.ok) return { ok: true, workspaces: [] };
    return settings.error === "model_unset"
      ? { status: 409, body: { error: "model_unset", file: settings.file, field: "model", message: settings.message } }
      : { status: 409, body: { error: "settings_invalid", file: settings.file, message: settings.message } };
  }
  const settings = readAgentSettings(dataDir, agent);
  if (settings.ok) return { ok: true, workspaces: settings.settings.workspaces ?? [] };
  switch (settings.error) {
    case "model_unset":
      return { status: 409, body: { error: "model_unset", file: settings.file, field: "model", message: settings.message } };
    case "settings_invalid":
      return { status: 409, body: { error: "settings_invalid", file: settings.file, message: settings.message } };
    case "settings_missing":
      return { status: 409, body: { error: "settings_missing", file: settings.file, message: settings.message } };
    case "agent_id_invalid":
      return { status: 404, body: { error: "no_such_agent" } };
  }
}

/**
 * The workspace a continuation runs in: `explicit` when the body names one,
 * else the continued row's (`inherited`, null for the memory folder), so a
 * reply resumes in the folder its thread ran in. A workspace that is no
 * longer in `workspaces` is refused (`409 workspace_not_listed`), the same
 * as one the body names.
 */
export function continuationWorkspace(workspaces: readonly string[], explicit: string | undefined, inherited: string | null): { readonly ok: true; readonly workspace: string | null } | ContributedRouteResponse {
  const workspace = explicit ?? inherited;
  if (workspace !== null && listedWorkspace(workspaces, workspace) === undefined) return { status: 409, body: { error: "workspace_not_listed" } };
  return { ok: true, workspace };
}

/** `agent`'s settings `workspaces` for a route that queues a continuation, or the refusal `POST /ask` answers. */
export function continuationWorkspaces(dataDir: string, agent: string): { readonly ok: true; readonly workspaces: readonly string[] } | ContributedRouteResponse {
  return askSettings(dataDir, agent);
}

async function ask(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const body = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { status: 400, body: { error: "invalid_body", message: "the body must be a JSON object {text}" } };
  const { text, agent: rawAgent, workspace, continues, references: rawReferences, place: rawPlace, spoken, heard, around: rawAround, humour: rawHumour } = body as { humour?: unknown; text?: unknown; heard?: unknown; around?: unknown; place?: unknown; spoken?: unknown; agent?: unknown; workspace?: unknown; continues?: unknown; references?: unknown };
  const problem = askTextProblem(text);
  if (problem !== undefined) return { status: 400, body: { error: "invalid_body", message: problem } };
  if (workspace !== undefined && typeof workspace !== "string") return { status: 400, body: { error: "invalid_body", message: "workspace must be a string" } };
  if (continues !== undefined && (typeof continues !== "number" || !Number.isSafeInteger(continues) || continues < 1)) {
    return { status: 400, body: { error: "invalid_body", message: "continues must be a positive integer message id" } };
  }
  let references: readonly ThreadReference[] = [];
  if (rawReferences !== undefined) {
    const parsed = parseReferences(rawReferences);
    if (!parsed.ok) return { status: 400, body: { error: "invalid_body", message: parsed.message } };
    references = parsed.references;
  }
  let place: MessagePlace | undefined;
  if (rawPlace !== undefined) {
    const parsed = parsePlace(rawPlace);
    if (!parsed.ok) return { status: 400, body: { error: "invalid_body", message: parsed.message } };
    if (rawAgent !== undefined && rawAgent !== ASK_AGENT) return { status: 400, body: { error: "invalid_body", message: "place is only for a message to Wright" } };
    place = parsed.place;
  }
  if (spoken !== undefined) {
    if (spoken !== true) return { status: 400, body: { error: "invalid_body", message: "spoken must be true or absent" } };
    if (rawAgent !== undefined && rawAgent !== ASK_AGENT) return { status: 400, body: { error: "invalid_body", message: "spoken is only for a message to Wright" } };
    if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "only the owner speaks to Wright: a session can't" } };
  }
  if (heard !== undefined && (heard !== true || spoken !== true || continues === undefined)) return { status: 400, body: { error: "invalid_body", message: "heard must be true, on a spoken message that continues another" } };
  const around = rawAround === undefined ? undefined : parseAround(rawAround);
  if (rawAround !== undefined && (around === undefined || spoken !== true)) return { status: 400, body: { error: "invalid_body", message: "around must be {asked?: true, after_s?: 0-3600, faint?: true, noise?: true, added?: true}, on a spoken message" } };
  const humour = parseHumour(rawHumour);
  if (rawHumour !== undefined && (humour === undefined || spoken !== true)) return { status: 400, body: { error: "invalid_body", message: "humour must be \"light\" or \"playful\", on a spoken message" } };
  if (isKillSwitchEngaged(req.store)) return { status: 409, body: { error: "kill_switch_engaged" } };

  // The agent: Wright when absent; else Wright or a registered crew member that is `active`.
  const agent = rawAgent === undefined ? ASK_AGENT : rawAgent;
  if (typeof agent !== "string") return { status: 404, body: { error: "no_such_agent" } };
  if (agent !== ASK_AGENT) {
    const member = getAgent(req.store, agent);
    if (member === undefined) return { status: 404, body: { error: "no_such_agent" } };
    if (member.status !== "active") return { status: 409, body: { error: "agent_off" } };
  }

  // Before anything is queued: the one settings reader (it creates Wright's file when absent).
  const settings = askSettings(req.store.dataDir, agent);
  if (!("ok" in settings)) return settings;
  if (workspace !== undefined && listedWorkspace(settings.workspaces, workspace) === undefined) return { status: 409, body: { error: "workspace_not_listed" } };

  // Thread data, checked before anything is queued: never a fresh session silently in place of a refused continuation.
  let threadId: number | undefined;
  let rowWorkspace: string | null = workspace ?? null;
  if (continues !== undefined) {
    const check = continuesCheck(req.store, agent, continues as number);
    if (!check.ok) return { status: 409, body: { error: "continues_invalid", reason: check.reason, continues } };
    threadId = check.threadId;
    const inherited = continuationWorkspace(settings.workspaces, workspace, check.row.workspace);
    if (!("ok" in inherited)) return inherited;
    rowWorkspace = inherited.workspace;
  }
  for (const ref of references) {
    const problem = referenceProblem(req.store, ref);
    if (problem !== undefined) return { status: 400, body: { error: "invalid_body", message: `references: ${problem}` } };
  }
  const sized = referencesHistory(req.store, references);
  if (!sized.ok) return { status: 409, body: { error: "history_too_large", ...sized.tooLarge } };

  const at = req.now();
  const { messageId, queueId } = req.store.transaction(() => {
    const payload = { text: text as string, agent, ...(rowWorkspace === null ? {} : { workspace: rowWorkspace }), ...(place === undefined ? {} : { place }), ...(spoken === true ? { spoken } : {}), ...(heard === true ? { heard } : {}), ...(around === undefined ? {} : { around }), ...(humour === undefined ? {} : { humour }), ...typedMark(req.caller, spoken === true) };
    const queued = enqueueEvent(req.store, { kind: "message", payload }, at);
    const row = ensureBrainMessage(
      req.store,
      { queueId: queued.id, agent, source: "ask", text: text as string, fromAgent: null, depth: 0, workspace: rowWorkspace },
      at,
    );
    if (threadId !== undefined || references.length > 0) {
      recordMessageThread(req.store, { messageId: row.id, threadId: threadId ?? row.id, continues: (continues as number | undefined) ?? null, references }, at);
    }
    return { messageId: row.id, queueId: queued.id };
  });
  req.nudge?.();
  return { status: 202, body: { message_id: messageId, queue_id: queueId } };
}

async function message(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const raw = req.params.id ?? "";
  const id = Number(raw);
  if (!ID.test(raw) || !Number.isSafeInteger(id)) return { status: 400, body: { error: "invalid_id" } };
  const row = getBrainMessage(req.store, id);
  return row === undefined ? { status: 404, body: { error: "not_found" } } : { status: 200, body: row };
}

async function messages(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const agent = req.query.agent;
  if (agent === "") return { status: 400, body: { error: "invalid_agent" } };
  const limit = req.query.all === "1" || req.query.all === "true" ? MAX_MESSAGES_LIST : DEFAULT_MESSAGES_LIST;
  return { status: 200, body: { messages: listBrainMessages(req.store, { ...(agent === undefined ? {} : { agent }), limit }) } };
}

export const brainRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "POST", path: "/ask", handler: ask },
  { method: "POST", path: "/messages/:id/add", handler: addToMessage },
  { method: "POST", path: "/messages/:id/take-back", handler: takeBackMessage },
  { method: "GET", path: "/messages/:id", handler: message },
  { method: "GET", path: "/messages", handler: messages },
]);
