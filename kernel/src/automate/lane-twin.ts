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

import { LANE_ANSWER_SETTLED_EVENT } from "../approvals/lane-delivery.js";
import { OWNER_QUESTION_RELAYS_EVENT, askedWhilePending, notifiedQuestions } from "../loomwright/lane-view.js";
import { looseLabel, mirroredPartsOf, offersLabelsOf, partsOf, relayedOf } from "../loomwright/lane-mirror.js";
import type { LaneQuestionPart } from "../loomwright/lane-mirror.js";
import { SCOPE_HOLD_ID } from "../loomwright/lanes.js";
import { resolvedPath } from "../protected-paths.js";
import { ownerQuestionsOf } from "../sessions/owner-question.js";
import type { OwnerQuestion, OwnerQuestionOption } from "../sessions/owner-question.js";
import type { Store } from "../store/store.js";
import { runLaunchOf } from "./run-sessions.js";

/** A card's lane twin: the lane question it re-asks. */
export interface LaneTwin {
  readonly laneRun: number;
  readonly lane: string;
  /** The relayed lane question's `tool_use_id`. */
  readonly toolUseId: string;
}

/**
 * When lane question `toolUseId` of `lane` in linked run `laneRun` was first answered, or its lane card decided;
 * `undefined` when neither. D190: an answer that never reached the lane does not count, since the question is asked again.
 */
function firstAnswerAt(store: Store, laneRun: number, lane: string, toolUseId: string): string | undefined {
  const at = store
    .prepare<[number, string, string, number, string, string, string, number, string, string], string>(
      `SELECT MIN(at) FROM (
         SELECT at FROM events WHERE kind = 'lane_answered' AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ?
           AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ?
         UNION ALL
         SELECT a.decided_at AS at FROM events e JOIN approvals a ON a.id = json_extract(e.payload_json, '$.approval_id')
          WHERE e.kind = 'lane_question_notified' AND json_valid(e.payload_json) AND json_extract(e.payload_json, '$.lane_run') = ?
            AND json_extract(e.payload_json, '$.lane') = ? AND json_extract(e.payload_json, '$.tool_use_id') = ? AND a.decided_at IS NOT NULL)
        WHERE at > COALESCE((SELECT MAX(at) FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.outcome') = 'lost'
           AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ?), '')`,
    )
    .pluck()
    .get(laneRun, lane, toolUseId, laneRun, lane, toolUseId, LANE_ANSWER_SETTLED_EVENT, laneRun, lane, toolUseId);
  return at ?? undefined;
}

/** The open linked runs a card of session `sessionId` can re-ask a lane question of: its run's, in its checkout. Reads only. */
function linkedRunsOf(store: Store, sessionId: number): { id: number; checkout: string; parent_run_id: string; coordinator_session: number }[] {
  const launch = runLaunchOf(store, sessionId);
  if (launch === undefined || typeof launch.run.checkout !== "string") return [];
  const checkout = resolvedPath(launch.run.checkout);
  const runId = typeof launch.run.run_id === "string" ? launch.run.run_id : null;
  return store
    .prepare<[], { id: number; checkout: string; parent_run_id: string; coordinator_session: number }>("SELECT id, checkout, parent_run_id, coordinator_session FROM lane_runs WHERE settled_at IS NULL ORDER BY id")
    .all()
    .filter((r) => resolvedPath(r.checkout) === checkout && (r.parent_run_id === runId || r.coordinator_session === sessionId));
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
  const runs = linkedRunsOf(store, row.requesting_session);
  const found = runs.flatMap((r) => mirroredPartsOf(cards, notifiedQuestions(store, r)).map((q) => ({ r, q })));
  // Two lane questions it could be (the same gate in L7 and L8, both named): not a twin; the owner's card stays.
  const [only] = found;
  if (found.length !== 1 || only === undefined) return undefined;
  const { r, q } = only;
  if (!askedWhilePending(row.requested_at, q.notified_at, firstAnswerAt(store, r.id, q.lane, q.tool_use_id) ?? row.requested_at)) return undefined;
  return { laneRun: r.id, lane: q.lane, toolUseId: q.tool_use_id };
}

/**
 * D100: the lane question card a pending coordinator card folds into, or `undefined`. Live, run
 * automate-2026-12-09-005520 (2026-12-15): lane L19 asked LP-SAVE-NOTE, relayed as lane card #197 at 15:41:23Z, and
 * coordinator session 638 asked the owner the same question with its own `AskUserQuestion` at 15:42:38Z (#198). Both
 * were listed and notified, so the owner saw one decision as two cards for 23 minutes; answering #197 closed #198 with
 * that answer 15 s later (`closeAnsweredTwins`). A twin (`laneTwinOf`) whose lane card is still pending is therefore
 * not the owner's to see: it is not notified and not listed, and answering the lane card answers both. Once the lane
 * card is no longer pending (decided, withdrawn) the twin is listed again, so a coordinator is never left waiting on a
 * card nobody can see. Reads only.
 */
export function laneCardOfTwin(store: Store, approvalId: number): number | undefined {
  const twin = laneTwinOf(store, approvalId);
  if (twin === undefined) return undefined;
  return (
    store
      .prepare<[number, string, string], number>(
        `SELECT a.id FROM events e JOIN approvals a ON a.id = json_extract(e.payload_json, '$.approval_id')
          WHERE e.kind = 'lane_question_notified' AND json_valid(e.payload_json) AND json_extract(e.payload_json, '$.lane_run') = ?
            AND json_extract(e.payload_json, '$.lane') = ? AND json_extract(e.payload_json, '$.tool_use_id') = ? AND a.status = 'pending'
          ORDER BY e.id DESC LIMIT 1`,
      )
      .pluck()
      .get(twin.laneRun, twin.lane, twin.toolUseId) ??
    // D190: the question asked again on a new card, after an answer Loomwright kept never reached the lane.
    store
      .prepare<[string, number, string, string], number>(
        `SELECT a.id FROM events e JOIN approvals a ON a.id = json_extract(e.payload_json, '$.returned_as')
          WHERE e.kind = ? AND json_valid(e.payload_json) AND json_extract(e.payload_json, '$.lane_run') = ?
            AND json_extract(e.payload_json, '$.lane') = ? AND json_extract(e.payload_json, '$.tool_use_id') = ? AND a.status = 'pending'
          ORDER BY e.id DESC LIMIT 1`,
      )
      .pluck()
      .get(LANE_ANSWER_SETTLED_EVENT, twin.laneRun, twin.lane, twin.toolUseId) ??
    undefined
  );
}

/** D100: the pending coordinator cards folded into a pending lane card (`laneCardOfTwin`), twin id to lane card id. Reads only. */
export function foldedLaneTwins(store: Store): Map<number, number> {
  const ids = store
    .prepare<[], number>(
      "SELECT id FROM approvals WHERE status = 'pending' AND requesting_session IS NOT NULL AND json_valid(payload_json) AND json_extract(payload_json, '$.kind') = 'owner_question' ORDER BY id",
    )
    .pluck()
    .all();
  const out = new Map<number, number>();
  for (const id of ids) {
    const card = laneCardOfTwin(store, id);
    if (card !== undefined) out.set(id, card);
  }
  return out;
}

/** D132: one card question the kernel gave its lane question's labels when it held the card (`relabelLaneCopies`). */
export interface Relabeled {
  readonly question: number;
  readonly lane_run: number;
  readonly lane: string;
  readonly tool_use_id: string;
  /** D140: the part (0-based) of a several-part lane question this card question relays; absent for a one-part question. */
  readonly part?: number;
  /** D140: the hold a held lane's question (`scope_hold`) asks about (`scopeHoldKeyOf`). */
  readonly hold_key?: string;
  readonly offered: readonly string[];
  readonly labels: readonly string[];
}

/** D140: the lane question one card question relays, recorded when the card is held (`owner_question_relays`). */
export interface RelayTarget {
  readonly question: number;
  readonly lane_run: number;
  readonly lane: string;
  readonly tool_use_id: string;
  readonly part?: number;
  readonly hold_key?: string;
}

/**
 * D140: a held lane's question pending in a linked run's lane inbox when a card is held: the kernel records no text of a
 * hold the coordinator re-gates (D63), so the hold reads the inbox for it (`../loomwright/lane-view.ts` `heldScopesOf`).
 */
export interface HeldScope {
  readonly lane_run: number;
  readonly lane: string;
  readonly hold_key: string;
  readonly header: string | null;
  readonly question: string | null;
  readonly options: readonly string[];
}

/** The description to keep for lane label `label`: the card option it loosely names, one-to-one (the same words, or one's words leading the other's), else none. Pure. */
function descriptionFor(label: string, options: readonly OwnerQuestionOption[], labels: readonly string[]): string {
  const w = (t: string): string[] => looseLabel(t).split(/[^\p{L}\p{N}]+/u).filter((x) => x !== "");
  const leads = (a: string[], b: string[]): boolean => a.length > 0 && a.length <= b.length && a.every((x, i) => x === b[i]);
  const fit = (a: string, b: string): boolean => leads(w(a), w(b)) || leads(w(b), w(a));
  const mine = options.filter((o) => fit(o.label, label));
  const [only] = mine;
  if (mine.length !== 1 || only === undefined || labels.filter((l) => fit(only.label, l)).length !== 1) return "";
  return only.description;
}

/** One lane question part a card question may relay: a notified question's part, or a held lane's question. */
type Candidate = LaneQuestionPart & { readonly lane_run: number; readonly lane: string; readonly tool_use_id: string; readonly part?: number; readonly hold_key?: string; readonly notified_at?: string };

/**
 * D132: a run session's `AskUserQuestion` held as a card (28o) offers, for each question that relays one lane question
 * the kernel notified for the session's run (`relayedOf`: its header and its text, whatever labels it offers), exactly that
 * lane question's labels, the ones Loomwright's `lane-answer` takes and Loomwright's catalog lists. Live, card #233 (run
 * automate-2026-12-17-202218): coordinator 740 relayed lane L4's LP-SAVE-NOTE ("Save and exit | Discard") offering "Save
 * | Discard", so the twin matcher saw no copy (card #232 and #233 were both pending), the Manager was woken for #233 and
 * the kernel refused its answers `labels_mismatch`, and nothing withdrew #233 when L4 was answered. With the lane's labels
 * the card is the lane question's twin (`laneTwinOf`), so it folds into the lane's card, wakes no Manager of its own and
 * closes with the lane's answer. The lane question is the one source of the labels: the coordinator's wording of a label
 * is dropped, its description kept where it plainly names the same option (`descriptionFor`). A question that relays two
 * lane questions, one asked before the lane asked it or after its first answer (`askedWhilePending`), or a multi-select
 * question keeps its own labels.
 *
 * D140: every question of a card is read on its own, so a card relaying several lanes' questions (live, card #231: L2's
 * LP-RULE-OVR and the AUT-OVERLAP holds of L3 and L1) has each part relabelled from its own lane question. A held lane's
 * question (`held`, read from the inbox by the caller) is a candidate too, and so is each part of a several-part lane
 * question (item 3: its labels are the part's, the ones `lane-answer` takes for it). `relays` lists, for every question
 * that relays exactly one lane question, which one, relabelled or not: the card's record of what it relays, read again
 * when its lanes settle (`../loomwright/lane-view.ts`). Reads only; the caller records `owner_question_relabeled` and
 * `owner_question_relays`.
 */
export function relabelLaneCopies(
  store: Store,
  sessionId: number,
  questions: readonly OwnerQuestion[],
  at: Date,
  held: readonly HeldScope[] = [],
): { readonly questions: OwnerQuestion[]; readonly relabeled: Relabeled[]; readonly relays: RelayTarget[] } {
  const runs = linkedRunsOf(store, sessionId);
  const out: OwnerQuestion[] = [];
  const relabeled: Relabeled[] = [];
  const relays: RelayTarget[] = [];
  const asked = at.toISOString();
  const candidates: Candidate[] = [
    ...runs.flatMap((r) =>
      notifiedQuestions(store, r).flatMap((q) => {
        const parts = partsOf(q);
        return parts.map((p, k) => ({ ...p, lane_run: r.id, lane: q.lane, tool_use_id: q.tool_use_id, notified_at: q.notified_at, ...(parts.length > 1 ? { part: k } : {}) }));
      }),
    ),
    ...held.filter((h) => runs.some((r) => r.id === h.lane_run)).map((h) => ({ header: h.header, question: h.question, options: h.options, lane_run: h.lane_run, lane: h.lane, tool_use_id: SCOPE_HOLD_ID, hold_key: h.hold_key })),
  ];
  for (const [i, card] of questions.entries()) {
    const found = card.multiSelect ? [] : relayedOf(card, candidates);
    const q = found.length === 1 ? found[0] : undefined;
    if (q === undefined || new Set(q.options).size !== q.options.length) {
      out.push(card);
      continue;
    }
    // A held lane's question is pending now (read from the inbox at this hold); a notified one must be.
    if (q.notified_at !== undefined && !askedWhilePending(asked, q.notified_at, firstAnswerAt(store, q.lane_run, q.lane, q.tool_use_id) ?? asked)) {
      out.push(card);
      continue;
    }
    const where = { lane_run: q.lane_run, lane: q.lane, tool_use_id: q.tool_use_id, ...(q.part === undefined ? {} : { part: q.part }), ...(q.hold_key === undefined ? {} : { hold_key: q.hold_key }) };
    relays.push({ question: i, ...where });
    if (offersLabelsOf(card, q)) {
      out.push(card);
      continue;
    }
    out.push({ ...card, options: q.options.map((label) => ({ label, description: descriptionFor(label, card.options, q.options) })) });
    relabeled.push({ question: i, ...where, offered: card.options.map((o) => o.label), labels: q.options });
  }
  return { questions: out, relabeled, relays };
}

/** D132: the event the kernel records when a held card's labels were the lane question's (`relabelLaneCopies`). */
export const OWNER_QUESTION_RELABELED_EVENT = "owner_question_relabeled";

export { OWNER_QUESTION_RELAYS_EVENT };
