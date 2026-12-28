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
// mailbox, and a sign-in as another mailbox stops and asks, because the ticks were given for the first one.
//
// Every string from the kernel or the vendor (the workspace address, tool names, a refusal's code and `message`) is untrusted
// data: a React text child, never markup.
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { EventFrame, McpCapability, McpConnectBody, McpConnection, McpConnectionKind, RosterEntry, StudioBridge, TruncatedEventFrame } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { capabilityState } from "../team/Connectors";
import { orderRoster } from "../team/model";
import { cancelMcp, connectMcp, disconnectMcp, openExternalUrl } from "./actions";
import { type GmailKept, GmailOtherAccount, GmailStart, GmailSteps, GmailUnfinished, useGmailRemoval, useGmailSetup } from "./GmailSetup";
import { MAX_TIMER_MS, closesAtText, msUntil } from "./app-setup";
import {
  INTEGRATIONS_TEST_IDS as IDS,
  MCP_VENDORS,
  type McpRefusal,
  type McpRefusalView,
  type Phase,
  mcpKeychainItem,
  mcpRefusalCopy,
  mcpRefusalOfEvent,
  mcpRefusalOfReply,
  mcpRowOf,
  mcpStateOf,
  mcpUse,
  peopleText,
} from "./model";
import { CheckGlyph, ChevronGlyph, ConnectFacts, ExternalGlyph, ExternalLink, EyeGlyph, ServiceTile, WarnGlyph } from "./parts";
import { SaveFailed, SavedToast } from "./saves";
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
  readonly phase: McpPhase;
  /** The tick this connect is for (D220): the connection stays as it is unless the service allows more. */
  readonly more?: MoreAccess;
}

/** A tick the service must allow first: the permission asked for, and who the owner ticked. No `agent`: the ticks are there already, and only the sign-in is needed (D251). */
export interface MoreAccess {
  readonly permission: string;
  readonly agent?: string;
}

export interface McpController {
  /** The attempt in progress or just ended; `undefined` when there is none. */
  readonly attempt: McpAttempt | undefined;
  /**
   * Press Connect for `kind`: one connect call, then the vendor's page. Does nothing while an attempt runs or the kind is
   * connected. `client` is the owner's own, just typed (D212), and the account it is for (D226); it is passed on and never kept here.
   */
  readonly connect: (kind: McpConnectionKind, client?: McpConnectBody) => void;
  /** Ask the service to allow more of a connected kind: the same sign-in, for the tick the owner just made. */
  readonly askMore: (kind: McpConnectionKind, more: MoreAccess) => void;
  /** The service allowed it: the tick is saved by the pane, which then calls `taken`. */
  readonly allowed: { readonly kind: McpConnectionKind; readonly more: MoreAccess } | undefined;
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

const inProgress = (attempt: McpAttempt | undefined): boolean => attempt !== undefined && (attempt.phase.kind === "starting" || attempt.phase.kind === "waiting");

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
      put({ kind: run.kind, phase: { kind: "refused", ...view }, ...(more === undefined ? {} : { more }) });
    },
    [put],
  );

  const [allowed, setAllowed] = useState<McpController["allowed"]>(undefined);
  const taken = useCallback(() => setAllowed(undefined), []);
  /** What a connected kind was last asked for: "Try again", or the key typed again, asks for the same. */
  const asked = useRef<McpController["allowed"]>(undefined);

  const start = useCallback(
    (kind: McpConnectionKind, client?: McpConnectBody) => {
      if (inProgress(attemptRef.current)) return;
      const more = mcpStateOf(mcpRowOf(rowsRef.current, kind)) !== "connected" || asked.current?.kind !== kind ? undefined : asked.current.more;
      if (mcpStateOf(mcpRowOf(rowsRef.current, kind)) === "connected" && more === undefined) return;
      const setAttempt = (next: McpAttempt | undefined) => put(next === undefined || more === undefined ? next : { ...next, more });
      const body = more === undefined ? client : { ...client, permissions: [more.permission] };
      const run: Run = { kind, opened: false, cancelWanted: false, cancelSent: false, abandoned: false, url: undefined };
      runRef.current = run;
      seen.current = newestId(eventsRef.current);
      setAttempt({ kind, phase: { kind: "starting" } });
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
        setAttempt({ kind, phase: { kind: "waiting", expiresAt: typeof expiresAt === "string" ? expiresAt : undefined } });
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
    (kind: McpConnectionKind, more: MoreAccess) => {
      if (inProgress(attemptRef.current)) return;
      asked.current = { kind, more };
      start(kind);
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
  const waitingRow = waitingKind === undefined ? undefined : mcpRowOf(rows, waitingKind);
  const waitingMore = attempt?.more;
  const waitingConnected = mcpStateOf(waitingRow) === "connected" && (waitingMore === undefined || !(waitingRow?.can_ask ?? []).some((p) => p.id === waitingMore.permission));
  useEffect(() => {
    if (!waitingConnected || waitingKind === undefined) return;
    if (waitingMore?.agent !== undefined) setAllowed({ kind: waitingKind, more: waitingMore });
    asked.current = undefined;
    put(undefined);
  }, [waitingConnected, waitingKind, waitingMore, put]);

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
  readonly kind: McpConnectionKind;
  readonly row: McpConnection;
  readonly expired: boolean;
  readonly offline: boolean;
  /** Another service's sign-in is open: the kernel has one window. */
  readonly busy: boolean;
  readonly controller: McpController;
  readonly roster: readonly RosterEntry[] | undefined;
  readonly rosterError: boolean;
}

/** The connected pane under its head: who can use it, what they would see, the boxes, then the folded names. */
function Connected({ api, kind, row, expired, offline, busy, controller, roster, rosterError }: ConnectedProps) {
  const { name, sees } = MCP_VENDORS[kind];
  const gmail = kind === "gmail";
  const ticks = useTicks(api, kind);
  const { failure, saved } = ticks;
  const crew = roster === undefined ? undefined : orderRoster(roster);
  const capabilities = row.capabilities ?? undefined;
  // The sentence follows the boxes: a tick just saved counts before the roster is read again.
  const use = crew === undefined ? undefined : mcpUse(crew.map((agent) => ({ ...agent, connector_grants: withHeld(agent, kind, ticks.heldBy(agent)) })), kind, row);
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
      <div className="integrations-say" data-testid={IDS.mcpSay} data-tone={mark.tone}>
        <h3>
          {mark.tone === "ok" ? <CheckGlyph /> : <WarnGlyph />}
          {mark.title}
        </h3>
        {mark.text === "" ? null : <p>{mark.text}</p>}
      </div>
      {expired || readers === undefined ? null : (
        <div className="integrations-inband" data-tone="neutral" data-testid={IDS.mcpSees}>
          <EyeGlyph />
          <span>
            {gmail ? (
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
            <Button size="row" variant="primary" disabled={locked || busy} title={busy ? "Another connect is open. Finish or cancel it first." : undefined} onClick={() => controller.askMore(kind, { permission: again.id })}>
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
        <TickBoxes kind={kind} crew={crew} capabilities={capabilities} ticks={ticks} locked={locked} askable={askable} onAsk={(agent, permission) => setAsking({ permission, agent: agent.id })} />
      )}
      {gmail && !expired && readers !== undefined ? <OpenAccessNote readers={[...readers.all, ...readers.some]} total={crew?.length ?? 0} /> : null}
      {partly.length === 0 ? null : (
        <p className="integrations-cap integrations-flush" data-testid={IDS.mcpPartly}>
          {`${partly.map(({ agent, capability }) => `${agent.display_name} has only part of “${capability.label}”.`).join(" ")} Click the box once to give all of it, twice to take it away. Details lists the parts.`}
        </p>
      )}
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
          <dl className="integrations-kv">
            <dt>{gmail ? "Mailbox" : "Signed in as"}</dt>
            <dd>{gmail ? (row.account_address ?? "unknown") : `You, through ${name}'s own sign-in page`}</dd>
            <dt>Sign-in</dt>
            <dd>
              {expired ? "Ended. " : "Renews by itself. "}Kept in this {WORDS.computer}&apos;s {WORDS.keyStore} as <span className="integrations-mono">{mcpKeychainItem(kind)}</span> and never shown.
            </dd>
            {gmail ? (
              <>
                <dt>Google allows Studio to</dt>
                <dd>{sends ? "Read email, manage drafts and send email" : again !== undefined ? "Read email and manage drafts. Sending waits for one more sign-in" : "Read email and manage drafts"}</dd>
                <dt>Studio never</dt>
                <dd>{`Sends ${sent ? "an email without your yes to that email" : "email"}, deletes or forwards email, or changes filters and settings`}</dd>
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
          </dl>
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
        words={saved === undefined ? "" : saved.what.on && saved.what.capability.id === "send" && gmail ? `${saved.agent.display_name} can ask to send the next time it starts work. Every email still asks you first.` : saved.what.on ? `${saved.agent.display_name} gets “${saved.what.capability.label}” the next time it starts work.` : `${saved.agent.display_name} no longer has “${saved.what.capability.label}”.`}
      />
      {asking === undefined ? null : (
        <Dialog
          kind="decision"
          wide
          title="Let Google send for Studio?"
          description={again === undefined ? "So far Google lets Studio read email and write drafts, not send. To tick this box, allow sending on Google's page." : "Studio now needs another permission from Google to send. To tick this box, sign in once more. Nothing is disconnected."}
          action={{
            label: "Continue to Google",
            onAction: () => {
              setAsking(undefined);
              controller.askMore(kind, asking);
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

/** Who reads the mailbox (D212): the owner's own words for it, since "what your account can see" undersells a mailbox. */
function MailboxReaders({ readers, total }: { readonly readers: readonly RosterEntry[]; readonly total: number }) {
  if (readers.length === 0) return <>The first box shows a member everything in this mailbox, including password resets and private mail.</>;
  return (
    <>
      <b>{`${peopleText(readers, total)} can read everything in this mailbox,`}</b> including password resets and private mail. What an email says is treated as information, never as an instruction.
    </>
  );
}

/** Said beside the ticks for a member who reads email and also has a way out no card guards: a hostile email could use it. */
function OpenAccessNote({ readers, total }: { readonly readers: readonly RosterEntry[]; readonly total: number }) {
  const open = readers.filter((agent) => (agent.open_access ?? []).length > 0);
  if (open.length === 0) return null;
  const ways = new Set(open.flatMap((agent) => agent.open_access ?? []));
  const what = [ways.has("web") ? "use the web" : "", ways.has("commands") ? "run commands" : ""].filter((way) => way !== "").join(" or ");
  return (
    <div className="integrations-inband" data-tone="attention" data-testid={IDS.gmailOpenAccess}>
      <WarnGlyph />
      <span>
        <b>{`${peopleText(open, total)} can read email and can also ${what} without asking you.`}</b> An email written to trick them could get private text passed on that way. Studio lowers that risk but can&apos;t remove it.
      </span>
    </div>
  );
}

/** `agent`'s grants with `kind` as the boxes show it; an unknown one stays unknown. */
function withHeld(agent: RosterEntry, kind: McpConnectionKind, held: readonly string[] | undefined): RosterEntry["connector_grants"] {
  return held === undefined ? agent.connector_grants : { ...agent.connector_grants, [kind]: held };
}

// ---- The pane --------------------------------------------------------------------------------------------------

export interface McpConnectProps {
  readonly api: StudioBridge;
  readonly kind: McpConnectionKind;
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
  /** Gmail's setup as the kernel keeps it (D226). */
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

export function McpConnect({ api, kind, row, hasData, phase, offline, controller, roster, rosterError, gmailKept, onChanged }: McpConnectProps) {
  const { name, vendor, revoke, gives } = MCP_VENDORS[kind];
  const state = mcpStateOf(row);
  const attempt = controller.attempt?.kind === kind ? controller.attempt : undefined;
  // The kernel's one window is another kind's: Connect waits for it.
  const busyElsewhere = controller.attempt !== undefined && controller.attempt.kind !== kind && (controller.attempt.phase.kind === "starting" || controller.attempt.phase.kind === "waiting");
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<Told | undefined>(undefined);
  /** The service was not told to end the sign-in: the owner can do it on its page. */
  const [untold, setUntold] = useState(false);
  const disconnecting = useRef(false);
  const setup = useGmailSetup(kind === "gmail" ? attempt : undefined, kind === "gmail" ? gmailKept.setup : undefined);
  const { question, ...removal } = useGmailRemoval({ api, setup, kept: gmailKept, controller, failed: setNotice });
  // The mailbox the ticks were given for. A row that lost its sign-in keeps it, so Disconnect stays possible then.
  const mailbox = row?.account_address ?? undefined;
  // Connected: the steps are over, so a later setup starts from the first one.
  const { reset: resetSteps } = setup;
  const connected = kind === "gmail" && state === "connected";
  useEffect(() => {
    if (connected) resetSteps();
  }, [connected, resetSteps]);
  useEscape(confirming, () => setConfirming(false));

  // The row went away while the confirm was open (disconnected elsewhere): there is nothing left to confirm.
  useEffect(() => {
    if (confirming && state === "none" && mailbox === undefined) setConfirming(false);
  }, [confirming, state, mailbox]);

  const confirmDisconnect = async () => {
    if (disconnecting.current) return;
    disconnecting.current = true;
    const reply = await disconnectMcp(api, kind);
    disconnecting.current = false;
    setConfirming(false);
    if (reply.kind === "ok") {
      const kept = (reply.body.grants?.not_cleared ?? []).map((id) => roster?.find((agent) => agent.id === id)?.display_name ?? id);
      setNotice(kept.length === 0 ? undefined : { text: `${name} is disconnected, but Studio couldn't clear the ticks of ${kept.join(", ")}: their settings file can't be read. Check them before you connect again.` });
      setUntold(reply.body.service_told === false);
      controller.dismiss();
      setup.reset();
      onChanged();
    } else {
      setNotice(replyFailed(reply, { action: "Disconnect a service", request: "POST /connectors/mcp/:kind/disconnect", undone: "nothing was disconnected", check: "Look at the connection here before you press it again." }));
    }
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
  const steps = kind === "gmail" && setup.steps.open && (state === "none" || !setup.steps.keyKept) && (state === "none" || setup.steps.pasting || refusedAs === "client_required");

  // A sign-in that also asks Google to let Studio send (D251): one a tick needed, and any for a mailbox whose earlier permission can't.
  const sendAgain = kind === "gmail" && (row?.can_ask ?? []).some((p) => p.again !== undefined);
  const asksToSend = attempt?.more !== undefined || sendAgain;

  // A setup the kernel keeps and no sign-in finished (D226): signed in as another account than the one typed, or left at Google's page.
  const keyWaits = kind === "gmail" && state === "none" && mailbox === undefined && setup.steps.open && setup.steps.keyKept;
  const idle = attempt === undefined || attempt.phase.kind === "refused";
  const otherAccount = gmailKept.setup?.signed_in_as ?? undefined;
  const signedInElsewhere = keyWaits && (refusedAs === "account_not_expected" || (attempt === undefined && otherAccount !== undefined));
  const unfinished = keyWaits && (attempt === undefined || (idle && !setup.steps.said));

  let designed: string;
  let body: ReactNode;
  if ((!hasData && phase === "loading") || (kind === "gmail" && gmailKept.pending && attempt === undefined && !setup.steps.open)) {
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
  } else if (kind === "gmail" && refusedAs === "account_changed") {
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
            <b>You signed in to a different mailbox.</b> {`This connection is for ${mailbox ?? "another one"}, and its ticks were given for that one. Nothing has changed.`} To use another mailbox, disconnect this one first. It needs a key of its own.
          </span>
        </div>
        <div className="integrations-actions" data-align="start">
          <Button variant="primary" onClick={() => controller.connect(kind)} data-testid={IDS.mcpRetry} {...connectDis}>
            {mailbox === undefined ? "Try again" : `Use ${mailbox}`}
          </Button>
          <Button variant="secondary" onClick={() => setConfirming(true)} data-testid={IDS.mcpDisconnect} {...dis}>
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
    body = <GmailOtherAccount setup={setup} controller={controller} blocked={connectBlocked} removal={removal} other={otherAccount} />;
  } else if (unfinished) {
    designed = "unfinished";
    body = <GmailUnfinished setup={setup} attempt={attempt} controller={controller} blocked={connectBlocked} removal={removal} />;
  } else if (steps) {
    designed = attempt === undefined ? "setup" : attempt.phase.kind === "refused" ? "refused" : "connecting";
    body = <GmailSteps api={api} setup={setup} attempt={attempt} controller={controller} blocked={connectBlocked} mailbox={mailbox} removal={removal} />;
  } else if (kind === "gmail" && state === "none") {
    designed = "none";
    body = <GmailStart attempt={attempt} controller={controller} blocked={connectBlocked} />;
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
          <Button size="row" variant="secondary" onClick={() => setConfirming(true)} data-testid={IDS.mcpDisconnect} {...dis}>
            Disconnect
          </Button>
        </div>
        {expired ? (
          <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.mcpExpired}>
            <WarnGlyph />
            <span>
              <b>{`${vendor} signed Studio out.`}</b> {kind === "gmail" ? "This happens after a password change, after six months without use, or if you removed Studio at Google. " : ""}Your browser opens so you can allow it again.{sendAgain ? " This time Google also asks to manage drafts and send emails, which Studio needs before it can send." : ""}
            </span>
            <Button size="row" variant="primary" onClick={() => controller.connect(kind)} data-testid={IDS.mcpReconnect} {...connectDis}>
              Reconnect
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

  const users = mcpUse(roster, kind, row);
  return (
    <div className="integrations-detail" aria-label={name} data-testid={IDS.mcp} data-kind={kind} data-state={designed}>
      {notice === undefined ? null : (
        <FailureLine report={notice.report}>
          <p className="integrations-notice" data-tone="danger" role="alert" data-testid={IDS.mcpNotice}>
            {notice.text}
          </p>
        </FailureLine>
      )}
      {untold && state === "none" && attempt === undefined && kind === "gmail" ? (
        <div className="integrations-inband" data-tone="attention" role="status" data-testid={IDS.mcpNotice}>
          <WarnGlyph />
          <span>
            <b>Gmail is disconnected here, but Google couldn&apos;t be told.</b> {`${revoke}. `}
            <ExternalLink api={api} url="https://myaccount.google.com/connections">
              Open your Google connections
            </ExternalLink>
          </span>
        </div>
      ) : null}
      {body}
      {kind === "gmail" ? question : null}
      {confirming ? (
        <Dialog
          kind="confirm"
          wide
          title={`Disconnect ${name}?`}
          description={`${users === undefined ? "Every tick is cleared." : users.users.length === 0 ? "Nobody is using it." : `${peopleText(users.users, users.total)} can't use it any more, and every tick is cleared.`} Playbooks that need ${name} wait until you connect it again.`}
          action={{ label: "Disconnect", onAction: () => void confirmDisconnect() }}
          cancelLabel="Cancel"
          onCancel={() => setConfirming(false)}
        >
          <p className="integrations-flush" data-testid={IDS.mcpDisconnectConfirm}>
            {kind === "gmail"
              ? `Studio deletes the sign-in and the key from this ${WORDS.computer} and tells Google to end it. Drafts already in your mailbox stay there. Emails waiting for your approval are not sent. To connect again you repeat the setup.`
              : `This removes Studio's sign-in from this ${WORDS.computer}. To remove Studio at ${vendor} too:`}
          </p>
          {kind === "gmail" ? null : (
            <ul className="integrations-steps">
              <li>{`${revoke}.`}</li>
            </ul>
          )}
        </Dialog>
      ) : null}
    </div>
  );
}
