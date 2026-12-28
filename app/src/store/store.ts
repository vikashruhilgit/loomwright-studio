// The app's one live store (phase 5 item 12): every resource loaded over REST
// through the preload bridge, kept current by the kernel's event feed.
//
// - Each resource is one contract read (`./resources.ts`). `status` loads at
//   start; every other resource on its first use.
// - The feed is followed by `kind` only (`payload` is untrusted and never
//   interpreted): an event refetches the loaded resources its kind routes to,
//   throttled per resource (leading and trailing edge, at most one per
//   `REFETCH_THROTTLE_MS`, at most one in flight).
// - Event ids are deduped (`id <= lastEventId` is dropped and counted), and
//   the store resubscribes with `after = lastEventId`, so a kernel restart
//   loses nothing and replays nothing. A cold start has no id yet: it reads
//   `GET /events/tail` (the newest `EVENT_LOG_LIMIT` events, one answer) and
//   subscribes after the last of them, so the history the window does not
//   keep is never replayed. A tail the kernel does not serve subscribes from 0.
// - Ids are only comparable within one event table. Before resubscribing with
//   `lastEventId > 0` the store asks `GET /status` for the kernel's pid; if it
//   is not the pid the ids came from, it reads the last event's row
//   (`GET /events?after=<id-1>&limit=1`). A row that is gone or different
//   (another `at` or `kind`) means the table was wiped: `lastEventId` and
//   `eventLog` reset and the store resubscribes from 0 (going live refetches
//   every used resource). Same pid, or the same row, keeps the ids, so an
//   overlapping replay from the same kernel is still dropped and counted.
//   The pid is recorded as the ids' only once that is known: the row matched
//   (or the ids reset) with no frame moving `lastEventId` meanwhile, or a
//   `GET /status` asked and answered while one feed stayed open, before any
//   reconnect probe has run on those ids. Once a probe runs with
//   `lastEventId > 0`, only a row check that decided records the pid: a
//   refused or overtaken row read (or a probe that ends any other way) keeps
//   the ids but leaves the pid unverified, so the next reconnect checks again,
//   and a later `GET /status` answer never records it in the row check's place.
// - Connection state is the kernel's own answer, never a guess. An attempt is
//   `connection()` (the main process's api.json, pid, token and `GET /status`
//   check), then `feed.subscribe`, then the feed proving itself: a frame, or
//   `SETTLE_MS` open with no close. Only then is the store `live`. A failed
//   attempt doubles the backoff (500 ms -> 10 s); success resets it.
// - Nothing is reported that the kernel did not answer: a resource holds only
//   a body from an `ok` response, `status` is `undefined` until `GET /status`
//   answers, and every resource reads `stale: true` while the store is not
//   `live`.
//
// Plain TypeScript: no React, no DOM-only API and no `import.meta` (the e2e
// imports it under `tsconfig.node.json`). Timers come in through options, and
// their handles are opaque (`unknown`): `ReturnType<typeof setTimeout>`
// differs between the DOM and Node typings.
import type {
  ApiError,
  ApiResult,
  EventFrame,
  EventsResponse,
  FeedRelayFrame,
  KernelConnectionState,
  KernelErrorAnswer,
  ReplyTextFrame,
  StatusBody,
  StudioBridge,
  TruncatedEventFrame,
} from "../api/contract";
import { isThreadResource, resourceRequest, resourcesForKind } from "./resources";
import type { ResourceBody, ResourceName } from "./resources";

/** A pending attempt succeeds once its subscription stays open this long with no close. */
export const SETTLE_MS = 2_000;
/** The first retry's delay, and the delay after any success. */
export const BACKOFF_INITIAL_MS = 500;
/** The longest delay between attempts. */
export const BACKOFF_CAP_MS = 10_000;
/** At most one refetch per resource per this many ms. */
export const REFETCH_THROTTLE_MS = 250;
/** How many events the store keeps in `eventLog` (oldest dropped first). */
export const EVENT_LOG_LIMIT = 1_000;
/** How many replies being written the store holds (oldest dropped first). */
export const LIVE_REPLY_LIMIT = 8;

/** `idsPid` when a reconnect probe ran on the ids and no row check decided: never equal to a pid, and not nullish. */
const UNVERIFIED: unique symbol = Symbol("unverified");

type NotConnected = Exclude<KernelConnectionState, { readonly state: "connected" }>;

/**
 * The store's connection view. `connecting` until the first attempt
 * succeeds; `live` while the feed is open; `reconnecting` once it was live and
 * is not now (with the time the store last received data from the kernel, ms
 * since the epoch, `null` if never, and what the kernel answered when the last attempt got an error from it). `not_installed` and `unreachable` are the
 * bridge's own answer, passed through unchanged, before the store was ever live.
 */
export type LiveConnection =
  | { readonly state: "connecting" }
  | { readonly state: "live" }
  | { readonly state: "reconnecting"; readonly lastUpdated: number | null; readonly answer?: KernelErrorAnswer }
  | NotConnected;

/** Why a read did not answer: the kernel's refusal, the bridge's connection state, or a failed IPC call. */
export type ResourceError =
  | { readonly kind: "refused"; readonly status: number; readonly body: ApiError }
  | { readonly kind: "not_connected"; readonly connection: NotConnected }
  | { readonly kind: "bridge_failed" };

/** One resource, as the store holds it. */
export interface ResourceState<T> {
  /** The body of the last `ok` answer; `undefined` until the kernel has answered. Never canned. */
  readonly data: T | undefined;
  /** The last read's failure, cleared by the next `ok` answer. */
  readonly error: ResourceError | undefined;
  /** A read is in flight. */
  readonly loading: boolean;
  /** True whenever the store is not `live`: the feed is not following, so `data` may be behind the kernel. */
  readonly stale: boolean;
  /** When `data` was answered (ms since the epoch), `null` if never. */
  readonly updatedAt: number | null;
}

export interface LiveSnapshot {
  readonly connection: LiveConnection;
  /** When the store last received data from the kernel (a REST answer, an event, a heartbeat), ms since the epoch. */
  readonly lastUpdated: number | null;
  /** The highest event id seen; the next subscribe's `after`. */
  readonly lastEventId: number;
  /** The last `EVENT_LOG_LIMIT` events, in id order, each once. */
  readonly eventLog: readonly (EventFrame | TruncatedEventFrame)[];
  /** Events dropped because their id was not above `lastEventId`. */
  readonly duplicatesDropped: number;
  /** Every resource used so far. */
  readonly resources: ReadonlyMap<ResourceName, ResourceState<unknown>>;
  /** `GET /status`'s body, `undefined` until it answers. */
  readonly status: StatusBody | undefined;
}

export interface LiveStoreOptions {
  readonly now?: () => number;
  readonly setTimeout?: (callback: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
  readonly eventLogLimit?: number;
}

export interface LiveStore {
  /** Attach the feed listener and start connecting (idempotent; also restarts a disposed store). */
  start(): void;
  /** Unsubscribe the feed, remove the listener and clear every timer. Data is kept. */
  dispose(): void;
  /** Load `name` on its first use; later calls do nothing (the feed keeps it current). */
  load(name: ResourceName): void;
  /** One refetch of `name` (throttled), loading it if it is not yet used. */
  refetch(name: ResourceName): void;
  /** `name`'s state, `undefined` before its first use. */
  resource<N extends ResourceName>(name: N): ResourceState<ResourceBody<N>> | undefined;
  getSnapshot(): LiveSnapshot;
  /** Called synchronously after every change. Returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** What an agent has written so far of its reply to message `messageId`; `undefined` when nothing has arrived. */
  replyText(messageId: number): string | undefined;
  /** Whether the block of text `replyText` holds is finished: the session itself ends a moment later. */
  replyWhole(messageId: number): boolean;
  /** Called after each piece of a reply. Apart from `subscribe`, so only the bubble that shows it renders. */
  subscribeReplies(listener: () => void): () => void;
}

interface Slot {
  readonly name: ResourceName;
  data: unknown;
  error: ResourceError | undefined;
  updatedAt: number | null;
  inFlight: boolean;
  /** A refetch is owed (an event, a reconnect, the first load). */
  wanted: boolean;
  /** The last `ResourceState` handed out. Kept while its fields are unchanged, so a screen does not render for an event it does not show. */
  published?: ResourceState<unknown>;
  /** The throttle window: a read started less than `REFETCH_THROTTLE_MS` ago. */
  timer: unknown;
  hasTimer: boolean;
}

/** Where the current attempt is. */
type Phase = "idle" | "checking" | "subscribing" | "pending" | "open" | "waiting";

function isNotConnected(state: KernelConnectionState): state is NotConnected {
  return state.state === "not_installed" || state.state === "unreachable";
}

/** A frame the store can use: an event with a positive integer id and a string kind, a heartbeat, or a close. */
function wellFormed(frame: FeedRelayFrame): boolean {
  if (typeof frame !== "object" || frame === null) return false;
  if (frame.type === "event") return Number.isSafeInteger(frame.id) && frame.id > 0 && typeof frame.kind === "string";
  if (frame.type === "reply_text") return Number.isSafeInteger(frame.message_id) && Number.isSafeInteger(frame.from) && frame.from >= 0 && typeof frame.text === "string";
  return frame.type === "heartbeat" || frame.type === "closed";
}

/** `GET /status`'s kernel pid, when the body has one. */
function pidOf(body: unknown): number | undefined {
  const pid = (body as { kernel?: { pid?: unknown } } | null | undefined)?.kernel?.pid;
  return typeof pid === "number" ? pid : undefined;
}

function isTruncated(frame: EventFrame | TruncatedEventFrame): frame is TruncatedEventFrame {
  return (frame as { truncated?: unknown }).truncated === true;
}

/** Create the store over `bridge`. Inert until `start()`. */
export function createLiveStore(bridge: StudioBridge, options: LiveStoreOptions = {}): LiveStore {
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimeout ?? ((callback: () => void, ms: number): unknown => globalThis.setTimeout(callback, ms));
  const clearTimer = options.clearTimeout ?? ((handle: unknown): void => globalThis.clearTimeout(handle as Parameters<typeof globalThis.clearTimeout>[0]));
  const eventLogLimit = options.eventLogLimit ?? EVENT_LOG_LIMIT;

  const listeners = new Set<() => void>();
  const replies = new Map<number, { readonly text: string; readonly whole: boolean }>();
  const replyListeners = new Set<() => void>();
  const slots = new Map<ResourceName, Slot>();
  const timers = new Set<unknown>();

  let view: LiveConnection = { state: "connecting" };
  let everLive = false;
  let lastUpdated: number | null = null;
  let lastEventId = 0;
  let eventLog: (EventFrame | TruncatedEventFrame)[] = [];
  let duplicatesDropped = 0;
  /**
   * The kernel pid the ids up to `lastEventId` came from: `undefined` while no
   * reconnect probe has run on them (an open feed's `GET /status` may name it),
   * `UNVERIFIED` once one has and no row check decided (only a row check may).
   */
  let idsPid: number | typeof UNVERIFIED | undefined;
  /** Bumped when the ids reset: a truncated row fetched before it is not applied. */
  let idSpace = 0;
  let snapshot: LiveSnapshot | undefined;

  let running = false;
  /** Bumped by `dispose()`: an answer from before it is dropped. */
  let epoch = 0;
  /** Bumped by every attempt and every attempt's end: a late answer from a finished attempt is dropped. */
  let attemptSeq = 0;
  let phase: Phase = "idle";
  let backoff = BACKOFF_INITIAL_MS;
  let retryTimer: unknown;
  let settleTimer: unknown;
  let offFrame: (() => void) | undefined;

  // ---- timers ---------------------------------------------------------------

  const after = (ms: number, callback: () => void): unknown => {
    const handle = setTimer(() => {
      timers.delete(handle);
      callback();
    }, ms);
    timers.add(handle);
    return handle;
  };
  const cancel = (handle: unknown): void => {
    if (handle === undefined || !timers.has(handle)) return;
    timers.delete(handle);
    clearTimer(handle);
  };

  // ---- snapshot ---------------------------------------------------------------

  const emit = (): void => {
    snapshot = undefined;
    for (const listener of [...listeners]) listener();
  };

  const stateOf = (slot: Slot): ResourceState<unknown> => {
    const stale = view.state !== "live";
    const published = slot.published;
    if (
      published !== undefined &&
      published.data === slot.data &&
      published.error === slot.error &&
      published.loading === slot.inFlight &&
      published.stale === stale &&
      published.updatedAt === slot.updatedAt
    ) {
      return published;
    }
    const next: ResourceState<unknown> = { data: slot.data, error: slot.error, loading: slot.inFlight, stale, updatedAt: slot.updatedAt };
    slot.published = next;
    return next;
  };

  const build = (): LiveSnapshot => {
    const resources = new Map<ResourceName, ResourceState<unknown>>();
    for (const [name, slot] of slots) resources.set(name, stateOf(slot));
    return {
      connection: view,
      lastUpdated,
      lastEventId,
      eventLog,
      duplicatesDropped,
      resources,
      status: slots.get("status")?.data as StatusBody | undefined,
    };
  };

  const setView = (next: LiveConnection): void => {
    view = next;
  };

  const received = (): void => {
    lastUpdated = now();
  };

  // ---- resources ----------------------------------------------------------------

  const slotFor = (name: ResourceName): { readonly slot: Slot; readonly created: boolean } => {
    const existing = slots.get(name);
    if (existing !== undefined) return { slot: existing, created: false };
    const slot: Slot = {
      name,
      data: undefined,
      error: undefined,
      updatedAt: null,
      inFlight: false,
      wanted: false,
      timer: undefined,
      hasTimer: false,
    };
    slots.set(name, slot);
    return { slot, created: true };
  };

  /**
   * `feedSeq` is the attempt whose feed was open when the read was sent, if
   * any: only an answer from that same open feed names the ids' kernel.
   */
  const apply = (slot: Slot, result: ApiResult<unknown> | undefined, feedSeq: number | undefined): void => {
    if (result === undefined) {
      slot.error = { kind: "bridge_failed" };
      return;
    }
    if (result.ok) {
      slot.data = result.body;
      slot.error = undefined;
      slot.updatedAt = now();
      received();
      if (slot.name === "status" && feedSeq === attemptSeq && phase === "open") idsPid ??= pidOf(result.body);
      return;
    }
    if ("connection" in result) slot.error = { kind: "not_connected", connection: result.connection };
    else slot.error = { kind: "refused", status: result.status, body: result.body };
  };

  /**
   * Start the owed read now if the throttle and the in-flight rule allow it,
   * else when they will. The throttle window is a timer started with each read,
   * never arithmetic on `now()`: that is the wall clock, and a backward step (a
   * manual change, an NTP step after wake) would stall every refetch for the
   * size of the jump.
   */
  const pump = (slot: Slot): void => {
    if (!running || !slot.wanted || slot.inFlight || slot.hasTimer) return;
    slot.wanted = false;
    slot.inFlight = true;
    slot.hasTimer = true;
    slot.timer = after(REFETCH_THROTTLE_MS, () => {
      slot.hasTimer = false;
      slot.timer = undefined;
      pump(slot);
    });
    const mine = epoch;
    const feedSeq = phase === "open" ? attemptSeq : undefined;
    const req = resourceRequest(slot.name);
    let answer: Promise<ApiResult<unknown>>;
    try {
      answer = bridge.request<unknown>(req);
    } catch {
      answer = Promise.reject(new Error("bridge_failed"));
    }
    answer.then(
      (result) => settle(slot, mine, result, feedSeq),
      () => settle(slot, mine, undefined, feedSeq),
    );
    emit();
  };

  const settle = (slot: Slot, mine: number, result: ApiResult<unknown> | undefined, feedSeq: number | undefined): void => {
    if (mine !== epoch) return;
    slot.inFlight = false;
    apply(slot, result, feedSeq);
    emit();
    pump(slot);
  };

  const want = (slot: Slot): void => {
    slot.wanted = true;
    pump(slot);
  };

  /** Owe one refetch of every used resource (on becoming live: the feed may have moved while it was not). */
  const refetchAll = (): void => {
    for (const slot of slots.values()) want(slot);
  };

  const route = (kind: string): void => {
    const names = new Set<ResourceName>(resourcesForKind(kind));
    for (const name of slots.keys()) if (isThreadResource(name)) names.add(name);
    for (const name of names) {
      const slot = slots.get(name);
      // Only resources already in use are refetched.
      if (slot !== undefined) want(slot);
    }
  };

  // ---- the feed -------------------------------------------------------------------

  const record = (frame: EventFrame | TruncatedEventFrame): void => {
    // One copy. At the cap, drop the oldest in that same copy. A cap of 0 keeps nothing.
    if (eventLogLimit <= 0) {
      eventLog = [];
      return;
    }
    eventLog = eventLog.length < eventLogLimit ? [...eventLog, frame] : [...eventLog.slice(1), frame];
  };

  /** A truncated frame's row, fetched through `GET /events?after=<id-1>&limit=1`, then routed. */
  const fetchTruncated = (frame: TruncatedEventFrame): void => {
    const mine = epoch;
    const space = idSpace;
    let answer: Promise<ApiResult<EventsResponse>>;
    try {
      answer = bridge.request<EventsResponse>({ method: "GET", path: "/events", query: { after: String(frame.id - 1), limit: "1" } });
    } catch {
      answer = Promise.reject(new Error("bridge_failed"));
    }
    const done = (result: ApiResult<EventsResponse> | undefined): void => {
      if (mine !== epoch) return;
      const row = result?.ok === true ? result.body.events.find((e) => e.id === frame.id && !isTruncated(e)) : undefined;
      // After an id-space reset this id names another event: keep the log as it is.
      if (row !== undefined && space === idSpace) {
        received();
        eventLog = eventLog.map((e) => (e.id === frame.id ? row : e));
      }
      // The kind is known either way: route it.
      route(frame.kind);
      emit();
    };
    answer.then(done, () => done(undefined));
  };

  const dropDuplicate = (): void => {
    duplicatesDropped += 1;
  };

  const onEvent = (frame: EventFrame | TruncatedEventFrame): void => {
    // The kernel replays only ids above `after`; anything at or below the last id seen was already applied.
    if (frame.id <= lastEventId) return dropDuplicate();
    lastEventId = frame.id;
    received();
    record(frame);
    if (isTruncated(frame)) fetchTruncated(frame);
    else route(frame.kind);
  };

  const emitReplies = (): void => {
    for (const listener of [...replyListeners]) listener();
  };

  /** The feed is gone: the kernel sends the text from its start to the next one, so none is kept to be shown late. */
  const dropReplies = (): void => {
    if (replies.size === 0) return;
    replies.clear();
    emitReplies();
  };

  const onReplyText = (frame: ReplyTextFrame): void => {
    const before = frame.from === 0 ? "" : replies.get(frame.message_id)?.text;
    // A piece that does not follow what is held cannot be placed.
    if (before === undefined || before.length !== frame.from) return;
    replies.set(frame.message_id, { text: before + frame.text, whole: frame.whole === true });
    for (const id of replies.keys()) {
      if (replies.size <= LIVE_REPLY_LIMIT) break;
      replies.delete(id);
    }
    emitReplies();
  };

  const onFrame = (frame: FeedRelayFrame): void => {
    if (!running || !wellFormed(frame)) return;
    if (frame.type === "closed") {
      dropReplies();
      onClosed();
      emit();
      return;
    }
    // A frame proves the subscription open.
    const opened = phase === "subscribing" || phase === "pending";
    if (opened) succeed();
    if (frame.type === "reply_text") {
      onReplyText(frame);
      if (opened) emit();
      return;
    }
    if (frame.type === "heartbeat") received();
    else onEvent(frame);
    emit();
  };

  // ---- attempts ---------------------------------------------------------------------

  const scheduleRetry = (): void => {
    phase = "waiting";
    cancel(retryTimer);
    retryTimer = after(backoff, () => {
      retryTimer = undefined;
      void attempt();
    });
    backoff = Math.min(backoff * 2, BACKOFF_CAP_MS);
  };

  /** The attempt failed: `state` is the bridge's answer, when it gave one. */
  const fail = (state: NotConnected | undefined): void => {
    attemptSeq += 1;
    cancel(settleTimer);
    settleTimer = undefined;
    const answer = state?.state === "unreachable" ? state.answer : undefined;
    if (everLive) setView({ state: "reconnecting", lastUpdated, ...(answer === undefined ? {} : { answer }) });
    else if (state !== undefined) setView(state);
    scheduleRetry();
    emit();
  };

  const succeed = (): void => {
    attemptSeq += 1;
    cancel(settleTimer);
    settleTimer = undefined;
    phase = "open";
    backoff = BACKOFF_INITIAL_MS;
    everLive = true;
    setView({ state: "live" });
    refetchAll();
    emit();
  };

  const onClosed = (): void => {
    if (phase === "subscribing" || phase === "pending") {
      // A close before the feed proved itself is a failed attempt: the backoff keeps growing.
      fail(undefined);
      return;
    }
    if (phase !== "open") return;
    if (everLive) setView({ state: "reconnecting", lastUpdated });
    scheduleRetry();
  };

  /**
   * Whether `lastEventId` still names the same event in the kernel that just
   * answered; resets the ids when it does not. Resolves `true` to go on
   * subscribing, or the attempt's failure (a `NotConnected`, or `undefined`
   * for a failed IPC call). A refusal is not proof of a wipe: the ids are kept.
   * `idsPid` moves only when the row check decided: a refused row read, or a
   * frame that moved `lastEventId` during it, leaves the pid unverified.
   */
  const checkIdSpace = async (mine: number): Promise<true | NotConnected | undefined> => {
    if (lastEventId === 0) return true;
    // These ids now cross a reconnect: from here only a row check that decided
    // names their kernel, never an opportunistic `GET /status` answer.
    idsPid ??= UNVERIFIED;
    const status = await read<StatusBody>({ method: "GET", path: "/status" });
    if (mine !== attemptSeq || !running) return true;
    if (status === undefined) return undefined;
    if (!status.ok) return "connection" in status ? status.connection : true;
    const pid = pidOf(status.body);
    if (pid === undefined || pid === idsPid) return true;
    const last = lastEventId;
    const rows = await read<EventsResponse>({ method: "GET", path: "/events", query: { after: String(last - 1), limit: "1" } });
    if (mine !== attemptSeq || !running) return true;
    if (rows === undefined) return undefined;
    if (!rows.ok) {
      if ("connection" in rows) return rows.connection;
      // Not verified: the next reconnect reads the row again.
      return true;
    }
    const row = Array.isArray(rows.body.events) ? rows.body.events.find((e) => e.id === last) : undefined;
    let seen: EventFrame | TruncatedEventFrame | undefined;
    for (let i = eventLog.length - 1; i >= 0 && seen === undefined; i -= 1) if (eventLog[i]?.id === last) seen = eventLog[i];
    const same =
      row !== undefined &&
      (seen === undefined || (row.kind === seen.kind && (isTruncated(row) || isTruncated(seen) || row.at === seen.at)));
    // `lastEventId` moved while the row was read (a late frame): the check is
    // overtaken, so the ids are kept and the pid stays unverified.
    if (lastEventId !== last) return true;
    idsPid = pid;
    if (!same) {
      lastEventId = 0;
      eventLog = [];
      idSpace += 1;
      emit();
    }
    return true;
  };

  /**
   * The newest events the window keeps, applied as one update. The feed then
   * starts after the last of them. A refusal (an older kernel, a failed read)
   * leaves the id at 0, and the subscribe asks for everything, as before.
   */
  const takeTail = async (mine: number): Promise<void> => {
    const tail = await read<EventsResponse>({ method: "GET", path: "/events/tail", query: { limit: String(eventLogLimit) } });
    if (mine !== attemptSeq || !running || lastEventId !== 0 || tail?.ok !== true || !Array.isArray(tail.body.events)) return;
    let remembered = false;
    for (const frame of tail.body.events) {
      if (frame.type !== "event" || !Number.isSafeInteger(frame.id) || frame.id <= lastEventId || typeof frame.kind !== "string") continue;
      lastEventId = frame.id;
      record(frame);
      remembered = true;
    }
    if (remembered) emit();
  };

  /** One request, `undefined` when the IPC call itself failed. */
  const read = async <R>(req: Parameters<StudioBridge["request"]>[0]): Promise<ApiResult<R> | undefined> => {
    try {
      return await bridge.request<R>(req);
    } catch {
      return undefined;
    }
  };

  const attempt = async (): Promise<void> => {
    if (!running) return;
    attemptSeq += 1;
    const mine = attemptSeq;
    phase = "checking";
    let state: KernelConnectionState;
    try {
      state = await bridge.connection();
    } catch {
      state = { state: "unreachable", reason: "connection_failed" };
    }
    if (mine !== attemptSeq || !running) return;
    if (isNotConnected(state)) {
      fail(state);
      return;
    }
    if (!everLive && view.state !== "connecting") {
      // The kernel answered `GET /status`: whatever stopped it before is no longer true.
      setView({ state: "connecting" });
      emit();
    }
    const checked = await checkIdSpace(mine);
    if (mine !== attemptSeq || !running) return;
    if (checked !== true) {
      fail(checked);
      return;
    }
    if (lastEventId === 0) await takeTail(mine);
    if (mine !== attemptSeq || !running) return;
    phase = "subscribing";
    let subscribed: KernelConnectionState;
    try {
      subscribed = await bridge.feed.subscribe(lastEventId);
    } catch {
      subscribed = { state: "unreachable", reason: "connection_failed" };
    }
    if (mine !== attemptSeq || !running) return;
    if (isNotConnected(subscribed)) {
      fail(subscribed);
      return;
    }
    phase = "pending";
    settleTimer = after(SETTLE_MS, () => {
      settleTimer = undefined;
      if (mine === attemptSeq && phase === "pending") succeed();
    });
  };

  // ---- the store ----------------------------------------------------------------------

  const store: LiveStore = {
    start() {
      if (running) return;
      running = true;
      offFrame = bridge.feed.onFrame(onFrame);
      // Owed reads from before a dispose, and the eager `status`.
      want(slotFor("status").slot);
      for (const slot of slots.values()) if (slot.wanted || slot.data === undefined) want(slot);
      void attempt();
    },

    dispose() {
      if (!running) return;
      running = false;
      epoch += 1;
      attemptSeq += 1;
      phase = "idle";
      offFrame?.();
      offFrame = undefined;
      for (const handle of timers) clearTimer(handle);
      timers.clear();
      dropReplies();
      retryTimer = undefined;
      settleTimer = undefined;
      for (const slot of slots.values()) {
        slot.timer = undefined;
        slot.hasTimer = false;
        slot.inFlight = false;
      }
      bridge.feed.unsubscribe().catch(() => undefined);
      // The feed is no longer followed, so the store is not `live` and every
      // resource reads `stale`. A store that was live is `reconnecting` (it
      // still holds that data and `lastEventId`, and a restart resumes from
      // them); `everLive` is kept for the same reason, so a restarted store's
      // failed attempt also reads `reconnecting`. One never live goes back to
      // `connecting`: a `not_installed` / `unreachable` answer from before is
      // not the kernel's answer now, and a restart asks again.
      setView(everLive ? { state: "reconnecting", lastUpdated } : { state: "connecting" });
      emit();
    },

    load(name) {
      const { slot, created } = slotFor(name);
      if (created) {
        want(slot);
        emit();
      }
    },

    refetch(name) {
      const { slot } = slotFor(name);
      want(slot);
      emit();
    },

    resource<N extends ResourceName>(name: N) {
      return store.getSnapshot().resources.get(name) as ResourceState<ResourceBody<N>> | undefined;
    },

    getSnapshot() {
      snapshot ??= build();
      return snapshot;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    replyText(messageId) {
      return replies.get(messageId)?.text;
    },

    replyWhole(messageId) {
      return replies.get(messageId)?.whole === true;
    },

    subscribeReplies(listener) {
      replyListeners.add(listener);
      return () => {
        replyListeners.delete(listener);
      };
    },
  };
  return store;
}
