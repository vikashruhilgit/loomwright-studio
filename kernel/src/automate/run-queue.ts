// The kernel's queue of `/automate` runs (lq1, D55). A queued run IS its pending
// `automate_run` message event in `event_queue`: there is no second queue. A
// `backlog` or `resume` launch (a ticket playbook's, the owner's Resume, a page
// start) whose checkout is busy, or that must wait its turn, is not skipped: the
// launch (`./launch.ts`) throws `run_queued` before any effect, the loop parks
// the event, unconsumed, for `RUN_QUEUE_RECHECK_MS`, and its redelivery asks
// again. The first such park is recorded (`event_parked`, reason `run_queued`);
// a repeat is not (`../loop/loop.ts`), so a waiting run is one audit row.
//
// What "busy" is (`checkoutBusy`): Loomwright's run state reads live (a `running`
// run file, a stranded one included, or a held lock: a parked run that still holds
// the lock is named `run_parked` and blocks its checkout until the owner resumes,
// retires or merges it) or cannot be read; or a kernel run session of any crew
// member is still live in the checkout (Loomwright's lock lags the start). A
// parked run that released the lock (an `awaiting_merge` park) does not hold the
// checkout: a new backlog run starts beside it, as before. A resume is the
// owner acting on a parked run, so only a double drain blocks it, as before (23l).
// One run per checkout at a time: Loomwright's single drain and D46's lock rule,
// unchanged; nothing here passes `--force-unlock` (invariant 4).
//
// Order (`queueGate`): enqueue order (the queue id) unless the owner set a
// position (`automate_run_order`, migration 30, written only by `moveQueuedRun`
// from the owner's route). A run starts only when no queued run ahead of it is in
// its checkout, fewer checkouts run than the owner's limit, and the free slots are
// not all taken by queued runs ahead of it that could start now. A run ahead that
// an admission refusal parked (budget, cap, pause) keeps its place in its own
// checkout but does not hold back another checkout's run. `event_queue.priority`
// keeps its meaning (the loop's dispatch order across every event kind); no
// numeric priority exists for runs. Never preempt: the gate only decides what
// starts next; nothing here stops, pauses or bypasses a running or parked run.
//
// The limit (`readRunLimit`): the owner's number of runs at once across
// checkouts, the inspectable `config/run-limit.json` (`{"runs_at_once": N}`),
// written only by the owner's route. Absent: `unset`, and the kernel starts one
// run at a time (owner, 2026-12-05); every read says `unset`. A file that is not a
// valid setting reads `invalid` and also starts one at a time. The kernel ships no
// number (invariant 1).
//
// Pause all holds the queue through the session manager's admission (`paused`):
// a queued run that reaches the start is parked there, and the release wakes it;
// this gate then keeps the order. Budgets admit each run when it starts (D24); a
// refusal parks it in place, its position kept (the order row is the queue id's).
//
// Mechanism only (invariant 1); the order, the limit and removal are the owner's
// (invariant 3): this module adds no tool, and its writes are called only from the
// owner's routes (`../gui/run-queue.ts`), which the API server refuses to a
// kernel-started session's request. Run-file text reaches a read only as
// `run-state.ts` cleaned it.
//
// The `studio` CLI loads it through the launch, so it imports only node `fs` /
// `path`, the store type, the loop's `internal.ts` leaf, the protected-path
// resolver, the session status list, the atomic write and this feature's readers.
import { readRunText } from "../fence/read-plain.js";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { appendEvent, clip } from "../loop/internal.js";
import { resolvedPath } from "../protected-paths.js";
import { ENDED_STATUSES } from "../sessions/types.js";
import type { Store } from "../store/index.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { removePickedList } from "./picked-list.js";
import { pauseWords } from "./held-elsewhere.js";
import { readActiveRunState } from "./retired-runs.js";
import { doubleDrainReason, pausedRuns, summarizeRuns } from "./run-state.js";
import { AUTOMATE_RUN_KEY, AUTOMATE_RUN_SESSION_IDS } from "./run-sessions.js";

/** The launch kinds that wait in the queue. A continuation, a merge and a PR drain are a run's own steps: never queued. */
export const RUN_QUEUE_KINDS = Object.freeze(["backlog", "resume"] as const);

/** The park reason of a queued run (`event_parked.reason`, the refusal's prefix). */
export const RUN_QUEUED = "run_queued";

/** How long a queued run waits before its launch asks again; the owner's reorder, limit change or removal wakes it sooner. */
export const RUN_QUEUE_RECHECK_MS = 15_000;

/** The owner's limit file, under the data dir's protected `config/`. */
export const RUN_LIMIT_FILE = join("config", "run-limit.json");

/** The largest limit the route accepts: a validity bound, not a default. */
export const MAX_RUNS_AT_ONCE = 32;

/** The reason a removed queued run's event is marked done with. */
export const DEQUEUED_BY_OWNER = "dequeued_by_owner";

/** Whether `method path` writes the run queue (its limit, order or a removal): refused to a marked session by the API server. */
export function isRunQueueWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && (path === "/automate/run-queue" || path.startsWith("/automate/run-queue/"));
}

/** The owner's limit as read now; `effective` is what the gate uses (unset or invalid: one at a time). */
export type RunLimit =
  | { readonly state: "set"; readonly runs_at_once: number; readonly effective: number }
  | { readonly state: "unset"; readonly runs_at_once: null; readonly effective: 1 }
  | { readonly state: "invalid"; readonly runs_at_once: null; readonly effective: 1; readonly reason: string };

/** Whether `value` is an accepted limit: a whole number from 1 to `MAX_RUNS_AT_ONCE`. */
export function isRunLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_RUNS_AT_ONCE;
}

/** The owner's limit (`config/run-limit.json`). Absent: `unset`. Unreadable or not `{runs_at_once: N}`: `invalid`. */
export function readRunLimit(dataDir: string): RunLimit {
  let text: string;
  try {
    text = readRunText(join(dataDir, RUN_LIMIT_FILE));
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return { state: "unset", runs_at_once: null, effective: 1 };
    return { state: "invalid", runs_at_once: null, effective: 1, reason: "unreadable" };
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && Object.keys(parsed).length === 1) {
      const n = (parsed as { runs_at_once?: unknown }).runs_at_once;
      if (isRunLimit(n)) return { state: "set", runs_at_once: n, effective: n };
    }
  } catch {
    // Falls through: not JSON.
  }
  return { state: "invalid", runs_at_once: null, effective: 1, reason: "not_a_setting" };
}

/** Set the owner's limit (`null`: back to unset, the file removed), record it, and wake the queue. Owner route only. */
export function writeRunLimit(store: Store, runsAtOnce: number | null, at: Date): RunLimit {
  if (runsAtOnce !== null && !isRunLimit(runsAtOnce)) throw new RangeError(`runs_at_once must be a whole number from 1 to ${MAX_RUNS_AT_ONCE}, or null`);
  const path = join(store.dataDir, RUN_LIMIT_FILE);
  if (runsAtOnce === null) rmSync(path, { force: true });
  else writeFileAtomic(path, `${JSON.stringify({ runs_at_once: runsAtOnce }, null, 2)}\n`);
  store.transaction(() => {
    appendEvent(store, "automate_run_limit_set", { sessionId: null, taskId: null }, { runs_at_once: runsAtOnce }, at.toISOString());
    wakeQueuedRuns(store, at);
  });
  return readRunLimit(store.dataDir);
}

/** One queued run: its event, the owner's sort key and what it runs. Payload text is kernel-built (paths, ids), never ticket text. */
export interface QueuedRun {
  readonly queue_id: number;
  /** The sort key: the owner's position when he moved it, else the queue id. */
  readonly sort: number;
  readonly agent: string;
  readonly kind: (typeof RUN_QUEUE_KINDS)[number];
  readonly checkout: string;
  readonly repo: string | null;
  readonly backlog: string | null;
  readonly run_id: string | null;
  /** D63: the linked parallel run (`lane_runs.id`) a kernel coordinator wake resumes; `null` for any other launch. */
  readonly coordinator_wake: number | null;
  /** `playbook`: a ticket playbook's run; `manual`: the owner started it (a Resume or a page start), or the run's coordinator wake (D63). */
  readonly source: "playbook" | "manual";
  readonly enqueued_at: string;
  readonly not_before: string | null;
  /** Why it waits (the launch's last refusal, one line), or `null` before its first try. */
  readonly waiting: string | null;
}

interface QueueRowView {
  readonly id: number;
  readonly payload_json: string;
  readonly enqueued_at: string;
  readonly not_before: string | null;
  readonly last_error: string | null;
  readonly sort: number;
}

/**
 * Every queued run, in the order they start: pending `automate_run` events of a queued kind (an absent kind is a
 * backlog run) whose launch step has not run yet. A row whose step is `done` (a crash after the start, before the
 * event's close) is no longer queued.
 */
export function queuedRuns(store: Store): QueuedRun[] {
  const rows = store
    .prepare<[], QueueRowView>(
      `SELECT q.id, q.payload_json, q.enqueued_at, q.not_before, q.last_error, COALESCE(o.position, q.id) AS sort
         FROM event_queue q LEFT JOIN automate_run_order o ON o.queue_id = q.id
        WHERE q.status = 'pending' AND q.kind = 'message' AND json_valid(q.payload_json)
          AND json_type(q.payload_json, '$.${AUTOMATE_RUN_KEY}') = 'object'
          AND COALESCE(json_extract(q.payload_json, '$.${AUTOMATE_RUN_KEY}.kind'), 'backlog') IN ('backlog', 'resume')
          AND NOT EXISTS (SELECT 1 FROM work_steps w WHERE w.key = 'event:' || q.id || ':automate-run' AND w.status = 'done')
        ORDER BY sort, q.id`,
    )
    .all();
  const out: QueuedRun[] = [];
  for (const row of rows) {
    const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
    const run = payload[AUTOMATE_RUN_KEY] as Record<string, unknown>;
    if (typeof payload.agent !== "string" || typeof run.checkout !== "string") continue;
    const kind = run.kind === "resume" ? "resume" : "backlog";
    out.push({
      queue_id: row.id,
      sort: row.sort,
      agent: payload.agent,
      kind,
      checkout: run.checkout,
      repo: typeof run.repo === "string" ? run.repo : null,
      backlog: typeof run.backlog === "string" ? run.backlog : null,
      run_id: typeof run.run_id === "string" ? run.run_id : null,
      coordinator_wake: typeof run.coordinator_wake === "number" ? run.coordinator_wake : null,
      source: kind === "backlog" && typeof run.playbook === "number" && run.started_by !== "owner" ? "playbook" : "manual",
      enqueued_at: row.enqueued_at,
      not_before: row.not_before,
      waiting: row.last_error === null ? null : clip(row.last_error.split("\n")[0] ?? "", 300),
    });
  }
  return out;
}

/** The live kernel run sessions (an `automate-run` step's stored session that has not ended, `ENDED_STATUSES`: an interrupted one is not live, D87), with their realpath cwd. */
export function liveRunSessions(store: Store): { readonly id: number; readonly agent: string; readonly checkout: string; readonly started: string | null }[] {
  const placeholders = ENDED_STATUSES.map(() => "?").join(", ");
  const rows = store
    .prepare<unknown[], { id: number; agent: string; cwd: string | null; started: string | null }>(
      `SELECT s.id, s.agent, s.cwd, s.started_at AS started FROM sessions s WHERE s.status NOT IN (${placeholders}) AND s.id IN (
         ${AUTOMATE_RUN_SESSION_IDS})
       ORDER BY s.id`,
    )
    .all(...ENDED_STATUSES);
  return rows.filter((r) => r.cwd !== null).map((r) => ({ id: r.id, agent: r.agent, checkout: resolvedPath(r.cwd as string), started: r.started }));
}

/** What a checkout is busy with for a launch of `kind` (and, for a resume, its run id), or `undefined` when it is free. */
export function checkoutBusy(store: Store, checkout: string, launch: { readonly kind: string; readonly run_id?: string | null; readonly coordinator_wake?: number | null }, except?: number): string | undefined {
  const want = resolvedPath(checkout);
  const live = liveRunSessions(store).find((s) => s.checkout === want && s.id !== except);
  if (live !== undefined) return `run_session_live: session ${live.id}`;
  const state = readActiveRunState(store, checkout);
  if (!state.ok) return `run_state_unreadable: ${state.reason}`;
  if (launch.kind === "resume") {
    // D63: a coordinator wake resumes the run under its own lanes; any other resume waits for them.
    return typeof launch.run_id === "string" ? doubleDrainReason(state, launch.run_id, { coordinator: typeof launch.coordinator_wake === "number" }) : undefined;
  }
  const summary = summarizeRuns(state);
  if (summary.state !== "live") return undefined;
  // A parked run that still holds the run lock (paused, lock held) is named, so the queue does not look stuck. A parked
  // run that released the lock (an `awaiting_merge` park) does not hold the checkout: a new run starts beside it, as
  // the ticket playbooks rely on (phase 8 exit walk).
  const holder = summary.run_id === null ? blockingParkedRuns(state)[0] : undefined;
  if (holder !== undefined) return `run_parked: ${holder.run_id} (${pauseWords(holder.reason) ?? "paused"}) holds the run lock`;
  return `run_live: ${summary.run_id ?? "run lock held"}`;
}

/** The parked runs that hold their checkout: paused while the run lock is held (by a live holder). Run-file text cleaned. */
function blockingParkedRuns(state: Extract<ReturnType<typeof readActiveRunState>, { ok: true }>): { readonly run_id: string; readonly reason: string | null; readonly stranded: boolean }[] {
  if (!state.lock.held) return [];
  return pausedRuns(state).map((p) => ({ run_id: p.run_id, reason: p.pause_reason, stranded: p.stranded }));
}

/** Whether a queued run is due to be tried now: never tried, waiting in the queue, or its park has ended. An admission park (budget, cap, pause) is not. */
function isDue(run: QueuedRun, nowMs: number): boolean {
  if (run.not_before === null || Date.parse(run.not_before) <= nowMs) return true;
  return run.waiting !== null && run.waiting.startsWith(`${RUN_QUEUED}:`);
}

/**
 * Why queued run `queueId` in `checkout` must wait for its turn, or `undefined` when it may start now (its checkout
 * already found free by the caller). See the module comment for the rule.
 */
export function queueGate(store: Store, queueId: number, checkout: string, now: Date): string | undefined {
  const queue = queuedRuns(store);
  const index = queue.findIndex((q) => q.queue_id === queueId);
  if (index < 0) return undefined;
  const want = resolvedPath(checkout);
  const ahead = queue.slice(0, index);
  const self = queue[index] as QueuedRun;
  // D183 (live 2026-12-23: queue row 16111, run automate-2026-12-17-202218's coordinator wake, waited behind 16110, a
  // new run that itself waited for that run): a resume of the run that is running in this checkout is that run's own
  // step, so a queued NEW run that can't start until that run ends never holds it. Any other order stays as it was.
  const ownStep = self.kind === "resume" && self.run_id !== null && runningRunOf(store, checkout) === self.run_id;
  const sameCheckout = ahead.find((q) => resolvedPath(q.checkout) === want && !(ownStep && q.kind === "backlog" && checkoutBusy(store, q.checkout, q) !== undefined));
  if (sameCheckout !== undefined) return `behind queued run ${sameCheckout.queue_id} in this checkout`;
  const limit = readRunLimit(store.dataDir);
  const running = new Set(liveRunSessions(store).map((s) => s.checkout));
  running.delete(want);
  if (running.size >= limit.effective) {
    return `run limit reached: ${running.size} of ${limit.effective} run${limit.effective === 1 ? "" : "s"} at once${limit.state === "set" ? "" : " (limit unset: one at a time)"}`;
  }
  const free = limit.effective - running.size;
  const heads = new Set<string>();
  const seen = new Set<string>();
  let first: number | undefined;
  for (const q of ahead) {
    const where = resolvedPath(q.checkout);
    if (seen.has(where)) continue;
    seen.add(where);
    if (running.has(where) || !isDue(q, now.getTime())) continue;
    if (checkoutBusy(store, q.checkout, q) !== undefined) continue;
    heads.add(where);
    first ??= q.queue_id;
  }
  if (heads.size >= free) return `behind queued run ${first as number}, which starts first`;
  return undefined;
}

/** D183: the run file that reads `running` in `checkout` (a lane's own run file left out), or `null`. */
function runningRunOf(store: Store, checkout: string): string | null {
  const state = readActiveRunState(store, checkout);
  if (!state.ok) return null;
  return state.runs.find((r) => r.status === "running" && r.lane_of === undefined)?.run_id ?? null;
}

/** Wake every run waiting in the queue (its `not_before` cleared), so a changed order, limit or removal applies on the next tick. */
export function wakeQueuedRuns(store: Store, at: Date): number {
  return store
    .prepare("UPDATE event_queue SET not_before = ? WHERE status = 'pending' AND not_before IS NOT NULL AND not_before > ? AND last_error LIKE ?")
    .run(at.toISOString(), at.toISOString(), `${RUN_QUEUED}:%`).changes;
}

/** What an owner write to the queue answered. */
export type QueueWriteResult = { readonly ok: true; readonly queue: readonly QueuedRun[] } | { readonly ok: false; readonly error: "not_queued" | "invalid_position" | "starting"; readonly message: string };

/**
 * The owner's move of queued run `queueId` to `position` (1 = runs next among the queued runs). The queued runs' own
 * sort keys are spread over the range they already span, in the new order, so every run queued later still sorts
 * after them. Records `automate_run_moved` and wakes the queue. Owner route only.
 */
export function moveQueuedRun(store: Store, queueId: number, position: number, at: Date): QueueWriteResult {
  return store.transaction((): QueueWriteResult => {
    const queue = queuedRuns(store);
    const from = queue.findIndex((q) => q.queue_id === queueId);
    if (from < 0) return { ok: false, error: "not_queued", message: `no queued run ${queueId}` };
    if (!Number.isInteger(position) || position < 1 || position > queue.length) {
      return { ok: false, error: "invalid_position", message: `position must be a whole number from 1 to ${queue.length}` };
    }
    const order = [...queue];
    const [moved] = order.splice(from, 1);
    order.splice(position - 1, 0, moved as QueuedRun);
    const lo = Math.min(...queue.map((q) => q.sort));
    const hi = Math.max(...queue.map((q) => q.sort));
    const step = order.length > 1 ? (hi - lo) / (order.length - 1) : 0;
    const iso = at.toISOString();
    const upsert = store.prepare("INSERT INTO automate_run_order (queue_id, position, set_at) VALUES (?, ?, ?) ON CONFLICT(queue_id) DO UPDATE SET position = excluded.position, set_at = excluded.set_at");
    order.forEach((q, i) => upsert.run(q.queue_id, i === order.length - 1 ? hi : lo + step * i, iso));
    appendEvent(store, "automate_run_moved", { sessionId: null, taskId: null }, { queue_id: queueId, from: from + 1, to: position }, iso);
    wakeQueuedRuns(store, at);
    return { ok: true, queue: queuedRuns(store) };
  });
}

/**
 * The owner's removal of queued run `queueId`: its event is marked done (`last_error` `dequeued_by_owner`), one
 * `automate_run_dequeued` event is recorded, and nothing starts. Refused while its launch is starting (the step is
 * running). Nothing else removes a queued run. Owner route only.
 */
export function dequeueRun(store: Store, queueId: number, at: Date): QueueWriteResult {
  const removed = queuedRuns(store).find((q) => q.queue_id === queueId);
  const result = store.transaction((): QueueWriteResult => {
    const queued = queuedRuns(store).find((q) => q.queue_id === queueId);
    if (queued === undefined) return { ok: false, error: "not_queued", message: `no queued run ${queueId}` };
    const step = store.prepare<[string], string>("SELECT status FROM work_steps WHERE key = ?").pluck().get(`event:${queueId}:automate-run`);
    if (step === "running") return { ok: false, error: "starting", message: `queued run ${queueId} is starting now` };
    const iso = at.toISOString();
    store.prepare("UPDATE event_queue SET status = 'done', done_at = ?, last_error = ? WHERE id = ? AND status = 'pending'").run(iso, DEQUEUED_BY_OWNER, queueId);
    appendEvent(store, "automate_run_dequeued", { sessionId: null, taskId: null }, { queue_id: queueId, reason: DEQUEUED_BY_OWNER, agent: queued.agent, kind: queued.kind, checkout: queued.checkout }, iso);
    wakeQueuedRuns(store, at);
    return { ok: true, queue: queuedRuns(store) };
  });
  // D194: nothing runs a picked list once its queued run is gone; its items are ready to tick again.
  if (result.ok && removed !== undefined) removePickedList(removed.checkout, removed.backlog);
  return result;
}

/** One checkout in the queue read: what runs there, what waits, and the parked runs that block it. */
export interface QueueCheckoutView {
  readonly checkout: string;
  readonly running: { readonly session_id: number; readonly agent: string } | null;
  readonly queued: readonly number[];
  /** Why the checkout's next run can't start (the busy check), or `null` when it is free. */
  readonly busy: string | null;
  /** The parked or stranded runs that hold it, as Loomwright's run files say (cleaned). */
  readonly blocked_by: readonly { readonly run_id: string; readonly reason: string | null; readonly stranded: boolean }[];
}

/** The queue read: the limit, every queued run with its 1-based position, and each checkout's state. */
export interface RunQueueView {
  readonly limit: { readonly state: RunLimit["state"]; readonly runs_at_once: number | null; readonly effective: number };
  readonly running: readonly { readonly session_id: number; readonly agent: string; readonly checkout: string }[];
  readonly queued: readonly (QueuedRun & { readonly position: number })[];
  readonly checkouts: readonly QueueCheckoutView[];
}

/** The owner's read of the queue (`GET /automate/run-queue`). */
export function runQueueView(store: Store): RunQueueView {
  const limit = readRunLimit(store.dataDir);
  const live = liveRunSessions(store);
  const queue = queuedRuns(store);
  const where = new Map<string, string>();
  for (const s of live) where.set(s.checkout, s.checkout);
  for (const q of queue) if (!where.has(resolvedPath(q.checkout))) where.set(resolvedPath(q.checkout), q.checkout);
  const checkouts: QueueCheckoutView[] = [];
  for (const [key, checkout] of where) {
    const session = live.find((s) => s.checkout === key);
    const here = queue.filter((q) => resolvedPath(q.checkout) === key);
    const state = readActiveRunState(store, checkout);
    checkouts.push({
      checkout,
      running: session === undefined ? null : { session_id: session.id, agent: session.agent },
      queued: here.map((q) => q.queue_id),
      busy: here[0] === undefined ? null : (checkoutBusy(store, checkout, here[0]) ?? null),
      blocked_by: state.ok ? blockingParkedRuns(state) : [],
    });
  }
  return {
    limit: { state: limit.state, runs_at_once: limit.runs_at_once, effective: limit.effective },
    running: live.map((s) => ({ session_id: s.id, agent: s.agent, checkout: s.checkout })),
    queued: queue.map((q, i) => ({ ...q, position: i + 1 })),
    checkouts,
  };
}
