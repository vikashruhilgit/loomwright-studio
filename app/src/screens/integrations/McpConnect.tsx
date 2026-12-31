// Gmail, Slack, ClickUp and Jira: one pane for one kind (`docs/design/mockups/integrations-redesign.html`, D205): not connected
// (what it gives, what to know, Connect), connecting (the wait, with the window's close time, and Cancel), connected (who can
// use it, what they would see, and the tick boxes of `./ticks.tsx`), signed out (the ticks kept and locked, with Reconnect),
// refused (each ending with its own copy), and Disconnect behind a confirm. Names, addresses and the Keychain item are under
// Details; the tools no capability names are under Other tools, and no box gives them.
//
// The flow is the GitHub App setup's (`AppSetupSheet.tsx`): one `POST /connectors/mcp/:kind/connect` guarded by a run
// object, the returned `authorize_url` opened through the open-external channel (the window never navigates, and a `false`
// answer is a refusal, never a silent no-op), a cancel that sends one `POST …/connect/cancel`, and a cancel on unmount so
// the kernel's one window is never left open. The app learns of success only from a `connector_status` event followed by a
// `GET /connectors` re-read that shows the row `connected`; nothing here marks a connection locally. The kernel's window is
// single (`connect_in_progress`), so one `useMcpConnect` lives in the screen and survives switching between the panes.
//
// Gmail (D212) differs in three places: its first connect is the numbered steps of `./GmailSetup.tsx` (and a setup not finished is shown there, D226), its pane names the
// mailbox, and a sign-in as another mailbox stops and asks, because the ticks were given for the first one. It can also hold
// several accounts (D226): `./GmailAccounts.tsx` decides which one is shown and mounts the parts here for it, each with a
// controller of its own (`scopedTo`), so an attempt for one account is never shown on another's page.
//
// Google Calendar (D265, `./CalendarPane.tsx`) has a key and a named account like Gmail, one account, and one tick that reads.
//
// Every string from the kernel or the vendor (the workspace address, tool names, a refusal's code and `message`) is untrusted
// data: a React text child, never markup.
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { ConnectionKind, EventFrame, McpCapability, McpConnectBody, McpConnection, McpConnectionKind, McpTarget, RosterEntry, StudioBridge, TruncatedEventFrame } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { capabilityState } from "../team/Connectors";
import { orderRoster } from "../team/model";
import { cancelMcp, connectMcp, disconnectMcp, openExternalUrl } from "./actions";
import { CalendarRefused, CalendarStart, CalendarWait, answeredInSteps } from "./CalendarSetup";
import { type GmailKept, GmailOtherAccount, type GmailSetup, GmailStart, GmailSteps, GmailUnfinished, NO_SETUP, Stay, useGmailRemoval } from "./GmailSetup";
import { MAX_TIMER_MS, closesAtText, msUntil } from "./app-setup";
import {
  INTEGRATIONS_TEST_IDS as IDS,
  MCP_VENDORS,
  type McpRefusal,
  type McpRefusalView,
  type Phase,
  isGoogle,
  mcpAccountsOf,
  mcpKeychainItem,
  mcpRefusalCopy,
  mcpRefusalOfEvent,
  mcpRefusalOfReply,
  mcpRowOf,
  mcpStateOf,
  mcpUse,
  peopleText,
} from "./model";
import { CheckGlyph, ChevronGlyph, ConnectFacts, ExternalGlyph, ExternalLink, EyeGlyph, PlusGlyph, ServiceTile, WarnGlyph, YahooLimits } from "./parts";
import { SaveFailed, SavedToast } from "./saves";
import { BackToAccounts } from "./YahooSetup";
import { TickBoxes, type Ticks, useTicks } from "./ticks";
import "./integrations.css";
import { Bar, Loading } from "../../components/Loader/Loader";
import { WORDS } from "../../platform/words";
import { FailureLine } from "../../components/Failure/Failure";
import type { Told } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

// ---- The connect, kept by the screen ----------------------------------------------------------------

/** Where an attempt is: the connect call is out, the vendor's page is open and waited on, or it ended refused. */
export type McpPhase =
  | { readonly kind: "starting" }
  | { readonly kind: "waiting"; readonly expiresAt: string | undefined }
  | ({ readonly kind: "refused" } & McpRefusalView);

export interface McpAttempt {
  readonly kind: McpConnectionKind;
  /** The account it is for, when the service has several (D226). */
  readonly target: McpTarget;
  /** The accounts that worked when it began: one more is the one it connected. */
  readonly before: readonly (number | undefined)[];
  readonly phase: McpPhase;
  /** The tick this connect is for (D220): the connection stays as it is unless the service allows more. */
  readonly more?: MoreAccess;
}

/** A tick the service must allow first: the permission asked for, and who the owner ticked. No `agent`: the ticks are there already, and only the sign-in is needed (D251). */
export interface MoreAccess {
  readonly permission: string;
  readonly agent?: string;
}

/** The kind's own, or only, account. */
export const ONLY: McpTarget = Object.freeze({});

export const sameTarget = (a: McpTarget, b: McpTarget): boolean => a.connection === b.connection && a.another === b.another;

/** The connection a request for `target` is about; none for an account still to be added. */
function targetRow(rows: readonly McpConnection[], kind: McpConnectionKind, target: McpTarget): McpConnection | undefined {
  if (target.another === true) return undefined;
  return target.connection === undefined ? mcpRowOf(rows, kind) : rows.find((row) => row.kind === kind && row.id === target.connection);
}

export interface McpController {
  /** The attempt in progress or just ended; `undefined` when there is none. */
  readonly attempt: McpAttempt | undefined;
  /** An attempt for another account of the same service is in progress (`scopedTo`). */
  readonly elsewhere?: boolean;
  /**
   * Press Connect for `kind`: one connect call, then the vendor's page. Does nothing while an attempt runs or the kind is
   * connected. `client` is the owner's own, just typed (D212), and the account it is for (D226); it is passed on and never kept here.
   */
  readonly connect: (kind: McpConnectionKind, client?: McpConnectBody, target?: McpTarget) => void;
  /** Ask the service to allow more of a connected kind: the same sign-in, for the tick the owner just made. */
  readonly askMore: (kind: McpConnectionKind, more: MoreAccess, target?: McpTarget) => void;
  /** The service allowed it: the tick is saved by the pane, which then calls `taken`. */
  readonly allowed: { readonly kind: McpConnectionKind; readonly more: MoreAccess; readonly target: McpTarget } | undefined;
  readonly taken: () => void;
  /** Cancel the attempt: one `…/connect/cancel` call once a window is open. */
  readonly cancel: () => void;
  /** "Open <vendor> again": the same `authorize_url`, with no second connect call. */
  readonly reopen: () => void;
  /** Leave a refused attempt. */
  readonly dismiss: () => void;
}

/** One press of Connect. The object, not shared refs, so a late answer of an older run can never touch a newer one. */
interface Run {
  readonly kind: McpConnectionKind;
  readonly target: McpTarget;
  readonly before: McpAttempt["before"];
  /** The connect call was answered ok: the kernel has a window open until it is cancelled or closes. */
  opened: boolean;
  cancelWanted: boolean;
  cancelSent: boolean;
  /** The screen went away: a window opened by the late answer is cancelled. */
  abandoned: boolean;
  url: string | undefined;
}

const NOT_OPENED: McpRefusalView = { refusal: { kind: "not_opened" }, message: undefined };

function newestId(events: readonly { readonly id: number }[]): number {
  const last = events[events.length - 1];
  return last === undefined ? 0 : last.id;
}

export const inProgress = (attempt: McpAttempt | undefined): boolean => attempt !== undefined && (attempt.phase.kind === "starting" || attempt.phase.kind === "waiting");

export function useMcpConnect(api: StudioBridge, events: readonly (EventFrame | TruncatedEventFrame)[], rows: readonly McpConnection[]): McpController {
  const [attempt, setAttemptState] = useState<McpAttempt | undefined>(undefined);
  const attemptRef = useRef<McpAttempt | undefined>(undefined);
  const runRef = useRef<Run | undefined>(undefined);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const eventsRef = useRef(events);
  eventsRef.current = events;
  // Events at or before this id were there before the attempt began.
  const seen = useRef(newestId(events));

  const put = useCallback((next: McpAttempt | undefined) => {
    attemptRef.current = next;
    setAttemptState(next);
  }, []);

  const sendCancel = useCallback(
    async (run: Run) => {
      if (run.cancelSent) return;
      run.cancelSent = true;
      await cancelMcp(api, run.kind);
    },
    [api],
  );

  /** Ends the run in the refused view, unless it was cancelled or is no longer the current one. */
  const refuse = useCallback(
    (run: Run, view: McpRefusalView) => {
      if (runRef.current !== run || run.cancelWanted) return;
      const more = attemptRef.current?.more;
      put({ kind: run.kind, target: run.target, before: run.before, phase: { kind: "refused", ...view }, ...(more === undefined ? {} : { more }) });
    },
    [put],
  );

  const [allowed, setAllowed] = useState<McpController["allowed"]>(undefined);
  const taken = useCallback(() => setAllowed(undefined), []);
  /** What a connected kind was last asked for: "Try again", or the key typed again, asks for the same. */
  const asked = useRef<McpController["allowed"]>(undefined);

  const start = useCallback(
    (kind: McpConnectionKind, client?: McpConnectBody, target: McpTarget = ONLY) => {
      if (inProgress(attemptRef.current)) return;
      const connected = mcpStateOf(targetRow(rowsRef.current, kind, target)) === "connected";
      const more = !connected || asked.current?.kind !== kind || !sameTarget(asked.current.target, target) ? undefined : asked.current.more;
      if (connected && more === undefined) return;
      const before = rowsRef.current.filter((row) => row.kind === kind && mcpStateOf(row) === "connected").map((row) => row.id);
      const setAttempt = (next: McpAttempt | undefined) => put(next === undefined || more === undefined ? next : { ...next, more });
      const named = { ...client, ...target, ...(more === undefined ? {} : { permissions: [more.permission] }) };
      const body = Object.keys(named).length === 0 ? undefined : named;
      const run: Run = { kind, target, before, opened: false, cancelWanted: false, cancelSent: false, abandoned: false, url: undefined };
      runRef.current = run;
      seen.current = newestId(eventsRef.current);
      setAttempt({ kind, target, before, phase: { kind: "starting" } });
      void (async () => {
        const reply = await connectMcp(api, kind, body);
        if (reply.kind === "ok") run.opened = true;
        // Cancelled (or the screen went away) while the call was out: the window that just opened is closed again, and nothing is opened.
        if (run.cancelWanted || run.abandoned) {
          if (run.opened) void sendCancel(run);
          return;
        }
        if (reply.kind !== "ok") {
          const view = mcpRefusalOfReply(kind, reply, client?.client_id !== undefined);
          // The kernel may have opened a window nobody can use: left open, it would refuse the next try.
          if (view.refusal.kind === "unanswered" && view.refusal.failure.report.happened === "unknown") void sendCancel(run);
          refuse(run, view);
          return;
        }
        const url: unknown = reply.body.authorize_url;
        if (typeof url !== "string" || url === "") {
          void sendCancel(run);
          refuse(run, NOT_OPENED);
          return;
        }
        run.url = url;
        const expiresAt: unknown = reply.body.expires_at;
        setAttempt({ kind, target, before, phase: { kind: "waiting", expiresAt: typeof expiresAt === "string" ? expiresAt : undefined } });
        const shown = await openExternalUrl(api, url);
        if (!shown) {
          // The channel refused the address (or could not open it): never a silent no-op, and the window is not left open.
          void sendCancel(run);
          refuse(run, NOT_OPENED);
        }
      })();
    },
    [api, refuse, sendCancel, put],
  );
  const connect = start;
  const askMore = useCallback(
    (kind: McpConnectionKind, more: MoreAccess, target: McpTarget = ONLY) => {
      if (inProgress(attemptRef.current)) return;
      asked.current = { kind, more, target };
      start(kind, undefined, target);
    },
    [start],
  );

  const cancel = useCallback(() => {
    const run = runRef.current;
    if (run === undefined || !inProgress(attemptRef.current)) return;
    run.cancelWanted = true;
    put(undefined);
    // Before the connect call is answered there is nothing to cancel yet: the answer's handler cancels the window it opened.
    if (run.opened) void sendCancel(run);
  }, [sendCancel, put]);

  const reopen = useCallback(() => {
    const run = runRef.current;
    if (run === undefined || run.url === undefined || attemptRef.current?.phase.kind !== "waiting") return;
    void openExternalUrl(api, run.url).then((shown) => {
      if (shown) return;
      void sendCancel(run);
      refuse(run, NOT_OPENED);
    });
  }, [api, refuse, sendCancel]);

  const dismiss = useCallback(() => {
    if (attemptRef.current?.phase.kind === "refused") put(undefined);
  }, [put]);

  // The feed: events newer than the attempt. A refusal of this kind ends a window that is waiting. Success is not read from
  // an event: it is the connectors read that follows one, below.
  useEffect(() => {
    if (newestId(events) < seen.current) seen.current = 0;
    for (const event of events) {
      if (event.id <= seen.current) continue;
      seen.current = event.id;
      const current = attemptRef.current;
      const run = runRef.current;
      if (event.kind !== "connector_status" || run === undefined || current === undefined || current.phase.kind !== "waiting") continue;
      const view = "payload" in event ? mcpRefusalOfEvent(event.payload, current.kind) : undefined;
      if (view !== undefined) refuse(run, view);
    }
  }, [events, refuse]);

  // The row now reads connected: the connect is over, and the pane shows the connection.
  const waitingKind = attempt?.phase.kind === "waiting" ? attempt.kind : undefined;
  // A connect for one more permission is over once the row no longer lists it as something to ask for.
  const waitingMore = attempt?.more;
  const waitingTarget = attempt?.target;
  const added = (row: McpConnection) => row.kind === waitingKind && mcpStateOf(row) === "connected" && attempt?.before.includes(row.id) !== true;
  const waitingRow = waitingKind === undefined || waitingTarget === undefined ? undefined : waitingTarget.connection === undefined && waitingMore === undefined ? rows.find(added) : targetRow(rows, waitingKind, waitingTarget);
  const waitingConnected = mcpStateOf(waitingRow) === "connected" && (waitingMore === undefined || !(waitingRow?.can_ask ?? []).some((p) => p.id === waitingMore.permission));
  useEffect(() => {
    if (!waitingConnected || waitingKind === undefined || waitingTarget === undefined) return;
    if (waitingMore?.agent !== undefined) setAllowed({ kind: waitingKind, more: waitingMore, target: waitingTarget });
    asked.current = undefined;
    put(undefined);
  }, [waitingConnected, waitingKind, waitingMore, waitingTarget, put]);

  // The window's clock: once `expires_at` passes, the connect has timed out.
  const expiresAt = attempt?.phase.kind === "waiting" ? attempt.phase.expiresAt : undefined;
  useEffect(() => {
    if (waitingKind === undefined || expiresAt === undefined) return;
    const left = msUntil(expiresAt, Date.now());
    if (left === undefined || left > MAX_TIMER_MS) return;
    const timer = window.setTimeout(() => {
      const run = runRef.current;
      if (run !== undefined) refuse(run, { refusal: { kind: "window_expired" }, message: undefined });
    }, Math.max(0, left));
    return () => window.clearTimeout(timer);
  }, [waitingKind, expiresAt, refuse]);

  // A window left open when the screen goes away without finishing is cancelled (a late answer is, by `abandoned`).
  useEffect(
    () => () => {
      const run = runRef.current;
      if (run === undefined) return;
      run.abandoned = true;
      if (run.opened && inProgress(attemptRef.current)) void sendCancel(run);
    },
    [sendCancel],
  );

  return { attempt, connect, askMore, allowed, taken, cancel, reopen, dismiss };
}

/** `controller` for one account: its attempts are the only ones it shows, starts and ends. */
export function scopedTo(controller: McpController, target: McpTarget): McpController {
  const { attempt, allowed } = controller;
  const mine = attempt === undefined || attempt.kind !== "gmail" || sameTarget(attempt.target, target);
  const nothing = () => {};
  return {
    ...controller,
    attempt: mine ? attempt : undefined,
    elsewhere: !mine && inProgress(attempt),
    allowed: allowed !== undefined && sameTarget(allowed.target, target) ? allowed : undefined,
    connect: (kind, client) => controller.connect(kind, client, target),
    askMore: (kind, more) => controller.askMore(kind, more, target),
    ...(mine ? {} : { cancel: nothing, dismiss: nothing, reopen: nothing }),
  };
}

// ---- A confirm is left through Cancel or Escape ----------------------------------------------------------

/**
 * `Dialog`'s confirm kind ignores Escape, but the mockup's confirms carry an Esc chip: this listener (capture phase, ahead of
 * the dialog's) calls `onEscape` while `active`.
 */
export function useEscape(active: boolean, onEscape: () => void): void {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      latest.current();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [active]);
}

// ---- Who can use it ------------------------------------------------------------------------------------------

/** The agents whose ticks give them a reading group: all of every one they have, or part. "They see what you see" is said of these. */
function readersOf(crew: readonly RosterEntry[], capabilities: readonly McpCapability[], ticks: Ticks): { readonly all: RosterEntry[]; readonly some: RosterEntry[] } {
  const reading = capabilities.filter((capability) => !capability.changes);
  const has = (agent: RosterEntry, status: "granted" | "partly") => {
    const held = ticks.heldBy(agent);
    return held !== undefined && reading.some((capability) => capabilityState(capability, held).status === status);
  };
  const all = crew.filter((agent) => has(agent, "granted"));
  return { all, some: crew.filter((agent) => !all.includes(agent) && has(agent, "partly")) };
}

interface ConnectedProps {
  readonly api: StudioBridge;
  readonly kind: ConnectionKind;
  readonly row: McpConnection;
  readonly expired: boolean;
  readonly offline: boolean;
  /** Another service's sign-in is open: the kernel has one window. */
  readonly busy: boolean;
  readonly controller: McpController;
  readonly roster: readonly RosterEntry[] | undefined;
  readonly rosterError: boolean;
  /** One of several accounts (D226): its address is said with its ticks, and Disconnect is beside them. */
  readonly several?: { readonly onDisconnect: () => void } | undefined;
}

/** The connected pane under its head: who can use it, what they would see, the boxes, then the folded names. */
export function Connected({ api, kind, row, expired, offline, busy, controller, roster, rosterError, several }: ConnectedProps) {
  const { name, sees } = MCP_VENDORS[kind];
  const gmail = kind === "gmail";
  // D320: a mailbox at Yahoo, with the same ticks. No sign-in of it is ever made again on a page of Yahoo's.
  const yahoo = kind === "yahoo";
  const email = gmail || yahoo;
  const calendar = kind === "google_calendar";
  const ticks = useTicks(api, kind, row);
  const where = several === undefined ? undefined : (row.account_address ?? undefined);
  const { failure, saved } = ticks;
  const crew = roster === undefined ? undefined : orderRoster(roster);
  const capabilities = row.capabilities ?? undefined;
  // The sentence follows the boxes: a tick just saved counts before the roster is read again.
  const use = crew === undefined ? undefined : mcpUse(crew, kind, row, ticks.heldBy);
  const locked = offline || expired;
  const askable = row.can_ask ?? [];
  const sends = gmail && row.granted_tools.includes("email_send");
  const again = askable.find((p) => p.again !== undefined);
  // Sending was allowed once: a card may wait for a yes, and a tick is kept.
  const sent = sends || again !== undefined;
  const waits = again !== undefined && crew?.some((agent) => again.again?.some((tool) => ticks.heldBy(agent)?.includes(tool) === true) === true) === true;
  const [asking, setAsking] = useState<MoreAccess | undefined>(undefined);
  useEscape(asking !== undefined, () => setAsking(undefined));
  // The service allowed what a tick needed: that tick is set now, as the owner asked.
  const { allowed, taken } = controller;
  const allowedFor = allowed?.kind === kind ? crew?.find((agent) => agent.id === allowed.more.agent) : undefined;
  const allowedCapability = allowed?.kind === kind ? capabilities?.find((c) => c.id === allowed.more.permission) : undefined;
  const { toggle } = ticks;
  useEffect(() => {
    if (allowedFor === undefined || allowedCapability === undefined || offline) return;
    taken();
    toggle(allowedFor, allowedCapability, true);
  }, [allowedFor, allowedCapability, offline, taken, toggle]);

  let mark: { readonly tone: "ok" | "waiting" | "danger" | "none"; readonly title: string; readonly text: string };
  if (offline) mark = { tone: "none", title: `Studio can't check ${name} right now`, text: "These are the last ticks Studio read. You can change them once the kernel answers." };
  else if (use === undefined || crew === undefined) mark = expired ? { tone: "danger", title: "Not working until you reconnect", text: "" } : { tone: "ok", title: "Connected", text: rosterError ? "Couldn't read the team, so the ticks can't be shown." : "Reading the team…" };
  else if (expired) mark = { tone: "danger", title: "Not working until you reconnect", text: use.users.length === 0 ? "" : `${peopleText(use.users, use.total)} can't use ${name} until then. The ticks below are kept and work again as soon as you reconnect.${gmail && sent ? " Emails waiting for your approval stay unsent." : ""}` };
  else if (use.users.length > 0) mark = { tone: "ok", title: `Connected. ${peopleText(use.users, use.total)} can use it`, text: "A change is saved straight away and counts from the next time they start work." };
  else if (use.unsure) mark = { tone: "ok", title: "Connected", text: "Some of the ticks couldn't be read." };
  else mark = { tone: "waiting", title: "Connected, but nobody can use it yet", text: waits ? "The Send email tick below waits for one more sign-in." : "Tick what each of them may do. Nothing is ticked until you tick it." };

  if (calendar && !offline && use !== undefined && crew !== undefined) {
    const who = peopleText(use.users, use.total);
    if (expired) mark = { tone: "danger", title: "Not working until you sign in again", text: use.users.length === 0 ? "" : `${who} can't read the calendar until then.` };
    else if (use.users.length > 0) mark = { ...mark, title: `Connected. ${who} can read it` };
    else if (!use.unsure) mark = { tone: "waiting", title: "Connected, but nobody can read it yet", text: "Tick who may read it." };
  }
  if (where !== undefined && !offline && use !== undefined && crew !== undefined) {
    if (expired) mark = { ...mark, text: use.users.length === 0 ? "Nobody could use this account." : `${peopleText(use.users, use.total)} can't use this account until then.` };
    else mark = { ...mark, text: `${use.users.length > 0 ? "Saved straight away. Counts from the next time they start work." : use.unsure ? "Some of the ticks couldn't be read." : waits ? "The Send email tick below waits for one more sign-in." : "Tick what each of them may do here."} These ticks are for ${where} only.` };
  }
  const titled = where === undefined || offline || use === undefined;

  const readers = crew === undefined || capabilities === undefined ? undefined : readersOf(crew, capabilities, ticks);
  const partly =
    crew === undefined || capabilities === undefined
      ? []
      : capabilities.flatMap((capability) =>
          crew.flatMap((agent) => {
            const held = ticks.heldBy(agent);
            return held !== undefined && capabilityState(capability, held).status === "partly" ? [{ agent, capability, held: capability.tools.filter((tool) => held.includes(tool)) }] : [];
          }),
        );
  const other = row.other_tools ?? [];

  return (
    <>
      <div className="integrations-say" data-testid={IDS.mcpSay} data-tone={mark.tone} data-several={several !== undefined}>
        <div>
          {titled ? (
            <h3>
              {mark.tone === "ok" ? <CheckGlyph /> : <WarnGlyph />}
              {mark.title}
            </h3>
          ) : null}
          {mark.text === "" ? null : <p>{mark.text}</p>}
        </div>
        {several === undefined ? null : (
          <Button size="row" variant="secondary" onClick={several.onDisconnect} disabled={offline} title={offline ? "Needs the kernel" : undefined} aria-label={`Disconnect ${where ?? name}`} data-testid={IDS.mcpDisconnect}>
            Disconnect
          </Button>
        )}
      </div>
      {expired || readers === undefined ? null : (
        <div className="integrations-inband" data-tone="neutral" data-testid={IDS.mcpSees}>
          <EyeGlyph />
          <span>
            {calendar ? (
              <CalendarReaders readers={[...readers.all, ...readers.some]} total={crew?.length ?? 0} />
            ) : email ? (
              <MailboxReaders readers={[...readers.all, ...readers.some]} total={crew?.length ?? 0} />
            ) : readers.all.length === 0 && readers.some.length === 0 ? (
              `${name} treats whoever you tick as you. The boxes that read or search show them everything your account can see, ${sees}.`
            ) : (
              <>
                {readers.all.length === 0 ? null : (
                  <>
                    <b>{`${peopleText(readers.all, crew?.length ?? 0)} can see everything your ${name} account can see,`}</b>
                    {` ${sees}. `}
                  </>
                )}
                {readers.some.length === 0 ? null : `${peopleText(readers.some, crew?.length ?? 0)} can see some of ${readers.all.length === 0 ? `what your ${name} account can see, ${sees}` : "it"}. `}
                {`${name} treats them as you.`}
              </>
            )}
          </span>
        </div>
      )}
      {again === undefined || expired ? null : (
        <div className="integrations-inband" data-tone="attention" data-testid={IDS.gmailSignInAgain}>
          <WarnGlyph />
          <div>
            <p>
              <b>Sending needs one more sign-in.</b> {`Press Continue to Google, choose ${row.account_address ?? "the same mailbox"} and allow Studio to “Manage drafts and send emails”.`}
            </p>
            <p>Don&apos;t disconnect. Your ticks and the emails waiting for your yes stay, and nothing is sent until you have signed in.</p>
            <Button size="row" variant="primary" disabled={locked || busy} title={busy ? "Another connect is open. Finish or cancel it first." : undefined} onClick={() => (yahoo ? undefined : controller.askMore(kind, { permission: again.id }))}>
              Continue to Google
            </Button>
            <GoogleWarning />
          </div>
        </div>
      )}
      {failure === undefined ? null : (
        <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.mcpTickFailed}>
          <WarnGlyph />
          <FailureLine report={failure.report}>
            <SaveFailed failure={failure} choice={`${failure.agent.display_name}'s “${failure.what.capability.label}”`} />
          </FailureLine>
          <Button size="row" variant="secondary" disabled={locked} onClick={() => ticks.toggle(failure.agent, failure.what.capability, failure.what.on)} data-testid={IDS.mcpTickRetry}>
            Try again
          </Button>
        </div>
      )}
      {crew === undefined ? null : capabilities === undefined ? (
        <p className="integrations-flush" data-testid={IDS.mcpPlainUnavailable}>
          {`The plain list of what ${name} can do is unavailable, so there are no boxes to tick here. `}
          <a className="integrations-link" href="#/team">
            Set it by tool name in Team
          </a>
        </p>
      ) : (
        <TickBoxes kind={kind} crew={crew} capabilities={capabilities} ticks={ticks} where={where} locked={locked} askable={askable} onAsk={(agent, permission) => setAsking({ permission, agent: agent.id })} />
      )}
      {(email || calendar) && !expired && readers !== undefined ? <OpenAccessNote calendar={calendar} readers={[...readers.all, ...readers.some]} total={crew?.length ?? 0} /> : null}
      {partly.length === 0 ? null : (
        <p className="integrations-cap integrations-flush" data-testid={IDS.mcpPartly}>
          {`${partly.map(({ agent, capability }) => `${agent.display_name} has only part of “${capability.label}”.`).join(" ")} Click the box once to give all of it, twice to take it away. Details lists the parts.`}
        </p>
      )}
      {yahoo ? <YahooLimits /> : null}
      <div>
        {other.length === 0 ? null : (
          <details className="integrations-more-fold" data-testid={IDS.mcpOther}>
            <summary>
              <ChevronGlyph />
              {`Other tools (${other.length})`}
            </summary>
            <div className="integrations-names">
              <p>{`${name} also offers these. Studio has no plain description for them yet, so no box above gives them to anyone.`}</p>
              <ul className="integrations-mono">
                {other.map((tool) => (
                  <li key={tool}>{tool}</li>
                ))}
              </ul>
            </div>
          </details>
        )}
        <details className="integrations-more-fold" data-testid={IDS.mcpDetails}>
          <summary>
            <ChevronGlyph />
            Details
          </summary>
          {yahoo ? <YahooDetails address={row.account_address ?? "Unknown"} /> : <dl className="integrations-kv">
            <dt>{where !== undefined || calendar ? "Account" : gmail ? "Mailbox" : "Signed in as"}</dt>
            <dd>{calendar ? `${row.account_address ?? "Unknown"}. Google confirmed it when you signed in.` : where !== undefined ? `${where}. Google confirmed it when you signed in.` : gmail ? (row.account_address ?? "unknown") : `You, through ${name}'s own sign-in page`}</dd>
            {where === undefined ? null : (
              <>
                <dt>Key</dt>
                <dd>Its own. No other account uses it.</dd>
              </>
            )}
            <dt>Sign-in</dt>
            <dd>
              {expired ? "Ended. " : "Renews by itself. "}Kept in this {WORDS.computer}&apos;s {WORDS.keyStore}
              {/* An account added later has a name of its own there, which the kernel does not tell. */}
              {row.first === false ? null : (
                <>
                  {" "}
                  as <span className="integrations-mono">{mcpKeychainItem(kind)}</span>
                </>
              )}{" "}
              and never shown.
            </dd>
            {gmail ? (
              <>
                <dt>Google allows Studio to</dt>
                <dd>{sends ? "Read email, manage drafts and send email" : again !== undefined ? "Read email and manage drafts. Sending waits for one more sign-in" : "Read email and manage drafts"}</dd>
                <dt>Studio never</dt>
                <dd>{`Sends ${sent ? "an email without your yes to that email" : "email"}, deletes or forwards email, or changes filters and settings`}</dd>
              </>
            ) : null}
            {calendar ? (
              <>
                <dt>Reads</dt>
                <dd>Your main calendar. Not your other calendars, birthdays or working locations.</dd>
                <dt>Studio never</dt>
                <dd>Adds, changes or answers an event</dd>
              </>
            ) : null}
            <dt>Address</dt>
            <dd>
              <span className="integrations-mono" data-testid={IDS.mcpWorkspace}>
                {row.server_url ?? "unknown"}
              </span>
            </dd>
            <dt>Kind of connection</dt>
            <dd>{`MCP, ${row.granted_tools.length} ${row.granted_tools.length === 1 ? "tool" : "tools"}`}</dd>
          </dl>}
          <div className="integrations-names">
            {(capabilities ?? []).map((capability) => (
              <div key={capability.id}>
                <b>{capability.label}</b>
                <p className="integrations-mono">{capability.tools.join(", ")}</p>
                {partly
                  .filter((part) => part.capability === capability)
                  .map((part) => (
                    <p key={part.agent.id}>
                      {`${part.agent.display_name} has: `}
                      <span className="integrations-mono">{part.held.join(", ")}</span>
                    </p>
                  ))}
              </div>
            ))}
            {capabilities === undefined ? <p className="integrations-mono">{row.granted_tools.join(", ")}</p> : null}
          </div>
        </details>
      </div>
      <SavedToast
        saved={saved}
        words={saved === undefined ? "" : saved.what.on && saved.what.capability.id === "send" && email ? `${saved.agent.display_name} can ask to send${where === undefined ? "" : ` from ${where}`} the next time it starts work. Every email still asks you first.` : saved.what.on ? `${saved.agent.display_name} gets “${saved.what.capability.label}”${where === undefined ? "" : ` in ${where}`} the next time it starts work.` : `${saved.agent.display_name} no longer has “${saved.what.capability.label}”${where === undefined ? "" : ` in ${where}`}.`}
      />
      {asking === undefined ? null : (
        <Dialog
          kind="decision"
          wide
          title="Let Google send for Studio?"
          description={where !== undefined && again === undefined ? `So far Google lets Studio read and draft in ${where}, not send. To tick this box, allow sending on Google's page, as ${where}.` : again === undefined ? "So far Google lets Studio read email and write drafts, not send. To tick this box, allow sending on Google's page." : "Studio now needs another permission from Google to send. To tick this box, sign in once more. Nothing is disconnected."}
          action={{
            label: "Continue to Google",
            onAction: () => {
              setAsking(undefined);
              if (!yahoo) controller.askMore(kind, asking);
            },
          }}
          cancelLabel="Cancel"
          onCancel={() => setAsking(undefined)}
        >
          <p className="integrations-flush" data-testid={IDS.gmailAskSend}>
            After that, every email still waits for you, with its recipients, subject and full text.
          </p>
        </Dialog>
      )}
    </>
  );
}

/** A Yahoo account's facts (D320). */
function YahooDetails({ address }: { readonly address: string }) {
  return (
    <dl className="integrations-kv">
      <dt>Account</dt>
      <dd>{`${address}. Yahoo accepted it with this password.`}</dd>
      <dt>App password</dt>
      <dd>In this {WORDS.computer}&apos;s {WORDS.keyStore}. It stays valid until you delete it at Yahoo, even if you change your Yahoo password.</dd>
      <dt>Studio never</dt>
      <dd>Sends an email without your yes to that email, deletes or forwards your email, or changes filters and settings. It removes only a draft it wrote itself, once it has saved a newer version or sent it.</dd>
      <dt>Yahoo&apos;s servers</dt>
      <dd>
        <span className="integrations-mono">imap.mail.yahoo.com, smtp.mail.yahoo.com</span>
      </dd>
    </dl>
  );
}

/** Who reads the mailbox (D212): the owner's own words for it, since "what your account can see" undersells a mailbox. */
function MailboxReaders({ readers, total }: { readonly readers: readonly RosterEntry[]; readonly total: number }) {
  if (readers.length === 0) return <>The first box shows a member everything in this mailbox, including password resets and private mail.</>;
  return (
    <>
      <b>{`${peopleText(readers, total)} can read everything in this mailbox,`}</b> including password resets and private mail. What an email says is treated as information, never as an instruction.
    </>
  );
}

/** Who reads the calendar (D265), and that a tick is for all of it. */
function CalendarReaders({ readers, total }: { readonly readers: readonly RosterEntry[]; readonly total: number }) {
  return (
    <>
      {readers.length === 0 ? "A tick shows an agent every event in your main calendar," : <b>{`${peopleText(readers, total)} can read every event in your main calendar,`}</b>} with its guests and notes. What an event says is treated as information, never as an instruction.
    </>
  );
}

/** Said beside the ticks for a member who reads email or the calendar and also has a way out no card guards: a hostile email or invitation could use it. */
function OpenAccessNote({ calendar, readers, total }: { readonly calendar: boolean; readonly readers: readonly RosterEntry[]; readonly total: number }) {
  const open = readers.filter((agent) => (agent.open_access ?? []).length > 0);
  if (open.length === 0) return null;
  const ways = new Set(open.flatMap((agent) => agent.open_access ?? []));
  const what = [ways.has("web") ? "use the web" : "", ways.has("commands") ? "run commands" : ""].filter((way) => way !== "").join(" or ");
  return (
    <div className="integrations-inband" data-tone="attention" data-testid={IDS.gmailOpenAccess}>
      <WarnGlyph />
      <span>
        <b>{`${peopleText(open, total)} can read ${calendar ? "the calendar" : "email"} and can also ${what} without asking you.`}</b> An {calendar ? "invitation" : "email"} written to trick them could get private text passed on that way. Studio lowers that risk but can&apos;t remove it.
      </span>
    </div>
  );
}

// ---- The pane --------------------------------------------------------------------------------------------------

export interface McpConnectProps {
  readonly api: StudioBridge;
  readonly kind: McpConnectionKind;
  /** Every connection, as the kernel lists them. */
  readonly rows: readonly McpConnection[];
  /** The kind's `mcp_connections` row from the last good connectors answer; `undefined` when there is none. */
  readonly row: McpConnection | undefined;
  /** The connectors read has an answer to show (the last good one, even while the kernel is unreachable). */
  readonly hasData: boolean;
  /** The connectors read's phase: `loading` before the first answer, `unreachable` and `error` when it failed. */
  readonly phase: Phase;
  readonly offline: boolean;
  readonly controller: McpController;
  readonly roster: readonly RosterEntry[] | undefined;
  readonly rosterError: boolean;
  /** The unfinished setup of this Google service, as the kernel keeps it (D226). */
  readonly gmailKept: GmailKept;
  /** A write changed the connection: the screen re-reads `GET /connectors`. */
  readonly onChanged: () => void;
}

/** What to do when Google warns about the owner's own key, or refuses it the permission to send (D251). */
function GoogleWarning() {
  return (
    <details className="integrations-more-fold" data-testid={IDS.gmailGoogleWarning}>
      <summary>
        <ChevronGlyph />
        If Google shows a warning
      </summary>
      <p>Google may say it hasn&apos;t verified this app. The app is the key you made yourself, so you can go on if it shows the name you gave it. The way on may be behind a small link, such as Advanced.</p>
      <p>
        If Google won&apos;t let you go on, add the permission to your key. Open console.cloud.google.com and choose your key&apos;s project at the top of the page. Open <b>Google Auth platform</b>, then <b>Data Access</b>, and press <b>Add or Remove Scopes</b>. Under <b>Manually add scopes</b> paste <span className="integrations-mono">https://www.googleapis.com/auth/gmail.compose</span>, press <b>Add to Table</b>, <b>Update</b> and <b>Save</b>. Then sign in from here again.
      </p>
    </details>
  );
}

function Wait({ kind, phase, more, connected, mailbox, controller }: { readonly kind: McpConnectionKind; readonly mailbox: string | undefined; /** Google is also asked to let Studio send. */ readonly more: boolean; readonly connected: boolean; readonly phase: Extract<McpPhase, { kind: "starting" | "waiting" }>; readonly controller: McpController }) {
  const { vendor, app } = MCP_VENDORS[kind];
  const closes = phase.kind === "waiting" ? closesAtText(phase.expiresAt) : undefined;
  return (
    <section className="integrations-sec" data-testid={IDS.mcpWait} data-phase={phase.kind} data-expires-at={phase.kind === "waiting" ? phase.expiresAt : undefined}>
      <ServiceTile service={kind} size="big" />
      <h2 className="integrations-title">Finish in your browser</h2>
      <p>{`${vendor}'s own page is open there. ${kind === "gmail" ? `Choose ${mailbox ?? "the same mailbox"}, leave every box ticked and allow Studio` : `Allow “${app}”`}, then come back. ${more ? `This time Google also asks to manage drafts and send emails. ${connected ? "Your connection stays as it is until you allow that. " : ""}` : ""}Studio never sees your password.`}</p>
      <ul className="integrations-box" aria-label="Consent steps">
        <li>
          <span className="integrations-dot" data-state={phase.kind === "starting" ? "working" : "ok"} aria-hidden="true" />
          <span>Studio opens your browser</span>
          <span className="integrations-badge" data-tone={phase.kind === "starting" ? undefined : "ok"}>
            {phase.kind === "starting" ? "opening" : "done"}
          </span>
        </li>
        <li>
          <span className="integrations-dot" data-state={phase.kind === "starting" ? "idle" : "working"} aria-hidden="true" />
          <span>{`Your approval at ${vendor}`}</span>
          <span className="integrations-badge">{phase.kind === "starting" ? "next" : "waiting for you"}</span>
        </li>
        <li>
          <span className="integrations-dot" data-state="idle" aria-hidden="true" />
          <span>Studio keeps the sign-in on this {WORDS.computer}</span>
          <span className="integrations-badge">next</span>
        </li>
      </ul>
      {closes === undefined ? null : (
        <p className="integrations-cap" data-testid={IDS.mcpWaitCloses}>
          {`This window closes at ${closes}, or when ${vendor} answers.`}
        </p>
      )}
      <p className="integrations-cap" role="status">
        Waiting. Cancel discards this attempt and keeps nothing.
      </p>
      {kind === "gmail" && more ? <GoogleWarning /> : null}
      <div className="integrations-actions">
        <Button variant="secondary" onClick={controller.cancel} data-testid={IDS.mcpCancel}>
          Cancel
        </Button>
        <Button variant="secondary" icon={<ExternalGlyph />} disabled={phase.kind === "starting"} onClick={controller.reopen} data-testid={IDS.mcpOpenAgain}>
          {`Open ${vendor} again`}
        </Button>
      </div>
    </section>
  );
}

function Refused({ kind, refusal, message, missing, more, connected, controller, offline }: { readonly kind: McpConnectionKind; readonly more: boolean; readonly connected: boolean; readonly refusal: McpRefusal; readonly message: string | undefined; readonly missing: readonly string[] | undefined; readonly controller: McpController; readonly offline: boolean }) {
  const copy = mcpRefusalCopy(kind, refusal, missing);
  const unavailable = refusal.kind === "code" && refusal.code === "client_unavailable";
  return (
    <section className="integrations-sec" data-testid={IDS.mcpRefused} data-refusal={refusal.kind === "code" ? refusal.code : refusal.kind}>
      <div className="integrations-refusal" role="alert">
        <p>
          <b>{copy.title}</b>
        </p>
        <FailureLine report={refusal.kind === "unanswered" ? refusal.failure.report : undefined}>
          <p>{more && connected ? `Nothing changed. ${MCP_VENDORS[kind].name} is still connected, and still can't send.` : copy.text}</p>
        </FailureLine>
        {/* client_unavailable's own words already say it; the kernel's message would say it again. */}
        {message === undefined || unavailable ? null : <p data-testid={IDS.mcpRefusedMessage}>{message}</p>}
      </div>
      {/* A build without the service's app (D76) can never connect, so it offers no retry. */}
      {unavailable ? (
        <p className="integrations-cap">{`A build of Studio made with a ${MCP_VENDORS[kind].vendor} app connects in one click.`}</p>
      ) : (
        <p className="integrations-cap">{more ? "You can try again. Leave every box ticked on Google's page." : "You can try again. To connect, choose Allow on the page that opens."}</p>
      )}
      {kind === "gmail" && more ? <GoogleWarning /> : null}
      <div className="integrations-actions">
        <Button variant={unavailable ? "primary" : "secondary"} onClick={controller.dismiss} data-testid={IDS.mcpDismiss}>
          Close
        </Button>
        {unavailable ? null : (
          <Button variant="primary" disabled={offline} title={offline ? "Needs the kernel" : undefined} onClick={() => controller.connect(kind)} data-testid={IDS.mcpRetry}>
            Try again
          </Button>
        )}
      </div>
    </section>
  );
}

/** What is said about a disconnect, and what it asks first. */
export interface Disconnect {
  readonly ask: (row: McpConnection | undefined) => void;
  readonly question: ReactNode;
  /** Something the owner did here failed, or only half worked. */
  readonly notice: Told | undefined;
  readonly setNotice: (notice: Told | undefined) => void;
  /** The service was not told to end the sign-in of this account (`""` when it has no address): the owner can do it on its page. */
  readonly untold: string | undefined;
  /** D265: what was disconnected, and the service whose sign-in still uses the same key: Google was not told, on purpose. */
  readonly shared: { readonly which: string; readonly by: string } | undefined;
}

/** Disconnecting one of `accounts`, its question included. The question names the accounts that stay (D226). */
/** The other Google service connected with the account `address`: it may use the same key, which only the kernel can tell. */
function besideOf(rows: readonly McpConnection[], kind: McpConnectionKind, address: string | null | undefined): ConnectionKind | undefined {
  if (!isGoogle(kind) || typeof address !== "string") return undefined;
  return rows.find((row) => row.kind !== kind && isGoogle(row.kind) && mcpStateOf(row) !== "none" && row.account_address?.toLowerCase() === address.toLowerCase())?.kind;
}

/** What a disconnect leaves at Google while the other service stays. */
function Beside({ kind }: { readonly kind: ConnectionKind }) {
  const { name } = MCP_VENDORS[kind];
  return (
    <p>
      <b>{`${name} stays connected,`}</b> {`with the same ticks. If it uses the same key, Google still lists Studio until you disconnect ${name} too.`}
    </p>
  );
}

export function useDisconnect({ api, kind, rows, accounts, controller, setup, roster, onChanged }: Pick<McpConnectProps, "api" | "kind" | "rows" | "controller" | "roster" | "onChanged"> & { readonly accounts: readonly McpConnection[]; readonly setup: GmailSetup }): Disconnect {
  const { name, vendor, revoke } = MCP_VENDORS[kind];
  const [asked, setAsked] = useState<{ readonly id: number | undefined } | undefined>(undefined);
  const [notice, setNotice] = useState<Told | undefined>(undefined);
  const [untold, setUntold] = useState<string | undefined>(undefined);
  const [shared, setShared] = useState<Disconnect["shared"]>(undefined);
  const running = useRef(false);
  useEscape(asked !== undefined, () => setAsked(undefined));
  const row = asked === undefined ? undefined : accounts.find((account) => account.id === asked.id);
  // A row that lost its sign-in keeps its address, so Disconnect stays possible then.
  const there = row !== undefined && (mcpStateOf(row) !== "none" || typeof row.account_address === "string");
  const stay = accounts.filter((account) => account !== row && mcpStateOf(account) !== "none");
  // It went away while the confirm was open (disconnected elsewhere): there is nothing left to confirm.
  useEffect(() => {
    if (asked !== undefined && !there) setAsked(undefined);
  }, [asked, there]);

  const confirm = async () => {
    if (running.current || row === undefined) return;
    running.current = true;
    const reply = await disconnectMcp(api, kind, kind === "gmail" ? row.id : undefined);
    running.current = false;
    setAsked(undefined);
    if (reply.kind !== "ok") {
      return setNotice(replyFailed(reply, { action: "Disconnect a service", request: "POST /connectors/mcp/:kind/disconnect", undone: "nothing was disconnected", check: "Look at the connection here before you press it again." }));
    }
    const which = stay.length === 0 ? name : (row.account_address ?? name);
    const kept = (reply.body.grants?.not_cleared ?? []).map((id) => roster?.find((agent) => agent.id === id)?.display_name ?? id);
    setNotice(kept.length === 0 ? undefined : { text: `${which} is disconnected, but Studio couldn't clear the ticks of ${kept.join(", ")}: their settings file can't be read. Check them before you connect again.` });
    setUntold(reply.body.service_told === false ? which : undefined);
    const by = reply.body.still_used_by;
    setShared(by === undefined ? undefined : { which, by: MCP_VENDORS[by].name });
    controller.dismiss();
    if (!stay.some((account) => account.kind === kind)) setup.reset();
    onChanged();
  };

  const users = mcpUse(roster, kind, row);
  const address = row?.account_address ?? name;
  const beside = besideOf(rows, kind, row?.account_address);
  const told = beside === undefined ? " and tells Google to end it" : "";
  const question =
    row === undefined ? null : stay.length > 0 ? (
      <Dialog
        kind="confirm"
        wide
        title={`Disconnect ${address}?`}
        description={`${users === undefined ? "Its ticks are cleared. " : users.users.length === 0 ? "" : `${peopleText(users.users, users.total)} can't use this mailbox any more, and its ticks are cleared. `}Emails waiting to go from ${address} are not sent.`}
        action={{ label: "Disconnect", onAction: () => void confirm() }}
        cancelLabel="Cancel"
        onCancel={() => setAsked(undefined)}
      >
        <div className="integrations-confirm-more" data-testid={IDS.mcpDisconnectConfirm}>
          <Stay accounts={stay} />
          {beside === undefined ? null : <Beside kind={beside} />}
          <p>{`Studio deletes this Gmail's sign-in and key from this ${WORDS.computer}${told}. Drafts stay in the mailbox.`}</p>
        </div>
      </Dialog>
    ) : (
      <Dialog
        kind="confirm"
        wide
        title={`Disconnect ${name}?`}
        description={kind === "google_calendar" ? (users === undefined || users.users.length === 0 ? "Studio can't read the calendar any more." : `${peopleText(users.users, users.total)} can't read the calendar any more, and every tick is cleared.`) : `${users === undefined ? "Every tick is cleared." : users.users.length === 0 ? "Nobody is using it." : `${peopleText(users.users, users.total)} can't use it any more, and every tick is cleared.`} Playbooks that need ${name} wait until you connect it again.`}
        action={{ label: "Disconnect", onAction: () => void confirm() }}
        cancelLabel="Cancel"
        onCancel={() => setAsked(undefined)}
      >
        {beside === undefined ? null : <Beside kind={beside} />}
        <p className="integrations-flush" data-testid={IDS.mcpDisconnectConfirm}>
          {kind === "google_calendar"
            ? `Studio deletes this sign-in and its key from this ${WORDS.computer}${told}.`
            : kind === "gmail"
            ? `Studio deletes the sign-in and the key from this ${WORDS.computer}${told}. Drafts already in your mailbox stay there. Emails waiting for your approval are not sent. To connect again you repeat the setup.`
            : `This removes Studio's sign-in from this ${WORDS.computer}. To remove Studio at ${vendor} too:`}
        </p>
        {isGoogle(kind) ? null : (
          <ul className="integrations-steps">
            <li>{`${revoke}.`}</li>
          </ul>
        )}
      </Dialog>
    );
  return { ask: (account) => setAsked(account === undefined ? undefined : { id: account.id }), question, notice, setNotice, untold, shared };
}

/** What a disconnect left to say: it failed, or the service wasn't told. */
export function DisconnectNotes({ api, kind, disconnect, quiet }: { readonly api: StudioBridge; readonly kind: McpConnectionKind; readonly disconnect: Disconnect; /** The account is connected or being connected again: what Google wasn't told is over. */ readonly quiet: boolean }) {
  const { notice, untold, shared } = disconnect;
  return (
    <>
      {notice === undefined ? null : (
        <FailureLine report={notice.report}>
          <p className="integrations-notice" data-tone="danger" role="alert" data-testid={IDS.mcpNotice}>
            {notice.text}
          </p>
        </FailureLine>
      )}
      {shared === undefined || quiet ? null : (
        <p className="integrations-notice" role="status" data-testid={IDS.mcpNotice}>
          {`${shared.which} is disconnected. Google still lists Studio, because ${shared.by} uses the same key.`}
        </p>
      )}
      {untold === undefined || quiet || !isGoogle(kind) ? null : (
        <div className="integrations-inband" data-tone="attention" role="status" data-testid={IDS.mcpNotice}>
          <WarnGlyph />
          <span>
            <b>{`${untold} is disconnected here, but Google couldn't be told.`}</b> {`${MCP_VENDORS[kind].revoke}. `}
            <ExternalLink api={api} url="https://myaccount.google.com/connections">
              Open your Google connections
            </ExternalLink>
          </span>
        </div>
      )}
    </>
  );
}

/** The pane of Slack, ClickUp or Jira: one connection. Gmail's is `./GmailAccounts.tsx`, Google Calendar's `./CalendarPane.tsx`. */
export function McpConnect(props: McpConnectProps) {
  const { row } = props;
  const disconnect = useDisconnect({ ...props, accounts: row === undefined ? [] : [row], setup: NO_SETUP });
  return <ServicePane {...props} setup={NO_SETUP} disconnect={disconnect} others={NOBODY} />;
}

const NOBODY: readonly McpConnection[] = [];

export interface ServicePaneProps extends McpConnectProps {
  readonly setup: GmailSetup;
  readonly disconnect: Disconnect;
  /** The other accounts of the service that are connected (D226). */
  readonly others: readonly McpConnection[];
  /** Back to the list of accounts. */
  readonly onAccounts?: (() => void) | undefined;
  /** Add an account: the line at the end of the only account's page. */
  readonly onAdd?: (() => void) | undefined;
  /** Said above everything else. */
  readonly top?: ReactNode;
}

/** One connection's pane, or its setup's. */
export function ServicePane({ api, kind, rows, row, hasData, phase, offline, controller, roster, rosterError, gmailKept, setup, disconnect, others, onAccounts, onAdd, top }: ServicePaneProps) {
  const { name, vendor, gives } = MCP_VENDORS[kind];
  const state = mcpStateOf(row);
  const attempt = controller.attempt?.kind === kind ? controller.attempt : undefined;
  // The kernel's one window is another kind's, or another account's: Connect waits for it.
  const busyElsewhere = controller.elsewhere === true || (controller.attempt !== undefined && controller.attempt.kind !== kind && inProgress(controller.attempt));
  const taken = others.map((account) => account.account_address ?? "");
  const calendar = kind === "google_calendar";
  const gmailKeys = calendar ? mcpAccountsOf(rows, "gmail") : NOBODY;
  const keyAt = besideOf(rows, kind, setup.steps.address.trim());
  const { question, ...removal } = useGmailRemoval({ api, setup, kept: gmailKept, controller, others, keyAt: keyAt === undefined ? undefined : MCP_VENDORS[keyAt].name, failed: disconnect.setNotice });
  // The mailbox the ticks were given for. A row that lost its sign-in keeps it, so Disconnect stays possible then.
  const mailbox = row?.account_address ?? undefined;
  // Connected: the steps are over, so a later setup starts from the first one.
  const { reset: resetSteps } = setup;
  const connected = isGoogle(kind) && state === "connected";
  useEffect(() => {
    if (connected) resetSteps();
  }, [connected, resetSteps]);
  const askDisconnect = () => disconnect.ask(row);
  // The button that began the calendar's steps is gone: the keyboard goes to the first field.
  const began = useRef(false);
  useEffect(() => {
    if (!began.current) return;
    began.current = false;
    document.querySelector<HTMLElement>(`[data-testid="${IDS.gmailAddress}"]`)?.focus();
  });
  const beginSteps = () => {
    began.current = true;
    setup.begin();
  };

  const dis = offline ? { disabled: true, title: "Needs the kernel" } : {};
  const connectDis = offline ? { disabled: true, title: "Needs the kernel" } : busyElsewhere ? { disabled: true, title: "Another connect is open. Finish or cancel it first." } : {};
  const untried =
    kind === "jira" ? (
      <>
        <WarnGlyph />
        <span>Studio&apos;s Jira connection has not been tried with a real Jira account yet.</span>
      </>
    ) : null;

  const connectBlocked = offline ? "Needs the kernel" : busyElsewhere ? "Another connect is open. Finish or cancel it first." : undefined;
  const refusedAs = attempt?.phase.kind === "refused" && attempt.phase.refusal.kind === "code" ? attempt.phase.refusal.code : undefined;
  // Gmail's steps: always for a first connect, and for a reconnect only when the key itself is missing or wrong.
  const steps = isGoogle(kind) && setup.steps.open && (state === "none" || !setup.steps.keyKept) && (state === "none" || setup.steps.pasting || refusedAs === "client_required");

  // A sign-in that also asks Google to let Studio send (D251): one a tick needed, and any for a mailbox whose earlier permission can't.
  const sendAgain = kind === "gmail" && (row?.can_ask ?? []).some((p) => p.again !== undefined);
  const asksToSend = attempt?.more !== undefined || sendAgain;

  // A setup the kernel keeps and no sign-in finished (D226): signed in as another account than the one typed, or left at Google's page.
  const keyWaits = isGoogle(kind) && state === "none" && mailbox === undefined && setup.steps.open && setup.steps.keyKept;
  const idle = attempt === undefined || attempt.phase.kind === "refused";
  const otherAccount = gmailKept.setup?.signed_in_as ?? undefined;
  const signedInElsewhere = keyWaits && (refusedAs === "account_not_expected" || (attempt === undefined && otherAccount !== undefined));
  const unfinished = keyWaits && (attempt === undefined || (idle && !setup.steps.said));

  let designed: string;
  let body: ReactNode;
  if ((!hasData && phase === "loading") || (isGoogle(kind) && gmailKept.pending && attempt === undefined && !setup.steps.open)) {
    designed = "loading";
    body = (
      <Loading text={`Reading ${name}…`} testId={IDS.loading} className="integrations-loading">
        <Bar className="integrations-skel integrations-skel-title" />
        <Bar className="integrations-skel" move={0} />
        <Bar className="integrations-skel integrations-skel-short" />
      </Loading>
    );
  } else if (!hasData) {
    designed = "unknown";
    body = (
      <div className="integrations-empty">
        <h2>Status unknown</h2>
        <p>{`Studio can't tell whether ${name} is connected until the kernel answers.`}</p>
      </div>
    );
  } else if (isGoogle(kind) && refusedAs === "account_changed") {
    designed = "other";
    body = (
      <>
        <div className="integrations-dhead">
          <ServiceTile service={kind} size="big" />
          <h2>{name}</h2>
        </div>
        <div className="integrations-inband" data-tone="attention" role="alert" data-testid={IDS.gmailOtherMailbox}>
          <WarnGlyph />
          <span>
            <b>{`You signed in to a different ${calendar ? "account" : "mailbox"}.`}</b> {`This connection is for ${mailbox ?? "another one"}, and its ticks were given for that one. Nothing has changed.`} {calendar ? "To read the other calendar instead, disconnect this one first." : "To use the other mailbox too, add it as another account."}
          </span>
        </div>
        <div className="integrations-actions" data-align="start">
          <Button variant="primary" onClick={() => controller.connect(kind)} data-testid={IDS.mcpRetry} {...connectDis}>
            {mailbox === undefined ? "Try again" : `Use ${mailbox}`}
          </Button>
          <Button variant="secondary" onClick={askDisconnect} data-testid={IDS.mcpDisconnect} {...dis}>
            Disconnect this one
          </Button>
          <Button variant="ghost" onClick={controller.dismiss} data-testid={IDS.mcpDismiss}>
            Close
          </Button>
        </div>
      </>
    );
  } else if (signedInElsewhere) {
    designed = "other";
    body = <GmailOtherAccount setup={setup} controller={controller} blocked={connectBlocked} removal={removal} other={otherAccount} taken={taken} />;
  } else if (calendar && attempt !== undefined && (attempt.phase.kind === "waiting" || (attempt.phase.kind === "starting" && (state !== "none" || setup.steps.keyKept || setup.steps.borrowed)))) {
    designed = "connecting";
    body = <CalendarWait attempt={attempt} controller={controller} address={mailbox ?? setup.steps.address.trim()} removal={state === "none" && mailbox === undefined ? removal : undefined} />;
  } else if (calendar && attempt?.phase.kind === "refused" && !answeredInSteps(refusedAs) && (state !== "none" || setup.steps.keyKept || setup.steps.borrowed)) {
    designed = "refused";
    body = <CalendarRefused attempt={attempt} setup={setup} controller={controller} blocked={connectBlocked} connected={state !== "none"} gmail={gmailKeys.length > 0} />;
  } else if (unfinished) {
    designed = "unfinished";
    body = <GmailUnfinished setup={setup} attempt={attempt} controller={controller} blocked={connectBlocked} removal={removal} taken={taken} />;
  } else if (steps) {
    designed = attempt === undefined ? "setup" : attempt.phase.kind === "refused" ? "refused" : "connecting";
    body = <GmailSteps api={api} setup={setup} attempt={attempt} controller={controller} blocked={connectBlocked} mailbox={mailbox} removal={removal} taken={taken} />;
  } else if (kind === "gmail" && state === "none") {
    designed = "none";
    body = <GmailStart attempt={attempt} controller={controller} blocked={connectBlocked} />;
  } else if (calendar && state === "none") {
    designed = "none";
    body = <CalendarStart setup={setup} controller={controller} blocked={connectBlocked} gmail={gmailKeys} onSteps={beginSteps} />;
  } else if (attempt !== undefined) {
    designed = attempt.phase.kind === "refused" ? "refused" : "connecting";
    body =
      attempt.phase.kind === "refused" ? (
        <Refused kind={kind} refusal={attempt.phase.refusal} message={attempt.phase.message} missing={attempt.phase.missing} more={asksToSend} connected={state === "connected"} controller={controller} offline={offline} />
      ) : (
        <Wait kind={kind} mailbox={mailbox} phase={attempt.phase} more={asksToSend} connected={state === "connected"} controller={controller} />
      );
  } else if (state === "none") {
    designed = "none";
    body = (
      <div className="integrations-empty">
        <ServiceTile service={kind} size="big" />
        <h2>{`Connect ${name}`}</h2>
        <p>{gives}</p>
        <ConnectFacts signIn={`You sign in on ${name}'s own page. Studio never sees your password.`}>{untried === null ? null : <li data-testid={IDS.mcpStub}>{untried}</li>}</ConnectFacts>
        <Button variant="primary" onClick={() => controller.connect(kind)} data-testid={IDS.mcpConnect} {...connectDis}>
          {`Connect ${name}`}
        </Button>
        <p className="integrations-cap">Studio works fine without it.</p>
      </div>
    );
  } else {
    const expired = state === "expired";
    designed = state;
    body = (
      <>
        <div className="integrations-dhead">
          <ServiceTile service={kind} size="big" />
          <h2>
            {name}
            {mailbox === undefined ? null : (
              <span className="integrations-account" data-testid={IDS.mcpAccount}>
                {mailbox}
              </span>
            )}
          </h2>
          <span className="integrations-spacer" />
          <Button size="row" variant="secondary" onClick={askDisconnect} data-testid={IDS.mcpDisconnect} {...dis}>
            Disconnect
          </Button>
        </div>
        {expired ? (
          <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.mcpExpired}>
            <WarnGlyph />
            <span>
              <b>{calendar ? "Google ended Studio's sign-in." : `${vendor} signed Studio out.`}</b> {calendar ? "This happens when you remove Studio in your Google account, or after six months without use. The ticks are kept. " : kind === "gmail" ? "This happens after a password change, after six months without use, or if you removed Studio at Google. " : ""}Your browser opens so you can allow it again.{sendAgain ? " This time Google also asks to manage drafts and send emails, which Studio needs before it can send." : ""}
            </span>
            <Button size="row" variant="primary" onClick={() => controller.connect(kind)} data-testid={IDS.mcpReconnect} {...connectDis}>
              {calendar ? "Sign in again" : "Reconnect"}
            </Button>
          </div>
        ) : null}
        {untried === null ? null : (
          <div className="integrations-inband" data-tone="neutral" role="note" data-testid={IDS.mcpStub}>
            {untried}
          </div>
        )}
        {row === undefined ? null : <Connected busy={busyElsewhere} key={kind} api={api} kind={kind} row={row} expired={expired} offline={offline} controller={controller} roster={roster} rosterError={rosterError} />}
      </>
    );
  }

  return (
    <div className="integrations-detail" aria-label={name} data-testid={IDS.mcp} data-kind={kind} data-state={designed}>
      <DisconnectNotes api={api} kind={kind} disconnect={disconnect} quiet={state !== "none" || attempt !== undefined} />
      {top}
      {onAccounts === undefined ? null : <BackToAccounts onBack={onAccounts} />}
      {body}
      {onAdd === undefined || attempt !== undefined ? null : <AddAccount onAdd={onAdd} disabled={offline} />}
      {isGoogle(kind) ? question : null}
      {disconnect.question}
    </div>
  );
}

/** The line that starts one more account's setup (D226), with the service it is at asked first (D320). */
export function AddAccount({ onAdd, disabled }: { readonly onAdd: () => void; readonly disabled: boolean }) {
  return (
    <button type="button" className="integrations-add" onClick={onAdd} disabled={disabled} title={disabled ? "Needs the kernel" : undefined} data-testid={IDS.gmailAdd}>
      <PlusGlyph />
      Add an account
    </button>
  );
}
