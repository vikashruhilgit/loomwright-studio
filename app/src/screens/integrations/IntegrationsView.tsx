// Integrations' view, to the approved redesign (`docs/design/mockups/integrations-redesign.html`): with nothing connected and
// nothing chosen, the first-time page (`FirstPage`); otherwise a list of the services, grouped by whether they are connected,
// each with one line saying who can use it or what is wrong, beside the chosen service's pane. GitHub's pane is here when it
// is not connected or can't be checked, and `./GithubPane.tsx` when it is; with the Connect GitHub sheet
// (`./ConnectSheet.tsx`), the Disconnect confirm and Integrations' ⌘K commands.
//
// Data: `GET /connectors` is read here, on mount and again when a
// `connector_status` event arrives on the live feed (trailing,
// `REFETCH_THROTTLE_MS` after the last one; Team's `useConnectors` is private to
// its view, so this is its own copy of the same pattern). A refetch keeps the
// last answer on screen until the next lands, so nothing flashes or shifts; an
// answer older than the latest request is dropped. A status 0 answer is
// "kernel unreachable", never "not connected". The roster (`useResource("agents")`)
// gives who can use each service. Every write goes through `./actions.ts`
// and reaches the screen through `GET /connectors`, never a local edit.
//
// The GitHub App path (GitHub App 4): with nothing connected the Connect sheet opens on
// a choice; "Install GitHub App" mounts the setup dialog (`./AppSetupSheet.tsx`), which
// follows the setup through the feed, and an App connection has its own disconnect confirm,
// which sends the owner to GitHub for the part Studio cannot remove.
//
// Switching from a token: "Switch to GitHub App" (under Details in a token's pane, and the palette's "Switch GitHub
// to the GitHub App") is `startApp` called while a token is in use. It is the same setup dialog, told it runs
// over the token (`overToken`), so its words say the token stays connected, and the list row reads `token ·
// setting up the App`. Nothing here disconnects: the token goes only when the kernel records the install, and a
// cancel or a failure leaves the connection as it was.
//
// Email (Gmail and Yahoo, D320), Google Calendar, Slack, ClickUp, Jira and Telegram each have a list row that selects their pane. This screen only mounts the views and holds
// their read state: the `mcp_connections` of the one `GET /connectors` read, the one MCP connect (the kernel's window is
// single, so it lives here and survives switching panes), and the `GET /repos/policy` read (made when GitHub's pane is first
// shown with a connection). The list is one tab stop (the selected row; Up and Down move between the rows), so Tab from
// GitHub's row still reaches its controls.
//
// The GitHub connector's reach (the repos the App's installations or the token can read) has one re-read,
// `refreshRepos` (`GET /connectors/github/repos?refresh=1`), shared by the pane's Refresh and the palette. The kernel's
// `GET /repos/policy` answers from the reach it stored, which only that re-read changes, and the re-read writes no event; so
// each re-read also reloads the merge rules. It runs on its own when GitHub's pane is opened, and when the window comes back
// to the front with it showing after the owner opened an install or installation link there; both only once GitHub's last
// read of it (`verified_at`) is `REACH_STALE_MS` old, except after such a link. An App installed on a new repo or account
// then shows by itself. A re-read that runs on its own fails quietly (the read time says how old the list is); one the owner
// pressed says why it failed.
//
// Every string from the kernel or GitHub (account, permission names, repo
// names, refusals) is untrusted data: a React text child, never markup.
import { useYahooSteps } from "./YahooSetup";
import { ReadFailure } from "../../components/Failure/ReadFailure";
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref, useCallback, useEffect, useId, useRef, useState } from "react";
import type { ConnectorsResponse, McpConnectionKind, StudioBridge } from "../../api/contract";
import { commandRegistry } from "../../commands/registry";
import type { CommandRegistry } from "../../commands/registry";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { KernelBand } from "../../shell/KernelStates";
import { useKernelReach } from "../../shell/last-known";
import { useLiveStore, useResource } from "../../store/react";
import { REFETCH_THROTTLE_MS } from "../../store/store";
import { disconnectGithub, fetchRepos, readConnectors } from "./actions";
import { AppUpgrade } from "./AppUpgrade";
import { AppSetupSheet } from "./AppSetupSheet";
import { type AppSetupPhase, INSTALLATIONS_URL, appRowMeta, slugOf, switchRowMeta } from "./app-setup";
import { GithubPane, type RepoList } from "./GithubPane";
import { ConnectSheet } from "./ConnectSheet";
import type { SheetMode } from "./ConnectSheet";
import { useIntegrationsCommands } from "./commands";
import { useGmailKept } from "./GmailSetup";
import { CalendarPane, useCalendarLink } from "./CalendarPane";
import { GmailPane, begunSetup, newTarget, targetOf, useGmailPlace } from "./GmailAccounts";
import { McpConnect, inProgress, sameTarget, useMcpConnect } from "./McpConnect";
import { useRepoPolicies } from "./RepoPolicyCard";
import { type TelegramRead, TelegramPane, telegramRowMeta, useTelegram } from "./TelegramPane";
import {
  type ConnectorsRead,
  INTEGRATIONS_TEST_IDS as IDS,
  type IntegrationsView as View,
  type Reply,
  CHECKING,
  MCP_VENDORS,
  githubRow,
  githubUse,
  UNFINISHED_SETUP,
  gmailRowMeta,
  mailAccountsOf,
  hasToken,
  isAppConnection,
  holdsMoreThanNeeded,
  isOffline,
  MCP_KINDS,
  type RowMeta,
  type UseCount,
  mcpAccountsOf,
  mcpRowMeta,
  mcpRowOf,
  mcpRowsOf,
  mcpStateOf,
  needsUpgrade,
  peopleText,
  rowMeta,
  switchToApp,
  viewOf,
} from "./model";
import { AppsPageLink, ConnectFacts, ExternalLink, type ServiceId, ServiceTile } from "./parts";
import "./integrations.css";
import { Bar, Loading } from "../../components/Loader/Loader";
import { useKept } from "../../shell/navigation";
import { WORDS } from "../../platform/words";
import { FailureLine } from "../../components/Failure/Failure";
import { replyFailed } from "../schedules/model";
import type { Told } from "../../components/Failure/failure-model";

// ---- Data ------------------------------------------------------------------------------------------

/** The id of the newest event of the feed whose kind `is` one asked for, 0 when none. */
function newestEventId(eventLog: readonly { readonly id: number; readonly kind: string }[], is: (kind: string) => boolean): number {
  return eventLog.findLast((e) => is(e.kind))?.id ?? 0;
}

const newestConnectorEventId = (eventLog: readonly { readonly id: number; readonly kind: string }[]): number => newestEventId(eventLog, (kind) => kind === "connector_status");

/**
 * `GET /connectors`: on mount, again when a `connector_status` event arrives,
 * and again when the feed comes back after an answer that never reached the
 * kernel. The last `ok` answer is kept until a newer `ok` one lands; an answer
 * older than the latest request is dropped.
 */
function useGithubConnectors(api: StudioBridge, eventId: number, live: boolean): { readonly read: ConnectorsRead; readonly refetch: () => void } {
  const [read, setRead] = useState<ConnectorsRead>({ latest: undefined, lastOk: undefined });
  const generation = useRef(0);

  const refetch = useCallback(() => {
    generation.current += 1;
    const mine = generation.current;
    void readConnectors(api).then((reply: Reply<ConnectorsResponse>) => {
      if (generation.current !== mine) return;
      setRead((prev) => ({ latest: reply, lastOk: reply.kind === "ok" ? reply.body : prev.lastOk }));
    });
  }, [api]);

  useEffect(() => {
    refetch();
    return () => {
      // The answer in flight is dropped once the screen unmounts.
      generation.current += 1;
    };
  }, [refetch]);

  useEffect(() => {
    if (eventId === 0) return;
    const timer = window.setTimeout(refetch, REFETCH_THROTTLE_MS);
    return () => window.clearTimeout(timer);
  }, [eventId, refetch]);

  // "It may be restarting; this window reconnects on its own": so the screen asks again once the feed is live.
  const unanswered = read.latest !== undefined && (read.latest.kind === "unreachable" || read.latest.kind === "failed");
  useEffect(() => {
    if (live && unanswered) refetch();
  }, [live, unanswered, refetch]);

  return { read, refetch };
}

// ---- Panes ------------------------------------------------------------------------------------------------

/** The panes the list selects. */
type Pane = ServiceId;

/**
 * The list is one tab stop (the selected row), as a listbox is: Tab from it goes to the detail's controls, and Up, Down, Home
 * and End move focus between the rows, where Enter or Space selects one.
 */
function moveBetweenRows(event: ReactKeyboardEvent<HTMLDivElement>): void {
  const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
  if (!keys.includes(event.key)) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')];
  const at = rows.findIndex((row) => row === document.activeElement);
  if (at === -1) return;
  event.preventDefault();
  const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : Math.min(rows.length - 1, Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1)));
  rows[next]?.focus();
}

const PANE_ROWS: Readonly<Record<Pane, { readonly name: string; readonly testId: string }>> = {
  github: { name: "GitHub", testId: IDS.listRow },
  // D320: one row for email, with the accounts of both services inside it.
  gmail: { name: "Email", testId: IDS.rowGmail },
  google_calendar: { name: MCP_VENDORS.google_calendar.name, testId: IDS.rowCalendar },
  slack: { name: "Slack", testId: IDS.rowSlack },
  clickup: { name: "ClickUp", testId: IDS.rowClickup },
  jira: { name: "Jira", testId: IDS.rowJira },
  telegram: { name: "Telegram", testId: IDS.rowTelegram },
};

/** The services Wright and the crew use, in the list's order. Telegram reaches the owner, so it has its own group. */
const CREW_SERVICES = ["github", "gmail", "google_calendar", "slack", "clickup", "jira"] as const;
type CrewService = (typeof CREW_SERVICES)[number];

/** Whether a service is connected; `undefined` until something says so. An expired sign-in is still a connection. */
type Connections = Readonly<Record<CrewService | "telegram", boolean | undefined>>;

interface RowProps {
  readonly pane: Pane;
  readonly meta: RowMeta;
  readonly selected: boolean;
  readonly onSelect: (pane: Pane) => void;
  readonly rowRef: Ref<HTMLButtonElement> | undefined;
}

function Row({ pane, meta, selected, onSelect, rowRef }: RowProps) {
  const github = pane === "github";
  return (
    <button ref={rowRef} type="button" role="option" aria-selected={selected} tabIndex={selected ? 0 : -1} className="integrations-row" data-testid={PANE_ROWS[pane].testId} onClick={() => onSelect(pane)}>
      <ServiceTile service={pane === "gmail" ? "email" : pane} />
      <span className="integrations-row-text">
        <span className="integrations-row-title">{PANE_ROWS[pane].name}</span>
        <span className="integrations-row-line" data-tone={meta.dot}>
          <span className="integrations-dot" data-state={meta.dot} data-testid={github ? IDS.listDot : undefined} aria-hidden="true" />
          <span data-testid={github ? IDS.listMeta : undefined}>{meta.text}</span>
        </span>
      </span>
    </button>
  );
}

interface ListPaneProps {
  readonly connections: Connections;
  readonly metas: Readonly<Record<Pane, RowMeta>>;
  readonly selected: Pane;
  readonly onSelect: (pane: Pane) => void;
  /** GitHub's row: where focus goes when the control it was on is gone. */
  readonly rowRef: Ref<HTMLButtonElement>;
}

/** The list: what is connected, what is not, and Telegram. */
function ListPane({ connections, metas, selected, onSelect, rowRef }: ListPaneProps) {
  const ids = useId();
  const among = (connected: boolean | undefined) => CREW_SERVICES.filter((service) => connections[service] === connected);
  const groups: readonly { readonly title: string; readonly services: readonly Pane[] }[] = [
    { title: "Connected", services: among(true) },
    { title: "Not connected", services: among(false) },
    { title: "For Wright and your crew", services: among(undefined) },
    { title: "Reaching you on your phone", services: ["telegram"] },
  ];
  return (
    <div className="integrations-list" data-testid={IDS.list} role="listbox" aria-label="Integrations" onKeyDown={moveBetweenRows}>
      {groups.map(({ title, services }, index) =>
        services.length === 0 ? null : (
          <div key={title} role="group" aria-labelledby={`${ids}-${index}`}>
            <div className="integrations-group" id={`${ids}-${index}`}>
              {title}
            </div>
            {services.map((service) => (
              <Row key={service} pane={service} meta={metas[service]} selected={selected === service} onSelect={onSelect} rowRef={service === "github" ? rowRef : undefined} />
            ))}
          </div>
        ),
      )}
    </div>
  );
}

const FIRST_GIVES: Readonly<Record<CrewService | "telegram", string>> = {
  github: "Read pull requests and issues, and let playbooks comment or push when you say yes.",
  gmail: MCP_VENDORS.gmail.gives,
  google_calendar: MCP_VENDORS.google_calendar.gives,
  slack: MCP_VENDORS.slack.gives,
  clickup: MCP_VENDORS.clickup.gives,
  jira: MCP_VENDORS.jira.gives,
  telegram: "Get Studio's questions on your phone and answer them there.",
};

/** The first-time page: nothing is connected and nothing was chosen. A button opens that service's pane, which connects it. */
function FirstPage({ onSelect }: { readonly onSelect: (pane: Pane) => void }) {
  const service = (kind: CrewService | "telegram") => {
    const { name } = PANE_ROWS[kind];
    const verb = kind === "telegram" ? "Set up" : "Connect";
    return (
      <li key={kind}>
        <ServiceTile service={kind === "gmail" ? "email" : kind} />
        <div>
          <b>{name}</b>
          <span className="integrations-cap">{FIRST_GIVES[kind]}</span>
        </div>
        <Button variant="secondary" aria-label={`${verb} ${name}`} onClick={() => onSelect(kind)} data-testid={IDS.firstConnect} data-kind={kind}>
          {verb}
        </Button>
      </li>
    );
  };
  return (
    <div className="integrations-first" data-testid={IDS.first}>
      <div>
        <div>
          <h2>Connect the tools you already use</h2>
          <p>All of this is optional. Studio works without any of it. Once something is connected, you decide who may use it and for what.</p>
        </div>
        <section>
          <h3>For Wright and your crew</h3>
          <ul>{CREW_SERVICES.map(service)}</ul>
        </section>
        <section>
          <h3>Reaching you on your phone</h3>
          <ul>{service("telegram")}</ul>
        </section>
      </div>
    </div>
  );
}

/** Whether Telegram is set up; `undefined` while it can't be said. */
function telegramConnected(read: TelegramRead): boolean | undefined {
  return read.telegram === undefined ? undefined : read.telegram.token_stored === true;
}

/** The toolbar's words: how many services are connected, and how many of those want the owner. */
function countText(connections: Connections, metas: Readonly<Record<Pane, RowMeta>>): string {
  const all = [...CREW_SERVICES, "telegram" as const];
  const connected = all.filter((service) => connections[service] === true);
  if (connected.length === 0) return all.every((service) => connections[service] === false) ? "Nothing connected yet" : "";
  const waiting = connected.filter((service) => metas[service].dot === "danger" || metas[service].dot === "waiting").length;
  return `${connected.length} connected${waiting === 0 ? "" : ` · ${waiting} ${waiting === 1 ? "needs" : "need"} you`}`;
}

function EmptyDetail({
  api,
  offline,
  previousApp,
  reconnectable,
  onConnect,
}: {
  readonly api: StudioBridge;
  readonly offline: boolean;
  readonly previousApp: string | undefined;
  readonly reconnectable: boolean;
  readonly onConnect: () => void;
}) {
  return (
    <div className="integrations-detail" data-testid={IDS.detail} data-state="none">
      <div className="integrations-empty" data-testid={IDS.empty}>
        <ServiceTile service="github" size="big" />
        <h2>Connect GitHub</h2>
        <p>{FIRST_GIVES.github}</p>
        <ConnectFacts signIn="You choose on GitHub which repos Studio may reach." />
        <Button variant="primary" disabled={offline} title={offline ? "Needs the kernel" : undefined} onClick={onConnect} data-testid={IDS.emptyConnect}>
          Connect GitHub
        </Button>
        <p className="integrations-cap">Studio works fine without it.</p>
        {previousApp === undefined ? null : (
          <div data-testid={IDS.emptyLeftApp}>
            <p className="integrations-cap">{`${previousApp}, the App you disconnected, is still on GitHub. ${reconnectable ? "Connect GitHub offers to reconnect it. " : "Studio can't reconnect it (it didn't keep the App's id), so Connect GitHub sets up a new App. "}If you won't use it again, delete it on its page (Advanced, then Delete GitHub App).`}</p>
            <AppsPageLink api={api} slug={previousApp} />
          </div>
        )}
      </div>
    </div>
  );
}

function UnknownDetail({ loading, onRetry }: { readonly loading: boolean; readonly onRetry?: () => void }) {
  if (loading) {
    return (
      <Loading text="Reading the connectors…" testId={IDS.loading} className="integrations-detail">
        <Bar className="integrations-skel integrations-skel-title" />
        <Bar className="integrations-skel" move={0} />
        <Bar className="integrations-skel integrations-skel-short" />
      </Loading>
    );
  }
  return (
    <div className="integrations-detail" data-state="unknown">
      <div className="integrations-empty">
        <h2>Status unknown</h2>
        <p>Studio can't tell whether GitHub is connected until the kernel answers.</p>
        {onRetry === undefined ? null : (
          <Button variant="secondary" onClick={onRetry} data-testid={IDS.githubRetry}>
            Try again
          </Button>
        )}
      </div>
    </div>
  );
}

// ---- The screen -----------------------------------------------------------------------------------------

export interface IntegrationsViewProps {
  readonly api: StudioBridge;
  /** Defaults to the app's one registry. */
  readonly registry?: CommandRegistry;
}

interface RepoOverride extends RepoList {
  /** The connectors answer this list was read after: a later one replaces it, unless GitHub was read earlier for that one. */
  readonly basis: ConnectorsRead["latest"];
}

const TOKEN_PENDING = "GitHub is still checking the last token. Try again once it answers.";

/** A reach read this recent is not re-read on its own (opening GitHub's pane, the window coming back); Refresh always re-reads. */
export const REACH_STALE_MS = 30_000;

/** GitHub was read for `a` after it was read for `b`. An unknown time is never the newer one. */
function readLater(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && Date.parse(a) > Date.parse(b);
}

/** What is open of the Connect sheet: its mode, and whether it starts on the choice between the App and a token. */
interface SheetState {
  readonly mode: SheetMode;
  readonly choice: boolean;
}

/** One run of the App setup dialog; a new `key` mounts a fresh dialog, which makes a new setup call. */
interface AppRun {
  readonly key: number;
  /** The run started while a token was in use (the switch): the dialog's words say the token stays connected. */
  readonly overToken: boolean;
}

export function IntegrationsView({ api, registry = commandRegistry }: IntegrationsViewProps) {
  const { connection, eventLog } = useLiveStore(api);
  const { read, refetch } = useGithubConnectors(api, newestConnectorEventId(eventLog), connection.state === "live");
  const agents = useResource("agents", api);
  // The shared contract (`shell/last-known.ts`): while the kernel does not answer, the last good row stays and
  // every consumer of `view` (the list row, the detail panes, the sheets) reads it as unreachable, writes off.
  const reach = useKernelReach(api);
  const answered = viewOf(read);
  const view: View = reach.offline && answered.phase === "ready" ? { ...answered, phase: "unreachable", problem: undefined } : answered;
  const now = new Date();
  const offline = isOffline(view);
  const tokenInUse = hasToken(view);
  const appInUse = isAppConnection(view);
  const switchable = switchToApp(view);

  // Phase 8: the pane the list selects, the MCP rows of the same connectors read, the one MCP connect and the repo policies.
  const [chosen, setSelected] = useKept<Pane | undefined>("integrations:selected", undefined);
  const mcpRows = mcpRowsOf(read.lastOk);
  // D77 build 3: Telegram's setup, read on mount, after each of its writes, and when the gateway says something changed.
  const telegram = useTelegram(api, newestEventId(eventLog, (kind) => kind.startsWith("gateway_")), connection.state === "live");
  const hasData = read.lastOk !== undefined;
  const mailAccounts = mailAccountsOf(mcpRows);
  const mcpConnected = (kind: McpConnectionKind) => (hasData ? mcpAccountsOf(mcpRows, kind).length > 0 : undefined);
  const connections: Connections = {
    github: hasData ? view.state !== "none" : undefined,
    gmail: hasData ? mailAccounts.length > 0 : undefined,
    google_calendar: mcpConnected("google_calendar"),
    slack: mcpConnected("slack"),
    clickup: mcpConnected("clickup"),
    jira: mcpConnected("jira"),
    telegram: telegramConnected(telegram.read),
  };
  const mcp = useMcpConnect(api, eventLog, mcpRows);
  // D226: Gmail's setup the owner has not finished, read again wherever a connect gets to.
  const gmailAccounts = mcpAccountsOf(mcpRows, "gmail");
  const gmailAt = `${mcp.attempt?.kind === "gmail" ? mcp.attempt.phase.kind : ""}|${gmailAccounts.map((account) => account.id).join(",")}`;
  const gmailKept = useGmailKept(api, hasData && !offline, gmailAt);
  const gmailSetup = begunSetup(gmailKept.setup, gmailAccounts);
  const gmailUnfinished = gmailSetup !== undefined && gmailSetup !== null;
  const former = read.lastOk?.mcp_former ?? [];
  const yahooSteps = useYahooSteps();
  const passwordsLeft = former.filter((account) => account.kind === "yahoo").length;
  const gmailPlace = useGmailPlace({ accounts: mailAccounts, former, ready: hasData, onLink: () => setSelected("gmail") });
  // D265: the same for the calendar, which has one account.
  const calendarRow = mcpRowOf(mcpRows, "google_calendar");
  const calendarKept = useGmailKept(api, hasData && !offline, `${mcp.attempt?.kind === "google_calendar" ? mcp.attempt.phase.kind : ""}|${calendarRow?.status ?? ""}`, "google_calendar");
  const calendarSetup = mcpStateOf(calendarRow) === "none" ? calendarKept.setup : null;
  const calendarUnfinished = calendarSetup !== undefined && calendarSetup !== null;
  useCalendarLink(() => setSelected("google_calendar"));
  /** A press on a row: Gmail opens on the account that needs the owner, else the first, whatever was open before. */
  const select = (pane: Pane) => {
    if (pane === "gmail") gmailPlace.go(undefined);
    setSelected(pane);
  };
  // Until the owner chooses, the first service that is connected. The first-time page needs every answer in: it never says
  // "connect the tools you use" over a service Studio could not check.
  const selected: Pane = chosen ?? CREW_SERVICES.find((service) => connections[service] === true) ?? (connections.telegram === true ? "telegram" : gmailUnfinished || passwordsLeft > 0 ? "gmail" : calendarUnfinished ? "google_calendar" : "github");
  const nothing = !gmailUnfinished && passwordsLeft === 0 && !calendarUnfinished && chosen === undefined && view.phase === "ready" && CREW_SERVICES.every((service) => connections[service] === false);
  /** Telegram's answer, or whether a Google setup waits, is still out, and it decides between the first-time page and the list: neither is claimed yet. */
  const settling = nothing && ((connections.telegram === undefined && telegram.read.error === undefined) || gmailKept.pending || calendarKept.pending);
  const first = nothing && !settling && connections.telegram === false;
  // The merge rules are read when GitHub's pane is first shown with a connection: a screen without one asks the kernel for nothing.
  const [rulesShown, setRulesShown] = useState(false);
  if (selected === "github" && view.row !== undefined && !rulesShown) setRulesShown(true);
  const policies = useRepoPolicies(api, newestConnectorEventId(eventLog), rulesShown);
  const reloadPolicies = policies.reload;

  const [sheet, setSheet] = useState<SheetState | undefined>(undefined);
  const [app, setApp] = useState<AppRun | undefined>(undefined);
  const [appPhase, setAppPhase] = useState<AppSetupPhase | undefined>(undefined);
  const appRuns = useRef(0);
  // Where focus goes when the App dialog closes: the control that opened the choice (the dialog replaces it, so its own return has nothing).
  const opener = useRef<HTMLElement | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<Told | undefined>(undefined);
  const [override, setOverride] = useState<RepoOverride | undefined>(undefined);
  const rowRef = useRef<HTMLButtonElement>(null);
  const disconnecting = useRef(false);
  // A token check is out and unanswered. It outlives the sheet (Cancel does not stop the kernel), so a second sheet
  // cannot send a second token while the first is pending: the older answer could land last and win.
  const checkingToken = useRef(false);
  const refreshingNow = useRef(false);
  // When the reach was last re-read here, and whether the owner has opened an install link since: the window coming back then re-reads it.
  const lastReachRead = useRef(0);
  const installOpened = useRef(false);
  const latestRead = useRef(read);
  latestRead.current = read;

  // Where focus goes once the designed state has changed after a connect or a disconnect: the opener (the Connect
  // GitHub or Disconnect button) is gone by then, and focus must not fall to the page.
  const settleFrom = useRef<View["state"] | undefined>(undefined);
  useEffect(() => {
    const from = settleFrom.current;
    if (from === undefined || from === view.state) return;
    settleFrom.current = undefined;
    const active = document.activeElement;
    if (active === null || active === document.body) rowRef.current?.focus();
  });

  // A confirm is left through Cancel or Escape (the mockup's Esc chip). Dialog's own confirm kind ignores Escape, so
  // this listener (capture phase, ahead of Dialog's) closes it.
  useEffect(() => {
    if (!confirming) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setConfirming(false);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [confirming]);

  // The token went away while the confirm was open (disconnected elsewhere): there is nothing left to confirm.
  useEffect(() => {
    if (confirming && !tokenInUse) setConfirming(false);
  }, [confirming, tokenInUse]);

  const rememberOpener = () => {
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
  };

  /** Opens the Connect sheet: on the choice when nothing is connected, on the token form to replace one. */
  const openSheet = (mode: SheetMode) => {
    if (offline) return;
    if (checkingToken.current) {
      setNotice({ text: TOKEN_PENDING });
      return;
    }
    if (disconnecting.current || app !== undefined) return;
    if (sheet === undefined) rememberOpener();
    setConfirming(false);
    setNotice(undefined);
    if (chosen === undefined) setSelected("github");
    setSheet((open) => open ?? { mode, choice: mode === "connect" });
  };
  // One connection at a time: with an App connected, Connect GitHub waits for a disconnect.
  const connectHandler = () => {
    if (appInUse) return;
    openSheet(tokenInUse ? "replace" : "connect");
  };

  /** Starts a fresh App setup (the choice's "Install GitHub App", "Set up again"). It never runs over another sheet or the confirm. */
  const startApp = () => {
    if (offline) return;
    if (checkingToken.current) {
      setNotice({ text: TOKEN_PENDING });
      return;
    }
    if (disconnecting.current) return;
    if (sheet === undefined && app === undefined) rememberOpener();
    setConfirming(false);
    setNotice(undefined);
    setSheet(undefined);
    appRuns.current += 1;
    // The row's words start with the dialog's first phase; the dialog reports each change after it.
    setAppPhase({ kind: "starting" });
    // A setup started while a token is in use is the switch (also "Set up again" from one): it never touches the token.
    setApp({ key: appRuns.current, overToken: switchable });
  };

  /** "Switch to GitHub App": the setup dialog over the token in use. Not over another App dialog, and never a disconnect. */
  const switchHandler = () => {
    if (!switchable || offline || app !== undefined) return;
    startApp();
  };

  const closeApp = () => {
    setApp(undefined);
    setAppPhase(undefined);
  };

  /** "Paste a token instead": the token form, over nothing. */
  const pasteToken = () => {
    closeApp();
    if (offline) return;
    setSheet({ mode: "connect", choice: false });
  };

  // The last sheet or dialog is gone: focus goes back to what opened it, else the connector's row, unless something took it already.
  // (The App dialog replaces the control that opened it, so it has no return of its own.)
  const overlayOpen = app !== undefined || sheet !== undefined;
  const wasOverlayOpen = useRef(false);
  useEffect(() => {
    if (overlayOpen) {
      wasOverlayOpen.current = true;
      return;
    }
    if (!wasOverlayOpen.current) return;
    wasOverlayOpen.current = false;
    const back = opener.current;
    opener.current = null;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    (back?.isConnected === true ? back : rowRef.current)?.focus();
  }, [overlayOpen]);

  // The connector became an App connection while the dialog was open: the setup is done, and the detail pane says so.
  const appConnected = appInUse && (view.state === "connected" || view.state === "expiring");
  // The dialog's copy follows the token: if it is gone (disconnected elsewhere) the words are the no-token ones again.
  const switching = app !== undefined && app.overToken && view.state !== "none";
  useEffect(() => {
    if (app !== undefined && appConnected) closeApp();
  }, [app, appConnected]);

  const requestDisconnect = () => {
    if (!tokenInUse || offline || app !== undefined) return;
    if (checkingToken.current) {
      setNotice({ text: TOKEN_PENDING });
      return;
    }
    setSheet(undefined);
    setNotice(undefined);
    // GitHub's pane stays the one shown once it is disconnected.
    if (chosen === undefined) setSelected("github");
    setConfirming(true);
  };

  const confirmDisconnect = async () => {
    if (disconnecting.current) return;
    disconnecting.current = true;
    const reply = await disconnectGithub(api);
    disconnecting.current = false;
    setConfirming(false);
    if (reply.kind === "ok") {
      settleFrom.current = view.state;
      refetch();
    } else {
      setNotice(replyFailed(reply, { action: "Disconnect GitHub", request: "POST /connectors/github/disconnect", undone: "nothing was disconnected", check: "Look at the connection here before you press it again." }));
    }
  };

  /** The one re-read of the connector's reach; `quiet` for one that runs on its own (no failure notice). */
  const refreshRepos = async (quiet = false) => {
    if (offline || refreshingNow.current) return;
    refreshingNow.current = true;
    setRefreshing(true);
    if (!quiet) setNotice(undefined);
    const reply = await fetchRepos(api, true);
    refreshingNow.current = false;
    setRefreshing(false);
    lastReachRead.current = Date.now();
    if (reply.kind === "ok") {
      installOpened.current = false;
      setOverride({ repos: reply.body.repos, verifiedAt: reply.body.verified_at, basis: latestRead.current.latest });
      reloadPolicies();
      // D185: a cut on GitHub changes the App's permissions with no status change, so no event says to read them again.
      if (holdsMoreThanNeeded(view.row?.permissions ?? null)) refetch();
    } else if (!quiet) {
      const { report } = replyFailed(reply, { action: "Read the repos again", request: "GET /connectors/github/repos", undone: "nothing was read", check: "" });
      setNotice({ text: "Couldn't read the repos again, so this is the list from before.", report: { ...report, result: "The list is the one from before" } });
    }
  };
  const refreshOnItsOwn = useRef(refreshRepos);
  refreshOnItsOwn.current = refreshRepos;
  // How old the reach is: from GitHub's own read time (`verified_at`, or this screen's last re-read), so a list the kernel
  // read a moment ago is not asked for again, and a failed re-read is not retried on every focus.
  const reachReadAt = useRef<string | null>(null);
  const reachIsFresh = (): boolean => {
    const verified = reachReadAt.current === null ? Number.NaN : Date.parse(reachReadAt.current);
    const newest = Math.max(lastReachRead.current, Number.isNaN(verified) ? 0 : verified);
    return Date.now() - newest < REACH_STALE_MS;
  };
  // A connection whose credential is in use: the only one the kernel re-reads (a revoked App or an expired token is refused).
  const reachable = !offline && (view.state === "connected" || view.state === "expiring");
  const reachPane = selected === "github";

  // Opening GitHub's pane re-reads the reach, so it shows the repos GitHub allows now, not the ones of the last read.
  useEffect(() => {
    if (!reachPane || !reachable || reachIsFresh()) return;
    void refreshOnItsOwn.current(true);
  }, [reachPane, reachable]);

  // The owner comes back from GitHub (the window is in front again): re-read if they opened an install link, or the read is old.
  useEffect(() => {
    if (!reachPane || !reachable) return;
    const onFocus = () => {
      if (!installOpened.current && reachIsFresh()) return;
      void refreshOnItsOwn.current(true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reachPane, reachable]);
  const onInstallOpened = useCallback(() => {
    installOpened.current = true;
  }, []);

  /** An MCP service's Connect, from the pane's button and the palette alike: the pane, then the one connect call. */
  const connectKind = (kind: McpConnectionKind) => {
    if (offline) return;
    setSelected(kind);
    if (kind === "gmail") gmailPlace.go(gmailAccounts.length > 0 || mailAccounts.length === 0 ? undefined : "new");
    // A key with no account named: the pane asks which one first (D226).
    if (kind === "gmail" && gmailSetup?.account_address === null) return;
    if (kind === "gmail" && gmailAccounts.length > 0) {
      // With an account there already, only one that lost its sign-in has something to connect.
      const ended = gmailAccounts.find((account) => mcpStateOf(account) === "expired");
      if (ended !== undefined) mcp.connect(kind, undefined, targetOf(ended));
      return;
    }
    // What to connect with is asked in the pane, unless a sign-in ended or was left.
    if (kind === "google_calendar" && mcpStateOf(calendarRow) !== "expired" && typeof calendarSetup?.account_address !== "string") return;
    mcp.connect(kind);
  };
  // The palette's "Choose who approves a merge": GitHub's pane, with the keyboard at its repos once the pane is drawn.
  const rulesRef = useRef<HTMLHeadingElement>(null);
  const [rulesAsked, setRulesAsked] = useState(0);
  const showRules = () => {
    if (offline) return;
    setSelected("github");
    setRulesAsked((times) => times + 1);
  };
  useEffect(() => {
    if (rulesAsked === 0) return;
    // After the palette has closed and given focus back.
    const timer = window.setTimeout(() => rulesRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [rulesAsked]);

  useIntegrationsCommands(
    registry,
    { offline, hasToken: tokenInUse, appConnected: appInUse },
    {
      connect: connectHandler,
      disconnect: requestDisconnect,
      refreshRepos: () => refreshRepos(),
      switchToApp: switchHandler,
      connectJira: () => connectKind("jira"),
      connectClickup: () => connectKind("clickup"),
      connectSlack: () => connectKind("slack"),
      connectGmail: () => connectKind("gmail"),
      connectYahoo: () => {
        if (offline) return;
        setSelected("gmail");
        yahooSteps.begin();
        gmailPlace.go("yahoo");
      },
      connectCalendar: () => connectKind("google_calendar"),
      mergeRules: showRules,
    },
  );

  const row = view.row;
  // D176: the App a Disconnect left on GitHub. Read from the raw row: `view.row` is undefined once nothing is connected.
  const previousApp = slugOf(githubRow(read.lastOk)?.previous_app_slug);
  // Reconnect is offered only when the kernel can do it (it kept the App's id); otherwise the App is named for deletion only.
  const reconnectable = previousApp !== undefined && githubRow(read.lastOk)?.previous_app_reconnectable === true;
  // The refreshed repos stand until a connectors answer lands that carries them or a newer read of GitHub. One the kernel gave
  // before the refresh can land after it: the kernel dates every list it stores (`verified_at`), so the older list never wins.
  const stored: RepoList = { repos: row?.reachable_repos ?? [], verifiedAt: row?.verified_at ?? null };
  const repos = override !== undefined && (override.basis === read.latest || readLater(override.verifiedAt, stored.verifiedAt)) ? override : stored;
  reachReadAt.current = repos.verifiedAt;
  const roster = agents?.data?.agents;
  const rosterError = roster === undefined && agents?.error !== undefined;
  const unknownNoData = read.lastOk === undefined && (view.phase === "error" || view.phase === "unreachable");

  let githubDetail: ReactNode;
  if (view.phase === "loading" || settling) githubDetail = <UnknownDetail loading />;
  else if (unknownNoData) githubDetail = <UnknownDetail loading={false} onRetry={refetch} />;
  else if (row === undefined) githubDetail = <EmptyDetail api={api} offline={offline} previousApp={previousApp} reconnectable={reconnectable} onConnect={() => openSheet("connect")} />;
  else
    githubDetail = (
      <GithubPane
        api={api}
        view={view}
        row={row}
        repos={repos}
        roster={roster}
        rosterError={rosterError}
        refreshing={refreshing}
        now={now}
        policies={policies.read}
        onPolicy={policies.replace}
        rulesRef={rulesRef}
        onReplace={() => openSheet("replace")}
        onSwitch={switchHandler}
        onSetUpAgain={startApp}
        onDisconnect={requestDisconnect}
        onRefresh={() => void refreshRepos()}
        onInstallOpened={onInstallOpened}
        upgrade={appInUse && needsUpgrade(row) ? <AppUpgrade api={api} offline={offline} onCheck={refetch} /> : undefined}
      />
    );

  const connectingKind = inProgress(mcp.attempt) ? mcp.attempt?.kind : undefined;
  const gmailAdding = connectingKind === "gmail" && mcp.attempt !== undefined && sameTarget(mcp.attempt.target, newTarget(gmailAccounts, mcp));
  const gmailMeta = offline || !hasData ? undefined : gmailRowMeta(mailAccounts, gmailAdding ? "waiting" : gmailUnfinished ? "unfinished" : "none", connectingKind === "gmail" && !gmailAdding, roster, passwordsLeft);
  const appSetup = app === undefined || appConnected ? undefined : appPhase;
  const use: UseCount | undefined = githubUse(roster);
  const githubMeta = appSetup === undefined ? rowMeta(view, connecting, now, use) : switching ? switchRowMeta(appSetup, rowMeta(view, false, now, use)) : appRowMeta(appSetup);
  const mcpMeta = (kind: McpConnectionKind) => mcpRowMeta(mcpRowOf(mcpRows, kind), view, connectingKind === kind, hasData, roster, kind);
  const metas: Readonly<Record<Pane, RowMeta>> = {
    github: settling ? { dot: "idle", text: CHECKING } : githubMeta,
    gmail: gmailMeta ?? mcpMeta("gmail"),
    google_calendar: calendarUnfinished && !offline && connectingKind !== "google_calendar" ? UNFINISHED_SETUP : mcpMeta("google_calendar"),
    slack: mcpMeta("slack"),
    clickup: mcpMeta("clickup"),
    jira: mcpMeta("jira"),
    telegram: telegramRowMeta(telegram.read, offline),
  };
  const lost = `${use === undefined ? "Every level is cleared." : use.users.length === 0 ? "Nobody is using it." : `${peopleText(use.users, use.total)} can't use it any more, and every level is cleared.`} Playbooks that need GitHub wait until you connect it again.`;
  const mcpKind = MCP_KINDS.find((kind) => kind === selected);
  const detail: ReactNode =
    mcpKind === "gmail" ? (
      <GmailPane api={api} rows={mcpRows} place={gmailPlace} former={former} yahoo={yahooSteps} hasData={hasData} phase={view.phase} offline={offline} controller={mcp} roster={roster} rosterError={rosterError} gmailKept={gmailKept} onChanged={refetch} />
    ) : mcpKind === "google_calendar" ? (
      <CalendarPane api={api} rows={mcpRows} hasData={hasData} phase={view.phase} offline={offline} controller={mcp} roster={roster} rosterError={rosterError} gmailKept={calendarKept} onChanged={refetch} />
    ) : mcpKind !== undefined ? (
      <McpConnect
        api={api}
        rows={mcpRows}
        kind={mcpKind}
        row={mcpRowOf(mcpRows, mcpKind)}
        hasData={hasData}
        phase={view.phase}
        offline={offline}
        controller={mcp}
        roster={roster}
        rosterError={rosterError}
        gmailKept={gmailKept}
        onChanged={refetch}
      />
    ) : selected === "telegram" ? (
      <TelegramPane api={api} read={telegram.read} offline={offline} refetch={telegram.refetch} replace={telegram.replace} />
    ) : (
      githubDetail
    );

  return (
    <div className="integrations" data-testid={IDS.screen}>
      <div className="integrations-tbar">
        <span className="integrations-cap" data-testid={IDS.count}>
          {offline ? "" : countText(connections, metas)}
        </span>
      </div>
      {offline && !reach.shellBand ? <KernelBand testId={IDS.band} /> : null}
      {view.phase === "error" && view.problem !== undefined ? (
        <ReadFailure latest={view.problem} step={{ action: "Read the connections", request: "GET /connectors" }}>
          {(why) => (
            <p className="integrations-notice" data-tone="danger" role="alert" data-testid={IDS.readError}>
              {`Couldn't read the connectors: ${why}.`}
            </p>
          )}
        </ReadFailure>
      ) : null}
      {notice === undefined ? null : (
        <FailureLine report={notice.report}>
          <p className="integrations-notice" data-tone="danger" role="alert" data-testid={IDS.notice}>
            {notice.text}
          </p>
        </FailureLine>
      )}
      {first ? (
        <FirstPage onSelect={select} />
      ) : (
        <div className="integrations-split">
          <ListPane connections={connections} metas={metas} selected={selected} onSelect={select} rowRef={rowRef} />
          {detail}
        </div>
      )}
      {sheet === undefined ? null : (
        <ConnectSheet
          api={api}
          mode={sheet.mode}
          choice={sheet.choice}
          offline={offline}
          onChooseApp={startApp}
          previousApp={reconnectable ? previousApp : undefined}
          expired={view.state === "expired"}
          onClose={() => setSheet(undefined)}
          onConnected={() => {
            settleFrom.current = view.state;
            setOverride(undefined);
            refetch();
          }}
          onBusyChange={setConnecting}
          inFlight={checkingToken}
          onSettled={() => setNotice((current) => (current?.text === TOKEN_PENDING ? undefined : current))}
        />
      )}
      {app === undefined ? null : (
        <AppSetupSheet
          key={app.key}
          api={api}
          events={eventLog}
          connector={githubRow(read.lastOk)}
          onClose={closeApp}
          onSetUpAgain={startApp}
          onPasteToken={pasteToken}
          onPhaseChange={setAppPhase}
          overToken={switching}
        />
      )}
      {confirming && appInUse ? (
        <Dialog
          kind="confirm"
          wide
          title="Disconnect GitHub?"
          description={lost}
          action={{ label: "Disconnect", onAction: () => void confirmDisconnect() }}
          cancelLabel="Cancel"
          onCancel={() => setConfirming(false)}
        >
          <p className="integrations-flush" data-testid={IDS.appConfirm}>
            {`This removes the App's key from this ${WORDS.computer}. ${slugOf(row?.app_slug) ?? "The App"} stays on GitHub, and Connect can use it again later. To remove it from GitHub too:`}
          </p>
          <ul className="integrations-steps">
            <li>
              <b>Uninstall</b> it there, to end its access to your repos.
            </li>
            <li>
              <b>Delete</b> it there, to remove the App itself.
            </li>
          </ul>
          <div className="integrations-links">
            <ExternalLink api={api} url={INSTALLATIONS_URL} testId={IDS.appConfirmInstalled}>
              Open Installed GitHub Apps
            </ExternalLink>
            <AppsPageLink api={api} slug={slugOf(row?.app_slug)} testId={IDS.appConfirmApps} />
          </div>
        </Dialog>
      ) : null}
      {confirming && !appInUse ? (
        <Dialog
          kind="confirm"
          wide
          title="Disconnect GitHub?"
          description={lost}
          action={{ label: "Disconnect", onAction: () => void confirmDisconnect() }}
          cancelLabel="Cancel"
          onCancel={() => setConfirming(false)}
        >
          <p className="integrations-flush">This removes the token from this {WORDS.computer}. The token stays on GitHub until you delete it there.</p>
        </Dialog>
      ) : null}
    </div>
  );
}
