// The kernel's loopback HTTP API (AC1-AC3): 127.0.0.1 only, every request
// authenticated with the Keychain bearer token before any routing (bar the
// three GET browser routes of the GitHub App connect flow). Mechanism
// only (invariant 1): it reports state, pulls the kill switch and carries the
// owner's abandon of an unverifiable orphan or (D128) dismiss of an interrupted session, nothing more. Later features add
// routes through their contributions (`FeatureContribution.routes`).
import { held } from "../loop/holds.js";
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import type { ApprovalApplier } from "../approvals/store.js";
import type { AuthControl } from "../auth/choice.js";
import type { AuthHealth, AuthProvider } from "../auth/types.js";
import { localDay } from "../budget/index.js";
import type { ToolCatalogue } from "../features/catalogue.js";
import type { DetectorView } from "../detect/detector.js";
import { UNAUTHENTICATED_ROUTE_PATHS, compileRoutePath, matchRoutePath } from "../features/contribution.js";
import type { ContributedBrowserAnswer, KillSwitchView, OwnedRoute, StatusView } from "../features/contribution.js";
import { awayState, countsAsOwnerSeen, isAwayWrite, markOwnerSeen, seenClientOf } from "../console/away.js";
import { isRunQueueWrite } from "../automate/run-queue.js";
import { isLaneWatchdogWrite } from "../loomwright/lane-watchdog.js";
import { isTokenLimitWrite } from "../budget/token-limits.js";
import { isPlaybookSet } from "../playbooks/drafts.js";
import { isUsageChecksWrite } from "../budget/usage-checks.js";
import { isCapReadWrite } from "../budget/cap-read.js";
import { isWakeStopWrite } from "../loomwright/wake-stop.js";
import { isLaneAnswerWrite } from "../loomwright/lane-view.js";
import { isLaneStopWrite } from "../loomwright/lane-page.js";
import { isLaneTellWrite } from "../loomwright/lane-note.js";
import { isLaneGuardOffWrite } from "../loomwright/lane-guard-off.js";
import { isLaneNetworkRetryWrite } from "../loomwright/lane-network-retry.js";
import { isLaneRecheckWrite } from "../loomwright/lane-recheck.js";
import { isReadyRecheck } from "../loomwright/ready-check.js";
import { isDetectRefresh, isSignInsRead } from "../gui/detect.js";
import { isReadyPull } from "../loomwright/ready-pull.js";
import { isPluginUpdateStart } from "../loomwright/plugin-update.js";
import { isManagerSlotWrite } from "../loomwright/project-crew.js";
import { isPageRunStart } from "../loomwright/run-join.js";
import { isAgentWorkspaceAdd } from "../agents/charter-reach.js";
import { isAgentSettingsWrite } from "../agents/edit.js";
import { isMachineWatchWrite } from "../automate/machine-watch.js";
import { isWrightAccessWrite } from "../brain/access.js";
import { isDiskActionWrite } from "../console/disk.js";
import { isRequirementWrite } from "../console/requirements.js";
import { isDoingAskWrite } from "../loomwright/doing-ask.js";
import { isHealthActionWrite } from "../console/health.js";
import { isKeepAwakeWrite } from "../health/keep-awake.js";
import { isPowerAlertsWrite } from "../health/power-alerts.js";
import { isSetupReviewAsk } from "../console/setup-review.js";
import { isMergeOverlapPolicyWrite } from "../loomwright/merge-overlap.js";
import { isWaveModeWrite } from "../loomwright/wave-mode.js";
import { isMergeModeWrite } from "../loomwright/merge-mode.js";
import { isCleanupModeWrite } from "../loomwright/cleanup-mode.js";
import { isPathListWrite } from "../loomwright/path-lists.js";
import { isWorkspaceWrite } from "../console/workspaces.js";
import { isItemRefreshWrite } from "../loomwright/item-refresh.js";
import { isLaneDefaultWrite } from "../loomwright/lane-default.js";
import { isLaneParallelWrite } from "../loomwright/lane-parallel.js";
import { isAiRoutingWrite } from "../loomwright/ai-routing-write.js";
import { isLaneLimitWrite } from "../automate/lane-slots.js";
import { isStandingAnswerWrite } from "../approvals/standing-answers.js";
import { isApprovalDecideWrite } from "../approvals/routes.js";
import { isVoiceApprovalPath } from "../console/voice-approval.js";
import { isFenceWrite } from "../fence/setting.js";
import { isNotificationsWrite } from "../gui/settings.js";
import { isGatewayWrite } from "../gateway/routes.js";
import type { AwayState } from "../console/away.js";
import { isPaused, pauseOrigin, releasePause } from "../console/pause.js";
import type { PauseOrigin, ReleaseVia } from "../console/pause.js";
import { NO_REF, appendEvent, clip, errorMessage } from "../loop/internal.js";
import type { EventLoop } from "../loop/loop.js";
import type { LoomwrightAdapterStatus } from "../loomwright/active-install.js";
import type { AbandonVia, SessionManager, StopAllOutcome } from "../sessions/manager.js";
import { orphanedSessions } from "../sessions/orphans.js";
import type { OrphanedSession } from "../sessions/orphans.js";
import { SessionError } from "../sessions/types.js";
import type { Store } from "../store/store.js";
import { kernelVersion } from "../version.js";
import { EVENT_FEED_PATH, FEED_MAX_INBOUND_BYTES, handleEventFeed } from "./feed.js";
import { engageKillSwitch, killSwitchState, releaseKillSwitch } from "./kill-switch.js";
import { words } from "../host/words.js";

/** The only address the API ever binds. Not configurable: never `0.0.0.0` or `::`. */
export const API_HOST = "127.0.0.1";

/** `/status` lists at most this many pending queue rows and wake-ups (the counts are complete). */
export const STATUS_LIST_LIMIT = 50;

/** `POST /sessions/<id>/abandon`; the id is checked separately (a safe positive integer). */
const ABANDON_PATH = /^\/sessions\/(\d+)\/abandon$/;

/**
 * Phase 1's routes, as `mergeContributions` reserves them (owner `phase1`): a
 * contributed route whose path overlaps one is refused, whatever its method.
 * Defined beside the other reserved lists (`PHASE1_RESERVED`), which the
 * `studio` CLI reserves too.
 */
export { PHASE1_ROUTES } from "../features/contribution.js";

/**
 * The only paths served without the token, and only as a `GET` to a merged
 * route that declares `unauthenticated: true` (the GitHub App connect flow's
 * browser returns). `mergeContributions` refuses any other unauthenticated
 * route; the server checks the list itself too (defence in depth).
 */
export { UNAUTHENTICATED_ROUTE_PATHS } from "../features/contribution.js";

/** The largest JSON body a contributed route reads; beyond it ⇒ `413 {"error":"body_too_large"}`. */
export const MAX_CONTRIBUTED_BODY_BYTES = 1024 * 1024;

/** The statuses that carry no body (RFC 9110): a contributed route's answer always has a JSON one. */
const BODYLESS_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

/**
 * Whether a contributed route may answer `status`: an integer 200-599 that
 * carries a body. 1xx (informational, never a final answer), 204/205/304 (no
 * body) and anything outside HTTP's range are refused (the route's 500).
 */
function isContributedRouteStatus(status: unknown): boolean {
  return typeof status === "number" && Number.isInteger(status) && status >= 200 && status <= 599 && !BODYLESS_STATUSES.has(status);
}

/**
 * Whether a merged route may be served without the token: it declares
 * `unauthenticated: true`, is a `GET` and sits on exactly one of the listed
 * paths. Checked here as well as at the merge, so a hand-built `OwnedRoute`
 * handed straight to `startApiServer` cannot open any other route.
 */
function isBrowserRoute(route: OwnedRoute): boolean {
  return route.unauthenticated === true && route.method === "GET" && UNAUTHENTICATED_ROUTE_PATHS.includes(route.path);
}

/** The Content-Type of a browser page. */
const HTML_CONTENT_TYPE = "text/html; charset=utf-8";

/**
 * The answer of a route's browser form, checked before anything is written
 * (an invalid one reaches the route's 500, never the socket): the page's HTML
 * with its status, or a `302` to an absolute `http(s)` address with no control
 * characters (no header splitting). Both carry `Referrer-Policy: no-referrer`
 * (a `state` is in the URL; `send` already adds `Cache-Control: no-store`).
 */
function browserReply(browser: ContributedBrowserAnswer, status: number): { readonly text: string; readonly headers: Record<string, string> } {
  const headers = { "Content-Type": HTML_CONTENT_TYPE, "Referrer-Policy": "no-referrer" };
  const answer = (typeof browser === "object" && browser !== null ? browser : {}) as { readonly html?: unknown; readonly redirect?: unknown };
  if (typeof answer.html === "string") return { text: answer.html, headers };
  const location = answer.redirect;
  if (typeof location !== "string") throw new Error("a contributed route answered a browser form that is neither a page nor a redirect");
  if (status !== 302) throw new Error(`a contributed route answered a redirect with status ${String(status)}, not 302`);
  if (/[\u0000-\u001f\u007f]/.test(location)) throw new Error("a contributed route answered a redirect whose address has a control character");
  let parsed: URL;
  try {
    parsed = new URL(location);
  } catch {
    throw new Error("a contributed route answered a redirect that is not an absolute address");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("a contributed route answered a redirect that is not http(s)");
  return { text: "", headers: { ...headers, Location: location } };
}

/**
 * The header the `studio` CLI sends with every request (value `cli`),
 * recorded as the `via` of `POST /sessions/<id>/abandon` (and of a pause that
 * `POST /resume` releases); anything else is `api`. The away setting's seen
 * hook reads it too (D51: a CLI request counts as the owner seen only on the
 * listed owner acts, `countsAsOwnerSeen`). The request is authenticated
 * either way: this only labels the caller.
 */
export const CLIENT_HEADER = "x-studio-client";

export interface ApiServerOptions {
  readonly store: Store;
  /** With `loomwrightStatus` (the real manager has it), `/status` reports the Loomwright adapter's state. */
  readonly sessions: Pick<SessionManager, "stopAll" | "abandonSession"> & Partial<Pick<SessionManager, "loomwrightStatus">>;
  readonly loop: Pick<EventLoop, "start" | "stop"> & Partial<Pick<EventLoop, "nudge">>;
  /** Reported in `/status` (id, account, health); never their secrets. */
  readonly authProviders: readonly AuthProvider[];
  /** The bearer token every request must present. */
  readonly token: string;
  /** Default 0: an OS-assigned port. */
  readonly port?: number;
  /** D321: a port that is already open, by its number among this process's files. Studio's Linux opens it as root. */
  readonly openPort?: number;
  /**
   * Contributed routes, as merged by `mergeContributions` (collisions already
   * refused; each names its contribution as `owner`), matched after the
   * phase 1 routes. Default none.
   */
  readonly routes?: readonly OwnedRoute[];
  /** The kernel-applied actions' applier, passed on every contributed route request (the approvals decision reads it). Default none. */
  readonly approvalApplier?: ApprovalApplier;
  /** The kernel's tool catalogue, passed on every contributed route request as `catalogue` (`GET /agents/:id` groups a member's tools by job with it). Default none. */
  readonly toolCatalogue?: ToolCatalogue;
  /** D143: the machine detector, passed on every contributed route request as `detector` (`GET /detect`). Default none. */
  readonly detector?: DetectorView;
  /**
   * The kernel's whole session manager, passed on every contributed route
   * request as `sessions` (a route that stops or kills one session reads it).
   * Separate from `sessions` above, which phase 1's routes need only two
   * methods of. Default none: the request then carries no `sessions`.
   */
  readonly sessionManager?: SessionManager;
  /**
   * lq8 (D60): stops every kernel-started parallel run's lanes (`stopAllLanes`), called by `POST /stop-all` after the
   * sessions stop; its answer is the `lanes` field of the answer and of `stop_all_completed`. Default none (no lanes).
   */
  readonly stopLanes?: () => Promise<unknown>;
  /** The owner's auth provider controls (D42), passed on every contributed route request as `auth`. Default none. */
  readonly authControl?: AuthControl;
  /**
   * The build's other providers (D42), listed after `authProviders` only in the `StatusView` the Settings route reads,
   * never in `/status`: each `health()` is a Keychain subprocess, and `/status` is polled. Default none.
   */
  readonly otherAuthProviders?: readonly AuthProvider[];
}

export interface ApiServerDeps {
  /** Defaults to `() => new Date()`. */
  readonly now?: () => Date;
  /** The budget day of an instant; must be the budget meter's (default: the host's local day). */
  readonly dayOf?: (at: Date) => string;
  /** When the kernel started, for `uptime_s`. Defaults to the server's start. */
  readonly startedAt?: Date;
  /** Defaults to `process.pid`. */
  readonly pid?: number;
}

export interface ApiServer {
  readonly port: number;
  readonly host: typeof API_HOST;
  /** The listening socket's address (`server.address()`), or `null` once closed. */
  address(): AddressInfo | null;
  /** Stop listening; resolves once in-flight requests are answered. Idempotent. */
  close(): Promise<void>;
}

/** A recorded tool group (H08) a kill could not settle: `session_groups.kill_incomplete_at` set, not resolved. */
export interface UnconfirmedToolGroup {
  readonly pgid: number;
  /** The group leader's executable as last recorded (`ps -o comm=`). */
  readonly command: string;
  readonly kill_incomplete_at: string;
}

/** The `/status` body (AC2). */
export interface StatusBody {
  readonly kernel: { readonly version: string; readonly uptime_s: number; readonly pid: number };
  readonly kill_switch: { readonly engaged: boolean; readonly since: string | null };
  /** Whether the owner paused new work (`POST /pause`), read from the `events` log like the kill switch. */
  readonly paused: boolean;
  /**
   * Who began the current pause (`pauseOrigin`): `owner`, or `away` when the
   * away setting engaged it (D51). Present only while paused (additive: an
   * older CLI ignores it).
   */
  readonly pause_origin?: PauseOrigin;
  /** The owner's away setting with its live state (D51, `awayState`). Present only while the setting is on. */
  readonly away?: AwayState;
  readonly auth: readonly { readonly id: string; readonly account: string | null; readonly health: AuthHealth }[];
  readonly sessions: readonly {
    readonly id: number;
    readonly agent: string | null;
    readonly model: string | null;
    readonly pgid: number | null;
    readonly started_at: string | null;
    readonly status: string;
    /** The session's recorded working directory (`sessions.cwd`, a realpath), or `null` for a row from before migration 15. */
    readonly cwd: string | null;
  }[];
  /**
   * Every session whose group a kill could not confirm gone, whatever its
   * status (a `failed` (`kill_incomplete`) or `failed:auth` row, an
   * `orphaned`, `interrupted` or live one): its CLI's group
   * (`sessions.kill_incomplete_at` set by a kill that gave up or errored), or
   * a process group its tools started (H08: an unsettled `session_groups` row
   * flagged by a kill that gave up or errored, or by a failed `ps`), listed
   * in `tool_groups`. Such a group may still be alive; the reaper retries the
   * kill and clears the flag once the group is gone or proven foreign, and
   * the session leaves the list once no flag is left. An `abandoned` row's
   * tool groups are never signalled again, so they are not listed (abandoning
   * clears the CLI's flag the same way). `kill_incomplete_at` is the CLI's
   * flag, else the earliest tool-group flag. `tool_groups` is present only
   * when non-empty (additive: an older CLI ignores it).
   */
  readonly kill_unconfirmed: readonly {
    readonly id: number;
    readonly agent: string | null;
    readonly status: string;
    readonly pgid: number | null;
    readonly kill_incomplete_at: string;
    readonly tool_groups?: readonly UnconfirmedToolGroup[];
  }[];
  /**
   * Every `orphaned` row (its group may still be the session's and alive),
   * with its latest orphaning reason from the kernel's own events. A
   * `leader_unverified` one stays orphaned until the owner abandons it
   * (`POST /sessions/<id>/abandon`, `studio session abandon <id>`). Additive:
   * an older CLI ignores it.
   */
  readonly orphaned: readonly OrphanedSession[];
  readonly queue: {
    readonly pending: number;
    readonly events: readonly {
      readonly id: number;
      readonly kind: string;
      readonly enqueued_at: string;
      readonly not_before: string | null;
      readonly attempts: number;
    }[];
  };
  readonly wakeups: {
    readonly pending: number;
    readonly items: readonly { readonly id: number; readonly due_at: string; readonly reason: string; readonly task_id: number | null }[];
  };
  readonly tokens_today: { readonly day: string; readonly agents: readonly { readonly agent: string | null; readonly counted_tokens: number }[] };
  readonly cap_state: readonly {
    /**
     * Display text: the live account label of the provider whose `id` is the
     * stored key, else the stored key itself (a row no provider claims).
     */
    readonly account: string;
    /** The stored key: the auth provider id the park belongs to (additive; an older CLI ignores it). */
    readonly provider: string;
    readonly limits: readonly {
      readonly rate_limit_type: string;
      readonly status: string;
      readonly resets_at: string | null;
      readonly utilization: number | null;
      readonly reset_source: string | null;
    }[];
  }[];
  /**
   * The Loomwright adapter's state (D32): the active install with its plugin
   * and contract version and whether its contract has a host switch, or why
   * sessions are refused (`{status: "error", reason, path, message}`), read
   * fresh on every request. A reader that throws is reported as
   * `{status: "error", reason: "status_threw"}`, never a 500. Present whenever
   * the server has a session manager that reports it (additive: an older CLI
   * ignores it).
   */
  readonly loomwright?: LoomwrightAdapterStatus;
}

const UNAUTHORIZED_BODY = JSON.stringify({ error: "unauthorized" });

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(text)),
    "Cache-Control": "no-store",
    // One request per connection: nothing lingers to keep a closing server open.
    Connection: "close",
    ...headers,
  });
  res.end(text);
}

/** The reason phrases a refused upgrade's status line carries. */
const UPGRADE_REFUSALS = {
  400: "Bad Request",
  401: "Unauthorized",
  404: "Not Found",
  405: "Method Not Allowed",
} as const;

/**
 * Answer an upgrade request on its raw socket (it never reaches a
 * `ServerResponse`) with `status` and a JSON body, the same headers `send`
 * writes, then close the socket once the answer is flushed. Never upgraded.
 */
function refuseUpgrade(socket: Duplex, status: keyof typeof UPGRADE_REFUSALS, body: string, headers: Record<string, string> = {}): void {
  const lines = [
    `HTTP/1.1 ${status} ${UPGRADE_REFUSALS[status]}`,
    "Content-Type: application/json; charset=utf-8",
    `Content-Length: ${Buffer.byteLength(body)}`,
    "Cache-Control: no-store",
    "Connection: close",
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
  ];
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  socket.once("finish", () => socket.destroy());
  socket.end(`${lines.join("\r\n")}\r\n\r\n${body}`);
}

/**
 * `Authorization: Bearer <token>` with exactly the kernel's token. Compared in
 * constant time on equal-length buffers; a length mismatch is a plain refusal
 * (no compare). Neither token is ever logged or echoed.
 */
function isAuthorized(req: IncomingMessage, expected: Buffer): boolean {
  const header = req.headers.authorization;
  if (typeof header !== "string") return false;
  const match = /^Bearer ([^\s]+)$/.exec(header);
  if (match === null) return false;
  const presented = Buffer.from(match[1] as string, "utf8");
  if (presented.length !== expected.length) return false;
  return timingSafeEqual(presented, expected);
}

/**
 * The request body, or `undefined` once it passes `limit` bytes: at most
 * `limit` bytes are ever buffered, and the rest of a refused body is drained,
 * unread.
 */
function readBoundedBody(req: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size > limit) {
        req.off("data", onData);
        req.off("end", onEnd);
        req.resume();
        resolve(undefined);
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = (): void => resolve(Buffer.concat(chunks));
    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", reject);
    // A client gone mid-body: never left waiting for an `end` that cannot come.
    req.once("close", () => {
      if (!req.complete) reject(new Error("the request ended before its body"));
    });
  });
}

/**
 * `provider.health(at)` with `readStatus`'s one instant. Providers are total,
 * but a provider that still throws (a test stub, a future provider) reports
 * `error` (`health_threw`), never a 500.
 */
function healthOf(provider: AuthProvider, at: Date): AuthHealth {
  try {
    return provider.health(at);
  } catch {
    // The message is dropped: it could carry Keychain output.
    return { status: "error", reason: "health_threw" };
  }
}

/**
 * The Loomwright adapter's state. The manager's reader never throws, but one
 * that still does (a test stub, a future reader) reports `error`
 * (`status_threw`, with its clipped message), never a 500: the `healthOf`
 * precedent.
 */
function loomwrightOf(read: () => LoomwrightAdapterStatus): LoomwrightAdapterStatus {
  try {
    return read();
  } catch (err) {
    return { status: "error", reason: "status_threw", path: "", message: clip(errorMessage(err)) };
  }
}

function safeAccount(provider: AuthProvider): string | null {
  try {
    return provider.account;
  } catch {
    return null;
  }
}

function count(store: Store, sql: string): number {
  return store.prepare<[], number>(sql).pluck().get() ?? 0;
}

/** An unsettled, flagged tool group of session `s` (the reaper's own retry condition). */
const FLAGGED_TOOL_GROUP = "g.session_id = s.id AND g.kill_incomplete_at IS NOT NULL AND g.resolved_at IS NULL";

/**
 * `StatusBody.kill_unconfirmed`: a flagged CLI group or a flagged, unsettled
 * tool group (H08) of a session not `abandoned` (the reaper's retry set), so
 * the kill switch never reads "stopped" here while a recorded group may live.
 */
function killUnconfirmed(store: Store): StatusBody["kill_unconfirmed"] {
  const rows = store
    .prepare<[], Omit<StatusBody["kill_unconfirmed"][number], "tool_groups">>(
      `SELECT s.id, s.agent, s.status, s.pgid,
              COALESCE(s.kill_incomplete_at,
                       (SELECT MIN(g.kill_incomplete_at) FROM session_groups g WHERE ${FLAGGED_TOOL_GROUP})) AS kill_incomplete_at
         FROM sessions s
        WHERE s.kill_incomplete_at IS NOT NULL
           OR (s.status <> 'abandoned' AND EXISTS (SELECT 1 FROM session_groups g WHERE ${FLAGGED_TOOL_GROUP}))
        ORDER BY s.id`,
    )
    .all();
  const groups = store.prepare<[number], UnconfirmedToolGroup>(
    `SELECT g.pgid, g.leader_command AS command, g.kill_incomplete_at FROM session_groups g JOIN sessions s ON s.id = g.session_id
      WHERE s.id = ? AND s.status <> 'abandoned' AND ${FLAGGED_TOOL_GROUP} ORDER BY g.first_seen, g.pgid`,
  );
  return rows.map((row) => {
    const toolGroups = groups.all(row.id);
    return toolGroups.length === 0 ? row : { ...row, tool_groups: toolGroups };
  });
}

/**
 * Read the `/status` body from the store (AC2). Exported for the CLI's tests
 * and later surfaces. With `loomwrightStatus`, the body always has a
 * `loomwright` field (`loomwrightOf`: never a throw); without it, none.
 */
export function readStatus(
  store: Store,
  authProviders: readonly AuthProvider[],
  at: Date,
  info: { readonly startedAt: Date; readonly pid: number; readonly dayOf: (at: Date) => string },
  loomwrightStatus?: () => LoomwrightAdapterStatus,
): StatusBody {
  const day = info.dayOf(at);
  const capRows = store
    .prepare<
      [],
      { account: string; rate_limit_type: string; status: string; resets_at: string | null; utilization: number | null; reset_source: string | null }
    >("SELECT account, rate_limit_type, status, resets_at, utilization, reset_source FROM cap_state ORDER BY account, rate_limit_type")
    .all();
  // `cap_state.account` holds the provider id (migration 9); the label is looked up for display.
  const capByKey = new Map<string, StatusBody["cap_state"][number]["limits"][number][]>();
  for (const { account: key, ...limit } of capRows) {
    const list = capByKey.get(key) ?? [];
    list.push(limit);
    capByKey.set(key, list);
  }
  const labelOf = (key: string): string => {
    const provider = authProviders.find((p) => p.id === key);
    return (provider === undefined ? null : safeAccount(provider)) ?? key;
  };
  const origin = pauseOrigin(store);
  const away = awayState(store);
  return {
    kernel: {
      version: kernelVersion(),
      uptime_s: Math.max(0, Math.floor((at.getTime() - info.startedAt.getTime()) / 1_000)),
      pid: info.pid,
    },
    kill_switch: killSwitchState(store),
    paused: isPaused(store),
    // Each only when there is something to say: the whole-body pins of an unpaused kernel with the setting off hold.
    ...(origin === null ? {} : { pause_origin: origin }),
    ...(away === undefined ? {} : { away }),
    auth: authProviders.map((p) => ({ id: p.id, account: safeAccount(p), health: healthOf(p, at) })),
    sessions: store
      .prepare<[], StatusBody["sessions"][number]>(
        "SELECT id, agent, model, pgid, started_at, status, cwd FROM sessions WHERE status IN ('starting', 'running') ORDER BY id",
      )
      .all(),
    kill_unconfirmed: killUnconfirmed(store),
    orphaned: orphanedSessions(store),
    queue: {
      pending: count(store, "SELECT count(*) FROM event_queue WHERE status = 'pending'"),
      events: store
        .prepare<[number], StatusBody["queue"]["events"][number]>(
          "SELECT id, kind, enqueued_at, not_before, attempts FROM event_queue WHERE status = 'pending' ORDER BY id LIMIT ?",
        )
        .all(STATUS_LIST_LIMIT),
    },
    wakeups: {
      pending: count(store, "SELECT count(*) FROM wakeups WHERE status = 'pending'"),
      items: store
        .prepare<[number], StatusBody["wakeups"]["items"][number]>(
          "SELECT id, due_at, reason, task_id FROM wakeups WHERE status = 'pending' ORDER BY due_at, id LIMIT ?",
        )
        .all(STATUS_LIST_LIMIT),
    },
    tokens_today: {
      day,
      // D26: counted_tokens = input + output + cache writes; cache reads never count.
      agents: store
        .prepare<[string], StatusBody["tokens_today"]["agents"][number]>(
          "SELECT agent, SUM(counted_tokens) AS counted_tokens FROM budget WHERE day = ? GROUP BY agent ORDER BY agent",
        )
        .all(day),
    },
    cap_state: [...capByKey].map(([key, limits]) => ({ account: labelOf(key), provider: key, limits })),
    ...(loomwrightStatus === undefined ? {} : { loomwright: loomwrightOf(loomwrightStatus) }),
  };
}

/**
 * Start the API on `127.0.0.1:<port>` (default an OS-assigned port).
 *
 * - Every request is authenticated first, whatever its path or method (bar the one exception below):
 *   missing or wrong ⇒ `401 {"error":"unauthorized"}` with
 *   `WWW-Authenticate: Bearer`, so an unauthenticated caller learns nothing
 *   about the routes. Then: unknown path ⇒ 404, wrong method ⇒ 405.
 *   Phase 1 routes ignore request bodies (every answer other than a matched
 *   contributed route drains the body with `req.resume()`, unread).
 *   The one exception: a `GET` without a valid token is served when its
 *   pathname is exactly one of `UNAUTHENTICATED_ROUTE_PATHS` and a merged
 *   route with `unauthenticated: true` matches it (the GitHub App connect
 *   flow's browser returns). A POST or HEAD to those paths, any other path and
 *   every WebSocket upgrade keep the 401. Such a request's body is never read
 *   (drained, the handler's `body` is `undefined`), and its route may answer
 *   the browser form below.
 * - Contributed routes (`options.routes`) match after the phase 1 routes; an
 *   exact path or a `:param` pattern. Their handler gets `{params, query,
 *   body, store, now, killSwitch, serialized}` (the server's store and clock,
 *   a read-only view of the kill switch, and the server's one POST queue,
 *   which phase 1's stop-all, resume and abandon also use), plus `sessions` when the server was
 *   given a `sessionManager` and `approvalApplier` when it was given one,
 *   where `body` is the parsed JSON body (`undefined` when empty):
 *   one over `MAX_CONTRIBUTED_BODY_BYTES` ⇒ `413 {"error":"body_too_large"}`,
 *   malformed JSON ⇒ `400 {"error":"invalid_json"}`, both without calling
 *   the handler. It also gets `origin`, the server's own bound loopback origin
 *   (`http://127.0.0.1:<port>`, from `address()`, never the `Host` header).
 *   It answers `{status, body}`: `body` is sent as JSON
 *   (`undefined` ⇒ `null`; a string ⇒ a JSON string); a throw, a body
 *   `JSON.stringify` cannot serialize, or a `status` that cannot carry that
 *   JSON body (not an integer 200-599, or 204/205/304, which have no body)
 *   ⇒ 500 `{"error":"internal_error"}`, nothing of the answer sent, and one
 *   `route_failed` event (actor `kernel`) naming the contributor, the
 *   route's method and declared path, and the clipped error (the same idiom
 *   as the loop's `due_work_failed`; a failed write never changes the 500).
 *   An unauthenticated route may instead answer `{status, body: null,
 *   browser}`: `browser: {html}` is sent as `text/html; charset=utf-8` with
 *   `status`, `browser: {redirect}` as a `302` with that `Location` (an
 *   absolute http(s) address, `status` 302); both carry `Cache-Control:
 *   no-store` and `Referrer-Policy: no-referrer`. A token-gated route that
 *   answers `browser`, or an invalid one, is the same 500.
 * - `GET /status` ⇒ `StatusBody`. Each provider's `health(at)` reads the
 *   request's one instant; its failures are typed `{status: "error", reason}`
 *   values, and a provider whose `health()` still throws reports
 *   `{status: "error", reason: "health_threw"}`, never a 500. With a session
 *   manager that has `loomwrightStatus`, the body's `loomwright` field is the
 *   adapter's state (a reader that throws ⇒ `status_threw`, never a 500).
 * - `POST /stop-all` ⇒ engage the kill switch (`kill_switch_engaged`), stop
 *   the loop (its current event finishes, no other starts, so a session an
 *   in-flight handler starts is live before the next step), stop every
 *   session, append `stop_all_completed` with each outcome; answers
 *   `{engaged: true, sessions: [...]}`. Repeating it re-runs every step.
 * - `POST /resume` ⇒ when engaged, `kill_switch_released` and `loop.start()`;
 *   and when paused (`POST /pause`, the console's pause part), the pause's
 *   release (`pause_released`, with `via` `cli` when the `CLIENT_HEADER` says
 *   so, else `api`, and the wake of the work it parked); otherwise nothing is
 *   appended. Answers `{engaged: false}`.
 * - `POST /sessions/<id>/abandon` ⇒ `sessions.abandonSession(id, {via})` (an
 *   unverifiable orphan's release, or D128 an interrupted session's Dismiss), with
 *   `via` `cli` when the `CLIENT_HEADER` says so, else `api`. A path that is
 *   not exactly that shape is an unknown path (404); an id that is not a safe
 *   positive integer ⇒ `400 {"error":"invalid_id"}`; no such row ⇒
 *   `404 {"error":"not_found"}`; a refusal ⇒ `409 {"error":"<code>"}` (the
 *   stable `SessionError` code); success ⇒ `{id, status: "abandoned"}`. An
 *   abandon whose client has disconnected by the time its turn comes is
 *   skipped: nothing is written, no event is appended, nothing is answered.
 * - A WebSocket upgrade (Node's `'upgrade'` event, which never reaches the
 *   request handler) is authenticated the same way first: missing or wrong
 *   token ⇒ a raw `401 {"error":"unauthorized"}` with `WWW-Authenticate:
 *   Bearer`, then the socket is closed, never upgraded. Authenticated, only
 *   `GET /events/stream` (`EVENT_FEED_PATH`) is upgraded and handed to
 *   `handleEventFeed` (`./feed.ts`) with the server's store and clock; any
 *   other path ⇒ `404 {"error":"not_found"}` and a wrong method on the feed
 *   path ⇒ `405`, both closed, never upgraded. `close()` terminates every
 *   open feed socket.
 *
 * - The away setting (D51, `../console/away.ts`): just before a 2xx answer to
 *   an authenticated request that is not a `GET` or `HEAD`, the seen hook
 *   (`noteOwnerSeen`) marks the owner seen at the request's arrival when
 *   `countsAsOwnerSeen` says it is an owner act: never a request carrying the
 *   session marker (`x-studio-session`), any of the app's, and the CLI's
 *   (`CLIENT_HEADER` `cli`) only on its listed owner acts. A failed write
 *   never changes the answer. A request carrying the session marker that
 *   would change the away setting or answer its ask (`isAwayWrite`) is
 *   refused `403 {"error":"session_refused"}` before routing, its body unread.
 *
 * The POSTs run one at a time, in arrival order, on one queue
 * (`serialized`); a contributed route's work joins it only when the route
 * runs it through the request's `serialized`.
 */
export async function startApiServer(options: ApiServerOptions, deps: ApiServerDeps = {}): Promise<ApiServer> {
  if (options.token === "") throw new RangeError("the API token must not be empty");
  const expected = Buffer.from(options.token, "utf8");
  const { store, sessions, loop, authProviders } = options;
  const now = deps.now ?? (() => new Date());
  const dayOf = deps.dayOf ?? localDay;
  const startedAt = deps.startedAt ?? now();
  const pid = deps.pid ?? process.pid;
  // Bound: `/status` calls it detached from the manager.
  const loomwrightStatus = sessions.loomwrightStatus?.bind(sessions);
  // Added to every contributed route's request only when the composition built one.
  const applier = options.approvalApplier === undefined ? {} : { approvalApplier: options.approvalApplier };
  // The same: `catalogue` only when the composition built one (`startKernel` passes null when building it failed).
  const catalogued = options.toolCatalogue === undefined ? {} : { catalogue: options.toolCatalogue };
  // The same: `detector` only when the composition built one (D143).
  const detected = options.detector === undefined ? {} : { detector: options.detector };
  // The same: `sessions` only when the composition gave the whole manager.
  const managed = options.sessionManager === undefined ? {} : { sessions: options.sessionManager };
  // The same: `auth` only when the composition wired the auth controls.
  const authed = options.authControl === undefined ? {} : { auth: options.authControl };
  const viewProviders = [...authProviders, ...(options.otherAuthProviders ?? [])];
  // Read-only: a route may read the switch, never engage or release it.
  const killSwitch: KillSwitchView = Object.freeze({ state: () => killSwitchState(store) });
  // Read-only: `/status`'s own helpers, so a provider's `health()` stays the one Keychain read.
  const statusView: StatusView = Object.freeze({
    auth: (at: Date) => viewProviders.map((p) => ({ id: p.id, account: safeAccount(p), health: healthOf(p, at) })),
    loomwright: () => (loomwrightStatus === undefined ? undefined : loomwrightOf(loomwrightStatus)),
  });

  let control: Promise<unknown> = Promise.resolve();
  const serialized = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = control.then(fn, fn);
    control = run.catch(() => undefined);
    return run;
  };

  const stopAll = (): Promise<{ engaged: true; sessions: StopAllOutcome[]; lanes?: unknown }> =>
    serialized(async () => {
      engageKillSwitch(store, now().toISOString());
      await loop.stop();
      const outcomes = await sessions.stopAll();
      // lq8 (D60): the lanes run outside the kernel's sessions; stopped after them, so no coordinator launches another.
      let lanes: unknown;
      if (options.stopLanes !== undefined) {
        try {
          lanes = await options.stopLanes();
        } catch (err) {
          lanes = { error: err instanceof Error ? err.message.split("\n")[0] : String(err) };
        }
      }
      store
        .prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'stop_all_completed', 'api', ?)")
        .run(now().toISOString(), JSON.stringify({ sessions: outcomes, ...(lanes === undefined ? {} : { lanes }) }));
      return { engaged: true, sessions: outcomes, ...(lanes === undefined ? {} : { lanes }) };
    });

  // The owner chose that resume clears a pause too: one request releases both.
  const resume = (via: ReleaseVia): Promise<{ engaged: false }> =>
    serialized(async () => {
      if (killSwitchState(store).engaged) {
        releaseKillSwitch(store, now().toISOString());
        loop.start();
      }
      if (isPaused(store)) releasePause(store, now().toISOString(), via);
      return { engaged: false };
    });

  // `clientGone` is read right before the abandon, with no await in between:
  // an abandon queued behind a slow POST whose client gave up (the CLI's
  // timeout) never runs, so the owner's "did not answer" is never followed by
  // a permanent abandon he was not told about. `undefined` ⇒ skipped.
  const abandon = (
    id: number,
    via: AbandonVia,
    clientGone: () => boolean,
  ): Promise<{ readonly status: number; readonly body: unknown } | undefined> =>
    serialized(async () => {
      if (clientGone()) return undefined;
      try {
        return { status: 200, body: { id, status: sessions.abandonSession(id, { via }) } };
      } catch (err) {
        // Only the stable code: the message is for the kernel's own records.
        if (!(err instanceof SessionError)) throw err;
        if (err.code === "not_found") return { status: 404, body: { error: "not_found" } };
        return { status: 409, body: { error: err.code } };
      }
    });

  // Each route gets the request; only `/resume` reads it (its `via`, as the abandon's).
  const routes: Record<string, { readonly method: string; readonly run: (req: IncomingMessage) => Promise<unknown> }> = {
    "/status": {
      method: "GET",
      run: async () => readStatus(store, authProviders, now(), { startedAt, pid, dayOf }, loomwrightStatus),
    },
    "/stop-all": { method: "POST", run: stopAll },
    "/resume": { method: "POST", run: (req) => resume(req.headers[CLIENT_HEADER] === "cli" ? "cli" : "api") },
  };

  const contributed = (options.routes ?? []).map((route) => ({ route, segments: compileRoutePath(route.path) }));

  /**
   * The away setting's seen hook (D51), called just before a 2xx answer is
   * sent to an authenticated request that arrived at `at`: a `GET` or `HEAD`
   * never counts; otherwise `countsAsOwnerSeen` decides by the request's
   * client (never a marked session's; the app's on any route; the CLI's on
   * its listed owner acts), and `markOwnerSeen` writes only while the setting
   * is on. Fails safe: a failed write never changes the answer.
   */
  const noteOwnerSeen = (req: IncomingMessage, path: string, status: number, at: Date): void => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === undefined) return;
    if (status < 200 || status > 299) return;
    if (!countsAsOwnerSeen(req.method, path, seenClientOf(req.headers))) return;
    try {
      markOwnerSeen(store.dataDir, at);
    } catch {
      // Nothing to add: the owner's answer is the same either way.
    }
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // Headers only: the body is not touched before the caller is authenticated.
    if (!isAuthorized(req, expected)) {
      // The one exception: a GET to one of the listed browser paths that a merged
      // `unauthenticated` route serves. Every other request (a POST or HEAD to
      // one of them included) is the 401, whatever its path.
      const browserUrl = browserUrlOf(req);
      if (browserUrl !== undefined) {
        await handleContributed(req, res, browserUrl, undefined);
        return;
      }
      req.resume();
      send(res, 401, UNAUTHORIZED_BODY, { "WWW-Authenticate": "Bearer" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    // The request's own time: the owner's seen time when it counts (D51).
    const arrived = now();
    if (isAwayWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // A kernel-started session's `studio` call never changes the away setting or answers its ask (D51).
      req.resume();
      send(res, 403, { error: "session_refused", message: "the away setting is the owner's: a session can't change it or answer its ask" });
      return;
    }
    if (isGatewayWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D77: Remote mode and the gateway's timer are the owner's; a kernel-started session never sets them (it may only propose).
      req.resume();
      send(res, 403, { error: "session_refused", message: "the messaging gateway's settings are the owner's: a session can't change them" });
      return;
    }
    if (isRunQueueWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // lq1 (D55): the run queue's order, limit and removals are the owner's; a kernel-started session never sets them.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the run queue is the owner's: a session can't reorder it, change its limit or remove a run" });
      return;
    }
    if (isLaneWatchdogWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D87: the lane watchdog's period and action are the owner's policy (invariant 1); Wright may only propose them.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the lane watchdog's setting is the owner's: a session can't change it (Wright may propose one)" });
      return;
    }
    if (isPowerAlertsWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D222: when the owner hears of the battery is theirs to set.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the battery alerts are the owner's setting: a session can't change them" });
      return;
    }
    if (isSetupReviewAsk(req.method, path) && seenClientOf(req.headers) === "session") {
      // D225: the changed setup lines are untrusted text for the owner's eyes; a session learns only that a change waits.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the setup review is the owner's: a session can only learn that a setup change waits" });
      return;
    }
    if (isKeepAwakeWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D222: only the owner keeps the Mac awake.
      req.resume();
      send(res, 403, { error: "session_refused", message: "keep awake is the owner's choice: a session can't change it" });
      return;
    }
    if (isWakeStopWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D162: the repeat-wake limit is the owner's policy (invariant 1); Wright may only propose one.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the repeat-wake limit is the owner's: a session can't change it (Wright may propose one)" });
      return;
    }
    if (isUsageChecksWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D161: the usage checks and their alerts are the owner's (invariant 1); Wright may only propose values in a draft.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the usage checks are the owner's: a session can't set them or act on an alert (Wright may propose values)" });
      return;
    }
    if (isTokenLimitWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D327: a session never lets itself go on past a limit, changes what one does, or takes a suggested number.
      req.resume();
      send(res, 403, { error: "session_refused", message: "a token limit is the owner's: a session can't change it, what it does or its stop" });
      return;
    }
    if (isPlaybookSet(req.method, path) && seenClientOf(req.headers) === "session") {
      req.resume();
      send(res, 403, { error: "session_refused", message: "a playbook's values set here are the owner's: a session can't set them (kernel_playbook_update proposes one)" });
      return;
    }
    if (isCapReadWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D166: a usage read spends the owner's limit, so only the owner starts one.
      req.resume();
      send(res, 403, { error: "session_refused", message: "a usage read is the owner's: a session can't start one" });
      return;
    }
    if (isAgentWorkspaceAdd(req.method, path) && seenClientOf(req.headers) === "session") {
      // D115: a crew member's charter workspaces are the owner's; a kernel-started session (the member included) never widens them.
      req.resume();
      send(res, 403, { error: "session_refused", message: "a crew member's workspaces are the owner's to add: a session can't widen a charter" });
      return;
    }
    if (isAgentSettingsWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D198: an agent's settings are the owner's; an LLM never changes its own permissions, or another member's (invariant 3).
      req.resume();
      send(res, 403, { error: "session_refused", message: "an agent's settings are the owner's: a session can't change them (Wright may propose an update)" });
      return;
    }
    if (isPageRunStart(req.method, path) && seenClientOf(req.headers) === "session") {
      // D170: a page /automate start may join the checkout's live run, which is the owner's own action alone.
      req.resume();
      send(res, 403, { error: "session_refused", message: "starting /automate from the page is the owner's: a session can't start one or add to a running run" });
      return;
    }
    if (isManagerSlotWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // lq2 (D56): a project's Manager slot is the owner's; a kernel-started session (the Manager included) never sets it.
      req.resume();
      send(res, 403, { error: "session_refused", message: "a project's Manager is the owner's to assign: a session can't set it" });
      return;
    }
    if (isMachineWatchWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D70: the machine watch and its watcher are the owner's; a kernel-started session (the watcher included) never sets them.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the machine watch is the owner's to set: a session can't name a watcher or turn it on" });
      return;
    }
    if (isWrightAccessWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D217: what Wright may see is the owner's to give; a kernel-started session (Wright included) may only ask on a card.
      req.resume();
      send(res, 403, { error: "session_refused", message: "what Wright may see is the owner's to set: a session can only ask for it" });
      return;
    }
    if (isMergeOverlapPolicyWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D80: a project's merge-overlap policy is the owner's; a kernel-started session (Wright, the Manager) may only propose it.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the merge-overlap policy is the owner's to save: a session can only propose a value" });
      return;
    }
    if (isStandingAnswerWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D120: a standing answer is the owner's policy; a kernel-started session (the Manager included) never sets or undoes one.
      req.resume();
      send(res, 403, { error: "session_refused", message: "a standing answer is the owner's to set or undo: a session can't make its own answers standing" });
      return;
    }
    if (isWaveModeWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D99: a project's wave PR setting is the owner's; a kernel-started session (Wright, the Manager) may only propose it.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the wave PR setting is the owner's to set: a session can only propose a value" });
      return;
    }
    if (isAiRoutingWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D147: a project's AI routing and its provider grants are the owner's; a kernel-started session may only propose them.
      req.resume();
      send(res, 403, { error: "session_refused", message: "a project's AI routing is the owner's to change: a session can only propose it" });
      return;
    }
    if (isMergeModeWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D119: a project's merge setting is the owner's; a kernel-started session (Wright, the Manager) may only propose it.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the merge setting is the owner's to set: a session can only propose a value" });
      return;
    }
    if (isCleanupModeWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D151: a project's close-out cleanup setting is the owner's; a kernel-started session (Wright, the Manager) may only propose it.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the cleanup setting is the owner's to set: a session can only propose a value" });
      return;
    }
    if (isPathListWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D172: a project's risk path list and append-only file list are the owner's; a kernel-started session may only propose one.
      req.resume();
      send(res, 403, { error: "session_refused", message: "this list is the owner's to set: a session can only propose one" });
      return;
    }
    if (isLaneDefaultWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D175: a project's lanes-at-once default is the owner's; a kernel-started session may only propose a count.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the lanes-at-once default is the owner's to set: a session can only propose a value" });
      return;
    }
    if (isWorkspaceWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D313: which projects are saved is the owner's; a kernel-started session never adds, removes or brings one back.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the saved projects are the owner's, in Settings: a session can't add, remove or bring back one" });
      return;
    }
    if (isItemRefreshWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D193: keeping a project's item list fresh is the owner's switch; a kernel-started session may only propose it.
      req.resume();
      send(res, 403, { error: "session_refused", message: "keeping the item list fresh is the owner's to turn on: a session can only propose it" });
      return;
    }
    if (isLaneParallelWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D175: changing a live run's lanes at once is the owner's; a kernel-started session may only propose a count.
      req.resume();
      send(res, 403, { error: "session_refused", message: "changing a run's lanes at once is the owner's: a session can only propose a count" });
      return;
    }
    if (isFenceWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D235: the fence around the owner's keys is the owner's alone.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the fence is the owner's to turn on or off: a session can't" });
      return;
    }
    if (isNotificationsWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D313: whether Studio may show pop-ups is the owner's alone.
      req.resume();
      send(res, 403, { error: "session_refused", message: "notifications are the owner's to turn on or off: a session can't" });
      return;
    }
    if (isVoiceApprovalPath(path) && seenClientOf(req.headers) === "session") {
      // D243: approving by voice, its switch and what it reads out are the owner's alone.
      req.resume();
      send(res, 403, { error: "session_refused", message: "approval by voice is the owner's: a session can't use it, turn it on or see it" });
      return;
    }
    if (isLaneLimitWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D119: the machine's lane limit is the owner's; a kernel-started session may only propose it.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the lane limit is the owner's to set: a session can only propose a value" });
      return;
    }
    if (isHealthActionWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D70, D303: a kill, a run hold or the stuck minutes is the owner's command from System health; a kernel-started session never sends one.
      req.resume();
      send(res, 403, { error: "session_refused", message: "kill, hold and the minutes before a process looks stuck are the owner's, from System health: a session can't send them" });
      return;
    }
    if (isDiskActionWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D133: a disk cleanup is the owner's command from the disk page; a kernel-started session never asks for one.
      req.resume();
      send(res, 403, { error: "session_refused", message: "a disk cleanup is the owner's command from the disk page: a session can't ask for one" });
      return;
    }
    if (isDoingAskWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D287: a model's view of how Loomwright is doing is the owner's press; a session never spends on one.
      req.resume();
      send(res, 403, { error: "session_refused", message: "asking a model for its view is the owner's press: a session can't start or stop one" });
      return;
    }
    if (isRequirementWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D135: a requirements conversation is the owner's, from the Requirements tab; a kernel-started session never starts or answers one.
      req.resume();
      send(res, 403, { error: "session_refused", message: "a requirements conversation is the owner's, from the Requirements tab: a session can't start or answer one" });
      return;
    }
    if (isLaneAnswerWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // lq8 (D60): a lane's question is the owner's to answer from the page; a kernel-started session never answers it here.
      req.resume();
      send(res, 403, { error: "session_refused", message: "a lane's question is the owner's to answer: a session can't answer it through this route" });
      return;
    }
    if (isLaneStopWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // The owner's Stop on one lane from the Lanes page; a kernel-started session never stops a lane through this route.
      req.resume();
      send(res, 403, { error: "session_refused", message: "stopping a lane from the Lanes page is the owner's: a session can't stop a lane through this route" });
      return;
    }
    if (isLaneTellWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // The owner's note to a parked lane from the Lanes page; a kernel-started session never relaunches a lane through this route.
      req.resume();
      send(res, 403, { error: "session_refused", message: "telling a lane something from the Lanes page is the owner's: a session can't send a lane a note through this route" });
      return;
    }
    if (isLaneGuardOffWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D156: lifting Loomwright's test-integrity guard for one relaunch is the owner's explicit yes alone; a kernel-started
      // session (the Manager included) never reaches it.
      req.resume();
      send(res, 403, { error: "session_refused", message: "relaunching a lane with the test-integrity guard off is the owner's: a session can't do it through this route" });
      return;
    }
    if (isLaneNetworkRetryWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D163: relaunching a lane parked on the network is the owner's Retry; a kernel-started session never relaunches a
      // lane through this route (Loomwright's own merge watcher does the automatic retries).
      req.resume();
      send(res, 403, { error: "session_refused", message: "retrying a lane stopped on the network is the owner's: a session can't relaunch a lane through this route" });
      return;
    }
    if (isLaneRecheckWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D174: re-draining a parked lane's moved PR is the owner's press; Wright, the Manager and every other
      // kernel-started session never relaunch a lane through this route.
      req.resume();
      send(res, 403, { error: "session_refused", message: "re-checking a lane's PR is the owner's: a session can't relaunch a lane through this route" });
      return;
    }
    if (isReadyRecheck(req.method, path) && seenClientOf(req.headers) === "session") {
      // D61: "Check again" reads GitHub on the owner's click; a kernel-started session reads the cached check (GET) only.
      req.resume();
      send(res, 403, { error: "session_refused", message: "Check again is the owner's: a session can read the Ready check but not ask GitHub again" });
      return;
    }
    if (isDetectRefresh(req.method, path) && seenClientOf(req.headers) === "session") {
      // D143: a fresh machine reading starts a login shell and an idle SDK session per ready provider, on the owner's
      // click only; a session reads the cached reading (GET /detect).
      req.resume();
      send(res, 403, { error: "session_refused", message: `Check again is the owner's: a session can read what this ${words().computer} has but not read it again` });
      return;
    }
    if (isSignInsRead(req.method, path) && seenClientOf(req.headers) === "session") {
      // D201: this asks xAI and Cursor whether the owner is signed in: the owner's page only.
      req.resume();
      send(res, 403, { error: "session_refused", message: "the sign-in check is the owner's: a session can't ask other AI tools who is signed in" });
      return;
    }
    if (isReadyPull(req.method, path) && seenClientOf(req.headers) === "session") {
      // D72: the Ready check's Pull moves the checkout's base branch on the owner's click only.
      req.resume();
      send(res, 403, { error: "session_refused", message: "Pull is the owner's: a session can read the Ready check but not pull the checkout" });
      return;
    }
    if (isApprovalDecideWrite(req.method, path) && seenClientOf(req.headers) === "session") {
      // D65: an approval is the owner's to decide, so `decided_by: owner` is never a session's (the Manager included,
      // which answers a run's question only through its own tool, recorded by name).
      req.resume();
      send(res, 403, { error: "session_refused", message: "an approval is the owner's to decide: a session can't decide it" });
      return;
    }
    if (isPluginUpdateStart(req.method, path) && seenClientOf(req.headers) === "session") {
      // D62: Update Loomwright changes the user-scope plugin install on the owner's click only; a session reads its view (GET).
      req.resume();
      send(res, 403, { error: "session_refused", message: "Update Loomwright is the owner's: a session can read the versions but not start an update, set its switch or hold" });
      return;
    }
    const abandonMatch = ABANDON_PATH.exec(path);
    if (abandonMatch !== null) {
      req.resume();
      if (req.method !== "POST") {
        send(res, 405, { error: "method_not_allowed" }, { Allow: "POST" });
        return;
      }
      const id = Number(abandonMatch[1]);
      if (!Number.isSafeInteger(id) || id < 1) {
        send(res, 400, { error: "invalid_id" });
        return;
      }
      const via: AbandonVia = req.headers[CLIENT_HEADER] === "cli" ? "cli" : "api";
      // Not `req.destroyed` or the request's 'close': both fire once the
      // (ignored) body is read, with the client still waiting. The socket and
      // the response only close when the connection does.
      const answer = await abandon(id, via, () => req.socket.destroyed || res.closed);
      if (answer !== undefined) {
        noteOwnerSeen(req, path, answer.status, arrived);
        send(res, answer.status, answer.body);
      }
      return;
    }
    const route = Object.hasOwn(routes, path) ? routes[path] : undefined;
    if (route === undefined) {
      await handleContributed(req, res, url, arrived);
      return;
    }
    req.resume();
    if (req.method !== route.method) {
      send(res, 405, { error: "method_not_allowed" }, { Allow: route.method });
      return;
    }
    const answered = await route.run(req);
    noteOwnerSeen(req, path, 200, arrived);
    send(res, 200, answered);
  };

  /**
   * The parsed URL of a request that may be served without the token, else
   * `undefined`: method exactly `GET`, pathname exactly on the list, and a
   * merged route that is a browser route matching it. A URL that cannot be
   * parsed is simply not one (the caller gets the 401).
   */
  const browserUrlOf = (req: IncomingMessage): URL | undefined => {
    if (req.method !== "GET") return undefined;
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      return undefined;
    }
    if (!UNAUTHENTICATED_ROUTE_PATHS.includes(url.pathname)) return undefined;
    const parts = url.pathname.slice(1).split("/");
    const served = contributed.some(({ route, segments }) => isBrowserRoute(route) && matchRoutePath(segments, parts) !== undefined);
    return served ? url : undefined;
  };

  /**
   * A contributed route (after the phase 1 routes): 404 / 405 drain the body;
   * only a match reads it. `arrived` is an authenticated request's time (its
   * answer may mark the owner seen, `noteOwnerSeen`); an unauthenticated one
   * (`arrived` undefined, which only reaches here through `browserUrlOf`)
   * matches browser routes only, never reads its body (drained with
   * `req.resume()`, so a handler's `body` is always `undefined`), cannot reach
   * a 404 or 405 and never marks anyone seen.
   */
  const handleContributed = async (req: IncomingMessage, res: ServerResponse, url: URL, arrived: Date | undefined): Promise<void> => {
    const authenticated = arrived !== undefined;
    const parts = url.pathname.slice(1).split("/");
    const matches = contributed.flatMap(({ route, segments }) => {
      if (!authenticated && !isBrowserRoute(route)) return [];
      const params = matchRoutePath(segments, parts);
      return params === undefined ? [] : [{ route, params }];
    });
    const match = matches.find((m) => m.route.method === req.method);
    if (match === undefined) {
      req.resume();
      if (matches.length === 0) send(res, 404, { error: "not_found" });
      else send(res, 405, { error: "method_not_allowed" }, { Allow: [...new Set(matches.map((m) => m.route.method))].join(", ") });
      return;
    }
    let body: unknown;
    if (authenticated) {
      const raw = await readBoundedBody(req, MAX_CONTRIBUTED_BODY_BYTES);
      if (raw === undefined) {
        send(res, 413, { error: "body_too_large" });
        return;
      }
      if (raw.length > 0) {
        try {
          body = JSON.parse(raw.toString("utf8"));
        } catch {
          send(res, 400, { error: "invalid_json" });
          return;
        }
      }
    } else {
      // Never read or parsed: nothing from an unauthenticated caller reaches the handler.
      req.resume();
    }
    // Always from the server's own bound address, never the `Host` header (a caller controls it).
    const bound = server.address();
    const origin = typeof bound === "object" && bound !== null ? { origin: `http://${API_HOST}:${bound.port}` } : {};
    const query: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const [key, value] of url.searchParams) query[key] = value;
    let status: number;
    let text: string;
    let extra: Record<string, string> | undefined;
    try {
      const { status: answered, body: answerBody, browser } = await held(`${match.route.method} ${match.route.path}`, () => match.route.handler({
        params: match.params,
        query,
        body,
        store,
        now,
        caller: { client: seenClientOf(req.headers) },
        killSwitch,
        status: statusView,
        serialized,
        nudge: () => loop.nudge?.(),
        ...origin,
        ...managed,
        ...applier,
        ...catalogued,
        ...detected,
        ...authed,
      }));
      // The seam's body is JSON: serialized here, so a string answers a JSON
      // string (`send` writes a string as already-serialized text, phase 1's use).
      // Checked before anything is written: an invalid status reaches the 500 path,
      // never `writeHead` (which would close the socket on a 1xx or send a 204's
      // Content-Length with no body).
      if (!isContributedRouteStatus(answered)) throw new Error(`a contributed route answered status ${String(answered)}, which cannot carry a JSON body`);
      if (browser !== undefined) {
        // The non-JSON form is for the unauthenticated routes only: a token-gated one is the 500.
        if (!isBrowserRoute(match.route)) throw new Error("a token-gated contributed route answered the browser form, which only an unauthenticated route may");
        const reply = browserReply(browser, answered);
        status = answered;
        text = reply.text;
        extra = reply.headers;
        // `send` writes a string as already-serialized text: a page as it is.
      } else {
        const json = JSON.stringify(answerBody ?? null) as string | undefined;
        if (json === undefined) throw new Error("a contributed route answered a body that is not JSON");
        status = answered;
        text = json;
      }
    } catch (err) {
      // The client gets only `internal_error`; the cause goes to the daemon's own record.
      recordRouteFailure(match.route, err);
      throw err;
    }
    if (arrived !== undefined) noteOwnerSeen(req, url.pathname, status, arrived);
    send(res, status, text, extra);
  };

  /**
   * One `route_failed` row naming the contributor, the route (its declared
   * pattern, never the request's path) and the clipped error. Fails safe: a
   * failed write (the store failing or already closed) never changes the 500.
   */
  const recordRouteFailure = (route: OwnedRoute, err: unknown): void => {
    try {
      appendEvent(
        store,
        "route_failed",
        NO_REF,
        { contributor: route.owner, method: route.method, path: route.path, error: clip(errorMessage(err)) },
        now().toISOString(),
      );
    } catch {
      // Nothing to add: the answer is the 500 either way.
    }
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      // No error text: it is never needed by a caller and could carry anything.
      if (!res.headersSent) send(res, 500, { error: "internal_error" });
      else res.destroy();
    });
  });

  // The live feed. `noServer`: the upgrade is authenticated and its path
  // checked below before `ws` ever sees the request.
  const feed = new WebSocketServer({ noServer: true, maxPayload: FEED_MAX_INBOUND_BYTES });
  const feedContext = { store, now };
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // A client gone mid-answer must not throw out of the server (an unhandled 'error').
    socket.on("error", () => socket.destroy());
    // Headers only, as for every request: nothing is upgraded before the caller is authenticated.
    if (!isAuthorized(req, expected)) {
      refuseUpgrade(socket, 401, UNAUTHORIZED_BODY, { "WWW-Authenticate": "Bearer" });
      return;
    }
    let path: string;
    try {
      path = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      refuseUpgrade(socket, 400, JSON.stringify({ error: "bad_request" }));
      return;
    }
    if (path !== EVENT_FEED_PATH) {
      refuseUpgrade(socket, 404, JSON.stringify({ error: "not_found" }));
      return;
    }
    if (req.method !== "GET") {
      refuseUpgrade(socket, 405, JSON.stringify({ error: "method_not_allowed" }), { Allow: "GET" });
      return;
    }
    // `ws` validates the handshake itself (a bad key or version ⇒ 400, closed).
    feed.handleUpgrade(req, socket, head, (ws) => {
      // A malformed client frame is an 'error' on the WebSocket; with no
      // listener it would be thrown and take the daemon down. Drop the client.
      ws.on("error", () => ws.terminate());
      try {
        const served = handleEventFeed(ws, req, feedContext);
        if (served instanceof Promise) served.catch(() => ws.terminate());
      } catch {
        ws.terminate();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => reject(err);
    server.once("error", onError);
    const up = (): void => {
      server.off("error", onError);
      resolve();
    };
    if (options.openPort === undefined) server.listen(options.port ?? 0, API_HOST, up);
    else server.listen({ fd: options.openPort }, up);
  });

  const address = server.address() as AddressInfo;
  let closing: Promise<void> | undefined;
  return {
    port: address.port,
    host: API_HOST,
    address: () => server.address() as AddressInfo | null,
    close(): Promise<void> {
      closing ??= new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
        // An upgraded socket is no longer an HTTP request: nothing would end
        // it, so an open feed socket would keep `server.close` from resolving.
        for (const client of feed.clients) client.terminate();
        feed.close();
      });
      return closing;
    },
  };
}
