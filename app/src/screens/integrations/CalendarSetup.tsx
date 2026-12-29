// Connecting Google Calendar (D265, `docs/design/mockups/calendar-connection.html`): the start page, the wait while Google asks,
// and a connect that ended. With a Gmail connected, one press uses the key made for it: the kernel copies it (`client_from`),
// so nothing is pasted and neither connection needs the other. Without one, or for another account, it is Gmail's four steps
// (`./GmailSetup.tsx`). The kernel keeps the copied key like a typed one, so a connect left at Google's page can be finished later.
//
// The addresses are untrusted text: React text children, never markup.
import { useId, useState } from "react";
import type { McpConnection } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { type GmailRemoval, type GmailSetup, KEY_CODES, Mismatch, RefusedBand } from "./GmailSetup";
import type { McpAttempt, McpController } from "./McpConnect";
import { closesAtText } from "./app-setup";
import { INTEGRATIONS_TEST_IDS as IDS, MCP_VENDORS } from "./model";
import { BoxGlyph, ConnectFact, ExternalGlyph, EyeGlyph, KeyGlyph, LockGlyph, ServiceTile } from "./parts";
import "./integrations.css";

const { name: NAME } = MCP_VENDORS.google_calendar;

export interface CalendarSetupProps {
  readonly setup: GmailSetup;
  readonly controller: McpController;
  /** Connect can't be pressed now, and why. */
  readonly blocked: string | undefined;
}

/** Connect with the key kept for the Gmail account `address`. */
function connectWithGmailKey({ setup, controller }: Pick<CalendarSetupProps, "setup" | "controller">, address: string): void {
  setup.change({ address, said: true, borrowed: true });
  controller.connect("google_calendar", { client_from: "gmail", account_address: address });
}

/** The first page: what it gives, and what it connects with. */
export function CalendarStart({ setup, controller, blocked, gmail, onSteps }: CalendarSetupProps & { readonly gmail: readonly McpConnection[]; readonly onSteps: () => void }) {
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const group = useId();
  const keys = gmail.flatMap((row) => (typeof row.account_address === "string" ? [row.account_address] : []));
  const address = picked !== undefined && keys.includes(picked) ? picked : keys[0];
  return (
    <div className="integrations-empty">
      <ServiceTile service="google_calendar" size="big" />
      <h2>{`Connect ${NAME}`}</h2>
      <p>Let the agents you choose read your events, so your duties can use them.</p>
      {address === undefined ? null : (
        <div className="integrations-key" data-testid={IDS.calendarKey}>
          <KeyGlyph />
          <div>
            <b>Studio can use the key you made for Gmail.</b>
            {keys.length === 1 ? (
              <p>
                It is for <span className="integrations-address">{address}</span>. There is nothing to paste.
              </p>
            ) : (
              <fieldset>
                <legend>There is nothing to paste. Whose calendar?</legend>
                {keys.map((key) => (
                  <label key={key}>
                    <input type="radio" name={group} checked={key === address} onChange={() => setPicked(key)} data-testid={IDS.calendarKeyChoice} />
                    <span className="integrations-address">{key}</span>
                  </label>
                ))}
              </fieldset>
            )}
          </div>
        </div>
      )}
      <ul className="integrations-facts">
        <ConnectFact glyph={<EyeGlyph />}>It only reads. Studio can&apos;t add, change or answer an event.</ConnectFact>
        <ConnectFact glyph={<BoxGlyph />}>Nobody can use it until you say who.</ConnectFact>
        {address === undefined ? <ConnectFact glyph={<LockGlyph />}>The first time takes four short steps. Use your own account, not a work one.</ConnectFact> : null}
      </ul>
      <div className="integrations-actions">
        <Button variant="primary" disabled={blocked !== undefined} title={blocked} onClick={() => (address === undefined ? onSteps() : connectWithGmailKey({ setup, controller }, address))} data-testid={IDS.mcpConnect}>
          {address === undefined ? `Connect ${NAME}` : "Continue to Google"}
        </Button>
        {address === undefined ? null : (
          <Button variant="secondary" onClick={onSteps} data-testid={IDS.calendarOther}>
            Use another account
          </Button>
        )}
      </div>
    </div>
  );
}

/** Google's page is open, or about to be. `removal` is there while nothing is connected: a wrong key can then be made again. */
export function CalendarWait({ attempt, controller, address, removal }: Pick<CalendarSetupProps, "controller"> & { readonly attempt: McpAttempt; readonly address: string; readonly removal: GmailRemoval | undefined }) {
  const waiting = attempt.phase.kind === "waiting" ? attempt.phase : undefined;
  const closes = closesAtText(waiting?.expiresAt);
  return (
    <div className="integrations-empty" data-testid={IDS.mcpWait} data-phase={attempt.phase.kind} data-expires-at={waiting?.expiresAt}>
      <ServiceTile service="google_calendar" size="big" />
      <h2>Finish in your browser</h2>
      <p>
        On Google&apos;s page, choose {address === "" ? "your account" : <b className="integrations-address">{address}</b>} and leave “View events on all your calendars” ticked.
      </p>
      <p className="integrations-cap">Google words it that way for any reading. Studio reads only your main calendar.</p>
      <p role="status" className="integrations-cap">
        <span className="integrations-dot" data-state="working" aria-hidden="true" /> {waiting === undefined ? "Opening Google…" : `Waiting for Google.${closes === undefined ? "" : ` This closes at ${closes}.`}`}
      </p>
      <div className="integrations-actions">
        <Button variant="secondary" icon={<ExternalGlyph />} disabled={waiting === undefined} onClick={controller.reopen} data-testid={IDS.mcpOpenAgain}>
          Open Google again
        </Button>
        <Button variant="secondary" onClick={controller.cancel} data-testid={IDS.mcpCancel}>
          Stop
        </Button>
      </div>
      {removal === undefined || waiting === undefined ? null : <Mismatch address={address} controller={controller} removal={removal} />}
    </div>
  );
}

/** The refusals the steps answer: about the key or the address, which are typed there. */
export const answeredInSteps = (code: string | undefined): boolean => code !== undefined && (KEY_CODES.has(code) || code === "client_required" || code === "account_address_invalid");

/** A connect that ended with nothing changed. */
export function CalendarRefused({ attempt, setup, controller, blocked, connected, gmail }: CalendarSetupProps & { readonly attempt: McpAttempt; /** The calendar is connected already, and its sign-in was made again. */ readonly connected: boolean; readonly gmail: boolean }) {
  const { address, borrowed, keyKept } = setup.steps;
  // Refused before Google's page opened: the kernel kept no copy, so it is asked to copy the key again.
  const again = !connected && borrowed && !keyKept;
  return (
    <div className="integrations-empty">
      <ServiceTile service="google_calendar" size="big" />
      <h2>{connected ? `${NAME} still needs you` : `${NAME} isn't connected`}</h2>
      <RefusedBand attempt={attempt} also={gmail ? "Gmail is as it was." : ""} />
      <div className="integrations-actions">
        <Button variant="primary" disabled={blocked !== undefined} title={blocked} onClick={() => (again ? connectWithGmailKey({ setup, controller }, address) : controller.connect("google_calendar"))} data-testid={IDS.mcpRetry}>
          Try again
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            controller.dismiss();
            if (again) setup.reset();
          }}
          data-testid={IDS.mcpDismiss}
        >
          Not now
        </Button>
      </div>
    </div>
  );
}
