// The timed hold behind "Help me decide" (D206, amends D90 and D100).
//
// While the owner is being helped with a question card, LW Manager must not answer it, and the card must not stay held by
// accident either. So pressing the button places a hold of its own beside the owner's "Leave for me" (`./hold.ts`):
//
// - **Placed with the check**, in the same transaction as its row (`../loomwright/card-check.ts`), and taken back with
//   it when the check is refused. `cardHold` and `laneQuestionHold` honour it, so every automatic answer path refuses
//   the card (`owner_help`) exactly as it refuses a held one.
// - **It always has an end** (`until_at`), written when it is placed: the check's limit plus the owner's minutes. When
//   the check ends, the end moves to that moment plus those minutes. A hold already past its end is never revived.
// - **What ends it:** the card is decided (the row then holds nothing and is cleared); its end passes
//   (`endDueHelpHolds`, once a loop tick, before the Manager's wakes: one look at a table that is empty unless the owner
//   asked for help); "Let LW Manager answer now"; or "Keep it for me", which turns it into the owner's hold.
// - **Then the card is what it was.** If the Manager could answer it before (`manager_waits`) and its wake was spent
//   meanwhile, that is recorded as a D100 block, so the sweep offers the card again, once. A card the Manager had
//   already left to the owner is offered to nobody. Only a hold that ran out tells the owner, once.
//
// The times are the kernel's clock (invariant 2); no session can place, move or end one.
import { baseWakeRef, recordBlock, standingBlock } from "../automate/question-blocks.js";
import type { BlockTarget } from "../automate/question-blocks.js";
import type { DueWorkFn } from "../features/contribution.js";
import { laneCardTargetOf } from "../loomwright/lane-view.js";
import { SCOPE_HOLD_ID } from "../loomwright/lanes.js";
import { appendEvent } from "../loop/internal.js";
import { recordNotification } from "../notifications/record.js";
import type { Store } from "../store/store.js";

/** The refusal code an automatic answer to a card the owner is being helped with gets. A D100 block: it clears. */
export const OWNER_HELP = "owner_help";
/** The hold ended, and why. Its start and new end go out with the check's own events (`../loomwright/card-check.ts`). */
export const HELP_HOLD_ENDED_EVENT = "approval_help_hold_ended";

/** How long the hold lasts after the help arrives, unless the owner sets another number for the project. */
export const DEFAULT_HELP_HOLD_MINUTES = 15;
export const MIN_HELP_HOLD_MINUTES = 5;
export const MAX_HELP_HOLD_MINUTES = 240;

const NOTIFICATION_SOURCE = "kernel:help-hold";

export interface HelpHold {
  readonly approval_id: number;
  readonly placed_at: string;
  readonly until_at: string;
  readonly minutes: number;
  readonly manager: string;
  /** Whether the Manager could still answer the card when the hold was placed. */
  readonly manager_waits: boolean;
}

interface Row extends Omit<HelpHold, "manager_waits"> {
  readonly manager_waits: number;
}

const holdOf = (r: Row): HelpHold => ({ ...r, manager_waits: r.manager_waits === 1 });

/** The help hold on pending card `approvalId`, or `undefined`. A decided card has none. */
export function helpHoldOf(store: Store, approvalId: number): HelpHold | undefined {
  const row = store
    .prepare<[number], Row>("SELECT h.* FROM card_help_holds h JOIN approvals a ON a.id = h.approval_id WHERE h.approval_id = ? AND a.status = 'pending'")
    .get(approvalId);
  return row === undefined ? undefined : holdOf(row);
}

/** The words an automatic answer to a helped card is refused with. */
export function helpHoldText(approvalId: number): string {
  return `the owner asked for help deciding card ${approvalId} and is reading it now: no automatic answer until that ends. If it ends without the owner's answer, the card is offered to you again`;
}

/** The project's minutes: the owner's, or the default. */
export function helpHoldMinutes(store: Store, workspaceId: number): number {
  return store.prepare<[number], number | null>("SELECT help_hold_minutes FROM saved_workspaces WHERE id = ?").pluck().get(workspaceId) ?? DEFAULT_HELP_HOLD_MINUTES;
}

/** The owner's minutes for a project, `{minutes}`. Refused, writing nothing, unless a whole number in range. */
export function setHelpHoldMinutes(store: Store, workspaceId: number, body: unknown, now: Date): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  const minutes = typeof body === "object" && body !== null && !Array.isArray(body) && Object.keys(body).length === 1 ? (body as { minutes?: unknown }).minutes : undefined;
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < MIN_HELP_HOLD_MINUTES || minutes > MAX_HELP_HOLD_MINUTES) {
    return { ok: false, message: `the body is {"minutes": <a whole number from ${MIN_HELP_HOLD_MINUTES} to ${MAX_HELP_HOLD_MINUTES}>}` };
  }
  store.transaction(() => {
    store.prepare("UPDATE saved_workspaces SET help_hold_minutes = ? WHERE id = ?").run(minutes, workspaceId);
    appendEvent(store, "help_hold_minutes_set", { sessionId: null, taskId: null }, { workspace_id: workspaceId, minutes }, now.toISOString());
  });
  return { ok: true };
}

const later = (now: Date, minutes: number, extraMs = 0): string => new Date(now.getTime() + minutes * 60_000 + extraMs).toISOString();

/**
 * Hold card `approvalId` while a check of up to `checkMs` runs and for the project's minutes after. A card already
 * helped keeps what is known about its Manager (its wake may be spent by now) and gets the new end. Call it inside the
 * transaction that writes the check's row. Answers the hold it replaced, for `undoHelpHold`.
 */
export function placeHelpHold(store: Store, input: { readonly approvalId: number; readonly workspaceId: number; readonly manager: string; readonly managerWaits: boolean; readonly checkMs: number }, now: Date): HelpHold | undefined {
  const before = helpHoldOf(store, input.approvalId);
  const minutes = helpHoldMinutes(store, input.workspaceId);
  const hold: HelpHold = {
    approval_id: input.approvalId,
    placed_at: before?.placed_at ?? now.toISOString(),
    until_at: later(now, minutes, input.checkMs),
    minutes,
    manager: input.manager,
    manager_waits: before?.manager_waits ?? input.managerWaits,
  };
  write(store, hold);
  return before;
}

function write(store: Store, h: HelpHold): void {
  store
    .prepare("INSERT OR REPLACE INTO card_help_holds (approval_id, placed_at, until_at, minutes, manager, manager_waits) VALUES (?, ?, ?, ?, ?, ?)")
    .run(h.approval_id, h.placed_at, h.until_at, h.minutes, h.manager, h.manager_waits ? 1 : 0);
}

/**
 * The check the hold was placed for was refused: put back what was there before (`placeHelpHold`'s answer). An answer of
 * the Manager's that met the hold in that moment is offered again, as when any help hold ends.
 */
export function undoHelpHold(store: Store, approvalId: number, before: HelpHold | undefined, now: Date): void {
  if (before !== undefined) return write(store, before);
  const h = helpHoldOf(store, approvalId);
  store.prepare("DELETE FROM card_help_holds WHERE approval_id = ?").run(approvalId);
  if (h?.manager_waits === true) reofferIfSpent(store, approvalId, now);
}

/** The check ended (with help, or without): the hold now runs for its minutes from here. Never revives one past its end. */
export function helpArrived(store: Store, approvalId: number, now: Date): void {
  const h = helpHoldOf(store, approvalId);
  if (h === undefined || h.until_at <= now.toISOString()) return;
  write(store, { ...h, until_at: later(now, h.minutes) });
}

/** Why a help hold ended. */
export type HelpHoldEnd = "time_up" | "let_manager_answer" | "kept_for_owner";

/**
 * End card `approvalId`'s help hold. Unless the owner keeps the card, the Manager gets back what it had: a wake that was
 * spent while the hold stood is recorded as a block, which the sweep turns into one more offer (D100). Answers whether
 * there was a hold to end.
 */
export function endHelpHold(store: Store, approvalId: number, why: HelpHoldEnd, now: Date): boolean {
  return store.transaction(() => {
    const h = helpHoldOf(store, approvalId);
    if (h === undefined) return false;
    store.prepare("DELETE FROM card_help_holds WHERE approval_id = ?").run(approvalId);
    if (why !== "kept_for_owner" && h.manager_waits) reofferIfSpent(store, approvalId, now);
    appendEvent(store, HELP_HOLD_ENDED_EVENT, { sessionId: null, taskId: null }, { id: approvalId, why, manager_waits: h.manager_waits }, now.toISOString());
    return true;
  });
}

/** Every hold past its end, ended; and the rows of decided cards, cleared. Answers the cards given back. */
export function endDueHelpHolds(store: Store, now: Date): number[] {
  if (store.prepare<[], number>("SELECT 1 FROM card_help_holds LIMIT 1").pluck().get() === undefined) return [];
  store.prepare("DELETE FROM card_help_holds WHERE approval_id NOT IN (SELECT id FROM approvals WHERE status = 'pending')").run();
  const due = store.prepare<[string], Row>("SELECT * FROM card_help_holds WHERE until_at <= ? ORDER BY approval_id").all(now.toISOString()).map(holdOf);
  return due
    .filter((h) =>
      store.transaction(() => {
        if (!endHelpHold(store, h.approval_id, "time_up", now)) return false;
        // The kernel can only say "may": the owner's settings are read again when the card is offered.
        const next = h.manager_waits ? "LW Manager may answer it again." : "It is still yours to answer.";
        recordNotification(store, { source: NOTIFICATION_SOURCE, title: `Card ${h.approval_id} is still waiting`, body: `The time to read the help on question card ${h.approval_id} is over and it has no answer yet. ${next}`, about: { card: h.approval_id } }, now);
        return true;
      }),
    )
    .map((h) => h.approval_id);
}

/** The loop's pass over help holds. Before the Manager's wakes, so the same tick offers a freed card again. */
export const helpHoldsDueWork: DueWorkFn = (ctx) => void endDueHelpHolds(ctx.store, ctx.now());

// ---- The Manager's wake for a card ---------------------------------------------------------------------------------

interface AnswerWake {
  readonly target: BlockTarget;
  /** Not delivered yet: it still finds the card as it is then. */
  readonly queued: boolean;
  /** Queued, or the session it started is still running. */
  readonly open: boolean;
}

/**
 * The Manager's latest answer wake for card `approvalId` (`lw-manager-question:<card>`, or its lane's
 * `lw-manager-lane:<run>:<lane>:<key>`, a re-offer included), or `undefined` when none was ever queued.
 */
function answerWakeOf(store: Store, approvalId: number): AnswerWake | undefined {
  const raw = store.prepare<[number], string>("SELECT payload_json FROM approvals WHERE id = ?").pluck().get(approvalId);
  const lane = raw === undefined ? undefined : laneCardTargetOf(JSON.parse(raw) as unknown);
  const base = lane === undefined ? `lw-manager-question:${approvalId}` : `lw-manager-lane:${lane.lane_run}:${lane.lane}:${lane.tool_use_id}`;
  // A scope hold's id repeats, so its wakes carry the hold's own key (`scope_hold@<key>`): the latest is this card's.
  const keyed = lane?.tool_use_id === SCOPE_HOLD_ID ? `${base}@` : `${base}#reoffer:`;
  const row = store
    .prepare<[string, number, string], { source_ref: string; status: string; message: string | null }>(
      `SELECT q.source_ref, q.status, (SELECT m.status FROM brain_messages m WHERE m.queue_id = q.id ORDER BY m.id DESC LIMIT 1) AS message
         FROM event_queue q WHERE q.source_ref = ? OR substr(q.source_ref, 1, ?) = ? ORDER BY q.id DESC LIMIT 1`,
    )
    .get(base, keyed.length, keyed);
  if (row === undefined) return undefined;
  const ref = baseWakeRef(row.source_ref);
  const target: BlockTarget = lane === undefined ? { card: approvalId } : { lane_run: lane.lane_run, lane: lane.lane, key: ref.slice(`lw-manager-lane:${lane.lane_run}:${lane.lane}:`.length) };
  const queued = row.status === "pending" || row.message === "queued" || row.message === "parked";
  return { target, queued, open: queued || row.message === "running" };
}

/**
 * Whether the Manager may still answer card `approvalId`, from its wake alone: `undefined` when none was queued yet;
 * else its latest wake is open and no block stands against the question (D100: a kind the owner didn't allow, ...).
 */
export function managerStillAsked(store: Store, approvalId: number): boolean | undefined {
  const wake = answerWakeOf(store, approvalId);
  return wake === undefined ? undefined : wake.open && standingBlock(store, wake.target) === undefined;
}

function reofferIfSpent(store: Store, approvalId: number, now: Date): void {
  const wake = answerWakeOf(store, approvalId);
  // Never woken: the sweep offers it as new. Still queued: it is delivered to a card that is free again.
  if (wake === undefined || wake.queued) return;
  recordBlock(store, wake.target, OWNER_HELP, helpHoldText(approvalId), now);
}
