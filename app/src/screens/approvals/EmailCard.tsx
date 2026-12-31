// Wright's or a crew member's ask to send an email (D212, D220; `docs/design/mockups/email-connections.html`): the whole
// email exactly as it would go out, and what became of it. Drawn on the Approvals screen and in the thread alike, so the
// owner never answers one without having the full text in front of them.
//
// The kernel files these cards and gives their answers (`choices`, and `gmail_always`); it sends the email itself, and only while the draft
// in the mailbox is still what the card shows. A Yahoo mailbox (D320) has the same card: one question, since Yahoo asks none of its own. Every word of the email, and of Gmail's own question, is untrusted: React text
// children through `printable`, never markup, and no link inside it can be clicked.
import type { ReactNode } from "react";
import type { Approval, EmailFailureReason, StudioBridge } from "../../api/contract";
import { openLink } from "../../shell/open-link";
import { gmailAccountHash } from "../integrations/gmail-link";
import { CheckGlyph, ExternalGlyph, ExternalLink, WarnGlyph } from "../integrations/parts";
import { Button } from "../../components/Button/Button";
import { FailureInfo } from "../../components/Failure/Failure";
import { type FailureReport, safeWords } from "../../components/Failure/failure-model";
import { printable } from "./printable";
import "../integrations/integrations.css";
import "./approvals.css";

/** Gmail writes its question in Markdown. Only its bold is drawn, so an address reads as an address; the rest stays as sent. */
function emphasised(message: string) {
  return message.split(/\*\*([^*\n]+)\*\*/).map((part, i) => (i % 2 === 1 ? <b key={i}>{printable(part)}</b> : printable(part, true)));
}

/** The kernel's `EMAIL_SEND_CARD_SOURCE` (`kernel/src/approvals/store.ts`). */
export const EMAIL_SEND_CARD_SOURCE = "email-send";

/** Where the owner takes back what they allowed at Google for good (D257). */
export const GMAIL_ALWAYS_URL = "https://studio.workspace.google.com/settings";

const GMAIL_SENT_URL = "https://mail.google.com/mail/#sent";

/**
 * A page of Gmail in the account `address`, for a browser signed in to several (D226). Google doesn't document `authuser`
 * for Gmail's pages, so the card names the address too. A page or an address that doesn't fit is opened as it came.
 */
export function gmailPageIn(address: string, url: string = GMAIL_SENT_URL): string {
  const page = /^(https:\/\/mail\.google\.com\/mail\/)(?:u\/[0-9]{1,2}\/)?(?:\?([^#]*))?(#.*)$/.exec(url);
  if (page === null || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/.test(address)) return url;
  const [, base, query, fragment] = page as unknown as [string, string, string | undefined, string];
  const params = new URLSearchParams(query ?? "");
  params.set("authuser", address);
  return `${base}?${params.toString()}${fragment}`;
}

export interface EmailApproval {
  readonly stage: "send" | "service" | "unknown";
  readonly note: "changed" | "not_reached" | "asked_again" | undefined;
  /** The service the account is at (D320). A card from before it says none, and is Gmail's. */
  readonly service: "gmail" | "yahoo";
  /** The connected account it goes from: what the kernel sends with, where `from` is what the draft says. */
  readonly mailbox: string;
  readonly from: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  readonly body: string;
  /** The email also has a formatted version, which its text may not show in full. */
  readonly formatted: boolean;
  /** The draft's page in Gmail. */
  readonly url: string | undefined;
  /** Gmail's own question. */
  readonly question: { readonly title: string; readonly message: string } | undefined;
  /** Stage `unknown`: what is known about how the send ended, in one sentence. */
  readonly unknownWhy: string;
  /** Note `not_reached`: why, in the kernel's words. A card filed before it was recorded has none. */
  readonly why: string | undefined;
  /** What is recorded about the failure this card follows. */
  readonly reason: EmailFailureReason | undefined;
  /** What Gmail said about that failure: its words, untrusted. */
  readonly gmailSaid: string | undefined;
}

/** The services by name, as the owner reads them. */
const MAIL_NAME = Object.freeze({ gmail: "Gmail", yahoo: "Yahoo Mail" });

/** The kernel's `EmailUnknownWhy`. A card filed before it was recorded claims nothing. */
const UNKNOWN_WHY: Readonly<Record<string, string>> = {
  dropped: "The connection dropped while sending.",
  timeout: "{mail} took too long to answer.",
  answer: "{mail}'s answer didn't say whether it was sent.",
  error: "{mail} reported an error, and the draft is still in your Drafts folder, so the email was probably not sent.",
  stopped: "Studio stopped before it saw how the sending ended.",
  internal: "Something failed inside Studio while it was sending.",
  not_looked: "Studio couldn't look in your Sent folder just now, so nothing was sent again.",
};

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

const STEPS: Readonly<Record<string, string>> = { sign_in: "Read the {mail} sign-in", draft: "Open the draft in {mail}" };
const number = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** The actual error behind an email that wasn't sent, or that nobody can tell about. `undefined`: nothing was recorded. */
export function emailReport(reason: EmailFailureReason | undefined, happened: FailureReport["happened"], at: string, gmailSaid?: string, service: EmailApproval["service"] = "gmail"): FailureReport | undefined {
  const known = record(reason);
  if (known === undefined || text(known.case) === "") return undefined;
  const [status, rpc, code] = [number(known.http_status), number(known.rpc_code), number(known.service_code)];
  const fields = texts(known.fields).map((f) => printable(f)).join(", ");
  return {
    action: ((Object.hasOwn(STEPS, text(known.step)) ? STEPS[text(known.step)] : undefined) ?? "Send the email through {mail}").replace("{mail}", MAIL_NAME[service]),
    happened,
    at,
    code: printable(text(known.case)),
    ...(status === undefined ? {} : { status }),
    more: [
      ...(gmailSaid === undefined || known.step !== undefined ? [] : [[`${MAIL_NAME[service]} said`, `“${safeWords(gmailSaid)}”`] as const]),
      ...(code === undefined ? [] : [["Google", `error ${code}`] as const]),
      ...(rpc === undefined ? [] : [["Reply", `error ${rpc}`] as const]),
      ...(fields === "" ? [] : [["Fields", fields] as const]),
    ],
  };
}

/** The email card approval `a` is, or `undefined`. */
export function emailApprovalOf(a: Pick<Approval, "payload">): EmailApproval | undefined {
  const payload = record(a.payload);
  const email = record(payload?.email);
  if (payload?.source !== EMAIL_SEND_CARD_SOURCE || email === undefined) return undefined;
  const yahoo = record(payload.account)?.kind === "yahoo";
  const { stage, note } = payload;
  const question = record(payload.question);
  return {
    stage: stage === "service" || stage === "unknown" ? stage : "send",
    note: note === "changed" || note === "not_reached" || note === "asked_again" ? note : undefined,
    service: yahoo ? "yahoo" : "gmail",
    mailbox: text(payload.mailbox) === "" ? text(email.from) : text(payload.mailbox),
    from: text(email.from),
    to: texts(email.to),
    cc: texts(email.cc),
    bcc: texts(email.bcc),
    subject: text(email.subject),
    body: text(email.body),
    formatted: text(email.html) !== "",
    url: text(email.url) === "" ? undefined : text(email.url),
    question: question === undefined ? undefined : { title: text(question.title), message: text(question.message) },
    unknownWhy: ((Object.hasOwn(UNKNOWN_WHY, text(payload.unknown_why)) ? UNKNOWN_WHY[text(payload.unknown_why)] : undefined) ?? "Studio didn't get a clear answer from {mail}.").replace("{mail}", MAIL_NAME[yahoo ? "yahoo" : "gmail"]),
    why: text(payload.why) === "" ? undefined : text(payload.why),
    reason: record(payload.reason) as EmailFailureReason | undefined,
    gmailSaid: text(payload.gmail_said) === "" ? undefined : text(payload.gmail_said),
  };
}

/** The card's title: what is asked, or what became of it. */
export function emailTitle(a: Pick<Approval, "status" | "email_send">, email: EmailApproval): string {
  if (a.status === "pending") return email.stage === "unknown" ? "Studio can't tell if this was sent" : email.stage === "service" ? "Gmail asks you too" : "Send this email?";
  switch (a.email_send?.outcome) {
    case undefined:
      return email.stage === "unknown" ? "Checking the draft" : "Sending the email";
    case "sent":
    case "owner_says_sent":
      return "Email sent";
    case "unknown":
      return "Studio can't tell if this was sent";
    case "service_asks":
      return "Gmail asks you too";
    default:
      // The earlier send may have gone through: only this answer sent nothing.
      return email.stage === "unknown" ? "Not sent again" : "Not sent";
  }
}

/** The title once it is known what became of the email: with the address, so the wrong one is noticed (D226). */
export function emailHeading(a: Pick<Approval, "status" | "email_send">, email: EmailApproval): string {
  const title = emailTitle(a, email);
  return a.status !== "pending" && email.mailbox !== "" && (title === "Email sent" || title === "Not sent") ? `${title} from ${printable(email.mailbox)}` : title;
}

/** What became of it, naming the mailbox where the kernel's sentence says only "your" folder. */
function endedWords(ended: NonNullable<Approval["email_send"]>, email: EmailApproval): { readonly title: string; readonly more?: string } {
  // Studio found it in Sent instead of sending it: nothing went out now.
  if (email.mailbox === "" || email.stage === "unknown" || (ended.outcome === "sent" && ended.text.startsWith("It was sent"))) return { title: printable(ended.text) };
  // Yahoo says yes to the text alone; the copy in Sent is looked for after that.
  if (ended.outcome === "sent" && email.service === "yahoo") return { title: "Yahoo Mail accepted it.", more: `Studio looks for the copy in the Sent folder of ${printable(email.mailbox)}, and adds one if there is none.` };
  if (ended.outcome === "sent") return { title: "Gmail confirmed it.", more: `It is in the Sent folder of ${printable(email.mailbox)}.` };
  if (ended.outcome === "denied") return { title: "You said no.", more: `The draft is still in ${printable(email.mailbox)}.` };
  return { title: printable(ended.text) };
}

/** The list row's words under an email card: what it is, and its subject. */
export function emailRowTitle(email: EmailApproval): string {
  const subject = email.subject === "" ? "no subject" : printable(email.subject);
  return `${email.stage === "unknown" ? "Was this sent?" : "Send an email"} · ${subject}`;
}

const NOTES: Readonly<Record<NonNullable<EmailApproval["note"]>, { readonly title: string; readonly text: string }>> = {
  changed: { title: "Nothing was sent.", text: "The draft was changed in {mail} after the last card appeared. This is the draft as it is now. Read it again before you send it." },
  not_reached: { title: "Nothing was sent.", text: "Studio couldn't use {mail} when you said yes. If this happens again, look at Email in Integrations." },
  asked_again: { title: "You said it wasn't sent.", text: "This is the draft as it is now." },
};

/** What to do at Google before a yes can send (D251), by the kernel's `email_needs`. */
const NEEDS: Readonly<Record<string, string>> = {
  permission_changed: "Open Integrations, choose Email and this account, and press Continue to Google. Then come back: this email waits for you here.",
  permission_needed: "Open Integrations, choose Email and this account, and tick Send email. Then come back: this email waits for you here.",
};

function Band({ tone, title, report, children }: { readonly tone: "attention" | "danger" | "ok"; readonly title: string; readonly report?: FailureReport | undefined; readonly children?: ReactNode }) {
  return (
    <div className="approvals-email-band" data-tone={tone} data-testid="email-band">
      {tone === "ok" ? <CheckGlyph /> : <WarnGlyph />}
      <p>
        <b>{title}</b> {children}
      </p>
      {report === undefined ? null : <FailureInfo key={report.at} report={report} />}
    </div>
  );
}

function EndedBand({ ended, email }: { readonly ended: NonNullable<Approval["email_send"]>; readonly email: EmailApproval }) {
  const words = endedWords(ended, email);
  const tone = ended.outcome === "sent" || ended.outcome === "owner_says_sent" || ended.outcome === "denied" ? "ok" : ended.outcome === "unknown" ? "danger" : "attention";
  return (
    <Band tone={tone} title={words.title} report={emailReport(ended.reason, ended.outcome === "unknown" ? "unknown" : "no", ended.at, email.gmailSaid, email.service)}>
      {words.more}
    </Band>
  );
}

/** Opens a page of the owner's Gmail in their browser. */
export function OpenInGmail({ api, url, children }: { readonly api: StudioBridge; readonly url: string; readonly children: ReactNode }) {
  return (
    <Button variant="secondary" icon={<ExternalGlyph />} onClick={() => void openLink(api, url)} data-testid="email-open">
      {children}
    </Button>
  );
}

export interface EmailCardProps {
  readonly api: StudioBridge;
  readonly approval: Pick<Approval, "status" | "email_send" | "email_needs" | "email_account" | "requested_at" | "gmail_always">;
  readonly email: EmailApproval;
}

/** What is asked or what happened, then the email itself. */
export function EmailCard({ api, approval, email }: EmailCardProps) {
  const pending = approval.status === "pending";
  const ended = approval.email_send;
  const needs = pending && approval.email_needs !== undefined && Object.hasOwn(NEEDS, approval.email_needs) ? NEEDS[approval.email_needs] : undefined;
  // Said by the band above it as long as it holds, and over once Google allowed it.
  const wasPermission = text(email.reason?.case).startsWith("permission_");
  const always = pending && needs === undefined ? approval.gmail_always?.label : undefined;
  const several = new Set([...email.to, ...email.cc, ...email.bcc].map((p) => (/<([^<>]+)>\s*$/.exec(p)?.[1] ?? p).trim().toLowerCase())).size > 1;
  const people = (list: readonly string[]) => (list.length === 0 ? "Nobody" : list.map((p, i) => <span key={`${i}:${p}`}>{printable(p)}</span>));
  return (
    <div className="approvals-email" data-testid="email-card" data-stage={email.stage} data-outcome={ended?.outcome}>
      {pending && email.stage === "send" ? (
        <p className="approvals-email-from" data-testid="email-from">
          <span>
            Goes from <b>{printable(email.mailbox)}</b> <span className="integrations-via">{email.service === "yahoo" ? "Yahoo" : "Gmail"}</span>
          </span>
          {approval.email_account === undefined ? null : (
            <a className="approvals-link" href={gmailAccountHash(approval.email_account)} data-testid="email-account">
              See this account
            </a>
          )}
        </p>
      ) : null}
      {!pending ? (
        ended === undefined ? null : (
          <EndedBand ended={ended} email={email} />
        )
      ) : email.stage === "unknown" ? (
        <Band tone="danger" title={email.unknownWhy} report={emailReport(email.reason, "unknown", approval.requested_at, email.gmailSaid, email.service)}>
          {email.mailbox === "" ? `Look in your ${MAIL_NAME[email.service]} Sent folder.` : `Look in the Sent folder of ${printable(email.mailbox)}.`} {email.service === "yahoo" ? "If it isn't there, it may have been sent all the same. Ask the person before you send it again. " : ""}Studio won&apos;t send it again unless you say so.
        </Band>
      ) : needs !== undefined ? (
        <Band tone="attention" title="Sending needs one more sign-in at Google first." report={email.note === "not_reached" ? emailReport(email.reason, "no", approval.requested_at, undefined, email.service) : undefined}>
          {needs}
        </Band>
      ) : email.stage === "service" ? (
        <Band tone="attention" title="Nothing was sent yet.">
          You said yes in Studio, and Gmail wants your answer as well. Studio passes your answer on.
        </Band>
      ) : (
        <>
          {email.note === undefined ? null : (
            <Band tone="attention" title={NOTES[email.note].title} report={emailReport(email.reason, "no", approval.requested_at, undefined, email.service)}>
              {email.note === "not_reached" && email.why !== undefined ? `${printable(email.why)}${wasPermission ? " It is allowed now." : " If this happens again, look at Email in Integrations."}` : NOTES[email.note].text.replace("{mail}", MAIL_NAME[email.service])}
            </Band>
          )}
        </>
      )}
      {/* Above Gmail's long question, so it is read before its button is pressed. */}
      {always === undefined ? null : (
        <p data-testid="email-always">
          With <b>{printable(always)}</b>, Gmail stops asking about {several ? "these addresses" : "this address"} for 90 days. Studio still asks you before every email. You can undo it in{" "}
          <ExternalLink api={api} url={GMAIL_ALWAYS_URL}>
            Google&apos;s Workspace Studio settings
          </ExternalLink>
          {email.mailbox === "" ? null : `, signed in as ${printable(email.mailbox)}.`}
        </p>
      )}
      {pending && email.question !== undefined ? (
        <blockquote className="approvals-email-question" data-testid="email-question">
          <span className="approvals-label">Gmail&apos;s question</span>
          {email.question.title === "" ? null : <b>{printable(email.question.title)}</b>}
          <p>{emphasised(email.question.message)}</p>
        </blockquote>
      ) : null}
      <section className="approvals-email-mail" aria-label="The email">
        <dl>
          <dt>From</dt>
          <dd>{printable(email.from)}</dd>
          <dt>To</dt>
          <dd className="approvals-email-people">{people(email.to)}</dd>
          <dt>Cc</dt>
          <dd className="approvals-email-people">{people(email.cc)}</dd>
          <dt>Bcc</dt>
          <dd className="approvals-email-people">{people(email.bcc)}</dd>
          <dt>Subject</dt>
          <dd className="approvals-email-people">{email.subject === "" ? "None" : printable(email.subject)}</dd>
        </dl>
        <div className="approvals-email-text" data-testid="email-text">
          {email.body === "" ? <i>This email has no text.</i> : printable(email.body.replace(/\r\n?/g, "\n"), true)}
        </div>
      </section>
      {email.formatted ? <p className="approvals-note">This email also has formatting, such as links or bold text, that isn&apos;t shown here. Open it in {MAIL_NAME[email.service]} to see it.</p> : null}
      {pending ? (
        <p className="approvals-note">
          {email.stage === "send" ? "Wrong address? Choose “Don't send” and tell Wright which mailbox to use. " : ""}Only you can answer this.
          {email.stage === "send" ? "" : always === undefined ? " There is no “Always” for sending email." : " Studio has no “Always” of its own for sending email."}
        </p>
      ) : null}
    </div>
  );
}
