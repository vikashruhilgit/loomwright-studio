// Integrations' view model (phase 6 item 11): the GitHub connector row turned
// into the mockup's designed states (`docs/design/mockups/integrations.html`:
// `S.base` none / connected / expiring / expired / unreachable), the words the
// list row and the detail pane show, and the kernel's refusals to the token
// route turned into the sheet's copy. Plain TypeScript: no React, no DOM.
//
// Every string from the kernel or GitHub (`account_login`, permission names,
// repo names, a refusal's `message`) is untrusted data (invariant 3): nothing
// here builds markup, and the components render each value as a React text
// child. The pasted token is not in this file at all: it never leaves
// `ConnectSheet.tsx`'s submit handler and the one call in `actions.ts`.
import { type Unread, isDown } from "../../components/Failure/ReadFailure";
import type {
  ApiError,
  ApiResult,
  Connector,
  ConnectorStatus,
  ConnectorsResponse,
  McpConnection,
  ConnectionKind,
  McpConnectionKind,
  RepoPolicy,
  RepoPolicyKind,
  RepoPolicyProposal,
  RepoPolicySetBody,
  RosterEntry,
  UnreachedRepo,
} from "../../api/contract";
import { githubGranted, isRecord, MCP_KIND_LABELS, grantKindOf, orderRoster, outcomeOf } from "../team/model";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

/** The ids the unit tests and the e2e spec target; the screen sets no other test id. */
export const INTEGRATIONS_TEST_IDS = {
  screen: "screen-integrations",
  list: "integrations-list",
  listRow: "integrations-row-github",
  listMeta: "integrations-row-meta",
  listDot: "integrations-row-dot",
  count: "integrations-count",
  band: "integrations-band",
  readError: "integrations-read-error",
  notice: "integrations-notice",
  loading: "integrations-loading",
  empty: "integrations-empty",
  emptyConnect: "integrations-connect",
  detail: "integrations-detail",
  detailHeader: "integrations-detail-header",
  replace: "integrations-replace",
  switchToApp: "integrations-switch-to-app",
  disconnect: "integrations-disconnect",
  status: "integrations-status",
  account: "integrations-account",
  expires: "integrations-expires",
  inBand: "integrations-in-band",
  permissions: "integrations-permissions",
  repos: "integrations-repos",
  reposHeading: "integrations-repos-heading",
  refresh: "integrations-refresh",
  appManage: "integrations-app-manage",
  appInstallOther: "integrations-app-install-other",
  // D205: GitHub's pane: who can use it, and who approves a merge.
  say: "integrations-say",
  levels: "integrations-levels",
  levelRow: "integrations-level-row",
  levelChoice: "integrations-level",
  levelKey: "integrations-level-key",
  levelFailed: "integrations-level-failed",
  levelRetry: "integrations-level-retry",
  details: "integrations-details",
  policyEditor: "integrations-policy-editor",
  policyHeld: "integrations-policy-held",
  sheet: "integrations-sheet",
  sheetToken: "integrations-token",
  sheetDeclare: "integrations-sheet-declare",
  sheetConnect: "integrations-sheet-connect",
  sheetCancel: "integrations-sheet-cancel",
  sheetError: "integrations-sheet-error",
  sheetStatus: "integrations-sheet-status",
  sheetPage: "integrations-token-page",
  // The GitHub App path (GitHub App 4): the choice, the setup dialog, the App's detail pane and its disconnect confirm.
  choice: "integrations-choice",
  choiceApp: "integrations-choice-app",
  choiceToken: "integrations-choice-token",
  choiceCancel: "integrations-choice-cancel",
  appSetup: "integrations-app-setup",
  appSteps: "integrations-app-steps",
  appStep1: "integrations-app-step-1",
  appStep2: "integrations-app-step-2",
  appCloses: "integrations-app-closes",
  appStatus: "integrations-app-status",
  appOpenAgain: "integrations-app-open-again",
  appCancel: "integrations-app-cancel",
  appClose: "integrations-app-close",
  appAgain: "integrations-app-again",
  appPasteToken: "integrations-app-paste-token",
  appOutcome: "integrations-app-outcome",
  appLink: "integrations-app-link",
  appName: "integrations-app-name",
  appInstallation: "integrations-app-installation",
  appKey: "integrations-app-key",
  appAccess: "integrations-app-access",
  appSessionScope: "integrations-app-session-scope",
  appSetUpAgain: "integrations-app-set-up-again",
  appConfirm: "integrations-app-confirm",
  appConfirmInstalled: "integrations-app-confirm-installed",
  appConfirmApps: "integrations-app-confirm-apps",
  // Phase 8: the list rows beside GitHub's, the Jira / ClickUp pane, the App upgrade and the repo policy card.
  rowJira: "integrations-row-jira",
  rowClickup: "integrations-row-clickup",
  rowSlack: "integrations-row-slack",
  // D212: Gmail's row, its setup steps and what its pane adds.
  rowGmail: "integrations-row-gmail",
  // D320: the service a new email account is at, and Yahoo's setup.
  emailChoose: "integrations-email-choose",
  emailChooseGmail: "integrations-email-choose-gmail",
  emailChooseYahoo: "integrations-email-choose-yahoo",
  emailSaid: "integrations-email-said",
  yahooSetup: "integrations-yahoo-setup",
  yahooAddress: "integrations-yahoo-address",
  yahooAddressNext: "integrations-yahoo-address-next",
  yahooChangeAddress: "integrations-yahoo-change-address",
  yahooOpenPage: "integrations-yahoo-open-page",
  yahooHaveIt: "integrations-yahoo-have-it",
  yahooMissing: "integrations-yahoo-missing",
  yahooLookAgain: "integrations-yahoo-look-again",
  yahooPassword: "integrations-yahoo-password",
  yahooConnect: "integrations-yahoo-connect",
  yahooFailed: "integrations-yahoo-failed",
  yahooLeave: "integrations-yahoo-leave",
  yahooLimits: "integrations-yahoo-limits",
  yahooLeft: "integrations-yahoo-left",
  yahooDeleted: "integrations-yahoo-deleted",
  // D265: Google Calendar's row and what its pane adds. Its setup steps are Gmail's.
  rowCalendar: "integrations-row-google-calendar",
  calendarKey: "integrations-calendar-key",
  calendarKeyChoice: "integrations-calendar-key-choice",
  calendarOther: "integrations-calendar-other",
  calendarStop: "integrations-calendar-stop",
  gmailSetup: "integrations-gmail-setup",
  gmailAccounts: "integrations-gmail-accounts",
  gmailAccountRow: "integrations-gmail-account-row",
  gmailAdd: "integrations-gmail-add",
  gmailBack: "integrations-gmail-back",
  gmailGone: "integrations-gmail-gone",
  gmailStep: "integrations-gmail-step",
  // D226: which account the setup is for, and a setup that was not finished.
  gmailAddress: "integrations-gmail-address",
  gmailAddressNext: "integrations-gmail-address-next",
  gmailFor: "integrations-gmail-for",
  gmailChangeAddress: "integrations-gmail-change-address",
  gmailMismatch: "integrations-gmail-mismatch",
  gmailNewKey: "integrations-gmail-new-key",
  gmailUnfinished: "integrations-gmail-unfinished",
  gmailOtherAccount: "integrations-gmail-other-account",
  gmailUseOther: "integrations-gmail-use-other",
  gmailRemove: "integrations-gmail-remove",
  gmailOpenKeyPage: "integrations-gmail-open-key-page",
  gmailHaveKey: "integrations-gmail-have-key",
  gmailBackToPage: "integrations-gmail-back-to-page",
  gmailClientId: "integrations-gmail-client-id",
  gmailClientSecret: "integrations-gmail-client-secret",
  gmailContinue: "integrations-gmail-continue",
  gmailChangeKey: "integrations-gmail-change-key",
  gmailLeave: "integrations-gmail-leave",
  gmailOtherMailbox: "integrations-gmail-other-mailbox",
  gmailOpenAccess: "integrations-gmail-open-access",
  gmailAskSend: "integrations-gmail-ask-send",
  gmailSignInAgain: "integrations-gmail-sign-in-again",
  gmailGoogleWarning: "integrations-gmail-google-warning",
  mcpAccount: "integrations-mcp-account",
  // D77 build 3: the messaging gateway's Telegram row and pane.
  rowTelegram: "integrations-row-telegram",
  telegram: "integrations-telegram",
  telegramStart: "integrations-telegram-start",
  telegramDetails: "integrations-telegram-details",
  telegramError: "integrations-telegram-error",
  telegramNotice: "integrations-telegram-notice",
  telegramRetry: "integrations-telegram-retry",
  githubRetry: "integrations-github-retry",
  telegramBotfather: "integrations-telegram-botfather",
  telegramToken: "integrations-telegram-token",
  telegramSave: "integrations-telegram-save",
  telegramState: "integrations-telegram-state",
  telegramPoll: "integrations-telegram-poll",
  telegramRemote: "integrations-telegram-remote",
  telegramFull: "integrations-telegram-full",
  telegramBrief: "integrations-telegram-brief",
  telegramPairing: "integrations-telegram-pairing",
  telegramCode: "integrations-telegram-code",
  telegramOpenLink: "integrations-telegram-open-link",
  telegramPair: "integrations-telegram-pair",
  telegramUnpair: "integrations-telegram-unpair",
  telegramDisconnect: "integrations-telegram-disconnect",
  mcp: "integrations-mcp",
  mcpStub: "integrations-mcp-stub",
  mcpConnect: "integrations-mcp-connect",
  mcpWait: "integrations-mcp-wait",
  mcpWaitCloses: "integrations-mcp-wait-closes",
  mcpOpenAgain: "integrations-mcp-open-again",
  mcpCancel: "integrations-mcp-cancel",
  mcpRefused: "integrations-mcp-refused",
  mcpRefusedMessage: "integrations-mcp-refused-message",
  mcpRetry: "integrations-mcp-retry",
  mcpDismiss: "integrations-mcp-dismiss",
  mcpExpired: "integrations-mcp-expired",
  mcpReconnect: "integrations-mcp-reconnect",
  mcpDisconnect: "integrations-mcp-disconnect",
  mcpDisconnectConfirm: "integrations-mcp-disconnect-confirm",
  mcpNotice: "integrations-mcp-notice",
  mcpWorkspace: "integrations-mcp-workspace",
  // D205: the first-time page and the tick boxes.
  first: "integrations-first",
  firstConnect: "integrations-first-connect",
  mcpSay: "integrations-mcp-say",
  mcpSees: "integrations-mcp-sees",
  mcpTicks: "integrations-mcp-ticks",
  mcpTick: "integrations-mcp-tick",
  mcpPerson: "integrations-mcp-person",
  mcpTickFailed: "integrations-mcp-tick-failed",
  mcpTickRetry: "integrations-mcp-tick-retry",
  mcpPartly: "integrations-mcp-partly",
  mcpPlainUnavailable: "integrations-mcp-plain-unavailable",
  mcpOther: "integrations-mcp-other",
  mcpDetails: "integrations-mcp-details",
  upgrade: "integrations-upgrade",
  upgradeAccept: "integrations-upgrade-accept",
  upgradeAddress: "integrations-upgrade-address",
  upgradeCheck: "integrations-upgrade-check",
  upgradeError: "integrations-upgrade-error",
  upgradeNeeds: "integrations-upgrade-needs",
  appExtra: "integrations-app-extra",
  appExtraLink: "integrations-app-extra-link",
  emptyLeftApp: "integrations-empty-left-app",
  appRename: "integrations-app-rename",
  reach: "integrations-reach",
  reachItem: "integrations-reach-item",
  reachConfigure: "integrations-reach-configure",
  reachAdvanced: "integrations-reach-advanced",
  reachInstall: "integrations-reach-install",
  reachAccess: "integrations-reach-access",
  reachPublic: "integrations-reach-public",
  choiceReconnect: "integrations-choice-reconnect",
  reconnect: "integrations-reconnect",
  reconnectAppPage: "integrations-reconnect-app-page",
  reconnectFile: "integrations-reconnect-file",
  reconnectSubmit: "integrations-reconnect-submit",
  reconnectBack: "integrations-reconnect-back",
  reconnectError: "integrations-reconnect-error",
  reconnectInstall: "integrations-reconnect-install",
  policyError: "integrations-policy-error",
  policyCard: "integrations-policy-card",
  policyDetected: "integrations-policy-detected",
  policyRedetect: "integrations-policy-redetect",
  policyProposal: "integrations-policy-proposal",
  policyAccept: "integrations-policy-accept",
  policyNone: "integrations-policy-none",
  policyChoices: "integrations-policy-choices",
  policyMakePublic: "integrations-policy-make-public",
  policyUpgrade: "integrations-policy-upgrade",
  policyLinkError: "integrations-policy-link-error",
  policyTrust: "integrations-policy-trust",
  policyTrustConfirm: "integrations-policy-trust-confirm",
  policyTrusting: "integrations-policy-trusting",
  policySafe: "integrations-policy-safe",
  policySafeView: "integrations-policy-safe-view",
  policySafeAgain: "integrations-policy-safe-again",
  policyPreset: "integrations-policy-preset",
  policyReviews: "integrations-policy-reviews",
  policySet: "integrations-policy-set",
  policyCurrent: "integrations-policy-current",
  policyChange: "integrations-policy-change",
  policyNotice: "integrations-policy-notice",
} as const;

// ---- One call's answer ------------------------------------------------------------------------

/**
 * The bridge's answer, kept apart where this screen must tell them apart:
 * `unreachable` (status 0 with a `connection`: the kernel could not be asked,
 * which is never "not connected"), `refused` (the kernel answered no, with its
 * whole body for `write_permissions`) and `failed` (the IPC call itself failed).
 */
export type Reply<R> =
  | { readonly kind: "ok"; readonly status: number; readonly body: R }
  | { readonly kind: "unreachable"; readonly message: string; readonly connection?: Extract<ApiResult<unknown>, { readonly status: 0 }>["connection"] }
  | { readonly kind: "refused"; readonly status: number; readonly error: string; readonly message: string | undefined; readonly body: ApiError }
  | { readonly kind: "failed"; readonly message: string };

/** Team's wording for a call that did not answer ok (a failed IPC call, or the kernel not reachable). */
function unansweredText(result: ApiResult<unknown> | undefined): string {
  const said = outcomeOf(result);
  return said.ok ? "" : said.message;
}

/** `result` as a `Reply`; `undefined` is a failed IPC call. The wording is Team's `outcomeOf`, not a second copy. */
export function replyOf<R>(result: ApiResult<R> | undefined): Reply<R> {
  if (result === undefined) return { kind: "failed", message: unansweredText(undefined) };
  if (result.ok) return { kind: "ok", status: result.status, body: result.body };
  if ("connection" in result) return { kind: "unreachable", message: unansweredText(result), connection: result.connection };
  const body: ApiError = typeof result.body === "object" && result.body !== null ? result.body : { error: `HTTP ${result.status}` };
  const error = typeof body.error === "string" && body.error !== "" ? body.error : `HTTP ${result.status}`;
  const message = typeof body.message === "string" && body.message !== "" ? body.message : undefined;
  return { kind: "refused", status: result.status, error, message, body };
}

// ---- Status to designed state -----------------------------------------------------------------

/**
 * The mockup's `S.base`: `none` (no token in use), a token's state, or `revoked` (an
 * App GitHub no longer accepts: `app-revoked`). `unreachable` is the read's phase, not a row state.
 */
export type DesignedState = "none" | "connected" | "expiring" | "expired" | "revoked";

/**
 * Each row status's designed state. A `rejected` row (the kernel writes one
 * after a refused first connect) and a `disconnected` one have no token in
 * use: both are the empty state, `rejected` with the refused note in the list row.
 */
export const STATE_OF_STATUS: Readonly<Record<ConnectorStatus, DesignedState>> = Object.freeze({
  connected: "connected",
  expiring: "expiring",
  expired: "expired",
  needs_permissions: "connected",
  rejected: "none",
  disconnected: "none",
});

/** Whether the row is a GitHub App connection (`method: "app"`); a row without `method` reads as a token. */
export function isAppRow(row: Connector | undefined): boolean {
  return row?.method === "app";
}

/**
 * An App GitHub refused after it had been installed: `rejected` with the App's slug and installation both
 * recorded. A `rejected` App row without them is a setup that was refused, which reads as not connected.
 */
export function isRevokedApp(row: Connector | undefined): boolean {
  return row !== undefined && isAppRow(row) && row.status === "rejected" && typeof row.app_slug === "string" && row.app_slug !== "" && typeof row.installation_id === "number";
}

/** The GitHub row of a `GET /connectors` answer, if the kernel has one. */
export function githubRow(answer: ConnectorsResponse | undefined): Connector | undefined {
  return answer?.connectors.find((c) => c.kind === "github");
}

/** What the screen has read so far: the newest answer, and the newest answer that was `ok` (kept while a later one fails). */
export interface ConnectorsRead {
  readonly latest: Reply<ConnectorsResponse> | undefined;
  readonly lastOk: ConnectorsResponse | undefined;
}

export type Phase = "loading" | "ready" | "unreachable" | "error";

export interface IntegrationsView {
  readonly phase: Phase;
  /** The designed state of the row shown (from the last `ok` answer): `none` with no row, or a dead one. */
  readonly state: DesignedState;
  /** The row behind a token state, for the detail pane; `undefined` in `none`. */
  readonly row: Connector | undefined;
  /** The last token the kernel saw was refused (`rejected` row). */
  readonly refused: boolean;
  /** The latest read, for `unreachable` and `error`. */
  readonly problem: Unread | undefined;
}

/**
 * The view of `read`. A kernel that is down is `unreachable` (the last good row
 * stays, read-only; with none, "status unknown"), never `none`; a refused one,
 * or one that took too long, is `error`; neither drops the last good answer.
 */
export function viewOf(read: ConnectorsRead): IntegrationsView {
  const row = githubRow(read.lastOk);
  const state: DesignedState = row === undefined ? "none" : isRevokedApp(row) ? "revoked" : STATE_OF_STATUS[row.status];
  const shown = { state, row: state === "none" ? undefined : row, refused: row?.status === "rejected" };
  const { latest } = read;
  if (latest === undefined) return { phase: "loading", ...shown, problem: undefined };
  if (latest.kind === "ok") return { phase: "ready", ...shown, problem: undefined };
  return { phase: isDown(latest) ? "unreachable" : "error", ...shown, problem: latest };
}

/** Whether a connection is in use (connected, expiring, expired or a revoked App): Disconnect exists. */
export function hasToken(view: IntegrationsView): boolean {
  return view.state !== "none";
}

/** The connection in use is a GitHub App: it has no Replace token, and Connect GitHub waits for a disconnect. */
export function isAppConnection(view: IntegrationsView): boolean {
  return isAppRow(view.row);
}

/**
 * "Switch to GitHub App" exists: a token is in use (connected, expiring or expired) and no App is. A revoked App, a
 * rejected or disconnected row and a read that has not answered yet are not a token in use.
 */
export function switchToApp(view: IntegrationsView): boolean {
  return !isAppRow(view.row) && (view.state === "connected" || view.state === "expiring" || view.state === "expired");
}

/** The kernel cannot be asked right now: every write is disabled. */
export function isOffline(view: IntegrationsView): boolean {
  return view.phase === "unreachable";
}

// ---- Dates ------------------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function dateOf(iso: string | null | undefined): Date | undefined {
  if (iso === null || iso === undefined) return undefined;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Whole days from `now` to the expiry, rounded up (23 h left is 1 day); negative once past. */
export function daysLeft(expiresAt: string | null, now: Date): number | undefined {
  const at = dateOf(expiresAt);
  if (at === undefined) return undefined;
  return Math.ceil((at.getTime() - now.getTime()) / DAY_MS);
}

export interface ExpiryView {
  /** "23 Jan 2027" (UTC date), or "No expiry" when GitHub reported none. */
  readonly date: string;
  /** "88 days left", "expired 2 days ago"; `undefined` with no expiry. */
  readonly left: string | undefined;
}

/** When a token ends. */
export function expiryOf(expiresAt: string | null, now: Date): ExpiryView {
  const at = dateOf(expiresAt);
  if (at === undefined) return { date: "No expiry", left: undefined };
  const date = `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()] ?? ""} ${at.getUTCFullYear()}`;
  const ms = at.getTime() - now.getTime();
  if (ms > 0) return { date, left: `${plural(Math.ceil(ms / DAY_MS), "day", "days")} left` };
  const ago = Math.floor(-ms / DAY_MS);
  return { date, left: ago === 0 ? "expired today" : `expired ${plural(ago, "day", "days")} ago` };
}

/** "today 14:02" for a time on `now`'s day, else "24 Oct 09:12" (local time); "never" with no time. */
export function whenText(iso: string | null, now: Date): string {
  const at = dateOf(iso);
  if (at === undefined) return "never";
  const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const sameDay = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
  return sameDay ? `today ${clock}` : `${at.getDate()} ${MONTHS[at.getMonth()] ?? ""} ${clock}`;
}

// ---- The list row ------------------------------------------------------------------------------

export type RowDot = "ok" | "waiting" | "danger" | "idle" | "working" | "none";

export interface RowMeta {
  readonly dot: RowDot;
  readonly text: string;
}

/** The kernel (or the read) can't say how things stand. */
export const CANT_CHECK = "Can't check right now";

/** How many agents can use a connected service: `users` of `total`, or `undefined` while the team can't be read. */
export interface UseCount {
  readonly users: readonly RosterEntry[];
  readonly total: number;
  /** Some agent's ticks could not be read, so "nobody" can't be said. */
  readonly unsure: boolean;
}

/** A connected service's row: who can use it. */
function whoMeta(use: UseCount | undefined): RowMeta {
  if (use === undefined || (use.users.length === 0 && use.unsure)) return { dot: "ok", text: "Connected" };
  const [only] = use.users;
  if (only === undefined) return { dot: "waiting", text: "Nobody can use it yet" };
  return { dot: "ok", text: use.users.length === 1 ? `${only.display_name} can use it` : `${use.users.length} of ${use.total} can use it` };
}

/** "Wright", "Wright and Mason", "Wright, Mason and Pim"; past three people, "5 of your 9 agents". */
export function peopleText(users: readonly RosterEntry[], total: number): string {
  if (users.length > 3) return `${users.length} of your ${total} agents`;
  const names = users.map((agent) => agent.display_name);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;
}

/** GitHub's list row: who can use it, or the one thing wrong. */
export function rowMeta(view: IntegrationsView, connecting: boolean, now: Date, use: UseCount | undefined): RowMeta {
  if (connecting) return { dot: "working", text: "Checking the token with GitHub" };
  if (view.phase === "loading") return { dot: "idle", text: CHECKING };
  if (view.phase === "unreachable") return { dot: "none", text: CANT_CHECK };
  const { row } = view;
  if (view.state === "none") {
    if (view.phase === "error") return { dot: "none", text: CANT_CHECK };
    return { dot: "idle", text: view.refused ? "Not connected · the last token was refused" : "Not connected" };
  }
  if (view.state === "revoked" || view.state === "expired") return { dot: "danger", text: "Needs reconnecting" };
  if (row?.status === "needs_permissions") return { dot: "waiting", text: "Needs new permissions" };
  if (view.state === "connected") return whoMeta(use);
  const days = daysLeft(row?.expires_at ?? null, now);
  return { dot: "waiting", text: days === undefined ? "Sign-in ends soon" : `Sign-in ends in ${plural(Math.max(days, 0), "day", "days")}` };
}

/** The words of a row whose first answer has not landed. */
export const CHECKING = "Checking…";

/** The agents the roster says can use GitHub. */
export function githubUse(roster: readonly RosterEntry[] | undefined): UseCount | undefined {
  if (roster === undefined) return undefined;
  return { users: grantedAgents(roster), total: roster.length, unsure: roster.some((agent) => holdsGithub(agent) === undefined) };
}

// ---- Permissions ---------------------------------------------------------------------------------

/** "pull_requests" -> "Pull requests". The key is GitHub's: only its separators and first letter change. */
export function permissionLabel(key: string): string {
  const spaced = key.replace(/[_-]+/g, " ").trim();
  return spaced === "" ? key : spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * GitHub's level as reported, in the mockups' words: `read` is "Read-only" and
 * `write` is "Read and write" (`phase-8.html`, D39's App). Any other level is shown
 * as GitHub sent it, so nothing is ever called read-only unless GitHub said `read`.
 */
export function levelLabel(level: string): string {
  if (level === "read") return "Read-only";
  if (level === "write") return "Read and write";
  return level;
}

export interface PermissionLine {
  readonly label: string;
  readonly level: string;
}

/** A row's permissions, in the order the kernel sent them. */
export function permissionLines(permissions: Readonly<Record<string, string>> | null): PermissionLine[] {
  if (permissions === null) return [];
  return Object.entries(permissions).map(([key, level]) => ({ label: permissionLabel(key), level: levelLabel(String(level)) }));
}

// ---- Refusals of the token route --------------------------------------------------------------------

/** What the Connect sheet shows after the kernel refuses (or cannot take) a token. */
export type Refusal =
  | { readonly kind: "invalid" }
  | { readonly kind: "write"; readonly drops: readonly string[] }
  /** `token_permissions_unknown`: the sheet's own copy, which points at the confirmation box. */
  | { readonly kind: "permissions_unknown" }
  | { readonly kind: "other"; readonly failure: Failure };

/** "Pull requests: write → set to Read-only": one line per write permission, with GitHub's level as reported. */
export function dropLine(permission: string, level: string): string {
  return `${permissionLabel(permission)}: ${level} → set to Read-only`;
}

/**
 * The write permissions a `token_write_scoped` body names. Read defensively
 * from the open keys of `ApiError`: anything that is not a `{permission, level}`
 * pair of strings is skipped.
 */
export function writePermissionsOf(body: ApiError): string[] {
  const listed = body.write_permissions;
  if (!Array.isArray(listed)) return [];
  const lines: string[] = [];
  for (const item of listed as unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const { permission, level } = item as { readonly permission?: unknown; readonly level?: unknown };
    if (typeof permission === "string" && typeof level === "string") lines.push(dropLine(permission, level));
  }
  return lines;
}

/** The sheet's copy for a non-ok answer of `POST /connectors/github/token`. */
export function refusalOf(reply: Exclude<Reply<unknown>, { readonly kind: "ok" }>): Refusal {
  if (reply.kind === "refused" && reply.error === "token_invalid") return { kind: "invalid" };
  if (reply.kind === "refused" && reply.error === "token_write_scoped") return { kind: "write", drops: writePermissionsOf(reply.body) };
  if (reply.kind === "refused" && reply.error === "token_permissions_unknown") return { kind: "permissions_unknown" };
  return { kind: "other", failure: replyFailed(reply, { action: "Connect GitHub with a token", request: "POST /connectors/github/token", undone: "nothing was connected", check: "Look at the connection before you paste the token again." }) };
}

// ---- Agents ------------------------------------------------------------------------------------------

/** Whether the agent holds GitHub, by the level its pane shows; a kernel that sends no level still names the kind in `connectors`. `undefined` is unknown, never none. */
function holdsGithub(agent: RosterEntry): boolean | undefined {
  const grants = agent.connector_grants;
  if (grants === undefined) return githubGranted(agent);
  return grants === null ? undefined : (grants.github ?? "none") !== "none";
}

/** The agents the roster says hold GitHub, Wright first; an unreported grant is not a grant. */
export function grantedAgents(roster: readonly RosterEntry[]): RosterEntry[] {
  return orderRoster(roster).filter((agent) => holdsGithub(agent) === true);
}

// ---- Phase 8: Jira and ClickUp (MCP) ----------------------------------------------------------------
// Design source: `docs/design/mockups/phase-8.html` (`listHTML`, `cnPane`, `toolsTable`, `jiraNote`). Everything read
// from `mcp_connections` (the workspace address, the tool names) and from a refusal (its code and `message`) is the
// server's or the kernel's text: untrusted, rendered as a React text child.

/** The MCP kinds the screen lists, in the order of the mockup's list. */
export const MCP_KINDS: readonly McpConnectionKind[] = Object.freeze(["gmail", "google_calendar", "slack", "clickup", "jira"] as const);

export interface McpVendor {
  /** The connector's name in the list and the headings. */
  readonly name: string;
  /** Who runs the hosted server the owner approves Studio at. */
  readonly vendor: string;
  /** The name of the app the owner allows on the vendor's page: Slack's app is the owner's own (D205), the trackers register as Studio. */
  readonly app: string;
  /** What Studio does with it, for the first-time page and the pane before connecting. */
  readonly gives: string;
  /** How far "everything your account can see" goes there. */
  readonly sees: string;
  /** What stays the owner's to do at the vendor after a disconnect (`cnDialog`'s disconnect view). */
  readonly revoke: string;
  /** The line under a capability's name, by its id, where the general one would be wrong. */
  readonly under?: Readonly<Record<string, string>>;
}

const GIVES_TICKETS = "Read your tickets, and update them when you say yes.";

/** An email account's ticks, at either service. A draft is not held (D212), so "asks you first" would be false of it. */
const MAIL_UNDER: Readonly<Record<string, string>> = { read: "Sees everything in this mailbox", draft: "Saved in this mailbox's Drafts folder. Nobody receives them", send: "Asks you every time, with the full email" };
const GIVES_EMAIL = "Search and read your email, write drafts, and send when you say yes.";

export const MCP_VENDORS: Readonly<Record<ConnectionKind, McpVendor>> = Object.freeze({
  jira: { name: MCP_KIND_LABELS.jira, vendor: "Atlassian", app: "Loomwright Studio", gives: GIVES_TICKETS, sees: "restricted projects included", revoke: "Remove “Loomwright Studio” from the apps connected to your Atlassian account" },
  clickup: { name: MCP_KIND_LABELS.clickup, vendor: "ClickUp", app: "Loomwright Studio", gives: GIVES_TICKETS, sees: "private lists included", revoke: "Remove “Loomwright Studio” from the apps connected to your ClickUp account" },
  gmail: {
    name: MCP_KIND_LABELS.gmail,
    vendor: "Google",
    app: "LW Studio",
    gives: GIVES_EMAIL,
    sees: "password resets and private mail included",
    revoke: "Remove the name you gave Studio's key from the apps connected to your Google account",
    under: MAIL_UNDER,
  },
  // D320: no page of Yahoo's to allow Studio on; the owner makes a password there.
  yahoo: { name: MCP_KIND_LABELS.yahoo, vendor: "Yahoo", app: "Studio", gives: GIVES_EMAIL, sees: "password resets and private mail included", revoke: "Delete Studio's password on Yahoo's Account Security page", under: MAIL_UNDER },
  google_calendar: {
    name: MCP_KIND_LABELS.google_calendar,
    vendor: "Google",
    app: "LW Studio",
    gives: "Read your events, so your duties can use them.",
    sees: "with its guests and notes",
    revoke: "Remove the name you gave Studio's key from the apps connected to your Google account",
    under: { read: "Can't change anything" },
  },
  slack: { name: MCP_KIND_LABELS.slack, vendor: "Slack", app: "LW Studio", gives: "Read and search messages for you, and post when you say yes.", sees: "private channels and direct messages included", revoke: "Remove the “LW Studio” app from your Slack workspace (Settings → Manage apps), or delete it at api.slack.com/apps" },
});

/** The Keychain item an MCP kind's tokens live in (`docs/architecture/mcp-connectors.md`); named here, never read. */
export function mcpKeychainItem(kind: McpConnectionKind): string {
  return `loomwright-studio-mcp-${kind}`;
}

/** The `mcp_connections` rows of a `GET /connectors` answer; the field is optional, so a missing one is `[]`. */
export function mcpRowsOf(answer: ConnectorsResponse | undefined): readonly McpConnection[] {
  return answer?.mcp_connections ?? [];
}

export function mcpRowOf(rows: readonly McpConnection[], kind: McpConnectionKind): McpConnection | undefined {
  return rows.find((row) => row.kind === kind);
}

/** An MCP row's designed state: `connected` (also `expiring`), `expired`, else `none` (no row, `disconnected`, `rejected`). */
export type McpState = "none" | "connected" | "expired";

export function mcpStateOf(row: McpConnection | undefined): McpState {
  if (row === undefined) return "none";
  if (row.status === "connected" || row.status === "expiring") return "connected";
  if (row.status === "expired") return "expired";
  return "none";
}

/** The list row's dot and words for an MCP kind: who can use it, or the one thing wrong. */
export function mcpRowMeta(row: McpConnection | undefined, view: Pick<IntegrationsView, "phase">, connecting: boolean, hasData: boolean, roster: readonly RosterEntry[] | undefined, kind: McpConnectionKind): RowMeta {
  if (connecting) return { dot: "working", text: "Waiting for you in the browser" };
  if (view.phase === "unreachable") return { dot: "none", text: CANT_CHECK };
  if (!hasData) return view.phase === "loading" ? { dot: "idle", text: CHECKING } : { dot: "none", text: CANT_CHECK };
  const state = mcpStateOf(row);
  if (state === "connected") return whoMeta(mcpUse(roster, kind, row));
  if (state === "expired") return { dot: "danger", text: "Needs reconnecting" };
  return { dot: "idle", text: "Not connected" };
}

/** The accounts of `kind` that are connected, whether or not their sign-in still works. */
export function mcpAccountsOf(rows: readonly McpConnection[], kind: ConnectionKind): readonly McpConnection[] {
  return rows.filter((row) => row.kind === kind && mcpStateOf(row) !== "none");
}

/** Every email account that is connected, at Gmail and at Yahoo (D320). */
export const mailAccountsOf = (rows: readonly McpConnection[]): readonly McpConnection[] => [...mcpAccountsOf(rows, "gmail"), ...mcpAccountsOf(rows, "yahoo")];

/** The Email row while a setup waits to be finished (D226). */
export const UNFINISHED_SETUP: RowMeta = Object.freeze({ dot: "waiting", text: "Setup not finished" });

/**
 * The one Email row, however many accounts it holds, at either service (D226, D320): what needs the owner comes before who can
 * use it. `left` is how many passwords wait to be deleted at Yahoo. `undefined` when there is nothing to add to `mcpRowMeta`'s
 * words: at most one Gmail, and nothing begun or left beside it.
 */
export function gmailRowMeta(accounts: readonly McpConnection[], setup: "none" | "unfinished" | "waiting", signingIn: boolean, roster: readonly RosterEntry[] | undefined, left = 0): RowMeta | undefined {
  const passwords = `${plural(left, "password", "passwords")} to delete`;
  if (accounts.length === 0) return setup === "unfinished" ? UNFINISHED_SETUP : setup === "none" && left > 0 ? { dot: "waiting", text: passwords } : undefined;
  const [only] = accounts;
  if (accounts.length === 1 && setup === "none" && left === 0) {
    if (only?.kind !== "yahoo") return undefined;
    return mcpStateOf(only) === "expired" ? { dot: "danger", text: "Needs a new password" } : whoMeta(mcpUse(roster, "yahoo", only));
  }
  const count = plural(accounts.length, "account", "accounts");
  if (signingIn) return { dot: "working", text: `${count}, 1 waiting in your browser` };
  const ended = accounts.filter((row) => mcpStateOf(row) === "expired").length;
  if (ended > 0) return { dot: "danger", text: `${count}, ${ended} ${ended === 1 ? "needs" : "need"} you` };
  if (setup !== "none") return setup === "waiting" ? { dot: "working", text: `${count}, 1 waiting in your browser` } : { dot: "waiting", text: `${count}, 1 setup not finished` };
  const idle = accounts.filter((row) => {
    const use = mcpUse(roster, row.kind, row);
    return use !== undefined && !use.unsure && use.users.length === 0;
  }).length;
  if (idle > 0) return { dot: "waiting", text: `${count}, ${idle} with nobody ticked` };
  return left > 0 ? { dot: "waiting", text: `${count}, ${passwords}` } : { dot: "ok", text: count };
}

// ---- A connect's refusal ----

/**
 * Why a connect ended without a connection. The kernel's codes are a closed set (`MCP_ERROR_STATUS` in
 * `kernel/src/integrations/mcp/routes.ts`) that the app neither imports nor copies: two codes have their own sentence,
 * any other is the generic sentence plus the code. `not_opened` and `unanswered` are the app's own: the system browser
 * would not open the address, or no answer came from the kernel (`failure` says whether it may have been asked).
 */
export type McpRefusal =
  | { readonly kind: "denied" }
  | { readonly kind: "window_expired" }
  | { readonly kind: "code"; readonly code: string }
  | { readonly kind: "not_opened" }
  | { readonly kind: "unanswered"; readonly failure: Failure };

export interface McpRefusalView {
  readonly refusal: McpRefusal;
  /** The kernel's own words for it, when it sent some; text only. */
  readonly message: string | undefined;
  /** `permission_missing`: the ids of the permissions left out. */
  readonly missing?: readonly string[];
}

const CODE_CLIP = 80;
const MESSAGE_CLIP = 300;

function clipped(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/** The refusal for a code from a connect answer or a `connector_status` event's `refused`. */
export function mcpRefusalOfCode(code: string, message?: string): McpRefusalView {
  const said = message === undefined || message === "" ? undefined : clipped(message, MESSAGE_CLIP);
  if (code === "authorization_denied") return { refusal: { kind: "denied" }, message: said };
  if (code === "window_expired") return { refusal: { kind: "window_expired" }, message: said };
  return { refusal: { kind: "code", code: clipped(code, CODE_CLIP) }, message: said };
}

/** The refusal behind a non-ok answer of the connect route: any non-2xx is one refused state. */
export function mcpRefusalOfReply(kind: McpConnectionKind, reply: Exclude<Reply<unknown>, { readonly kind: "ok" }>, typedKey = false): McpRefusalView {
  if (reply.kind === "refused") return mcpRefusalOfCode(reply.error, reply.message);
  // Without the service's page the owner allowed nothing, so nothing can be connected; a key typed with it may be kept.
  const check = `${MCP_VENDORS[kind].vendor}'s page never opened, so nothing is connected yet${typedKey ? ", but the key you typed may be saved" : ""}.`;
  return { refusal: { kind: "unanswered", failure: replyFailed(reply, { action: "Connect a service", request: "POST /connectors/mcp/:kind/connect", undone: "nothing was connected", check }) }, message: undefined };
}

/** The refusal a `connector_status` event of `kind` carries (`payload.refused`), else `undefined`. */
export function mcpRefusalOfEvent(payload: unknown, kind: McpConnectionKind): McpRefusalView | undefined {
  if (!isRecord(payload) || payload["kind"] !== kind) return undefined;
  const refused = payload["refused"];
  if (typeof refused !== "string" || refused === "") return undefined;
  const message = payload["message"];
  const missing = payload["missing"];
  const view = mcpRefusalOfCode(refused, typeof message === "string" ? message : undefined);
  return Array.isArray(missing) ? { ...view, missing: missing.filter((id): id is string => typeof id === "string") } : view;
}

export interface McpRefusalCopy {
  readonly title: string;
  readonly text: string;
}

/** A permission Google's page lets the owner untick, in the words of its tick. */
const PERMISSION_WORDS: Readonly<Record<string, string>> = { read: "Reading email", draft: "Writing drafts", send: "Sending email" };

/** The services the owner brings a key made at Google to (D212, D265). */
export type GoogleKind = "gmail" | "google_calendar";

export function isGoogle(kind: ConnectionKind): kind is GoogleKind {
  return kind === "gmail" || kind === "google_calendar";
}

/** The refusals only a Google service gives (D212), or `undefined` for one every service can. */
function googleRefusalCopy(kind: GoogleKind, code: string, missing: readonly string[]): McpRefusalCopy | undefined {
  switch (code) {
    case "client_rejected":
      return { title: "Google didn't accept the client secret", text: "Copy it again from Google's page. If the page is closed, make a new secret there. Nothing was connected." };
    case "client_required":
      return { title: `Studio has no key for ${MCP_VENDORS[kind].name}`, text: "Set it up again below. Nothing was connected." };
    case "permission_missing": {
      if (kind === "google_calendar") return { title: "The box for seeing your events was not ticked at Google", text: "Studio can't read the calendar without it, so nothing was connected." };
      const words = missing.map((id) => PERMISSION_WORDS[id]).filter((word) => word !== undefined);
      const one = words[0];
      const rest = words.slice(1).map((word) => word.toLowerCase());
      const what = one === undefined ? "A permission" : rest.length === 0 ? one : `${[one, ...rest.slice(0, -1)].join(", ")} and ${rest.at(-1)}`;
      return { title: `${what} ${words.length > 1 ? "weren't" : "wasn't"} allowed`, text: "Something on Google's page was left unticked, so Studio didn't connect. Try again and leave every box ticked." };
    }
    case "account_unknown":
      return { title: `Google didn't say which ${kind === "gmail" ? "mailbox" : "account"} this is`, text: "Studio needs to know, so nothing was connected. Try again." };
    case "account_already_connected":
      return { title: "That account is already connected", text: "You signed in as an account Studio already has. Nothing changed." };
    case "token_exchange_failed":
      return { title: "Google didn't finish the sign-in", text: "Nothing was connected. Try again." };
    default:
      return undefined;
  }
}

/** The words for a refusal (the mockup's `int-refused` view, with the copy for each kind of ending). */
export function mcpRefusalCopy(kind: McpConnectionKind, refusal: McpRefusal, missing: readonly string[] = []): McpRefusalCopy {
  const { name, vendor } = MCP_VENDORS[kind];
  const kept = "Nothing was connected, and no token was kept.";
  switch (refusal.kind) {
    case "denied":
      return { title: `${vendor} refused access`, text: `${vendor} didn't grant access (authorization_denied). You chose Deny there, or the account doesn't allow Studio. ${kept}` };
    case "window_expired":
      return { title: "The sign-in window closed", text: `The window closed (window_expired) before ${vendor} came back to Studio. ${kept}` };
    case "code": {
      const own = isGoogle(kind) ? googleRefusalCopy(kind, refusal.code, missing) : undefined;
      if (own !== undefined) return own;
      if (refusal.code === "client_unavailable") return { title: `${name} isn't available in this build`, text: `This build of Studio carries no ${vendor} app, so it can't connect ${name} (client_unavailable). ${kept}` };
      return { title: `${name} didn't connect`, text: `Studio couldn't connect ${name} (${refusal.code}). ${kept}` };
    }
    case "not_opened":
      return { title: `${name} didn't connect`, text: `Studio couldn't open ${vendor}'s page in your browser, so the sign-in never started. ${kept}` };
    case "unanswered":
      return { title: `${name} didn't connect`, text: refusal.failure.text };
  }
}

// ---- Who holds what (D205) ----

/**
 * The tools of `kind` the roster says `agent` holds: `[]` for none, `undefined` (unknown, never none) when its settings
 * file does not read, or the kernel sent no `connector_grants`. With `account`, only what they hold in that one (D226).
 */
export function mcpHeldBy(agent: RosterEntry, kind: ConnectionKind, account?: McpConnection): readonly string[] | undefined {
  const grants = agent.connector_grants;
  if (grants === undefined || grants === null) return undefined;
  const listed = grantKindOf(kind);
  if (listed === "gmail" && typeof account?.account_address === "string") {
    if (grants.mailboxes !== undefined) return grants.mailboxes[account.account_address.toLowerCase()] ?? [];
    // Ticks with no address are the first account's.
    if (account.first === false) return [];
  }
  return grants[listed] ?? [];
}

/** The agents that hold (`heldBy`) at least one tool the connection lists, Wright first. A tool the server dropped gives nobody anything. */
export function mcpUse(roster: readonly RosterEntry[] | undefined, kind: ConnectionKind, row: McpConnection | undefined, heldBy: (agent: RosterEntry) => readonly string[] | undefined = (agent) => mcpHeldBy(agent, kind, row)): UseCount | undefined {
  if (roster === undefined) return undefined;
  const listed = row?.granted_tools ?? [];
  const crew = orderRoster(roster);
  return {
    users: crew.filter((agent) => heldBy(agent)?.some((tool) => listed.includes(tool)) === true),
    total: crew.length,
    unsure: crew.some((agent) => heldBy(agent) === undefined),
  };
}

// ---- Phase 8: the GitHub App upgrade ----------------------------------------------------------------

/** What Studio needs the App to hold (`GITHUB_APP_PERMISSIONS`, D185): a copy of the kernel's list, pinned to it by `model.test.ts`. */
export const APP_PERMISSIONS_NEEDED: Readonly<Record<string, "read" | "write">> = Object.freeze({
  administration: "read",
  checks: "write",
  contents: "write",
  issues: "write",
  metadata: "read",
  pull_requests: "write",
  statuses: "read",
});

/** The same list in GitHub's own words, as its Permissions & events page names them; `model.test.ts` pins the sentence to the list. */
export const APP_PERMISSIONS_TEXT = "Contents, Pull requests, Issues and Checks (Read and write), and Administration, Commit statuses and Metadata (Read-only)";

/**
 * Whether the App holds more than Studio needs: a permission not on the list, or one held above its level (a level not
 * known here counts as above, as in the kernel's `exceedsPermissions`).
 */
export function holdsMoreThanNeeded(permissions: Readonly<Record<string, string>> | null): boolean {
  if (permissions === null) return false;
  return Object.entries(permissions).some(([name, level]) => {
    if (level === "none") return false;
    const need = Object.prototype.hasOwnProperty.call(APP_PERMISSIONS_NEEDED, name) ? APP_PERMISSIONS_NEEDED[name] : undefined;
    return need === undefined || (level !== "read" && level !== need);
  });
}

/** The App row reads `needs_permissions`: the kernel says its installation holds fewer permissions than Studio now asks for. */
export function needsUpgrade(row: Connector | undefined): boolean {
  return isAppRow(row) && row?.status === "needs_permissions";
}

// ---- Phase 8: the repo policy card ----------------------------------------------------------------------

export interface PolicyPreset {
  readonly kind: RepoPolicyKind;
  readonly label: string;
  readonly blurb: string;
}

/** Who approves a merge: the three rules, which are the three kinds the kernel closes in code. */
export const POLICY_PRESETS: readonly PolicyPreset[] = Object.freeze([
  { kind: "solo", label: "Merges by itself once the checks pass", blurb: "Nobody is asked. The checks and Loomwright's review must both pass." },
  { kind: "studio_approval", label: "Waits for you in Approvals", blurb: "You allow each merge in Studio. The checks and Loomwright's review must still pass." },
  { kind: "reviews", label: "Waits for reviews on GitHub", blurb: "Merges after the number of people you choose approve it on GitHub and the checks pass." },
]);

export function policyLabel(kind: RepoPolicyKind): string {
  return POLICY_PRESETS.find((preset) => preset.kind === kind)?.label ?? kind;
}

/** The rule in one line: "Waits for you in Approvals", "Waits for 2 reviews on GitHub". */
export function policyWords(kind: RepoPolicyKind, required: number | null): string {
  if (kind !== "reviews") return policyLabel(kind);
  return required === null ? policyLabel(kind) : `Waits for ${plural(required, "review", "reviews")} on GitHub`;
}

/** A whole number from 1 to 999: the mockup's `nOk`. */
export function reviewsValid(text: string): boolean {
  return /^[1-9]\d{0,2}$/.test(text.trim());
}

/** The body that sets a preset: `reviews` carries the typed N (`required`), the others carry only their kind. `undefined` for an N that is not valid. */
export function presetBody(kind: RepoPolicyKind, reviews: string, trustUnprotected: boolean): RepoPolicySetBody | undefined {
  const trust = trustUnprotected ? { trust_unprotected: true } : {};
  if (kind !== "reviews") return { kind, ...trust };
  if (!reviewsValid(reviews)) return undefined;
  return { kind, required: Number(reviews.trim()), ...trust };
}

/** The body that accepts a proposal: its kind, plus its `required_reviews` when the kind is `reviews`. `undefined` when it names no kind. */
export function acceptBody(proposal: RepoPolicyProposal): RepoPolicySetBody | undefined {
  if (proposal.kind === null) return undefined;
  if (proposal.kind === "reviews" && proposal.required_reviews !== null) return { kind: "reviews", required: proposal.required_reviews };
  return { kind: proposal.kind };
}

/** What the kernel's detection found for the default branch, read defensively from `detected` (the open record the route sends). */
export function protectionOf(detected: RepoPolicy["detected"]): string | undefined {
  const value = isRecord(detected) ? detected["protection"] : undefined;
  return typeof value === "string" ? value : undefined;
}

export interface DetectionLine {
  readonly label: string;
  readonly value: string;
  /** The value is a check or login list: set in the mono face. */
  readonly mono: boolean;
}

export interface DetectionView {
  readonly lines: readonly DetectionLine[];
  /** "read today 14:20", or "never read". */
  readonly read: string;
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined;
}

/** The card's "On GitHub" lines (the mockup's `polCard` rows) from a detection, else `undefined` before the first one. */
export function detectionOf(detected: RepoPolicy["detected"], now: Date): DetectionView | undefined {
  if (!isRecord(detected)) return undefined;
  const protection = protectionOf(detected);
  const unavailable = protection === "protection_unavailable";
  const protectedBranch = protection === "protected";
  const branch = typeof detected["default_branch"] === "string" && detected["default_branch"] !== "" ? detected["default_branch"] : undefined;
  const reviews = typeof detected["required_reviews"] === "number" ? detected["required_reviews"] : null;
  const checks = strings(detected["required_checks"]) ?? [];
  const pushers = strings(detected["pushers"]);
  const readAt = typeof detected["read_at"] === "string" ? detected["read_at"] : null;

  const protectionText =
    protection === "protected"
      ? `On${branch === undefined ? "" : `, on ${branch}`}`
      : protection === "unprotected"
        ? `None${branch === undefined ? "" : ` on ${branch}`}`
        : unavailable
          ? "GitHub can't enforce it (a private repo on Free)"
          : protection === "unreadable"
            ? "Couldn't be read"
            : "Not reported";
  const reviewsText = unavailable ? "Can't be required" : protectedBranch && reviews !== null && reviews > 0 ? `${reviews} approving ${reviews === 1 ? "review" : "reviews"}` : "None";
  const checksText = unavailable ? "Can't be required" : protectedBranch && checks.length > 0 ? checks.join(", ") : "None";
  const pushText = pushers === undefined ? "GitHub would not say" : pushers.length === 0 ? "No one reported" : pushers.join(", ");
  return {
    read: readAt === null ? "never read" : `read ${whenText(readAt, now)}`,
    lines: [
      { label: "Branch protection", value: protectionText, mono: false },
      { label: "Required reviews", value: reviewsText, mono: false },
      { label: "Required checks", value: checksText, mono: protectedBranch && checks.length > 0 },
      { label: "Who can push", value: pushText, mono: false },
    ],
  };
}

/** `owner/name` as the two path params of the policy routes, else `undefined` (nothing is sent for a repo that does not read so). */
export function splitRepo(repo: string): { readonly owner: string; readonly name: string } | undefined {
  const parts = repo.split("/");
  if (parts.length !== 2) return undefined;
  const [owner, name] = parts as [string, string];
  return owner === "" || name === "" ? undefined : { owner, name };
}

/** Mirrors `OWNER` in `electron/open-external.ts` (the renderer does not import from `electron/`): no `--`, no edge hyphen. */
const OWNER_PATTERN = /^(?!.*--)[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
/** Mirrors `RESERVED_OWNER` there: `github.com/settings/...` is GitHub's own account area, never an owner. */
const RESERVED_OWNER = "settings";
const NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * The repo's GitHub settings page (`https://github.com/<owner>/<repo>/settings`), built only from a name that matches
 * GitHub's own pattern (the open-external allowlist applies the same owner and repo checks, mirrored here), else `undefined`.
 */
export function repoSettingsUrl(repo: string): string | undefined {
  const parts = splitRepo(repo);
  if (parts === undefined || parts.owner === RESERVED_OWNER || !OWNER_PATTERN.test(parts.owner) || !NAME_PATTERN.test(parts.name) || parts.name === "." || parts.name === "..") return undefined;
  return `https://github.com/${parts.owner}/${parts.name}/settings`;
}

/** Where a private repo on GitHub Free is upgraded: the one fixed address the allowlist adds beside the repo settings page. */
export const BILLING_PLANS_URL = "https://github.com/settings/billing/plans";

/** What the read of `GET /repos/policy` holds: the last good list, and why the latest read failed. */
export interface PolicyRead {
  /** `idle`: not read yet (GitHub's pane has not been shown with a connection); `loading`: the first read is out. */
  readonly phase: "idle" | "loading" | "ready" | "error";
  readonly repos: readonly RepoPolicy[];
  /** D176: each saved workspace's repo the GitHub App does not reach (the kernel's `unreached`); absent until read. */
  readonly unreached?: readonly UnreachedRepo[];
  /** The latest read failed: the list stays, with this beside it. */
  readonly error: Unread | undefined;
}
