// The fixture kernel: a fake loopback API plus feed serving canned data, so
// the app's e2e runs every designed state with no real kernel (and no
// Keychain: the token reaches the app's MAIN process through
// `STUDIO_APP_FIXTURE_TOKEN`, honoured only in an unpackaged run).
//
// It behaves like the kernel where the app can tell: 127.0.0.1 only, the
// bearer token checked before routing (401 `{"error":"unauthorized"}` with
// `WWW-Authenticate: Bearer`), `<dataDir>/api.json` with a live pid and the
// port, and the feed's `subscribe` / `event` frames on `GET /events/stream`.
// Each screen adds its canned data in `app/e2e/fixtures/<screen>.ts` and
// passes it in as `routes` and `events`.
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import type {
  AuditResponse,
  AutomationStartsResponse,
  BudgetUsageResponse,
  ConnectorReposResponse,
  BrowserTasksResponse,
  ConnectorsResponse,
  DraftsResponse,
  EventFrame,
  ReplyTextFrame,
  GatewayResponse,
  GitHubAppUpgradeResponse,
  MemoryFileResponse,
  MemoryTreeResponse,
  PlaybookRunsResponse,
  PlaybookVersionsResponse,
  RepoPoliciesResponse,
  RouteKey,
  ScheduleResponse,
  SettingsResponse,
  StatusBody,
  TaskBoardKind,
  TaskHistoryResponse,
  TasksResponse,
  TelegramResponse,
  ThreadRenameResponse,
  ThreadStartFreshResponse,
  ThreadSummarizeResponse,
  AutomationHistoryResponse,
  TokenLimitsResponse,
  TriggerFiresResponse,
  ProjectCopiesResponse,
} from "../src/api/contract";

/** The fixture's token: the kernel's shape (64 lowercase hex characters), never a real one. */
export const FIXTURE_TOKEN = "0123456789abcdef".repeat(4);

export const FIXTURE_HOST = "127.0.0.1";

/** What a fixture route sees. */
export interface FixtureRequest {
  readonly method: string;
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface FixtureAnswer {
  /** 0 breaks the connection off without an answer. */
  readonly status: number;
  readonly body: unknown;
}

/** A canned answer, or a function of the request. A promise answers when it settles; one that never settles holds the request open. */
export type FixtureRoute = FixtureAnswer | ((req: FixtureRequest) => FixtureAnswer | Promise<FixtureAnswer>);

export interface FixtureKernelOptions {
  /** Whether a browser task is on (D230): what the heartbeat's answer says. */
  readonly browserTask?: () => boolean;
  /**
   * Keyed `"<METHOD> <path>"` as in `CONTRACT_ROUTES`; merged over the defaults: `GET /status`, phase 6's empty
   * `GET /connectors`, `GET /connectors/github/repos` and `GET /drafts`, and phase 7's eleven read routes
   * (`GET /tasks`, `/tasks/:kind/:id`, `/playbooks/:id/runs`, `/playbooks/:id/versions`, `/schedule`,
   * `/triggers/:id/fires`, `/memory`, `/memory/file`, `/budget/usage`, `/audit` and a canned `/settings`), and
   * phase 8 item 17's four thread routes (summarize, summary, start-fresh, rename; see `DEFAULT_ROUTES`).
   * `PUT /memory/file` has no default: the Memory screen's spec adds it.
   */
  readonly routes?: Partial<Record<RouteKey, FixtureRoute>>;
  /** The `events` rows the feed serves, by id. */
  readonly events?: readonly EventFrame[];
  /** Default: a new temporary directory. Reuse one to restart a fixture in place. */
  readonly dataDir?: string;
  /** Default 0 (OS-assigned). Reuse one to restart a fixture on the same port. */
  readonly port?: number;
}

export interface FixtureKernel {
  readonly port: number;
  readonly dataDir: string;
  /** The environment for `launchApp` (`e2e/electron-harness.ts`). */
  readonly env: Readonly<Record<string, string>>;
  /** Every authenticated request, in order, bar the app's heartbeat (D112), which beats on its own timer. */
  readonly requests: readonly { readonly method: string; readonly path: string }[];
  /** The app's `POST /app/heartbeat` bodies, in order (D112): kept apart so a "no POST" check is about the owner's acts. */
  readonly heartbeats: readonly unknown[];
  /** Append an event: subscribed feed clients receive it at once. */
  appendEvent(event: EventFrame): void;
  /** Send subscribed feed clients a piece of a reply being written. Not kept: a later client never gets it. */
  sendReplyText(frame: ReplyTextFrame): void;
  /**
   * The kernel going away under an open window while the fixture stays in the test: the listener closes, every
   * socket and feed client is destroyed, and nothing answers. `routes`, `events`, `requests`, `dataDir` and `api.json`
   * are kept, and the feed server is not closed (a `restart()` reuses it). Idempotent.
   */
  stop(): Promise<void>;
  /** After `stop()`: listen again on the same `port` with the same state; `api.json` is unchanged. Throws while listening. */
  restart(): Promise<void>;
  close(): Promise<void>;
}

/** A canned `/status`: a kernel at rest, nothing running, nothing pending. */
export function cannedStatus(overrides: Partial<StatusBody> = {}): StatusBody {
  return {
    kernel: { version: "0.0.0-fixture", uptime_s: 42, pid: process.pid },
    kill_switch: { engaged: false, since: null },
    auth: [{ id: "subscription-token", account: "fixture", health: { status: "ok" } }],
    sessions: [],
    kill_unconfirmed: [],
    orphaned: [],
    queue: { pending: 0, events: [] },
    wakeups: { pending: 0, items: [] },
    tokens_today: { day: "2026-10-21", agents: [] },
    cap_state: [],
    ...overrides,
  };
}

/**
 * Every spec's baseline: a kernel at rest, phase 6's read routes answering
 * empty (nothing connected, no repos, no drafts), and phase 7's eleven read
 * routes answering empty too (no tasks, runs, versions, schedule, fires, memory
 * files, usage or audit rows, `null` cursors) with a canned settings view, so
 * each screen adds only its own `app/e2e/fixtures/<screen>.ts`. Each body is
 * `satisfies` its contract response type, so `npm run typecheck` checks it.
 * `PUT /memory/file` has no default: item 06 adds it.
 *
 * Phase 8 item 17 (thread continuity): the four thread routes answer as the
 * kernel does for a thread with no summary file yet (`kernel/src/console/threads.ts`):
 * summarize queues (`202`), the summary is `404 no_summary` until a spec
 * writes one, start-fresh queues a new thread (`202`, its id the queued
 * message's), and rename echoes the owner's title (`null` clears it). They are
 * called only by the thread controls, so no other spec sees them; a spec
 * overrides each to script a summary or a refusal. `GET /threads/:agent` and
 * `GET /sessions` keep no default: a spec that reads them names its own (a
 * session's `title` comes from `app/e2e/fixtures/sessions.ts`).
 */
/** A thread's summary file, as the kernel names it: `memory/<agent>/threads/<thread>.md`, relative to the data dir. */
function summaryFile(params: Readonly<Record<string, string>>): string {
  return `memory/${params.agent ?? ""}/threads/${params.thread ?? ""}.md`;
}

/** D77: Telegram as a fresh install shows it (no token stored, never paired) and the gateway with Remote mode off. */
export function cannedTelegram(): TelegramResponse {
  return { telegram: { token_stored: false, bot_username: null, paired: false, paired_at: null, text_mode: "full", status: null, poll: "no_token", pairing_until: null } };
}
export function cannedGateway(): GatewayResponse {
  return { settings: { remote: false, remote_since_event: null, send_after_minutes: null, outcomes: true, digest: false }, channels: [], open_messages: 0 };
}

const DEFAULT_ROUTES: Partial<Record<RouteKey, FixtureRoute>> = {
  "GET /gateway": () => ({ status: 200, body: cannedGateway() }),
  "GET /gateway/telegram": () => ({ status: 200, body: cannedTelegram() }),
  "GET /status": () => ({ status: 200, body: cannedStatus() }),
  "GET /browser/tasks": () => ({ status: 200, body: { running: null, tasks: [] } satisfies BrowserTasksResponse }),
  "GET /automations/starts": () => ({ status: 200, body: { sources: ["github.pulls", "jira.issues", "clickup.tasks"] } satisfies AutomationStartsResponse }),
  "GET /connectors": () => ({ status: 200, body: { connectors: [] } satisfies ConnectorsResponse }),
  "GET /connectors/github/repos": () => ({ status: 200, body: { repos: [], verified_at: null } satisfies ConnectorReposResponse }),
  "GET /workspaces/copies": () => ({ status: 200, body: { connected: false, projects: [] } satisfies ProjectCopiesResponse }),
  "GET /drafts": () => ({ status: 200, body: { drafts: [] } satisfies DraftsResponse }),
  "GET /tasks": () => ({ status: 200, body: { groups: [], next_before: null, skipped: null } satisfies TasksResponse }),
  // The history of the item asked for: a bare card, nothing recorded against it.
  "GET /tasks/:kind/:id": ({ params }) => ({
    status: 200,
    body: {
      item: {
        kind: params.kind as TaskBoardKind,
        id: Number(params.id),
        title: null,
        state: "open",
        agent: null,
        playbook: null,
        item_ref: null,
        session: null,
        tokens: null,
        started: null,
        ended: null,
        updated: "2026-10-30T00:00:00.000Z",
        creator_agent: null,
        creator_session: null,
        ticket_pr: null,
        auth_recovered_by: null,
        settled: null,
      },
      events: [],
      runs: [],
      sessions: [],
      approvals: [],
    } satisfies TaskHistoryResponse,
  }),
  "GET /playbooks/:id/runs": () => ({ status: 200, body: { runs: [], next_before: null } satisfies PlaybookRunsResponse }),
  "GET /playbooks/:id/versions": () => ({ status: 200, body: { versions: [] } satisfies PlaybookVersionsResponse }),
  "GET /schedule": () => ({ status: 200, body: { entries: [] } satisfies ScheduleResponse }),
  "GET /automations/history": () => ({ status: 200, body: { rows: [], newest: null, next_before: null } satisfies AutomationHistoryResponse }),
  "GET /triggers/:id/fires": () => ({ status: 200, body: { fires: [], next_before: null } satisfies TriggerFiresResponse }),
  "GET /memory": () => ({ status: 200, body: { agents: [], shared: [] } satisfies MemoryTreeResponse }),
  // An empty file at the path asked for (the hash is SHA-256 of the empty text).
  "GET /memory/file": ({ query }) => ({
    status: 200,
    body: { path: query.path ?? "", content: "", content_hash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" } satisfies MemoryFileResponse,
  }),
  "GET /budget/usage": () => ({ status: 200, body: { rows: [], limits: [], cap_state: [] } satisfies BudgetUsageResponse }),
  "GET /budget/limits": () => ({ status: 200, body: { limits: [], notices: [], suggestion: null } satisfies TokenLimitsResponse }),
  "GET /audit": () => ({ status: 200, body: { events: [], next_before: null } satisfies AuditResponse }),
  "GET /connectors/github/app/upgrade": () => ({ status: 200, body: { url: null } satisfies GitHubAppUpgradeResponse }),
  "GET /repos/policy": () => ({ status: 200, body: { repos: [] } satisfies RepoPoliciesResponse }),
  "POST /threads/:agent/:thread/summarize": ({ params }) => ({
    status: 202,
    body: { message_id: 9001, queue_id: 9001, thread: Number(params.thread), file: summaryFile(params) } satisfies ThreadSummarizeResponse,
  }),
  "GET /threads/:agent/:thread/summary": ({ params }) => ({ status: 404, body: { error: "no_summary", file: summaryFile(params) } }),
  "POST /threads/:agent/:thread/start-fresh": ({ params }) => ({
    status: 202,
    body: { message_id: 9002, queue_id: 9002, thread: 9002, from: Number(params.thread), file: summaryFile(params) } satisfies ThreadStartFreshResponse,
  }),
  "POST /threads/:agent/:thread/rename": ({ params, body }) => {
    const title = (body as { title?: unknown } | undefined)?.title;
    const renamed = typeof title === "string" && title.trim() !== "";
    // The fixture keeps no thread text to derive a title from: a cleared rename reads as the thread's id.
    return { status: 200, body: { thread: Number(params.thread), title: renamed ? title.trim() : `Thread #${params.thread}`, renamed } satisfies ThreadRenameResponse };
  },
  "GET /settings": () => ({
    status: 200,
    body: {
      provider: { id: "subscription-token", account: "fixture", health: { status: "ok" }, token_created_at: null },
      data_dir: "/fixture/studio-data",
      notifier: "none",
      loomwright: { status: "ok", install_path: "/fixture/loomwright", plugin_version: "0.0.0-fixture", contract_schema_version: 1, host_switch: false },
    } satisfies SettingsResponse,
  }),
};

/** The app's environment for a data dir: the fixture's dir and token, nothing of the owner's. */
export function appEnv(dataDir: string): Readonly<Record<string, string>> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  return { ...env, STUDIO_DATA_DIR: dataDir, STUDIO_APP_FIXTURE_TOKEN: FIXTURE_TOKEN };
}

export function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), "studio-app-fixture-"));
}

function writeApiInfo(dataDir: string, port: number): void {
  writeFileSync(join(dataDir, "api.json"), `${JSON.stringify({ pid: process.pid, port, also: [] })}\n`, { mode: 0o600 });
}

/** A data dir whose api.json names a live pid and a port nothing listens on: the "kernel unreachable" state. */
export async function unreachableDataDir(): Promise<string> {
  const dataDir = tempDataDir();
  const probe = createServer();
  const port = await new Promise<number>((done) => probe.listen(0, FIXTURE_HOST, () => done((probe.address() as AddressInfo).port)));
  await new Promise<void>((done) => probe.close(() => done()));
  writeApiInfo(dataDir, port);
  return dataDir;
}

function authorized(req: IncomingMessage): boolean {
  return req.headers.authorization === `Bearer ${FIXTURE_TOKEN}`;
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body ?? null);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(Buffer.byteLength(text)), Connection: "close", ...headers });
  res.end(text);
}

/** `pattern`'s params when `path` matches it (`:name` segments), else `undefined`. */
function match(pattern: string, path: string): Record<string, string> | undefined {
  const want = pattern.split("/");
  const got = path.split("/");
  if (want.length !== got.length) return undefined;
  const params: Record<string, string> = {};
  for (const [i, segment] of want.entries()) {
    const value = got[i] as string;
    if (segment.startsWith(":")) {
      if (value === "") return undefined;
      params[segment.slice(1)] = decodeURIComponent(value);
    } else if (segment !== value) return undefined;
  }
  return params;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  if (text === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Start a fixture kernel and write its api.json. */
export async function startFixtureKernel(options: FixtureKernelOptions = {}): Promise<FixtureKernel> {
  const routes = { ...DEFAULT_ROUTES, ...options.routes };
  const events: EventFrame[] = [...(options.events ?? [])];
  const dataDir = options.dataDir ?? tempDataDir();
  const requests: { method: string; path: string }[] = [];
  const heartbeats: unknown[] = [];
  const subscribers = new Map<WebSocket, number>();
  const sockets = new Set<Socket>();

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    if (!authorized(req)) {
      req.resume();
      send(res, 401, { error: "unauthorized" }, { "WWW-Authenticate": "Bearer" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method ?? "GET";
    const heartbeat = method === "POST" && url.pathname === "/app/heartbeat";
    if (!heartbeat) requests.push({ method, path: url.pathname });
    void (async () => {
      const body = await readBody(req);
      if (heartbeat) {
        heartbeats.push(body);
        send(res, 200, { ok: true, ...(options.browserTask?.() === true ? { browser: true } : {}) });
        return;
      }
      for (const [key, route] of Object.entries(routes)) {
        const [routeMethod, pattern] = key.split(" ") as [string, string];
        if (routeMethod !== method || route === undefined) continue;
        const params = match(pattern, url.pathname);
        if (params === undefined) continue;
        const answer = typeof route === "function" ? await route({ method, path: url.pathname, params, query: Object.fromEntries(url.searchParams), body }) : route;
        if (answer.status === 0) req.socket.destroy();
        else send(res, answer.status, answer.body);
        return;
      }
      send(res, 404, { error: "not_found" });
    })();
  };

  const feed = new WebSocketServer({ noServer: true });
  const upgrade = (req: IncomingMessage, socket: Socket, head: Buffer): void => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (!authorized(req) || path !== "/events/stream") {
      socket.end("HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Bearer\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    requests.push({ method: "GET", path });
    feed.handleUpgrade(req, socket, head, (client) => {
      client.on("message", (data) => {
        let frame: unknown;
        try {
          frame = JSON.parse(String(data));
        } catch {
          client.close(1003, "malformed frame");
          return;
        }
        const after = (frame as { type?: unknown; after?: unknown }).after;
        if ((frame as { type?: unknown }).type !== "subscribe" || typeof after !== "number") {
          client.close(1003, "malformed frame");
          return;
        }
        subscribers.set(client, after);
        for (const event of events) if (event.id > after) client.send(JSON.stringify(event));
      });
      client.on("close", () => subscribers.delete(client));
    });
  };

  /** A new, not yet listening server over the same routes, events and feed: `restart()` makes one after `stop()`. */
  const makeServer = (): Server => {
    const created = createServer(handle);
    created.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    created.on("upgrade", upgrade);
    return created;
  };
  const listen = (created: Server, at: number): Promise<number> =>
    new Promise<number>((done, fail) => {
      created.once("error", fail);
      created.listen(at, FIXTURE_HOST, () => {
        created.off("error", fail);
        done((created.address() as AddressInfo).port);
      });
    });

  let server = makeServer();
  let listening = true;
  const port = await listen(server, options.port ?? 0);
  writeApiInfo(dataDir, port);

  return {
    port,
    dataDir,
    env: appEnv(dataDir),
    requests,
    heartbeats,
    appendEvent(event) {
      events.push(event);
      for (const client of subscribers.keys()) client.send(JSON.stringify(event));
    },
    sendReplyText(frame) {
      for (const client of subscribers.keys()) client.send(JSON.stringify(frame));
    },
    async stop() {
      if (!listening) return;
      listening = false;
      for (const client of feed.clients) client.terminate();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
    },
    async restart() {
      if (listening) throw new Error("the fixture kernel is already listening");
      const next = makeServer();
      // The old listener's port can take a moment to come free: retry the same port, never another one.
      for (let attempt = 0; ; attempt += 1) {
        try {
          await listen(next, port);
          break;
        } catch (err) {
          if ((err as { code?: unknown }).code !== "EADDRINUSE" || attempt >= 20) throw err;
          await new Promise((done) => setTimeout(done, 100));
        }
      }
      server = next;
      listening = true;
    },
    async close() {
      listening = false;
      for (const client of feed.clients) client.terminate();
      feed.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
