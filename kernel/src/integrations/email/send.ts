// Sending an email the owner said yes to (D212, D220). An agent only proposes:
// `kernel_email_send` reads the draft and files a card here, and the kernel
// sends, itself, after the owner's yes. Every step that needs the owner is one
// card of its own, held by the kernel (`../../approvals/store.ts`
// `EMAIL_SEND_CARD_SOURCE`), so no standing allowance, Manager or session can
// answer one:
//
//   send      the whole email as it would go out. Yes: the draft is read again,
//             and only if it is still exactly that, `send_message` is called with it.
//   service   the mail service's own question, which it puts before a send and
//             which must be shown to the person (Google's elicitation guide). Yes:
//             the draft is compared once more and the owner's answer carried back.
//             When Gmail offers it, the owner may press its "always" for these recipients (D257):
//             Gmail then stops asking about them. Studio keeps no list, and still files a `send` card every time.
//   unknown   nobody knows how the send ended (`unknown_why`). Yes: it was sent. No: ask again.
//
// A draft that changed is not sent: a new card shows it as it is now. A send
// whose end is unknown (a lost connection, a kernel restart in the middle) is
// never tried again by itself. State lives in the append-only `events` log:
//
//   email_send_started  {approval_id, service?, gmail_always?}      just before the service is called; with the owner's "always"
//   email_send_settled  {approval_id, service?, outcome, text, …}   how the card ended, in kernel words; for a send
//                                                         that wasn't confirmed, `reason` says which case
//
// An event holds no recipient, subject or text, and `reason` only a case, codes and
// field names (also one line in the kernel's log). What Gmail itself said about a
// failed send is kept on the card alone (`./failure-words.ts`); `service_state`, what the
// service wants back with its answer, is its own opaque token. The email itself
// is kept on the card (the approval's payload), the owner's record of what they
// approved. Imports as `./tools.ts` does.
//
// A card is for one connection (D226): it keeps the connection's kind and slot
// and its address, and both must still match, checked again right before the
// service is called. No other connected mailbox ever stands in for it, at either service.
//
// A Yahoo mailbox (D320) has the `send` and `unknown` cards only: Yahoo asks nothing of its own, and is handed the text on
// the card, not a draft's id. Its texts are its own where Google's steps have no match there.
import { EMAIL_SEND_CARD_SOURCE, EMAIL_SEND_SETTLED, requestApproval } from "../../approvals/store.js";
import type { EmailSendOutcome } from "../../approvals/store.js";
import { host } from "../../host/current.js";
import type { KeychainReader } from "../../auth/keychain.js";
import { emptyConsolePart } from "../../console/types.js";
import type { DueWorkContext } from "../../loop/types.js";
import { NO_REF, appendEvent } from "../../loop/internal.js";
import { enqueueEvent } from "../../loop/queue.js";
import { doubtYahooDraft, setYahooDraftState, untidiedYahooDrafts, yahooDraftDoubted, yahooDraftState } from "./yahoo/draft-state.js";
import { sinceWrite } from "../../store/since-write.js";
import type { Store } from "../../store/store.js";
import type { McpHttpOptions } from "../mcp/client.js";
import { emailCardAccount, isUsableMcpStatus, mailAccountRow, mailRow, mailRows, mailServiceName, sendPermissionNeed } from "../mcp/rows.js";
import type { MailAccount, NoAccount, SendPermissionNeed } from "../mcp/rows.js";
import { signInOf } from "../mcp/tools.js";
import type { IntegrationsPart } from "../types.js";
import { EmailServiceError, gmailService } from "./gmail.js";
import { failureWords } from "./failure-words.js";
import { openYahoo } from "./yahoo/connector.js";
import type { YahooDeps } from "./yahoo/service.js";
import type { EmailDraft, EmailSendQuestion, EmailSendReason, EmailService } from "./gmail.js";
import { words } from "../../host/words.js";

export const EMAIL_SEND_STARTED = "email_send_started";

/** Why a card asks about an email the owner already answered once. */
export type EmailCardNote = "changed" | "not_reached" | "asked_again";

/** Why nobody knows how a send ended. `answer`: Gmail answered, but not with a yes or a no. `error`: it reported an error with no code, and the draft is still there. A code here means Google was slow or failing, and the send may still finish. `stopped`: Studio did not see the end. `internal`: Studio failed after it asked Gmail. `not_looked`: the owner says it wasn't sent, and Studio couldn't look in Sent (Yahoo). */
export type EmailUnknownWhy = "dropped" | "timeout" | "answer" | "error" | "stopped" | "internal" | "not_looked";

const UNKNOWN_WORDS: Readonly<Record<EmailUnknownWhy, string>> = Object.freeze({
  dropped: "The connection dropped while sending.",
  timeout: "{mail} took too long to answer.",
  answer: "{mail}'s answer didn't say whether it was sent.",
  // A draft still there proves nothing by itself: Google doesn't say how soon a sent one goes.
  error: "Gmail reported an error, and the draft is still in your Drafts folder, so the email was probably not sent.",
  stopped: "Studio stopped before it saw how the sending ended.",
  internal: "Something failed inside Studio while it was sending.",
  not_looked: "Studio couldn't look in your Sent folder just now, so nothing was sent again.",
});

/** The service of a card's mailbox, by name. The texts below that name none of Google's own steps say it in place of `{mail}`. */
const named = (text: string, card: Pick<EmailCard, "account">): string => text.replaceAll("{mail}", mailServiceName(card.account));
const isYahoo = (card: Pick<EmailCard, "account">): boolean => card.account?.kind === "yahoo";
/** Said in the events for a Yahoo mailbox only: an event without it is Gmail's, as every one before D320 is. */
const serviceOf = (card: Pick<EmailCard, "account">): { readonly service?: "yahoo" } => (isYahoo(card) ? { service: "yahoo" } : {});

/** Why Studio couldn't get as far as sending, for a Yahoo mailbox (D320). */
function yahooNotReachedWords(why: EmailSendReason["case"]): string {
  switch (why) {
    case "dropped":
      return "The connection to Yahoo Mail failed.";
    case "timeout":
      return "Yahoo Mail took too long to answer.";
    case "sign_in":
    case "sign_in_expired":
      return "Yahoo no longer accepts Studio's password for this mailbox. Paste a new one in Integrations.";
    case "keychain":
      return `Studio couldn't read its Yahoo password from this ${words().computer}'s ${words().keyStore}.`;
    case "not_connected":
      return "This Yahoo mailbox wasn't connected.";
    case "draft_refused":
      return "Yahoo refused to open the draft just then.";
    case "unreadable":
      return "Studio couldn't read Yahoo Mail's answer.";
    default:
      return "Something failed inside Studio.";
  }
}

/** Why nothing was sent after Yahoo was asked to (D320). */
function yahooRefusedWords(why: EmailSendReason["case"]): string {
  const drafts = "The draft is still in your Drafts folder.";
  switch (why) {
    case "recipient_refused":
      return `Nothing was sent, to anybody: Yahoo refused one of the addresses. ${drafts}`;
    case "not_connected":
      return `Nothing was sent: this Yahoo mailbox was disconnected, or got a new password, just before. ${drafts}`;
    case "draft_changed":
      return "Nothing was sent: the draft changed or went away just before it was sent. Ask again.";
    case "not_reached":
      return `Nothing was sent: the connection to Yahoo Mail failed before the email was handed over. ${drafts} Ask again.`;
    case "not_reached_timeout":
      return `Nothing was sent: Yahoo Mail took too long to answer before the email was handed over. ${drafts} Ask again.`;
    case "sign_in":
      return `Nothing was sent: Yahoo did not accept Studio's password for sending. ${drafts} If it happens again, paste a new password in Integrations.`;
    case "draft_refused":
      return "Nothing was sent: Yahoo refused to open the draft just then. Ask again.";
    case "internal":
      return `Nothing was sent: Studio couldn't put the email together. ${drafts}`;
    default:
      return `Nothing was sent: Yahoo refused to send it. ${drafts}`;
  }
}

/** Why Studio couldn't get as far as sending: only what is known, and that it isn't when it isn't. */
function notReachedWords({ case: why, http_status: status }: EmailSendReason, card: Pick<EmailCard, "account">): string {
  if (isYahoo(card)) return yahooNotReachedWords(why);
  switch (why) {
    case "dropped":
      return "The connection to Gmail failed.";
    case "timeout":
      return "Gmail took too long to answer.";
    case "sign_in":
      return status === 403 ? "Google refused access. Studio doesn't know why." : "Google didn't accept Studio's sign-in.";
    // Saved in the card, so only what stays true: what to do about it is read afresh with each card (`email_needs`).
    case "permission_needed":
    case "permission_changed":
      return "Google hadn't allowed Studio to send from this mailbox yet.";
    case "sign_in_expired":
      return "Studio's sign-in at Google had run out.";
    case "keychain":
      return `Studio couldn't read its Gmail sign-in from this ${words().computer}'s ${words().keyStore}.`;
    case "not_connected":
      return "Gmail wasn't connected.";
    case "draft_refused":
      return "Google refused to open the draft just then.";
    case "unreadable":
      return "Studio couldn't read Gmail's answer.";
    default:
      return "Something failed inside Studio.";
  }
}

/** Why nothing was sent after Gmail was asked to. */
function refusedWords({ case: why, http_status: status }: EmailSendReason, card: Pick<EmailCard, "account">): string {
  if (isYahoo(card)) return yahooRefusedWords(why);
  const drafts = "The draft is still in your Drafts folder.";
  if (why === "question_unknown") return `Nothing was sent: Gmail asked something Studio can't show. ${drafts}`;
  if (why === "not_called") return "Nothing was sent: the address saved for Gmail is not one Studio will call. Connect Gmail again in Integrations, then ask again.";
  if (why !== "sign_in") return `Nothing was sent: Gmail refused to send it. ${drafts}`;
  if (status === 403) return `Nothing was sent: Google refused access. Studio doesn't know why. ${drafts} If it happens again, connect Gmail again in Integrations.`;
  return "Nothing was sent: Gmail did not accept Studio's sign-in for sending. Connect Gmail again in Integrations, then ask again.";
}

/** A failed reading of the draft, as a reason. */
function draftReason(err: unknown): EmailSendReason {
  if (!(err instanceof EmailServiceError)) return { case: "internal", step: "draft" };
  const cases: Readonly<Partial<Record<typeof err.code, EmailSendReason["case"]>>> = { unreachable: "dropped", timeout: "timeout", unauthorized: "sign_in", refused_url: "not_called", refused: "draft_refused", not_plain: "draft_refused" };
  return { case: cases[err.code] ?? "unreadable", step: "draft", ...err.facts };
}

/** Why there is no usable sign-in (`signInOf`'s refusal, by its code). */
function signInReason(err: unknown): EmailSendReason {
  const code = err instanceof Error ? err.message.split(":", 1)[0] : "";
  return { case: code === "keychain_failed" ? "keychain" : code === "connector_expired" ? "sign_in_expired" : code === "connector_missing" ? "not_connected" : "internal", step: "sign_in" };
}

/** A card's payload. The email is untrusted text, shown only. */
export interface EmailCard {
  readonly source: typeof EMAIL_SEND_CARD_SOURCE;
  readonly stage: "send" | "service" | "unknown";
  readonly mailbox: string;
  /** The connection it was made for. Absent on a card from before there could be several. */
  readonly account?: MailAccount;
  readonly draft_id: string;
  readonly asked_session: number;
  readonly email: EmailDraft;
  readonly note?: EmailCardNote;
  /** Stage `service`: its question and its own words for the two answers. */
  readonly question?: Pick<EmailSendQuestion, "title" | "message" | "allow" | "deny" | "always">;
  /** Stage `unknown`; absent on a card filed before it was recorded. */
  readonly unknown_why?: EmailUnknownWhy;
  /** Note `not_reached`: why, in the kernel's words. */
  readonly why?: string;
  /** What is recorded about the failure this card follows. */
  readonly reason?: EmailSendReason;
  /** What Gmail said about it, made safe (`failureWords`). For the owner only: on the card whose yes was tried, and on the one that follows. */
  readonly gmail_said?: string;
}

interface CardRow {
  readonly id: number;
  readonly action: string;
  readonly requesting_agent: string;
  readonly status: string;
  readonly decision: string | null;
  readonly decided_by: string | null;
  readonly payload_json: string;
}

const ACTIONS: Readonly<Record<EmailCard["stage"], string>> = Object.freeze({
  send: "send an email",
  service: "send an email: Gmail asks you too",
  unknown: "check whether an email was sent",
});

const CARDS = `SELECT id, action, requesting_agent, status, decision, decided_by, payload_json FROM approvals a
  WHERE requesting_session IS NULL AND json_valid(payload_json) AND json_extract(payload_json, '$.source') = '${EMAIL_SEND_CARD_SOURCE}'`;

/** The email cards that still need something: pending, or decided and not settled. Oldest first. */
function openCards(store: Store): readonly CardRow[] {
  return store
    .prepare<[string], CardRow>(`${CARDS} AND (status = 'pending' OR NOT EXISTS (SELECT 1 FROM events e WHERE e.kind = ? AND json_extract(e.payload_json, '$.approval_id') = a.id)) ORDER BY id`)
    .all(EMAIL_SEND_SETTLED);
}

const cardOf = (row: CardRow): EmailCard => JSON.parse(row.payload_json) as EmailCard;


const NO_ACCOUNT_WORDS: Readonly<Record<NoAccount, string>> = Object.freeze({
  gone: "Nothing was sent: that mailbox is not connected any more.",
  moved: "Nothing was sent: that mailbox was disconnected and connected again after this card was made, so it needs a new card.",
  unclear: "Nothing was sent: this card doesn't say which connected Gmail it is for, so it needs a new card.",
});

const same = (a: EmailDraft, b: EmailDraft): boolean => {
  const key = (d: EmailDraft): string => JSON.stringify([d.from, d.to, d.cc, d.bcc, d.subject, d.body, d.html]);
  return key(a) === key(b);
};

/** The most text a card shows. A longer email can't be read as a whole there, so it is not sent from Studio. */
export const EMAIL_CARD_MAX = 200_000;

/** Why this draft can't be put to the owner, or nothing. */
function unsendable(email: EmailDraft, card: Pick<EmailCard, "account">): string | undefined {
  if (email.to.length + email.cc.length + email.bcc.length === 0) return "it names nobody to send it to";
  if (JSON.stringify(email).length > EMAIL_CARD_MAX) return named("it is too long to show the owner in full, so they would have to send it from {mail}", card);
  return undefined;
}

/** What a newer card for the same draft replaces. A draft's id is only its own account's; the first account keeps the subject it always had. */
const subjectOf = (card: Pick<EmailCard, "account" | "draft_id">): string => `email-draft:${card.account === undefined || card.account.slot === "" ? "" : `${card.account.slot}:`}${card.draft_id}`;

/** File one card. A `send` card takes the place of an older one still waiting for the same draft. */
function fileCard(store: Store, agent: string | null, card: Omit<EmailCard, "source">, now: Date): number {
  return requestApproval(
    store,
    { agent, sessionId: null, action: ACTIONS[card.stage], payload: { source: EMAIL_SEND_CARD_SOURCE, ...card }, source: "tool", ...(card.stage === "send" ? { subject: subjectOf(card) } : {}) },
    now,
  ).id;
}

export type EmailAsk = { readonly ok: true; readonly approval_id: number; readonly already: boolean; /** Nobody knows yet whether it was sent. */ readonly in_doubt?: true } | { readonly ok: false; readonly why: string };

/** An agent's ask to send draft `draftId`, which reads as `email` now: a card for the owner, or why there is none. */
export function askToSend(store: Store, ask: { readonly agent: string | null; readonly session: number; readonly mailbox: string; readonly account: MailAccount; readonly draftId: string; readonly email: EmailDraft }, now: Date): EmailAsk {
  const why = unsendable(ask.email, ask);
  if (why !== undefined) return { ok: false, why };
  return store.transaction((): EmailAsk => {
    const state = ask.account.kind === "yahoo" ? yahooDraftState(store, ask.mailbox, ask.draftId) : undefined;
    if (state === "sent" || state === "tidied") return { ok: false, why: "it was already sent" };
    const open = openCards(store).filter((r) => cardOf(r).draft_id === ask.draftId && cardOf(r).mailbox === ask.mailbox);
    // Decided and on its way, or at a later question: a second card could send it twice.
    const busy = open.find((r) => r.decided_by !== "kernel" && (r.status !== "pending" || cardOf(r).stage !== "send"));
    if (busy !== undefined) return { ok: true, approval_id: busy.id, already: true, ...(cardOf(busy).stage === "unknown" ? { in_doubt: true as const } : {}) };
    const isOwn = (card: EmailCard): boolean => {
      const own = emailCardAccount(store, card);
      return typeof own !== "string" && own.kind === ask.account.kind && own.slot === ask.account.slot;
    };
    const asked = open.find((r) => r.status === "pending" && isOwn(cardOf(r)) && same(cardOf(r).email, ask.email));
    if (asked !== undefined) return { ok: true, approval_id: asked.id, already: true };
    if (state === "sending") return { ok: false, why: "Studio can't tell whether it was already sent. Tell the owner, and do not make the same email again by yourself" };
    return { ok: true, approval_id: fileCard(store, ask.agent, { stage: "send", mailbox: ask.mailbox, account: ask.account, draft_id: ask.draftId, asked_session: ask.session, email: ask.email }, now), already: false };
  });
}

/** What the agent is told. It never learns more of the email than it had. */
const TELL: Readonly<Partial<Record<EmailSendOutcome, string>>> = Object.freeze({
  sent: "it was sent, once. Nothing to repeat.",
  owner_says_sent: "the owner says it was sent. Nothing to repeat.",
  denied: "the owner said no, so it was not sent. Do not ask again or send it another way unless the owner tells you to.",
  refused: "it was not sent.",
  withdrawn: "it was not sent: the mailbox was disconnected.",
});

/** The same for a card withdrawn because it names no account and several are connected. */
const UNCLEAR_TELL = "it was not sent: its card didn't say which of the owner's mailboxes it was for. Ask again with kernel_email_send if it is still wanted.";

/** What became of the owner's "always" for Gmail (D257), when they pressed it on this card. */
type AlwaysEnd = "taken" | "unsure" | "not_given";
const ALWAYS_WORDS: Readonly<Record<AlwaysEnd, string>> = Object.freeze({
  taken: "It also took your lasting yes for its recipients.",
  unsure: "Studio can't tell whether Gmail saved your lasting yes for its recipients.",
  not_given: "Gmail didn't get your lasting yes, so it will ask again.",
});
function alwaysEnd(store: Store, id: number, outcome: EmailSendOutcome): AlwaysEnd | undefined {
  if (eventOf(store, "approval_decided", "id", id)?.["gmail_always"] !== true) return undefined;
  if (eventOf(store, EMAIL_SEND_STARTED, "approval_id", id)?.["gmail_always"] !== true) return "not_given";
  return outcome === "sent" ? "taken" : "unsure";
}

/** Settle a card, and with it file the next one or tell the agent. One transaction. */
function settle(store: Store, row: CardRow, outcome: EmailSendOutcome, text: string, now: Date, more: { readonly next?: Omit<EmailCard, "source">; readonly url?: string | undefined; readonly service_state?: unknown; readonly reason?: EmailSendReason | undefined; readonly said?: string | undefined; readonly unclear?: boolean; readonly always_offered?: boolean } = {}): void {
  store.transaction(() => {
    if (more.said !== undefined) store.prepare("UPDATE approvals SET payload_json = json_set(payload_json, '$.gmail_said', ?) WHERE id = ?").run(more.said, row.id);
    const always = alwaysEnd(store, row.id, outcome);
    const next = more.next === undefined ? undefined : fileCard(store, row.requesting_agent, more.next, now);
    appendEvent(
      store,
      EMAIL_SEND_SETTLED,
      NO_REF,
      { approval_id: row.id, ...serviceOf(cardOf(row)), outcome, text: always === undefined ? text : `${text} ${ALWAYS_WORDS[always]}`, ...(always === undefined ? {} : { gmail_always: always }), ...(next === undefined ? {} : { next }), ...(more.url === undefined ? {} : { url: more.url }), ...(more.service_state === undefined ? {} : { service_state: more.service_state }), ...(more.reason === undefined ? {} : { reason: more.reason }), ...(more.unclear === true ? { unclear: true } : {}), ...(more.always_offered === undefined ? {} : { always_offered: more.always_offered }) },
      now.toISOString(),
    );
    // Written down with the card, so that no stop in between can have it offered and sent once more.
    if (isYahoo(cardOf(row))) {
      const went = outcome === "sent" || outcome === "owner_says_sent";
      // Once nobody knew, only a look in Sent that found nothing (`asked_again`) opens the draft again.
      const stays = outcome === "unknown" || (cardOf(row).stage === "unknown" && outcome !== "asked_again");
      if (outcome === "unknown") {
        // Also a card that was only about to send, when Studio couldn't look first.
        setYahooDraftState(store, cardOf(row).mailbox, cardOf(row).draft_id, "sending");
        doubtYahooDraft(store, cardOf(row).mailbox, cardOf(row).draft_id);
      }
      if (went || !stays) setYahooDraftState(store, cardOf(row).mailbox, cardOf(row).draft_id, went ? "sent" : "open");
    }
    const doubt = cardOf(row).stage === "unknown" && outcome === "refused";
    const tell = more.unclear === true ? UNCLEAR_TELL : doubt ? "Studio can't tell whether it was sent. Do not make the same email again by yourself." : TELL[outcome];
    if (next !== undefined || tell === undefined) return;
    const { draft_id: draft } = cardOf(row);
    enqueueEvent(store, { kind: "message", payload: { text: `approval ${row.id}, the email in draft ${draft}: ${tell}${outcome === "refused" ? ` ${text}` : ""}`, agent: row.requesting_agent, approval_id: row.id }, sourceRef: `approval:${row.id}` }, now);
  });
}

const eventOf = (store: Store, kind: string, field: string, id: number): Record<string, unknown> | undefined => {
  const json = store.prepare<[string, number], string>(`SELECT payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.${field}') = ? ORDER BY id DESC LIMIT 1`).pluck().get(kind, id);
  return json === undefined ? undefined : (JSON.parse(json) as Record<string, unknown>);
};

export interface EmailSenderDeps {
  /** Default: `host().secrets`, built when an email is first sent. */
  readonly keychain?: KeychainReader;
  readonly http?: McpHttpOptions;
  readonly yahoo?: YahooDeps;
  /** Where a send that wasn't confirmed writes its one line. Default: stderr, the kernel's log. */
  readonly warn?: (line: string) => void;
}

type Opened = { readonly ok: true; readonly mail: EmailService; readonly needs: SendPermissionNeed | undefined } | { readonly ok: false; readonly none: NoAccount } | { readonly ok: false; readonly none?: undefined; readonly reason: EmailSendReason };

/** The wait before the tidying is tried again: ten minutes, then twice as long each time, up to a day. It never stops: an unsent-looking draft of a sent email invites a second send at Yahoo. */
export const tidyWaitMs = (tries: number): number => Math.min(10 * 60_000 * 2 ** (tries - 1), 86_400_000);

/**
 * Moves each email card one step on. The service is never awaited on the
 * kernel's loop: a card in the middle of its step is kept in this process's
 * memory, and one that a restart cut off is told by its `started` event.
 */
export class EmailSender {
  readonly #running = new Map<number, Promise<void>>();
  /** By draft: the tidying after a send, how often it was tried since the kernel started, and when it may be again. */
  readonly #tidying = new Map<string, { work?: Promise<void> | undefined; tries: number; next: number }>();
  readonly #deps: EmailSenderDeps;
  #reader: KeychainReader | undefined;

  constructor(deps: EmailSenderDeps = {}) {
    this.#deps = deps;
    this.#reader = deps.keychain;
  }

  /** Resolves once every step in progress has ended (tests). */
  async idle(): Promise<void> {
    await Promise.all([...this.#running.values(), ...[...this.#tidying.values()].flatMap((t) => (t.work === undefined ? [] : [t.work]))]);
  }

  /** One pass: withdraw what a Disconnect made pointless, and take each answered card one step on. */
  pass(store: Store, now: () => Date): void {
    this.#tidy(store, now);
    for (const row of sinceWrite(store, "email-open-cards", () => openCards(store))) {
      if (this.#running.has(row.id)) continue;
      const card = cardOf(row);
      if (row.status === "pending") {
        const own = card.stage === "unknown" ? undefined : emailCardAccount(store, card);
        if (typeof own === "string") this.#withdraw(store, row, own, now());
        continue;
      }
      // A newer card for the same draft took this one's place.
      if (row.decided_by === "kernel") {
        settle(store, row, "replaced", "A newer card for the same draft took its place.", now());
        continue;
      }
      const yes = row.status === "approved" && row.decision === "once";
      if (card.stage === "unknown" && yes) settle(store, row, "owner_says_sent", "You said it was sent.", now());
      else if (card.stage !== "unknown" && !yes) settle(store, row, "denied", "You said no. The draft is still in your Drafts folder.", now());
      else if (eventOf(store, EMAIL_SEND_STARTED, "approval_id", row.id) !== undefined) this.#unknown(store, row, card, now());
      else {
        const step = this.#step(store, row, card, now)
          .catch(() => this.#failed(store, row, card, now()))
          .finally(() => this.#running.delete(row.id));
        this.#running.set(row.id, step);
      }
    }
  }

  /** After a Yahoo send: the copy in Sent and the draft away. It changes nothing about the sending, so a failure is tried again later, also after a restart. */
  #tidy(store: Store, now: () => Date): void {
    // One at a time: each is a sign-in at Yahoo.
    if ([...this.#tidying.values()].some((t) => t.work !== undefined)) return;
    for (const { draft_id: id, mailbox } of sinceWrite(store, "email-untidied", () => untidiedYahooDrafts(store))) {
      const at = this.#tidying.get(id) ?? { tries: 0, next: 0 };
      if (now().getTime() < at.next) continue;
      const own = mailAccountRow(store, mailbox);
      if (own === undefined || own.kind !== "yahoo" || !isUsableMcpStatus(own.status)) continue;
      at.tries++;
      at.next = now().getTime() + tidyWaitMs(at.tries);
      at.work = (async () => {
        const { mail } = openYahoo(store, { kind: "yahoo", slot: own.slot }, { ...this.#deps.yahoo, keychain: (this.#reader ??= host().secrets) }, now);
        await mail.tidy?.(id);
        setYahooDraftState(store, mailbox, id, "tidied");
        this.#tidying.delete(id);
      })()
        .catch(() => (this.#deps.warn ?? ((line: string) => void process.stderr.write(`${line}\n`)))(`studio: email draft ${id}: sent; the copy in Sent or the old draft could not be seen to (try ${at.tries})`))
        .finally(() => {
          at.work = undefined;
        });
      this.#tidying.set(id, at);
      return;
    }
  }

  #withdraw(store: Store, row: CardRow, why: NoAccount, now: Date): void {
    store.transaction(() => {
      const at = now.toISOString();
      if (store.prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = 'kernel', decided_at = ? WHERE id = ? AND status = 'pending'").run(at, row.id).changes !== 1) return;
      appendEvent(store, "approval_decided", NO_REF, { id: row.id, decision: "deny", by: "kernel", action: row.action, withdrawn_question: why === "unclear" ? "not_clear_which_mailbox" : "mailbox_disconnected" }, at);
      settle(store, row, "withdrawn", why !== "gone" ? NO_ACCOUNT_WORDS[why] : isYahoo(cardOf(row)) ? "Nothing was sent: that Yahoo Mail account was disconnected." : mailRows(store).some((r) => r.kind === "gmail" && r.status !== "disconnected") ? "Nothing was sent: that Gmail account was disconnected." : "Nothing was sent: Gmail was disconnected.", now, { unclear: why === "unclear" });
    });
  }

  #unknown(store: Store, row: CardRow, card: EmailCard, now: Date, reason?: EmailSendReason, said?: string): void {
    const { question: _q, note: _n, source: _s, why: _w, reason: _r, gmail_said: _g, ...rest } = card;
    const why: EmailUnknownWhy = reason === undefined ? "stopped" : reason.case === "dropped" || reason.case === "timeout" || reason.case === "internal" ? reason.case : reason.case === "draft_there" && reason.service_code === undefined ? "error" : "answer";
    settle(store, row, "unknown", `${named(UNKNOWN_WORDS[why], card)} Studio can't tell whether it was sent, and doesn't try again by itself.`, now, { next: { ...rest, stage: "unknown", unknown_why: why, ...(reason === undefined ? {} : { reason }), ...(said === undefined ? {} : { gmail_said: said }) }, reason, said });
  }

  /** A step that broke off: before the service was called nothing was sent, after it nobody knows. */
  #failed(store: Store, row: CardRow, card: EmailCard, now: Date): void {
    try {
      if (eventOf(store, EMAIL_SEND_SETTLED, "approval_id", row.id) !== undefined) return;
      if (eventOf(store, EMAIL_SEND_STARTED, "approval_id", row.id) !== undefined) this.#unknown(store, row, card, now, { case: "internal" });
      else if (card.stage === "unknown" && isYahoo(card)) this.#unknown(store, row, card, now, { case: "internal" });
      else this.#again(store, row, card, card.email, "not_reached", now, { case: "internal" });
    } catch {
      // The store is closing: the next start reads the same events and takes the same step.
    }
  }

  /** Nothing was sent: a new card with the email as `email`. */
  #again(store: Store, row: CardRow, card: EmailCard, email: EmailDraft, note: EmailCardNote, now: Date, reason: EmailSendReason = { case: "internal" }): void {
    const cause = note === "not_reached" ? { why: notReachedWords(reason, card), reason } : {};
    const why: Record<EmailCardNote, string> = {
      changed: "Nothing was sent: the draft is not what this card shows any more. A new card shows it as it is now.",
      not_reached: `Nothing was sent. ${notReachedWords(reason, card)} A new card asks you again.`,
      asked_again: "You said it wasn't sent. A new card asks you again.",
    };
    settle(store, row, note, why[note], now, { next: { stage: "send", mailbox: card.mailbox, ...(card.account === undefined ? {} : { account: card.account }), draft_id: card.draft_id, asked_session: card.asked_session, email, note, ...cause }, reason: note === "not_reached" ? reason : undefined });
  }

  /** The way into the card's own mailbox, with that account's sign-in only. */
  #open(store: Store, card: EmailCard, now: Date): Opened {
    const own = emailCardAccount(store, card);
    if (typeof own === "string") return { ok: false, none: own };
    try {
      if (own.kind === "yahoo") return { ok: true, mail: openYahoo(store, own, { ...this.#deps.yahoo, keychain: (this.#reader ??= host().secrets) }, () => now).mail, needs: undefined };
      const { url, accessToken } = signInOf(store, { kind: "gmail", slot: own.slot }, () => (this.#reader ??= host().secrets), now);
      return { ok: true, mail: gmailService(url, accessToken, this.#deps.http), needs: sendPermissionNeed(mailRow(store, own)?.granted_tools ?? null) };
    } catch (err) {
      return { ok: false, reason: signInReason(err) };
    }
  }

  async #step(store: Store, row: CardRow, card: EmailCard, now: () => Date): Promise<void> {
    const refused = (text: string, reason?: EmailSendReason, said?: string): void => settle(store, row, "refused", text, now(), { reason, said });
    const closed = (o: Exclude<Opened, { ok: true }>): void => (o.none !== undefined ? refused(NO_ACCOUNT_WORDS[o.none]) : this.#again(store, row, card, card.email, "not_reached", now(), o.reason));
    const opened = this.#open(store, card, now());
    // The owner says it wasn't sent. Until Studio has looked in Sent, nobody knows (D320).
    const notLooked = (): void => {
      const { note: _n, source: _s, ...rest } = card;
      settle(store, row, "unknown", `${UNKNOWN_WORDS.not_looked} Studio still can't tell whether it was sent.`, now(), { next: { ...rest, stage: "unknown", unknown_why: "not_looked" } });
    };
    const doubted = card.stage === "unknown" && isYahoo(card);
    if (doubted && !opened.ok) return opened.none === undefined ? notLooked() : refused("Studio did not send it again: that mailbox was disconnected since, so it can't look in the Sent folder.");
    if (!opened.ok) return closed(opened);
    // The sign-in doesn't have the permission a send needs (D251): nothing is tried until the owner has signed in once more.
    const lacking = (needs: SendPermissionNeed): void => this.#again(store, row, card, card.email, "not_reached", now(), { case: needs, step: "sign_in" });
    if (card.stage !== "unknown" && opened.needs !== undefined) return lacking(opened.needs);

    let current: EmailDraft;
    try {
      current = await opened.mail.readDraft(card.draft_id);
    } catch (err) {
      const reason = draftReason(err);
      if (doubted && !(err instanceof EmailServiceError && err.code === "not_plain")) return notLooked();
      if (!(err instanceof EmailServiceError) || err.code !== "not_plain") return this.#again(store, row, card, card.email, "not_reached", now(), reason);
      // Gmail doesn't say why, so neither does Studio: what is known is that the draft can't be opened and nothing was sent now.
      return refused(
        card.stage === "unknown"
          ? named("Studio did not send it again: {mail} wouldn't open the draft, and didn't say why. That also happens once an email is sent, so look in your Sent folder.", card)
          : isYahoo(card)
            ? "Nothing was sent: Studio's draft is not in your Drafts folder any more. That happens when it was changed, sent or deleted in Yahoo Mail."
            : "Nothing was sent: Gmail wouldn't open the draft, and didn't say why. That happens when a file was added to it, or when it was sent or deleted in Gmail.",
        reason,
      );
    }
    const why = unsendable(current, card);
    if (why !== undefined) return refused(`Nothing was sent. The draft was changed, and now ${why}.`);
    if (card.stage === "unknown") {
      // The owner didn't find it. Studio looks as well: they may have looked too early, or in another folder.
      const found = await (opened.mail.wasSent?.(card.draft_id) ?? Promise.resolve(false)).catch(() => undefined);
      if (found === undefined) return notLooked();
      if (found) return settle(store, row, "sent", "It was sent: Studio found it in your Sent folder. Nothing was sent again.", now());
      return this.#again(store, row, card, current, "asked_again", now());
    }
    if (!same(card.email, current)) return this.#again(store, row, card, current, "changed", now());

    // The service's question came with a state of its own, which goes back with the owner's yes.
    const asked = card.stage === "service" ? eventOf(store, EMAIL_SEND_SETTLED, "next", row.id)?.["service_state"] : undefined;
    if (card.stage === "service" && asked === undefined) return refused("Nothing was sent: Gmail's question could not be answered.");

    // It was in doubt once, and a copy can reach Sent long after Studio looked: a last look before it goes.
    if (isYahoo(card) && yahooDraftDoubted(store, card.mailbox, card.draft_id)) {
      const found = await (opened.mail.wasSent?.(card.draft_id) ?? Promise.resolve(false)).catch(() => undefined);
      if (found === undefined) return notLooked();
      if (found) return settle(store, row, "sent", "It was sent the first time: Studio found it in your Sent folder. Nothing was sent again.", now());
    }

    // The mailbox may have been disconnected, or signed out, while the draft was read. Nothing is awaited from here to the call.
    const still = this.#open(store, card, now());
    if (!still.ok) return closed(still);
    if (still.needs !== undefined) return lacking(still.needs);
    const always = card.stage === "service" && (asked as EmailSendQuestion["state"]).always === true && eventOf(store, "approval_decided", "id", row.id)?.["gmail_always"] === true;
    store.transaction(() => {
      appendEvent(store, EMAIL_SEND_STARTED, NO_REF, { approval_id: row.id, ...serviceOf(card), ...(always ? { gmail_always: true } : {}) }, now().toISOString());
      if (isYahoo(card)) setYahooDraftState(store, card.mailbox, card.draft_id, "sending", now());
    });
    const result = await still.mail.sendDraft(card.draft_id, asked as EmailSendQuestion["state"] | undefined, always, card.email);
    const log = this.#deps.warn ?? ((line: string) => void process.stderr.write(`${line}\n`));
    if ("reason" in result) log(`studio: email card ${row.id}: ${result.kind}, ${JSON.stringify(result.reason)}`);
    const said = "reason" in result ? failureWords(result.said, current, card.draft_id) : undefined;
    switch (result.kind) {
      case "sent":
        settle(store, row, "sent", isYahoo(card) ? "Yahoo Mail accepted it. Studio looks for the copy in your Sent folder, and adds one if there is none." : "Gmail confirmed it. It is in your Sent folder.", now(), { url: result.url });
        // The card is settled first: whatever becomes of the tidying, a sent email is never asked about again.
        this.#tidy(store, now);
        await this.#tidying.get(card.draft_id)?.work;
        return;
      case "asks": {
        const { state, ...question } = result.question;
        const always_offered = question.always !== undefined;
        log(`studio: email card ${row.id}: Gmail asks; "always" for these recipients offered: ${always_offered ? "yes" : "no"}`);
        const { note: _note, source: _source, why: _why, reason: _reason, gmail_said: _said, ...rest } = card;
        return settle(store, row, "service_asks", "Nothing was sent yet: Gmail wants your answer too, on a card of its own.", now(), { next: { ...rest, stage: "service", question }, service_state: state, always_offered });
      }
      case "refused":
      case "unauthorized":
        return refused(refusedWords(result.reason, card), result.reason, said);
      case "unknown":
        return this.#unknown(store, row, card, now(), result.reason, said);
    }
  }
}

/** The `email` part: the due work that carries out the owner's answers. The session tools are built per session (`./tools.ts`). */
export function makeEmailPart(sender: EmailSender = new EmailSender()): IntegrationsPart {
  const pass = (ctx: DueWorkContext): void => sender.pass(ctx.store, ctx.now);
  return Object.freeze({ ...emptyConsolePart("email"), dueWork: Object.freeze([pass]) });
}

export const emailPart: IntegrationsPart = makeEmailPart();
