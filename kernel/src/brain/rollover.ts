// Thread rollover (the owner, 2026-12-12): a chat thread that has grown past the owner's size is summarized, and the
// owner's next message in it starts a fresh thread from that summary. It is the owner's own Summarize and Start fresh
// (phase 8 item 17, `./threads.ts`), run by the kernel at the owner's size, so no thread grows until the CLI compacts
// it on its own (lossy and silent) or the model refuses it.
//
// Mechanism only (invariant 1): nothing rolls over until the owner sets `thread_rollover_tokens` in the agent's
// settings file (`../agents/settings.ts`, D34: set only by the owner's edit). The size is the session's real context
// size (`../sessions/context-size.ts`), never the cumulative `model_usage_json`.
//
// Two steps, each recorded once:
//   1. After a reply (`maybeQueueRolloverSummary`, from the handler's reply listener): when the owner's message in a
//      thread got a reply whose session's context is at or past the owner's size, the kernel queues the thread's
//      summary request: exactly the Summarize route's message (`summarizeText`, continuing the thread's newest started
//      row, marked with `recordSummaryRequest`), whose reply the handler already writes to the thread's summary file
//      (`memory/<agent>/threads/<thread>.md`, inspectable and editable, invariant 8). Once per thread
//      (`thread_rollover_summary_queued`). Its own transaction, after the reply's: deliberately not folded into it, so
//      a rollover failure can never roll back a written reply. A `kill -9` between the two loses only this check; the
//      thread's next reply finds it still past the size and queues the summary then (one reply late, nothing lost).
//   2. At the owner's next message in that thread (`rolloverOf`, before the handler plans its continuation): when the
//      summary file exists, the message becomes the first message of a fresh thread with the old thread as its
//      `summary` reference, exactly as Start fresh records it (the old thread `summarized_into` the new one, the new one
//      `continued_from` the old). Nothing is deleted. `thread_rolled_over`.
// A message that arrives while the summary is still being written continues the old thread as before (no wait, no
// hold). A summary too large to send, or unreadable, is never used: the thread continues as before and the reason is
// recorded once (`thread_rollover_skipped`). Only the owner's chat messages (`source: "ask"`) roll over: a Manager
// wake, a delegation, a trigger, an approval decision and a summary request never do.
//
// Imports only brain siblings, the agents settings reader and the loop: the `studio` CLI may load this module.
import { threadRolloverTokens } from "../agents/settings.js";
import { appendEvent, NO_REF } from "../loop/internal.js";
import { enqueueEvent } from "../loop/queue.js";
import { latestSessionContext } from "../sessions/context-size.js";
import type { Store } from "../store/store.js";
import { readThreadSummary } from "./memory.js";
import { ensureBrainMessage, getBrainMessage } from "./messages.js";
import type { BrainMessageRow } from "./messages.js";
import {
  getMessageThread,
  latestStartedRow,
  MAX_THREAD_SUMMARY_CHARS,
  recordSummaryRequest,
  referencesHistory,
  summarizeText,
  summaryRequestOf,
  threadIdOf,
  threadLinks,
} from "./threads.js";

/** The events this module appends. */
export const ROLLOVER_SUMMARY_QUEUED_EVENT = "thread_rollover_summary_queued";
export const ROLLED_OVER_EVENT = "thread_rolled_over";
export const ROLLOVER_SKIPPED_EVENT = "thread_rollover_skipped";

/** The only message source that rolls over: the owner's own chat message (`POST /ask`). */
export const ROLLOVER_SOURCE = "ask";

/** Session `sessionId`'s context against `agent`'s rollover size: the reading when it is at or past the size, else undefined. */
export function pastRolloverSize(store: Store, agent: string, sessionId: number): { readonly tokens: number; readonly limit: number } | undefined {
  const limit = threadRolloverTokens(store.dataDir, agent);
  if (limit === null) return undefined;
  const context = latestSessionContext(store, sessionId);
  if (context === undefined || context.tokens < limit) return undefined;
  return { tokens: context.tokens, limit };
}

/** Whether an event of `kind` already names `thread` (each step is recorded once per thread). */
function recordedFor(store: Store, kind: string, thread: number): boolean {
  return (
    store
      .prepare<[string, number], number>("SELECT 1 FROM events WHERE kind = ? AND json_extract(payload_json, '$.thread') = ? LIMIT 1")
      .pluck()
      .get(kind, thread) !== undefined
  );
}

/** Whether a row of `thread` is a summary request that has not ended (the owner's Summarize, or step 1's). */
function summaryInFlight(store: Store, thread: number): boolean {
  const rows = store
    .prepare<[number, number], number>(
      `SELECT m.id FROM brain_messages m WHERE m.status IN ('queued', 'parked', 'running')
         AND m.id IN (SELECT ? UNION SELECT message_id FROM brain_message_threads WHERE thread_id = ?)`,
    )
    .pluck()
    .all(thread, thread);
  return rows.some((id) => summaryRequestOf(store, id) !== undefined);
}

/**
 * Step 1, after row `row` was replied by session `sessionId`: queue its thread's summary request when the thread is
 * past the owner's size. Returns the queued message's id, or undefined when nothing was queued. Never throws for a
 * condition; a store error is the caller's (the reply is already written).
 */
export function maybeQueueRolloverSummary(store: Store, row: BrainMessageRow, sessionId: number, at: Date): number | undefined {
  if (row.source !== ROLLOVER_SOURCE || summaryRequestOf(store, row.id) !== undefined) return undefined;
  const past = pastRolloverSize(store, row.agent, sessionId);
  if (past === undefined) return undefined;
  const thread = threadIdOf(store, row.id);
  if ((threadLinks(store, thread)?.summarized_into ?? null) !== null) return undefined;
  if (readThreadSummary(store.dataDir, row.agent, thread, 0).problem !== "missing") return undefined;
  if (recordedFor(store, ROLLOVER_SUMMARY_QUEUED_EVENT, thread) || summaryInFlight(store, thread)) return undefined;
  const latest = latestStartedRow(store, thread);
  if (latest === undefined) return undefined;
  const workspace = latest.workspace;
  return store.transaction(() => {
    const text = summarizeText(row.agent, thread);
    const queued = enqueueEvent(store, { kind: "message", payload: { text, agent: row.agent, ...(workspace === null ? {} : { workspace }) } }, at);
    const summary = ensureBrainMessage(store, { queueId: queued.id, agent: row.agent, source: ROLLOVER_SOURCE, text, fromAgent: null, depth: 0, workspace }, at);
    recordSummaryRequest(store, { messageId: summary.id, thread, continues: latest.id }, at);
    appendEvent(store, ROLLOVER_SUMMARY_QUEUED_EVENT, { sessionId, taskId: null }, { thread, agent: row.agent, message_id: summary.id, tokens: past.tokens, limit: past.limit }, at.toISOString());
    return summary.id;
  });
}

/**
 * Step 2, before the handler plans row `row`'s continuation: when `row` is the owner's message continuing a thread
 * that is past the owner's size and has its summary file, move `row` into a fresh thread from that summary (Start
 * fresh's records) and return the old thread's id. Undefined when it does not roll over (the handler continues the
 * thread as before).
 */
export function rolloverOf(store: Store, row: BrainMessageRow, at: Date): number | undefined {
  if (row.source !== ROLLOVER_SOURCE || summaryRequestOf(store, row.id) !== undefined) return undefined;
  const link = getMessageThread(store, row.id);
  if (link === undefined || link.continues === null) return undefined;
  const thread = link.thread_id;
  if ((threadLinks(store, thread)?.summarized_into ?? null) !== null) return undefined;
  const sessionId = getBrainMessage(store, link.continues)?.session_id ?? null;
  if (sessionId === null) return undefined;
  const past = pastRolloverSize(store, row.agent, sessionId);
  if (past === undefined) return undefined;
  const summary = readThreadSummary(store.dataDir, row.agent, thread, 0).problem;
  if (summary === "missing") return undefined;
  const skip = (reason: string): undefined => {
    if (!recordedFor(store, ROLLOVER_SKIPPED_EVENT, thread)) appendEvent(store, ROLLOVER_SKIPPED_EVENT, NO_REF, { thread, agent: row.agent, message_id: row.id, reason }, at.toISOString());
    return undefined;
  };
  if (summary !== null) return skip(`summary_unreadable: ${summary}`);
  const sized = referencesHistory(store, [{ thread, use: "summary" }]);
  if (!sized.ok) return skip(`summary_too_large: ${sized.tooLarge.size} > ${sized.tooLarge.bound} characters (the bound is ${MAX_THREAD_SUMMARY_CHARS})`);
  const iso = at.toISOString();
  const moved = store.transaction(() => {
    // Start fresh's records, for a row that already exists: its own thread, the old thread as its `summary` reference.
    store.prepare("INSERT INTO brain_threads (id, agent, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING").run(row.id, row.agent, iso, iso);
    store
      .prepare("UPDATE brain_message_threads SET thread_id = ?, continues = NULL, references_json = ?, updated_at = ? WHERE message_id = ? AND thread_id = ?")
      .run(row.id, JSON.stringify([{ thread, use: "summary" }]), iso, row.id, thread);
    store.prepare("UPDATE brain_threads SET continued_from = ?, updated_at = ? WHERE id = ?").run(thread, iso, row.id);
    const marked = store.prepare("UPDATE brain_threads SET summarized_into = ?, updated_at = ? WHERE id = ? AND summarized_into IS NULL").run(row.id, iso, thread).changes;
    if (marked !== 1) throw new RolloverRace();
    appendEvent(store, ROLLED_OVER_EVENT, NO_REF, { thread, to: row.id, agent: row.agent, tokens: past.tokens, limit: past.limit }, iso);
    return true;
  });
  return moved ? thread : undefined;
}

/** Thrown inside step 2's transaction when the old thread was started fresh meanwhile, to roll it back. */
class RolloverRace extends Error {}

/** `rolloverOf`, with a lost race (the owner's Start fresh won) read as "no rollover". */
export function tryRollover(store: Store, row: BrainMessageRow, at: Date): number | undefined {
  try {
    return rolloverOf(store, row, at);
  } catch (err) {
    if (err instanceof RolloverRace) return undefined;
    throw err;
  }
}
