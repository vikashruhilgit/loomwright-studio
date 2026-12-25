// Gmail's first connect (D212, `docs/design/mockups/email-connections.html`): three numbered steps, done once and in order,
// with one open at a time. 1. Make Studio's key at Google. 2. Type its two values here. 3. Allow Studio on Google's page.
// The owner found the drawn page read as three choices, so a done step folds to a tick and a later one shows only its name.
//
// The connect itself is `useMcpConnect`'s, like every other service's: step 2 sends the two values with the connect call, and
// the kernel keeps them once its window is open. So after a sign-in the owner did not finish, step 3 connects with nothing
// typed again, also after a restart (the start page first asks the kernel to connect with what it has; `client_required`
// is its answer when there is nothing, and that is what opens these steps).
//
// The client secret field is UNCONTROLLED, as the token field is (`ConnectSheet.tsx`): it is read in the submit handler only
// and leaves this module in one call. It is never state, never kept, never in a message. It stays in the field while a
// connect is refused before Google's page opened, because Google shows a secret once.
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { useKept } from "../../shell/navigation";
import { openExternalUrl } from "./actions";
import { closesAtText } from "./app-setup";
import type { McpAttempt, McpController } from "./McpConnect";
import { INTEGRATIONS_TEST_IDS as IDS, mcpRefusalCopy } from "./model";
import { BoxGlyph, CheckGlyph, ConnectFact, ExternalGlyph, LockGlyph, ServiceTile, WarnGlyph } from "./parts";
import "./integrations.css";

/**
 * Google's page that makes a key for one person's own use ("Personal mode", its Gmail server guide): a desktop client for an
 * agent. The main process opens exactly this address (`electron/open-external.ts`).
 */
export const GOOGLE_KEY_URL = "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true";

const CLIENT_ID_END = ".apps.googleusercontent.com";

/** Where the owner is in the steps. Never the secret. */
interface Steps {
  /** The steps are shown (else the start page). */
  readonly open: boolean;
  /** Google's page was opened from step 1. */
  readonly visited: boolean;
  /** Step 1 is done: the two values are typed next. */
  readonly pasting: boolean;
  /** The kernel has the two values: a window opened with them. */
  readonly keyKept: boolean;
  readonly clientId: string;
}

const START: Steps = { open: false, visited: false, pasting: false, keyKept: false, clientId: "" };

/** The kernel's refusals that are about the two values: step 2 shows them, and the values are typed again. */
const KEY_CODES: ReadonlySet<string> = new Set(["client_id_invalid", "client_secret_invalid", "client_rejected"]);

function refusedCode(attempt: McpAttempt | undefined): string | undefined {
  return attempt?.phase.kind === "refused" && attempt.phase.refusal.kind === "code" ? attempt.phase.refusal.code : undefined;
}

/** What an attempt says about the steps: a window that opened means the key is kept, a refused key that it is not. */
export function stepsAfter(steps: Steps, attempt: McpAttempt | undefined): Steps {
  if (attempt === undefined || attempt.phase.kind === "starting") return steps;
  if (attempt.phase.kind === "waiting") return steps.open && steps.keyKept ? steps : { ...steps, open: true, keyKept: true };
  const code = refusedCode(attempt);
  if (code === "client_required") return { ...steps, open: true, keyKept: false };
  if (code !== undefined && KEY_CODES.has(code)) return { ...steps, open: true, pasting: true, keyKept: false };
  return steps.open ? steps : { ...steps, open: true };
}

export interface GmailSetup {
  readonly steps: Steps;
  readonly change: (next: Partial<Steps>) => void;
  readonly reset: () => void;
}

export function useGmailSetup(attempt: McpAttempt | undefined): GmailSetup {
  const [kept, setKept] = useKept<Steps>("integrations:gmail-steps", START);
  const steps = stepsAfter(kept, attempt);
  useEffect(() => {
    setKept((before) => stepsAfter(before, attempt));
  }, [attempt, setKept]);
  const reset = useCallback(() => setKept(START), [setKept]);
  return { steps, change: (next) => setKept((before) => ({ ...stepsAfter(before, attempt), ...next })), reset };
}

export interface GmailSetupProps {
  readonly api: StudioBridge;
  readonly setup: GmailSetup;
  readonly attempt: McpAttempt | undefined;
  readonly controller: McpController;
  /** Connect can't be pressed now (the kernel is away, another service's connect is open), and why. */
  readonly blocked: string | undefined;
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
        <ConnectFact glyph={<WarnGlyph />}>The first time takes three short steps. Use your own Gmail, not a work one.</ConnectFact>
      </ul>
      <Button variant="primary" disabled={blocked !== undefined || starting} title={blocked} onClick={() => controller.connect("gmail")} data-testid={IDS.mcpConnect}>
        {starting ? "Starting…" : "Connect Gmail"}
      </Button>
      <p className="integrations-cap">Reading Gmail in the Outlook app? Connect it here too: that mail is still kept at Google. Studio works fine without this.</p>
    </div>
  );
}

function Step({ number, current, title, done, children }: { readonly number: number; readonly current: number; readonly title: string; readonly done: string; readonly children: ReactNode }) {
  const state = number < current ? "done" : number === current ? "now" : "next";
  return (
    <li data-state={state} data-testid={IDS.gmailStep} aria-current={state === "now" ? "step" : undefined}>
      <span className="integrations-step-mark" aria-hidden="true">
        {state === "done" ? <CheckGlyph /> : number}
      </span>
      <div>
        <h3>
          <span className="integrations-sr-only">{`Step ${number} of 3${state === "done" ? ", done" : ""}: `}</span>
          {title}
        </h3>
        {state === "now" ? children : state === "done" ? <p className="integrations-cap">{done}</p> : null}
      </div>
    </li>
  );
}

function OpenPage({ api, setup }: Pick<GmailSetupProps, "api" | "setup">) {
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
      <p>Sign in there with the Gmail account you want to connect: the key works only for that account. Then, on that page:</p>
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
      <p className="integrations-cap">Google&apos;s page also switches on its other Workspace services for this key. Studio still gets only the email permissions you allow in step 3.</p>
    </>
  );
}

function PasteKey({ setup, attempt, controller, blocked }: Omit<GmailSetupProps, "api">) {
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
    controller.connect("gmail", { client_id: id, client_secret: value });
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
        hint="Google shows it once. Studio keeps it in this Mac's Keychain."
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
          Back to step 1
        </Button>
      </div>
    </form>
  );
}

function Allow({ setup, attempt, controller, blocked }: Omit<GmailSetupProps, "api">) {
  const waiting = attempt?.phase.kind === "waiting" ? attempt.phase : undefined;
  const busy = attempt?.phase.kind === "starting";
  if (waiting === undefined) {
    return (
      <>
        <p>Google asks you to allow reading email and writing drafts. Leave both ticked. It isn&apos;t asked to let Studio send.</p>
        <div className="integrations-actions" data-align="start">
          <Button variant="primary" disabled={busy || blocked !== undefined} title={blocked} onClick={() => controller.connect("gmail")} data-testid={IDS.gmailContinue}>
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
      <p>Google&apos;s page is open in your browser. Choose the same account, leave both permissions ticked and allow them, then come back.</p>
      <p role="status" className="integrations-cap">
        <span className="integrations-dot" data-state="working" aria-hidden="true" /> Waiting for Google.{closes === undefined ? "" : ` This closes at ${closes}.`}
      </p>
      <div className="integrations-actions" data-align="start">
        <Button variant="secondary" icon={<ExternalGlyph />} onClick={controller.reopen} data-testid={IDS.mcpOpenAgain}>
          Open Google again
        </Button>
        <Button variant="secondary" onClick={controller.cancel} data-testid={IDS.mcpCancel}>
          Cancel
        </Button>
      </div>
      <p className="integrations-cap">Google shows an error? Check that you chose the account you made the key with. If you did, press Cancel and check the two values.</p>
    </div>
  );
}

/** The three steps. */
export function GmailSteps({ api, setup, attempt, controller, blocked }: GmailSetupProps) {
  const { steps } = setup;
  const current = steps.keyKept ? 3 : steps.pasting ? 2 : 1;
  const list = useRef<HTMLOListElement>(null);
  const shown = useRef(current);
  // The button that moved the steps on is gone: the keyboard goes to the step that opened.
  useEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    list.current?.querySelector<HTMLElement>('[data-state="now"] input, [data-state="now"] .btn')?.focus();
  }, [current]);
  const refused = attempt?.phase.kind === "refused" ? attempt.phase : undefined;
  const code = refusedCode(attempt);
  // Nothing to say for a key that was never given, and a field says its own mistake.
  const quiet = code === "client_required" || code === "client_id_invalid" || code === "client_secret_invalid";
  const copy = refused === undefined || quiet ? undefined : mcpRefusalCopy("gmail", refused.refusal, refused.missing);
  return (
    <div className="integrations-gmail-setup" data-testid={IDS.gmailSetup} data-step={current}>
      <div className="integrations-dhead">
        <ServiceTile service="gmail" size="big" />
        <h2>Set up Gmail</h2>
        <span className="integrations-spacer" />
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
      </div>
      <p className="integrations-gmail-why">
        Three steps, in this order, done once. Other apps skip the first two because Google checks them every year so that one key can serve everyone. Studio isn&apos;t checked that way, so you make a key that works only for you.
      </p>
      {copy === undefined ? null : (
        <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.mcpRefused} data-refusal={code ?? refused?.refusal.kind}>
          <WarnGlyph />
          <span>
            <b>{copy.title}.</b> {copy.text}
          </span>
        </div>
      )}
      <ol className="integrations-gmail-steps" ref={list}>
        <Step number={1} current={current} title="Make Studio's key at Google" done="Done on Google's page.">
          <OpenPage api={api} setup={setup} />
        </Step>
        <Step number={2} current={current} title="Paste its two values here" done="Kept in this Mac's Keychain.">
          <PasteKey setup={setup} attempt={attempt} controller={controller} blocked={blocked} />
        </Step>
        <Step number={3} current={current} title="Allow Studio at Google" done="">
          <Allow setup={setup} attempt={attempt} controller={controller} blocked={blocked} />
        </Step>
      </ol>
    </div>
  );
}
