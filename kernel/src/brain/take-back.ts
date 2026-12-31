// The owner takes back a message Studio has not begun to answer (D322): `POST /messages/:id/take-back`.
//
// Begun means that a session is being started for it: the handler's `start-session` step exists. Until then the message
// is ended and its queued event closed in one transaction, so no later delivery answers it. A handler that already read
// the row and has not reached that step looks once more there (`isTakenBack`) and starts nothing.
//
// The row stays, `failed` with `TAKEN_BACK`, so whatever waits for it sees an end. Chat leaves it out, and so does what
// an agent is told of the thread (`threadMessages`): the owner took the words back.
import type { ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { stepPrefix } from "../loop/queue.js";
import { getWorkStep } from "../loop/steps.js";
import { TAKEN_BACK, getBrainMessage, updateBrainMessage } from "./messages.js";
import { getMessageThread, referencesOf, writtenByStudio } from "./threads.js";

export const MESSAGE_TAKEN_BACK_EVENT = "message_taken_back";
/** The handler's step that starts the session: from here on the answer has begun. */
export const START_STEP = "start-session";

export async function takeBackMessage(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const { store } = req;
  const raw = req.params.id ?? "";
  const id = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(id)) return { status: 400, body: { error: "invalid_id" } };
  if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "only the owner takes a message back: a session can't" } };
  return store.transaction((): ContributedRouteResponse => {
    const row = getBrainMessage(store, id);
    if (row === undefined) return { status: 404, body: { error: "not_found" } };
    if (row.source !== "ask" || writtenByStudio(store, id)) return { status: 409, body: { error: "not_yours", message: "only a message you sent can be taken back" } };
    const at = req.now();
    const begun = getWorkStep(store, `${stepPrefix(row.queue_id)}${START_STEP}`) !== undefined;
    // A message that is answered again (added words, a replay) has a closed first event: its answer had begun.
    const waits = !begun && (row.status === "queued" || row.status === "parked") && store.prepare("UPDATE event_queue SET status = 'done', done_at = ? WHERE id = ? AND status = 'pending'").run(at.toISOString(), row.queue_id).changes === 1;
    if (!waits) return { status: 409, body: { error: "already_begun", message: "its answer has already begun" } };
    updateBrainMessage(store, id, ["queued", "parked"], { status: "failed", detail: TAKEN_BACK }, at);
    appendEvent(store, MESSAGE_TAKEN_BACK_EVENT, NO_REF, { message: id, agent: row.agent }, at.toISOString());
    const thread = getMessageThread(store, id);
    return { status: 200, body: { message_id: id, text: row.text, continues: thread?.continues ?? null, references: referencesOf(thread).map((ref) => ({ ...ref, agent: getBrainMessage(store, ref.thread)?.agent ?? row.agent })) } };
  });
}
