// D78: a coordinator's own card that re-asks a lane's question gets no Manager wake of its own.
//
// Run automate-2026-12-09-005520, wave 3 (2026-12-11 19:37Z): lane L8 asked LP-SAVE-NOTE through its inbox, which the
// kernel relays as a lane card (approval 130, D64); coordinator session 487, reading the same inbox, asked the owner the
// same question with its own AskUserQuestion (approval 131), reworded and naming "(lane L8)". The Manager was queued a
// wake for each, so one decision was asked about twice. The lane's question is the one Loomwright waits on, so its copy
// (its twin) is not woken for; once the lane's question is answered the inbox pass closes the copy with that answer
// (`../loomwright/lane-view.ts` `notifyLaneQuestions`, item 11), and S1's delivery tells the coordinator so.
//
// Which lane question a card re-asks is S1's mirror rule, the one matcher (`../loomwright/lane-mirror.ts`
// `mirroredPartsOf`: the same header and labels, and the lane's text, a quote of it, a restatement, or the lane named),
// over the questions the kernel notified for the card's linked run (`notifiedQuestions`). The card's session is a kernel
// run session, or the run's coordinator, of an open linked run in the same checkout; it asks no multi-select question;
// exactly one notified lane question matches it, across those runs (two leave it the owner's, as item 11 does); and it was asked while
// that question was pending (`askedWhilePending`: at or after it was notified, no later than its first answer or its
// lane card's decision; unanswered counts as pending). SQL and a realpath only (no process, no Loomwright), so the brain
// handler may import it.

import { askedWhilePending, notifiedQuestions } from "../loomwright/lane-view.js";
import { mirroredPartsOf } from "../loomwright/lane-mirror.js";
import { resolvedPath } from "../protected-paths.js";
import { ownerQuestionsOf } from "../sessions/owner-question.js";
import type { Store } from "../store/store.js";
import { runLaunchOf } from "./run-sessions.js";

/** A card's lane twin: the lane question it re-asks. */
export interface LaneTwin {
  readonly laneRun: number;
  readonly lane: string;
  /** The relayed lane question's `tool_use_id`. */
  readonly toolUseId: string;
}

/** When lane question `toolUseId` of `lane` in linked run `laneRun` was first answered, or its lane card decided; `undefined` when neither. */
function firstAnswerAt(store: Store, laneRun: number, lane: string, toolUseId: string): string | undefined {
  const at = store
    .prepare<[number, string, string, number, string, string], string>(
      `SELECT MIN(at) FROM (
         SELECT at FROM events WHERE kind = 'lane_answered' AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ?
           AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ?
         UNION ALL
         SELECT a.decided_at AS at FROM events e JOIN approvals a ON a.id = json_extract(e.payload_json, '$.approval_id')
          WHERE e.kind = 'lane_question_notified' AND json_valid(e.payload_json) AND json_extract(e.payload_json, '$.lane_run') = ?
            AND json_extract(e.payload_json, '$.lane') = ? AND json_extract(e.payload_json, '$.tool_use_id') = ? AND a.decided_at IS NOT NULL)`,
    )
    .pluck()
    .get(laneRun, lane, toolUseId, laneRun, lane, toolUseId);
  return at ?? undefined;
}

/** The lane question approval `approvalId` re-asks, or `undefined` when it is not a twin (see the module comment). Reads only. */
export function laneTwinOf(store: Store, approvalId: number): LaneTwin | undefined {
  const row = store
    .prepare<[number], { requesting_session: number | null; payload_json: string; requested_at: string }>("SELECT requesting_session, payload_json, requested_at FROM approvals WHERE id = ?")
    .get(approvalId);
  if (row === undefined || row.requesting_session === null) return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    return undefined;
  }
  const cards = ownerQuestionsOf(payload);
  if (cards === undefined || cards.length === 0 || cards.some((c) => c.multiSelect)) return undefined;
  const launch = runLaunchOf(store, row.requesting_session);
  if (launch === undefined || typeof launch.run.checkout !== "string") return undefined;
  const checkout = resolvedPath(launch.run.checkout);
  const runId = typeof launch.run.run_id === "string" ? launch.run.run_id : null;
  const runs = store
    .prepare<[], { id: number; checkout: string; parent_run_id: string; coordinator_session: number }>("SELECT id, checkout, parent_run_id, coordinator_session FROM lane_runs WHERE settled_at IS NULL ORDER BY id")
    .all()
    .filter((r) => resolvedPath(r.checkout) === checkout && (r.parent_run_id === runId || r.coordinator_session === row.requesting_session));
  const found = runs.flatMap((r) => mirroredPartsOf(cards, notifiedQuestions(store, r)).map((q) => ({ r, q })));
  // Two lane questions it could be (the same gate in L7 and L8, both named): not a twin; the owner's card stays.
  const [only] = found;
  if (found.length !== 1 || only === undefined) return undefined;
  const { r, q } = only;
  if (!askedWhilePending(row.requested_at, q.notified_at, firstAnswerAt(store, r.id, q.lane, q.tool_use_id) ?? row.requested_at)) return undefined;
  return { laneRun: r.id, lane: q.lane, toolUseId: q.tool_use_id };
}
