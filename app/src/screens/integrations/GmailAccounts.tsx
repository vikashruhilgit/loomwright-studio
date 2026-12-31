// The Email pane (D226, D320, `docs/design/mockups/gmail-accounts.html`; Yahoo's drawing is linked in `docs/DESIGN.md`): one row in Integrations' list, and
// every account inside it, at Gmail and at Yahoo. With none, the choice of the service; with one Gmail, its page as it always
// was, with a line to add another; with more (or one and a setup that was begun, or a Yahoo account), a list of the accounts, one open at a time, each with its own ticks, sign-in and Disconnect. Every
// request names its account by the row's number, never by its address, and a sign-in that is running shows on its own
// account's page only (`scopedTo`).
//
// `#/integrations/gmail/<number>` opens one account: a notice, an approval card and an address in chat link to it. A link to
// one that was disconnected says so and opens no other in its place.
//
// The addresses are untrusted text: React text children, never markup.
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import type { McpConnection, McpFormerAccount, McpSetup, McpTarget } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { navigation, useKept } from "../../shell/navigation";
import { type GmailSetup, OneStepLeft, useGmailRemoval, useGmailSetup } from "./GmailSetup";
import { gmailAccountFromHash, isMail } from "./gmail-link";
import { AddAccount, Connected, DisconnectNotes, type McpConnectProps, type McpController, ONLY, ServicePane, inProgress, sameTarget, scopedTo, useDisconnect } from "./McpConnect";
import { INTEGRATIONS_TEST_IDS as IDS, mailAccountsOf, mcpAccountsOf, mcpRowOf, mcpStateOf, mcpUse, peopleText } from "./model";
import { CheckGlyph, ChevronGlyph, ServiceTile, WarnGlyph } from "./parts";
import { BackToAccounts, ChooseService, PasswordsLeft, YahooSetup, YahooStopped, type YahooSteps, useYahooDisconnect } from "./YahooSetup";
import { FailureLine } from "../../components/Failure/Failure";
import "./integrations.css";

// ---- Which account is open ---------------------------------------------------------------------------------

/** An account's number, or the Gmail being added (`new`); `choose` asks which service one more is at, `gmail` is a first Gmail's start page and `yahoo` Yahoo's steps; `null` is none, `undefined` whichever needs the owner, else the first. */
type Open = number | "new" | "choose" | "gmail" | "yahoo" | null | undefined;

interface Place {
  readonly open: Open;
  /** A link's account that isn't connected any more: its address, `""` when Studio doesn't know it. */
  readonly gone?: string;
}

export interface GmailPlace extends Place {
  readonly go: (open: Open) => void;
}

/** Where a link to account `id` lands: on it, on the same address connected again under another number, or on the word that it is gone. */
export function gmailLinkPlace(id: number, accounts: readonly McpConnection[], former: readonly McpFormerAccount[]): Place {
  if (accounts.some((row) => row.id === id)) return { open: id };
  const address = former.find((account) => isMail(account.kind) && account.id === id)?.account_address;
  const again = address === undefined ? undefined : accounts.find((row) => row.account_address?.toLowerCase() === address.toLowerCase());
  return again?.id === undefined ? { open: undefined, gone: address ?? "" } : { open: again.id };
}

/** The open account, kept with the screen's step in the history; a link sets it once the connections are read. `onLink` shows the Email pane. */
export function useGmailPlace({ accounts, former, ready, onLink }: { readonly accounts: readonly McpConnection[]; readonly former: readonly McpFormerAccount[]; readonly ready: boolean; readonly onLink: () => void }): GmailPlace {
  const [place, setPlace] = useKept<Place>("integrations:gmail-account", { open: undefined });
  const [asked, setAsked] = useState<number | undefined>(undefined);
  const show = useRef(onLink);
  show.current = onLink;
  useEffect(() => {
    const follow = (event?: Event): void => {
      // D191: a return shows what was open there, which may not be what the address opened first.
      if (event === undefined ? navigation.arrival === "return" && navigation.has("integrations:gmail-account") : navigation.isReturn(event)) return;
      const id = gmailAccountFromHash(window.location.hash);
      if (id === undefined) return;
      show.current();
      setAsked(id);
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  useEffect(() => {
    if (asked === undefined || !ready) return;
    setAsked(undefined);
    setPlace(gmailLinkPlace(asked, accounts, former));
  }, [asked, ready, accounts, former, setPlace]);
  return { ...place, go: useCallback((open) => setPlace({ open }), [setPlace]) };
}

// ---- The pane --------------------------------------------------------------------------------------------------

const ANOTHER: McpTarget = Object.freeze({ another: true });

/** How a request names `row`: by its number. An older kernel gives none, and has only the one account. */
export const targetOf = (row: McpConnection): McpTarget => (row.id === undefined ? ONLY : { connection: row.id });

/** The target of one more account, or of the first. */
export function newTarget(accounts: readonly McpConnection[], controller: McpController): McpTarget {
  return accounts.length > 0 || controller.attempt?.target.another === true ? ANOTHER : ONLY;
}

/** The kept setup, unless its account has been connected since it was read. */
export function begunSetup(kept: McpSetup | null | undefined, accounts: readonly McpConnection[]): McpSetup | null | undefined {
  if (kept === undefined || kept === null) return kept;
  const done = accounts.some((row) => (typeof kept.connection === "number" ? row.id === kept.connection : row.first !== false));
  return done ? null : kept;
}

const keyOf = (row: McpConnection): number => row.id ?? 0;

export interface GmailPaneProps extends Omit<McpConnectProps, "kind" | "row"> {
  readonly place: GmailPlace;
  readonly former: readonly McpFormerAccount[];
  readonly yahoo: YahooSteps;
}

export function GmailPane(props: GmailPaneProps) {
  const { api, rows, place, controller, roster, offline, onChanged } = props;
  const accounts = mcpAccountsOf(rows, "gmail");
  const all = mailAccountsOf(rows);
  const { yahoo } = props;
  const { open, gone, go } = place;
  const forNew = scopedTo(controller, newTarget(accounts, controller));
  const gmailKept = { ...props.gmailKept, setup: begunSetup(props.gmailKept.setup, accounts) };
  const setup = useGmailSetup("integrations:gmail-steps", forNew.attempt, gmailKept.setup);

  // A connected account whose sign-in is made again, or whose key is.
  const attempt = controller.attempt?.kind === "gmail" ? controller.attempt : undefined;
  const signingIn = attempt === undefined ? undefined : accounts.find((row) => sameTarget(targetOf(row), attempt.target));
  const again = useGmailSetup("integrations:gmail-key-again", signingIn === undefined ? undefined : attempt);
  const retyping = again.steps.open && again.steps.pasting && !again.steps.keyKept;
  const [last, setLast] = useState<number | undefined>(undefined);
  const now = signingIn === undefined ? undefined : keyOf(signingIn);
  useEffect(() => {
    if (now === undefined) return;
    setLast(now);
    // Its page is the one left open when the sign-in ends, whatever was open before.
    go(now);
  }, [now, go]);
  const { reset: resetAgain } = again;
  useEffect(() => {
    if (now === undefined && !retyping) resetAgain();
  }, [now, retyping, resetAgain]);
  const alone = all.length === 1 ? accounts[0] : undefined;
  const own = signingIn ?? (retyping ? accounts.find((row) => keyOf(row) === last) : undefined);

  const first = mcpRowOf(rows, "gmail");
  const disconnect = useDisconnect({ api, kind: "gmail", rows, accounts: accounts.length > 0 || first === undefined ? all : [...all, first], controller, setup, roster, onChanged });

  // One more account than before: it is the one just signed in to, so its page opens and the steps are over.
  const ids = all.map(keyOf).join(",");
  const known = useRef<string | undefined>(undefined);
  const { reset: resetSetup } = setup;
  useEffect(() => {
    if (!props.hasData) return;
    const before = known.current?.split(",");
    known.current = ids;
    const added = before === undefined ? undefined : ids.split(",").find((id) => id !== "" && !before.includes(id));
    if (added === undefined) return;
    if (accounts.some((row) => String(keyOf(row)) === added)) resetSetup();
    // The owner is setting up another address by now: that page, and what is typed there, stays.
    const typing = open === "yahoo" ? yahoo.steps.address.trim().toLowerCase() : "";
    if (typing !== "" && all.find((row) => String(keyOf(row)) === added)?.account_address?.toLowerCase() !== typing) return;
    go(Number(added));
    // `accounts` is as old as `ids`.
  }, [ids, props.hasData, go, resetSetup]);

  // The button that began a setup is gone: the keyboard goes to the first field.
  const adding = useRef(false);
  useEffect(() => {
    if (!adding.current) return;
    adding.current = false;
    document.querySelector<HTMLElement>(`[data-testid="${IDS.gmailAddress}"]`)?.focus();
  });
  const add = () => {
    adding.current = true;
    setup.begin();
    go("new");
  };

  const { steps } = setup;
  const begun = steps.open && steps.keyKept && (gmailKept.setup !== null || forNew.attempt !== undefined);
  // Left at Google's page, with nothing to say but the two ways on: that fits in the list of accounts.
  const parked = begun && steps.said && forNew.attempt === undefined && (gmailKept.setup?.signed_in_as ?? null) === null;
  const needs = all.find((row) => mcpStateOf(row) === "expired") ?? all[0];
  // Nothing is connected: Gmail's setup when one is going on, else the choice of the service.
  const gmailGoes = steps.open || forNew.attempt !== undefined || gmailKept.pending;
  const usual: Open = gone !== undefined && all.length > 0 ? null : inProgress(forNew.attempt) ? "new" : needs === undefined ? (gmailGoes ? "gmail" : "choose") : keyOf(needs);
  const still = open === "new" ? steps.open : typeof open === "number" ? all.some((row) => keyOf(row) === open) : all.length === 0 ? open === "yahoo" || open === "choose" || open === "gmail" : open !== undefined && open !== "gmail";
  const shown = still ? open : usual;

  const former = props.former.filter((account) => account.kind === "yahoo");
  const [said, setSaid] = useState<{ readonly id: number; readonly text: string } | undefined>(undefined);
  const refused = useYahooDisconnect({
    api,
    accounts: all,
    roster,
    onGone: () => {
      setSaid(undefined);
      go(undefined);
      onChanged();
    },
  });
  /** Above the accounts, whichever page of them is shown. */
  const top = (
    <>
      {gone === undefined ? null : <Gone address={gone} any={all.length > 0} />}
      {refused.notice === undefined ? null : (
        <FailureLine report={refused.notice.report}>
          <p className="integrations-notice" data-tone="danger" role="alert" data-testid={IDS.mcpNotice}>
            {refused.notice.text}
          </p>
        </FailureLine>
      )}
      <PasswordsLeft api={api} former={former} offline={offline} onChanged={onChanged} />
    </>
  );
  const notes = <DisconnectNotes api={api} kind="gmail" disconnect={disconnect} quiet={attempt !== undefined || accounts.some((row) => row.account_address === disconnect.untold)} />;
  const shared = { ...props, kind: "gmail" as const, disconnect, gmailKept };
  const back = () => go(needs === undefined ? "choose" : keyOf(needs));
  const around = (state: string, children: ReactNode) => (
    <div className="integrations-detail" aria-label="Email" data-testid={IDS.mcp} data-kind="email" data-state={state}>
      {children}
    </div>
  );
  if (!props.hasData) return <ServicePane {...shared} row={first} controller={forNew} setup={setup} others={all} />;
  if (shown === "yahoo") {
    return around(
      "yahoo",
      <>
        <BackToAccounts onBack={back} />
        <YahooSetup
          api={api}
          setup={yahoo}
          taken={all.flatMap((row) => (row.kind === "yahoo" && mcpStateOf(row) === "connected" && typeof row.account_address === "string" ? [row.account_address] : []))}
          offline={offline}
          onLeave={back}
          onConnected={(row, renewed, here) => {
            setSaid({ id: keyOf(row), text: renewed ? "Connected again, with the same ticks." : "Connected. Nobody can use it until you tick them." });
            if (here && all.some((account) => keyOf(account) === row.id)) go(row.id);
            onChanged();
          }}
        />
      </>,
    );
  }
  if (shown === "choose") {
    const gmail = () => {
      // A setup that was begun is opened where it was left, never started over.
      if (all.length === 0) go("gmail");
      else if (begun) go("new");
      else add();
    };
    return around(
      "choose",
      <>
        {notes}
        {all.length > 0 ? null : top}
        {all.length > 0 ? <BackToAccounts onBack={back} /> : null}
        <ChooseService
          gmailBegun={begun}
          disabled={offline}
          onGmail={gmail}
          onYahoo={() => {
            yahoo.begin();
            go("yahoo");
          }}
        />
        {disconnect.question}
      </>,
    );
  }
  if (all.length === 0) return <ServicePane {...shared} row={first} controller={forNew} setup={setup} others={all} top={top} onAccounts={gmailGoes ? undefined : () => go("choose")} />;
  if (shown === "new" && !parked) return <ServicePane {...shared} row={undefined} controller={forNew} setup={setup} others={accounts} onAccounts={back} />;
  const page = alone !== undefined && !begun && gone === undefined ? alone : own;
  if (page !== undefined) {
    return <ServicePane {...shared} row={page} controller={scopedTo(controller, targetOf(page))} setup={again} others={all.filter((row) => row !== page)} top={top} onAdd={page === alone && !begun ? () => go("choose") : undefined} />;
  }

  const count = `${all.length} ${all.length === 1 ? "account" : "accounts"} connected${begun ? ", 1 being set up" : ""}`;
  const toggle = (key: number | "new") => () => go(shown === key ? null : key);
  return (
    <div className="integrations-detail" aria-label="Email" data-testid={IDS.mcp} data-kind="email" data-state="accounts">
      {notes}
      <div className="integrations-dhead">
        <ServiceTile service="email" size="big" />
        <h2>
          Email
          <span className="integrations-account">{count}</span>
        </h2>
      </div>
      {top}
      <div className="integrations-accounts" data-testid={IDS.gmailAccounts}>
        {all.map((row) => {
          const key = keyOf(row);
          const use = mcpUse(roster, row.kind, row);
          const ended = mcpStateOf(row) === "expired";
          const idle = use !== undefined && !use.unsure && use.users.length === 0;
          const text = ended ? (row.kind === "yahoo" ? "Needs a new password" : "Needs reconnecting") : use === undefined || (use.users.length === 0 && use.unsure) ? "Connected" : idle ? "Nobody can use it yet" : `${peopleText(use.users, use.total)} can use it`;
          return (
            <Account key={key} title={row.account_address ?? "Unknown account"} via={MAIL_TAG[row.kind === "yahoo" ? "yahoo" : "gmail"]} text={text} tone={ended ? "danger" : idle ? "waiting" : "ok"} open={shown === key} onToggle={toggle(key)}>
              {said?.id === key && !ended ? (
                <p className="integrations-notice" role="status" data-testid={IDS.emailSaid}>
                  {said.text}
                </p>
              ) : null}
              {row.kind === "yahoo" ? (
                <>
                  {ended ? (
                    <YahooStopped
                      row={row}
                      offline={offline}
                      onRenew={() => {
                        yahoo.begin(row);
                        go("yahoo");
                      }}
                    />
                  ) : null}
                  <Connected api={api} kind="yahoo" row={row} expired={ended} offline={offline} busy={false} controller={controller} roster={roster} rosterError={props.rosterError} several={{ onDisconnect: () => refused.ask(row) }} />
                </>
              ) : (
                <AccountBody {...props} row={row} expired={ended} onDisconnect={() => disconnect.ask(row)} />
              )}
            </Account>
          );
        })}
        {begun ? (
          <Account title={steps.address === "" ? "Unknown account" : steps.address} via={MAIL_TAG.gmail} text={inProgress(forNew.attempt) ? "Waiting for you in the browser" : "Setup not finished"} tone="waiting" open={shown === "new"} onToggle={toggle("new")}>
            <Parked {...props} gmailKept={gmailKept} setup={setup} controller={forNew} others={all} failed={disconnect.setNotice} />
          </Account>
        ) : null}
      </div>
      <AddAccount onAdd={() => go("choose")} disabled={offline} />
      {disconnect.question}
      {refused.question}
    </div>
  );
}

function Gone({ address, any }: { readonly address: string; readonly any: boolean }) {
  return (
    <div className="integrations-inband" data-tone="attention" role="status" data-testid={IDS.gmailGone}>
      <WarnGlyph />
      <span>
        <b>{`${address === "" ? "That account" : address} isn't connected any more.`}</b> {`${address === "" ? "There" : "You disconnected it, so there"} is nothing to show for it.${any ? " These are the accounts you have now." : ""}`}
      </span>
    </div>
  );
}

/** The service an account is at, beside its address. */
export const MAIL_TAG = Object.freeze({ gmail: "Gmail", yahoo: "Yahoo" });

function Account({ title, via, text, tone, open, onToggle, children }: { readonly title: string; readonly via: string; readonly text: string; readonly tone: "ok" | "waiting" | "danger"; readonly open: boolean; readonly onToggle: () => void; readonly children: ReactNode }) {
  const id = useId();
  return (
    <section className="integrations-acc" data-open={open} data-testid={IDS.gmailAccountRow}>
      <h3>
        <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>
          <ChevronGlyph />
          <span>
            <b>{title}</b> <span className="integrations-via">{via}</span>
            <span className="integrations-acc-line" data-tone={tone}>
              {tone === "ok" ? <CheckGlyph /> : <WarnGlyph />}
              {text}
            </span>
          </span>
        </button>
      </h3>
      {open ? (
        <div className="integrations-acc-body" id={id}>
          {children}
        </div>
      ) : null}
    </section>
  );
}

/** One account of several: what is wrong with it, then who can use it and its boxes. */
function AccountBody({ api, row, expired, offline, controller: all, roster, rosterError, onDisconnect }: GmailPaneProps & { readonly row: McpConnection; readonly expired: boolean; readonly onDisconnect: () => void }) {
  const controller = scopedTo(all, targetOf(row));
  const busy = inProgress(all.attempt);
  const address = row.account_address ?? "this account";
  const again = (row.can_ask ?? []).some((p) => p.again !== undefined);
  return (
    <>
      {expired ? (
        <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.mcpExpired}>
          <WarnGlyph />
          <span>
            <b>{`Google ended Studio's sign-in for ${address}.`}</b> {`This happens after a password change, after six months without use, or if you removed Studio at Google. The ticks are kept, and emails waiting to go from here stay unsent. Your other accounts still work.${again ? " This time Google also asks to manage drafts and send emails, which Studio needs before it can send." : ""}`}
          </span>
          <Button size="row" variant="primary" disabled={offline || busy} title={offline ? "Needs the kernel" : busy ? "Another connect is open. Finish or cancel it first." : undefined} onClick={() => controller.connect("gmail")} aria-label={`Reconnect ${address}`} data-testid={IDS.mcpReconnect}>
            Reconnect
          </Button>
        </div>
      ) : null}
      <Connected api={api} kind="gmail" row={row} expired={expired} offline={offline} busy={busy} controller={controller} roster={roster} rosterError={rosterError} several={{ onDisconnect }} />
    </>
  );
}

/** The account whose setup was left at Google's page. */
function Parked({ api, offline, controller, setup, gmailKept, others, failed }: GmailPaneProps & { readonly setup: GmailSetup; readonly others: readonly McpConnection[]; readonly failed: Parameters<typeof useGmailRemoval>[0]["failed"] }) {
  const { question, ...removal } = useGmailRemoval({ api, setup, kept: gmailKept, controller, others, failed });
  const blocked = offline ? "Needs the kernel" : controller.elsewhere === true || inProgress(controller.attempt) ? "Another connect is open. Finish or cancel it first." : undefined;
  return (
    <>
      <OneStepLeft setup={setup} controller={controller} blocked={blocked} removal={removal} />
      {question}
    </>
  );
}
