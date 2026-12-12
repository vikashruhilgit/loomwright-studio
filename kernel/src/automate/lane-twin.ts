// D78: a coordinator's own card that re-asks a lane's question folds into the lane's question.
//
// Run automate-2026-12-09-005520, wave 3 (2026-12-11 19:37Z): lane L8 asked LP-SAVE-NOTE through its inbox, which the
// kernel relays as a lane card (approval 130, D64); coordinator session 487, reading the same inbox, asked the owner the
// same question with its own AskUserQuestion (approval 131). The owner answered both by hand, a minute apart, and the
// Manager was queued a wake for each. One question is one decision: the lane's question is the one Loomwright waits on
// (`lane-answer` delivers it), so the coordinator's copy (its twin) gets no Manager wake of its own, and once the lane's
// question is answered with Loomwright's acceptance the kernel decides the twin with the same label, so the coordinator
// goes on with the answer it asked for. The kernel never picks an answer: it copies one already given and accepted.
//
// A twin is matched only when every part agrees: the card's session is a kernel run session of a run with an open
// linked run (`lane_runs`) in the same checkout; the card asks one single-select question; one recorded relayed lane
// question of that linked run (`lane_question_notified`, never a scope hold: that is the coordinator's own re-gate) has
// the same header and the same option labels; and the card carries that lane question's text (S1's rule,
// `../loomwright/lane-card.ts` `mirroredOf`: the whole text, or quoted in it) or, reworded as card 131 was, names the
// lane (`L8`). A lane question already answered before the card was asked is never its twin: an accepted answer
// (`lane_answered`, `ok`) earlier than the card's `requested_at`, or its lane card decided or closed before then, means
// the coordinator is asking something new, and the old answer must not decide it. Anything else is not a twin and stays a card of its own, as before (fail toward asking). Deciding a twin
// runs S1's delivery like any decision of a card its coordinator waits on: it finds the lane's question answered and
// tells the coordinator so (`already_answered`), so nothing is sent to the lane twice. SQL and a realpath only (no process, no Loomwright),
// so the brain handler may import it.

import { resolvedPath } from "../protected-paths.js";
import { ownerQuestionsOf } from "../sessions/owner-question.js";
import type { OwnerQuestion } from "../sessions/owner-question.js";
import type { Store } from "../store/store.js";
import { runLaunchOf } from "./run-sessions.js";

/** The event the kernel appends when it decides a twin with its lane question's answer. */
export const TWIN_FOLDED_EVENT = "owner_question_folded";
/** A fold that failed for a reason other than the decided-meanwhile race: `{approval_id, error}` (`foldLaneTwins`). */
export const TWIN_FOLD_FAILED_EVENT = "owner_question_fold_failed";

/** A card's lane twin: the lane question it re-asks, and the card's own question. */
export interface LaneTwin {
  readonly laneRun: number;
  readonly lane: string;
  /** The relayed lane question's `tool_use_id`. */
  readonly toolUseId: string;
  readonly question: OwnerQuestion;
}

/** `gate-catalog.ts` `offeredLabel`'s rule (Loomwright marks its pick " (Recommended)"), kept here so this module runs no Loomwright. */
const offered = (label: string): string => label.replace(/\s*\(Recommended\)\s*$/, "").trim();
const labelSet = (labels: readonly string[]): string => [...new Set(labels.map(offered))].sort().join("\u0000");

/** The lane question approval `approvalId` re-asks, or `undefined` when it is not a twin (see the module comment). Reads only. */
export function laneTwinOf(store: Store, approvalId: number): LaneTwin | undefined {
  const row = store
    .prepare<[number], { requesting_session: number | null; payload_json: string; requested_at: string }>("SELECT requesting_session, payload_json, requested_at FROM approvals WHERE id = ?")
    .get(approvalId);
  if (row === undefined || row.requesting_session === null) return undefined;
  const askedAt = Date.parse(row.requested_at);
  if (!Number.isFinite(askedAt)) return undefined;
  /** Strictly earlier than the card: an answer at the same instant may be the one that answers it. */
  const before = (at: unknown): boolean => typeof at === "string" && Date.parse(at) < askedAt;
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    return undefined;
  }
  const questions = ownerQuestionsOf(payload);
  if (questions === undefined || questions.length !== 1) return undefined;
  const q = questions[0] as OwnerQuestion;
  if (q.multiSelect || q.header.trim() === "") return undefined;
  const launch = runLaunchOf(store, row.requesting_session);
  if (launch === undefined || typeof launch.run.checkout !== "string") return undefined;
  const checkout = resolvedPath(launch.run.checkout);
  const runId = typeof launch.run.run_id === "string" ? launch.run.run_id : null;
  const runs = store
    .prepare<[], { id: number; checkout: string; parent_run_id: string; coordinator_session: number }>("SELECT id, checkout, parent_run_id, coordinator_session FROM lane_runs WHERE settled_at IS NULL ORDER BY id")
    .all()
    .filter((r) => resolvedPath(r.checkout) === checkout && (r.parent_run_id === runId || r.coordinator_session === row.requesting_session));
  const want = labelSet(q.options.map((o) => o.label));
  const found: LaneTwin[] = [];
  for (const r of runs) {
    const events = store
      .prepare<[number], string>(
        `SELECT payload_json FROM events WHERE kind = 'lane_question_notified' AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id`,
      )
      .pluck()
      .all(r.id);
    for (const raw of events) {
      const e = JSON.parse(raw) as { lane?: unknown; tool_use_id?: unknown; header?: unknown; question?: unknown; options?: unknown; parts?: unknown; approval_id?: unknown };
      if (typeof e.lane !== "string" || typeof e.tool_use_id !== "string" || e.tool_use_id.startsWith("scope_hold")) continue;
      // S10: a question with several parts is answered all at once; a one-question card can't be its twin.
      if (Array.isArray(e.parts) && e.parts.length > 1) continue;
      if (e.header !== q.header || !Array.isArray(e.options)) continue;
      if (labelSet(e.options.filter((o): o is string => typeof o === "string")) !== want) continue;
      const text = typeof e.question === "string" ? e.question.trim() : "";
      const carries = text !== "" && (q.question === text || q.question.includes(text));
      if (!carries && !new RegExp(`(^|[^A-Za-z0-9])${e.lane}($|[^0-9])`).test(q.question)) continue;
      // Already answered before the card was asked: not the question the card re-asks.
      const answers = store
        .prepare<[number, string, string], string>(
          `SELECT at FROM events WHERE kind = 'lane_answered' AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ?
            AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ? AND json_extract(payload_json, '$.ok') = 1`,
        )
        .pluck()
        .all(r.id, e.lane, e.tool_use_id);
      if (answers.some(before)) continue;
      if (typeof e.approval_id === "number") {
        const decided = store.prepare<[number], string | null>("SELECT decided_at FROM approvals WHERE id = ?").pluck().get(e.approval_id);
        if (before(decided)) continue;
      }
      if (!found.some((f) => f.laneRun === r.id && f.lane === e.lane && f.toolUseId === e.tool_use_id)) found.push({ laneRun: r.id, lane: e.lane, toolUseId: e.tool_use_id, question: q });
    }
  }
  // Two lane questions it could be (the same gate in L7 and L8, both named): not a twin; the owner's card stays.
  return found.length === 1 ? found[0] : undefined;
}

/** The answer Loomwright accepted for a lane question (`lane_answered`, `ok`), newest first: its label and who gave it. */
export function laneAnswerOf(store: Store, twin: LaneTwin): { readonly label: string; readonly by: string; readonly event: number } | undefined {
  const row = store
    .prepare<[number, string, string], { id: number; label: unknown; by: unknown }>(
      `SELECT id, json_extract(payload_json, '$.label') AS label, json_extract(payload_json, '$.by') AS by FROM events
        WHERE kind = 'lane_answered' AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ?
          AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ? AND json_extract(payload_json, '$.ok') = 1
        ORDER BY id DESC LIMIT 1`,
    )
    .get(twin.laneRun, twin.lane, twin.toolUseId);
  if (row === undefined || typeof row.label !== "string" || typeof row.by !== "string") return undefined;
  return { label: row.label, by: row.by, event: row.id };
}
