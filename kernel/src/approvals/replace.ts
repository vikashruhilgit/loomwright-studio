// Withdraw on replace (phase 8 item 18d, the owner's 2026-11-11 decision 1):
// a held call may name its subject (`HeldToolVerdict.subject`, e.g. a charter
// call's `agent:<member id>`), recorded on its `approval_requested` event as
// `subject` (never in `payload_json`, so grant matching is unchanged). When a
// new call with a subject is held, every OTHER pending approval whose event
// names the same subject is withdrawn in the same transaction: the kernel
// denies it (`decided_by: "kernel"`), and its one `approval_decided` event
// records `replaced_by: <the new approval's id>`.
//
// Mechanism only (invariant 1): the kernel matches the subject exactly and
// never interprets it; which holds name a subject is the pre-hold check's
// (the two charter tools name the member). A withdraw only ever denies
// (invariant 3): it never approves, never uses or consumes a grant, and
// queues no decision message (the agent that held the new call is the one
// replacing the old one, so there is nothing to tell it). That agent learns
// of the withdraw only from its held call's own reason, which names what the
// hold withdrew (`withdrawnNote`, phase 8 item 19b), so it never asks the
// owner to decide a withdrawn approval.
//
// Withdraw on discard (phase 8 item 23s): the owner's "Discard attempt" withdraws
// the pending approvals of the discarded attempt's run sessions the same way
// (`withdrawForDiscard`), its event recording `withdrawn_for_discard: <run id>`.
// It queues no `continue` either, so withdrawing never starts a session.
//
// This module imports only the loop's audit helper and types, so `store.ts`
// can call it without an import cycle and the `studio` CLI can still load the
// feature without the Agent SDK.
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import type { AnsweredBy } from "./provenance.js";

/** Who decides a withdrawn approval: the kernel, as `approval_used` records a kernel-applied grant's use. */
export const WITHDRAWN_BY = "kernel";

/**
 * The pending approvals other than `?` (the new one) whose `approval_requested`
 * event names subject `?`, oldest first. It starts from the pending rows (a
 * short list), so it never scans the decided history.
 */
const SAME_SUBJECT = `WITH pending AS (
    SELECT a.id, a.action, a.requesting_session,
           (SELECT json_extract(r.payload_json, '$.subject') FROM events r
             WHERE r.kind = 'approval_requested' AND json_extract(r.payload_json, '$.id') = a.id
             ORDER BY r.id LIMIT 1) AS subject
      FROM approvals a
     WHERE a.status = 'pending' AND a.id <> ?
  )
  SELECT id, action, requesting_session FROM pending WHERE subject = ? ORDER BY id`;

/**
 * Withdraw every pending approval, other than `newId`, whose
 * `approval_requested` event names `subject`: each becomes `denied` with
 * `decision: "deny"`, `decided_by: "kernel"` and `decided_at: at`, and gets
 * one `approval_decided` event `{id, decision: "deny", by: "kernel", action,
 * replaced_by: newId}` linked to its requesting session. No decision message is
 * queued, no grant is used and nothing is approved. The update keeps
 * `decideApproval`'s `status = 'pending'` guard, so a row decided in between
 * is left as it is. Runs in one transaction (nested in a caller's, it joins
 * it). Returns the withdrawn ids, oldest first.
 */
export function withdrawReplaced(store: Store, subject: string, newId: number, at: string): number[] {
  return store.transaction(() => {
    const older = store.prepare<[number, string], { id: number; action: string; requesting_session: number | null }>(SAME_SUBJECT).all(newId, subject);
    const withdrawn: number[] = [];
    for (const row of older) {
      const changed = store
        .prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
        .run(WITHDRAWN_BY, at, row.id).changes;
      if (changed !== 1) continue;
      appendEvent(
        store,
        "approval_decided",
        { sessionId: row.requesting_session, taskId: null },
        { id: row.id, decision: "deny", by: WITHDRAWN_BY, action: row.action, replaced_by: newId },
        at,
      );
      withdrawn.push(row.id);
    }
    return withdrawn;
  });
}

/**
 * Withdraw every pending approval that names `subject` because the owner settled what it asks somewhere else (D217: they
 * gave the access in Settings). The same withdraw as `withdrawReplaced`, its event recording `settled_elsewhere: true`:
 * it queues no message and approves nothing. Returns the withdrawn ids, oldest first.
 */
export function withdrawSubject(store: Store, subject: string, at: string): number[] {
  return store.transaction(() => {
    const withdrawn: number[] = [];
    for (const row of store.prepare<[number, string], { id: number; action: string; requesting_session: number | null }>(SAME_SUBJECT).all(0, subject)) {
      const changed = store
        .prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
        .run(WITHDRAWN_BY, at, row.id).changes;
      if (changed !== 1) continue;
      appendEvent(store, "approval_decided", { sessionId: row.requesting_session, taskId: null }, { id: row.id, decision: "deny", by: WITHDRAWN_BY, action: row.action, settled_elsewhere: true }, at);
      withdrawn.push(row.id);
    }
    return withdrawn;
  });
}

/**
 * Why the kernel withdrew a pending owner question (28o): its session ended while it waited, or a kernel start found it;
 * or (S5) a lane question's card whose question Loomwright no longer lists as pending (answered on the Lanes tab or by
 * the Manager, asked again under a new id, or its lane gone), or whose run closed.
 */
export type QuestionWithdrawReason = "session_ended" | "kernel_start" | "lane_question_gone" | "lane_run_closed" | "lane_question_answered";

/**
 * Withdraw the pending owner-question approvals (28o: payload `kind` `owner_question`) of session `sessionId`, or
 * of every session when it is `null` (a kernel start: no session is live yet, so none can still be waiting on one). A
 * lane question's card (S5, payload `source: "lane-question"`) is never one: it waits on the lane, not on a session.
 * The same withdraw as `withdrawReplaced`: each becomes `denied` by the kernel and gets one `approval_decided`
 * event `{id, decision: "deny", by: "kernel", action, withdrawn_question: <reason>}`. It answers nothing and queues
 * no message (the session that asked is gone or going). Returns the withdrawn ids, oldest first.
 */
export function withdrawOwnerQuestions(store: Store, sessionId: number | null, reason: QuestionWithdrawReason, at: string): number[] {
  return store.transaction(() => {
    const rows = store
      .prepare<[number | null, number | null], { id: number; action: string; requesting_session: number | null }>(
        `SELECT id, action, requesting_session FROM approvals
          WHERE status = 'pending' AND json_valid(payload_json) AND json_extract(payload_json, '$.kind') = 'owner_question'
            AND COALESCE(json_extract(payload_json, '$.source'), '') <> 'lane-question' AND (? IS NULL OR requesting_session = ?) ORDER BY id`,
      )
      .all(sessionId, sessionId);
    const withdrawn: number[] = [];
    for (const row of rows) {
      const changed = store
        .prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
        .run(WITHDRAWN_BY, at, row.id).changes;
      if (changed !== 1) continue;
      appendEvent(
        store,
        "approval_decided",
        { sessionId: row.requesting_session, taskId: null },
        { id: row.id, decision: "deny", by: WITHDRAWN_BY, action: row.action, withdrawn_question: reason },
        at,
      );
      withdrawn.push(row.id);
    }
    return withdrawn;
  });
}

/**
 * Withdraw the pending approvals `ids` because the owner discarded run `runId`'s attempt (phase 8 item 23s): the
 * same withdraw as `withdrawReplaced`, so each becomes `denied` with `decision: "deny"`, `decided_by: "kernel"` and
 * `decided_at: at`, and gets one `approval_decided` event `{id, decision: "deny", by: "kernel", action,
 * withdrawn_for_discard: <the run id>}` linked to its requesting session. It is not a decision: no decision message and no
 * `continue` of the requesting run session is queued (`decideApproval` would queue one, which is how a denial of a
 * superseded session's approval started stray session 229), no grant is used and nothing is approved. The
 * `status = 'pending'` guard leaves a row decided in between as it is. Runs in one transaction (nested in a
 * caller's, it joins it). Returns the withdrawn ids, in the order given.
 */
export function withdrawForDiscard(store: Store, ids: readonly number[], runId: string, at: string): number[] {
  return store.transaction(() => {
    const withdrawn: number[] = [];
    for (const id of ids) {
      const row = store.prepare<[number], { action: string; requesting_session: number | null }>("SELECT action, requesting_session FROM approvals WHERE id = ? AND status = 'pending'").get(id);
      if (row === undefined) continue;
      const changed = store
        .prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
        .run(WITHDRAWN_BY, at, id).changes;
      if (changed !== 1) continue;
      appendEvent(
        store,
        "approval_decided",
        { sessionId: row.requesting_session, taskId: null },
        { id, decision: "deny", by: WITHDRAWN_BY, action: row.action, withdrawn_for_discard: runId },
        at,
      );
      withdrawn.push(id);
    }
    return withdrawn;
  });
}

/**
 * The sentence the held call's reason gets when its hold withdrew `ids`
 * (phase 8 item 19b): it names each one, in the order given (`withdrawReplaced`'s,
 * oldest first), says the kernel withdrew it and tells the agent not to ask
 * the owner to decide it. It starts with a space, so the session gate appends
 * it as is; with no ids it is `""`, so a hold that withdrew nothing reads
 * exactly as before. The ids are numbers from the store, never untrusted text.
 * Nothing is stored or queued for it.
 */
export function withdrawnNote(ids: readonly number[]): string {
  if (ids.length === 0) return "";
  if (ids.length === 1) {
    return ` The kernel withdrew approval ${ids[0]} (the older pending version of this call); it needs no decision, so do not ask the owner to approve or reject it.`;
  }
  const named = `${ids.slice(0, -1).join(", ")} and ${ids[ids.length - 1]}`;
  return ` The kernel withdrew approvals ${named} (the older pending versions of this call); they need no decision, so do not ask the owner to approve or reject them.`;
}

/**
 * Withdraw the pending lane-question cards `ids` (S5; called by `notifyLaneQuestions`, `../loomwright/lane-view.ts`): the same withdraw as
 * `withdrawOwnerQuestions` (denied by the kernel, one `approval_decided` event with `withdrawn_question: <reason>`, no
 * message). The `status = 'pending'` guard leaves a card the owner decided in between as it is. Returns the withdrawn
 * ids, in the order given.
 */
export function withdrawLaneCards(store: Store, ids: readonly number[], reason: "lane_question_gone" | "lane_run_closed", at: string): number[] {
  return store.transaction(() => {
    const withdrawn: number[] = [];
    for (const id of ids) {
      const row = store.prepare<[number], { action: string; requesting_session: number | null }>("SELECT action, requesting_session FROM approvals WHERE id = ? AND status = 'pending'").get(id);
      if (row === undefined) continue;
      const changed = store
        .prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
        .run(WITHDRAWN_BY, at, id).changes;
      if (changed !== 1) continue;
      appendEvent(store, "approval_decided", { sessionId: row.requesting_session, taskId: null }, { id, decision: "deny", by: WITHDRAWN_BY, action: row.action, withdrawn_question: reason }, at);
      withdrawn.push(id);
    }
    return withdrawn;
  });
}

/** D132: why the kernel withdrew a run session's held card that relayed a lane question (`withdrawRelayCard`). */
export type RelayWithdrawReason = "relayed_lane_question_answered" | "relayed_lane_question_gone";

/** D140: why the kernel withdrew a run session's held card whose every question relayed a lane question, all now settled (`withdrawRelaysCard`). */
export const RELAYS_SETTLED = "relayed_lane_questions_settled";

/** D132: the lane question a withdrawn relay card asked, and its answer when it had one. */
export interface RelayedLane {
  readonly parent_run_id: string;
  readonly lane: string;
  readonly tool_use_id: string;
  readonly label: string | null;
  readonly by: string | null;
}

/**
 * D132: withdraw the pending owner-question card `id` of a run session because the lane question it relays was answered
 * elsewhere (`relayed_lane_question_answered`, with the lane's answer) or left the lane inbox with none
 * (`relayed_lane_question_gone`). Live, card #233: coordinator 740 held its relay of lane L4's LP-SAVE-NOTE for 11
 * minutes after the Manager had answered L4 and L4 had relaunched, until the owner answered the card by hand. The same
 * withdraw as `withdrawOwnerQuestions` (denied by the kernel, one `approval_decided` event with `withdrawn_question:
 * <reason>`, here with `relayed_lane`), and the held call is told why (`relayWithdrawText`). The `status = 'pending'`
 * guard leaves a card decided in between as it is. Returns whether it withdrew the card.
 */
export function withdrawRelayCard(store: Store, id: number, reason: RelayWithdrawReason, relayed: RelayedLane, at: string): boolean {
  return store.transaction(() => {
    const row = store.prepare<[number], { action: string; requesting_session: number | null }>("SELECT action, requesting_session FROM approvals WHERE id = ? AND status = 'pending'").get(id);
    if (row === undefined) return false;
    const changed = store
      .prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
      .run(WITHDRAWN_BY, at, id).changes;
    if (changed !== 1) return false;
    const lane = { parent_run_id: relayed.parent_run_id, lane: relayed.lane, tool_use_id: relayed.tool_use_id, label: relayed.label?.slice(0, MAX_ANSWER_TEXT) ?? null, by: relayed.by };
    appendEvent(store, "approval_decided", { sessionId: row.requesting_session, taskId: null }, { id, decision: "deny", by: WITHDRAWN_BY, action: row.action, withdrawn_question: reason, relayed_lane: lane }, at);
    return true;
  });
}

/**
 * D140: withdraw the pending owner-question card `id` of a run session whose every question relayed a lane question,
 * once all of them were answered elsewhere or left the inbox (`../loomwright/lane-view.ts` `withdrawSettledRelays`). The
 * same withdraw as `withdrawRelayCard`, with `withdrawn_question: relayed_lane_questions_settled` and `relayed_lanes`
 * (each question, 1-based, with its lane question and answer, `label: null` when it left with none). Returns whether it
 * withdrew the card.
 */
export function withdrawRelaysCard(store: Store, id: number, relayed: readonly (RelayedLane & { readonly question: number })[], at: string): boolean {
  return store.transaction(() => {
    const row = store.prepare<[number], { action: string; requesting_session: number | null }>("SELECT action, requesting_session FROM approvals WHERE id = ? AND status = 'pending'").get(id);
    if (row === undefined) return false;
    const changed = store
      .prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
      .run(WITHDRAWN_BY, at, id).changes;
    if (changed !== 1) return false;
    const lanes = relayed.map((x) => ({ question: x.question, parent_run_id: x.parent_run_id, lane: x.lane, tool_use_id: x.tool_use_id, label: x.label?.slice(0, MAX_ANSWER_TEXT) ?? null, by: x.by }));
    appendEvent(store, "approval_decided", { sessionId: row.requesting_session, taskId: null }, { id, decision: "deny", by: WITHDRAWN_BY, action: row.action, withdrawn_question: RELAYS_SETTLED, relayed_lanes: lanes }, at);
    return true;
  });
}

/**
 * D132: what the held `AskUserQuestion` call of a card `withdrawRelayCard` withdrew is told, or `undefined` for any other
 * withdraw (the caller keeps its own text). Reads the card's `approval_decided` event; the label is untrusted text, quoted.
 */
export function relayWithdrawText(store: Store, id: number): string | undefined {
  const p = store
    .prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'approval_decided' AND json_valid(payload_json) AND json_extract(payload_json, '$.id') = ? ORDER BY id DESC LIMIT 1")
    .pluck()
    .get(id);
  if (p === undefined) return undefined;
  const e = JSON.parse(p) as { withdrawn_question?: unknown; relayed_lane?: Partial<RelayedLane>; relayed_lanes?: unknown };
  if (e.withdrawn_question === RELAYS_SETTLED && Array.isArray(e.relayed_lanes)) {
    const lines = (e.relayed_lanes as Partial<RelayedLane & { question: number }>[]).flatMap((l) => {
      if (typeof l?.lane !== "string" || typeof l.tool_use_id !== "string") return [];
      const head = `question ${typeof l.question === "number" ? l.question : "?"} relayed lane ${l.lane}'s question ${l.tool_use_id}`;
      return [
        typeof l.label === "string"
          ? `${head}, already answered with ${JSON.stringify(l.label)}${typeof l.by === "string" ? ` by ${l.by}` : ""}`
          : `${head}, which the lane no longer asks (no answer recorded)`,
      ];
    });
    if (lines.length === 0) return undefined;
    return `Every question on this card relayed a lane's question, and each is settled, so Studio withdrew this card: ${lines.join("; ")}. The lanes have their answers or no longer ask: don't ask these again and don't run lane-answer for them; read a lane's state again before asking about one that no longer asks.`;
  }
  const lane = e.relayed_lane;
  if (lane === undefined || typeof lane.lane !== "string" || typeof lane.tool_use_id !== "string") return undefined;
  const which = `lane ${lane.lane}'s question ${lane.tool_use_id}`;
  if (e.withdrawn_question === "relayed_lane_question_answered") {
    const label = typeof lane.label === "string" ? ` with ${JSON.stringify(lane.label)}` : "";
    const by = typeof lane.by === "string" ? ` by ${lane.by}` : "";
    return `This question relayed ${which}, which was already answered${label}${by}, so Studio withdrew this card. The lane has its answer: don't ask it again and don't run lane-answer for it.`;
  }
  if (e.withdrawn_question === "relayed_lane_question_gone") {
    return `This question relayed ${which}, which the lane no longer asks (Loomwright's inbox no longer lists it, with no answer recorded), so Studio withdrew this card. Read the lane's state again before you ask anything; don't run lane-answer for it.`;
  }
  return undefined;
}

/**
 * Where a lane question's answer came from when its card was not what answered it (item 11): Loomwright's answer file
 * (`readLaneAnswer`, `../loomwright/lanes.ts`), with who answered it in Studio (`lane_answered`'s `by`: the owner on the
 * Lanes tab, or the Manager) or `null` when Studio sent no answer (Loomwright's `lane-answer` CLI, or its policy).
 */
export interface LaneAnsweredElsewhere {
  readonly label: string;
  readonly source: string | null;
  readonly via: string | null;
  readonly studio_by: string | null;
}

/** The longest label or note kept from an answer file (untrusted text, shown only). */
const MAX_ANSWER_TEXT = 2000;
/** The longest `source` or `via` kept (a short word from Loomwright: `human`, `policy`, `claude-code`); shown only. */
const MAX_ANSWER_TAG = 200;

/**
 * The lane question a coordinator's own question card restated (its "twin"), when the kernel closed that card because
 * the lane question had its answer: the run, the lane and the question. Shown, and read back by the card's delivery.
 */
export interface LaneTwinOf {
  readonly parent_run_id: string;
  readonly lane: string;
  readonly tool_use_id: string;
}

/** Who a closed card's row names as having answered it: who answered in Studio, else the kernel that read the answer. */
export function answeredBy(studioBy: string | null): string {
  return studioBy ?? WITHDRAWN_BY;
}

/**
 * Close the pending question card `id` as answered, because the lane question it asks has its answer in the lane's inbox
 * though this card was not what answered it (item 11). Two cards close this way:
 * - a lane question's own card (S5, `twinOf` absent), answered on the Lanes tab, by the Manager, by the coordinator's
 *   copy of it, or outside Studio (Loomwright's `lane-answer` CLI, its policy);
 * - the coordinator's copy of that question (`twinOf`: the lane question it restated), which would otherwise stay pending
 *   after the lane had its answer (seen live: card 137 for lane L8's AUT-DISMISS, answered on the Lanes tab).
 *
 * The row records an answer, never a denial: `approved`, decision `once`, `decided_by` who answered it in Studio (the
 * owner or the Manager) or else `kernel`, the reader of an answer given outside Studio. Before, it was stored `denied` by
 * the kernel, so History, the audit log and the Manager's approval reads showed an answered question as a deny (card
 * 136). Its one `approval_decided` event says what happened: `withdrawn_question: "lane_question_answered"` (the key
 * every reader keys on since item 11), `answered_elsewhere` (label, source, via, studio_by), the answers and the note,
 * keyed by this card's own question text, and for a twin `lane_twin_of`. Studio sends nothing for it: the card's
 * delivery (`../loomwright/lane-card.ts`) reads it as already answered, and a waiting coordinator gets the answer with
 * the kernel's note that the lane has it. The `status = 'pending'` guard leaves a card decided in between as it is.
 * Returns whether it closed the card.
 */
export function closeAnsweredLaneCard(
  store: Store,
  id: number,
  answered: LaneAnsweredElsewhere & { readonly answers: Readonly<Record<string, string>>; readonly note: string | null; readonly answered_by?: AnsweredBy },
  at: string,
  twinOf?: LaneTwinOf,
): boolean {
  return store.transaction(() => {
    const row = store.prepare<[number], { action: string; requesting_session: number | null }>("SELECT action, requesting_session FROM approvals WHERE id = ? AND status = 'pending'").get(id);
    if (row === undefined) return false;
    const by = answeredBy(answered.studio_by);
    const changed = store
      .prepare("UPDATE approvals SET status = 'approved', decision = 'once', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
      .run(by, at, id).changes;
    if (changed !== 1) return false;
    const answers: Record<string, string> = {};
    for (const [q, label] of Object.entries(answered.answers)) answers[q] = label.slice(0, MAX_ANSWER_TEXT);
    // Loomwright's answer file has one note for the whole answer: shown under the first question, as the card asks it.
    const first = Object.keys(answers)[0];
    const notes = answered.note !== null && answered.note.trim() !== "" && first !== undefined ? { notes: { [first]: answered.note.slice(0, MAX_ANSWER_TEXT) } } : {};
    const who = answeredByElsewhere(answered);
    const said = answered.source?.slice(0, MAX_ANSWER_TAG) ?? null;
    const source = answerSource(said, who);
    const elsewhere = { label: answered.label.slice(0, MAX_ANSWER_TEXT), source, ...(source === said ? {} : { loomwright_source: said }), via: answered.via?.slice(0, MAX_ANSWER_TAG) ?? null, studio_by: answered.studio_by };
    appendEvent(
      store,
      "approval_decided",
      { sessionId: row.requesting_session, taskId: null },
      {
        id, decision: "once", by, action: row.action, withdrawn_question: "lane_question_answered", answered_elsewhere: elsewhere, answered_by: who, answers, ...notes,
        ...(twinOf === undefined ? {} : { lane_twin_of: { parent_run_id: twinOf.parent_run_id, lane: twinOf.lane, tool_use_id: twinOf.tool_use_id } }),
      },
      at,
    );
    return true;
  });
}

/**
 * D224: the `source` Studio records for an answer `who` chose. Loomwright writes `human` for every `lane-answer`
 * (19.2.0, `_lanes_answer_file_write`), so when Studio knows a crew member chose it, the record says that role and keeps
 * Loomwright's word beside it (`loomwright_source`). Seen live: event 158198, the Manager's answer recorded `human`. Pure.
 */
export function answerSource(said: string | null, who: AnsweredBy): string | null {
  return said === "human" && (who.role === "manager" || who.role === "agent") ? who.role : said;
}

/**
 * D90: who chose an answer that closed a card from outside it: what Studio recorded when it ran the answer (the owner's
 * Lanes page, the Manager's lane path, a kernel session's own `lane-answer` call), else Loomwright's policy, else
 * nothing Studio saw. Loomwright's `source` (`human` for every `lane-answer`) is never read as the owner. Pure.
 */
export function answeredByElsewhere(a: LaneAnsweredElsewhere & { readonly answered_by?: AnsweredBy }): AnsweredBy {
  if (a.answered_by !== undefined) return a.answered_by;
  if (a.studio_by === "owner") return { role: "owner", agent: null, mode: null };
  if (a.studio_by !== null) return { role: "agent", agent: a.studio_by, mode: null };
  if (a.source === "policy") return { role: "loomwright_policy", agent: null, mode: null };
  return { role: "outside", agent: null, mode: null };
}

/**
 * The words for a lane question answered without its card (item 11), after the approval's name: "answered outside
 * Studio: <label>", "answered by Loomwright's policy: <label>", or "answered in Studio by <who>: <label>". Pure; the
 * label is untrusted text the caller shows as text.
 */
export function answeredElsewhereText(a: LaneAnsweredElsewhere): string {
  if (a.studio_by !== null) return `answered in Studio by ${a.studio_by}: ${a.label}`;
  if (a.source === "policy") return `answered by Loomwright's policy: ${a.label}`;
  return `answered outside Studio: ${a.label}`;
}

/** `v` as a `LaneAnsweredElsewhere` when it reads as one (a stored event field), else `undefined`. Pure. */
export function laneAnsweredElsewhereOf(v: unknown): LaneAnsweredElsewhere | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const text = (x: unknown): string | null => (typeof x === "string" ? x : null);
  if (typeof o.label !== "string") return undefined;
  return { label: o.label, source: text(o.source), via: text(o.via), studio_by: text(o.studio_by) };
}

/** `v` as a `LaneTwinOf` when it reads as one (a stored event field), else `undefined`. Pure. */
export function laneTwinOfOf(v: unknown): LaneTwinOf | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.parent_run_id !== "string" || typeof o.lane !== "string" || typeof o.tool_use_id !== "string") return undefined;
  return { parent_run_id: o.parent_run_id, lane: o.lane, tool_use_id: o.tool_use_id };
}

/**
 * Withdraw the pending charter changes `ids` that would grant `kernel_health_propose` to `agent`, because the owner
 * named another machine watcher or turned the watch off before deciding them (D70, `../automate/machine-watch.ts`):
 * the same withdraw as `withdrawLaneCards` (denied by the kernel, one `approval_decided` event, here with
 * `withdrawn_watch_change: <agent>`, no message), so no orphaned card can grant the tool to a crew member that is no
 * longer the watcher. The `status = 'pending'` guard leaves a card the owner decided in between as it is. Returns the
 * withdrawn ids, in the order given.
 */
export function withdrawWatchGrants(store: Store, ids: readonly number[], agent: string, at: string): number[] {
  return store.transaction(() => {
    const withdrawn: number[] = [];
    for (const id of ids) {
      const row = store.prepare<[number], { action: string; requesting_session: number | null }>("SELECT action, requesting_session FROM approvals WHERE id = ? AND status = 'pending'").get(id);
      if (row === undefined) continue;
      const changed = store
        .prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
        .run(WITHDRAWN_BY, at, id).changes;
      if (changed !== 1) continue;
      appendEvent(store, "approval_decided", { sessionId: row.requesting_session, taskId: null }, { id, decision: "deny", by: WITHDRAWN_BY, action: row.action, withdrawn_watch_change: agent }, at);
      withdrawn.push(id);
    }
    return withdrawn;
  });
}
