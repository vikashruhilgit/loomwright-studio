// S1 (owner, 2026-12-09): an owner-question card that mirrors a lane's question is answered to that lane by the kernel.
//
// A lane of a parallel run (D60) asks through Loomwright's lane inbox. Its coordinator sometimes asks the owner the same
// question again as its own `AskUserQuestion` card (28o). The owner's answer on that card went back to the coordinator
// only, and the coordinator can't pass it on: `lane-answer` reads its answer from stdin, and the kernel's policy refuses
// a pipe, a redirect or a heredoc (seen live: card #108, run automate-2026-12-09-005520). So when such a card is
// approved, the kernel delivers the answer itself through the owner's own lane path (`answerLane`: `lane-answer`, with
// the coordinator's lane command env), the same route the Lanes tab buttons take, with the card's note.
//
// Which lane question a card mirrors: the card's session coordinates an open linked run (`lane_runs`) in its checkout, the
// card asks single-select questions only, and exactly one pending question in that run's lane inbox has as many parts,
// each with the header, the option labels and the question text of the card question in the same place: the whole text,
// quoted in it, or restated by it (`./lane-mirror.ts`). S10: a lane question with several parts is answered as one
// `lane-answer`, every part at once. A held lane's question (`scope_hold`) has its own kernel-held card (Loomwright
// 18.15.0+, D79), delivered like any lane card, through `lane-answer … scope_hold` (`answerLane`), without the card's
// note (a scope decision has no lane session to carry it). On such an install a coordinator's own card relaying the
// hold's question is mirrored too, by the same rule, and delivered the same way: Loomwright tells the coordinator to
// record the owner's answer with `lane-answer`, which reads stdin, and the kernel's policy refuses a pipe or a here-
// string. A lane that waits for another after Serialize (`scope_wait`) asks nothing and is never a mirror. On an older install a scope
// hold is never a mirror: there the coordinator decides its own re-gate with `lane-scope-decide` (D63). Anything else is
// no mirror, and nothing is sent.
//
// Exactly once, whichever surface answers first: a card is delivered at most once (a `lane_card_delivery` event claims it
// before Loomwright runs), `answerLane` sends only to a question still pending in Loomwright's inbox, and Loomwright
// refuses a second answer to one question itself. A question the Lanes tab (or the Manager's lane path, D64) answered
// first is reported as already answered, with who answered it.
//
// A kill between the claim and its outcome (invariant 2) loses at most that step: the claim names the kernel that wrote
// it (`boot`), and a claim with no outcome from another kernel is stale. The next kernel finishes it, at its start
// (`recoverCardDeliveries`) or on any later delivery of the card: an answer `lane_answered` already records for the card
// is the outcome; else the claimed question, still pending in Loomwright's inbox, is answered now; else it was answered
// (by the card before the kill, or elsewhere), and nothing is sent again. Who answered the card is recorded on `lane_answered`
// (`by`: the approval's `decided_by`, the owner or the Manager; `client`; `approval_id`). Mechanism only (invariant 1):
// the kernel never picks an answer; it carries the one the owner (or the Manager the owner allowed) chose. Everything
// read from Loomwright or the card is data (invariant 3).

import { randomUUID } from "node:crypto";
import { approvalView, getApproval, ownerAnswersOf } from "../approvals/store.js";
import { appendEvent } from "../loop/internal.js";
import { MAX_NOTIFICATION_BODY, MAX_NOTIFICATION_TITLE, recordNotification } from "../notifications/record.js";
import { resolvedPath } from "../protected-paths.js";
import { ownerQuestionsOf } from "../sessions/owner-question.js";
import type { OwnerQuestion } from "../sessions/owner-question.js";
import type { AnsweredBy } from "../approvals/provenance.js";
import type { Store } from "../store/store.js";
import { ANSWER_HELD, answerLane, answeredBefore, answersScopeQuestion, cardAsks, scopeGateOf, scopeWaitOf, laneCardTargetOf, laneCardsOf, notifiedQuestions } from "./lane-view.js";
import { mirroredPartsOf } from "./lane-mirror.js";
import type { LaneAnswerDeps, LaneCardTarget } from "./lane-view.js";

export { laneCardsOf };
export { mirroredOf, mirroredPartsOf } from "./lane-mirror.js";
import { SCOPE_HOLD_ID, laneInbox, runScript } from "./lanes.js";
import type { LaneQuestion } from "./lanes.js";
import { openLaneRuns } from "./lane-watch.js";
import type { LaneRunRow } from "./lane-watch.js";

/** The event that claims a card's delivery (once per approval, ever) and records what it came to. */
export const LANE_CARD_DELIVERY_EVENT = "lane_card_delivery";
/** The notification source when a mirrored card's answer could not be delivered. */
export const LANE_CARD_SOURCE = "kernel:lane-card";

/** This kernel's own name on the claims it writes: a claim with no outcome under another name was cut off by a stop. */
export const KERNEL_BOOT = randomUUID();

/** What a card's answer came to. */
export type CardDelivery =
  | { readonly kind: "not_mirrored" }
  | { readonly kind: "delivered"; readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string; readonly line: string }
  | { readonly kind: "already_answered"; readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string; readonly by: string | null; readonly label: string | null }
  | { readonly kind: "ambiguous"; readonly lanes: readonly string[] }
  | { readonly kind: "failed"; readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string; readonly message: string }
  | { readonly kind: "unreadable"; readonly message: string }
  | { readonly kind: "interrupted"; readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string; readonly message: string }
  | { readonly kind: "split"; readonly parent_run_id: string; readonly parts: readonly SplitPart[] };

/**
 * D132: what one question of a several-question card came to when its questions relay different lane questions (`split`):
 * sent to its lane, already answered there, refused by Loomwright, asked by two lanes (sent to none), or none of a lane's
 * (`own`: the coordinator's own question, which it records itself).
 */
export type SplitPart = { readonly question: number; readonly header: string } & (
  | { readonly kind: "delivered"; readonly lane: string; readonly tool_use_id: string; readonly line: string }
  | { readonly kind: "already_answered"; readonly lane: string; readonly tool_use_id: string; readonly by: string | null; readonly label: string | null }
  | { readonly kind: "failed"; readonly lane: string; readonly tool_use_id: string; readonly message: string }
  | { readonly kind: "ambiguous"; readonly lanes: readonly string[] }
  | { readonly kind: "own" }
);

/** The deps of a delivery: the lane path's, without who answered (read from the approval itself). */
export type CardDeliveryDeps = Omit<LaneAnswerDeps, "by" | "client" | "approvalId"> & {
  /** The kernel's name on its claims; `KERNEL_BOOT` by default (tests name two kernels). */
  readonly boot?: string;
};

/** A claim's place: the question it went to. */
type Claim = { readonly id: number; readonly boot: string | null; readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string };

/** The note sent with a card's answers: the one note, or each part's note under its header (S10). Pure. */
function cardNote(cards: readonly OwnerQuestion[], notes: Readonly<Record<string, string>> | undefined): string | undefined {
  const given = cards.map((c) => ({ c, note: notes?.[c.question] })).filter((x): x is { c: OwnerQuestion; note: string } => x.note !== undefined && x.note.trim() !== "");
  if (given.length === 0) return undefined;
  if (cards.length === 1 || given.length === 1) return given[0]?.note;
  return given.map((x) => `${x.c.header}: ${x.note}`).join("\n");
}

/** The last `lane_card_delivery` record of card `approvalId` (its claim or its outcome), with its event id, if any. */
function priorDelivery(store: Store, approvalId: number): { readonly id: number; readonly payload: Record<string, unknown> } | undefined {
  const p = store
    .prepare<[string, number], { id: number; payload_json: string }>(`SELECT id, payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ? ORDER BY id DESC LIMIT 1`)
    .get(LANE_CARD_DELIVERY_EVENT, approvalId);
  return p === undefined ? undefined : { id: p.id, payload: JSON.parse(p.payload_json) as Record<string, unknown> };
}

/**
 * The answer `answerLane` recorded for card `approvalId` itself (`lane_answered` with its `approval_id`), if any. `ok`
 * is Loomwright's acceptance, or a kept answer (S4: `ok: false, kept: true`, held for the coordinator's poll), which
 * `answerLane` itself reports as accepted; never read as a refusal.
 */
function cardLaneAnswer(store: Store, approvalId: number): { readonly ok: boolean; readonly line: string } | undefined {
  const p = store
    .prepare<[number], string>(`SELECT payload_json FROM events WHERE kind = 'lane_answered' AND json_extract(payload_json, '$.approval_id') = ? ORDER BY id DESC LIMIT 1`)
    .pluck()
    .get(approvalId);
  if (p === undefined) return undefined;
  const e = JSON.parse(p) as { ok?: unknown; kept?: unknown; line?: unknown };
  return { ok: e.ok === true || e.ok === 1 || e.kept === true || e.kept === 1, line: typeof e.line === "string" ? e.line : "" };
}

/** The decision's channel (`app`, `cli`), from its `approval_decided` event, when recorded. */
function clientOf(store: Store, approvalId: number): string | undefined {
  const c = store
    .prepare<[number], string | null>(`SELECT json_extract(payload_json, '$.client') FROM events WHERE kind = 'approval_decided' AND json_extract(payload_json, '$.id') = ? ORDER BY id DESC LIMIT 1`)
    .pluck()
    .get(approvalId);
  return typeof c === "string" ? c : undefined;
}

/** Record the outcome of card `approvalId` (and, when the owner must act, one notification) in one transaction. */
function record(store: Store, approvalId: number, sessionId: number, out: CardDelivery, at: Date, notice?: { readonly title: string; readonly body: string }): CardDelivery {
  store.transaction(() => {
    appendEvent(store, LANE_CARD_DELIVERY_EVENT, { sessionId, taskId: null }, { approval_id: approvalId, ...out }, at.toISOString());
    if (notice !== undefined) {
      recordNotification(store, { source: LANE_CARD_SOURCE, title: notice.title.slice(0, MAX_NOTIFICATION_TITLE), body: notice.body.slice(0, MAX_NOTIFICATION_BODY), sessionId, about: { card: approvalId } }, at);
    }
  });
  return out;
}

/** The question a stale claim went to. Pure. */
function staleOf(c: Claim): { readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string } {
  return { parent_run_id: c.parent_run_id, lane: c.lane, tool_use_id: c.tool_use_id };
}

/**
 * Deliver approved owner-question card `approvalId` to the lane question it mirrors, if it mirrors one (see the header).
 * Never throws for Loomwright's or the store's sake: an unreadable inbox or a refused answer is an outcome, told to the
 * owner by one notification. A card already delivered is never sent again; its outcome is answered instead.
 */
export async function deliverCardAnswer(store: Store, approvalId: number, deps: CardDeliveryDeps): Promise<CardDelivery> {
  const row = getApproval(store, approvalId);
  if (row === undefined || row.status !== "approved") return { kind: "not_mirrored" };
  const payload = JSON.parse(row.payload_json) as unknown;
  // S5: a card the kernel holds for a lane question names its question itself; no session and no matching.
  const held: LaneCardTarget | undefined = row.requesting_session === null ? laneCardTargetOf(payload) : undefined;
  const heldRun = held === undefined ? undefined : laneRunById(store, held.lane_run);
  if (row.requesting_session === null && heldRun === undefined) return { kind: "not_mirrored" };
  const sessionId = heldRun?.coordinator_session ?? (row.requesting_session as number);
  // A card the kernel closed because its lane question already had its answer (item 11, `closeAnsweredLaneCard`): the
  // lane's own card, or the coordinator's copy of it (`lane_twin_of`). Nothing is sent: its outcome is recorded once as
  // already answered, so a waiting coordinator is told the lane has it, and no "didn't reach the lane" notice is raised.
  const closed = approvalView(store, row);
  if (closed.answered_elsewhere !== undefined) {
    const prior = priorDelivery(store, approvalId);
    if (prior !== undefined && prior.payload.kind !== "claimed") {
      const { approval_id: _id, boot: _boot, ...rest } = prior.payload;
      return rest as unknown as CardDelivery;
    }
    const target = held ?? closed.lane_twin_of;
    if (target === undefined) return { kind: "not_mirrored" };
    const by = closed.answered_elsewhere.studio_by;
    return record(store, approvalId, sessionId, { ...heldTarget(target), kind: "already_answered", by, label: closed.answered_elsewhere.label }, deps.now());
  }
  // S10: every question of the card is one part of the lane's question, in order, each answered with one label.
  const cards = ownerQuestionsOf(payload) ?? [];
  const card = cards[0];
  // D152: a kernel-held lane card names its question itself, so a multi-select one is delivered too (its labels go back
  // comma-joined, as Loomwright's lane-answer takes them); a coordinator's own multi-select card is still matched to none.
  if (card === undefined || (held === undefined && cards.some((c) => c.multiSelect))) return { kind: "not_mirrored" };
  const owner = ownerAnswersOf(store, approvalId);
  const labels = cards.map((c) => owner?.answers[c.question]);
  if (labels.some((l) => l === undefined)) return { kind: "not_mirrored" };
  const answerLabels = labels as string[];
  const label = answerLabels.join(" / ");
  const note = cardNote(cards, owner?.notes);

  const boot = deps.boot ?? KERNEL_BOOT;
  const prior = priorDelivery(store, approvalId);
  let stale: Claim | undefined;
  if (prior !== undefined) {
    const p = prior.payload;
    if (p.kind === "claimed") {
      const claim: Claim = { id: prior.id, boot: typeof p.boot === "string" ? p.boot : null, parent_run_id: String(p.parent_run_id), lane: String(p.lane), tool_use_id: String(p.tool_use_id) };
      // This kernel's own claim is a delivery still running: never a second send.
      if (claim.boot === boot) return { kind: "already_answered", parent_run_id: claim.parent_run_id, lane: claim.lane, tool_use_id: claim.tool_use_id, by: row.decided_by, label };
      // D132: a split delivery cut off by a stop is finished by running it again: `answerLane` sends only to a question
      // Loomwright still lists as pending, so a part already sent reads as answered.
      if (p.split === true) return deliverSplit(store, { approvalId, sessionId, row, cards, labels: answerLabels, owner, closed, prior, boot, deps, runId: claim.parent_run_id });
      stale = claim;
    } else {
      const { approval_id: _id, boot: _boot, ...rest } = p;
      return rest as unknown as CardDelivery;
    }
  }

  if (stale !== undefined) {
    // Cut off by a stop: did the killed kernel's `lane-answer` finish and get recorded?
    const ours = cardLaneAnswer(store, approvalId);
    const at = deps.now();
    if (ours?.ok === true) return record(store, approvalId, sessionId, { kind: "delivered", parent_run_id: stale.parent_run_id, lane: stale.lane, tool_use_id: stale.tool_use_id, line: ours.line }, at);
    if (ours !== undefined) {
      return record(store, approvalId, sessionId, { kind: "failed", parent_run_id: stale.parent_run_id, lane: stale.lane, tool_use_id: stale.tool_use_id, message: ours.line.slice(0, 600) || "Loomwright's lane-answer did not succeed" }, at, {
        title: `Your answer didn't reach lane ${stale.lane}`,
        body: `Studio sent your "${label}" answer on the "${card.header}" card to lane ${stale.lane} of run ${stale.parent_run_id}, and Loomwright refused it. Answer it again on the Loomwright page, Lanes tab, if the lane still asks.`,
      });
    }
  }

  let runs: LaneRunRow[];
  if (heldRun !== undefined) {
    runs = heldRun.settled_at === null ? [heldRun] : [];
  } else {
    const cwd = store.prepare<[number], string | null>("SELECT cwd FROM sessions WHERE id = ?").pluck().get(sessionId);
    if (typeof cwd !== "string") return { kind: "not_mirrored" };
    let checkout: string;
    try {
      checkout = resolvedPath(cwd);
    } catch {
      return { kind: "not_mirrored" };
    }
    // The card's own run only: the one its session coordinates (the link follows a resumed run's newer session). Another
    // open run on this checkout (one killed before it read done keeps its row and its lanes' files) is never answered.
    // A stale claim finishes the run it claimed, whose coordinator may since have changed.
    runs = openLaneRuns(store).filter((r) => r.checkout === checkout && (stale === undefined ? r.coordinator_session === sessionId : r.parent_run_id === stale.parent_run_id));
  }
  if (runs.length === 0) {
    if (stale !== undefined) return record(store, approvalId, sessionId, { ...staleOf(stale), kind: "interrupted", message: "the run was closed before the delivery could be finished" }, deps.now());
    if (held === undefined) return { kind: "not_mirrored" };
    return record(store, approvalId, sessionId, { ...heldTarget(held), kind: "failed", message: "the run was closed before your answer could be sent" }, deps.now(), {
      title: `Your answer didn't reach lane ${held.lane}`,
      body: `Run ${held.parent_run_id} closed before Studio could send your "${label}" answer to lane ${held.lane}. Nothing was sent.`,
    });
  }

  const exec = deps.run ?? runScript;
  const pending: { readonly r: LaneRunRow; readonly q: LaneQuestion }[] = [];
  const unread: string[] = [];
  for (const r of runs) {
    const install = deps.installOf(r.coordinator_session);
    if (install === undefined) {
      unread.push(`${r.parent_run_id}: the coordinator's Loomwright install is not recorded`);
      continue;
    }
    const inbox = await laneInbox(exec, install, r.checkout, r.parent_run_id);
    if (!inbox.ok) {
      unread.push(`${r.parent_run_id}: ${inbox.reason}`);
      continue;
    }
    // A held lane's question: for its own kernel-held card, only the hold that card asks about; for a coordinator's card,
    // only on an install that answers it through `lane-answer … scope_hold` (Loomwright 18.15.0+, D79), where the
    // coordinator's own copy of the hold's question is mirrored like any lane question, and only while the hold asks one:
    // never a lane that waits for another after Serialize (`scope_wait`, nothing to answer: Loomwright refuses it, seen
    // live 2026-12-12 on L9 behind L8) nor a hold with no options.
    const scopeAnswers = answersScopeQuestion(install);
    const asked = inbox.questions.filter(
      (x) => x.tool_use_id !== SCOPE_HOLD_ID || (held !== undefined ? cardAsks(held, x) : scopeAnswers && scopeGateOf(x) !== null && scopeWaitOf(x) === null),
    );
    // A stale claim finishes only its own question, never a new one the card might also mirror now; a lane card only its own.
    const own = stale ?? held;
    const mirrored = own === undefined ? mirroredPartsOf(cards, asked) : asked.filter((x) => x.lane === own.lane && x.tool_use_id === own.tool_use_id);
    for (const q of mirrored) pending.push({ r, q });
  }

  const at = deps.now();
  if (pending.length > 1) {
    const lanes = pending.map((p) => p.q.lane);
    return record(store, approvalId, sessionId, { kind: "ambiguous", lanes }, at, {
      title: `Your answer to "${card.header}" was not sent to a lane`,
      body: `Lanes ${lanes.join(", ")} each ask this same question, so Studio can't tell which one your card answered, and sent it to none. Answer each lane on the Loomwright page, Lanes tab.`,
    });
  }

  if (pending.length === 0 && stale !== undefined) {
    // An unreadable inbox records nothing: the claim stays stale, and the next start tries again.
    if (unread.length > 0) return { kind: "unreadable", message: unread.join("; ").slice(0, 600) };
    const r = runs[0] as LaneRunRow;
    const before = answeredBefore(store, r.id, stale.lane, stale.tool_use_id);
    if (before !== undefined) return record(store, approvalId, sessionId, { ...staleOf(stale), kind: "already_answered", by: before.by, label: before.label }, at);
    return record(store, approvalId, sessionId, {
      ...staleOf(stale),
      kind: "interrupted",
      message: "Studio was stopped while it sent this answer, and Loomwright no longer lists the question as pending, so it took this answer or another one",
    }, at);
  }

  if (pending.length === 0 && held !== undefined) {
    const r = runs[0] as LaneRunRow;
    const before = answeredBefore(store, r.id, held.lane, held.tool_use_id);
    if (before !== undefined) return record(store, approvalId, sessionId, { ...heldTarget(held), kind: "already_answered", by: before.by, label: before.label }, at);
    if (unread.length > 0) {
      const message = unread.join("; ").slice(0, 600);
      return record(store, approvalId, sessionId, { kind: "unreadable", message }, at, {
        title: `Studio couldn't send your "${card.header}" answer to lane ${held.lane}`,
        body: `Loomwright's lane inbox couldn't be read (${message}). Nothing was sent. Answer it on the Loomwright page, Lanes tab, if the lane still asks.`,
      });
    }
    return record(store, approvalId, sessionId, { ...heldTarget(held), kind: "failed", message: "Loomwright no longer lists this question as pending" }, at, {
      title: `Your answer didn't reach lane ${held.lane}`,
      body: `Lane ${held.lane} of run ${held.parent_run_id} no longer asks "${card.header}" (it was answered elsewhere or asked again), so Studio sent your "${label}" answer nowhere. Check the Loomwright page, Lanes tab.`,
    });
  }

  if (pending.length === 0 && stale === undefined && held === undefined && cards.length > 1) {
    // D132: a card whose questions relay different lane questions (live, card #231: L2's LP-RULE-OVR and the AUT-OVERLAP
    // holds of L3 and L1, on one card) is sent question by question, each to its own lane.
    const split = await deliverSplit(store, { approvalId, sessionId, row, cards, labels: answerLabels, owner, closed, prior, boot, deps });
    if (split.kind !== "not_mirrored") return split;
  }

  if (pending.length === 0) {
    // Answered already (the Lanes tab or the Manager's lane path)? The notified record ties the card to the question.
    for (const r of runs) {
      for (const q of mirroredPartsOf(cards, notifiedQuestions(store, r))) {
        const before = answeredBefore(store, r.id, q.lane, q.tool_use_id);
        if (before !== undefined) {
          return record(store, approvalId, sessionId, { kind: "already_answered", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, by: before.by, label: before.label }, at);
        }
      }
    }
    if (unread.length > 0) {
      const message = unread.join("; ").slice(0, 600);
      return record(store, approvalId, sessionId, { kind: "unreadable", message }, at, {
        title: `Studio couldn't check if your "${card.header}" answer is for a lane`,
        body: `Loomwright's lane inbox couldn't be read (${message}). If a lane asked this question, answer it on the Loomwright page, Lanes tab.`,
      });
    }
    return { kind: "not_mirrored" };
  }

  const { r, q } = pending[0] as { r: LaneRunRow; q: LaneQuestion };
  // C5 (D85): the backstop for a mirror the kernel had not notified when the owner typed (`otherRefusal` refuses a typed
  // answer on any mirror it knows of). The typed answer reached the coordinator as its tool answer, but Loomwright's
  // `lane-answer` takes only the question's own option labels (18.17.0), so it is never sent: the owner is told to pick.
  const typed = cards.filter((c) => owner?.other?.[c.question] !== undefined);
  if (typed.length > 0) {
    return record(store, approvalId, sessionId, { kind: "failed", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, message: "a typed answer can't be sent to a lane: Loomwright's lane-answer takes only the question's own options" }, at, {
      title: `Your typed answer didn't reach lane ${q.lane}`,
      body: `Your "${card.header}" card went to the run's coordinator with your typed answer, but lane ${q.lane} of run ${r.parent_run_id} takes only one of its own options, so Studio sent the lane nothing. Pick one on the Loomwright page, Lanes tab, if the lane still asks.`,
    });
  }
  // The claim: once per card, before Loomwright runs, so a second delivery of this card sends nothing.
  const claimed = store.transaction(() => {
    if (priorDelivery(store, approvalId)?.id !== prior?.id) return false;
    appendEvent(store, LANE_CARD_DELIVERY_EVENT, { sessionId, taskId: null }, { approval_id: approvalId, kind: "claimed", boot, parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id }, at.toISOString());
    return true;
  });
  if (!claimed) return { kind: "already_answered", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, by: row.decided_by, label };

  const client = clientOf(store, approvalId);
  const answered = await answerLane(
    store,
    r.checkout,
    { parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, label: answerLabels[0] as string, ...(answerLabels.length > 1 ? { labels: answerLabels } : {}), ...(note === undefined || q.tool_use_id === SCOPE_HOLD_ID ? {} : { note }) },
    // D90: who chose it, as the decision recorded it (the Manager and its mode on a card it answered).
    { ...deps, by: row.decided_by ?? "owner", approvalId, ...(client === undefined ? {} : { client }), ...(closed.answered_by === undefined ? {} : { answeredBy: closed.answered_by }) },
  );
  const done = deps.now();
  if (answered.ok) return record(store, approvalId, sessionId, { kind: "delivered", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, line: answered.line }, done);
  // D190: `answer_held`: another answer to it is already on its way, and only the owner by hand may replace that one.
  if (answered.error === "question_not_pending" || answered.error === ANSWER_HELD) {
    const before = answeredBefore(store, r.id, q.lane, q.tool_use_id, { kept: answered.error === ANSWER_HELD, relayed: answered.error === ANSWER_HELD });
    return record(store, approvalId, sessionId, { kind: "already_answered", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, by: before?.by ?? null, label: before?.label ?? null }, done);
  }
  return record(store, approvalId, sessionId, { kind: "failed", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, message: answered.message.slice(0, 600) }, done, {
    title: `Your answer didn't reach lane ${q.lane}`,
    body: `Studio sent your "${label}" answer on the "${card.header}" card to lane ${q.lane} of run ${r.parent_run_id}, and Loomwright refused it: ${answered.message.slice(0, 400)}. Answer it again on the Loomwright page, Lanes tab, if the lane still asks.`,
  });
}

/** What `deliverSplit` needs of the card it sends. */
interface SplitInput {
  readonly approvalId: number;
  readonly sessionId: number;
  readonly row: { readonly decided_by: string | null };
  readonly cards: readonly OwnerQuestion[];
  readonly labels: readonly string[];
  readonly owner: ReturnType<typeof ownerAnswersOf>;
  readonly closed: ReturnType<typeof approvalView>;
  readonly prior: { readonly id: number } | undefined;
  readonly boot: string;
  readonly deps: CardDeliveryDeps;
  /** A stale split claim's run; else the run the card's session coordinates. */
  readonly runId?: string;
}

/**
 * D132 (item 3 of run automate-2026-12-17-202218): send a several-question card question by question when its questions
 * relay different lane questions. Live, card #231 asked L2's LP-RULE-OVR and the AUT-OVERLAP scope holds of L3 and L1;
 * the Manager answered it, the whole card mirrored no one lane question, so the kernel sent nothing and coordinator 740
 * relayed each answer with its own `lane-answer`, with no `--answered-by`, and Loomwright 18.28.0 wrote "L1 owner
 * answered AUT-OVERLAP: Continue in parallel (via cli)" for the Manager's choice. Each question that mirrors exactly one
 * pending lane question of the card's run (`mirroredPartsOf`, S1's rule) is sent through `answerLane` with who chose it
 * (`--via studio-manager`, and `--answered-by` for a scope answer on 18.28.0+), as a whole-card delivery is. A question
 * already answered there is reported with who answered it, one two lanes ask is sent to none, and one that mirrors no
 * lane question is the coordinator's own. One claim (`split: true`) covers the card; one outcome lists every question.
 * `not_mirrored` when no question mirrors a lane question at all. Never throws for Loomwright's sake.
 */
async function deliverSplit(store: Store, x: SplitInput): Promise<CardDelivery> {
  const { approvalId, sessionId, row, cards, labels, owner, closed, deps } = x;
  const cwd = store.prepare<[number], string | null>("SELECT cwd FROM sessions WHERE id = ?").pluck().get(sessionId);
  if (typeof cwd !== "string") return { kind: "not_mirrored" };
  let checkout: string;
  try {
    checkout = resolvedPath(cwd);
  } catch {
    return { kind: "not_mirrored" };
  }
  const runs = openLaneRuns(store).filter((r) => r.checkout === checkout && (x.runId === undefined ? r.coordinator_session === sessionId : r.parent_run_id === x.runId));
  const r = runs[0];
  if (runs.length !== 1 || r === undefined) return { kind: "not_mirrored" };
  const install = deps.installOf(r.coordinator_session);
  if (install === undefined) return { kind: "not_mirrored" };
  const inbox = await laneInbox(deps.run ?? runScript, install, r.checkout, r.parent_run_id);
  if (!inbox.ok) return { kind: "not_mirrored" };
  const scopeAnswers = answersScopeQuestion(install);
  const asked = inbox.questions.filter((q) => q.tool_use_id !== SCOPE_HOLD_ID || (scopeAnswers && scopeGateOf(q) !== null && scopeWaitOf(q) === null));
  const notified = notifiedQuestions(store, r);
  type Plan = { readonly i: number; readonly card: OwnerQuestion } & ({ readonly send: LaneQuestion } | { readonly part: SplitPart });
  const plans: Plan[] = cards.map((card, i) => {
    const base = { question: i + 1, header: card.header };
    const mirrored = mirroredPartsOf([card], asked);
    if (mirrored.length > 1) return { i, card, part: { ...base, kind: "ambiguous", lanes: mirrored.map((q) => q.lane) } };
    const [q] = mirrored;
    if (q !== undefined) return { i, card, send: q };
    for (const n of mirroredPartsOf([card], notified)) {
      const before = answeredBefore(store, r.id, n.lane, n.tool_use_id);
      if (before !== undefined) return { i, card, part: { ...base, kind: "already_answered", lane: n.lane, tool_use_id: n.tool_use_id, by: before.by, label: before.label } };
    }
    return { i, card, part: { ...base, kind: "own" } };
  });
  if (plans.every((p) => "part" in p && p.part.kind === "own")) return { kind: "not_mirrored" };
  // Two questions of one card never answer one lane question twice. A run's lanes ask templated text, so once one lane's
  // question has left the inbox, its card question can restate another's: the question that holds the lane's text
  // whole keeps the send, and any other claimant is sent nowhere (ambiguous); with no such question, none is sent.
  const key = (q: LaneQuestion): string => `${q.lane}\u0000${q.tool_use_id}`;
  const whole = (p: Plan & { readonly send: LaneQuestion }): boolean => p.card.question.includes((p.send.question ?? "\u0000").trim());
  const claims = new Map<string, (Plan & { readonly send: LaneQuestion })[]>();
  for (const p of plans) if ("send" in p) claims.set(key(p.send), [...(claims.get(key(p.send)) ?? []), p]);
  for (const [i, p] of plans.entries()) {
    if (!("send" in p)) continue;
    const rivals = claims.get(key(p.send)) ?? [];
    const keeper = rivals.length === 1 ? p : rivals.filter(whole).length === 1 ? rivals.find(whole) : undefined;
    if (keeper !== p) plans[i] = { i: p.i, card: p.card, part: { question: p.i + 1, header: p.card.header, kind: "ambiguous", lanes: [p.send.lane] } };
  }
  const sends = plans.filter((p): p is Plan & { readonly send: LaneQuestion } => "send" in p);
  const at = deps.now();
  const first = sends[0]?.send;
  if (first !== undefined) {
    const claimed = store.transaction(() => {
      if (priorDelivery(store, approvalId)?.id !== x.prior?.id) return false;
      appendEvent(store, LANE_CARD_DELIVERY_EVENT, { sessionId, taskId: null }, { approval_id: approvalId, kind: "claimed", boot: x.boot, split: true, parent_run_id: r.parent_run_id, lane: first.lane, tool_use_id: first.tool_use_id }, at.toISOString());
      return true;
    });
    if (!claimed) return { kind: "already_answered", parent_run_id: r.parent_run_id, lane: first.lane, tool_use_id: first.tool_use_id, by: row.decided_by, label: labels.join(" / ") };
  }
  const client = clientOf(store, approvalId);
  const parts: SplitPart[] = [];
  for (const p of plans) {
    if ("part" in p) {
      parts.push(p.part);
      continue;
    }
    const q = p.send;
    const base = { question: p.i + 1, header: p.card.header, lane: q.lane, tool_use_id: q.tool_use_id };
    // C5 (D85): a typed answer is never sent to a lane, which takes only its own labels.
    if (owner?.other?.[p.card.question] !== undefined) {
      parts.push({ ...base, kind: "failed", message: "a typed answer can't be sent to a lane: Loomwright's lane-answer takes only the question's own options" });
      continue;
    }
    const note = owner?.notes?.[p.card.question];
    const answered = await answerLane(
      store,
      r.checkout,
      { parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, label: labels[p.i] as string, ...(note === undefined || note.trim() === "" || q.tool_use_id === SCOPE_HOLD_ID ? {} : { note }) },
      { ...deps, by: row.decided_by ?? "owner", approvalId, ...(client === undefined ? {} : { client }), ...(closed.answered_by === undefined ? {} : { answeredBy: closed.answered_by }) },
    );
    if (answered.ok) parts.push({ ...base, kind: "delivered", line: answered.line });
    else if (answered.error === "question_not_pending" || answered.error === ANSWER_HELD) {
      const before = answeredBefore(store, r.id, q.lane, q.tool_use_id, { kept: answered.error === ANSWER_HELD, relayed: answered.error === ANSWER_HELD });
      parts.push({ ...base, kind: "already_answered", by: before?.by ?? null, label: before?.label ?? null });
    } else parts.push({ ...base, kind: "failed", message: answered.message.slice(0, 600) });
  }
  const failed = parts.filter((p): p is SplitPart & { readonly kind: "failed" } => p.kind === "failed");
  const notice =
    failed.length === 0
      ? undefined
      : {
          title: `Some answers on card #${approvalId} didn't reach their lanes`,
          body: failed.map((f) => `Question ${f.question} (${f.header}) for lane ${f.lane}: ${f.message.slice(0, 300)}`).join("\n") + "\nAnswer them again on the Loomwright page, Lanes tab, if the lanes still ask.",
        };
  return record(store, approvalId, sessionId, { kind: "split", parent_run_id: r.parent_run_id, parts }, deps.now(), notice);
}

/** D140: what the kernel did with a session's `lane-answer` call that carried a decided card's answer (`sendRelayedCardAnswer`). */
export type RelaySent =
  | { readonly kind: "delivered"; readonly line: string }
  | { readonly kind: "already_answered"; readonly by: string | null; readonly label: string | null }
  | { readonly kind: "failed"; readonly message: string };

/** D140: the relay the kernel sends for a session: the lane question its call names, the labels, and the card it carries. */
export interface CardRelay {
  readonly lane_run: number;
  readonly parent_run_id: string;
  readonly lane: string;
  readonly tool_use_id: string;
  readonly labels: readonly string[];
  readonly approval_id: number;
  readonly decided_by: string;
  readonly answered_by: AnsweredBy | undefined;
  /** The card's questions (0-based) whose answers the call carries. */
  readonly questions: readonly number[];
}

/**
 * D140: send a decided card's answer that a run session tried to relay with its own `lane-answer` (`../sessions/lane-
 * answer-relay.ts` `relayedCardOf`) through the owner's lane path (`answerLane`), as the card's decider: `--via studio`
 * for the owner, `--via studio-manager` and (a scope answer on 18.28.0+) `--answered-by` for the Manager, with the card's
 * note and its `approval_id` on `lane_answered`. Live (run automate-2026-12-17-202218): coordinator 740 relayed the
 * owner's "Save" on card #233 with its own flags, and Studio credited the Manager. The session's call is denied and told
 * the outcome (`relaySentNote`). A refusal other than "no longer pending" notifies the owner. Never throws for
 * Loomwright's sake.
 */
export async function sendRelayedCardAnswer(store: Store, sessionId: number, relay: CardRelay, deps: CardDeliveryDeps): Promise<RelaySent> {
  const r = laneRunById(store, relay.lane_run);
  if (r === undefined || r.settled_at !== null) return { kind: "failed", message: "the run was closed before the answer could be sent" };
  const payload = (() => {
    try {
      return JSON.parse(getApproval(store, relay.approval_id)?.payload_json ?? "null") as unknown;
    } catch {
      return null;
    }
  })();
  const cards = (ownerQuestionsOf(payload) ?? []).filter((_, i) => relay.questions.includes(i));
  const note = relay.tool_use_id === SCOPE_HOLD_ID ? undefined : cardNote(cards, ownerAnswersOf(store, relay.approval_id)?.notes);
  const client = clientOf(store, relay.approval_id);
  const [first] = relay.labels;
  if (first === undefined) return { kind: "failed", message: "the call carries no answer" };
  const answered = await answerLane(
    store,
    r.checkout,
    { parent_run_id: relay.parent_run_id, lane: relay.lane, tool_use_id: relay.tool_use_id, label: first, ...(relay.labels.length > 1 ? { labels: relay.labels } : {}), ...(note === undefined ? {} : { note }) },
    { ...deps, by: relay.decided_by, approvalId: relay.approval_id, ...(client === undefined ? {} : { client }), ...(relay.answered_by === undefined ? {} : { answeredBy: relay.answered_by }) },
  );
  if (answered.ok) return { kind: "delivered", line: answered.line };
  if (answered.error === "question_not_pending" || answered.error === ANSWER_HELD) {
    const before = answeredBefore(store, r.id, relay.lane, relay.tool_use_id, { kept: true, relayed: true });
    return { kind: "already_answered", by: before?.by ?? null, label: before?.label ?? null };
  }
  const message = answered.message.slice(0, 600);
  try {
    recordNotification(
      store,
      {
        source: LANE_CARD_SOURCE,
        title: `The answer on card #${relay.approval_id} didn't reach lane ${relay.lane}`.slice(0, MAX_NOTIFICATION_TITLE),
        body: `Session ${sessionId} relayed the "${relay.labels.join(" / ")}" answer on card #${relay.approval_id} to lane ${relay.lane} of run ${relay.parent_run_id}; Studio sent it itself, and Loomwright refused it: ${message.slice(0, 400)}. Answer it again on the Loomwright page, Lanes tab, if the lane still asks.`.slice(0, MAX_NOTIFICATION_BODY),
        sessionId,
        about: { checkout: r.checkout, run: relay.parent_run_id, lane: relay.lane },
      },
      deps.now(),
    );
  } catch {
    // The session is still told; a lost notice is not a lost answer.
  }
  return { kind: "failed", message };
}

/** D140: what the session whose `lane-answer` call the kernel sent instead is told (its call's deny text). Pure. */
export function relaySentNote(relay: Pick<CardRelay, "lane" | "tool_use_id" | "approval_id" | "decided_by">, sent: RelaySent): string {
  const which = `lane ${relay.lane}'s question ${relay.tool_use_id}`;
  const whose = relay.decided_by === "owner" ? "the owner's" : `${relay.decided_by}'s`;
  const head = `kernel_relay: this lane-answer carries ${whose} answer on card #${relay.approval_id}, so Studio sent it to ${which} itself, as ${whose} choice; your command did not run.`;
  switch (sent.kind) {
    case "delivered":
      return `${head} Loomwright took it (${sent.line}). Don't run lane-answer for it again.`;
    case "already_answered":
      return `${head} The question was already answered${sent.label === null ? "" : ` ("${sent.label}"${sent.by === null ? "" : `, by ${sent.by}`})`}, so nothing was sent. Don't run lane-answer for it.`;
    case "failed":
      return `${head} Loomwright refused it: ${sent.message}. The owner was told. Don't run lane-answer for it.`;
  }
}

/** Linked run `id`, settled or not. */
function laneRunById(store: Store, id: number): LaneRunRow | undefined {
  return store.prepare<[number], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE id = ?").get(id);
}

/** A lane card's question, as an outcome's place. Pure. */
function heldTarget(t: Pick<LaneCardTarget, "parent_run_id" | "lane" | "tool_use_id">): { readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string } {
  return { parent_run_id: t.parent_run_id, lane: t.lane, tool_use_id: t.tool_use_id };
}

/** The change mark (and kernel) of the last pass that found no card to deliver. */
const nothingDue = new WeakMap<Store, string>();

/** Each card's last `lane_card_delivery` record, in one read: a query per card walks every delivery once per card. */
function lastDeliveries(store: Store): ReadonlyMap<number, Record<string, unknown>> {
  const last = new Map<number, Record<string, unknown>>();
  for (const json of store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(LANE_CARD_DELIVERY_EVENT)) {
    const p = JSON.parse(json) as Record<string, unknown>;
    if (typeof p.approval_id === "number") last.set(p.approval_id, p);
  }
  return last;
}

/**
 * S5: deliver every lane question card the owner (or the Manager) approved and the kernel has not settled: no delivery
 * record yet, or a claim another kernel left with no outcome (invariant 2). A claim of this kernel's own is a delivery
 * still running and is skipped. What is due rests on the database alone, so a pass that found nothing is not repeated
 * until a row is written (`Store.changeMark`): this runs every second, over every lane card there ever was. Each goes
 * through `deliverCardAnswer`, so a card is sent at most once. Answers what each came to. Never throws: a card that fails
 * to read is tried on a later pass.
 */
export async function settleLaneCards(store: Store, deps: CardDeliveryDeps): Promise<({ readonly approval_id: number } & CardDelivery)[]> {
  const boot = deps.boot ?? KERNEL_BOOT;
  const out: ({ readonly approval_id: number } & CardDelivery)[] = [];
  let due: number[];
  // Read before the rows: a write during the pass is then a change for the next one.
  const mark = `${boot}:${store.changeMark()}`;
  if (nothingDue.get(store) === mark) return out;
  try {
    const approved = new Set(store.prepare<[], number>("SELECT id FROM approvals WHERE status = 'approved' AND requesting_session IS NULL").pluck().all());
    const deliveries = lastDeliveries(store);
    due = laneCardsOf(store)
      .map((c) => c.approval_id)
      .filter((id) => {
        if (!approved.has(id)) return false;
        const prior = deliveries.get(id);
        return prior === undefined || (prior.kind === "claimed" && prior.boot !== boot);
      });
    if (due.length === 0) nothingDue.set(store, mark);
  } catch {
    return out;
  }
  for (const id of due) {
    try {
      const d = await deliverCardAnswer(store, id, deps);
      if (d.kind !== "not_mirrored") out.push({ approval_id: id, ...d });
    } catch {
      // Tried again on a later pass.
    }
  }
  return out;
}

/** One pass at a time per store. */
const settling = new WeakMap<Store, boolean>();

/** The due-work entry: start `settleLaneCards` off the tick (never awaited), one pass at a time. */
export function laneCardsDue(store: Store, deps: CardDeliveryDeps): void {
  if (settling.get(store) === true) return;
  settling.set(store, true);
  void settleLaneCards(store, deps)
    .catch(() => [])
    .finally(() => settling.set(store, false));
}

/**
 * At a kernel start: finish every card delivery a stopped kernel claimed and never recorded an outcome for (invariant 2),
 * each through `deliverCardAnswer`. Returns what each came to. Never throws: a card that fails to read is left for the
 * next start.
 */
export async function recoverCardDeliveries(store: Store, deps: CardDeliveryDeps): Promise<({ readonly approval_id: number } & CardDelivery)[]> {
  const boot = deps.boot ?? KERNEL_BOOT;
  let ids: number[];
  try {
    ids = store
      .prepare<[string, string], string>(
        `SELECT e.payload_json FROM events e WHERE e.kind = ? AND e.id = (SELECT MAX(x.id) FROM events x WHERE x.kind = ?
           AND json_extract(x.payload_json, '$.approval_id') = json_extract(e.payload_json, '$.approval_id')) ORDER BY e.id`,
      )
      .pluck()
      .all(LANE_CARD_DELIVERY_EVENT, LANE_CARD_DELIVERY_EVENT)
      .map((p) => JSON.parse(p) as { approval_id?: unknown; kind?: unknown; boot?: unknown })
      .filter((p) => p.kind === "claimed" && p.boot !== boot && typeof p.approval_id === "number")
      .map((p) => p.approval_id as number);
  } catch {
    return [];
  }
  const out: ({ readonly approval_id: number } & CardDelivery)[] = [];
  for (const id of ids) {
    try {
      out.push({ approval_id: id, ...(await deliverCardAnswer(store, id, deps)) });
    } catch {
      // Left for the next start.
    }
  }
  return out;
}

/**
 * What the waiting coordinator is told with the answer (added to its annotation), so it doesn't try `lane-answer`
 * itself. `undefined` when the card mirrors no lane question. Pure.
 */
export function cardDeliveryNote(d: CardDelivery): string | undefined {
  switch (d.kind) {
    case "not_mirrored":
      return undefined;
    case "delivered":
      return `Studio delivered this answer to lane ${d.lane}'s question ${d.tool_use_id} itself, through Loomwright's lane-answer (${d.line}). Don't run lane-answer for it.`;
    case "already_answered":
      return `Lane ${d.lane}'s question ${d.tool_use_id} was already answered${d.label === null ? "" : ` ("${d.label}"${d.by === null ? "" : `, by ${d.by}`})`}, so Studio sent this answer nowhere. Don't run lane-answer for it.`;
    case "ambiguous":
      return `Lanes ${d.lanes.join(", ")} ask this same question, so Studio sent this answer to none and asked the owner to answer each lane in the Lanes tab. Don't run lane-answer for it.`;
    case "failed":
      return `Studio tried to deliver this answer to lane ${d.lane} and Loomwright refused it: ${d.message}. The owner was told. Don't run lane-answer for it.`;
    case "unreadable":
      return `Studio couldn't read the lane inbox to deliver this answer (${d.message}). The owner was told.`;
    case "interrupted":
      return `Studio's delivery of this answer to lane ${d.lane}'s question ${d.tool_use_id} was cut off: ${d.message}. Don't run lane-answer for it.`;
    case "split":
      return [
        "Studio sent this card's answers to their lanes itself, question by question:",
        ...d.parts.map((p) => {
          const head = `question ${p.question} (${p.header}):`;
          switch (p.kind) {
            case "delivered":
              return `${head} delivered to lane ${p.lane}'s question ${p.tool_use_id} (${p.line}). Don't run lane-answer for it.`;
            case "already_answered":
              return `${head} lane ${p.lane}'s question ${p.tool_use_id} was already answered${p.label === null ? "" : ` ("${p.label}"${p.by === null ? "" : `, by ${p.by}`})`}, so nothing was sent. Don't run lane-answer for it.`;
            case "failed":
              return `${head} Loomwright refused it for lane ${p.lane}: ${p.message}. The owner was told. Don't run lane-answer for it.`;
            case "ambiguous":
              return `${head} lanes ${p.lanes.join(", ")} ask it, so it was sent to none. Don't run lane-answer for it.`;
            case "own":
              return `${head} no lane asks it: it is your own question, so act on the answer yourself.`;
          }
        }),
      ].join("\n");
  }
}
