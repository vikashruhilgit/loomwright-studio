// The `integrations` feature's `mcp` part (phase 8 item 06, D38): the generic
// MCP connector. It connects a hosted MCP server the way Claude desktop does
// (OAuth 2.1 with PKCE in the system browser, `oauth.ts`), keeps the tokens
// only in the Keychain item `loomwright-studio-mcp-<kind>` (`credential.ts`),
// records the server's tool list on the `mcp_connections` row, renews the
// access token before it lapses, and answers whether a poll that needs the
// connector may run (`mcpConnectorGate`). The three owner routes are
// `routes.ts`; the session's proxy tools are `tools.ts`. Specified in
// `docs/architecture/mcp-connectors.md`.
//
// Mechanism only (invariant 1): the kernel connects, stores, refreshes and
// warns. Which agent may call which tool and what a poll reads are the
// owner's, never built in. The two vendor addresses are data in `trackers.ts`
// (`MCP_TRACKERS`), which `MCP_SERVERS` is filled from, and the grant is read
// elsewhere.
//
// The row never holds a secret: only `token_expiry` (a time), the server's
// address, the status and the kept tool list reach it. No token, code,
// verifier or client secret reaches a row, an event, a notification, an answer
// or a log: nothing here logs, every failure is a fixed code and sentence, and
// a caught error's message is never kept.
//
//   connect       open the one window (`oauth.ts`); when the browser comes back
//                 the code is exchanged, the server's tools are listed and
//                 planned (`tools.ts`), the tokens are written to the Keychain
//                 (delete, add, read back: only a matching read-back counts)
//                 and the row reads `connected`.
//   refresh       due work on every loop tick: a `connected` row whose token
//                 expires within `MCP_REFRESH_AHEAD_MS` is renewed and the new
//                 tokens replace the Keychain item. A renewal the server
//                 refuses for good (or a sign-in that is missing, or a token
//                 past its expiry the server would not renew) makes the row
//                 `expired`, with one event and one notification, on that
//                 transition only. A server that did not answer (no network
//                 yet after sleep, an outage) or a Keychain that could not be
//                 read says nothing about the sign-in: it is retried every
//                 `MCP_TRANSIENT_RETRY_MS`, however long that lasts (D212).
//   disconnect    delete the Keychain items; the row reads `disconnected`. Then a
//                 service with a `revokeUrl` is told to end the sign-in too.
//
// A service that registers no client (D212) is connected with the owner's own:
// its ID and secret come in with the connect call, are kept in a Keychain item
// of their own once the window is open, and are read back when a later connect
// brings none. Which account signed in is recorded on the row, and a reconnect
// that comes back as another account changes nothing. A client names no account,
// so the owner says which one it is for before the first sign-in; that is kept
// beside the client, and a first sign-in as another one connects nothing.
//
// A service can have several accounts (D226), each a row with a slot and Keychain
// items of its own; every call is about one of them, and a kind alone means the
// first. Only a definition with `several` (Gmail's) allows more than one. A later account's row is written before its client is kept: its
// Keychain names hold the random slot, so without the row nothing could find them.
//
// Credential changes (a connect's write, a refresh, a disconnect) run one at a
// time on this connector's queue, so two never interleave their Keychain steps.
//
// The `studio` CLI loads it, so it imports only types, the feature seam, the
// Keychain module, the store helpers and its siblings: never the Agent SDK, the
// session manager or `kernel.ts` (`kernel/test/feature-seams.test.ts` pins the
// registry's module graph).
import { host } from "../../host/current.js";
import type { KeychainDeleter, KeychainReader, KeychainWriter } from "../../auth/keychain.js";
import type { DueWorkFn } from "../../features/contribution.js";
import { NO_REF, appendEvent } from "../../loop/internal.js";
import { recordNotification } from "../../notifications/record.js";
import type { Store } from "../../store/store.js";
import type { ConnectorStatus, IntegrationsPart } from "../types.js";
import type { McpHttpOptions } from "./client.js";
import { guardedFetch, listMcpTools } from "./client.js";
import { accountAddressOf, sameAccount, sameMailbox, typedAddress } from "./account.js";
import { MCP_KEYCHAIN_ACCOUNT, encodeCredential, encodeOwnerClient, mcpClientKeychainService, mcpKeychainService, readMcpCredential, readOwnerClient } from "./credential.js";
import type { McpCredential, McpOwnerClient } from "./credential.js";
import { createMcpOAuth, refreshMcpTokens, McpRefreshError } from "./oauth.js";
import type { McpConnectRefusal, McpGrant, McpOAuth, McpWindowOutcome } from "./oauth.js";
import { mcpRoutes } from "./routes.js";
import { GMAIL_MCP_URL, GMAIL_OPTIONAL_PERMISSIONS, GMAIL_PERMISSIONS, GMAIL_SCOPES, GOOGLE_CLIENT_ID, GOOGLE_REVOKE_URL } from "./gmail.js";
import { GOOGLE_CALENDAR_MCP_URL, GOOGLE_CALENDAR_PERMISSIONS, GOOGLE_CALENDAR_SCOPES, googleProjectOf } from "./google-calendar.js";
import { isSignedIn, isUsableMcpStatus, lapsedToolsOf, mcpAccount, mcpRow, mcpRows, newSlot, setupAccount, storedToolsOf } from "./rows.js";
import type { McpAccount, McpKind, McpRow, McpTarget } from "./rows.js";
import { planProxyTools } from "./tools.js";
import type { McpDropCounts } from "./tools.js";
import { SLACK_CALLBACK_PORT, SLACK_MCP_URL, SLACK_SCOPE, slackBuildClientId } from "./slack.js";
import { MCP_TRACKERS, MCP_TRACKER_CAPABILITIES, trackerCapabilities } from "./trackers.js";
import type { McpCapabilityView } from "./trackers.js";
import { words } from "../../host/words.js";

/** How long before the access token expires the connector renews it: the safety kernel's, fixed. */
export const MCP_REFRESH_AHEAD_MS = 5 * 60 * 1000;

/** How long a renewal that failed for a transient reason waits before the next try. */
export const MCP_TRANSIENT_RETRY_MS = 60 * 1000;

/** How long Disconnect waits for a service that is told to end the sign-in: the owner is watching, and it is already gone here. */
export const MCP_REVOKE_TIMEOUT_MS = 10 * 1000;

/**
 * A notification's source when a connector's sign-in can no longer be renewed: `kernel:<reason>`, once, on the transition
 * into `expired`. One for a named account ends with its row's number, which is what the app opens; never an address.
 */
export function mcpExpiredSource(row: Pick<McpRow, "id" | "kind" | "account_address">): string {
  return `kernel:mcp_connector_expired_${row.kind}${row.account_address === null ? "" : `:${row.id}`}`;
}

/** What the kernel needs to know about one server: its MCP address, and (optionally) the scope to ask for. */
export interface McpServerDefinition {
  readonly url: string;
  readonly scope?: string;
  /**
   * The service registers no client for Studio (D75, Slack): the build carries one app's client
   * ID (D76), read at each connect. `undefined` from it refuses the connect `client_unavailable`.
   */
  readonly builtInClient?: () => string | undefined;
  /**
   * The service registers no client and Studio carries none (D212): the owner makes one there and types
   * its ID and secret into Studio. `idPattern` is what that service's IDs look like.
   */
  readonly ownerClient?: { readonly idPattern: RegExp };
  /** Where the account's address comes from, recorded on the row (D212): the OpenID token, so `scope` must ask for `openid email`. */
  readonly account?: "id_token";
  /** More than one account of the service can be connected (D226). Needs `account`, which tells them apart. */
  readonly several?: boolean;
  /** Permissions the owner can leave out on the service's page, each by an id: a sign-in without one is `permission_missing` and connects nothing. */
  readonly permissions?: readonly { readonly id: string; readonly scope: string }[];
  /**
   * Permissions a sign-in asks for only when the owner wants what they allow: named in the connect, or already held by
   * the row, whose stored list then names `tool`. One asked for is needed like any other.
   */
  readonly optional?: readonly { readonly id: string; readonly scope: string; readonly tool: string }[];
  /** Where the service is told to end a sign-in when the owner disconnects (RFC 7009). */
  readonly revokeUrl?: string;
  /**
   * What ending one sign-in ends at the service, from the client's ID (D265): every sign-in of one account whose clients
   * give the same value. While another connection is one of them, a disconnect does not tell the service.
   */
  readonly revokesAll?: (clientId: string) => string;
  /** The kinds whose kept client works for this service too, so the owner types it once (D265). */
  readonly clientFrom?: readonly McpKind[];
  /** The service's name in a notification. Default: the kind. */
  readonly label?: string;
  /** A fixed listener port (the client's registered redirect names it). */
  readonly port?: number;
  /** The redirect's host name, as the client registered it. */
  readonly redirectHost?: "127.0.0.1" | "localhost";
  /** The token types a token answer may name, lower case. Default `["bearer"]`. */
  readonly tokenTypes?: readonly string[];
}

/**
 * The servers built in, by kind: the Jira (Atlassian Rovo) and ClickUp
 * addresses, filled from `trackers.ts`'s `MCP_TRACKERS` (phase 8 item 07),
 * which is also where each kind's ticket tool is named. A kind with no entry
 * (none today) connects to the row's own `server_url`, else is refused
 * `server_not_configured`.
 */
export const MCP_SERVERS: Readonly<Partial<Record<McpKind, McpServerDefinition>>> = Object.freeze({
  jira: Object.freeze({ url: MCP_TRACKERS.jira.url }),
  clickup: Object.freeze({ url: MCP_TRACKERS.clickup.url }),
  slack: Object.freeze({
    url: SLACK_MCP_URL,
    scope: SLACK_SCOPE,
    builtInClient: () => slackBuildClientId(),
    port: SLACK_CALLBACK_PORT,
    redirectHost: "localhost" as const,
    tokenTypes: Object.freeze(["bearer", "user"]),
  }),
  // D214: the owner's own Google client, and the mailbox's address on the row.
  gmail: Object.freeze({
    url: GMAIL_MCP_URL,
    scope: GMAIL_SCOPES.join(" "),
    ownerClient: Object.freeze({ idPattern: GOOGLE_CLIENT_ID }),
    account: "id_token" as const,
    several: true,
    permissions: GMAIL_PERMISSIONS,
    optional: GMAIL_OPTIONAL_PERMISSIONS,
    revokeUrl: GOOGLE_REVOKE_URL,
    revokesAll: googleProjectOf,
    label: "Gmail",
  }),
  // D265: a sign-in of its own, so Gmail's is never touched, with a key that may be Gmail's.
  google_calendar: Object.freeze({
    url: GOOGLE_CALENDAR_MCP_URL,
    scope: GOOGLE_CALENDAR_SCOPES.join(" "),
    ownerClient: Object.freeze({ idPattern: GOOGLE_CLIENT_ID }),
    clientFrom: Object.freeze(["gmail"] as const),
    account: "id_token" as const,
    permissions: GOOGLE_CALENDAR_PERMISSIONS,
    revokeUrl: GOOGLE_REVOKE_URL,
    revokesAll: googleProjectOf,
    label: "Google Calendar",
  }),
});

/** Every code a connector call answers with when it does not succeed. */
export type McpErrorCode = McpConnectRefusal | "no_connector" | "keychain_failed" | "connector_failed" | "client_unavailable" | "client_required" | "client_id_invalid" | "client_secret_invalid" | "client_not_accepted" | "account_address_invalid" | "setup_in_use" | "one_account_only" | "account_needed" | "permission_unknown";

/** A call that did not succeed: a closed code and one fixed sentence. */
export interface McpFailure {
  readonly ok: false;
  readonly error: McpErrorCode;
  readonly message: string;
}

/** What a finished connect made: how many server tools were kept and how many were dropped, by reason. */
export interface McpConnectSummary {
  readonly tools_kept: number;
  readonly tools_dropped: McpDropCounts;
  /** The server's own names of the dropped tools, clipped (untrusted text). */
  readonly dropped_names: readonly string[];
}

/** In place of a client typed by the owner: the one kept for their connected account of another service (`clientFrom`). */
export interface McpClientOf {
  readonly from: McpKind;
}

/** A connect that opened its window. `done` settles when the window does and never rejects. */
export interface McpConnectOpened {
  readonly ok: true;
  readonly authorize_url: string;
  readonly expires_at: string;
  readonly done: Promise<McpWindowOutcome<McpConnectSummary>>;
}

/** A setup the owner has not finished: a client is kept, and no sign-in was made with it. */
export interface McpSetupView {
  /** The row it is for; `null` for a service's first account, which has none before its sign-in. */
  readonly connection: number | null;
  /** The account the owner said it is for; `null` for a client kept before Studio asked. */
  readonly account_address: string | null;
  /** The other account the last sign-in was made with (`account_not_expected`); `null` when there was none. Memory only. */
  readonly signed_in_as: string | null;
}

/** Which account a request is about: a row by its number, or one more beside those connected. */
export interface McpAsked {
  readonly connection?: number;
  readonly another?: boolean;
}

/** The connector's calls, each about one connection. Every one resolves; none throws. */
export interface McpConnector {
  /**
   * The connection of `kind` a request means. One that names none means the only one there is, or the one being set up;
   * with several connected it is refused (`account_needed`), never guessed.
   */
  target(store: Store, kind: McpKind, asked: McpAsked): McpAccount | McpFailure;
  /**
   * Open the connect window for `target`: where the owner goes, and when it closes. `client` is the owner's own
   * (D212), for a service that needs one; left out, the one kept from an earlier connect is used. `permissions` are the
   * ids of optional permissions to ask for too; those the row already has are always asked for again. `address` is the
   * account the client is for, as the owner typed it: kept with the client, new or kept from before. A `McpClientOf` needs
   * it: it says which account's. The client is copied, so the two connections never depend on each other.
   */
  connect(store: Store, target: McpTarget, now: () => Date, client?: McpOwnerClient | McpClientOf, permissions?: readonly string[], address?: string): Promise<McpConnectOpened | McpFailure>;
  /** Close the open window if it is for `target`: a kind alone is any account of it. */
  cancel(target: McpTarget): { readonly cancelled: boolean };
  /**
   * Delete the Keychain items (the sign-in, and the owner's client if there is one) and mark the row `disconnected`. A service
   * with a `revokeUrl` is then told to end the sign-in: `service_told` is whether it did (absent for any other service).
   * It is not told while that would end another connection's sign-in too (`revokesAll`): `still_used_by` is that
   * connection's kind, and `service_told` is absent.
   */
  disconnect(store: Store, target: McpTarget, now: () => Date): Promise<{ readonly ok: true; readonly row: McpRow; readonly service_told?: boolean; readonly still_used_by?: McpKind } | McpFailure>;
  /** The setup of `target` the owner has not finished, or `null`. Reads the Keychain only when the service needs the owner's client and is not connected. */
  setup(store: Store, target: McpTarget): { readonly ok: true; readonly setup: McpSetupView | null } | McpFailure;
  /** Undo a setup that was not finished: the kept client goes, an open window ends, and a later account's row goes with it. `setup_in_use` once a sign-in was made: that is `disconnect`'s. */
  removeSetup(store: Store, target: McpTarget, now: () => Date): Promise<{ readonly ok: true } | McpFailure>;
  /** Renew every `connected` row's access token that is near expiry. */
  refreshDue(store: Store, now: Date): Promise<void>;
  /** The window, for a test to read its listener. */
  readonly oauth: McpOAuth;
}

/** What the connector reads, writes and calls. Every default resolves only when a call needs it, so building the shipped part touches nothing. */
export interface McpConnectorDeps extends McpHttpOptions {
  /** Default: `host().secrets`. */
  readonly keychain?: KeychainReader;
  /** Default: `host().secrets`. */
  readonly writer?: KeychainWriter;
  /** Default: `host().secrets`. */
  readonly deleter?: KeychainDeleter;
  /** Which server a kind means. Default: `MCP_SERVERS`, else the row's own `server_url`. */
  readonly serverFor?: (kind: McpKind, store: Store) => McpServerDefinition | undefined;
  /** The connect window's length. Default `MCP_WINDOW_MS`. */
  readonly windowMs?: number;
  /** Default `MCP_REFRESH_AHEAD_MS`. */
  readonly refreshAheadMs?: number;
  /** Default `MCP_TRANSIENT_RETRY_MS`. */
  readonly retryMs?: number;
}

// ---- Views -------------------------------------------------------------------

/** A permission the service can be asked for. `again`: an earlier sign-in had it another way, so the ticks for these tools are kept and wait for a new one (D251). */
export interface McpAskable {
  readonly id: string;
  readonly label: string;
  readonly again?: readonly string[];
}

/** An `mcp_connections` row as `GET /connectors` shows it: `McpConnection` in `app/src/api/contract.ts`. Never a token, and `granted_tools` are the server's tool names only (the proxy names and read-only flags stay kernel-side). */
export interface McpConnectionView {
  /** The row's number: how a link and a request name one of several accounts. */
  readonly id: number;
  readonly kind: McpKind;
  readonly server_url: string | null;
  readonly status: ConnectorStatus;
  readonly granted_tools: readonly string[];
  /** The listed tools in the owner's words (`trackerCapabilities`); `null` when the tool list cannot be read, so the app falls back to `granted_tools`. */
  readonly capabilities: readonly McpCapabilityView[] | null;
  /** The listed tools no capability names (named, never granted by a capability tick); `null` with `capabilities`. */
  readonly other_tools: readonly string[] | null;
  /** What the service has not been asked to allow yet, by the permission's id and in the owner's words (Gmail: sending). */
  readonly can_ask: readonly McpAskable[];
  readonly token_expiry: string | null;
  /** The account the sign-in is for, when the service names one (Gmail: the mailbox); `null` for the others and once disconnected. */
  readonly account_address: string | null;
  /** The service's first account: an agent's plain ticks for the kind (no address with them) are for this one. */
  readonly first: boolean;
}

/** The names of the tools a row's stored list holds, or `null` when the list is absent or not a JSON array (`storedToolsOf` reads that as no tool, which would pass for "nothing listed"). */
function listedToolNames(text: string | null): string[] | null {
  if (text === null) return null;
  try {
    if (!Array.isArray(JSON.parse(text))) return null;
  } catch {
    return null;
  }
  return storedToolsOf(text).map((t) => t.name);
}

/** The optional permissions `row`'s sign-in does not have, each in the words of the tick it is for. */
function unasked(row: McpRow, listed: readonly string[]): McpAskable[] {
  const lapsed = lapsedToolsOf(row.granted_tools);
  const ticks: readonly { readonly label: string; readonly tools: readonly string[] }[] = MCP_TRACKER_CAPABILITIES[row.kind] ?? [];
  return (MCP_SERVERS[row.kind]?.optional ?? []).filter((p) => !listed.includes(p.tool)).map((p) => ({ id: p.id, label: ticks.find((c) => c.tools.includes(p.tool))?.label ?? p.id, ...(lapsed.includes(p.tool) ? { again: [p.tool] } : {}) }));
}

/** `row` as the contract's `McpConnection`. */
export function mcpConnectionView(row: McpRow): McpConnectionView {
  const listed = listedToolNames(row.granted_tools);
  const words = listed === null ? null : trackerCapabilities(row.kind, listed);
  return {
    id: row.id,
    kind: row.kind,
    server_url: row.server_url,
    status: row.status,
    granted_tools: storedToolsOf(row.granted_tools).map((t) => t.name),
    capabilities: words === null ? null : words.capabilities,
    other_tools: words === null ? null : words.other_tools,
    can_ask: isUsableMcpStatus(row.status) || row.status === "expired" ? unasked(row, listed ?? []) : [],
    token_expiry: row.token_expiry,
    account_address: row.account_address,
    first: row.slot === "",
  };
}

/**
 * Every MCP connection, in the contract's shape (`GET /connectors`' `mcp_connections`). One that is not signed in is
 * listed only for a service with nothing else connected: an account the owner added and disconnected is no connection.
 */
export function listMcpConnections(store: Store): McpConnectionView[] {
  const rows = mcpRows(store);
  return rows.filter((row) => isSignedIn(row) || (row.slot === "" && !rows.some((other) => other.kind === row.kind && isSignedIn(other)))).map(mcpConnectionView);
}

/** An account the owner disconnected, so an old link to it can say which one is gone: `McpFormerAccount` in the contract. */
export interface McpFormerAccountView {
  readonly id: number;
  readonly kind: McpKind;
  readonly account_address: string;
}

/** The accounts that were connected and are not any more (`GET /connectors`' `mcp_former`). */
export function listFormerMcpAccounts(store: Store): McpFormerAccountView[] {
  return mcpRows(store).flatMap((row) => (isSignedIn(row) || row.former_address === null ? [] : [{ id: row.id, kind: row.kind, account_address: row.former_address }]));
}

/** Whether a poll or a call that needs the `kind` connector may go ahead: `open`, or `connector_missing` with the row's status (`null` when there is no row). */
export type McpGate = { readonly kind: "open"; readonly status: string } | { readonly kind: "connector_missing"; readonly status: string | null };

/**
 * The gate item 07's `jira.issues` / `clickup.tasks` poll sources call, in the
 * same shape `triggers/poll.ts` uses for GitHub's: a `connected` (or
 * `expiring`) row is `open`; an `expired`, `disconnected` or `rejected` row, or
 * none at all, is `connector_missing` with its status. Reads the store only.
 */
export function mcpConnectorGate(store: Store, kind: McpKind): McpGate {
  const row = mcpRow(store, kind);
  if (row !== undefined && isUsableMcpStatus(row.status)) return { kind: "open", status: row.status };
  return { kind: "connector_missing", status: row?.status ?? null };
}

// ---- Fixed sentences -----------------------------------------------------------

const MESSAGES: Readonly<Record<McpErrorCode, string>> = Object.freeze({
  server_not_configured: "no server address is set for this connector, so it cannot be connected yet",
  connect_in_progress: "a connect window is already open; finish it or cancel it first",
  server_url_refused: "the server address is not one Studio will call (it must be https)",
  listener_failed: "Studio could not open its local sign-in listener",
  discovery_failed: "the server's sign-in details could not be read, or they are not ones Studio supports",
  registration_unsupported: "the server does not offer dynamic client registration, and Studio has no client for it",
  registration_failed: "the server did not accept Studio's registration",
  cancelled: "the connect was cancelled",
  window_expired: "the connect window closed before the sign-in came back",
  authorization_denied: "the service did not grant access",
  client_rejected: "the service did not accept the client ID and secret",
  token_exchange_failed: "Studio could not complete the sign-in with the service",
  account_unknown: "the service did not say which account signed in, so nothing was kept",
  account_changed: "that is a different account from the one Studio is set up with; nothing changed. Disconnect first to use another account",
  account_not_expected: "that is a different account from the one typed into Studio, so nothing was connected",
  account_already_connected: "that account is already connected; nothing changed",
  permission_missing: "a permission Studio asked for was left out, so nothing was connected",
  tools_list_failed: "Studio signed in but could not read the service's tool list",
  get credential_failed() {
    return `the sign-in could not be stored in the ${words().keyStore}`;
  },
  connect_failed: "the connect could not finish",
  no_connector: "this connector has no row: it was never connected",
  get keychain_failed() {
    return `the connector's ${words().keyStore} item could not be changed; nothing else changed`;
  },
  connector_failed: "the connector could not finish; nothing was kept",
  client_unavailable: "this build of Studio carries no app for this service, so it cannot connect",
  client_required: "this service needs a client ID and secret made at the service; Studio has none yet",
  client_id_invalid: "that does not look like this service's client ID",
  client_secret_invalid: "that does not look like a client secret",
  client_not_accepted: "this service takes no client ID or secret",
  account_address_invalid: "that does not look like an email address",
  setup_in_use: "this connector is set up; disconnect it instead",
  one_account_only: "only one account of this service can be connected",
  account_needed: "several accounts of this service are connected; say which one",
  permission_unknown: "this service has no such permission to ask for",
});

/** A client secret: printable, no space. Services do not document a shape, so none is assumed. */
const CLIENT_SECRET = /^[\x21-\x7e]{8,512}$/;

function failure(error: McpErrorCode): McpFailure {
  return { ok: false, error, message: MESSAGES[error] };
}

// ---- Row writes -----------------------------------------------------------------

/** One `connector_status` event: `{connector_id, kind, status}` plus what the caller adds. Never a secret. */
function statusEvent(store: Store, row: McpRow | undefined, kind: McpKind, at: string, extra: Record<string, unknown> = {}): void {
  appendEvent(store, "connector_status", NO_REF, { connector_id: row?.id ?? null, kind, status: row?.status ?? null, ...extra }, at);
}

/** The most dropped names an event carries, and how long each is: they are the server's text. */
const MAX_EVENT_NAMES = 20;

/**
 * Set the row's status (and, with it, a changed `token_expiry` / tool list), creating the row when there is none. One event
 * for a new row or a changed status. A disconnected row keeps the address it was for, and its number: another account
 * connected in its place gets a row of its own, so a link to the first never opens the second.
 */
function writeRow(store: Store, target: McpTarget, serverUrl: string | null, status: ConnectorStatus, tools: string | null, tokenExpiry: string | null, account: string | null, at: string, extra: Record<string, unknown> = {}): McpRow {
  return store.transaction(() => {
    const { kind, slot } = mcpAccount(target);
    let before = mcpRow(store, target);
    if (before !== undefined && account !== null && before.former_address !== null && !sameMailbox(before.former_address, account)) {
      store.prepare("UPDATE mcp_connections SET slot = ? WHERE id = ?").run(newSlot(), before.id);
      before = undefined;
    }
    const former = account === null ? (before?.account_address ?? before?.former_address ?? null) : null;
    store
      .prepare(
        `INSERT INTO mcp_connections (kind, slot, server_url, status, granted_tools, token_expiry, account_address, former_address) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(kind, slot) DO UPDATE SET server_url = excluded.server_url, status = excluded.status, granted_tools = excluded.granted_tools, token_expiry = excluded.token_expiry, account_address = excluded.account_address, former_address = excluded.former_address`,
      )
      .run(kind, slot, serverUrl, status, tools, tokenExpiry, account, former);
    const after = mcpRow(store, target) as McpRow;
    if (before === undefined || before.status !== status || Object.keys(extra).length > 0) statusEvent(store, after, kind, at, extra);
    return after;
  });
}

// ---- The connector -----------------------------------------------------------------

/** Builds the connector over `deps`. Nothing is read, written or called until a method runs. */
export function createMcpConnector(deps: McpConnectorDeps = {}): McpConnector {
  let reader: KeychainReader | undefined = deps.keychain;
  let writer: KeychainWriter | undefined = deps.writer;
  let deleter: KeychainDeleter | undefined = deps.deleter;
  const keychain = (): KeychainReader => (reader ??= host().secrets);
  const http: McpHttpOptions = {
    ...(deps.allowLoopbackHttp === undefined ? {} : { allowLoopbackHttp: deps.allowLoopbackHttp }),
    ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
  };
  const oauth = createMcpOAuth({ ...http, ...(deps.windowMs === undefined ? {} : { windowMs: deps.windowMs }) });
  const aheadMs = deps.refreshAheadMs ?? MCP_REFRESH_AHEAD_MS;
  const retryMs = deps.retryMs ?? MCP_TRANSIENT_RETRY_MS;
  // Per connection (its Keychain name): no renewal is tried before this instant (a transient failure's back-off). Memory only.
  const retryAt = new Map<string, number>();

  // The same for the account a first sign-in was made with when it was not the one the owner typed. Memory only: an address is in no event.
  const signedInAs = new Map<string, string>();
  const keyOf = mcpKeychainService;

  // One credential change at a time.
  let tail: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  };

  const serverFor = (kind: McpKind, store: Store): McpServerDefinition | undefined => {
    if (deps.serverFor !== undefined) return deps.serverFor(kind, store);
    const builtIn = MCP_SERVERS[kind];
    if (builtIn !== undefined) return builtIn;
    const url = mcpRow(store, kind)?.server_url;
    return url === null || url === undefined ? undefined : { url };
  };

  /**
   * Put `value` in the Keychain item `service`: delete the old (none is fine), add
   * the new (never an overwrite) and trust only the read-back (`security -i`
   * can exit 0 on failure, and cuts a long line short). When the new value does
   * not stick, `previous` (if any) is put back. `"stored"`: the item holds
   * `value`; `"restored"`: it holds `previous`; `"lost"`: it holds neither.
   */
  function swapKeychain(service: string, value: string, previous?: string): "stored" | "restored" | "lost" {
    const holds = (expected: string): boolean => {
      try {
        return keychain().read(service) === expected;
      } catch {
        return false;
      }
    };
    const put = (secret: string): boolean => {
      try {
        (deleter ??= host().secrets).delete(service);
      } catch {
        return false;
      }
      try {
        (writer ??= host().secrets).add(service, MCP_KEYCHAIN_ACCOUNT, secret);
      } catch {
        // The read-back below decides.
      }
      return holds(secret);
    };
    if (put(value)) return "stored";
    if (previous !== undefined && put(previous)) return "restored";
    return "lost";
  }

  /** Put back the client the stored sign-in was made with, for the account it is for, after a connect that changed nothing else. */
  function restoreOwnerClient(store: Store, target: McpTarget): void {
    try {
      const kept = readMcpCredential(keychain(), target);
      if (kept?.client_secret === undefined) return;
      // The account typed beside the client goes back too, as the connection's own: a client kept without one stays without.
      const own = readOwnerClient(keychain(), target)?.account_address === undefined ? undefined : mcpRow(store, target)?.account_address;
      keepOwnerClient(target, { client_id: kept.client_id, client_secret: kept.client_secret, ...(typeof own === "string" ? { account_address: own } : {}) });
    } catch {
      // The sign-in renews with its own copy of the client; only a later connect would need this one typed again.
    }
  }

  /** Whether another connection of the service is for `address`: one mailbox under two sets of ticks would not say which counts. */
  function usedElsewhere(store: Store, target: McpTarget, address: string): boolean {
    const { kind, slot } = mcpAccount(target);
    return mcpRows(store).some((row) => row.kind === kind && row.slot !== slot && row.account_address !== null && sameMailbox(row.account_address, address));
  }

  /** What a connect does once the browser came back and the code was exchanged. Runs on the credential queue. */
  async function complete(store: Store, target: McpTarget, def: McpServerDefinition, grant: McpGrant, now: () => Date, optional: readonly string[], expected: string | undefined): Promise<McpWindowOutcome<McpConnectSummary>> {
    // 0. Which account this is. Another one than the row's would be used under ticks the owner gave for the first (D205), so it changes nothing.
    const { kind } = mcpAccount(target);
    let account: string | undefined;
    if (def.account !== undefined) {
      account = accountAddressOf(grant.idToken, grant.clientId, grant.authorizationServerUrl);
      if (account === undefined) return { ok: false, reason: "account_unknown" };
      const known = mcpRow(store, target)?.account_address ?? null;
      if (known !== null && !sameAccount(known, account)) {
        if (def.ownerClient !== undefined) restoreOwnerClient(store, target);
        return { ok: false, reason: "account_changed" };
      }
      if (known === null && expected !== undefined && !sameMailbox(expected, account)) {
        signedInAs.set(keyOf(target), account);
        return { ok: false, reason: "account_not_expected" };
      }
      if (usedElsewhere(store, target, account)) return { ok: false, reason: "account_already_connected" };
    }

    // Every permission asked for, or nothing: a half connection would fail later, in the middle of an agent's work.
    if (def.permissions !== undefined && grant.scope !== undefined) {
      const granted = new Set(grant.scope.split(/\s+/));
      const asked = [...def.permissions, ...(def.optional ?? []).filter((p) => optional.includes(p.id))];
      const missing = asked.filter((p) => !granted.has(p.scope)).map((p) => p.id);
      if (missing.length > 0) return { ok: false, reason: "permission_missing", missing };
    }

    // 1. The token must work, and the tool list is read, before anything is written.
    let raw: unknown[];
    try {
      raw = await listMcpTools(grant.serverUrl, grant.accessToken, http);
    } catch {
      return { ok: false, reason: "tools_list_failed" };
    }
    const plan = planProxyTools(kind, raw, optional);
    const credential: McpCredential = {
      access_token: grant.accessToken,
      ...(grant.refreshToken === undefined ? {} : { refresh_token: grant.refreshToken }),
      ...(grant.expiresAt === undefined ? {} : { expires_at: grant.expiresAt }),
      client_id: grant.clientId,
      ...(grant.clientSecret === undefined ? {} : { client_secret: grant.clientSecret }),
      authorization_server_url: grant.authorizationServerUrl,
    };
    let encoded: string;
    try {
      encoded = encodeCredential(credential);
    } catch {
      return { ok: false, reason: "credential_failed" };
    }

    // 2. The Keychain, then the row. A new connect replaces any earlier sign-in, or leaves it as it was.
    let before: string | undefined;
    try {
      before = keychain().read(mcpKeychainService(target));
    } catch {
      // There is none, or it can't be read: then there is nothing to put back.
    }
    const outcome = swapKeychain(mcpKeychainService(target), encoded, before);
    const at = now().toISOString();
    if (outcome === "restored") {
      // The earlier sign-in is back, with the client it was made with: the connection is as it was.
      if (def.ownerClient !== undefined) restoreOwnerClient(store, target);
      return { ok: false, reason: "credential_failed" };
    }
    if (outcome === "lost") {
      // The old item is gone and the new one is not in place: never `connected`. A named account still shows, to be signed in again.
      const existing = mcpRow(store, target);
      if (existing !== undefined) writeRow(store, target, existing.server_url, existing.account_address === null ? "disconnected" : "expired", existing.account_address === null ? null : existing.granted_tools, null, existing.account_address, at);
      return { ok: false, reason: "credential_failed" };
    }
    try {
      retryAt.delete(keyOf(target));
      writeRow(store, target, grant.serverUrl, "connected", JSON.stringify(plan.kept), grant.expiresAt ?? null, account ?? null, at, {
        tools_kept: plan.kept.length,
        tools_dropped: plan.dropped,
        dropped_names: plan.dropped_names.slice(0, MAX_EVENT_NAMES),
      });
    } catch {
      // The row could not be written: no sign-in is left in the Keychain without one.
      try {
        (deleter ??= host().secrets).delete(mcpKeychainService(target));
      } catch {
        // Nothing more to do: the item is replaced by the next connect.
      }
      return { ok: false, reason: "connect_failed" };
    }
    return { ok: true, value: { tools_kept: plan.kept.length, tools_dropped: plan.dropped, dropped_names: plan.dropped_names } };
  }

  /** The client kept for the connected account `address` of `kind`. */
  function clientOfOther(store: Store, kind: McpKind, address: string | undefined): McpOwnerClient | McpFailure {
    const row = address === undefined ? undefined : mcpRows(store).find((r) => r.kind === kind && signedIn(store, r) && r.account_address !== null && sameAccount(r.account_address, address));
    if (row === undefined) return failure("client_required");
    try {
      const kept = readOwnerClient(keychain(), row);
      return kept === undefined ? failure("client_required") : { client_id: kept.client_id, client_secret: kept.client_secret };
    } catch {
      return failure("keychain_failed");
    }
  }

  /** The owner's client for a connect: the one just typed (trimmed and checked), else the one kept from before. */
  function ownerClientFor(target: McpTarget, idPattern: RegExp, typed: McpOwnerClient | undefined): McpOwnerClient | McpFailure {
    if (typed === undefined) {
      try {
        return readOwnerClient(keychain(), target) ?? failure("client_required");
      } catch {
        return failure("keychain_failed");
      }
    }
    const client = { client_id: typed.client_id.trim(), client_secret: typed.client_secret.trim() };
    if (!idPattern.test(client.client_id)) return failure("client_id_invalid");
    if (!CLIENT_SECRET.test(client.client_secret)) return failure("client_secret_invalid");
    return client;
  }

  /** Keep the client the owner typed. A write that does not stick puts the earlier one back. */
  function keepOwnerClient(target: McpTarget, client: McpOwnerClient): boolean {
    try {
      const before = readOwnerClient(keychain(), target);
      return swapKeychain(mcpClientKeychainService(target), encodeOwnerClient(client), before === undefined ? undefined : encodeOwnerClient(before)) === "stored";
    } catch {
      return false;
    }
  }

  async function connect(store: Store, target: McpTarget, now: () => Date, typed?: McpOwnerClient | McpClientOf, permissions: readonly string[] = [], address?: string): Promise<McpConnectOpened | McpFailure> {
    try {
      const { kind, slot } = mcpAccount(target);
      const def = serverFor(kind, store);
      if (def === undefined) return failure("server_not_configured");
      if (slot !== "" && def.several !== true) return failure("one_account_only");
      const offered = def.optional ?? [];
      if (permissions.some((id) => !offered.some((p) => p.id === id))) return failure("permission_unknown");
      const kept = mcpRow(store, target)?.granted_tools ?? null;
      const has = new Set([...storedToolsOf(kept).map((t) => t.name), ...lapsedToolsOf(kept)]);
      const optional = offered.filter((p) => permissions.includes(p.id) || has.has(p.tool));
      const scope = [...(def.scope === undefined ? [] : [def.scope]), ...optional.map((p) => p.scope)].join(" ");
      let client: { readonly client_id: string; readonly client_secret?: string } | undefined;
      let own: McpOwnerClient | undefined;
      if ((typed !== undefined || address !== undefined) && def.ownerClient === undefined) return failure("client_not_accepted");
      if (typed !== undefined && "from" in typed && def.clientFrom?.includes(typed.from) !== true) return failure("client_not_accepted");
      if (def.builtInClient !== undefined) {
        const id = def.builtInClient();
        if (id === undefined) return failure("client_unavailable");
        client = { client_id: id };
      } else if (def.ownerClient !== undefined) {
        const said = address === undefined ? undefined : typedAddress(address);
        if (address !== undefined && said === undefined) return failure("account_address_invalid");
        const found = typed !== undefined && "from" in typed ? clientOfOther(store, typed.from, said) : ownerClientFor(target, def.ownerClient.idPattern, typed);
        if ("ok" in found) return found;
        own = said === undefined ? found : { ...found, account_address: said };
        client = { client_id: own.client_id, client_secret: own.client_secret };
      }
      const expected = own?.account_address;
      if (expected !== undefined && usedElsewhere(store, target, expected)) return failure("account_already_connected");
      const hint = def.account === undefined ? undefined : (mcpRow(store, target)?.account_address ?? expected);
      const opened = await oauth.open<McpConnectSummary>({
        kind,
        slot,
        serverUrl: def.url,
        ...(scope === "" ? {} : { scope }),
        ...(client === undefined ? {} : { client }),
        ...(hint === undefined ? {} : { loginHint: hint }),
        ...(def.port === undefined ? {} : { port: def.port }),
        ...(def.redirectHost === undefined ? {} : { redirectHost: def.redirectHost }),
        ...(def.tokenTypes === undefined ? {} : { tokenTypes: def.tokenTypes }),
        now,
        onReturn: (grant) => exclusive(() => complete(store, target, def, grant, now, optional.map((p) => p.id), expected)),
      });
      if (!opened.ok) return failure(opened.error);
      // Kept only once the window is open (a refused connect changes nothing) and before the owner is sent anywhere: a sign-in they do not finish keeps it.
      signedInAs.delete(keyOf(target));
      const keep = own;
      if (keep !== undefined && (typed !== undefined || address !== undefined)) {
        const kept = await exclusive(async () => {
          try {
            if (slot !== "" && mcpRow(store, target) === undefined) writeRow(store, target, def.url, "disconnected", null, null, null, now().toISOString());
          } catch {
            return false;
          }
          return keepOwnerClient(target, keep);
        });
        if (!kept) {
          oauth.cancel(mcpAccount(target));
          return failure("credential_failed");
        }
      }
      // A window that ends in a refusal leaves one event (never for a cancel, which the owner asked for).
      const done = opened.done.then((outcome) => {
        if (!outcome.ok && outcome.reason !== "cancelled") {
          try {
            statusEvent(store, mcpRow(store, target), kind, now().toISOString(), { refused: outcome.reason, ...(outcome.missing === undefined ? {} : { missing: outcome.missing }) });
          } catch {
            // A failed event write never changes the outcome.
          }
        }
        return outcome;
      });
      return { ok: true, authorize_url: opened.authorize_url, expires_at: opened.expires_at, done };
    } catch {
      return failure("connector_failed");
    }
  }

  /** Ask the service to end the sign-in `token` belongs to. Whether it is ended: Google answers `invalid_token` for one that already is. Never throws. */
  async function endAtService(url: string, token: string): Promise<boolean> {
    try {
      const res = await guardedFetch({ ...http, timeoutMs: deps.timeoutMs ?? MCP_REVOKE_TIMEOUT_MS })(url, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }).toString(),
      });
      if (res.ok) return true;
      const body: unknown = await res.json();
      return typeof body === "object" && body !== null && (body as { error?: unknown }).error === "invalid_token";
    } catch {
      return false;
    }
  }

  /** Another connection whose sign-in would end with `target`'s, made with the client `clientId` (`revokesAll`). */
  function endsToo(store: Store, target: McpTarget, def: McpServerDefinition, clientId: string): McpKind | undefined {
    const { kind, slot } = mcpAccount(target);
    const address = mcpRow(store, target)?.account_address ?? null;
    if (def.revokesAll === undefined || address === null) return undefined;
    const all = def.revokesAll(clientId);
    return mcpRows(store).find((row) => {
      if ((row.kind === kind && row.slot === slot) || !isUsableMcpStatus(row.status) || row.account_address === null || !sameMailbox(row.account_address, address)) return false;
      const other = serverFor(row.kind, store)?.revokesAll;
      if (other === undefined) return false;
      try {
        const kept = readMcpCredential(keychain(), row);
        return kept !== undefined && other(kept.client_id) === all;
      } catch {
        // It can't be read now, so it may be one: a sign-in that works is not put at risk.
        return true;
      }
    })?.kind;
  }

  async function disconnect(store: Store, target: McpTarget, now: () => Date): Promise<{ readonly ok: true; readonly row: McpRow; readonly service_told?: boolean; readonly still_used_by?: McpKind } | McpFailure> {
    let token: string | undefined;
    let revokeUrl: string | undefined;
    let stillUsedBy: McpKind | undefined;
    const outcome = await exclusive(async () => {
      try {
        // An open window for this connection ends with the sign-in it would have made.
        oauth.cancel(mcpAccount(target));
        const def = serverFor(mcpAccount(target).kind, store);
        revokeUrl = def?.revokeUrl;
        if (revokeUrl !== undefined) {
          try {
            const kept = readMcpCredential(keychain(), target);
            token = kept?.refresh_token ?? kept?.access_token;
            if (def !== undefined && kept !== undefined) stillUsedBy = endsToo(store, target, def, kept.client_id);
          } catch {
            // Unreadable: it is still deleted, and the owner is told the service was not.
          }
        }
        try {
          deleter ??= host().secrets;
          if (def?.ownerClient !== undefined) deleter.delete(mcpClientKeychainService(target));
          deleter.delete(mcpKeychainService(target));
        } catch {
          return failure("keychain_failed");
        }
        retryAt.delete(keyOf(target));
        signedInAs.delete(keyOf(target));
        const before = mcpRow(store, target);
        if (before === undefined) return failure("no_connector");
        return { ok: true as const, row: writeRow(store, target, before.server_url, "disconnected", null, null, null, now().toISOString()) };
      } catch {
        return failure("connector_failed");
      }
    });
    // Off the queue, once the sign-in is gone from this Mac: a service that does not answer holds nothing up.
    if (!outcome.ok || revokeUrl === undefined) return outcome;
    if (stillUsedBy !== undefined) return { ...outcome, still_used_by: stillUsedBy };
    return { ...outcome, service_told: token !== undefined && (await endAtService(revokeUrl, token)) };
  }

  /** Whether `target` was signed in to and not disconnected since: its client belongs to that sign-in. */
  const signedIn = (store: Store, target: McpTarget): boolean => isSignedIn(mcpRow(store, target));

  function targetOf(store: Store, kind: McpKind, asked: McpAsked): McpAccount | McpFailure {
    try {
      const rows = mcpRows(store).filter((row) => row.kind === kind);
      if (asked.connection !== undefined) {
        const row = rows.find((r) => r.id === asked.connection);
        return row === undefined ? failure("no_connector") : mcpAccount(row);
      }
      if (serverFor(kind, store)?.several !== true) return asked.another === true ? failure("one_account_only") : mcpAccount(kind);
      if (asked.another === true) return setupAccount(store, kind) ?? { kind, slot: newSlot() };
      const connected = rows.filter(isSignedIn);
      if (connected.length > 1) return failure("account_needed");
      return mcpAccount(connected[0] ?? setupAccount(store, kind) ?? kind);
    } catch {
      return failure("connector_failed");
    }
  }

  function setup(store: Store, target: McpTarget): { readonly ok: true; readonly setup: McpSetupView | null } | McpFailure {
    try {
      if (serverFor(mcpAccount(target).kind, store)?.ownerClient === undefined || signedIn(store, target)) return { ok: true, setup: null };
      let kept: McpOwnerClient | undefined;
      try {
        kept = readOwnerClient(keychain(), target);
      } catch {
        return failure("keychain_failed");
      }
      return { ok: true, setup: kept === undefined ? null : { connection: mcpRow(store, target)?.id ?? null, account_address: kept.account_address ?? null, signed_in_as: signedInAs.get(keyOf(target)) ?? null } };
    } catch {
      return failure("connector_failed");
    }
  }

  async function removeSetup(store: Store, target: McpTarget, now: () => Date): Promise<{ readonly ok: true } | McpFailure> {
    try {
      if (signedIn(store, target)) return failure("setup_in_use");
      // Before the queue: a sign-in already being stored can't be cancelled and is ahead in it, so the check inside sees it.
      oauth.cancel(mcpAccount(target));
      return await exclusive(async () => {
        if (signedIn(store, target)) return failure("setup_in_use");
        try {
          deleter ??= host().secrets;
          deleter.delete(mcpClientKeychainService(target));
          deleter.delete(mcpKeychainService(target));
        } catch {
          return failure("keychain_failed");
        }
        signedInAs.delete(keyOf(target));
        // A row that lost its sign-in still names its account, which would refuse the next setup for another one.
        const row = mcpRow(store, target);
        if (row !== undefined && row.slot !== "" && row.account_address === null && row.former_address === null) store.prepare("DELETE FROM mcp_connections WHERE id = ?").run(row.id);
        else if (row !== undefined && row.account_address !== null) writeRow(store, target, row.server_url, "disconnected", null, null, null, now().toISOString());
        return { ok: true as const };
      });
    } catch {
      return failure("connector_failed");
    }
  }

  /** The row's sign-in can no longer be renewed: `expired`, one event, one notification (only on this transition). */
  function expire(store: Store, row: McpRow, now: Date): void {
    const at = now.toISOString();
    const label = serverFor(row.kind, store)?.label ?? row.kind;
    const several = mcpRows(store).filter((other) => other.kind === row.kind && isSignedIn(other)).length > 1 && row.account_address !== null;
    store.transaction(() => {
      const current = mcpRow(store, row);
      if (current === undefined || !isUsableMcpStatus(current.status)) return;
      store.prepare("UPDATE mcp_connections SET status = 'expired' WHERE id = ?").run(current.id);
      statusEvent(store, mcpRow(store, row), row.kind, at);
      recordNotification(
        store,
        {
          source: mcpExpiredSource(row),
          title: several ? `${label} needs you: ${row.account_address}`.slice(0, 200) : `The ${label} connection needs you`,
          body: several ? "Studio could not renew this sign-in. Email in this account can't be read until you reconnect it." : `Studio could not renew its sign-in to the ${label} connector, so ${label} items cannot be read until you reconnect it in Integrations.`,
        },
        now,
      );
    });
    retryAt.delete(keyOf(row));
  }

  /** Renew one `connected` row's tokens when they are near expiry. Never throws. */
  async function refreshOne(store: Store, row: McpRow, now: Date): Promise<void> {
    if (row.token_expiry === null || row.server_url === null) return;
    const expiry = Date.parse(row.token_expiry);
    if (!Number.isFinite(expiry)) return;
    const nowMs = now.getTime();
    if (expiry - nowMs > aheadMs) return;
    const pastExpiry = expiry <= nowMs;
    if (nowMs < (retryAt.get(keyOf(row)) ?? 0)) return;
    /** Look again after the back-off; `byExpiry`: at the token's expiry if that is sooner, because the answer changes then. */
    const later = (byExpiry: boolean): void => void retryAt.set(keyOf(row), byExpiry && !pastExpiry ? Math.min(nowMs + retryMs, expiry) : nowMs + retryMs);

    let credential: McpCredential | undefined;
    try {
      credential = readMcpCredential(keychain(), row);
    } catch {
      // The Keychain could not be read right now (it is locked, say): that is no reason to sign in again.
      return later(false);
    }
    // No sign-in in the Keychain, or one with nothing to renew it with: only a new sign-in helps, once the token has lapsed.
    if (credential === undefined) return expire(store, row, now);
    if (credential.refresh_token === undefined) {
      if (pastExpiry) expire(store, row, now);
      // Not yet lapsed: look again after the back-off, not on every tick (each look is a blocking Keychain read). A connect clears this.
      else later(true);
      return;
    }

    let renewed;
    try {
      renewed = await refreshMcpTokens(row.server_url, credential, now, http);
    } catch (err) {
      const kind = err instanceof McpRefreshError ? err.kind : "unanswered";
      // No answer says nothing about the sign-in, so it never ends one: a Mac that wakes with a lapsed token and no network yet only waits.
      if (kind === "unanswered") return later(false);
      if (kind === "definitive" || pastExpiry) return expire(store, row, now);
      return later(true);
    }
    const next: McpCredential = {
      ...credential,
      access_token: renewed.access_token,
      ...(renewed.refresh_token === undefined ? {} : { refresh_token: renewed.refresh_token }),
    };
    // A renewal that names no expiry leaves the access token with none we know of.
    const { expires_at: _old, ...withoutExpiry } = next;
    const stored: McpCredential = renewed.expires_at === undefined ? withoutExpiry : { ...withoutExpiry, expires_at: renewed.expires_at };
    let encoded: string;
    let previous: string;
    try {
      encoded = encodeCredential(stored);
      previous = encodeCredential(credential);
    } catch {
      // Too long to keep: the old sign-in stays, and is tried again later.
      retryAt.set(keyOf(row), nowMs + retryMs);
      return;
    }
    const outcome = swapKeychain(mcpKeychainService(row), encoded, previous);
    if (outcome === "lost") return expire(store, row, now);
    if (outcome === "restored") {
      retryAt.set(keyOf(row), nowMs + retryMs);
      return;
    }
    retryAt.delete(keyOf(row));
    store.prepare("UPDATE mcp_connections SET token_expiry = ? WHERE id = ?").run(renewed.expires_at ?? null, row.id);
  }

  async function refreshDue(store: Store, now: Date): Promise<void> {
    try {
      const nowMs = now.getTime();
      if (!Number.isFinite(nowMs)) return;
      // Nothing near expiry: no queue, no Keychain read, no request.
      const due = mcpRows(store).filter((row) => {
        if (!isUsableMcpStatus(row.status) || row.token_expiry === null) return false;
        const expiry = Date.parse(row.token_expiry);
        return Number.isFinite(expiry) && expiry - nowMs <= aheadMs && nowMs >= (retryAt.get(keyOf(row)) ?? 0);
      });
      if (due.length === 0) return;
      await exclusive(async () => {
        for (const row of due) {
          // The row may have changed (disconnected, reconnected) while this waited its turn.
          const fresh = mcpRow(store, row);
          if (fresh === undefined || !isUsableMcpStatus(fresh.status)) continue;
          try {
            await refreshOne(store, fresh, now);
          } catch {
            // One row's failure never stops the others, and never reaches `due_work_failed`'s clipped error text.
          }
        }
      });
    } catch {
      // Due work never throws: its error text would be recorded in an event.
    }
  }

  return {
    target: targetOf,
    connect,
    cancel: (target) => ({ cancelled: oauth.cancel(target) }),
    disconnect,
    setup,
    removeSetup,
    refreshDue,
    oauth,
  };
}

// ---- The part -------------------------------------------------------------------

/** The shipped connector: the real Keychain and HTTP, each resolved only when a route or tick needs it. */
export const mcpConnector: McpConnector = createMcpConnector();

/** The renewal as due work, on the loop's clock. */
export const mcpRefreshDueWork: DueWorkFn = (ctx) => mcpConnector.refreshDue(ctx.store, ctx.now());

/** The `mcp` part (phase 8 item 06): the owner routes and the renewal. Its session tools are built per session (`tools.ts`), so it contributes none. */
export const mcpPart: IntegrationsPart = Object.freeze({
  name: "mcp",
  tools: Object.freeze([]),
  routes: mcpRoutes(mcpConnector),
  subcommands: Object.freeze([]),
  handlers: Object.freeze({}),
  dueWork: Object.freeze([mcpRefreshDueWork]),
});
