// The main process's connection to the kernel's loopback API. It asks a `KernelPlace` (`kernel-place.ts`) where the
// kernel is and for its token, in that order, and connects only to 127.0.0.1 (a constant, never a setting). The kernel
// is alive when it answers with that token, on any place.
//
// The place hands the token to this module and it goes no further: never logged, never put in an error, and never in
// anything returned to the bridge. The renderer asks through `window.api`; the main process makes every call (D10,
// invariant 3).
import WebSocket from "ws";
import { contractPath } from "../src/api/contract-path";
import type { ApiRequest, ApiResult, FeedRelayFrame, FeedServerFrame, KernelConnectionState, KernelUnreachableReason } from "../src/api/contract";
import type { KernelPlace, KernelWhere, NoKernel } from "./kernel-place";

/** The only address the app ever connects to. Not configurable. */
export const API_HOST = "127.0.0.1";

/** One API call's deadline. */
export const REQUEST_TIMEOUT_MS = 10_000;

/**
 * The deadline of the few calls the kernel answers only after slow work it must finish, each step under its own kernel
 * timeout (`kernel/src/loomwright/attempt-leftovers.ts`, `attempt-branch.ts`). The Discard plan (23s) runs Loomwright's
 * janitor report (up to 120 s; 36 s in the 2026-11-28 real run) and `git ls-remote` (up to 30 s). The Discard recomputes
 * that plan, then runs janitor `act` and a fresh report (up to 120 s each; 69 s together in the real run) and the
 * branch deletes. A 10 s deadline would report "couldn't reach the kernel" while the kernel goes on and discards, so
 * these get a bound above the sum of the kernel's own timeouts.
 */
export const LONG_REQUEST_TIMEOUT_MS = 600_000;

/**
 * The contract routes (`"<METHOD> <path>"`) that get `LONG_REQUEST_TIMEOUT_MS`. A lane's Stop: Loomwright's
 * `lane-remove --stop` may take 180 s, and at 10 s the page said the kernel took too long while the stop was working
 * (live 2026-12-25). D116: Tell this lane too. The kernel
 * reads the lane's state, then runs Loomwright's `lane-launch` under its own 180 s timeout; on 2026-12-16 at about 90%
 * kernel CPU one took 16 s, the 10 s deadline said "the kernel took too long to answer", and the note was queued.
 * D156's guard-off relaunch and D163's network Retry run the same `lane-launch`. So does Continue on a lane the owner
 * stopped (D208). D225: the setup review's lines come from a fresh read, 26 s for this repository on 2026-12-27, under
 * the kernel's own 120 s limit. D240: Retire and "Try closing again" run Loomwright's close, which may take 300 s
 * (`kernel/src/gui/paused-runs.ts`); at 10 s the card said nothing was retired while the kernel went on to retire it.
 * D320: a Yahoo connect signs in at Yahoo's servers, and a network that blocks them silently is known only after 20 s; a
 * Disconnect waits for a connect that is under way.
 * D342: a delete in Frame's Library asks Frame about each film it names, each up to 15 s, and starts on nothing more
 * after 300 s (`START_UNTIL_MS` in `kernel/src/gui/frame-trash.ts`). A move asks Frame once, up to 15 s.
 * The kill switch too: it stops each session, then each lane under Loomwright's own 180 s limit, and its answer says what
 * could not be stopped.
 */
export const LONG_REQUEST_ROUTES: ReadonlySet<string> = new Set(["POST /stop-all", "GET /automate/paused-runs/:run_id/discard-plan", "POST /automate/paused-runs/:run_id/discard", "POST /automate/paused-runs/:run_id/retire", "POST /automate/paused-runs/:run_id/close", "POST /loomwright/workspaces/:id/lanes/tell", "POST /loomwright/workspaces/:id/lanes/stop", "POST /loomwright/workspaces/:id/lanes/continue", "POST /loomwright/workspaces/:id/lanes/guard-off-relaunch", "POST /loomwright/workspaces/:id/lanes/network-retry", "POST /loomwright/setup-review/lines", "POST /loomwright/setup-cards/:id/open", "POST /loomwright/setup-cards/:id/approve", "POST /loomwright/approved-setup/open", "POST /loomwright/approved-setup/turn-off", "POST /connectors/yahoo/connect", "POST /connectors/yahoo/disconnect", "POST /connectors/yahoo/password-deleted", "POST /frame/library/delete", "PUT /frame/library/place", "POST /frame/approve", "POST /frame/finish", "GET /frame/makers"]);

/**
 * The deadline of the lane reads, which run Loomwright's `lane-status` (and `--inbox`) and read every lane's process
 * and logs. Measured on 2026-12-10 against the live kernel at load 55 to 78 on 12 CPUs: `GET …/lanes/:run_id` took 7 s
 * to 48 s and `GET …/lanes` 8 s to 11 s, while `lane-status --json` alone took 4 s. At 10 s the page read "the kernel
 * could not be reached" while the kernel was answering, then showed an old read; these reads get room to finish.
 */
export const SLOW_READ_TIMEOUT_MS = 60_000;

/**
 * The contract routes (`"<METHOD> <path>"`) that get `SLOW_READ_TIMEOUT_MS`. The health reads answer from the
 * kernel's cached sample once there is one; only the first, which waits for `machine-health.sh` (up to its 30 s
 * limit), needs the room: measured 2026-12-12 at load 15 to 20 on 12 CPUs, `GET /health` took 10 s to 13 s.
 * D345: before a clip plays the kernel reads the whole file, which may have 4 GB.
 * D201: the sign-in check looks for the tools, then gives each up to 20 s to answer.
 */
export const SLOW_READ_ROUTES: ReadonlySet<string> = new Set(["GET /loomwright/workspaces/:id/lanes", "GET /loomwright/workspaces/:id/lanes/:run_id", "GET /health", "GET /health/summary", "GET /detect/sign-ins", "POST /detect/sign-ins/refresh", "GET /frame/clip/:key"]);

/** How long the kernel gets to answer whether it is still there, after a call lost its connection. */
const STILL_THERE_TIMEOUT_MS = 2_000;
/** As the kernel makes it. */
export const CLIP_KEY = /^[0-9a-f]{32}$/;
const TOKEN_SHAPE = /^[0-9a-f]{64}$/;

export interface KernelConnectionDeps {
  readonly place: KernelPlace;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  /** The deadline of a `LONG_REQUEST_ROUTES` call. Defaults to `LONG_REQUEST_TIMEOUT_MS`. */
  readonly longTimeoutMs?: number;
  /** The deadline of a `SLOW_READ_ROUTES` call. Defaults to `SLOW_READ_TIMEOUT_MS`. */
  readonly slowReadTimeoutMs?: number;
  /** A diagnostic line (never a token, never a response body). Defaults to nothing. */
  readonly log?: (line: string) => void;
  /** The feed's socket. Defaults to `ws`. */
  readonly openSocket?: (url: string, headers: Readonly<Record<string, string>>) => FeedSocket;
}

/** The part of a `ws` socket the feed relay uses. */
export interface FeedSocket {
  on(event: "open", listener: () => void): unknown;
  on(event: "message", listener: (data: unknown) => void): unknown;
  on(event: "close", listener: (code: number, reason: unknown) => void): unknown;
  on(event: "error", listener: (err: unknown) => void): unknown;
  send(data: string): void;
  close(): void;
}

export interface FeedHandle {
  close(): void;
}

export interface KernelConnection {
  /** Where the kernel is, checked fresh (the place, its token, then `GET /status`). */
  connection(): Promise<KernelConnectionState>;
  /** One call through the contract. Never returns the token. */
  request(req: ApiRequest): Promise<ApiResult<unknown>>;
  /** One call to `/voice-approval` (D243), which isn't in the contract: the window can't make it, only the main process. */
  voiceApproval(method: "GET" | "PUT" | "POST", path: string, body?: unknown): Promise<ApiResult<unknown>>;
  /** A piece of a clip from byte `from` on (D345). Not in the contract either. */
  clipPart(key: string, from: number): Promise<ApiResult<unknown>>;
  /** The feed: `subscribe` from `after`, each server frame and the close passed to `onFrame`. */
  openFeed(after: number, onFrame: (frame: FeedRelayFrame) => void): Promise<{ readonly state: KernelConnectionState; readonly handle?: FeedHandle }>;
}

/** Start a connection over `deps`. Holds no state between calls: every call asks the place again. */
export function createKernelConnection(deps: KernelConnectionDeps): KernelConnection {
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const longTimeoutMs = deps.longTimeoutMs ?? LONG_REQUEST_TIMEOUT_MS;
  const slowReadTimeoutMs = deps.slowReadTimeoutMs ?? SLOW_READ_TIMEOUT_MS;
  /** A call's deadline by its route. */
  const deadlineOf = (route: string): number => (LONG_REQUEST_ROUTES.has(route) ? longTimeoutMs : SLOW_READ_ROUTES.has(route) ? slowReadTimeoutMs : timeoutMs);
  const log = deps.log ?? (() => undefined);
  const openSocket =
    deps.openSocket ?? ((url: string, headers: Readonly<Record<string, string>>): FeedSocket => new WebSocket(url, { headers: { ...headers } }) as unknown as FeedSocket);

  const unreachable = (reason: KernelUnreachableReason): Extract<NoKernel, { readonly state: "unreachable" }> => {
    log(`kernel unreachable: ${reason}`);
    return { state: "unreachable", reason };
  };

  /** The place, then its token: the port and the token, or why not. */
  const locate = async (): Promise<{ readonly port: number; readonly token: string } | NoKernel> => {
    const { place } = deps;
    let found: KernelWhere;
    try {
      found = await place.where();
    } catch {
      // The error is dropped: it would otherwise cross the bridge as it is.
      return unreachable("api_info_unreadable");
    }
    // Rebuilt field by field: whatever else a place put in its answer never reaches the bridge.
    if (found.state === "not_installed") return { state: "not_installed", dataDir: found.dataDir };
    if (found.state === "unreachable") return unreachable(found.reason);
    let token: string | undefined;
    try {
      token = await place.token(found);
    } catch {
      return unreachable("token_unavailable");
    }
    if (token === undefined || !TOKEN_SHAPE.test(token)) return unreachable("token_unavailable");
    return { port: found.port, token };
  };

  /**
   * Whether the kernel is down, asked right after a call lost its connection: the call alone can't tell a dropped connection
   * from a kernel that is gone. Only no connection (or no kernel to ask) says down. Any answer, and also none within the
   * deadline, doesn't: the call is then told as a dropped connection, which is true either way.
   */
  const isGone = async (): Promise<boolean> => {
    const where = await locate();
    if ("state" in where) return true;
    const again = await send(where, "GET", "/status", undefined, undefined, Math.min(timeoutMs, STILL_THERE_TIMEOUT_MS));
    return "connection" in again && !(again.connection.state === "unreachable" && again.connection.reason === "timeout");
  };

  const send = async (
    where: { readonly port: number; readonly token: string },
    method: string,
    path: string,
    query: Readonly<Record<string, string>> | undefined,
    body: unknown,
    deadlineMs: number = timeoutMs,
  ): Promise<ApiResult<unknown>> => {
    const url = new URL(`http://${API_HOST}:${where.port}${path}`);
    // The last check before the token goes out: the URL's path is the path built, never one URL parsing normalised.
    if (url.pathname !== path) return { ok: false, status: 400, body: { error: "not_in_contract" } };
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    // A body JSON cannot carry (a cycle or a BigInt, both of which cross IPC) throws here:
    // answered as the kernel answers a body it cannot parse, and nothing is sent.
    let text: string | undefined;
    try {
      text = body === undefined ? undefined : JSON.stringify(body);
    } catch {
      return { ok: false, status: 400, body: { error: "invalid_json" } };
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${where.token}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response: Response;
    try {
      response = await doFetch(url, {
        method,
        headers,
        ...(text === undefined ? {} : { body: text }),
        signal: AbortSignal.timeout(deadlineMs),
        redirect: "error",
      });
    } catch (err) {
      // The error is dropped: only its kind crosses.
      const name = typeof err === "object" && err !== null ? (err as { name?: unknown }).name : undefined;
      return { ok: false, status: 0, connection: unreachable(name === "TimeoutError" ? "timeout" : "connection_failed") };
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      // The kernel always answers JSON: anything else is never `ok`, whatever its status.
      return { ok: false, status: response.status, body: { error: "invalid_response" } };
    }
    if (response.ok) return { ok: true, status: response.status, body: parsed };
    const error = typeof parsed === "object" && parsed !== null && typeof (parsed as { error?: unknown }).error === "string" ? (parsed as { error: string; [k: string]: unknown }) : { error: "invalid_response" };
    return { ok: false, status: response.status, body: error };
  };

  return {
    async connection() {
      const where = await locate();
      if ("state" in where) return where;
      const result = await send(where, "GET", "/status", undefined, undefined);
      if (result.ok) return { state: "connected", port: where.port };
      if ("connection" in result) return result.connection;
      // It answered, so it isn't out of reach: what it said goes with the state, field by field.
      const { error, message } = result.body;
      const answer = { status: result.status, body: { error, ...(typeof message === "string" ? { message } : {}) } };
      return { ...unreachable(result.status === 401 ? "token_rejected" : "answered_error"), answer };
    },

    async voiceApproval(method, path, body) {
      const m = /^(\/voice-approval(?:\/[a-z0-9]+)*)(?:\?message=([1-9]\d*))?$/.exec(path);
      if (m?.[1] === undefined) return { ok: false, status: 400, body: { error: "not_in_contract" } };
      const where = await locate();
      if ("state" in where) return { ok: false, status: 0, connection: where };
      return send(where, method, m[1], m[2] === undefined ? undefined : { message: m[2] }, body);
    },

    async clipPart(key, from) {
      if (!CLIP_KEY.test(key)) return { ok: false, status: 400, body: { error: "not_in_contract" } };
      const where = await locate();
      if ("state" in where) return { ok: false, status: 0, connection: where };
      return send(where, "GET", `/frame/clip/${key}/part`, { from: String(from) }, undefined, slowReadTimeoutMs);
    },

    async request(req) {
      const path = contractPath(req);
      if (path === undefined) return { ok: false, status: 400, body: { error: "not_in_contract" } };
      const where = await locate();
      if ("state" in where) return { ok: false, status: 0, connection: where };
      // `contractPath` matched `req.path` to the route segment by segment, so it is the route's own template here.
      const result = await send(where, req.method, path, req.query, req.body, deadlineOf(`${req.method} ${req.path}`));
      const failed = "connection" in result && result.connection.state === "unreachable" && result.connection.reason === "connection_failed";
      // The call itself is never sent again: the kernel may have done it.
      return failed && !(await isGone()) ? { ok: false, status: 0, connection: unreachable("connection_dropped") } : result;
    },

    async openFeed(after, onFrame) {
      const where = await locate();
      if ("state" in where) return { state: where };
      const socket = openSocket(`ws://${API_HOST}:${where.port}/events/stream`, { Authorization: `Bearer ${where.token}` });
      socket.on("open", () => socket.send(JSON.stringify({ type: "subscribe", after })));
      socket.on("message", (data) => {
        let frame: unknown;
        try {
          frame = JSON.parse(String(data));
        } catch {
          log("feed: a frame that is not JSON was dropped");
          return;
        }
        const type = typeof frame === "object" && frame !== null ? (frame as { type?: unknown }).type : undefined;
        if (type === "event" || type === "heartbeat" || type === "reply_text") onFrame(frame as FeedServerFrame);
      });
      socket.on("close", (code, reason) => onFrame({ type: "closed", code, reason: String(reason ?? "").slice(0, 200) }));
      // An error is followed by a close; its detail is dropped.
      socket.on("error", () => log("feed: socket error"));
      return { state: { state: "connected", port: where.port }, handle: { close: () => socket.close() } };
    },
  };
}
