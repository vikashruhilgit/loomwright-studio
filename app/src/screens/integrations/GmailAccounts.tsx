// Gmail's pane (D226, `docs/design/mockups/gmail-accounts.html`): one row in Integrations' list, and every account inside it.
// With none, the first connect; with one, its page as it always was, with a line to add another; with more (or one and a
// setup that was begun), a list of the accounts, one open at a time, each with its own ticks, sign-in and Disconnect. Every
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
import { gmailAccountFromHash } from "./gmail-link";
import { AddAccount, Connected, DisconnectNotes, type McpConnectProps, type McpController, ONLY, ServicePane, inProgress, sameTarget, scopedTo, useDisconnect } from "./McpConnect";
import { INTEGRATIONS_TEST_IDS as IDS, mcpAccountsOf, mcpRowOf, mcpStateOf, mcpUse, peopleText } from "./model";
import { CheckGlyph, ChevronGlyph, ServiceTile, WarnGlyph } from "./parts";
import "./integrations.css";

// ---- Which account is open ---------------------------------------------------------------------------------

/** An account's number, or the one being added; `null` is none, `undefined` whichever needs the owner, else the first. */
type Open = number | "new" | null | undefined;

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
  const address = former.find((account) => account.kind === "gmail" && account.id === id)?.account_address;
  const again = address === undefined ? undefined : accounts.find((row) => row.account_address?.toLowerCase() === address.toLowerCase());
  return again?.id === undefined ? { open: undefined, gone: address ?? "" } : { open: again.id };
}

/** The open account, kept with the screen's step in the history; a link sets it once the connections are read. `onLink` shows Gmail's pane. */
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
  /** Every connection, as the kernel lists them. */
  readonly rows: readonly McpConnection[];
  readonly place: GmailPlace;
}

export function GmailPane(props: GmailPaneProps) {
  const { api, rows, place, controller, roster, offline, onChanged } = props;
  const accounts = mcpAccountsOf(rows, "gmail");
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
  const alone = accounts.length === 1 ? accounts[0] : undefined;
  const own = signingIn ?? (retyping ? accounts.find((row) => keyOf(row) === last) : undefined);

  const first = mcpRowOf(rows, "gmail");
  const disconnect = useDisconnect({ api, kind: "gmail", accounts: accounts.length > 0 || first === undefined ? accounts : [first], controller, setup, roster, onChanged });

  // One more account than before: it is the one just signed in to, so its page opens and the steps are over.
  const ids = accounts.map(keyOf).join(",");
  const known = useRef<string | undefined>(undefined);
  const { reset: resetSetup } = setup;
  useEffect(() => {
    if (!props.hasData) return;
    const before = known.current?.split(",");
    known.current = ids;
    const added = before === undefined ? undefined : ids.split(",").find((id) => id !== "" && !before.includes(id));
    if (added === undefined) return;
    resetSetup();
    go(Number(added));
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
  const needs = accounts.find((row) => mcpStateOf(row) === "expired") ?? accounts[0];
  const usual: Open = gone !== undefined ? null : inProgress(forNew.attempt) ? "new" : needs === undefined ? null : keyOf(needs);
  const still = open === "new" ? steps.open : typeof open === "number" ? accounts.some((row) => keyOf(row) === open) : open === null;
  const shown = still ? open : usual;

  const lost = gone === undefined ? undefined : <Gone address={gone} any={accounts.length > 0} />;
  const shared = { ...props, kind: "gmail" as const, disconnect, gmailKept };
  if (accounts.length === 0) return <ServicePane {...shared} row={first} controller={forNew} setup={setup} others={accounts} top={lost} />;
  if (shown === "new" && !parked) return <ServicePane {...shared} row={undefined} controller={forNew} setup={setup} others={accounts} onAccounts={() => go(needs === undefined ? null : keyOf(needs))} />;
  const page = alone !== undefined && !begun && gone === undefined ? alone : own;
  if (page !== undefined) {
    return <ServicePane {...shared} row={page} controller={scopedTo(controller, targetOf(page))} setup={again} others={accounts.filter((row) => row !== page)} onAdd={page === alone && !begun ? add : undefined} />;
  }

  const count = `${accounts.length} ${accounts.length === 1 ? "account" : "accounts"} connected${begun ? ", 1 being set up" : ""}`;
  const toggle = (key: number | "new") => () => go(shown === key ? null : key);
  return (
    <div className="integrations-detail" aria-label="Gmail" data-testid={IDS.mcp} data-kind="gmail" data-state="accounts">
      <DisconnectNotes api={api} kind="gmail" disconnect={disconnect} quiet={attempt !== undefined || accounts.some((row) => row.account_address === disconnect.untold)} />
      <div className="integrations-dhead">
        <ServiceTile service="gmail" size="big" />
        <h2>
          Gmail
          <span className="integrations-account">{count}</span>
        </h2>
      </div>
      {lost}
      <div className="integrations-accounts" data-testid={IDS.gmailAccounts}>
        {accounts.map((row) => {
          const key = keyOf(row);
          const use = mcpUse(roster, "gmail", row);
          const ended = mcpStateOf(row) === "expired";
          const idle = use !== undefined && !use.unsure && use.users.length === 0;
          const text = ended ? "Needs reconnecting" : use === undefined || (use.users.length === 0 && use.unsure) ? "Connected" : idle ? "Nobody can use it yet" : `${peopleText(use.users, use.total)} can use it`;
          return (
            <Account key={key} title={row.account_address ?? "Unknown account"} text={text} tone={ended ? "danger" : idle ? "waiting" : "ok"} open={shown === key} onToggle={toggle(key)}>
              <AccountBody {...props} row={row} expired={ended} onDisconnect={() => disconnect.ask(row)} />
            </Account>
          );
        })}
        {begun ? (
          <Account title={steps.address === "" ? "Unknown account" : steps.address} text={inProgress(forNew.attempt) ? "Waiting for you in the browser" : "Setup not finished"} tone="waiting" open={shown === "new"} onToggle={toggle("new")}>
            <Parked {...props} gmailKept={gmailKept} setup={setup} controller={forNew} others={accounts} failed={disconnect.setNotice} />
          </Account>
        ) : null}
      </div>
      {begun ? null : <AddAccount onAdd={add} disabled={offline} />}
      {disconnect.question}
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

function Account({ title, text, tone, open, onToggle, children }: { readonly title: string; readonly text: string; readonly tone: "ok" | "waiting" | "danger"; readonly open: boolean; readonly onToggle: () => void; readonly children: ReactNode }) {
  const id = useId();
  return (
    <section className="integrations-acc" data-open={open} data-testid={IDS.gmailAccountRow}>
      <h3>
        <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>
          <ChevronGlyph />
          <span>
            <b>{title}</b>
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
