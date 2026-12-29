// The `mcp` part's owner routes (phase 8 item 06, D38), on the loopback
// API (bearer token, like every route), over the connector in `connector.ts`:
//
//   POST /connectors/mcp/:kind/connect          open the one connect window: {authorize_url, expires_at}; the app opens `authorize_url` in the system browser
//   POST /connectors/mcp/:kind/connect/cancel   close it: {cancelled}
//   POST /connectors/mcp/:kind/disconnect       delete the Keychain item, the row reads `disconnected`, every agent's grant of the kind is removed (D205): {connector, grants, service_told}
//                                               (`service_told`, only for a service Studio can ask to end the sign-in: whether it did, D218;
//                                               `still_used_by` in its place when that would end this other connection's sign-in too, D265)
//   GET  /connectors/mcp/:kind/setup            the setup the owner has not finished: {setup: {connection, account_address, signed_in_as} | null}
//   POST /connectors/mcp/:kind/setup/remove     undo it (the kept client is deleted): {setup: null}; `setup_in_use` once signed in
//
// `:kind` is `jira`, `clickup`, `slack`, `gmail` or `google_calendar`; anything else (GitHub has its own routes) is
// 404 `unknown_kind`. With several accounts (D226) `{connection}`, a row's number, says which one a connect or a
// disconnect is for (409 `account_needed` without it) and `{another: true}` connects one more. There is one setup and one
// window at a time, so the others name none. Connect also takes a body for a service the owner
// brings their own client to (D212): `{client_id, client_secret}`, both or neither, or `{client_from}`, the kind whose kept client for `account_address` to use too (D265), `{account_address}`, the account they are for, and `{permissions}`, the optional permissions to ask for too (D220). No answer repeats the client; the setup answer names the account. The browser's return does not come
// through these routes: it lands on the connect's own loopback listener
// (`oauth.ts`), so the kernel serves no unauthenticated route for it.
//
// Refusals and failures are typed answers, never a throw: `{error, message}`
// with a closed code and a fixed sentence. A handler catches everything, so the
// API's `route_failed` event (which records a clipped error message) is never
// written for these routes. `authorize_url` carries the window's single-use
// `state`: it is answered to the token holder only and is in no event or log.
//
// `disconnect` answers the contract's `ConnectorChangeResponse` (`connector`),
// the GitHub-shaped row: the table keeps no timestamps, so `created_at` and
// `updated_at` are the instant of the change, and the GitHub-only fields
// (`permissions`, `reachable_repos`, the account) are `null`.
//
// The `studio` CLI loads it, so it imports only types, the feature seam and
// the connector's types: never the Agent SDK, the session manager or
// `kernel.ts` (`kernel/test/feature-seams.test.ts` pins the registry's module graph).
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../../features/contribution.js";
import { clearConnectorGrants } from "../../agents/settings-write.js";
import type { ClearedMailbox } from "../../agents/settings-write.js";
import type { McpClientOf, McpErrorCode, McpFailure, McpConnector } from "./connector.js";
import type { McpOwnerClient } from "./credential.js";
import { isMcpKind, isSignedIn, mcpRow, mcpRows, setupAccount } from "./rows.js";
import type { McpAccount, McpKind, McpRow } from "./rows.js";
import type { Store } from "../../store/store.js";

/** The HTTP status each failure answers. */
export const MCP_ERROR_STATUS: Readonly<Record<McpErrorCode, number>> = Object.freeze({
  server_not_configured: 409,
  connect_in_progress: 409,
  server_url_refused: 422,
  listener_failed: 500,
  discovery_failed: 502,
  registration_unsupported: 502,
  registration_failed: 502,
  cancelled: 409,
  window_expired: 409,
  authorization_denied: 409,
  client_rejected: 409,
  token_exchange_failed: 502,
  account_unknown: 502,
  account_changed: 409,
  account_not_expected: 409,
  account_already_connected: 409,
  permission_missing: 409,
  tools_list_failed: 502,
  credential_failed: 500,
  connect_failed: 500,
  no_connector: 404,
  keychain_failed: 500,
  connector_failed: 500,
  client_unavailable: 409,
  client_required: 409,
  client_id_invalid: 422,
  client_secret_invalid: 422,
  client_not_accepted: 422,
  account_address_invalid: 422,
  setup_in_use: 409,
  one_account_only: 409,
  account_needed: 409,
  permission_unknown: 422,
});

const CONNECT_PATH = "/connectors/mcp/:kind/connect";
const CANCEL_PATH = "/connectors/mcp/:kind/connect/cancel";
const DISCONNECT_PATH = "/connectors/mcp/:kind/disconnect";
const SETUP_PATH = "/connectors/mcp/:kind/setup";
const SETUP_REMOVE_PATH = "/connectors/mcp/:kind/setup/remove";

/** A failure as a route answer. */
function failed(f: McpFailure): ContributedRouteResponse {
  return { status: MCP_ERROR_STATUS[f.error], body: { error: f.error, message: f.message } };
}

/** The route's `:kind`, or the 404 answer when it is not an MCP kind. */
function kindOf(req: ContributedRouteRequest): McpKind | ContributedRouteResponse {
  const kind = req.params["kind"];
  if (!isMcpKind(kind)) return { status: 404, body: { error: "unknown_kind", message: "kind must be jira, clickup, slack, gmail or google_calendar" } };
  return kind;
}

/** Which account a request names: `connection`, a row's number, or `another`, one more; or the 400/404/409 answer. */
function targetOf(connector: McpConnector, req: ContributedRouteRequest, kind: McpKind, another: boolean): McpAccount | ContributedRouteResponse {
  const asked = (req.body ?? {}) as { connection?: unknown; another?: unknown };
  const { connection } = asked;
  if (connection !== undefined && !(typeof connection === "number" && Number.isSafeInteger(connection) && connection > 0)) return { status: 400, body: { error: "invalid_body", message: "connection must be a connection's number" } };
  if (asked.another !== undefined && (!another || asked.another !== true || connection !== undefined)) return { status: 400, body: { error: "invalid_body", message: "another must be true, only on connect, and without connection" } };
  const target = connector.target(req.store, kind, { ...(connection === undefined ? {} : { connection }), ...(asked.another === true ? { another: true } : {}) });
  return "ok" in target ? failed(target) : target;
}

/** Whether a body is absent or a plain object. */
function objectOrAbsent(body: unknown): boolean {
  return body === undefined || (typeof body === "object" && body !== null && !Array.isArray(body));
}

/** The owner's client in a connect's body, or whose kept one to use (D265): `undefined` for none, `null` for a body that is not one (never echoed). */
function clientOf(body: unknown): McpOwnerClient | McpClientOf | undefined | null {
  if (!objectOrAbsent(body)) return null;
  const { client_id: id, client_secret: secret, client_from: from } = (body ?? {}) as Record<string, unknown>;
  if (from !== undefined) return isMcpKind(from) && id === undefined && secret === undefined ? { from } : null;
  if (id === undefined && secret === undefined) return undefined;
  return typeof id === "string" && typeof secret === "string" ? { client_id: id, client_secret: secret } : null;
}

/** The optional permissions a connect asks for: `[]` for none, `null` for a value that is not a list of ids. */
function permissionsOf(body: unknown): string[] | null {
  const { permissions = [] } = (body ?? {}) as { permissions?: unknown };
  return Array.isArray(permissions) && permissions.length <= 10 && permissions.every((p) => typeof p === "string") ? (permissions as string[]) : null;
}

/** Runs `fn`; any throw is a fixed `connector_failed` answer whose message is never kept. */
async function total(fn: () => Promise<ContributedRouteResponse>): Promise<ContributedRouteResponse> {
  try {
    return await fn();
  } catch {
    return { status: 500, body: { error: "connector_failed", message: "the connector could not answer" } };
  }
}

/** The disconnected row in the contract's `Connector` shape (see the file header for the timestamps). */
function connectorShape(row: McpRow, at: string): Record<string, unknown> {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    account_login: null,
    permissions: null,
    permissions_source: null,
    permissions_declared_at: null,
    reachable_repos: null,
    expires_at: row.token_expiry,
    verified_at: null,
    created_at: at,
    updated_at: at,
  };
}

/** Which ticks a Disconnect of `row` clears: a mailbox's own (D226), or the whole kind's (`undefined`) for any other service. */
function clearedMailbox(store: Store, row: McpRow): ClearedMailbox | undefined {
  if (row.kind !== "gmail") return undefined;
  const others = mcpRows(store).filter((r) => r.kind === row.kind && r.slot !== row.slot && isSignedIn(r) && r.account_address !== null);
  const first = others.find((r) => r.slot === "")?.account_address;
  return { isFirst: row.slot === "", others: others.map((r) => r.account_address as string), ...(first === undefined || first === null ? {} : { first }) };
}

/** The routes over `connector` (tests pass one built over fakes; the shipped part uses `mcpConnector`). */
export function mcpRoutes(connector: McpConnector): readonly ContributedRoute[] {
  return Object.freeze([
    {
      method: "POST",
      path: CONNECT_PATH,
      handler: (req: ContributedRouteRequest) =>
        total(async () => {
          const kind = kindOf(req);
          if (typeof kind !== "string") return kind;
          const client = clientOf(req.body);
          if (client === null) return { status: 400, body: { error: "invalid_body", message: "connect takes no body, client_id and client_secret together, or client_from alone" } };
          const permissions = permissionsOf(req.body);
          if (permissions === null) return { status: 400, body: { error: "invalid_body", message: "permissions must be a list of ids" } };
          const { account_address: address } = (req.body ?? {}) as { account_address?: unknown };
          if (address !== undefined && typeof address !== "string") return { status: 400, body: { error: "invalid_body", message: "account_address must be text" } };
          const target = targetOf(connector, req, kind, true);
          if (!("kind" in target)) return target;
          const opened = await connector.connect(req.store, target, req.now, client, permissions, address);
          if (!opened.ok) return failed(opened);
          return { status: 200, body: { authorize_url: opened.authorize_url, expires_at: opened.expires_at } };
        }),
    },
    {
      method: "POST",
      path: CANCEL_PATH,
      handler: (req: ContributedRouteRequest) =>
        total(async () => {
          const kind = kindOf(req);
          if (typeof kind !== "string") return kind;
          if (!objectOrAbsent(req.body)) return { status: 400, body: { error: "invalid_body", message: "cancel takes no body" } };
          return { status: 200, body: connector.cancel(kind) };
        }),
    },
    {
      method: "POST",
      path: DISCONNECT_PATH,
      handler: (req: ContributedRouteRequest) =>
        total(async () => {
          const kind = kindOf(req);
          if (typeof kind !== "string") return kind;
          if (!objectOrAbsent(req.body)) return { status: 400, body: { error: "invalid_body", message: "disconnect takes no body, or connection" } };
          // D205: the ticks go first, so a crash between the two leaves a connection nobody can use, never old ticks waiting for the next connect.
          const target = targetOf(connector, req, kind, false);
          if (!("kind" in target)) return target;
          const row = mcpRow(req.store, target);
          const grants = row === undefined ? undefined : clearConnectorGrants(req, kind, clearedMailbox(req.store, row));
          const outcome = await connector.disconnect(req.store, target, req.now);
          if (!outcome.ok) return failed(outcome);
          return { status: 200, body: { connector: connectorShape(outcome.row, req.now().toISOString()), ...(grants === undefined ? {} : { grants }), ...(outcome.service_told === undefined ? {} : { service_told: outcome.service_told }), ...(outcome.still_used_by === undefined ? {} : { still_used_by: outcome.still_used_by }) } };
        }),
    },
    {
      method: "GET",
      path: SETUP_PATH,
      handler: (req: ContributedRouteRequest) =>
        total(async () => {
          const kind = kindOf(req);
          if (typeof kind !== "string") return kind;
          const target = setupAccount(req.store, kind);
          if (target === undefined) return { status: 200, body: { setup: null } };
          const read = connector.setup(req.store, target);
          return read.ok ? { status: 200, body: { setup: read.setup } } : failed(read);
        }),
    },
    {
      method: "POST",
      path: SETUP_REMOVE_PATH,
      handler: (req: ContributedRouteRequest) =>
        total(async () => {
          const kind = kindOf(req);
          if (typeof kind !== "string") return kind;
          if (!objectOrAbsent(req.body)) return { status: 400, body: { error: "invalid_body", message: "remove takes no body" } };
          const target = setupAccount(req.store, kind);
          if (target === undefined) return { status: 409, body: { error: "setup_in_use", message: "nothing is being set up beside what is connected" } };
          const removed = await connector.removeSetup(req.store, target, req.now);
          return removed.ok ? { status: 200, body: { setup: null } } : failed(removed);
        }),
    },
  ] satisfies ContributedRoute[]);
}
