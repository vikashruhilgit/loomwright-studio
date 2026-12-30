// Bug 5 (run automate-2026-12-09-005520, 2026-12-10): a Manager wake for a run's park or finish is read again when it
// is delivered. `./run-events.ts` queues the wake at one sweep; admission may park it behind a live session of the same
// agent for minutes, and by then a close-out may have moved the run on (sessions 433–438 read lanes already removed).
// A module of its own so the brain handler (`../brain/handler.ts`) checks it without loading run-events' imports.

import { baseWakeRef } from "./question-blocks.js";
import { pageRunRemoved } from "../loomwright/removed-project.js";
import type { Store } from "../store/store.js";
import { readActiveRunState } from "./retired-runs.js";
import { laneTwinOf } from "./lane-twin.js";
import { cardHold, holdText, laneQuestionHold } from "../approvals/hold.js";
import { laterRunSessionOf, queuedRunLaunchOf, runLaunchOf } from "./run-sessions.js";

/** The `source_ref` prefix of a run's park or finish wake (`lw-manager-run:<workspace>:<run_id>:paused:<reason>` / `…:done`). */
export const MANAGER_RUN_REF = "lw-manager-run";

/** A run's state as its wake's `source_ref` ends: `done`, `paused:<reason>` (`none` when unrecorded), or its status. */
export function runStateKey(run: { readonly status: string; readonly pause_reason: string | null }): string {
  return run.status === "done" ? "done" : run.status === "paused" ? `paused:${run.pause_reason ?? "none"}` : run.status;
}

/**
 * Whether the park or finish a `lw-manager-run:` wake was queued for still holds, read again from the run file
 * when the wake is delivered (`../brain/handler.ts`, before it starts a session). A wake is queued at one sweep and may
 * start minutes later (admission parks it behind a live session of the same agent); by then a close-out may have moved
 * the run on. Answers `stale_wake: <why>` when the run is gone, is a lane's own run file, or no longer reads the
 * queued state; `undefined` when it still holds, when the run state can't be read (fail toward the wake, as before),
 * and for every other message (only run-state wakes are checked). Reads only.
 */
export function staleManagerRunWake(store: Store, sourceRef: string | null): string | undefined {
  if (sourceRef === null || !sourceRef.startsWith(`${MANAGER_RUN_REF}:`)) return undefined;
  // `<workspace>:<run_id>:done|paused:<reason>` after the prefix, matched on the rest so the prefix lives only in MANAGER_RUN_REF.
  const m = /^([1-9]\d*):([^:]+):(done|paused:(.*))$/.exec(sourceRef.slice(MANAGER_RUN_REF.length + 1));
  if (m === null) return undefined;
  const path = store.prepare<[number], string>("SELECT path FROM saved_workspaces WHERE id = ?").pluck().get(Number(m[1]));
  if (path === undefined) return "stale_wake: the project is no longer saved";
  const read = readActiveRunState(store, path);
  if (!read.ok) return undefined;
  const runId = m[2] as string;
  const run = read.runs.find((r) => r.run_id === runId);
  if (run === undefined) return `stale_wake: run ${runId} is gone (removed or retired)`;
  if (run.lane_of !== undefined) return `stale_wake: ${runId} is lane ${run.lane_of.lane} of run ${run.lane_of.parent_run_id}, which its coordinator drives`;
  const now = runStateKey(run);
  if (now !== m[3]) return `stale_wake: run ${runId} now reads ${now}, not ${m[3] as string}`;
  return undefined;
}


// ---- D78: every Manager wake is read again when it is delivered ------------------------------------------------------
//
// Run automate-2026-12-09-005520, wave 3 (2026-12-11): the Manager's wakes for four lane questions and three cards
// queued behind its own coordinator session 487 (admission's sessions-at-once, now `besideRuns`) and started 20–30
// minutes later, after the owner had decided each one: session 488 escalated a decided card, 493 tried to answer a lane
// question Loomwright no longer listed, and 491 told the owner the run was stalled while the coordinator's resume was
// already queued. A wake is queued at one sweep and may still start later (another Manager wake holds the slot), so the
// handler reads its question again before it starts a session, as bug 5 does for a park or a finish.

/** The `source_ref` prefixes of the wakes `./run-events.ts` queues for a project's Manager (Wright's grant ask is not one). */
export const MANAGER_WAKE_PREFIXES: readonly string[] = Object.freeze([
  "lw-manager-question:",
  "lw-manager-approval:",
  "lw-manager-stop:",
  "lw-manager-lane:",
  // D169: the advise wake of a card held for the owner (`./card-advice.ts`).
  "lw-manager-advise:",
  `${MANAGER_RUN_REF}:`,
]);

/** Whether a queue `source_ref` is a Manager wake (kernel-written: no route sets a queue ref). */
export function isManagerWakeRef(sourceRef: string | null): boolean {
  return sourceRef !== null && MANAGER_WAKE_PREFIXES.some((p) => sourceRef.startsWith(p));
}

/** The record of a lane question (`lane_question_notified`), as `../loomwright/lane-view.ts` appends it. */
interface NotifiedRecord {
  readonly id: number;
  readonly approval_id: number | null;
}

/**
 * Why lane question `key` (a relayed question's `tool_use_id`, or `scope_hold@<asked_at>`) of `lane` in linked run
 * `laneRun` is no longer pending, or `undefined` while it is: the linked run settled; its Approvals card (when it has
 * one) is no longer pending (decided, withdrawn because Loomwright no longer lists it, or closed as answered there); or
 * an answer with Loomwright's acceptance is recorded (`lane_answered`, `ok`) for it (a scope hold's only after it was
 * recorded, since a hold's id repeats). Reads only.
 */
export function laneQuestionSettled(store: Store, laneRun: number, lane: string, key: string): string | undefined {
  const settled = store.prepare<[number], string | null>("SELECT settled_at FROM lane_runs WHERE id = ?").pluck().get(laneRun);
  if (settled === undefined) return `linked run ${laneRun} is gone`;
  if (settled !== null) return `linked run ${laneRun} settled at ${settled}`;
  const rec = store
    .prepare<[number, string, string], NotifiedRecord>(
      `SELECT id, json_extract(payload_json, '$.approval_id') AS approval_id FROM events
        WHERE kind = 'lane_question_notified' AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ?
          AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(laneRun, lane, key);
  if (rec !== undefined && typeof rec.approval_id === "number") {
    const status = store.prepare<[number], string>("SELECT status FROM approvals WHERE id = ?").pluck().get(rec.approval_id);
    if (status !== undefined && status !== "pending") return `its card, approval ${rec.approval_id}, is ${status}`;
  }
  const scopeHold = key.startsWith("scope_hold@");
  const toolUseId = scopeHold ? "scope_hold" : key;
  const answered = store
    .prepare<[number, number, string, string], number>(
      `SELECT id FROM events WHERE kind = 'lane_answered' AND id > ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ?
         AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ? AND json_extract(payload_json, '$.ok') = 1
       ORDER BY id LIMIT 1`,
    )
    .pluck()
    .get(scopeHold ? (rec?.id ?? 0) : 0, laneRun, lane, toolUseId);
  return answered === undefined ? undefined : `it was answered (event ${answered})`;
}

/**
 * Why run session `sessionId`'s stop no longer stands, or `undefined` while it does: the run moved on without the owner
 * (a later run session of the same run started, or a launch of it is queued: a coordinator wake, a resume, a
 * continuation) or the session now holds a pending card (that card is the question). Reads only.
 */
export function stopMovedOn(store: Store, sessionId: number): string | undefined {
  const launch = runLaunchOf(store, sessionId);
  if (launch === undefined) return undefined;
  const later = laterRunSessionOf(store, sessionId, launch);
  if (later !== undefined) return `the run moved on: run session ${later} started after it`;
  const queued = queuedRunLaunchOf(store, launch);
  if (queued !== undefined) return `the run moved on: its launch (queue ${queued}) is queued`;
  const held = store.prepare<[number], number>("SELECT id FROM approvals WHERE requesting_session = ? AND status = 'pending' LIMIT 1").pluck().get(sessionId);
  return held === undefined ? undefined : `session ${sessionId} now holds card ${held}`;
}

/** D313: the run session a Manager wake is about: its card's, its lane's coordinator, or the one that stopped. */
function wokenForSession(store: Store, sourceRef: string): number | undefined {
  const m = /^lw-manager-(question|approval|advise|lane|stop):([1-9]\d*)(?::|$)/.exec(sourceRef);
  if (m === null) return undefined;
  const id = Number(m[2]);
  if (m[1] === "stop") return id;
  const laneRun = (n: unknown): number | undefined => (typeof n === "number" ? store.prepare<[number], number>("SELECT coordinator_session FROM lane_runs WHERE id = ?").pluck().get(n) : undefined);
  if (m[1] === "lane") return laneRun(id);
  const card = store.prepare<[number], { session: number | null; lane_run: unknown }>("SELECT requesting_session AS session, CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lane_run') END AS lane_run FROM approvals WHERE id = ?").get(id);
  return card?.session ?? laneRun(card?.lane_run);
}

/**
 * D78: why a Manager wake no longer stands when it is delivered (`stale_wake: <why>`), or `undefined`. A card's or an
 * approval's wake: the approval is no longer pending (or is gone), or the card is a lane question's twin. A lane question's: `laneQuestionSettled`. A stop's:
 * `stopMovedOn`. A park or finish: `staleManagerRunWake`. Any other message: `undefined`. Reads only.
 */
export function staleManagerWake(store: Store, ref: string | null): string | undefined {
  if (ref === null) return undefined;
  // D100: a re-offer (`<ref>#reoffer:<block>`, `./question-blocks.ts`) stands or not as its original wake does.
  const sourceRef = baseWakeRef(ref);
  const session = wokenForSession(store, sourceRef);
  if (session !== undefined && pageRunRemoved(store, session)) return "stale_wake: the project was removed";
  const card = /^lw-manager-(question|approval):([1-9]\d*)$/.exec(sourceRef);
  if (card !== null) {
    const status = store.prepare<[number], string>("SELECT status FROM approvals WHERE id = ?").pluck().get(Number(card[2]));
    if (status === undefined) return `stale_wake: approval ${card[2] as string} is gone`;
    if (status !== "pending") return `stale_wake: approval ${card[2] as string} is ${status}`;
    // D90: held by the owner after the wake was queued.
    const holder = card[1] === "question" ? cardHold(store, Number(card[2])) : undefined;
    if (holder !== undefined) return `stale_wake: ${holdText(store, holder)}`;
    // A coordinator's copy of a lane's question (`./lane-twin.ts`): the lane's own wake covers it.
    const twin = card[1] === "question" ? laneTwinOf(store, Number(card[2])) : undefined;
    return twin === undefined ? undefined : `stale_wake: approval ${card[2] as string} re-asks lane ${twin.lane}'s question ${twin.toolUseId}, which its own wake covers`;
  }
  const lane = /^lw-manager-lane:([1-9]\d*):(L[1-9]\d*):(.+)$/.exec(sourceRef);
  if (lane !== null) {
    const why = laneQuestionSettled(store, Number(lane[1]), lane[2] as string, lane[3] as string);
    if (why !== undefined) return `stale_wake: lane ${lane[2] as string}'s question is no longer pending: ${why}`;
    const holder = laneQuestionHold(store, Number(lane[1]), lane[2] as string, lane[3] as string);
    return holder === undefined ? undefined : `stale_wake: ${holdText(store, holder)}`;
  }
  // D169: an advise wake whose card was decided, or already advised, starts none.
  if (sourceRef.startsWith("lw-manager-advise:")) {
    const id = Number(sourceRef.slice("lw-manager-advise:".length));
    const status = store.prepare<[number], string>("SELECT status FROM approvals WHERE id = ?").pluck().get(id);
    if (status !== "pending") return `stale_wake: card ${id} is ${status ?? "gone"}`;
    const advised = store
      .prepare<[number], number>("SELECT id FROM events WHERE kind = 'card_advice_recorded' AND json_valid(payload_json) AND json_extract(payload_json, '$.approval_id') = ? AND json_extract(payload_json, '$.by') = 'manager' LIMIT 1")
      .pluck()
      .get(id);
    return advised === undefined ? undefined : `stale_wake: card ${id} already has the Manager's advice`;
  }
  const stop = /^lw-manager-stop:([1-9]\d*)$/.exec(sourceRef);
  if (stop !== null) {
    const why = stopMovedOn(store, Number(stop[1]));
    return why === undefined ? undefined : `stale_wake: ${why}`;
  }
  return staleManagerRunWake(store, sourceRef);
}
