// What a stop at a token limit (D327, `../budget/token-limits.ts`) means for an agent's messages whose session a restart
// cut off while it waited. Until the owner answers they stay `running`: nothing calls them failed. "Go on" continues each
// one's own session, "Stop it" ends it with its reason. A playbook's run and a Loomwright run have no message here: they
// carry on, or say that they ended, by their own rules.
import { enqueueEvent } from "../loop/queue.js";
import type { Store } from "../store/store.js";
import { finish } from "./answers.js";
import { getBrainMessage, updateBrainMessage } from "./messages.js";
import type { BrainMessageRow } from "./messages.js";

/** The payload key of the kernel's event that continues a cut-off message: the message's row. */
const GOES_ON_KEY = "limit_goes_on";

/** What a continued session is told. The kernel's words, so not wrapped as data. */
export const GOES_ON_TEXT =
  "## Studio\n\nStudio stopped while you were working, and the owner lets this work go on. Carry on from where you were cut off. If you were in the middle of a step, look at what it already did before you do it again.\n";

/** Continues, or ends, the messages of `agent` that were cut off while its stop, opened at `openedAt`, was open. In the caller's transaction. */
export function settleCutOff(store: Store, stop: { readonly id: number; readonly agent: string; readonly openedAt: string }, goOn: boolean, now: Date): void {
  const rows = store
    .prepare<[string, string], { message: number; session: number; task: number | null; dismissed: number }>(
      `SELECT m.id AS message, s.id AS session, s.task_id AS task, s.status = 'abandoned' AS dismissed FROM brain_messages m JOIN sessions s ON s.id = m.session_id
        WHERE m.agent = ? AND s.agent = m.agent AND m.status = 'running' AND s.status IN ('interrupted', 'orphaned', 'abandoned') AND s.playbook IS NULL AND s.updated_at >= ? ORDER BY m.id`,
    )
    .all(stop.agent, stop.openedAt);
  for (const { message, session, task, dismissed } of rows) {
    const row = getBrainMessage(store, message) as BrainMessageRow;
    if (dismissed === 1 || !goOn) {
      finish(store, row, ["running"], { status: "failed", detail: `session_cut_short: the owner ${dismissed === 1 ? "dismissed this session" : "ended this for the day"} at its token limit; what it wrote is in session #${session}`, sessionId: session }, now);
      continue;
    }
    if (!updateBrainMessage(store, message, ["running"], { status: "queued", detail: null }, now)) continue;
    enqueueEvent(store, { kind: "message", payload: { agent: row.agent, text: row.text, [GOES_ON_KEY]: message }, sourceRef: `token-limit-stop:${stop.id}:${message}`, ...(task === null ? {} : { taskId: task }) }, now);
  }
}

export interface GoesOn {
  readonly row: BrainMessageRow;
  readonly session: number;
  /** The queue ref the message first came with: it says what kind of wake it is. */
  readonly sourceRef: string | null;
}

/** The message and session this event continues, when it is the kernel's own event for them. */
export function goesOnOf(store: Store, eventRef: string | null, payload: Readonly<Record<string, unknown>>): GoesOn | undefined {
  const id = payload[GOES_ON_KEY];
  if (typeof id !== "number" || eventRef === null || !eventRef.startsWith("token-limit-stop:") || !eventRef.endsWith(`:${id}`)) return undefined;
  const row = getBrainMessage(store, id);
  if (row === undefined || row.session_id === null) return undefined;
  return { row, session: row.session_id, sourceRef: store.prepare<[number], string | null>("SELECT source_ref FROM event_queue WHERE id = ?").pluck().get(row.queue_id) ?? null };
}
