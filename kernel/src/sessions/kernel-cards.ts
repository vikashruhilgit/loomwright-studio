// D103: a run's kernel-held cards withdraw themselves once their premise is gone.
//
// Live case, run automate-2026-12-09-005520, 2026-12-16 (owner's store, read only). At 03:15:13Z the owner approved
// run-login card #202 (D102, event 126699); the kernel queued a wake of the run's coordinator (event 126701), and
// coordinator 653 re-armed `lane-wait`. Two of the run's kernel cards stayed pending, both moot:
// - #200 (D87 lane watchdog, asked 02:41:51Z): "L20 … has waited 20 min … with no card and no wake coming". A wake came.
//   D87 withdrew its card only when the lane's wait ended, and L20 stayed `held_for_load`.
// - #201 (D98/D101 step loop, asked 02:41:52Z): a `no_progress` chain of lane-wait ends. The owner's yes on a kernel
//   card of the run is progress for D98, but its list named only the watchdog, stall and step-loop cards' wakes, not
//   D102's `run_login_card`.
// The owner asked why they had to answer them at all. So:
// - `ownerDecisionProgress`: the owner's yes on ANY kernel-held card of the run (`KERNEL_CARD_SOURCES`) is progress
//   for D98's chains (`../sessions/step-loop.ts` `progressBetween`), as is the wake a yes on one queued
//   (`KERNEL_CARD_WAKE_BYS`). D109: the owner's no (Leave it) on any of them is not: it queues nothing (D98), so it
//   moves no lane, PR or run. Live 2026-12-16 07:05:28Z: the owner's no on watchdog card #204 (event 127328) read as
//   progress, broke the D108 hold of step-loop card #203 (which the owner had also said no to), and a D81 re-arm woke
//   coordinator 659 for a paid no-op (127330, 127332).
// - `recheckKernelCards`: one pass over every pending kernel-held card of a linked run, each checked against ITS OWN
//   premise, from the kernel's ledger only (never a session's words):
//     lane-watchdog (D87): "no wake coming": gone once a coordinator wake of the run is queued, or a run session of the
//       run starts, after the card was asked (`wakeSince`);
//     run-stall (D91): "nothing starting or running for it": gone the same way;
//     run-step-loop (D98/D101): "the chain stands": gone once it is broken (`stepLoopBroken`, D98's own rule);
//     any of them: gone once the run is closed.
//   A run-login card (D102) is not re-checked here: its premise is "the run login is broken", which no wake disproves,
//   and its own settle (`./run-login.ts`) already withdraws it each pass once a run session on the login completes.
// Each withdrawal is the kernel's deny with `withdrawn_question` naming why (`approval_decided`), plus the card's own
// settled event with outcome and `why`: the audit D98's withdrawals already had (`withdrawKernelCard`). Only cards the
// kernel itself raised are touched (null requesting session, one of the sources above): an owner question Loomwright
// raised (a lane question, a coordinator's card, the Manager's escalation) is never withdrawn here. Called each step
// check pass and each coordinator-wake pass (`./run-steps.ts`, `../loomwright/coordinator-wake.ts`), after the settles
// that queue a card's wake, so the pass that queues a wake withdraws the cards it makes moot. Lifecycle stays the
// kernel's (invariant 2).

import { LANE_WATCHDOG_CARD_SOURCE, RUN_LOGIN_CARD_SOURCE, RUN_STALL_CARD_SOURCE, STEP_LOOP_CARD_SOURCE } from "../approvals/store.js";
import { latestRunSessionOf } from "../automate/run-sessions.js";
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { openLaneRuns } from "../loomwright/lane-watch.js";
import type { LaneRunRow } from "../loomwright/lane-watch.js";

/** The sources of the cards the kernel raises about a run: the owner's yes on any of them is progress for D98 (D109: never a no). */
export const KERNEL_CARD_SOURCES: readonly string[] = Object.freeze([LANE_WATCHDOG_CARD_SOURCE, RUN_STALL_CARD_SOURCE, STEP_LOOP_CARD_SOURCE, RUN_LOGIN_CARD_SOURCE]);
/**
 * The `by` of the coordinator wake a yes on each kernel card queues (`lane-watchdog.ts`, `run-stall.ts`, `step-loop.ts`,
 * `run-login.ts`; pinned by the D103 tests). A run-login card's retry may wake runs its payload doesn't name.
 */
export const KERNEL_CARD_WAKE_BYS: readonly string[] = Object.freeze(["watchdog_card", "run_stall_card", "step_loop_card", "run_login_card"]);
/** The settled event of each source re-checked here (each module's own `*_SETTLED_EVENT`; pinned by the tests). */
const SETTLED_EVENT: Readonly<Record<string, string>> = Object.freeze({
  [LANE_WATCHDOG_CARD_SOURCE]: "lane_watchdog_settled",
  [RUN_STALL_CARD_SOURCE]: "run_stall_settled",
  [STEP_LOOP_CARD_SOURCE]: "run_step_loop_settled",
});
/** The sources `recheckKernelCards` re-checks. */
export const RECHECKED_SOURCES: readonly string[] = Object.freeze(Object.keys(SETTLED_EVENT));
/** A watchdog or stall card's outcome when a wake came after it: it may be asked again later (the wake may not move the lane). */
export const WAKE_CAME_OUTCOME = "wake_came";

/**
 * Whether `approval_decided` payload `p` (event `eventId`) is the owner's yes on a kernel-held card of linked run `run`,
 * as a short reason, or `undefined`. A kernel withdrawal (`by: "kernel"`) is not the owner's. The owner's no on any of
 * them (every held card's Leave it is a `deny`, D107) is not progress either (D109): it queues nothing, and counting it
 * would break the very hold or chain the owner left standing. Only a yes (`once`, or `always` were one ever written)
 * counts: it is what queues the card's work. Reads only.
 */
export function ownerDecisionProgress(store: Store, run: Pick<LaneRunRow, "id" | "parent_run_id">, eventId: number, p: Record<string, unknown>): string | undefined {
  if (typeof p.id !== "number" || p.by === "kernel" || typeof p.by !== "string") return undefined;
  // D109: only a yes queues work; a no (deny) on any kernel card leaves the run as it is.
  if (p.decision !== "once" && p.decision !== "always") return undefined;
  const row = store.prepare<[number], { payload_json: string; requesting_session: number | null }>("SELECT payload_json, requesting_session FROM approvals WHERE id = ?").get(p.id);
  if (row === undefined || row.requesting_session !== null) return undefined;
  let card: Record<string, unknown>;
  try {
    card = JSON.parse(row.payload_json) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (typeof card.source !== "string" || !KERNEL_CARD_SOURCES.includes(card.source)) return undefined;
  if (card.lane_run !== run.id && card.parent_run_id !== run.parent_run_id && card.run_id !== run.parent_run_id) return undefined;
  return `owner_decision: event ${eventId} (#${p.id} ${card.source}, ${String(p.decision)})`;
}

/**
 * Withdraw pending kernel card `card`: the kernel's deny, `approval_decided` with `withdrawn_question`, and the card's
 * own settled event (`settled`) with `outcome` and `why`. Answers whether it was still pending. Call inside a transaction.
 */
export function withdrawKernelCard(store: Store, card: { readonly id: number; readonly action: string; readonly lane_run: unknown }, settled: string, question: string, outcome: string, why: string, at: string): boolean {
  if (store.prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = 'kernel', decided_at = ? WHERE id = ? AND status = 'pending'").run(at, card.id).changes !== 1) return false;
  appendEvent(store, "approval_decided", { sessionId: null, taskId: null }, { id: card.id, decision: "deny", by: "kernel", action: card.action, withdrawn_question: question }, at);
  appendEvent(store, settled, { sessionId: null, taskId: null }, { approval_id: card.id, lane_run: card.lane_run, outcome, why, decided_by: "kernel" }, at);
  return true;
}

/** The `approval_requested` event id of card `id`, or `undefined`. */
export function askedEventOf(store: Store, id: number): number | undefined {
  return store.prepare<[number], number>("SELECT id FROM events WHERE kind = 'approval_requested' AND json_extract(payload_json, '$.id') = ? ORDER BY id LIMIT 1").pluck().get(id);
}

/**
 * The first sign since event `asked` (at `askedAt`) that something is acting on linked run `run`: a coordinator wake of
 * it queued (any `coordinator_wake`, joined or not), or a run session of it started. Reads only.
 */
export function wakeSince(store: Store, run: LaneRunRow, asked: number, askedAt: string): string | undefined {
  const wake = store
    .prepare<[number, number], { id: number; by: string | null }>(
      "SELECT id, json_extract(payload_json, '$.by') AS by FROM events WHERE kind = 'coordinator_wake' AND id > ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id LIMIT 1",
    )
    .get(asked, run.id);
  if (wake !== undefined) return `coordinator_wake: event ${wake.id}${wake.by === null ? "" : ` (${wake.by})`}`;
  const latest = latestRunSessionOf(store, run.checkout, run.parent_run_id);
  if (latest !== undefined) {
    const started = store.prepare<[number], string | null>("SELECT started_at FROM sessions WHERE id = ?").pluck().get(latest);
    if (typeof started === "string" && started > askedAt) return `run_session_started: session ${latest}`;
  }
  return undefined;
}

/** One withdrawal by `recheckKernelCards`. */
export interface CardRecheck {
  readonly approval_id: number;
  readonly source: string;
  readonly outcome: string;
  readonly why: string;
}

/** A pending step-loop card's own rule (D98/D101): `undefined` while its chain stands. Injected to keep the import graph flat. */
export type StepLoopBroken = (store: Store, run: LaneRunRow, approvalId: number, payload: Record<string, unknown>) => string | undefined;

/**
 * Re-check every pending kernel-held card of a linked run against its own premise, and withdraw each one that no longer
 * holds (see the module comment). Answers the withdrawals. Each card in its own transaction.
 */
export function recheckKernelCards(store: Store, now: Date, stepLoopBroken: StepLoopBroken): CardRecheck[] {
  const rows = store
    .prepare<string[], { id: number; action: string; requested_at: string; payload_json: string }>(
      `SELECT id, action, requested_at, payload_json FROM approvals WHERE status = 'pending' AND requesting_session IS NULL AND json_valid(payload_json)
         AND json_extract(payload_json, '$.source') IN (${RECHECKED_SOURCES.map(() => "?").join(", ")}) ORDER BY id`,
    )
    .all(...RECHECKED_SOURCES);
  const out: CardRecheck[] = [];
  if (rows.length === 0) return out;
  const at = now.toISOString();
  for (const row of rows) {
    store.transaction(() => {
      const p = JSON.parse(row.payload_json) as Record<string, unknown>;
      const source = String(p.source);
      const settled = SETTLED_EVENT[source];
      if (settled === undefined) return;
      const run = openLaneRuns(store).find((r) => r.id === p.lane_run);
      let why: string | undefined;
      let outcome = "withdrawn";
      if (run === undefined) why = "run_closed";
      else if (source === STEP_LOOP_CARD_SOURCE) why = stepLoopBroken(store, run, row.id, p);
      else {
        const asked = askedEventOf(store, row.id);
        why = asked === undefined ? undefined : wakeSince(store, run, asked, row.requested_at);
        if (why !== undefined) outcome = WAKE_CAME_OUTCOME;
      }
      if (why === undefined) return;
      const question = source === STEP_LOOP_CARD_SOURCE ? `step_loop_broken: ${why}` : `${source === LANE_WATCHDOG_CARD_SOURCE ? "lane_watchdog" : "run_stall"}_moot: ${why}`;
      if (!withdrawKernelCard(store, { id: row.id, action: row.action, lane_run: p.lane_run }, settled, question, outcome, why, at)) return;
      out.push({ approval_id: row.id, source, outcome, why });
    });
  }
  return out;
}
