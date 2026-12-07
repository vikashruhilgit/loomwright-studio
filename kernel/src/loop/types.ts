import type { ToolCatalogue } from "../features/catalogue.js";
import type { GitHubClient } from "../integrations/types.js";
import type { CancelTimer, ResumeSessionParams, SessionHandle, SessionRow, StartSessionParams } from "../sessions/types.js";
import type { Store } from "../store/store.js";

/**
 * The kinds of event the queue accepts in phase 1 (AC6): a wake-up came due,
 * or the user sent a message. Closed in code (no SQL CHECK), so a later phase
 * adds a kind here without a table rebuild. "Internal" events are the
 * kernel's own audit rows in `events` (`notify`, for example): logged, never
 * queued.
 */
export type EventKind = "wakeup" | "message";

export const EVENT_KINDS: readonly EventKind[] = ["wakeup", "message"];

export function isEventKind(value: unknown): value is EventKind {
  return typeof value === "string" && (EVENT_KINDS as readonly string[]).includes(value);
}

/** One `event_queue` row's processing state. */
export type QueueStatus = "pending" | "done" | "failed";

/** One queued event, as a handler receives it. */
export interface QueuedEvent {
  readonly id: number;
  readonly kind: EventKind;
  readonly payload: Record<string, unknown>;
  /** The dedupe anchor of a derived row (`wakeup:<id>`), or `null`. */
  readonly sourceRef: string | null;
  readonly taskId: number | null;
  readonly sessionId: number | null;
  /** Handler calls before this one (a parked event is delivered again). */
  readonly attempts: number;
  readonly enqueuedAt: string;
}

/** Options of `runStep` / `runStepAsync`. */
export interface StepOptions {
  /**
   * The step's effect is idempotent, so a `started` row left by a crash may be
   * run again. Without it such a row becomes `failed:interrupted`. Stored on
   * the row by the call that first starts the step (the first claim) and only
   * then: the stored value decides every later replay, whatever a later call
   * passes here.
   */
  readonly rerunnable?: boolean;
  /**
   * `runStepAsync` only: returns true for an error that proves `fn` had no
   * effect at all (nothing written, spawned or sent). Such a rejection
   * releases the step's claim instead of recording `failed:error`, so a later
   * call for the key runs `fn` again. The caller owns this judgement; claim it
   * only for an error raised before `fn`'s first effect. It is consulted only
   * for an error `fn` raised itself: one passed on from an inner work step
   * (or a non-object) is `failed:error` regardless, since `fn` may have had an
   * effect before the inner step. Absent: every rejection is `failed:error`
   * (terminal for the key).
   */
  readonly noEffect?: (err: unknown) => boolean;
  /** Defaults to `() => new Date()`. */
  readonly now?: () => Date;
}

/**
 * What a handler receives: the event, and work steps keyed under `event:<id>:`.
 *
 * A step returns its result in JSON form, on the first call as on a repeat
 * (`JSON.parse(JSON.stringify(value))`: a `Date` is its ISO string both times,
 * an `undefined` property is dropped, a class instance is a plain object), so
 * a redelivery sees exactly what the first delivery saw. `T` is not narrowed
 * to JSON-safe types: return JSON-shaped values. A result JSON cannot
 * serialize (a `BigInt`) throws: `runStep` rolls back and stores nothing,
 * while `runStepAsync`, whose effect already happened, records the step
 * `failed:error` so it is never run again.
 *
 * A step left `started` by a crash and not stored re-runnable throws
 * `WorkStepInterruptedError` after committing `failed:interrupted` with one
 * `notify` (`work_step_interrupted`, the step's key). A handler that rethrows
 * it fails the event with exactly that one `notify`: the loop's
 * `event_failed` row carries the step's key (`step`) and the queue id, and
 * the loop adds no notify of its own. A crash after that mark and before the
 * loop's `event_failed` redelivers the event; the step then throws
 * `WorkStepFailedError` (reason `interrupted`), and a handler that rethrows it
 * gets the same outcome: `event_failed` with the step's key, still one
 * `notify` in all. A step run inside the handler's own
 * `store.transaction` (or inside another `ctx.runStep`) nests as a savepoint:
 * the outer rollback undoes its interrupted mark and its notify, so the row
 * stays `started` and the loop sends the one `notify` instead; the
 * `event_failed` row (step key and the interrupted error) is then the only
 * record of the interrupted step.
 */
export interface EventContext {
  readonly event: QueuedEvent;
  readonly store: Store;
  /** `runStep(store, "event:<id>:<name>", fn, opts)`. */
  runStep<T>(name: string, fn: () => T, opts?: StepOptions): T;
  /**
   * `runStepAsync(store, "event:<id>:<name>", fn, opts)`, where an
   * `AdmissionRefusedError` also counts as `noEffect` (admission refuses
   * before any side effect), so a step refused by admission runs again when
   * the parked event is delivered again. Start the session first in such a
   * step: an effect made before the refusal would be repeated.
   *
   * Only the innermost step the refusal came out of is released. A step that
   * nests it (calls it from its own `fn`) may already have had an effect, so
   * it records `failed:error`, and the loop then fails the event (one
   * `notify`) instead of parking it: its redelivery could not complete.
   */
  runStepAsync<T>(name: string, fn: () => Promise<T>, opts?: StepOptions): Promise<T>;
  /** `EventLoopOptions.sessions`, or `undefined` when the loop was built without it. */
  readonly sessions?: EventSessions;
  /** `EventLoopOptions.github`, when the loop was given it: the client a handler reads GitHub through (the `review_pr` launch's fresh comment read). */
  readonly github?: GitHubClient;
  /** `EventLoopOptions.catalogue`, when the loop was given it: the kernel's tool catalogue (the brain's Studio guide lists a session's tools from it). */
  readonly catalogue?: ToolCatalogue;
}

/**
 * The part of the session manager a handler may use: start, resume and read a
 * session. Type-only, so a module that handles events never imports the
 * manager (or the Agent SDK) at runtime; the kernel passes its
 * `SessionManager`, which satisfies it. A session started here goes through
 * the manager's own admission, policy and lifecycle: the handler never owns it
 * (invariant 2).
 */
export interface EventSessions {
  startSession(params: StartSessionParams): Promise<SessionHandle>;
  resumeSession(id: number, params: ResumeSessionParams): Promise<SessionHandle>;
  getSession(id: number): SessionRow | undefined;
  /** lq8 (D60): the provider a kernel run launch (`authUse: "run"`) runs on: a parallel run starts only on `cli-login`. Absent: unknown, so no parallel run starts. */
  readonly runAuthProviderId?: string;
}

/**
 * Handles one queued event. Injected by the caller (AC6): the loop has no
 * handler of its own and invents no behaviour for an event nobody handles.
 *
 * Delivery is at least once. The loop marks the event `done` only after the
 * handler resolves, so a crash after the handler's effects and before `done`
 * delivers the event again. A handler must therefore make its own effects
 * idempotent through `ctx.runStep` / `ctx.runStepAsync`, whose keys are scoped
 * to the event id: a repeated delivery then returns each step's stored result
 * instead of doing the work twice.
 *
 * Outcomes: resolve ⇒ `done`; throw `AdmissionRefusedError` ⇒ parked
 * (`pending` until its `retryAt`), and the `ctx.runStepAsync` step whose own
 * work threw it is released, not failed, so the redelivery runs it again
 * (when an outer `ctx.runStepAsync` step it passed through is left
 * `failed:error` instead, the event is `failed`, not parked); throw anything
 * else ⇒ `failed`, one `notify`, and the loop moves on to the next event.
 *
 * One notify per failure holds for an interrupted step only when the handler
 * rethrows the step's own error (see `EventContext`): its
 * `WorkStepInterruptedError`, or on a redelivery the `WorkStepFailedError`
 * with reason `interrupted` of one of this event's steps. The step already
 * notified, and the loop links `event_failed` to it by the step key. Any
 * other `WorkStepFailedError` gets the loop's notify. A handler that wraps
 * the step's error in a different error reports its own failure, which gets
 * the loop's notify too (two notifies, two facts).
 *
 * A `wakeup` event whose reason is `cap_reset:…` / `cap_recheck:…` (scheduled
 * by the budget module) means "ask admission again", never "the park ended":
 * a handler must not release parked work on it. The park ends only when
 * admission admits; a handler that wants to retry parked work asks admission
 * (directly or by starting the session) and treats a refusal as still parked.
 */
export type EventHandler = (ctx: EventContext) => void | Promise<void>;

export type EventHandlers = Partial<Record<EventKind, EventHandler>>;

/**
 * Where the kernel finds the active Loomwright: the same two settings the
 * session manager gets (`loomwrightPath`, `installedPluginsPath`), so due work
 * resolves the install that sessions and `/status` resolve. Absent ⇒ the
 * adapter's defaults.
 */
export interface LoomwrightInstallSettings {
  /** A configured Loomwright plugin dir (`loomwrightPath`). */
  readonly configured?: string;
  readonly installedPluginsPath?: string;
}

/** What a due-work function receives (see `EventLoopOptions.dueWork`). */
export interface DueWorkContext {
  readonly store: Store;
  /** The loop's clock. */
  readonly now: () => Date;
  /** `EventLoopOptions.loomwright`, when the loop was given it. */
  readonly loomwright?: LoomwrightInstallSettings;
  /** `EventLoopOptions.github`, when the loop was given it: the client a `poll` trigger lists its source through. */
  readonly github?: GitHubClient;
}

/** A due-work function and the contribution it belongs to (named in its `due_work_failed` row). */
export interface DueWork {
  readonly owner: string;
  readonly run: (ctx: DueWorkContext) => void | Promise<void>;
}

export interface EventLoopOptions {
  readonly store: Store;
  readonly handlers: EventHandlers;
  /**
   * Run once per tick, in order, after due wake-ups fire and before the
   * queue. Each runs in its own try/catch: a throw appends one
   * `due_work_failed` row and the tick goes on. Default none.
   */
  readonly dueWork?: readonly DueWork[];
  /** Passed as `ctx.sessions` to every handler. Absent: handlers see `undefined`. */
  readonly sessions?: EventSessions;
  /** Passed to every due-work call as `DueWorkContext.loomwright`. Default none. */
  readonly loomwright?: LoomwrightInstallSettings;
  /**
   * Passed to every due-work call as `DueWorkContext.github` and to every handler as `EventContext.github`. Default none
   * (a due poll then records `connector_missing`).
   */
  readonly github?: GitHubClient;
  /** Passed to every handler as `EventContext.catalogue`. Default none (the brain's guide then says its tool list is unavailable). */
  readonly catalogue?: ToolCatalogue;
}

export interface EventLoopDeps {
  /** Defaults to `() => new Date()`. */
  readonly now?: () => Date;
  /** Schedules the next tick. Defaults to `setTimeout`/`clearTimeout`. */
  readonly schedule?: (fn: () => void, ms: number) => CancelTimer;
  /** Delay between ticks once `start()` is called. Default 1 000 ms. */
  readonly tickMs?: number;
}

/** What one `tick()` did. */
export interface TickResult {
  /** Wake-ups fired into the queue by this tick. */
  readonly wakeupsFired: number;
  /** Queue rows marked `done` after their handler resolved. */
  readonly done: number;
  /** Queue rows marked `done` because no handler was given for their kind. */
  readonly unhandled: number;
  /** Queue rows parked by an admission refusal. */
  readonly parked: number;
  readonly failed: number;
}
