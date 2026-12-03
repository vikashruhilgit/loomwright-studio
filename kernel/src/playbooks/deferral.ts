// A playbook run's deferral (phase 8 item 28d): a run session that starts
// nothing for its item (for example because a /automate run is already live)
// says so with `kernel_run_defer` (`../automate/runner.ts`), which appends one
// `run_deferred` event for the session. When that session ends `completed`, or
// `stopped` after its own stop request, `attachEnding` (`./runs.ts`) ends the
// run `deferred` instead of `done`; the dedupe check (`doneWithKey`) counts only
// `done` runs, so the playbook's next poll queues the item again.
//
// Mechanism only (invariant 1): which playbooks defer, and when, is the
// playbook's own policy. The kernel records how many times an item was
// deferred under a playbook (`deferralCount`, carried on the run's result and
// on the poll's `poll_item_queued` event) and caps nothing.
//
// A leaf: it imports only the store type and `../loop/internal.js`, so the
// runner, the runs part and the poll can all read it without a cycle.
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";

/** The event `kernel_run_defer` appends, once per session. */
export const RUN_DEFERRED_EVENT = "run_deferred";

/** The longest `reason` a deferral keeps. */
export const MAX_DEFER_REASON = 500;

/** The playbook run a session belongs to: a `fire` or `run_now` row whose `session_id` is the session. */
export interface SessionRun {
  readonly id: number;
  readonly playbook: number;
  readonly status: string;
  readonly item_ref: string | null;
}

/** The fire or run-now run session `sessionId` runs, or `undefined` (a chat, a dry run, a kernel run session). */
export function runOfSession(store: Store, sessionId: number): SessionRun | undefined {
  return store
    .prepare<[number], SessionRun>("SELECT id, playbook, status, item_ref FROM playbook_runs WHERE session_id = ? AND kind IN ('fire', 'run_now') ORDER BY id DESC LIMIT 1")
    .get(sessionId);
}

/** A recorded deferral: what the `run_deferred` event holds. */
export interface Deferral {
  readonly run_id: number;
  readonly reason: string;
  readonly idempotency_key: string | null;
}

/** The deferral session `sessionId` recorded, or `undefined`. The first one counts. */
export function deferralOf(store: Store, sessionId: number): Deferral | undefined {
  const json = store
    .prepare<[number, string], string>("SELECT payload_json FROM events WHERE session_id = ? AND kind = ? ORDER BY id LIMIT 1")
    .pluck()
    .get(sessionId, RUN_DEFERRED_EVENT);
  if (json === undefined) return undefined;
  let p: unknown;
  try {
    p = JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
  const o = (typeof p === "object" && p !== null ? p : {}) as Record<string, unknown>;
  if (typeof o.run_id !== "number" || typeof o.reason !== "string") return undefined;
  return { run_id: o.run_id, reason: o.reason, idempotency_key: typeof o.idempotency_key === "string" ? o.idempotency_key : null };
}

/**
 * A run's deferral reason as the owner's views show it: the `reason` of a
 * `deferred` run's `result_json`, or `undefined` for any other run (or a
 * result that does not parse). Stored text: data, never interpreted.
 */
export function deferredReasonOf(status: string, resultJson: string | null): string | undefined {
  if (status !== "deferred" || resultJson === null) return undefined;
  try {
    const r = JSON.parse(resultJson) as unknown;
    const reason = typeof r === "object" && r !== null ? (r as Record<string, unknown>).reason : undefined;
    return typeof reason === "string" ? reason : undefined;
  } catch {
    return undefined;
  }
}

/** How many runs of playbook `playbook` for item `itemRef` ended `deferred`. */
export function deferralCount(store: Store, playbook: number, itemRef: string): number {
  return store.prepare<[number, string], number>("SELECT count(*) FROM playbook_runs WHERE playbook = ? AND item_ref = ? AND status = 'deferred'").pluck().get(playbook, itemRef) ?? 0;
}

/**
 * Append the session's one `run_deferred` event (`{run_id, playbook_id,
 * item_ref, reason, idempotency_key}`), unless it already has one: returns
 * the deferral that counts and whether this call recorded it.
 */
export function recordDeferral(
  store: Store,
  d: { readonly sessionId: number; readonly run: SessionRun; readonly reason: string; readonly idempotencyKey: string | null },
  now: Date,
): { readonly deferral: Deferral; readonly recorded: boolean } {
  return store.transaction(() => {
    const earlier = deferralOf(store, d.sessionId);
    if (earlier !== undefined) return { deferral: earlier, recorded: false };
    const payload = { run_id: d.run.id, playbook_id: d.run.playbook, item_ref: d.run.item_ref, reason: d.reason, idempotency_key: d.idempotencyKey };
    appendEvent(store, RUN_DEFERRED_EVENT, { sessionId: d.sessionId, taskId: null }, payload, now.toISOString());
    return { deferral: { run_id: d.run.id, reason: d.reason, idempotency_key: d.idempotencyKey }, recorded: true };
  });
}
