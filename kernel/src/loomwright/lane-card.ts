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
// each with the header, the option labels and the question text (the whole text, or quoted in it) of the card question
// in the same place. S10: a lane question with several parts is answered as one `lane-answer`, every part at once. A
// scope hold is never one: its re-gate is the coordinator's own `lane-scope-decide`, which needs no stdin (D63). Anything
// else is no mirror, and nothing is sent.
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
import { getApproval, ownerAnswersOf } from "../approvals/store.js";
import { appendEvent } from "../loop/internal.js";
import { MAX_NOTIFICATION_BODY, MAX_NOTIFICATION_TITLE, recordNotification } from "../notifications/record.js";
import { resolvedPath } from "../protected-paths.js";
import { ownerQuestionsOf } from "../sessions/owner-question.js";
import type { OwnerQuestion } from "../sessions/owner-question.js";
import type { Store } from "../store/store.js";
import { LANE_QUESTION_NOTIFIED_EVENT, answerLane, laneCardTargetOf, laneCardsOf } from "./lane-view.js";
import type { LaneAnswerDeps, LaneCardTarget } from "./lane-view.js";

export { laneCardsOf };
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
  | { readonly kind: "interrupted"; readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string; readonly message: string };

/** The deps of a delivery: the lane path's, without who answered (read from the approval itself). */
export type CardDeliveryDeps = Omit<LaneAnswerDeps, "by" | "client" | "approvalId"> & {
  /** The kernel's name on its claims; `KERNEL_BOOT` by default (tests name two kernels). */
  readonly boot?: string;
};

/** A claim's place: the question it went to. */
type Claim = { readonly id: number; readonly boot: string | null; readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string };

/** Whether two label lists hold the same labels. Pure. */
function sameLabels(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((v, i) => v === y[i]);
}

/**
 * The candidates among `qs` that `card` mirrors: the same header, the same option labels, and the lane's question text,
 * either as the whole card text or quoted in it (a coordinator may say which lane asks). Header and labels alone are not
 * enough: the coordinator may ask the same gate about its own work. An exact text wins over a quoted one. Pure.
 */
export function mirroredOf<T extends { readonly header: string | null; readonly question: string | null; readonly options: readonly string[] }>(card: OwnerQuestion, qs: readonly T[]): T[] {
  const labels = card.options.map((o) => o.label);
  const same = qs.filter((q) => q.header === card.header && sameLabels(q.options, labels) && q.question !== null && q.question.trim() !== "");
  const exact = same.filter((q) => q.question === card.question);
  if (exact.length > 0) return exact;
  return same.filter((q) => card.question.includes((q.question as string).trim()));
}

/** A question's parts: its own `parts`, or itself as its one part (a record from before S10). Pure. */
function partsOf(q: { readonly header: string | null; readonly question: string | null; readonly options: readonly string[]; readonly parts?: readonly { readonly header: string | null; readonly question: string | null; readonly options: readonly string[] }[] }) {
  return q.parts ?? [q];
}

/**
 * S10: the candidates among `qs` that a card with questions `cards` mirrors. One question: `mirroredOf`, among one-part
 * questions only (a card asking one part of a several-part question can't answer it). Several: a question with as many
 * parts, each part mirrored by the card question in the same place. Pure.
 */
export function mirroredPartsOf<T extends Parameters<typeof partsOf>[0]>(cards: readonly OwnerQuestion[], qs: readonly T[]): T[] {
  const [first] = cards;
  if (first === undefined) return [];
  if (cards.length === 1) return mirroredOf(first, qs.filter((q) => partsOf(q).length === 1));
  return qs.filter((q) => {
    const parts = partsOf(q);
    return parts.length === cards.length && cards.every((c, i) => mirroredOf(c, [parts[i] as (typeof parts)[number]]).length === 1);
  });
}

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

/** The last accepted answer to lane question `toolUseId` of `lane` in linked run `r`, from `lane_answered`. */
function answeredBefore(store: Store, r: LaneRunRow, lane: string, toolUseId: string): { readonly by: string | null; readonly label: string | null } | undefined {
  const p = store
    .prepare<[number, string, string], string>(
      `SELECT payload_json FROM events WHERE kind = 'lane_answered' AND json_extract(payload_json, '$.lane_run') = ?
         AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ?
         AND json_extract(payload_json, '$.ok') = 1 ORDER BY id DESC LIMIT 1`,
    )
    .pluck()
    .get(r.id, lane, toolUseId);
  if (p === undefined) return undefined;
  const e = JSON.parse(p) as { by?: unknown; label?: unknown };
  return { by: typeof e.by === "string" ? e.by : null, label: typeof e.label === "string" ? e.label : null };
}

/** The questions of linked run `r` the kernel notified (`lane_question_notified`), as data. */
type NotifiedPart = { readonly header: string | null; readonly question: string | null; readonly options: readonly string[] };
function notifiedQuestions(store: Store, r: LaneRunRow): (NotifiedPart & { readonly lane: string; readonly tool_use_id: string; readonly parts?: readonly NotifiedPart[] })[] {
  const rows = store
    .prepare<[string, number], string>(`SELECT payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id`)
    .pluck()
    .all(LANE_QUESTION_NOTIFIED_EVENT, r.id);
  const out: (NotifiedPart & { lane: string; tool_use_id: string; parts?: NotifiedPart[] })[] = [];
  const partOf = (e: Record<string, unknown>): NotifiedPart => ({
    header: typeof e.header === "string" ? e.header : null,
    question: typeof e.question === "string" ? e.question : null,
    options: Array.isArray(e.options) ? e.options.filter((o): o is string => typeof o === "string") : [],
  });
  for (const p of rows) {
    const e = JSON.parse(p) as Record<string, unknown>;
    if (typeof e.lane !== "string" || typeof e.tool_use_id !== "string" || e.tool_use_id.startsWith(SCOPE_HOLD_ID)) continue;
    // S10: a several-part question's notified record carries every part.
    const parts = Array.isArray(e.parts) ? e.parts.filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null).map(partOf) : undefined;
    out.push({ lane: e.lane, tool_use_id: e.tool_use_id, ...partOf(e), ...(parts === undefined ? {} : { parts }) });
  }
  return out;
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
      recordNotification(store, { source: LANE_CARD_SOURCE, title: notice.title.slice(0, MAX_NOTIFICATION_TITLE), body: notice.body.slice(0, MAX_NOTIFICATION_BODY), sessionId }, at);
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
  // S10: every question of the card is one part of the lane's question, in order, each answered with one label.
  const cards = ownerQuestionsOf(payload) ?? [];
  const card = cards[0];
  if (card === undefined || cards.some((c) => c.multiSelect)) return { kind: "not_mirrored" };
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
    const asked = inbox.questions.filter((x) => x.tool_use_id !== SCOPE_HOLD_ID);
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
    const before = answeredBefore(store, r, stale.lane, stale.tool_use_id);
    if (before !== undefined) return record(store, approvalId, sessionId, { ...staleOf(stale), kind: "already_answered", by: before.by, label: before.label }, at);
    return record(store, approvalId, sessionId, {
      ...staleOf(stale),
      kind: "interrupted",
      message: "Studio was stopped while it sent this answer, and Loomwright no longer lists the question as pending, so it took this answer or another one",
    }, at);
  }

  if (pending.length === 0 && held !== undefined) {
    const r = runs[0] as LaneRunRow;
    const before = answeredBefore(store, r, held.lane, held.tool_use_id);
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

  if (pending.length === 0) {
    // Answered already (the Lanes tab or the Manager's lane path)? The notified record ties the card to the question.
    for (const r of runs) {
      for (const q of mirroredPartsOf(cards, notifiedQuestions(store, r))) {
        const before = answeredBefore(store, r, q.lane, q.tool_use_id);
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
    { parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, label: answerLabels[0] as string, ...(answerLabels.length > 1 ? { labels: answerLabels } : {}), ...(note === undefined ? {} : { note }) },
    { ...deps, by: row.decided_by ?? "owner", approvalId, ...(client === undefined ? {} : { client }) },
  );
  const done = deps.now();
  if (answered.ok) return record(store, approvalId, sessionId, { kind: "delivered", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, line: answered.line }, done);
  if (answered.error === "question_not_pending") {
    const before = answeredBefore(store, r, q.lane, q.tool_use_id);
    return record(store, approvalId, sessionId, { kind: "already_answered", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, by: before?.by ?? null, label: before?.label ?? null }, done);
  }
  return record(store, approvalId, sessionId, { kind: "failed", parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, message: answered.message.slice(0, 600) }, done, {
    title: `Your answer didn't reach lane ${q.lane}`,
    body: `Studio sent your "${label}" answer on the "${card.header}" card to lane ${q.lane} of run ${r.parent_run_id}, and Loomwright refused it: ${answered.message.slice(0, 400)}. Answer it again on the Loomwright page, Lanes tab, if the lane still asks.`,
  });
}

/** Linked run `id`, settled or not. */
function laneRunById(store: Store, id: number): LaneRunRow | undefined {
  return store.prepare<[number], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE id = ?").get(id);
}

/** A lane card's question, as an outcome's place. Pure. */
function heldTarget(t: LaneCardTarget): { readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string } {
  return { parent_run_id: t.parent_run_id, lane: t.lane, tool_use_id: t.tool_use_id };
}

/**
 * S5: deliver every lane question card the owner (or the Manager) approved and the kernel has not settled: no delivery
 * record yet, or a claim another kernel left with no outcome (invariant 2). A claim of this kernel's own is a delivery
 * still running and is skipped. Each goes through `deliverCardAnswer`, so a card is sent at most once. Answers what each
 * came to. Never throws: a card that fails to read is tried on a later pass.
 */
export async function settleLaneCards(store: Store, deps: CardDeliveryDeps): Promise<({ readonly approval_id: number } & CardDelivery)[]> {
  const boot = deps.boot ?? KERNEL_BOOT;
  const out: ({ readonly approval_id: number } & CardDelivery)[] = [];
  let due: number[];
  try {
    const approved = new Set(store.prepare<[], number>("SELECT id FROM approvals WHERE status = 'approved' AND requesting_session IS NULL").pluck().all());
    due = laneCardsOf(store)
      .map((c) => c.approval_id)
      .filter((id) => {
        if (!approved.has(id)) return false;
        const prior = priorDelivery(store, id);
        return prior === undefined || (prior.payload.kind === "claimed" && prior.payload.boot !== boot);
      });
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
  }
}
