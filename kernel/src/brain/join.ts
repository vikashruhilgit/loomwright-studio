// Words the owner adds to a request Wright is still on (D280): `POST /messages/:id/add`.
//
// The kernel decides whether the turn may be replaced, never the window: it is the owner's own spoken message, still being
// answered, by a session that has done nothing but look (`SessionManager.replaceSession`). Then, in one step, the message
// gets both parts as its text, goes back to `queued` with one new event that answers it, and the session is stopped. So the
// chat keeps one message with one answer, and a kernel that stops in between answers it after the restart.
//
// Refused, the words are the window's to send as a message of their own.
//
// - A joined message is never a yes to a change (`talkYesOf` isn't asked): added words can't become one.
// - The new session goes on in the stopped one's conversation. The kernel counts a turn's tokens at its result, and a
//   stopped turn's only at the next result of the same conversation (`../budget/meter.ts`): a new one would hide them.
// - `MAX_JOINS` bounds the restarts, so talk near the Mac can't restart one request for ever.
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { writeLiveReply } from "../api/live-replies.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { appendEvent } from "../loop/internal.js";
import { enqueueEvent } from "../loop/queue.js";
import { getWorkStep, runStep } from "../loop/steps.js";
import type { Store } from "../store/store.js";
import { MAX_MESSAGE_CHARS } from "./context.js";
import { getBrainMessage, requeueBrainMessage } from "./messages.js";
import type { BrainMessageRow } from "./messages.js";
import { messageSpokenOf } from "./spoken.js";
import { getMessageThread, recordMessageThread } from "./threads.js";

/** The most times one request is started again. */
export const MAX_JOINS = 3;
export const MESSAGE_JOINED_EVENT = "message_joined";
/** How soon a joined message whose stopped session hasn't ended yet is looked at again. */
export const JOIN_RECHECK_MS = 100;
/** The payload key of a joined message's event. It counts only when the step below names that event. */
const JOINS_KEY = "joins";

interface Join {
  readonly queue: number;
  /** The session that was stopped. */
  readonly stopped: number;
  /** Whether its conversation had begun, so the next session can go on in it. */
  readonly begun: boolean;
}
const stepKey = (messageId: number, n: number): string => `brain:join:${messageId}:${n}`;

/** Every time message `id` was started again, oldest first. */
function joinsOf(store: Store, id: number): Join[] {
  const joins: Join[] = [];
  for (let n = 1; n <= MAX_JOINS; n += 1) {
    const step = getWorkStep(store, stepKey(id, n));
    if (step?.status !== "done") break;
    joins.push(step.result as Join);
  }
  return joins;
}

/** Whether the owner added words to message `id` while it was answered. */
export const wasJoined = (store: Store, id: number): boolean => getWorkStep(store, stepKey(id, 1))?.status === "done";

/** The message event `eventId` answers again, and the session it takes the place of; undefined for every other event. */
export function joinedOf(store: Store, eventId: number, payload: Readonly<Record<string, unknown>>): { readonly row: BrainMessageRow; readonly join: Join } | undefined {
  const id = payload[JOINS_KEY];
  if (typeof id !== "number") return undefined;
  const join = joinsOf(store, id).find((j) => j.queue === eventId);
  const row = join === undefined ? undefined : getBrainMessage(store, id);
  return row === undefined || join === undefined ? undefined : { row, join };
}

/** For Wright, right before a joined message. */
export const JOINED_LINES =
  "The owner said this message in parts, one on each line, and added to it while you were at work on it. If you had begun to answer an earlier part, that was stopped: it doesn't count, and they may have heard only its start. " +
  "Answer all of it now, once, without saying that you start again. Where the parts differ, the last one wins. If words seem misheard, work out what they mean from the whole talk, and ask only when it matters. " +
  "If one of the parts isn't meant for you, answer the others.";

type Refusal = "not_joinable" | "not_started" | "answered" | "acted" | "limit" | "too_long";

/** Adds `text` to message `id`. The one place that starts a request again. */
export async function addToMessage(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const { store, sessions, serialized } = req;
  const raw = req.params.id ?? "";
  const id = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(id)) return { status: 400, body: { error: "invalid_id" } };
  const text = (req.body as { text?: unknown } | null | undefined)?.text;
  if (typeof text !== "string" || text.trim() === "") return { status: 400, body: { error: "invalid_body", message: "the body must be {text}, not blank" } };
  if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "only the owner speaks to Wright: a session can't" } };
  if (sessions === undefined || serialized === undefined) return { status: 503, body: { error: "sessions_unavailable" } };
  const refuse = (reason: Refusal): ContributedRouteResponse => ({ status: 409, body: { error: reason } });

  return serialized(async () => {
    // Nothing is awaited in here: what is checked is still true when the session is stopped.
    if (isKillSwitchEngaged(store)) return { status: 409, body: { error: "kill_switch_engaged" } };
    const row = getBrainMessage(store, id);
    if (row === undefined) return { status: 404, body: { error: "not_found" } };
    if (row.agent !== "wright" || row.source !== "ask" || !messageSpokenOf(store, row)) return refuse("not_joinable");
    if (row.status === "replied" || row.status === "failed") return refuse("answered");
    if (row.status !== "running" || row.session_id === null) return refuse("not_started");
    const n = joinsOf(store, id).length + 1;
    if (n > MAX_JOINS) return refuse("limit");
    const whole = `${row.text}\n${text.trim()}`;
    if (whole.length > MAX_MESSAGE_CHARS) return refuse("too_long");
    // Another message goes on from this one already.
    if (store.prepare<[number], number>("SELECT 1 FROM brain_message_threads WHERE continues = ? LIMIT 1").pluck().get(id) !== undefined) return refuse("answered");
    const stopped = row.session_id;
    const begun = sessions.getSession(stopped)?.status === "running";
    const at = req.now();
    const done = sessions.replaceSession(stopped, () =>
      store.transaction(() => {
        if (!requeueBrainMessage(store, id, whole, at)) throw new Error(`message ${id} was no longer running`);
        const queued = enqueueEvent(store, { kind: "message", payload: { agent: row.agent, text: whole, [JOINS_KEY]: id } }, at);
        // Its own thread when it has none: a conversation that turns out to be gone is replayed by it (`queueReplay`).
        if (getMessageThread(store, id) === undefined) recordMessageThread(store, { messageId: id, threadId: id, continues: null, references: [] }, at);
        runStep(store, stepKey(id, n), (): Join => ({ queue: queued.id, stopped, begun }), { now: () => at });
        appendEvent(store, MESSAGE_JOINED_EVENT, { sessionId: stopped, taskId: null }, { message: id, restarts: n }, at.toISOString());
      }),
    );
    if (!done.ok) return refuse(done.reason === "acted" ? "acted" : "answered");
    // What the windows show of the stopped answer goes at once.
    writeLiveReply(store, id, row.agent, "", true);
    // The next session starts when this one has ended: it goes on in the same conversation.
    void done.ended.then(() => req.nudge?.(), () => req.nudge?.());
    return { status: 200, body: { message_id: id, text: whole, restarts: n } };
  });
}
