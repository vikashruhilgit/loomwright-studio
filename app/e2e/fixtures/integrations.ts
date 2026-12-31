// Integrations' canned kernel data (phase 6 item 11) for `startFixtureKernel({ routes })`.
//
// The kernel's connector routes, served as the real ones answer where the
// app can tell (`kernel/src/integrations/github/routes.ts`):
//   GET  /connectors                 the GitHub row for the current state (or none)
//   POST /connectors/github/token    records the body it was sent; answers the row,
//                                    or the 422 refusals `token_invalid` and
//                                    `token_write_scoped` (with `write_permissions`)
//   POST /connectors/github/disconnect  records the call; the row reads `disconnected`
//   GET  /connectors/github/repos    records the query; `?refresh=1` re-reads, and
//                                    the answer then carries one more repo
//   POST /connectors/github/app/setup         records the call; answers the loopback `setup_url`
//                                    (this kernel's port, the `/connectors/github/app/start`
//                                    path, a `state` query) and the window's `expires_at`, or
//                                    a 422 refusal in the setup reasons (`refuseSetup`)
//   POST /connectors/github/app/setup/cancel  records the call; answers `{cancelled: true}`
// Every change appends a `connector_status` event, as the kernel does, and that
// event is how the screen learns: the spec never edits the screen. A refused
// first connect leaves a `rejected` row (the kernel's `refuse(`), a refused
// replace leaves the current row unchanged.
//
// The token route can be held open (`holdToken` / `releaseToken`) to show the
// sheet's "connecting" phase, and `GET /connectors` can be made to drop the
// connection (`dropNextRead`: the kernel goes away while the app asks), which
// the app reports as status 0, the kernel-unreachable state. The roster
// (`GET /agents`) is Team's fixture roster: Mason holds the GitHub grant,
// Wright and Ada do not.
//
// The GitHub App path (GitHub App 4) is driven the way `docs/architecture/app.md` defines its signals,
// because the contract fixes neither: `change("app-created")` is "Create done, now Install" (the row
// becomes an App with its slug and no installation, plus a non-refusal `connector_status`, which moves
// the sheet to step 2), `change("app-connected")` is the install landing, `change("app-revoked")` is GitHub
// refusing the key later, and `refuseSetup(reason)` / `refuseEvent(reason)` are a refusal answered by the
// setup route or arriving as the `refused` field of a `connector_status` payload. Every refusal carries
// `RAW_REFUSAL_MESSAGE`, which the screen must never show. The fixture carries only the fields `Connector`
// has (`method`, `app_slug`, `installation_id`), never an invented App name.
//
// The switch from a token (phase 7 item 09) is driven by `appStored()`, which is the kernel's `storeApp` over the
// row that exists (`kernel/src/integrations/github/app-port.ts`): the App's slug is recorded on the row, `method`,
// `status`, the account, the repos and the permissions stay as they were (a token stays in use), and exactly one
// `connector_status` event is appended, with the row's unchanged status and no `refused`. That event is the setup
// dialog's step-2 signal. It is not an `AppState` and it is not `app-created`: that one makes an App row, which a
// token connection never becomes before the install. The install itself is `change("app-connected")`, which mirrors
// `recordInstallation` (the token item gone, the row an App, connected).
//
// Phase 8 (Jira and ClickUp connect, the App upgrade, the repo policy card) adds, all opt-in so every phase 6 and 7 spec
// sees the answers it always did (no MCP row, no repo, `GET /connectors` carrying `mcp_connections: []`):
//   POST /connectors/mcp/:kind/connect          records the kind; answers an `authorize_url` (a distinct https address per
//                                    call, `https://auth.example.test/<kind>/authorize?state=fixture-mcp-<n>`) with the
//                                    window's `expires_at`, or the refusal set by `refuseMcpConnect`
//   POST /connectors/mcp/:kind/connect/cancel   records the kind; answers `{cancelled: true}`
//   POST /connectors/mcp/:kind/disconnect       records the kind; the row reads `disconnected`, with an event
//   GET  /connectors/github/app/upgrade         records the read; answers the `url` (`setUpgradeUrl`, default `UPGRADE_URL`)
//   GET  /repos/policy                          records the read; answers the repos given as `policies`
//   POST /repos/policy/:owner/:repo             records the repo and body; answers the repo with that policy set
//   POST /repos/policy/:owner/:repo/detect      records the repo; answers the repo with a fresh `read_at`
//   GET  /connectors/mcp/:kind/setup            the key no sign-in finished, for Gmail (`gmailKey`) and Google Calendar (`calendarKey`); `/setup/remove` deletes it
//   GET  /agents/:id                            Mason's detail only, carrying `settings.content.connectors[<kind>]`
// `changeMcp(kind, state)` is the kernel changing an MCP row (state, then a `connector_status` event, which is how the
// screen learns); `refuseMcpEvent` is a connect refused as the `refused` field of a `connector_status` payload. An MCP
// refusal's `message` is `MCP_REFUSAL_MESSAGE`: the screen shows it as plain text beside the code, never as markup.
//
// Every value here is fixture data: no real account, repo or token.
import type { Page } from "@playwright/test";
import type {
  AgentDetailResponse,
  Connector,
  ConnectorChangeResponse,
  ConnectorReposResponse,
  ConnectorsResponse,
  EventFrame,
  GitHubAppSetupCancelResponse,
  GitHubAppSetupRefusal,
  GitHubAppSetupResponse,
  GitHubAppUpgradeResponse,
  McpCapability,
  McpConnection,
  McpFormerAccount,
  McpConnectResponse,
  McpSetupResponse,
  RepoPoliciesResponse,
  RepoPolicy,
  RepoPolicySetBody,
  RosterEntry,
  TelegramPairResponse,
  TelegramResponse,
  YahooConnectResponse,
  YahooDisconnectResponse,
} from "../../src/api/contract";
import type { FixtureAnswer, FixtureKernel, FixtureKernelOptions, FixtureRequest } from "../fixture-kernel";
import { cannedGateway, cannedTelegram } from "../fixture-kernel";
import { ADA, MASON, WRIGHT } from "./team";

/** A distinctive token: the secrecy checks search every page text, attribute and console line for exactly this string. */
export const TOKEN = "github_pat_E2ESECRET0123456789abcdefghij";
/** The token pasted in replace mode. */
export const NEW_TOKEN = "github_pat_E2ENEWSECRET9876543210zyxwvuts";

export const ACCOUNT = "studio-fixture";

/** The fixture App's slug and installation, and the two repos chosen at install (not the token's three, so the lists cannot be confused). */
export const APP_SLUG = "studio-fixture-reader";
export const APP_INSTALLATION = 51234567;
export const APP_REPOS = ["studio-fixture/site", "studio-fixture/notes-cli"] as const;

/** A kernel `message` on every App refusal: the screen shows the mockup's copy and must never show this. */
export const RAW_REFUSAL_MESSAGE = "RAW-KERNEL-MESSAGE do not render this";

/** The repos the token reaches, and the one a refresh adds. */
export const REPOS = ["studio-fixture/site", "studio-fixture/notes-cli", "studio-fixture/dotfiles"] as const;
export const REFRESHED_REPO = "studio-fixture/new-repo";

const DAY_MS = 86_400_000;
const CREATED = "2026-10-21T09:00:00.000Z";

/**
 * The address `GET /connectors/github/app/upgrade` answers by default: where the owner accepts the App's new permissions.
 * Its path ends in `/permissions`, which none of the main process's fixed GitHub forms allows, so the channel opens it
 * only because the kernel answered it.
 */
export const UPGRADE_URL = `https://github.com/settings/apps/${APP_SLUG}/permissions`;

/** The ticket trackers among the MCP kinds (phase 8's specs iterate these). */
export type McpKind = "jira" | "clickup";
export const MCP_KINDS: readonly McpKind[] = ["jira", "clickup"];
/** Every MCP kind Studio lists (`McpConnectionKind`): the trackers and Slack (D75). */
export type AnyMcpKind = McpKind | "slack" | "gmail" | "google_calendar";
export const ALL_MCP_KINDS: readonly AnyMcpKind[] = [...MCP_KINDS, "slack", "gmail", "google_calendar"];
/** The number of the first Gmail account's row (D226). */
export const GMAIL_ID = 5;
/** The number of the first Yahoo mailbox's row (D320). */
export const YAHOO_ID = 30;
/** The number of Google Calendar's row, of which there is one (D265). */
export const CALENDAR_ID = 50;
/** The app password the fixture's Yahoo accepts (invented); any other is refused. */
export const YAHOO_PASSWORD = "abcd efgh ijkl mnop";
/** The account Gmail's and Google Calendar's rows name (invented). */
export const MAILBOX = "studio-fixture@example.test";
/** An MCP row: no row yet, connected, past its refresh, or disconnected (the row the kernel keeps). */
export type McpRowState = "none" | "connected" | "expired" | "disconnected";

/** Each kind's workspace address and the tools the kernel kept after connect (invented; Jira is a stub in the real build). */
export const MCP_SERVER: Readonly<Record<AnyMcpKind, string>> = {
  jira: "https://mcp.jira.example.test/studio-fixture",
  clickup: "https://mcp.clickup.example.test/studio-fixture",
  slack: "https://mcp.slack.com/mcp",
  gmail: "https://gmailmcp.googleapis.com/mcp/v1",
  google_calendar: "https://calendarmcp.googleapis.com/mcp/v1",
};
export const MCP_TOOLS: Readonly<Record<AnyMcpKind, readonly string[]>> = {
  jira: ["getJiraIssue", "searchJiraIssues", "transitionJiraIssue"],
  clickup: ["get_task", "search_tasks", "update_task"],
  slack: ["slack_read_channel", "slack_read_thread", "slack_search_public", "slack_send_message"],
  gmail: ["email_search", "email_read", "email_draft"],
  google_calendar: ["calendar_list", "calendar_read"],
};
/** Each kind's tools in plain groups, as the kernel answers them: no group is made up in the app. */
export const MCP_GROUPS: Readonly<Record<AnyMcpKind, readonly McpCapability[]>> = {
  jira: [
    { id: "read", label: "Read tickets", changes: false, tools: ["getJiraIssue", "searchJiraIssues"] },
    { id: "status", label: "Change a ticket's status", changes: true, tools: ["transitionJiraIssue"] },
  ],
  clickup: [
    { id: "read", label: "Read tickets", changes: false, tools: ["get_task", "search_tasks"] },
    { id: "update", label: "Update tickets", changes: true, tools: ["update_task"] },
  ],
  slack: [
    { id: "read", label: "Read channels, threads and files", changes: false, tools: ["slack_read_channel", "slack_read_thread"] },
    { id: "search", label: "Search messages and files", changes: false, tools: ["slack_search_public"] },
    { id: "post", label: "Post messages", changes: true, tools: ["slack_send_message"] },
  ],
  gmail: [
    { id: "read", label: "Search and read email", changes: false, tools: ["email_search", "email_read"] },
    { id: "draft", label: "Write drafts", changes: true, tools: ["email_draft"] },
  ],
  google_calendar: [{ id: "read", label: "Read the calendar", changes: false, tools: ["calendar_list", "calendar_read"] }],
};
/** D220: the tick Google is asked for only when the owner first wants it. */
const SEND = { id: "send", label: "Send email" } as const;
/** The tools Mason holds, when the fixture gives him any (`masonTools`): the reads, not the tool that changes things. */
export const MASON_MCP_TOOLS: Readonly<Record<McpKind, readonly string[]>> = {
  jira: ["getJiraIssue", "searchJiraIssues"],
  clickup: ["get_task", "search_tasks"],
};
/** A refusal's `message` as the vendor or kernel might send it: markup the screen must show as text, never as elements. */
export const MCP_REFUSAL_MESSAGE = "<b>MCP-KERNEL-MESSAGE</b> keep this as text";

/** A connect the kernel refuses: any non-2xx answer is one refused state in the screen. */
export interface McpConnectRefusal {
  readonly status: number;
  readonly error: string;
  readonly message?: string;
}

/** The GitHub App's states: Create is done (no installation yet), installed and connected, refused by GitHub after it was installed, and installed but holding fewer permissions than Studio now asks for. */
export type AppState = "app-created" | "app-connected" | "app-revoked" | "app-needs-permissions";
export type ConnectorState = Connector["status"] | AppState | "none";
export type Refusal = "token_invalid" | "token_write_scoped";

/** The repos the policy card is drawn for: one with a proposal, one with a detection and no proposal, two GitHub cannot protect. */
export const POLICY_REPOS = {
  proposed: "studio-fixture/site",
  none: "studio-fixture/notes-cli",
  trust: "studio-fixture/dotfiles",
  safe: "studio-fixture/vault",
} as const;

/** A detection as the kernel reads it from GitHub, dated now. */
export function detection(repo: string, overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return { repo, protection: "protected", required_reviews: 2, required_checks: ["ci"], pushers: ["studio-fixture", "studio-dev"], default_branch: "main", private: false, read_at: new Date().toISOString(), ...overrides };
}

/** The four repos of `POLICY_REPOS`, none with a policy set yet (a fresh copy each call; pass as `policies`). */
export function policyRepos(): RepoPolicy[] {
  const unset = { kind: null, required_reviews: null, trust_unprotected: false, set_by: null, set_at: null } as const;
  const unavailable = (repo: string): RepoPolicy => ({
    ...unset,
    repo,
    detected: detection(repo, { protection: "protection_unavailable", required_reviews: null, required_checks: [], private: true }),
    proposal: { kind: null, required_reviews: null, choices: ["make_public_or_upgrade", "trust_unprotected", "safe_mode"] },
  });
  return [
    { ...unset, repo: POLICY_REPOS.proposed, detected: detection(POLICY_REPOS.proposed), proposal: { kind: "reviews", required_reviews: 2 } },
    { ...unset, repo: POLICY_REPOS.none, detected: detection(POLICY_REPOS.none, { protection: "unprotected", required_reviews: null, required_checks: [] }), proposal: null },
    unavailable(POLICY_REPOS.trust),
    unavailable(POLICY_REPOS.safe),
  ];
}

export interface IntegrationsFixtureOptions {
  /** The GitHub connector's state from the start (default: none, "not connected"). */
  readonly connector?: ConnectorState;
  /** Each MCP kind's row from the start (default: no row, "not connected"). */
  readonly mcp?: Readonly<Partial<Record<AnyMcpKind, McpRowState>>>;
  /** Gmail: the kernel keeps a key no sign-in finished (D226), and the account it is for; `null` for one kept before Studio asked. */
  readonly gmailKey?: string | null;
  /** D226: the accounts connected after the first, whose numbers follow its own (`GMAIL_ID`), and those that were connected once. */
  readonly gmailMore?: readonly { readonly address: string; readonly state: "connected" | "expired" }[];
  readonly gmailFormer?: readonly McpFormerAccount[];
  /** Yahoo mailboxes that are connected (D320), numbered from `YAHOO_ID`. */
  readonly yahoo?: readonly { readonly address: string; readonly state: "connected" | "expired" }[];
  /** Google Calendar (D265): the kernel keeps a key no sign-in finished, for this account. */
  readonly calendarKey?: string;
  /** D251: the sign-in is from before sending needed another permission, so it must be made again. */
  readonly gmailSignInAgain?: boolean;
  /** What `GET /repos/policy` answers (default: no repos reached). */
  readonly policies?: readonly RepoPolicy[];
  /** What `GET /connectors/github/app/upgrade` answers (default: `UPGRADE_URL`; `null`: the install needs nothing). */
  readonly upgradeUrl?: string | null;
  /** The MCP tools Mason holds per kind: the roster then says he holds the kind, and his `GET /agents/mason` lists them. */
  readonly masonTools?: Readonly<Partial<Record<McpKind, readonly string[]>>>;
  /** The whole roster, in place of Team's three (`masonTools` is then unused by it). */
  readonly roster?: readonly RosterEntry[];
  /** Tools every connected MCP kind also offers that no group names. */
  readonly otherTools?: readonly string[];
  /** How Telegram stands from the start (default: no bot). */
  readonly telegram?: Partial<TelegramResponse["telegram"]>;
  /** Whether questions go to the phone (default: they do not). */
  readonly remote?: boolean;
}

export interface IntegrationsFixture {
  /** Nothing is connected from the start, so the screen opens on the first-time page. */
  readonly startsEmpty: boolean;
  /** Every `POST /agents/:id/set`, in order: the agent and the body. A tick changes the roster and sends its event. */
  readonly grantSets: readonly { readonly id: string; readonly body: unknown }[];
  /** The next `POST /agents/:id/set` is refused with a write failure. */
  refuseNextGrant(): void;
  /** Pass to `startFixtureKernel`. */
  readonly options: FixtureKernelOptions;
  /** Every `POST /connectors/github/token` body, in order (what the main process posted). */
  readonly tokens: unknown[];
  /** Every `POST /connectors/github/disconnect` body, in order. */
  readonly disconnects: unknown[];
  /** Every `GET /connectors/github/repos` query, in order. */
  readonly repoReads: Readonly<Record<string, string>>[];
  /** Every `POST /connectors/github/app/setup` body, in order. */
  readonly setups: unknown[];
  /** Every `POST /connectors/github/app/setup/cancel` body, in order. */
  readonly cancels: unknown[];
  /** The `setup_url` each setup call answered, in order (the address the sheet must open through the channel). */
  readonly setupUrls: string[];
  /** The kind of every `POST /connectors/mcp/:kind/connect`, in order (refused ones included). */
  readonly mcpConnects: AnyMcpKind[];
  /** The body of every `POST /connectors/mcp/:kind/connect`, in order (`undefined` when none was sent). */
  readonly mcpConnectBodies: unknown[];
  /** Each call to a Yahoo route, in order (D320). */
  readonly yahooCalls: { path: string; body: unknown }[];
  /** A Yahoo mailbox's state as the kernel changes it, with its event. */
  changeYahoo(id: number, next: "connected" | "expired"): void;
  /** The kind of every `POST /connectors/mcp/:kind/connect/cancel`, in order. */
  readonly mcpCancels: AnyMcpKind[];
  /** The kind of every `POST /connectors/mcp/:kind/disconnect`, in order. */
  readonly mcpDisconnects: AnyMcpKind[];
  /** One entry per `POST /connectors/mcp/gmail/setup/remove`. */
  readonly gmailRemovals: unknown[];
  /** The `authorize_url` each accepted connect answered, in order (the address the pane must open through the channel). */
  readonly mcpUrls: string[];
  /** The `expires_at` each accepted connect answered, in order. */
  readonly mcpExpiries: string[];
  /** Every `GET /connectors/github/app/upgrade` query, in order. */
  readonly upgradeReads: Readonly<Record<string, string>>[];
  /** Every `GET /repos/policy` query, in order. */
  readonly policyReads: Readonly<Record<string, string>>[];
  /** Every `POST /repos/policy/:owner/:repo` (`repo` as `owner/name`, with the body it was sent), in order. */
  readonly policySets: { readonly repo: string; readonly body: unknown }[];
  /** The repo (`owner/name`) of every `POST /repos/policy/:owner/:repo/detect`, in order. */
  readonly policyDetects: string[];
  /** Give the routes the started kernel, so they can append events and `dropNextRead` can close it. */
  attach(kernel: FixtureKernel): void;
  /** Change what `GET /connectors` answers next (no event: use `change` for the kernel's behaviour). */
  setConnector(state: ConnectorState): void;
  /** `setConnector`, then a `connector_status` event: the kernel changing the connector. */
  change(state: ConnectorState): void;
  /**
   * The kernel's `storeApp` over the current row: the App's slug is recorded on it, its method, status and the rest stay
   * as they were, and one non-refusal `connector_status` event is appended (the setup dialog's step-2 signal). With no
   * row at all it creates one, which is `change("app-created")`.
   */
  appStored(): void;
  /** The next token is refused with this error (`undefined`: accepted again). */
  refuse(error: Refusal | undefined): void;
  /** The token route holds each request open until `releaseToken`. */
  holdToken(): void;
  /** Answer every held token request (and stop holding). */
  releaseToken(): void;
  /** The next `GET /connectors` closes the kernel without an answer: the app's read gets status 0. */
  dropNextRead(): void;
  /** The next setup call is refused with this reason (`undefined`: accepted again). */
  refuseSetup(reason: GitHubAppSetupRefusal | undefined): void;
  /**
   * The kernel refusing a running setup: a `connector_status` event whose payload carries `refused: reason`
   * (and `write_permissions` for `token_write_scoped`, `app_slug` when given). The row does not change.
   */
  refuseEvent(reason: GitHubAppSetupRefusal, extra?: Readonly<Record<string, unknown>>): void;
  /** Change what `GET /connectors` answers for `kind` next (no event: use `changeMcp` for the kernel's behaviour). */
  setMcp(kind: AnyMcpKind, state: McpRowState): void;
  /** `setMcp`, then a `connector_status` event: the kernel changing the MCP connection. */
  changeMcp(kind: AnyMcpKind, state: McpRowState): void;
  /** The next connect is refused with this answer (`undefined`: accepted again). */
  refuseMcpConnect(refusal: McpConnectRefusal | undefined): void;
  /** The kernel refusing a waiting connect: a `connector_status` event of `kind` whose payload carries `refused: code` and `MCP_REFUSAL_MESSAGE`. The row does not change. */
  refuseMcpEvent(kind: AnyMcpKind, code: string, extra?: Readonly<Record<string, unknown>>): void;
  /** Gmail: one account by its number (D226), then its `connector_status` event. A number no account has yet connects the one being added. */
  changeGmail(id: number, state: "connected" | "expired"): void;
  /** The owner signed in at Google as another account than the one typed (D226). */
  signInAsOther(address: string, kind?: "gmail" | "google_calendar"): void;
  /** What `GET /connectors/github/app/upgrade` answers next. */
  setUpgradeUrl(url: string | null): void;
  /** An event with the next id. */
  event(kind: string, payload: unknown): EventFrame;
}

/** The status the kernel gives a row in `state`. */
function statusOf(state: Exclude<ConnectorState, "none">): Connector["status"] {
  if (state === "app-connected") return "connected";
  if (state === "app-needs-permissions") return "needs_permissions";
  if (state === "app-created" || state === "app-revoked") return "rejected";
  return state;
}

/** The GitHub row in a token `state`, with the dates relative to now (so "88 days left" holds whenever the spec runs). */
export function connectorRow(state: Exclude<ConnectorState, "none" | AppState>): Connector {
  const dead = state === "rejected" || state === "disconnected";
  const days = state === "expiring" ? 8 : state === "expired" ? -3 : 88;
  return {
    id: 1,
    kind: "github",
    status: state,
    account_login: dead ? null : ACCOUNT,
    permissions: dead ? null : { metadata: "read", pull_requests: "read", contents: "read" },
    permissions_source: dead ? null : "reported",
    permissions_declared_at: null,
    reachable_repos: dead ? null : [...REPOS],
    expires_at: dead ? null : new Date(Date.now() + days * DAY_MS).toISOString(),
    verified_at: dead ? null : new Date().toISOString(),
    created_at: CREATED,
    updated_at: new Date().toISOString(),
  };
}

/**
 * The GitHub row of an App connection. `app-created`: Create is done, so the App's slug is known and nothing is installed
 * (a `rejected` row without an installation, which the screen reads as not connected). `app-connected`: installed, with
 * the permissions Studio needs (D185), the two repos chosen at install and no expiry (an App's token renews itself).
 * `app-revoked`: GitHub refused the key after the install (`rejected`, slug and installation kept, the last read kept).
 */
export function appConnectorRow(state: AppState): Connector {
  const created = state === "app-created";
  return {
    id: 1,
    kind: "github",
    status: statusOf(state),
    account_login: created ? null : ACCOUNT,
    // D185: the App holds exactly what Studio needs. An install made read-only
    // (`app-needs-permissions`) still holds the old read set: the kernel reads it `needs_permissions` until GitHub reports the new one.
    permissions: created ? null : state === "app-needs-permissions" ? { metadata: "read", pull_requests: "read", contents: "read" } : { administration: "read", checks: "write", contents: "write", issues: "write", metadata: "read", pull_requests: "write", statuses: "read" },
    permissions_source: created ? null : "reported",
    permissions_declared_at: null,
    method: "app",
    app_slug: APP_SLUG,
    installation_id: created ? null : APP_INSTALLATION,
    reachable_repos: created ? null : [...APP_REPOS],
    expires_at: null,
    verified_at: created ? null : new Date(Date.now() - (state === "app-revoked" ? 3 * 3_600_000 : 0)).toISOString(),
    created_at: CREATED,
    updated_at: new Date().toISOString(),
  };
}

/** The row for any state but `none`. */
function rowOf(state: Exclude<ConnectorState, "none">): Connector {
  return state === "app-created" || state === "app-connected" || state === "app-revoked" || state === "app-needs-permissions" ? appConnectorRow(state) : connectorRow(state);
}

/** The `mcp_connections` row of `kind` in `state`; `none` has no row. Dates are relative to now. */
function mcpConnectionRow(kind: AnyMcpKind, state: Exclude<McpRowState, "none">, other: readonly string[], sends: boolean, again: boolean, account = { id: GMAIL_ID, address: MAILBOX }): McpConnection {
  const live = state === "connected" || state === "expired";
  const more = kind === "gmail" && sends;
  return {
    kind,
    server_url: live ? MCP_SERVER[kind] : null,
    status: state,
    granted_tools: live ? [...MCP_TOOLS[kind], ...(more ? ["email_send"] : []), ...other] : [],
    capabilities: live ? [...MCP_GROUPS[kind], ...(more ? [{ ...SEND, changes: true, tools: ["email_send"] }] : [])] : [],
    can_ask: live && kind === "gmail" && !sends ? [again ? { ...SEND, again: ["email_send"] } : SEND] : [],
    other_tools: live ? other : [],
    token_expiry: state === "connected" ? new Date(Date.now() + 55 * 60_000).toISOString() : null,
    account_address: live && kind === "gmail" ? account.address : live && kind === "google_calendar" ? MAILBOX : null,
    ...(kind === "gmail" ? { id: account.id, first: account.id === GMAIL_ID } : {}),
  };
}

/** A Yahoo mailbox in `mcp_connections` (D320): Gmail's four boxes, and no page of the service's to ask at. */
function yahooRow({ id, address, state }: { readonly id: number; readonly address: string; readonly state: "connected" | "expired" }): McpConnection {
  return { ...mcpConnectionRow("gmail", state, [], true, false, { id, address }), kind: "yahoo", server_url: null, token_expiry: null, first: false };
}

const connectorIdOf = (kind: AnyMcpKind): number => ({ jira: 2, clickup: 3, slack: 4, gmail: GMAIL_ID, google_calendar: CALENDAR_ID })[kind];

/** The connector row a disconnect answers (the contract's `ConnectorChangeResponse` carries a `Connector`). */
function disconnectedRow(kind: AnyMcpKind): Connector {
  return { ...connectorRow("disconnected"), id: connectorIdOf(kind), kind };
}

/** The roster as `GET /agents` answers it: Team's, with Mason holding each MCP kind he is given tools of. */
function rosterOf(masonTools: IntegrationsFixtureOptions["masonTools"]): RosterEntry[] {
  const kinds = MCP_KINDS.filter((kind) => masonTools?.[kind] !== undefined);
  return [
    { ...WRIGHT, connector_grants: {} },
    { ...MASON, connectors: [...(MASON.connectors ?? []), ...kinds], connector_grants: { github: "read", ...masonTools } },
    { ...ADA, connector_grants: {} },
  ];
}

/** Mason's `GET /agents/:id`: the parsed settings carry `connectors[<kind>]` for each MCP kind he holds. */
function masonDetail(masonTools: IntegrationsFixtureOptions["masonTools"]): AgentDetailResponse {
  const [, mason] = rosterOf(masonTools) as [RosterEntry, RosterEntry, RosterEntry];
  const connectors = Object.fromEntries(MCP_KINDS.flatMap((kind) => (masonTools?.[kind] === undefined ? [] : [[kind, masonTools[kind]]])));
  return { agent: mason, settings: { file: "config/agents/mason.json", content: { connectors }, error: null }, never: null, workspaces: null, memory: { dir: "", files: [] }, charter: null };
}

/** How long the setup window stays open. */
const SETUP_WINDOW_MS = 10 * 60_000;

export function integrationsFixture(options: IntegrationsFixtureOptions = {}): IntegrationsFixture {
  const tokens: unknown[] = [];
  const disconnects: unknown[] = [];
  const repoReads: Record<string, string>[] = [];
  const setups: unknown[] = [];
  const cancels: unknown[] = [];
  const setupUrls: string[] = [];
  let setupRefusal: GitHubAppSetupRefusal | undefined;
  let state: ConnectorState = options.connector ?? "none";
  let refusal: Refusal | undefined;
  let gate: Promise<void> | undefined;
  let open: (() => void) | undefined;
  let drop = false;
  let kernel: FixtureKernel | undefined;
  let nextId = 1;
  /** `storeApp` has recorded the App's slug on the token row (a row the kernel keeps, even after a Disconnect). */
  let slugStored = false;
  /** When a `?refresh=1` read last added its repo to the ones the kernel stores (`undefined`: not since the last connect). */
  let refreshedAt: string | undefined;
  // Phase 8.
  const mcpConnects: AnyMcpKind[] = [];
  const mcpConnectBodies: unknown[] = [];
  const mcpCancels: AnyMcpKind[] = [];
  const mcpDisconnects: AnyMcpKind[] = [];
  const mcpUrls: string[] = [];
  const mcpExpiries: string[] = [];
  const upgradeReads: Record<string, string>[] = [];
  const policyReads: Record<string, string>[] = [];
  const policySets: { repo: string; body: unknown }[] = [];
  const policyDetects: string[] = [];
  const mcp: Record<AnyMcpKind, McpRowState> = { jira: options.mcp?.jira ?? "none", clickup: options.mcp?.clickup ?? "none", slack: options.mcp?.slack ?? "none", gmail: options.mcp?.gmail ?? "none", google_calendar: options.mcp?.google_calendar ?? "none" };
  /** Google Calendar (D265): the account of the key the kernel keeps. */
  let calendarKey: { readonly address: string } | undefined = options.calendarKey === undefined ? undefined : { address: options.calendarKey };
  let calendarSignedInAs: string | null = null;
  /** Gmail: the kernel has the owner's key (D212), which it keeps once a window opened with it. */
  let gmailKey = options.gmailKey !== undefined || (options.mcp?.gmail !== undefined && options.mcp.gmail !== "none" && options.mcp.gmail !== "disconnected");
  /** Gmail: the account the owner said the key is for, and the other one the last sign-in was made with (D226). */
  let gmailFor: string | null = options.gmailKey ?? null;
  let gmailSignedInAs: string | null = null;
  const gmailRemovals: unknown[] = [];
  /** Gmail: the accounts after the first, and whether the key that waits is for one more beside those connected (D226). */
  let gmailMore = (options.gmailMore ?? []).map((account, at) => ({ id: GMAIL_ID + 1 + at, ...account }));
  let gmailAdding = options.gmailKey !== undefined && options.mcp?.gmail === "connected";
  /** Gmail: Google was asked to allow sending, and did (D220). */
  let gmailSends = false;
  let gmailAskedToSend = false;
  let mcpRefusal: McpConnectRefusal | undefined;
  let upgradeUrl: string | null = options.upgradeUrl === undefined ? UPGRADE_URL : options.upgradeUrl;
  let policies: RepoPolicy[] = (options.policies ?? []).map((policy) => ({ ...policy }));

  const event =(kind: string, payload: unknown): EventFrame => ({ type: "event", id: nextId++, at: new Date().toISOString(), kind, session_id: null, task_id: null, payload });
  const change = (next: ConnectorState): void => {
    state = next;
    if (next !== "none") kernel?.appendEvent(event("connector_status", { connector_id: 1, kind: "github", status: statusOf(next) }));
  };
  /**
   * The row `GET /connectors` answers: the repos of the last refresh and when it read them, which the kernel stores on the row
   * (`refreshRepos` in `connector.ts`); and for a token's row, the App's slug once `storeApp` recorded it.
   */
  const answerRow = (current: Exclude<ConnectorState, "none">): Connector => {
    const fresh = rowOf(current);
    const row = refreshedAt === undefined || fresh.reachable_repos === null ? fresh : { ...fresh, reachable_repos: [...fresh.reachable_repos, REFRESHED_REPO], verified_at: refreshedAt };
    return slugStored && row.method !== "app" ? { ...row, app_slug: APP_SLUG } : row;
  };
  /** A token is in use: connected, expiring or expired. */
  const hasToken = (): boolean => state === "connected" || state === "expiring" || state === "expired";
  const setMcp = (kind: AnyMcpKind, next: McpRowState): void => {
    mcp[kind] = next;
    if (kind === "gmail") gmailSends = next === "connected" ? gmailSends || gmailAskedToSend : next === "expired" && gmailSends;
  };
  const changeMcp = (kind: AnyMcpKind, next: McpRowState): void => {
    setMcp(kind, next);
    if (next !== "none") kernel?.appendEvent(event("connector_status", { connector_id: connectorIdOf(kind), kind, status: next }));
  };
  const changeGmail = (id: number, next: "connected" | "expired"): void => {
    if (id === GMAIL_ID) return changeMcp("gmail", next);
    if (gmailMore.some((account) => account.id === id)) gmailMore = gmailMore.map((account) => (account.id === id ? { ...account, state: next } : account));
    else {
      gmailMore = [...gmailMore, { id, address: gmailFor ?? "", state: next }];
      gmailAdding = false;
    }
    kernel?.appendEvent(event("connector_status", { connector_id: id, kind: "gmail", status: next }));
  };
  let yahoo = (options.yahoo ?? []).map((account, at) => ({ id: YAHOO_ID + at, ...account }));
  let yahooLeft: readonly McpFormerAccount[] = [];
  const yahooCalls: { path: string; body: unknown }[] = [];
  const yahooStatus = (id: number, next: McpConnection["status"]) => kernel?.appendEvent(event("connector_status", { connector_id: id, kind: "yahoo", status: next }));
  /** The MCP kind a route's `:kind` names, else `undefined` (the kernel would refuse it). */
  let roster: readonly RosterEntry[] = options.roster ?? rosterOf(options.masonTools);
  const grantSets: { id: string; body: unknown }[] = [];
  let refuseGrant = false;
  /** One kind's grant as the page writes it: `slack:<tool>[,<tool>...]` or `slack:none`, and GitHub's level as `github`, `github:write` or `github:none`. */
  const setGrant = (req: FixtureRequest): FixtureAnswer => {
    const id = req.params.id ?? "";
    grantSets.push({ id, body: req.body });
    if (refuseGrant) {
      refuseGrant = false;
      return { status: 500, body: { error: "settings_write_failed", message: "the settings file could not be written" } };
    }
    const value = String((req.body as { readonly value?: unknown }).value);
    const [target = "", rest = "read"] = value.split(":");
    // `gmail/<address>` is one mailbox's ticks (D226); `gmail` is then all of them together, as the kernel answers it.
    const [kind = "", mailbox] = target.split("/");
    if (mailbox !== undefined) {
      const grants = roster.find((agent) => agent.id === id)?.connector_grants;
      const mailboxes = { ...(grants?.mailboxes ?? (grants?.gmail === undefined ? {} : { [MAILBOX]: grants.gmail })), [mailbox]: rest === "none" ? [] : rest.split(",") };
      roster = roster.map((agent) => (agent.id === id ? { ...agent, connector_grants: { ...grants, gmail: [...new Set(Object.values(mailboxes).flat())], mailboxes } } : agent));
      kernel?.appendEvent(event("agent_settings_set", { agent_id: id, field: "connectors" }));
      return { status: 200, body: { agent: roster.find((agent) => agent.id === id) } };
    }
    const { [kind]: _before, ...others } = (roster.find((agent) => agent.id === id)?.connector_grants ?? {}) as Record<string, unknown>;
    const grant = rest === "none" ? {} : { [kind]: kind === "github" ? rest : rest.split(",") };
    roster = roster.map((agent) => (agent.id === id ? { ...agent, connector_grants: { ...others, ...grant } as RosterEntry["connector_grants"] } : agent));
    kernel?.appendEvent(event("agent_settings_set", { agent_id: id, field: "connectors" }));
    return { status: 200, body: { agent: roster.find((agent) => agent.id === id) } };
  };
  const telegram: TelegramResponse["telegram"] = { ...cannedTelegram().telegram, ...options.telegram };
  const mcpKindOf = (req: FixtureRequest): AnyMcpKind | undefined => ALL_MCP_KINDS.find((kind) => kind === req.params.kind);
  const unknownKind: FixtureAnswer = { status: 404, body: { error: "unknown_connector" } };
  /** `owner/name` of a policy route's params. */
  const repoOf = (req: FixtureRequest): string => `${req.params.owner ?? ""}/${req.params.repo ?? ""}`;
  /** Replaces the repo's policy in the list and answers it, or the 404 the kernel gives a repo it never reached. */
  const updatePolicy = (repo: string, update: (before: RepoPolicy) => RepoPolicy): FixtureAnswer => {
    const before = policies.find((policy) => policy.repo === repo);
    if (before === undefined) return { status: 404, body: { error: "unknown_repo" } };
    const after = update(before);
    policies = policies.map((policy) => (policy.repo === repo ? after : policy));
    return { status: 200, body: after satisfies RepoPolicy };
  };

  const mcpConnect = (req: FixtureRequest): FixtureAnswer => {
    const kind = mcpKindOf(req);
    if (kind === undefined) return unknownKind;
    mcpConnects.push(kind);
    mcpConnectBodies.push(req.body);
    if (mcpRefusal !== undefined) return { status: mcpRefusal.status, body: { error: mcpRefusal.error, ...(mcpRefusal.message === undefined ? {} : { message: mcpRefusal.message }), connector: kind } };
    if (kind === "gmail") {
      const asked = (req.body ?? {}) as { client_id?: unknown; account_address?: string; permissions?: readonly string[]; another?: boolean };
      gmailAdding ||= asked.another === true;
      if (asked.client_id !== undefined) {
        gmailKey = true;
        gmailFor = null;
      }
      gmailFor = asked.account_address ?? gmailFor;
      gmailSignedInAs = null;
      gmailAskedToSend = asked.permissions?.includes("send") === true;
      if (!gmailKey) return { status: 409, body: { error: "client_required", message: "this service needs a client of the owner's own", connector: kind } };
    }
    if (kind === "google_calendar") {
      const asked = (req.body ?? {}) as { client_id?: unknown; client_from?: string; account_address?: string };
      const copied = asked.client_from === "gmail" && mcp.gmail === "connected" && [MAILBOX, ...gmailMore.map((account) => account.address)].includes(asked.account_address ?? "");
      if (copied || asked.client_id !== undefined) calendarKey = { address: asked.account_address ?? "" };
      calendarSignedInAs = null;
      if (calendarKey === undefined && mcp.google_calendar !== "connected" && mcp.google_calendar !== "expired") return { status: 409, body: { error: "client_required", message: "this service needs a client of the owner's own", connector: kind } };
    }
    // The vendor's consent page, a distinct address per call (the single-use state); any host, https only.
    const url = `https://auth.example.test/${kind}/authorize?state=fixture-mcp-${mcpUrls.length + 1}`;
    const expires = new Date(Date.now() + SETUP_WINDOW_MS).toISOString();
    mcpUrls.push(url);
    mcpExpiries.push(expires);
    return { status: 200, body: { authorize_url: url, expires_at: expires } satisfies McpConnectResponse };
  };

  const token = async (req: FixtureRequest): Promise<FixtureAnswer> => {
    tokens.push(req.body);
    if (gate !== undefined) await gate;
    if (refusal === "token_invalid") {
      if (!hasToken()) change("rejected");
      return { status: 422, body: { error: "token_invalid", message: "GitHub did not accept this token.", connector: "github" } };
    }
    if (refusal === "token_write_scoped") {
      if (!hasToken()) change("rejected");
      return {
        status: 422,
        body: {
          error: "token_write_scoped",
          message: "this token can write; Studio takes read-only tokens only.",
          connector: "github",
          write_permissions: [{ permission: "pull_requests", level: "write" }],
        },
      };
    }
    refreshedAt = undefined;
    change("connected");
    return { status: 200, body: { connector: connectorRow("connected") } satisfies ConnectorChangeResponse };
  };

  return {
    startsEmpty: (options.connector ?? "none") === "none" && Object.values(options.mcp ?? {}).every((row) => row === "none" || row === "disconnected"),
    grantSets,
    refuseNextGrant() {
      refuseGrant = true;
    },
    tokens,
    disconnects,
    repoReads,
    setups,
    cancels,
    setupUrls,
    mcpConnects,
    mcpConnectBodies,
    yahooCalls,
    changeYahoo(id, next) {
      yahoo = yahoo.map((account) => (account.id === id ? { ...account, state: next } : account));
      yahooStatus(id, next);
    },
    mcpCancels,
    mcpDisconnects,
    gmailRemovals,
    mcpUrls,
    mcpExpiries,
    upgradeReads,
    policyReads,
    policySets,
    policyDetects,
    attach(started) {
      kernel = started;
    },
    setConnector(next) {
      state = next;
    },
    change,
    appStored() {
      if (state === "none") {
        change("app-created");
        return;
      }
      slugStored = true;
      kernel?.appendEvent(event("connector_status", { connector_id: 1, kind: "github", status: statusOf(state) }));
    },
    refuse(error) {
      refusal = error;
    },
    holdToken() {
      gate = new Promise<void>((resolve) => {
        open = resolve;
      });
    },
    releaseToken() {
      open?.();
      gate = undefined;
      open = undefined;
    },
    dropNextRead() {
      drop = true;
    },
    refuseSetup(reason) {
      setupRefusal = reason;
    },
    refuseEvent(reason, extra = {}) {
      const writes = reason === "token_write_scoped" ? { write_permissions: [{ permission: "contents", level: "write" }] } : {};
      kernel?.appendEvent(event("connector_status", { connector_id: 1, kind: "github", status: "rejected", refused: reason, message: RAW_REFUSAL_MESSAGE, ...writes, ...extra }));
    },
    setMcp,
    changeMcp,
    changeGmail,
    refuseMcpConnect(next) {
      mcpRefusal = next;
    },
    refuseMcpEvent(kind, code, extra = {}) {
      kernel?.appendEvent(event("connector_status", { connector_id: connectorIdOf(kind), kind, status: mcp[kind], refused: code, message: MCP_REFUSAL_MESSAGE, ...extra }));
    },
    signInAsOther(address, kind = "gmail") {
      if (kind === "gmail") gmailSignedInAs = address;
      else calendarSignedInAs = address;
      kernel?.appendEvent(event("connector_status", { connector_id: null, kind, status: null, refused: "account_not_expected" }));
    },
    setUpgradeUrl(next) {
      upgradeUrl = next;
    },
    event,
    options: {
      routes: {
        "GET /agents": () => ({ status: 200, body: { agents: roster } }),
        "POST /agents/:id/set": setGrant,
        "GET /gateway": () => ({ status: 200, body: { ...cannedGateway(), settings: { ...cannedGateway().settings, remote: options.remote === true } } }),
        "GET /gateway/telegram": () => ({ status: 200, body: { telegram } }),
        "POST /gateway/telegram/pair": () => ({
          status: 200,
          body: { telegram, pairing: { code: "E2E-PAIR-CODE", link: "https://t.me/studio_fixture_bot?start=E2E-PAIR-CODE", expires_at: new Date(Date.now() + 10 * 60_000).toISOString() } } satisfies TelegramPairResponse,
        }),
        // Mason's detail only, and only for the kinds he is given tools of; every other crew member is a 404 (unknown, as before phase 8).
        "GET /agents/:id": ({ params }) => (params.id === "mason" ? { status: 200, body: masonDetail(options.masonTools) } : { status: 404, body: { error: "unknown_agent" } }),
        "GET /connectors": async () => {
          if (drop) {
            drop = false;
            // The kernel goes away while the app asks: the sockets are destroyed, nothing is answered.
            void kernel?.close();
            return new Promise<FixtureAnswer>(() => undefined);
          }
          const mcpConnections = ALL_MCP_KINDS.flatMap((kind) => (mcp[kind] === "none" ? [] : [mcpConnectionRow(kind, mcp[kind] as Exclude<McpRowState, "none">, options.otherTools ?? [], gmailSends, options.gmailSignInAgain === true)]));
          mcpConnections.push(...gmailMore.map((account) => mcpConnectionRow("gmail", account.state, [], false, false, account)));
          mcpConnections.push(...yahoo.map(yahooRow));
          return { status: 200, body: { connectors: state === "none" ? [] : [answerRow(state)], mcp_connections: mcpConnections, mcp_former: [...(options.gmailFormer ?? []), ...yahooLeft] } satisfies ConnectorsResponse };
        },
        "POST /connectors/mcp/:kind/connect": mcpConnect,
        "POST /connectors/yahoo/connect": (req) => {
          const asked = req.body as { readonly address?: string; readonly connection?: number; readonly password: string };
          yahooCalls.push({ path: "connect", body: req.body });
          if (asked.password !== YAHOO_PASSWORD) return { status: 409, body: { error: "password_refused", message: "Yahoo did not accept that password; nothing was saved" } };
          const before = yahoo.find((account) => account.id === asked.connection);
          const account = { id: before?.id ?? YAHOO_ID + yahoo.length, address: before?.address ?? asked.address ?? "", state: "connected" as const };
          yahoo = [...yahoo.filter((other) => other.id !== account.id), account];
          yahooStatus(account.id, "connected");
          return { status: 200, body: { connection: yahooRow(account), renewed: before !== undefined } satisfies YahooConnectResponse };
        },
        "POST /connectors/yahoo/disconnect": (req) => {
          const { connection } = req.body as { readonly connection: number };
          yahooCalls.push({ path: "disconnect", body: req.body });
          const account = yahoo.find((other) => other.id === connection);
          if (account === undefined) return { status: 404, body: { error: "no_connector" } };
          yahoo = yahoo.filter((other) => other !== account);
          yahooLeft = [{ id: connection, kind: "yahoo", account_address: account.address }];
          yahooStatus(connection, "disconnected");
          return { status: 200, body: { connection: { ...yahooRow(account), status: "disconnected" } } satisfies YahooDisconnectResponse };
        },
        "POST /connectors/yahoo/password-deleted": (req) => {
          yahooCalls.push({ path: "password-deleted", body: req.body });
          yahooLeft = [];
          return { status: 200, body: { forgotten: true } };
        },
        "POST /connectors/mcp/:kind/connect/cancel": (req) => {
          const kind = mcpKindOf(req);
          if (kind === undefined) return unknownKind;
          mcpCancels.push(kind);
          return { status: 200, body: { cancelled: true } satisfies GitHubAppSetupCancelResponse };
        },
        "GET /connectors/mcp/:kind/setup": (req) => {
          const kind = mcpKindOf(req);
          if (kind === undefined) return unknownKind;
          if (kind === "google_calendar") {
            const setup = calendarKey === undefined || mcp.google_calendar === "connected" || mcp.google_calendar === "expired" ? null : { connection: null, account_address: calendarKey.address, signed_in_as: calendarSignedInAs };
            return { status: 200, body: { setup } satisfies McpSetupResponse };
          }
          const waits = kind === "gmail" && gmailKey && (gmailAdding || mcp.gmail === "none" || mcp.gmail === "disconnected");
          return { status: 200, body: { setup: waits ? { connection: gmailAdding ? GMAIL_ID + 1 + gmailMore.length : null, account_address: gmailFor, signed_in_as: gmailSignedInAs } : null } satisfies McpSetupResponse };
        },
        "POST /connectors/mcp/:kind/setup/remove": (req) => {
          if (req.params.kind === "google_calendar") {
            calendarKey = undefined;
            return { status: 200, body: { setup: null } satisfies McpSetupResponse };
          }
          gmailRemovals.push(req.body ?? null);
          gmailKey = gmailAdding;
          gmailAdding = false;
          return { status: 200, body: { setup: null } satisfies McpSetupResponse };
        },
        "POST /connectors/mcp/:kind/disconnect": (req) => {
          const kind = mcpKindOf(req);
          if (kind === undefined) return unknownKind;
          mcpDisconnects.push(kind);
          const { connection } = (req.body ?? {}) as { connection?: number };
          if (kind === "gmail" && connection !== undefined && connection !== GMAIL_ID) {
            gmailMore = gmailMore.filter((account) => account.id !== connection);
            kernel?.appendEvent(event("connector_status", { connector_id: connection, kind, status: "disconnected" }));
            return { status: 200, body: { connector: disconnectedRow(kind), service_told: true } satisfies ConnectorChangeResponse };
          }
          if (kind === "gmail") gmailKey = false;
          // D265: with the other Google service on the same key, Google is not told.
          const other = kind === "gmail" ? "google_calendar" : "gmail";
          const stays = (kind === "gmail" || kind === "google_calendar") && mcp[other] === "connected";
          if (kind === "google_calendar") calendarKey = undefined;
          changeMcp(kind, "disconnected");
          if (stays) return { status: 200, body: { connector: disconnectedRow(kind), still_used_by: other } satisfies ConnectorChangeResponse };
          return { status: 200, body: { connector: disconnectedRow(kind), ...(kind === "gmail" || kind === "google_calendar" ? { service_told: true } : {}) } satisfies ConnectorChangeResponse };
        },
        "GET /connectors/github/app/upgrade": (req) => {
          upgradeReads.push({ ...req.query });
          return { status: 200, body: { url: upgradeUrl } satisfies GitHubAppUpgradeResponse };
        },
        "GET /repos/policy": (req) => {
          policyReads.push({ ...req.query });
          return { status: 200, body: { repos: policies } satisfies RepoPoliciesResponse };
        },
        "POST /repos/policy/:owner/:repo/detect": (req) => {
          const repo = repoOf(req);
          policyDetects.push(repo);
          // A fresh read of GitHub: the detection is dated now, and nothing else about the repo changes.
          return updatePolicy(repo, (before) => ({ ...before, detected: { ...(before.detected ?? {}), read_at: new Date().toISOString() } }));
        },
        "POST /repos/policy/:owner/:repo": (req) => {
          const repo = repoOf(req);
          const body = req.body as RepoPolicySetBody;
          policySets.push({ repo, body });
          return updatePolicy(repo, (before) => ({
            ...before,
            kind: body.kind,
            required_reviews: body.kind === "reviews" ? (body.required ?? null) : null,
            trust_unprotected: body.trust_unprotected ?? before.trust_unprotected,
            set_by: "owner",
            set_at: new Date().toISOString(),
          }));
        },
        "POST /connectors/github/token": token,
        "POST /connectors/github/disconnect": (req) => {
          disconnects.push(req.body);
          change("disconnected");
          return { status: 200, body: { connector: connectorRow("disconnected") } satisfies ConnectorChangeResponse };
        },
        "POST /connectors/github/app/setup": (req) => {
          setups.push(req.body);
          if (setupRefusal !== undefined) return { status: 422, body: { error: setupRefusal, message: RAW_REFUSAL_MESSAGE, connector: "github" } };
          // The kernel's start page on this kernel's port, with the window's single-use `state` (the only query the channel accepts).
          const url = `http://127.0.0.1:${kernel?.port ?? 0}/connectors/github/app/start?state=fixture-state-${setups.length}`;
          setupUrls.push(url);
          return { status: 200, body: { setup_url: url, expires_at: new Date(Date.now() + SETUP_WINDOW_MS).toISOString() } satisfies GitHubAppSetupResponse };
        },
        "POST /connectors/github/app/setup/cancel": (req) => {
          cancels.push(req.body);
          return { status: 200, body: { cancelled: true } satisfies GitHubAppSetupCancelResponse };
        },
        "GET /connectors/github/repos": (req) => {
          repoReads.push({ ...req.query });
          if (req.query.refresh === "1") refreshedAt = new Date().toISOString();
          const own = state === "app-connected" || state === "app-revoked" || state === "app-needs-permissions" ? APP_REPOS : REPOS;
          const repos = refreshedAt === undefined ? [...own] : [...own, REFRESHED_REPO];
          return { status: 200, body: { repos, verified_at: refreshedAt ?? new Date().toISOString() } satisfies ConnectorReposResponse };
        },
      },
    },
  };
}

/** From the first-time page to `kind`'s own pane, beside the list. */
export async function leaveFirstPage(page: Page, kind = "github"): Promise<void> {
  await page.locator(`[data-testid="integrations-first-connect"][data-kind="${kind}"]`).click();
}
