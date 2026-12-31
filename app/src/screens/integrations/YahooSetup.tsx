// Yahoo Mail in the Email pane (D320): which service a new account is at, Yahoo's three numbered steps, a new password for an
// account Yahoo stopped accepting, Disconnect with its second half at Yahoo, and the reminder that stays until the owner says
// that half is done. Yahoo gives one person no sign-in page an app could use for mail: the owner makes a password for Studio
// on Yahoo's own page and pastes it here.
//
// The password field is UNCONTROLLED, as the token field is (`ConnectSheet.tsx`): it is read in the submit handler only and
// leaves this module in one call. It is never state, never kept with the screen, never in a message. It stays in the field
// after a refusal, because Yahoo shows a password once.
//
// The addresses are untrusted text: React text children, never markup.
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { McpConnection, McpFormerAccount, RosterEntry, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { FailureLine } from "../../components/Failure/Failure";
import type { Told } from "../../components/Failure/failure-model";
import { TextField } from "../../components/Input/Input";
import { WORDS } from "../../platform/words";
import { useKept } from "../../shell/navigation";
import { replyFailed } from "../schedules/model";
import { connectYahoo, disconnectYahoo, openExternalUrl, yahooPasswordDeleted } from "./actions";
import { ADDRESS, Stay, Step, isTaken } from "./GmailSetup";
import { INTEGRATIONS_TEST_IDS as IDS, type Reply, mcpStateOf, mcpUse, peopleText } from "./model";
import { BackGlyph, CheckGlyph, ChevronGlyph, ExternalGlyph, ServiceTile, WarnGlyph, YahooLimits } from "./parts";
import "./integrations.css";

/** Yahoo's Account Security page, where an app password is made and deleted (its help page SLN15241). The main process opens exactly this address. */
export const YAHOO_SECURITY_URL = "https://login.yahoo.com/account/security";

const NEEDS_KERNEL = "Needs the kernel";

/** Opens Yahoo's page. When the browser can't be opened, the address is shown to copy. */
function useYahooPage(api: StudioBridge): { readonly open: () => void; readonly failed: ReactNode } {
  const [failed, setFailed] = useState(false);
  return {
    open: () => void openExternalUrl(api, YAHOO_SECURITY_URL).then((shown) => setFailed(!shown)),
    failed: failed ? (
      <p role="alert" className="integrations-step-failed">
        Studio couldn&apos;t open your browser. Copy this address into it: <span className="integrations-mono">{YAHOO_SECURITY_URL}</span>
      </p>
    ) : null,
  };
}

export function BackToAccounts({ onBack }: { readonly onBack: () => void }) {
  return (
    <div>
      <Button size="row" variant="ghost" icon={<BackGlyph />} onClick={onBack} data-testid={IDS.gmailBack}>
        Email accounts
      </Button>
    </div>
  );
}

// ---- Which service -------------------------------------------------------------------------------------------

export function ChooseService({ onGmail, onYahoo, gmailBegun, disabled }: { readonly onGmail: () => void; readonly onYahoo: () => void; /** A Gmail setup waits to be finished: that one is opened. */ readonly gmailBegun: boolean; readonly disabled: boolean }) {
  const choice = (service: "gmail" | "yahoo", name: string, how: string, onClick: () => void, testId: string) => (
    <button type="button" onClick={onClick} disabled={disabled} title={disabled ? NEEDS_KERNEL : undefined} data-testid={testId}>
      <ServiceTile service={service} />
      <span>
        <b>{name}</b>
        <span className="integrations-cap">{how}</span>
      </span>
      <ChevronGlyph />
    </button>
  );
  return (
    <div className="integrations-gmail-setup" data-testid={IDS.emailChoose}>
      <div className="integrations-dhead">
        <ServiceTile service="email" size="big" />
        <h2>Add an account</h2>
      </div>
      <p className="integrations-gmail-why">Personal accounts only. A company may block this for its accounts, and Studio offers no way round that.</p>
      <div className="integrations-choices">
        {choice("gmail", "Gmail", gmailBegun ? "You began this one. Open it to finish or remove it" : "You sign in on Google's page", onGmail, IDS.emailChooseGmail)}
        {choice("yahoo", "Yahoo Mail", "With a password you make at Yahoo, just for Studio", onYahoo, IDS.emailChooseYahoo)}
      </div>
    </div>
  );
}

// ---- The steps -----------------------------------------------------------------------------------------------

/** Where the owner is. Never the password. */
interface Steps {
  readonly step: 1 | 2 | 3;
  readonly address: string;
  /** Yahoo offers this account no app password: the page that says so. */
  readonly none: boolean;
  /** The connected account that needs a new password: its address is not asked. */
  readonly renew: number | undefined;
}
const START: Steps = Object.freeze({ step: 1, address: "", none: false, renew: undefined });

export interface YahooSteps {
  readonly steps: Steps;
  readonly change: (next: Partial<Steps>) => void;
  /** `address` is connected: start afresh, unless the owner is setting up another one by now. */
  readonly finish: (address: string) => void;
  /** Begin with a new account, or with a new password for `renew`. */
  readonly begin: (renew?: McpConnection) => void;
}

export function useYahooSteps(): YahooSteps {
  const [steps, setSteps] = useKept<Steps>("integrations:yahoo-steps", START);
  return {
    steps,
    change: (next) => setSteps((before) => ({ ...before, ...next })),
    finish: (address) => setSteps((before) => (before.address.trim().toLowerCase() === address.toLowerCase() ? START : before)),
    begin: (renew) => setSteps(renew?.id === undefined ? START : { step: 2, address: renew.account_address ?? "", none: false, renew: renew.id }),
  };
}

/** What the last try ended in. `refused`: Yahoo didn't accept the password. */
type Ended = { readonly kind: "refused" } | { readonly kind: "address"; readonly text: string } | { readonly kind: "password"; readonly text: string } | { readonly kind: "failed"; readonly title: string; readonly told: Told };

const FAILED: Readonly<Record<string, readonly [string, string]>> = {
  yahoo_refused: ["Yahoo didn't let Studio sign in just now.", "It didn't say the password is wrong. Nothing was saved. Wait a few minutes and try again."],
  yahoo_unreachable: ["Studio couldn't reach Yahoo's mail server.", "Nothing was saved. Check your connection and try again."],
  yahoo_unsupported: ["Yahoo's mail server doesn't offer what Studio needs.", "Without it Studio would miss old email without a word, so nothing was saved."],
  credential_failed: [`This ${WORDS.computer}'s ${WORDS.keyStore} didn't take the password.`, "Nothing was saved. Try again."],
  keychain_failed: [`This ${WORDS.computer}'s ${WORDS.keyStore} didn't take the password.`, "Nothing was saved. Try again."],
};

function endedOf(reply: Exclude<Reply<unknown>, { readonly kind: "ok" }>): Ended {
  if (reply.kind === "refused") {
    if (reply.error === "password_refused") return { kind: "refused" };
    if (reply.error === "password_invalid") return { kind: "password", text: "That doesn't look like an app password. Copy the whole value from Yahoo's page." };
    if (reply.error === "already_connected") return { kind: "address", text: "This one is already connected." };
    if (reply.error === "address_invalid") return { kind: "address", text: "Type the whole address." };
    if (reply.error === "country_not_supported") return { kind: "address", text: "Yahoo Japan is a separate service that Studio can't connect." };
    const known = Object.hasOwn(FAILED, reply.error) ? FAILED[reply.error] : undefined;
    if (known !== undefined) return { kind: "failed", title: known[0], told: { text: known[1] } };
  }
  return { kind: "failed", title: "Yahoo Mail didn't connect.", told: replyFailed(reply, { action: "Connect Yahoo Mail", request: "POST /connectors/yahoo/connect", undone: "nothing was saved", check: "Look at the accounts here before you try again." }) };
}

export interface YahooSetupProps {
  readonly api: StudioBridge;
  readonly setup: YahooSteps;
  /** The Yahoo addresses that are connected and work. */
  readonly taken: readonly string[];
  readonly offline: boolean;
  readonly onLeave: () => void;
  /** `here`: the owner is still on these steps. */
  readonly onConnected: (connection: McpConnection, renewed: boolean, here: boolean) => void;
}

export function YahooSetup({ api, setup, taken, offline, onLeave, onConnected }: YahooSetupProps) {
  const { steps, change } = setup;
  const { step, none, renew } = steps;
  const address = steps.address.trim();
  const page = useYahooPage(api);
  const password = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const alive = useRef(true);
  const [ended, setEnded] = useState<Ended | undefined>(undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const root = useRef<HTMLDivElement>(null);
  const shown = useRef("");
  const at = `${step}${none ? "none" : ""}`;
  // The button that moved the steps on is gone: the keyboard goes to what opened.
  useEffect(() => {
    if (shown.current === at) return;
    shown.current = at;
    root.current?.querySelector<HTMLElement>('[data-state="now"] input, [data-state="now"] .btn, [data-first]')?.focus();
  }, [at]);

  const say = (event: FormEvent) => {
    event.preventDefault();
    if (!ADDRESS.test(address)) return setEnded({ kind: "address", text: address === "" ? "Type your Yahoo address first." : "Type the whole address." });
    if (isTaken(taken, address)) return setEnded({ kind: "address", text: "This one is already connected." });
    setEnded(undefined);
    change({ address, step: 2 });
  };
  const connect = async (event: FormEvent) => {
    event.preventDefault();
    if (running.current || offline) return;
    const typed = password.current?.value.trim() ?? "";
    if (typed === "") return setEnded({ kind: "password", text: "Paste the app password here." });
    running.current = true;
    setBusy(true);
    setEnded(undefined);
    const reply = await connectYahoo(api, renew === undefined ? { address, password: typed } : { connection: renew, password: typed });
    running.current = false;
    if (reply.kind === "ok") {
      // Told even when the owner looks at another service now: the accounts are read again.
      setup.finish(address);
      onConnected(reply.body.connection, reply.body.renewed, alive.current);
      return;
    }
    if (!alive.current) return;
    setBusy(false);
    const next = endedOf(reply);
    setEnded(next);
    if (next.kind === "address" && renew === undefined) change({ step: 1 });
    else password.current?.focus();
  };

  if (none) {
    return (
      <div ref={root} className="integrations-gmail-setup" data-testid={IDS.yahooMissing}>
        <div className="integrations-dhead">
          <ServiceTile service="yahoo" size="big" />
          <h2>Yahoo isn&apos;t offering one</h2>
        </div>
        <div className="integrations-inband" data-tone="attention">
          <WarnGlyph />
          <span>
            <b>
              Studio can&apos;t connect <span className="integrations-break">{address}</span> without an app password.
            </b>{" "}
            Yahoo doesn&apos;t give one to every account, and doesn&apos;t say why. Its support can&apos;t change that.
          </span>
        </div>
        <section>
          <h3>What you can try</h3>
          <ul className="integrations-facts">
            <li>
              <CheckGlyph />
              <span>Use the browser where you have been signed in to Yahoo for several days.</span>
            </li>
            <li>
              <CheckGlyph />
              <span>Don&apos;t use a private window.</span>
            </li>
          </ul>
          <p className="integrations-gmail-why">Don&apos;t paste your normal Yahoo password instead. Studio only asks for one made for it.</p>
        </section>
        <div className="integrations-actions" data-align="start">
          <Button variant="primary" onClick={() => change({ none: false })} data-first="" data-testid={IDS.yahooLookAgain}>
            Look again
          </Button>
          <Button variant="secondary" onClick={onLeave} data-testid={IDS.yahooLeave}>
            Leave Yahoo for now
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div ref={root} className="integrations-gmail-setup" data-testid={IDS.yahooSetup} data-step={step}>
      <div className="integrations-dhead">
        <ServiceTile service="yahoo" size="big" />
        <h2>{renew === undefined ? "Set up Yahoo Mail" : "A new password for Yahoo Mail"}</h2>
        <span className="integrations-spacer" />
        <Button size="row" variant="secondary" disabled={busy} onClick={onLeave} data-testid={IDS.yahooLeave}>
          Not now
        </Button>
      </div>
      {step === 1 ? (
        <p className="integrations-gmail-why">Three short steps, done once.</p>
      ) : (
        <div className="integrations-gmail-for" data-testid={IDS.gmailFor}>
          <span>
            Setting up <b className="integrations-address">{address}</b>
          </span>
          {renew !== undefined ? null : (
            <Button
              size="row"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setEnded(undefined);
                change({ step: 1 });
              }}
              data-testid={IDS.yahooChangeAddress}
            >
              Change
            </Button>
          )}
        </div>
      )}
      <ol className="integrations-gmail-steps">
        <Step number={1} of={3} current={step} title="Say which Yahoo account this is" done="Everything below is for this account.">
          <form className="integrations-step-form" onSubmit={say} noValidate>
            <TextField
              type="email"
              label="Yahoo address"
              hint="The account you want Studio to use."
              {...(ended?.kind === "address" ? { error: ended.text } : {})}
              placeholder="you@yahoo.com"
              value={steps.address}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setEnded(undefined);
                change({ address: event.target.value });
              }}
              data-testid={IDS.yahooAddress}
            />
            <p className="integrations-cap">Use a personal account only.</p>
            <div className="integrations-actions" data-align="start">
              <Button type="submit" variant="primary" data-testid={IDS.yahooAddressNext}>
                Continue
              </Button>
            </div>
          </form>
        </Step>
        <Step number={2} of={3} current={step} title="Make a password for Studio at Yahoo" done="Done on Yahoo's page.">
          <p>
            Yahoo calls it an app password. On its page, signed in as <b className="integrations-address">{address}</b>:
          </p>
          <ol className="integrations-step-list">
            <li>Find “External connections” and press Create app password.</li>
            <li>Type a name, such as Studio.</li>
            <li>Press Generate password and copy it.</li>
          </ol>
          {page.failed}
          <div className="integrations-actions" data-align="start">
            <Button variant="primary" icon={<ExternalGlyph />} onClick={page.open} data-testid={IDS.yahooOpenPage}>
              Open Yahoo&apos;s page
            </Button>
            <Button variant="secondary" onClick={() => change({ step: 3 })} data-testid={IDS.yahooHaveIt}>
              I have it
            </Button>
          </div>
          <div>
            <button type="button" className="integrations-link integrations-plain-link" onClick={() => change({ none: true })}>
              There is no “Create app password”
            </button>
          </div>
        </Step>
        <Step number={3} of={3} current={step} title="Paste it here" done="">
          <form className="integrations-step-form" onSubmit={(event) => void connect(event)} noValidate>
            {ended?.kind === "refused" ? (
              <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.yahooFailed}>
                <WarnGlyph />
                <span>
                  <b>Yahoo didn&apos;t accept that password.</b> Nothing was saved. Copy it again, or make a new one. It isn&apos;t your normal Yahoo password.
                </span>
              </div>
            ) : ended?.kind === "failed" || (ended?.kind === "address" && renew !== undefined) ? (
              <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.yahooFailed}>
                <WarnGlyph />
                <FailureLine report={ended.kind === "failed" ? ended.told.report : undefined}>
                  <span>
                    <b>{ended.kind === "failed" ? ended.title : "Nothing was saved."}</b> {ended.kind === "failed" ? ended.told.text : ended.text}
                  </span>
                </FailureLine>
              </div>
            ) : null}
            <TextField
              ref={password}
              type="password"
              label="App password"
              hint={`Kept in this ${WORDS.computer}'s ${WORDS.keyStore}. Never shown again.`}
              {...(ended?.kind === "password" ? { error: ended.text } : {})}
              readOnly={busy}
              autoComplete="off"
              spellCheck={false}
              onChange={() => {
                if (ended !== undefined) setEnded(undefined);
              }}
              data-testid={IDS.yahooPassword}
            />
            <YahooLimits />
            <div className="integrations-actions" data-align="start">
              <Button type="submit" variant="primary" loading={busy} disabled={offline} title={offline ? NEEDS_KERNEL : undefined} data-testid={IDS.yahooConnect}>
                {ended === undefined ? "Connect" : "Try again"}
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setEnded(undefined);
                  change({ step: 2 });
                }}
              >
                Back
              </Button>
            </div>
            <p className="integrations-cap" role="status">
              {busy ? "Signing in to Yahoo once, to check the password…" : "Studio signs in once to check the password. It reads no email."}
            </p>
          </form>
        </Step>
      </ol>
    </div>
  );
}

// ---- A connected account --------------------------------------------------------------------------------------

/** Yahoo stopped accepting the password. */
export function YahooStopped({ row, offline, onRenew }: { readonly row: McpConnection; readonly offline: boolean; readonly onRenew: () => void }) {
  return (
    <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.mcpExpired}>
      <WarnGlyph />
      <span>
        <b>
          Yahoo no longer accepts Studio&apos;s password for <span className="integrations-break">{row.account_address ?? "this account"}</span>.
        </b>{" "}
        Make a new one to go on. Ticks are kept, and emails waiting to go from here stay unsent.
      </span>
      <Button size="row" variant="primary" disabled={offline} title={offline ? NEEDS_KERNEL : undefined} onClick={onRenew} data-testid={IDS.mcpReconnect}>
        Paste a new password
      </Button>
    </div>
  );
}

export interface YahooDisconnect {
  readonly ask: (row: McpConnection) => void;
  readonly question: ReactNode;
  readonly notice: Told | undefined;
}

export function useYahooDisconnect({ api, accounts, roster, onGone }: { readonly api: StudioBridge; readonly accounts: readonly McpConnection[]; readonly roster: readonly RosterEntry[] | undefined; readonly onGone: () => void }): YahooDisconnect {
  const [asked, setAsked] = useState<number | undefined>(undefined);
  const [notice, setNotice] = useState<Told | undefined>(undefined);
  const running = useRef(false);
  const row = asked === undefined ? undefined : accounts.find((account) => account.kind === "yahoo" && account.id === asked);
  const there = row !== undefined;
  useEffect(() => {
    if (asked !== undefined && !there) setAsked(undefined);
  }, [asked, there]);
  // `Dialog`'s confirm kind ignores Escape, as in the other panes' confirms.
  useEffect(() => {
    if (!there) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setAsked(undefined);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [there]);

  const confirm = async () => {
    if (running.current || row?.id === undefined) return;
    running.current = true;
    const reply = await disconnectYahoo(api, row.id);
    running.current = false;
    setAsked(undefined);
    if (reply.kind !== "ok") {
      return setNotice(replyFailed(reply, { action: "Disconnect Yahoo Mail", request: "POST /connectors/yahoo/disconnect", undone: "nothing was disconnected", check: "Look at the account here before you press it again." }));
    }
    const kept = (reply.body.grants?.not_cleared ?? []).map((id) => roster?.find((agent) => agent.id === id)?.display_name ?? id);
    setNotice(kept.length === 0 ? undefined : { text: `${row.account_address ?? "The account"} is disconnected, but Studio couldn't clear the ticks of ${kept.join(", ")}: their settings file can't be read. Check them before you connect again.` });
    onGone();
  };

  const users = mcpUse(roster, "yahoo", row);
  const address = row?.account_address ?? "this account";
  const question =
    row === undefined ? null : (
      <Dialog
        kind="confirm"
        wide
        title={`Disconnect ${address}?`}
        description={`${users === undefined ? "Its ticks are cleared. " : users.users.length === 0 ? "" : `${peopleText(users.users, users.total)} can't use this mailbox any more, and its ticks are cleared. `}Emails waiting to go from it are not sent. Drafts stay in the mailbox.`}
        action={{ label: "Disconnect", onAction: () => void confirm() }}
        cancelLabel="Cancel"
        onCancel={() => setAsked(undefined)}
      >
        <div className="integrations-confirm-more" data-testid={IDS.mcpDisconnectConfirm}>
          <p>
            <b>Then delete the password at Yahoo.</b> {`Studio removes it from this ${WORDS.computer} now, but only you can delete it at Yahoo. Until then it still works for anyone who has it.`}
          </p>
          <Stay accounts={accounts.filter((account) => account !== row && mcpStateOf(account) !== "none")} />
        </div>
      </Dialog>
    );
  return { ask: (account) => setAsked(account.id), question, notice };
}

/** The second half of a disconnect. It stays until the owner says it is done: Studio can't see whether the password is gone at Yahoo. */
export function PasswordsLeft({ api, former, offline, onChanged }: { readonly api: StudioBridge; readonly former: readonly McpFormerAccount[]; readonly offline: boolean; readonly onChanged: () => void }) {
  const page = useYahooPage(api);
  const [busy, setBusy] = useState<number | undefined>(undefined);
  const [failed, setFailed] = useState<Told | undefined>(undefined);
  const deleted = async (id: number) => {
    if (busy !== undefined) return;
    setBusy(id);
    const reply = await yahooPasswordDeleted(api, id);
    setBusy(undefined);
    setFailed(reply.kind === "ok" ? undefined : replyFailed(reply, { action: "Say the Yahoo password is deleted", request: "POST /connectors/yahoo/password-deleted", undone: "the reminder stays", check: "Press it again if the reminder is still here." }));
    onChanged();
  };
  return (
    <>
      {former.map(({ id, account_address: address }) => (
        <div key={id} className="integrations-inband" data-tone="attention" data-testid={IDS.yahooLeft}>
          <WarnGlyph />
          <div>
            <p>
              <b>One thing left: delete Studio&apos;s password at Yahoo.</b> It is gone from this {WORDS.computer}, but Yahoo keeps it valid for <span className="integrations-break">{address}</span> until you delete it on the Account Security page.
            </p>
            {page.failed}
            <div className="integrations-actions" data-align="start">
              <Button size="row" variant="primary" icon={<ExternalGlyph />} onClick={page.open}>
                Open Yahoo&apos;s page
              </Button>
              <Button size="row" variant="secondary" loading={busy === id} disabled={offline || busy !== undefined} title={offline ? NEEDS_KERNEL : undefined} onClick={() => void deleted(id)} aria-label={`I deleted the password of ${address}`} data-testid={IDS.yahooDeleted}>
                I deleted it
              </Button>
            </div>
          </div>
        </div>
      ))}
      {failed === undefined ? null : (
        <FailureLine report={failed.report}>
          <p className="integrations-notice" data-tone="danger" role="alert">
            {failed.text}
          </p>
        </FailureLine>
      )}
    </>
  );
}
