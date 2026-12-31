// Gmail's first connect (D212, D226, `docs/design/mockups/gmail-accounts.html`): four numbered steps, done once and in order,
// with one open at a time. 1. Say which Gmail this is. 2. Make its key at Google. 3. Type the key's two values here. 4. Allow
// Studio on Google's page. A done step folds to a tick and a later one shows only its name. The address stays in view: a key
// works only for the account that made it, and neither the key nor Google's error says which one that is.
//
// The connect itself is `useMcpConnect`'s, like every other service's: step 3 sends the two values and the address with the
// connect call, and the kernel keeps them once its window is open. So after a sign-in the owner did not finish, step 4
// connects with nothing typed again, also after a restart. The kernel says that such a setup exists (`useGmailKept`), and the
// pane then shows it with its two ways on: continue, or remove it. A key kept before Studio asked has no address: it is asked for.
//
// Google Calendar's first connect without Gmail's key (D265, `./CalendarSetup.tsx`) is the same four steps, with the words of `WORDS_FOR`.
//
// The client secret field is UNCONTROLLED, as the token field is (`ConnectSheet.tsx`): it is read in the submit handler only
// and leaves this module in one call. It is never state, never kept, never in a message. It stays in the field while a
// connect is refused before Google's page opened, because Google shows a secret once.
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { McpConnection, McpSetup, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { TextField } from "../../components/Input/Input";
import { useKept } from "../../shell/navigation";
import { openExternalUrl, readMcpSetup, removeMcpSetup } from "./actions";
import { closesAtText } from "./app-setup";
import type { McpAttempt, McpController } from "./McpConnect";
import { type GoogleKind, INTEGRATIONS_TEST_IDS as IDS, MCP_VENDORS, mcpRefusalCopy } from "./model";
import { BoxGlyph, CheckGlyph, ChevronGlyph, ConnectFact, ExternalGlyph, LockGlyph, ServiceTile, WarnGlyph } from "./parts";
import "./integrations.css";
import { WORDS } from "../../platform/words";
import { FailureInfo } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

/**
 * Google's page that makes a key for one person's own use ("Personal mode", its Gmail server guide): a desktop client for an
 * agent. The main process opens exactly this address (`electron/open-external.ts`).
 */
export const GOOGLE_KEY_URL = "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true";

const CLIENT_ID_END = ".apps.googleusercontent.com";

/** What the steps say for each service. */
const WORDS_FOR: Readonly<Record<GoogleKind, { readonly which: string; readonly field: string; readonly hint: string; readonly gets: string; readonly allow: string; readonly nobody: string; readonly never: string; readonly later: string }>> = {
  gmail: {
    which: "Gmail",
    field: "Gmail address",
    hint: "The account you want Studio to use.",
    gets: "the email permissions",
    allow: "Google asks you to allow reading email and writing drafts. Leave both ticked. It isn't asked to let Studio send.",
    nobody: "Nobody can read any email yet.",
    never: "No sign-in was finished, so no email was ever read.",
    later: "this Gmail",
  },
  google_calendar: {
    which: "Google account",
    field: "Google account",
    hint: "The account whose calendar you want Studio to read.",
    gets: "the calendar permission",
    allow: "Google asks you to allow “View events on all your calendars”. Leave it ticked. Google words it that way for any reading. Studio reads only your main calendar.",
    nobody: "Nobody can read the calendar yet.",
    never: "No sign-in was finished, so the calendar was never read.",
    later: "the calendar",
  },
};

/** Where the owner is in the steps. Never the secret. */
interface Steps {
  /** The steps are shown (else the start page). */
  readonly open: boolean;
  /** What the owner typed as the account, and whether step 1 is done with it. */
  readonly address: string;
  readonly said: boolean;
  /** Google's page was opened from step 2. */
  readonly visited: boolean;
  /** Step 2 is done: the two values are typed next. */
  readonly pasting: boolean;
  /** The kernel has the two values: a window opened with them. */
  readonly keyKept: boolean;
  readonly clientId: string;
  /** D265: the key is Gmail's, which the kernel copies: it was never typed here. */
  readonly borrowed: boolean;
}

const START: Steps = { open: false, address: "", said: false, visited: false, pasting: false, keyKept: false, clientId: "", borrowed: false };

/** The kernel's refusals that are about the two values: step 3 shows them, and the values are typed again. */
export const KEY_CODES: ReadonlySet<string> = new Set(["client_id_invalid", "client_secret_invalid", "client_rejected"]);

function refusedCode(attempt: McpAttempt | undefined): string | undefined {
  return attempt?.phase.kind === "refused" && attempt.phase.refusal.kind === "code" ? attempt.phase.refusal.code : undefined;
}

/** What the kernel keeps of a setup, and an attempt, say about the steps: a window that opened means the key is kept, a refused key that it is not. */
export function stepsAfter(before: Steps, attempt: McpAttempt | undefined, kept?: McpSetup | null): Steps {
  const steps: Steps = kept === undefined || kept === null || before.open ? before : { ...START, open: true, keyKept: true, address: kept.account_address ?? "", said: kept.account_address !== null };
  if (attempt === undefined || attempt.phase.kind === "starting") return steps;
  if (attempt.phase.kind === "waiting") return steps.open && steps.keyKept ? steps : { ...steps, open: true, keyKept: true };
  const code = refusedCode(attempt);
  if (code === "client_required") return { ...steps, open: true, keyKept: false, borrowed: false };
  if (code === "account_address_invalid") return { ...steps, open: true, said: false };
  if (code !== undefined && KEY_CODES.has(code)) return { ...steps, open: true, pasting: true, keyKept: false, borrowed: false };
  return steps.open ? steps : { ...steps, open: true };
}

export interface GmailKept {
  /** The unfinished setup, `null` for none, `undefined` while unknown (not read yet, or unreadable). */
  readonly setup: McpSetup | null | undefined;
  /** The first answer is still out: whether there is one can't be said yet. */
  readonly pending: boolean;
  /** It was removed: nothing is kept, whatever an answer still on its way says. */
  readonly gone: () => void;
}

/** The setup the kernel keeps, read while `wanted` and again whenever `at` changes (where an attempt is). */
export function useGmailKept(api: StudioBridge, wanted: boolean, at: string, kind: GoogleKind = "gmail"): GmailKept {
  const [read, setRead] = useState<{ readonly setup: McpSetup | null | undefined } | undefined>(undefined);
  const asked = useRef(0);
  useEffect(() => {
    if (!wanted) return setRead(undefined);
    const ask = ++asked.current;
    void readMcpSetup(api, kind).then((reply) => {
      if (asked.current !== ask) return;
      setRead({ setup: reply.kind === "ok" ? reply.body.setup : undefined });
    });
    return () => {
      asked.current += 1;
    };
  }, [api, wanted, at, kind]);
  const gone = useCallback(() => {
    asked.current += 1;
    setRead({ setup: null });
  }, []);
  return { setup: wanted ? read?.setup : undefined, pending: wanted && read === undefined, gone };
}

export interface GmailSetup {
  readonly kind: GoogleKind;
  readonly steps: Steps;
  readonly change: (next: Partial<Steps>) => void;
  readonly reset: () => void;
  /** Start at step 1, with nothing kept from an earlier setup. */
  readonly begin: () => void;
}

/** No steps: every other service connects without them. */
export const NO_SETUP: GmailSetup = Object.freeze({ kind: "gmail", steps: START, change: () => {}, reset: () => {}, begin: () => {} });

/** The steps of one setup, kept under `key`: a new account's, or a connected account's whose key is made again. */
export function useGmailSetup(key: "integrations:gmail-steps" | "integrations:gmail-key-again" | "integrations:calendar-steps", attempt: McpAttempt | undefined, unfinished?: McpSetup | null, kind: GoogleKind = "gmail"): GmailSetup {
  const [kept, setKept] = useKept<Steps>(key, START);
  const steps = stepsAfter(kept, attempt, unfinished);
  useEffect(() => {
    setKept((before) => stepsAfter(before, attempt, unfinished));
  }, [attempt, unfinished, setKept]);
  const reset = useCallback(() => setKept(START), [setKept]);
  return { kind, steps, change: (next) => setKept((before) => ({ ...stepsAfter(before, attempt, unfinished), ...next })), reset, begin: useCallback(() => setKept({ ...START, open: true }), [setKept]) };
}

/** Undoing a setup: the question first, or at once for "make a new key", whose button says so. */
export interface GmailRemoval {
  readonly ask: () => void;
  readonly newKey: () => void;
  readonly busy: boolean;
}

export interface GmailSetupProps {
  readonly api: StudioBridge;
  readonly setup: GmailSetup;
  readonly attempt: McpAttempt | undefined;
  readonly controller: McpController;
  /** Connect can't be pressed now (the kernel is away, another service's connect is open), and why. */
  readonly blocked: string | undefined;
  /** The account a connection already has (its key is made again): it is not asked for. */
  readonly mailbox: string | undefined;
  readonly removal: GmailRemoval;
  /** The addresses already connected: none of them is set up twice (D226). */
  readonly taken: readonly string[];
}

/** The start page before the steps: what it gives and what to know. */
export function GmailStart({ attempt, controller, blocked }: Pick<GmailSetupProps, "attempt" | "controller" | "blocked">) {
  const starting = attempt?.phase.kind === "starting";
  return (
    <div className="integrations-empty">
      <ServiceTile service="gmail" size="big" />
      <h2>Connect Gmail</h2>
      <p>Let your crew search and read your email, and write drafts for you.</p>
      <ul className="integrations-facts">
        <ConnectFact glyph={<LockGlyph />}>You sign in on Google&apos;s own page. Studio never sees your password.</ConnectFact>
        <ConnectFact glyph={<BoxGlyph />}>Nobody can use it until you say who. Everyone starts with nothing.</ConnectFact>
        <ConnectFact glyph={<CheckGlyph />}>Studio can&apos;t delete or forward email. It can send only if you allow that later, and it asks you about every email.</ConnectFact>
        <ConnectFact glyph={<WarnGlyph />}>The first time takes four short steps. Use your own Gmail, not a work one.</ConnectFact>
      </ul>
      <Button variant="primary" disabled={blocked !== undefined || starting} title={blocked} onClick={() => controller.connect("gmail")} data-testid={IDS.mcpConnect}>
        {starting ? "Starting…" : "Connect Gmail"}
      </Button>
      <p className="integrations-cap">Reading Gmail in the Outlook app? Connect it here too: that mail is still kept at Google. Studio works fine without this.</p>
    </div>
  );
}

export function Step({ number, of = 4, current, title, done, children }: { readonly number: number; /** How many steps there are. */ readonly of?: number; readonly current: number; readonly title: string; readonly done: string; readonly children: ReactNode }) {
  const state = number < current ? "done" : number === current ? "now" : "next";
  return (
    <li data-state={state} data-testid={IDS.gmailStep} aria-current={state === "now" ? "step" : undefined}>
      <span className="integrations-step-mark" aria-hidden="true">
        {state === "done" ? <CheckGlyph /> : number}
      </span>
      <div>
        <h3>
          <span className="integrations-sr-only">{`Step ${number} of ${of}${state === "done" ? ", done" : ""}: `}</span>
          {title}
        </h3>
        {state === "now" ? children : state === "done" ? <p className="integrations-cap">{done}</p> : null}
      </div>
    </li>
  );
}

/** What the owner typed as an address, checked as the kernel checks it (and for a dot, so a name cut short is caught). */
export const ADDRESS = /^[^\s@<>"',;\\]+@[^\s@<>"',;\\]+\.[^\s@<>"',;\\]+$/;

/** The accounts that go on as they are, in the question before one is taken away. */
export function Stay({ accounts }: { readonly accounts: readonly McpConnection[] }) {
  const names = accounts.map((account) => account.account_address ?? "Your other account");
  if (names.length === 0) return null;
  return (
    <p>
      <b>{`${[names.slice(0, -1).join(", "), names.at(-1)].filter((part) => part !== "").join(" and ")} ${names.length > 1 ? "stay" : "stays"} connected,`}</b> with the same ticks.
    </p>
  );
}

export const isTaken = (taken: readonly string[], address: string): boolean => taken.some((other) => other.toLowerCase() === address.toLowerCase());

/** Which Gmail this is: step 1, and what is asked about a key kept before Studio asked. */
function WhichAccount({ setup, attempt, blocked, taken, onSaid, children }: Pick<GmailSetupProps, "setup" | "attempt" | "blocked" | "taken"> & { readonly onSaid: (address: string) => void; readonly children?: ReactNode }) {
  const [problem, setProblem] = useState<string | undefined>(refusedCode(attempt) === "account_address_invalid" ? "That isn't an email address Studio can use." : undefined);
  const words = WORDS_FOR[setup.kind];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (blocked !== undefined) return;
    const address = setup.steps.address.trim();
    if (!ADDRESS.test(address)) return setProblem(address === "" ? `Type the ${words.field === "Gmail address" ? words.field : "account's address"} first.` : "Type the whole address, such as name@gmail.com.");
    if (isTaken(taken, address)) return setProblem(`${address} is already connected. Open it to change who can use it.`);
    onSaid(address);
  };
  return (
    <form className="integrations-step-form" onSubmit={submit} noValidate>
      <TextField
        type="email"
        label={words.field}
        hint={words.hint}
        error={problem}
        value={setup.steps.address}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          setProblem(undefined);
          setup.change({ address: event.target.value });
        }}
        data-testid={IDS.gmailAddress}
      />
      <p className="integrations-cap">Use a personal account only. A company may block this for its accounts, and Studio offers no way round that.</p>
      <div className="integrations-actions" data-align="start">
        <Button type="submit" variant="primary" disabled={blocked !== undefined} title={blocked} data-testid={IDS.gmailAddressNext}>
          Continue
        </Button>
        {children}
      </div>
    </form>
  );
}

function OpenPage({ api, setup, address }: Pick<GmailSetupProps, "api" | "setup"> & { readonly address: string }) {
  const { visited } = setup.steps;
  const [failed, setFailed] = useState(false);
  const open = () => {
    void openExternalUrl(api, GOOGLE_KEY_URL).then((shown) => {
      setFailed(!shown);
      if (shown) setup.change({ visited: true });
    });
  };
  return (
    <>
      <p>
        On Google&apos;s page, check the round picture at the top right. It must be {address === "" ? "the account you want to connect" : <b className="integrations-address">{address}</b>}: the key works only for the account that makes it. Switch account there if it isn&apos;t. Then:
      </p>
      <ul className="integrations-step-list">
        <li>Give it a name, such as LW Studio.</li>
        <li>Leave “Use this client for an AI-powered agent” ticked.</li>
        <li>Accept Google&apos;s terms and press Continue.</li>
        <li>Keep the page open. It shows a client ID and a client secret, and the secret only once.</li>
      </ul>
      {failed ? (
        <p role="alert" className="integrations-step-failed">
          Studio couldn&apos;t open your browser. Copy this address into it: <span className="integrations-mono">{GOOGLE_KEY_URL}</span>
        </p>
      ) : null}
      <div className="integrations-actions" data-align="start">
        <Button variant={visited ? "secondary" : "primary"} icon={<ExternalGlyph />} onClick={open} data-testid={IDS.gmailOpenKeyPage}>
          {visited ? "Open Google's page again" : "Open Google's page"}
        </Button>
        <Button variant={visited || failed ? "primary" : "ghost"} onClick={() => setup.change({ pasting: true })} data-testid={IDS.gmailHaveKey}>
          {visited || failed ? "I have both values" : "I already have both values"}
        </Button>
      </div>
      <p className="integrations-cap">Google&apos;s page also switches on its other Workspace services for this key. Studio still gets only {WORDS_FOR[setup.kind].gets} you allow in step 4.</p>
    </>
  );
}

function PasteKey({ setup, attempt, controller, blocked, address }: Pick<GmailSetupProps, "setup" | "attempt" | "controller" | "blocked"> & { readonly address: string }) {
  const secret = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<{ readonly field: "id" | "secret"; readonly text: string } | undefined>(undefined);
  const busy = attempt?.phase.kind === "starting";
  const code = refusedCode(attempt);
  const idError = problem?.field === "id" ? problem.text : code === "client_id_invalid" ? "That isn't a Google client ID. Copy the whole value." : undefined;
  const secretError = problem?.field === "secret" ? problem.text : code === "client_secret_invalid" ? "That doesn't look like a client secret. Copy the whole value." : code === "client_rejected" ? "Not accepted. Paste it again." : undefined;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || blocked !== undefined) return;
    const id = setup.steps.clientId.trim();
    const value = secret.current?.value.trim() ?? "";
    if (!id.endsWith(CLIENT_ID_END)) return setProblem({ field: "id", text: id === "" ? "Paste the client ID here." : `A client ID ends in ${CLIENT_ID_END}` });
    if (value === "") return setProblem({ field: "secret", text: "Paste the client secret here." });
    setProblem(undefined);
    controller.connect(setup.kind, { client_id: id, client_secret: value, ...(address === "" ? {} : { account_address: address }) });
  };
  const edited = () => {
    setProblem(undefined);
    if (code !== undefined && KEY_CODES.has(code)) controller.dismiss();
  };
  return (
    <form className="integrations-step-form" onSubmit={submit} noValidate>
      <TextField
        label="Client ID"
        hint={`Ends in ${CLIENT_ID_END}`}
        error={idError}
        value={setup.steps.clientId}
        disabled={busy}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          setup.change({ clientId: event.target.value });
          edited();
        }}
        data-testid={IDS.gmailClientId}
      />
      <TextField
        ref={secret}
        type="password"
        label="Client secret"
        hint={`Google shows it once. Studio keeps it in this ${WORDS.computer}'s ${WORDS.keyStore}.`}
        error={secretError}
        disabled={busy}
        autoComplete="off"
        spellCheck={false}
        onChange={edited}
        data-testid={IDS.gmailClientSecret}
      />
      <div className="integrations-actions" data-align="start">
        <Button type="submit" variant="primary" disabled={busy || blocked !== undefined} title={blocked} data-testid={IDS.gmailContinue}>
          {busy ? "Opening Google…" : "Continue to Google"}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => setup.change({ pasting: false })} data-testid={IDS.gmailBackToPage}>
          Back to step 2
        </Button>
      </div>
    </form>
  );
}

/** Google's own error for a key used with another account than the one that made it, in plain words, beside the two ways out. */
export function Mismatch({ address, controller, removal }: { readonly address: string; readonly controller: McpController; readonly removal: GmailRemoval }) {
  return (
    <details className="integrations-more-fold" data-testid={IDS.gmailMismatch}>
      <summary>
        <ChevronGlyph />
        Google shows “client_user_mismatch”?
      </summary>
      <div className="integrations-mismatch">
        <p>One Google account made this key, and a different one was chosen just now. A key works only for the account that made it.</p>
        <div>
          <b>You chose the wrong account</b>
          <p>{address === "" ? "Open Google again and choose the account you made the key with." : `Open Google again and choose ${address}.`}</p>
          <Button size="row" variant="secondary" icon={<ExternalGlyph />} onClick={controller.reopen}>
            Open Google again
          </Button>
        </div>
        <div>
          <b>The key was made with another account</b>
          <p>Check the round picture on Google&apos;s page before you make the new one.</p>
          <Button size="row" variant="secondary" disabled={removal.busy} onClick={removal.newKey} data-testid={IDS.gmailNewKey}>
            Remove this key and make a new one
          </Button>
        </div>
      </div>
    </details>
  );
}

function Allow({ setup, attempt, controller, blocked, address, removal }: Pick<GmailSetupProps, "setup" | "attempt" | "controller" | "blocked" | "removal"> & { readonly address: string }) {
  const waiting = attempt?.phase.kind === "waiting" ? attempt.phase : undefined;
  const busy = attempt?.phase.kind === "starting";
  if (waiting === undefined) {
    return (
      <>
        <p>{WORDS_FOR[setup.kind].allow}</p>
        <div className="integrations-actions" data-align="start">
          <Button variant="primary" disabled={busy || blocked !== undefined} title={blocked} onClick={() => controller.connect(setup.kind)} data-testid={IDS.gmailContinue}>
            {busy ? "Opening Google…" : "Continue to Google"}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => setup.change({ keyKept: false, pasting: true })} data-testid={IDS.gmailChangeKey}>
            Change the two values
          </Button>
        </div>
      </>
    );
  }
  const closes = closesAtText(waiting.expiresAt);
  return (
    <div data-testid={IDS.mcpWait} data-phase="waiting" data-expires-at={waiting.expiresAt} className="integrations-step-wait">
      <p>
        Google&apos;s page is open in your browser. Choose {address === "" ? "the account you made the key with" : <b className="integrations-address">{address}</b>}, leave both permissions ticked and allow them, then come back.
      </p>
      <p role="status" className="integrations-cap">
        <span className="integrations-dot" data-state="working" aria-hidden="true" /> Waiting for Google.{closes === undefined ? "" : ` This closes at ${closes}.`}
      </p>
      <div className="integrations-actions" data-align="start">
        <Button variant="secondary" icon={<ExternalGlyph />} onClick={controller.reopen} data-testid={IDS.mcpOpenAgain}>
          Open Google again
        </Button>
        <Button variant="secondary" onClick={controller.cancel} data-testid={IDS.mcpCancel}>
          Stop, and keep the key
        </Button>
      </div>
      <Mismatch address={address} controller={controller} removal={removal} />
    </div>
  );
}

/** The band for a connect that ended refused; nothing for what a field says itself, or for a key that was never given. */
export function RefusedBand({ attempt, also = "" }: Pick<GmailSetupProps, "attempt"> & { /** Said after the refusal's own words. */ readonly also?: string }) {
  const refused = attempt?.phase.kind === "refused" ? attempt.phase : undefined;
  const code = refusedCode(attempt);
  const quiet = (code === "client_required" && attempt?.kind === "gmail") || code === "client_id_invalid" || code === "client_secret_invalid" || code === "account_address_invalid";
  if (attempt === undefined || refused === undefined || quiet) return null;
  const copy = mcpRefusalCopy(attempt.kind, refused.refusal, refused.missing);
  return (
    <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.mcpRefused} data-refusal={code ?? refused.refusal.kind}>
      <WarnGlyph />
      <span>
        <b>{copy.title}.</b> {copy.text}
        {also === "" ? null : ` ${also}`}
      </span>
      {refused.refusal.kind === "unanswered" ? <FailureInfo report={refused.refusal.failure.report} /> : null}
    </div>
  );
}

function RemoveButton({ removal, size }: { readonly removal: GmailRemoval; readonly size?: "row" }) {
  return (
    <Button variant="secondary" {...(size === undefined ? {} : { size })} disabled={removal.busy} onClick={removal.ask} data-testid={IDS.gmailRemove}>
      Remove this setup
    </Button>
  );
}

function Head({ kind, title, account, children }: { readonly kind: GoogleKind; readonly title: string; readonly account?: string; readonly children?: ReactNode }) {
  return (
    <div className="integrations-dhead">
      <ServiceTile service={kind} size="big" />
      <h2>
        {title}
        {account === undefined ? null : <span className="integrations-account">{account}</span>}
      </h2>
      {children === undefined ? null : <span className="integrations-spacer" />}
      {children}
    </div>
  );
}

/** A setup the owner left at Google's page: what is kept, and the two ways on. */
export function GmailUnfinished({ setup, attempt, controller, blocked, removal, taken }: Omit<GmailSetupProps, "api" | "mailbox">) {
  const { address, said } = setup.steps;
  if (!said) {
    return (
      <div className="integrations-gmail-setup" data-testid={IDS.gmailUnfinished} data-said="false">
        <Head kind={setup.kind} title={`Finish setting up ${MCP_VENDORS[setup.kind].name}`} />
        <RefusedBand attempt={attempt} />
        <div className="integrations-inband" data-tone="attention">
          <WarnGlyph />
          <span>
            <b>Studio doesn&apos;t know which {WORDS_FOR[setup.kind].which} this key is for.</b> You saved it before Studio asked, and a Google key doesn&apos;t say. Type the account you made it with, or remove it and start again.
          </span>
        </div>
        <WhichAccount
          setup={setup}
          attempt={attempt}
          blocked={blocked}
          taken={taken}
          onSaid={(typed) => {
            setup.change({ address: typed, said: true });
            controller.connect(setup.kind, { account_address: typed });
          }}
        >
          <RemoveButton removal={removal} />
        </WhichAccount>
      </div>
    );
  }
  return (
    <div className="integrations-gmail-setup" data-testid={IDS.gmailUnfinished} data-said="true">
      <Head kind={setup.kind} title={MCP_VENDORS[setup.kind].name} account={`${address}, setup not finished`} />
      <OneStepLeft setup={setup} controller={controller} blocked={blocked} removal={removal} />
    </div>
  );
}

/** What a setup left at Google's page keeps, and the two ways on. */
export function OneStepLeft({ setup, controller, blocked, removal }: Pick<GmailSetupProps, "setup" | "controller" | "blocked" | "removal">) {
  const { address } = setup.steps;
  return (
    <>
      <div className="integrations-say" data-tone="waiting">
        <h3>
          <WarnGlyph />
          One step left: allow Studio at Google
        </h3>
        <p>Your key is saved on this {WORDS.computer}, so you don&apos;t need to paste it again. {WORDS_FOR[setup.kind].nobody}</p>
      </div>
      <div className="integrations-actions" data-align="start">
        <Button variant="primary" disabled={blocked !== undefined} title={blocked} onClick={() => controller.connect(setup.kind)} data-testid={IDS.gmailContinue}>
          Continue to Google
        </Button>
        <RemoveButton removal={removal} />
      </div>
      <dl className="integrations-kv">
        <dt>Account</dt>
        <dd>{`You said this is for ${address}. Google hasn't confirmed it.`}</dd>
        <dt>Key</dt>
        <dd>Saved in this {WORDS.computer}&apos;s {WORDS.keyStore}. Never shown.</dd>
      </dl>
    </>
  );
}

/** The sign-in came back as another account than the one typed: nothing was connected, and the key is that account's. */
export function GmailOtherAccount({ setup, controller, blocked, removal, other, taken }: Pick<GmailSetupProps, "setup" | "controller" | "blocked" | "removal" | "taken"> & { readonly other: string | undefined }) {
  const { address } = setup.steps;
  return (
    <div className="integrations-gmail-setup" data-testid={IDS.gmailOtherAccount}>
      <Head kind={setup.kind} title="That was a different account" />
      <div className="integrations-inband" data-tone="attention" role="alert">
        <WarnGlyph />
        <span>
          <b>{`You set this up for ${address === "" ? "one account" : address}, but signed in as ${other ?? "another one"}.`}</b> Nothing was connected.
        </span>
      </div>
      <p className="integrations-gmail-why">{`Google let ${other ?? "that account"} in, so that account made this key. The key can't be used for ${address === "" ? "another one" : address}.`}</p>
      <div className="integrations-actions" data-align="start">
        {other === undefined || isTaken(taken, other) ? null : (
          <Button
            variant="primary"
            disabled={blocked !== undefined}
            title={blocked}
            onClick={() => {
              setup.change({ address: other, said: true });
              controller.connect(setup.kind, { account_address: other });
            }}
            data-testid={IDS.gmailUseOther}
          >
            {`Set up ${other} instead`}
          </Button>
        )}
        <Button variant="secondary" disabled={removal.busy} onClick={removal.newKey} data-testid={IDS.gmailNewKey}>
          {address === "" ? "Remove this key and make a new one" : `Make a new key for ${address}`}
        </Button>
        <RemoveButton removal={removal} />
      </div>
      <p className="integrations-cap">Making a new key removes the one saved on this {WORDS.computer}.</p>
    </div>
  );
}

/** Removing a setup, its question included. `failed` gets the words when the kernel did not remove it. */
export function useGmailRemoval({ api, setup, kept, controller, others, keyAt, failed: said }: { /** D265: the other service that has a key for this account too, which stays. */ readonly keyAt?: string | undefined; /** The accounts that are connected: the question says they stay. */ readonly others: readonly McpConnection[]; readonly api: StudioBridge; readonly setup: GmailSetup; readonly kept: GmailKept; readonly controller: McpController; readonly failed: (failure: Failure | undefined) => void }): GmailRemoval & { readonly question: ReactNode } {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const { name } = MCP_VENDORS[setup.kind];
  const words = WORDS_FOR[setup.kind];
  const remove = async (then: () => void) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    const reply = await removeMcpSetup(api, setup.kind);
    running.current = false;
    setBusy(false);
    setAsking(false);
    if (reply.kind !== "ok") return said(replyFailed(reply, { action: `Remove the ${name} setup`, request: "POST /connectors/mcp/:kind/setup/remove", undone: "nothing was removed", check: "Look at the setup here before you press it again." }));
    said(undefined);
    controller.cancel();
    controller.dismiss();
    kept.gone();
    then();
  };
  const { address } = setup.steps;
  const alone = others.length === 0;
  return {
    ask: () => setAsking(true),
    newKey: () => void remove(() => setup.change({ ...START, open: true, address, said: address !== "" })),
    busy,
    question: asking ? (
      <Dialog
        kind="confirm"
        wide
        title={setup.steps.said ? `Remove the setup for ${address}?` : "Remove this setup?"}
        description={`Studio deletes the saved key from this ${WORDS.computer}. ${alone ? `${name} is not connected, so nobody loses anything they could use.` : words.never}`}
        action={{ label: "Remove this setup", onAction: () => void remove(setup.reset) }}
        cancelLabel="Cancel"
        onCancel={() => setAsking(false)}
      >
        <div className="integrations-confirm-more">
          <Stay accounts={others} />
          <p>{keyAt === undefined ? `The key also stays at Google until you delete it there. To set ${words.later} up later, you make a new key.` : `${keyAt} keeps its own key and stays connected.`}</p>
        </div>
      </Dialog>
    ) : null,
  };
}

/** The four steps. */
export function GmailSteps({ api, setup, attempt, controller, blocked, mailbox, removal, taken }: GmailSetupProps) {
  const { steps } = setup;
  const said = mailbox !== undefined || steps.said;
  const address = mailbox ?? (steps.said ? steps.address.trim() : "");
  const current = steps.keyKept ? 4 : !said ? 1 : steps.pasting ? 3 : 2;
  const list = useRef<HTMLOListElement>(null);
  const shown = useRef(current);
  // The button that moved the steps on is gone: the keyboard goes to the step that opened.
  useEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    list.current?.querySelector<HTMLElement>('[data-state="now"] input, [data-state="now"] .btn')?.focus();
  }, [current]);
  return (
    <div className="integrations-gmail-setup" data-testid={IDS.gmailSetup} data-step={current}>
      <Head kind={setup.kind} title={taken.length > 0 && mailbox === undefined ? "Add another account" : `Set up ${MCP_VENDORS[setup.kind].name}`}>
        {steps.keyKept && mailbox === undefined ? (
          <RemoveButton removal={removal} size="row" />
        ) : (
          <Button
            size="row"
            variant="secondary"
            onClick={() => {
              controller.cancel();
              controller.dismiss();
              setup.change({ open: false });
            }}
            data-testid={IDS.gmailLeave}
          >
            Not now
          </Button>
        )}
      </Head>
      {address === "" ? (
        <p className="integrations-gmail-why">
          {taken.length > 0
            ? "Each Gmail needs a key of its own, because Google makes the key work only for the account that made it. Four short steps, done once."
            : "Four short steps, done once. Google checks other apps every year so that one key can serve everyone. Studio isn't checked that way, so you make a key that works only for you, and only for the account you name here."}
        </p>
      ) : (
        <div className="integrations-gmail-for" data-testid={IDS.gmailFor}>
          <span>
            Setting up <b className="integrations-address">{address}</b>
          </span>
          {steps.keyKept || mailbox !== undefined ? null : (
            <Button size="row" variant="ghost" disabled={attempt?.phase.kind === "starting"} onClick={() => setup.change({ said: false })} data-testid={IDS.gmailChangeAddress}>
              Change
            </Button>
          )}
        </div>
      )}
      <RefusedBand attempt={attempt} />
      <ol className="integrations-gmail-steps" ref={list}>
        <Step number={1} current={current} title={`Say which ${WORDS_FOR[setup.kind].which} this is`} done="Everything below is for this account.">
          <WhichAccount
            setup={setup}
            attempt={attempt}
            blocked={undefined}
            taken={taken}
            onSaid={(typed) => {
              setup.change({ address: typed, said: true });
              // The refusal was about the address before this one: kept, it would hold the steps here.
              if (refusedCode(attempt) === "account_address_invalid") controller.dismiss();
            }}
          />
        </Step>
        <Step number={2} current={current} title="Make its key at Google" done="Done on Google's page.">
          <OpenPage api={api} setup={setup} address={address} />
        </Step>
        <Step number={3} current={current} title="Paste its two values here" done={`Kept in this ${WORDS.computer}'s ${WORDS.keyStore}.`}>
          <PasteKey setup={setup} attempt={attempt} controller={controller} blocked={blocked} address={address} />
        </Step>
        <Step number={4} current={current} title="Allow Studio at Google" done="">
          <Allow setup={setup} attempt={attempt} controller={controller} blocked={blocked} address={address} removal={removal} />
        </Step>
      </ol>
    </div>
  );
}
