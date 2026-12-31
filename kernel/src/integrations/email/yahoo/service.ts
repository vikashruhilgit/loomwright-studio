// Yahoo Mail behind the kernel's email actions (D320): the second `EmailService`, beside `../gmail.ts`. Gmail does part of
// the work at Google that has to be done here: putting a reply together, keeping one identity for a draft that is saved
// again with every change, and the copy in Sent.
//
// A draft. IMAP can't change a message, so each change saves a new one, and Yahoo gives it a new number. Agents, cards and
// `email_drafts` hold Studio's own id for it (`yahoo_drafts`, migration 65), which stays. The new version is saved before the
// old one is removed, and only a number recorded there is ever removed, in the Drafts folder alone. When the owner changes
// a draft at Yahoo it gets a number Studio doesn't know: Studio then leaves it alone and says the draft is gone.
//
// Sending. Yahoo asks nothing of its own, so the owner's card is the only question. What goes out is put together from the
// email on that card, once the draft still says the same, and handed over once (`smtp.ts`).
import { randomBytes } from "node:crypto";
import type { Store } from "../../../store/store.js";
import { cleanBody, cleanLine } from "../../untrusted-text.js";
import { EmailServiceError } from "../gmail.js";
import type { EmailConversation, EmailDraft, EmailDraftFields, EmailMessage, EmailSendReason, EmailSendResult, EmailService } from "../gmail.js";
import { composeEmail, messageIds, newMessageId } from "./compose.js";
import type { OutgoingEmail } from "./compose.js";
import { yahooDraftState, yahooHandedAt } from "./draft-state.js";
import { MAILBOX_TIMES, messageOf, withMailbox } from "./mailbox.js";
import type { DraftFound, Head, Mailbox, MailboxTimes } from "./mailbox.js";
import { yahooQuery } from "./search-words.js";
import { PLAIN_ADDRESS, YAHOO_SERVERS } from "./servers.js";
import type { YahooLogin, YahooServers } from "./servers.js";
import { smtpSend } from "./smtp.js";
import type { SmtpTimes } from "./smtp.js";

export interface YahooDeps {
  /** Tests only: a made-up server. Default: Yahoo's. */
  readonly servers?: YahooServers;
  readonly times?: MailboxTimes;
  readonly smtpTimes?: SmtpTimes;
  /** The wait before each further look for the copy in Sent. */
  readonly copyWaitMs?: number;
  readonly now?: () => Date;
  /** Asked right before an email is handed over: whether the mailbox is still connected with this password. The draft is read just before, which takes a moment. */
  readonly stillConnected?: () => boolean;
}

/** The most characters of the earlier email a reply quotes. */
const QUOTE_MAX = 50_000;

/** Yahoo's present number for Studio's draft `id` in `mailbox`. */
const numberOf = (store: Store, mailbox: string, id: string): string | undefined => store.prepare<[string, string], string>("SELECT email_id FROM yahoo_drafts WHERE draft_id = ? AND mailbox = ?").pluck().get(id, mailbox);

const sameEmail = (a: EmailDraft, b: EmailDraft): boolean => {
  const key = (d: EmailDraft): string => JSON.stringify([d.from, d.to, d.cc, d.bcc, d.subject, d.body, d.html]);
  return key(a) === key(b);
};

/** The conversations in `heads` (newest first), each with the emails that were found. How many it has in all isn't known. */
function conversationsOf(heads: readonly Head[]): EmailConversation[] {
  const byThread = new Map<string, EmailMessage[]>();
  for (const head of heads) {
    const list = byThread.get(head.thread);
    if (list === undefined) byThread.set(head.thread, [messageOf(head)]);
    else list.unshift(messageOf(head));
  }
  return [...byThread].map(([thread_id, messages]) => ({ thread_id, messages }));
}

/** The earlier email under a reply, as mail apps write it. */
function quoted(m: EmailMessage): string {
  const all = cleanBody(m.body ?? "").trim();
  const text = all.length > QUOTE_MAX ? `${all.slice(0, QUOTE_MAX)}\n[…]` : all;
  const on = m.date === "" ? "" : `On ${m.date.slice(0, 16).replace("T", " ")} UTC, `;
  return `${on}${cleanLine(m.from)} wrote:\n${text.split("\n").map((l) => (l === "" ? ">" : `> ${l}`)).join("\n")}`;
}

/** Whom a reply goes to when the agent names nobody. Never somebody the email doesn't say: an address Studio can't write to is refused, not left out. */
function answerTo({ message, replyTo }: { readonly message: EmailMessage; readonly replyTo: readonly string[] }, mailbox: string): string[] {
  const plain = (who: string): string => /<([^<>]+)>$/.exec(who)?.[1] ?? who;
  const own = (address: string): boolean => address.toLowerCase() === mailbox;
  // A reply to an email the owner sent goes on to whom that one went to.
  const list = own(plain(message.from)) ? message.to.map(plain) : replyTo;
  const others = list.filter((a) => !own(a));
  const answer = others.length > 0 ? others : own(plain(message.from)) ? [mailbox] : [];
  if (answer.length === 0 || !answer.every((a) => PLAIN_ADDRESS.test(a))) throw new EmailServiceError("reply_address");
  return answer;
}

export function yahooService(store: Store, login: YahooLogin, deps: YahooDeps = {}): EmailService {
  const servers = deps.servers ?? YAHOO_SERVERS;
  const now = deps.now ?? ((): Date => new Date());
  const mailbox = login.address.toLowerCase();
  const open = <T>(work: (m: Mailbox) => Promise<T>): Promise<T> => withMailbox(login, servers, work, deps.times ?? MAILBOX_TIMES);

  /** Refuse a draft that went out, or may have: a change or a second card would send it twice. */
  function notSent(id: string, sendingToo: boolean): void {
    const state = yahooDraftState(store, mailbox, id);
    if (state === "sent" || state === "tidied" || (sendingToo && state === "sending")) throw new EmailServiceError("already_sent");
  }

  /** Studio's draft `id` as it stands. `not_plain`: it is gone, or not the plain text Studio saved. */
  async function draftOf(m: Mailbox, id: string): Promise<{ readonly number: string; readonly found: DraftFound; readonly email: EmailDraft }> {
    const number = numberOf(store, mailbox, id);
    const found = number === undefined ? undefined : await m.draft(number);
    if (number === undefined || found === undefined || !found.plain) throw new EmailServiceError("not_plain");
    const { from, to, cc, subject } = found.message;
    // Every draft ends with the line break it was written with.
    return { number, found, email: { from, to, cc, bcc: found.bcc, subject, body: found.body.replace(/\n$/, ""), html: "" } };
  }

  async function save(m: Mailbox, email: OutgoingEmail): Promise<string> {
    return m.saveDraft(composeEmail(email, { bcc: true, date: now() }), email.messageId);
  }

  return {
    async search(query, limit) {
      const asked = yahooQuery(query, now());
      if (asked === undefined) throw new EmailServiceError("search_words");
      // More emails than conversations are asked for, as one conversation can hold many.
      const { found, more, unlooked } = await open((m) => m.search(asked, 60));
      const conversations = conversationsOf(found);
      return { conversations: conversations.slice(0, limit), more: more || conversations.length > limit, ...(unlooked ? { unlooked: true } : {}) };
    },
    async readConversation(threadId) {
      // One email nobody can read, as one made of tens of thousands of parts, takes the connection with it: the others are read without it.
      const skip = new Set<string>();
      let at: string | undefined;
      const readOnce = (): ReturnType<Mailbox["readConversation"]> => open((m) => m.readConversation(threadId, skip, (id) => void (at = id)));
      const read = async (): ReturnType<Mailbox["readConversation"]> => {
        for (;;) {
          at = undefined;
          try {
            return await readOnce();
          } catch (err) {
            const code = err instanceof EmailServiceError ? err.code : "protocol";
            if (at === undefined || skip.has(at) || skip.size >= 10 || (code !== "unreachable" && code !== "protocol")) throw err;
            skip.add(at);
          }
        }
      };
      const { messages, total, incomplete } = await read();
      return { thread_id: threadId, messages_total: total, messages, ...(incomplete ? { incomplete: true } : {}) };
    },
    readMessage: (messageId) => open((m) => m.readMessage(messageId)),
    createDraft: (fields, replyTo) =>
      open(async (m) => {
        const answered = replyTo === undefined ? undefined : await m.forReply(replyTo);
        const answer = answered === undefined || fields.to !== undefined ? [] : answerTo(answered, mailbox);
        const before = answered === undefined ? "" : cleanLine(answered.message.subject);
        const email: OutgoingEmail = {
          from: login.address,
          to: fields.to ?? answer,
          cc: fields.cc ?? [],
          bcc: fields.bcc ?? [],
          subject: fields.subject ?? (answered === undefined ? "" : /^re:/i.test(before) ? before : `Re: ${before}`),
          body: `${fields.body ?? ""}${answered === undefined ? "" : `\n\n${quoted(answered.message)}`}`,
          messageId: newMessageId(login.address),
          ...(answered === undefined ? {} : { inReplyTo: answered.messageId, references: [...messageIds(answered.references), ...messageIds(answered.messageId)] }),
        };
        const number = await save(m, email);
        const id = `y${randomBytes(12).toString("hex")}`;
        store.prepare("INSERT INTO yahoo_drafts (draft_id, mailbox, email_id) VALUES (?, ?, ?)").run(id, mailbox, number);
        return { draft_id: id };
      }),
    changeDraft: (draftId, fields: EmailDraftFields) =>
      open(async (m) => {
        notSent(draftId, true);
        const { number, found, email } = await draftOf(m, draftId);
        const next: OutgoingEmail = {
          from: login.address,
          to: fields.to ?? email.to,
          cc: fields.cc ?? email.cc,
          bcc: fields.bcc ?? email.bcc,
          subject: fields.subject ?? email.subject,
          body: fields.body ?? email.body,
          messageId: newMessageId(login.address),
          inReplyTo: found.inReplyTo,
          references: messageIds(found.references),
        };
        const saved = await save(m, next);
        // Two changes at once: the later one finds the number changed, and takes its own version back.
        const mine = store.prepare("UPDATE yahoo_drafts SET email_id = ? WHERE draft_id = ? AND mailbox = ? AND email_id = ? AND state = 'open'").run(saved, draftId, mailbox, number).changes === 1;
        const gone = await m.removeDraft(mine ? number : saved).catch(() => false);
        if (!mine) throw new EmailServiceError(yahooDraftState(store, mailbox, draftId) === "open" ? "refused" : "already_sent");
        return { draft_id: draftId, ...(gone ? {} : { old_left: true }) };
      }),
    readDraft: (draftId) =>
      open(async (m) => {
        notSent(draftId, false);
        return (await draftOf(m, draftId)).email;
      }),
    async sendDraft(draftId, _answer, _always, approved): Promise<EmailSendResult> {
      const no = (reason: EmailSendReason, said?: string): EmailSendResult => ({ kind: "refused", reason, ...(said === undefined ? {} : { said }) });
      if (approved === undefined) return no({ case: "draft_changed" });
      let read;
      try {
        read = await open((m) => draftOf(m, draftId));
      } catch (err) {
        const code = err instanceof EmailServiceError ? err.code : "protocol";
        if (code === "unauthorized") return { kind: "unauthorized", reason: { case: "sign_in" } };
        return no({ case: code === "not_plain" ? "draft_changed" : code === "timeout" ? "not_reached_timeout" : code === "unreachable" ? "not_reached" : "draft_refused" });
      }
      if (!sameEmail(read.email, approved)) return no({ case: "draft_changed" });
      const { found } = read;
      let source: Buffer;
      try {
        source = composeEmail(
          { ...approved, from: login.address, messageId: found.messageId, inReplyTo: found.inReplyTo, references: messageIds(found.references) },
          { bcc: false, date: now() },
        );
      } catch {
        return no({ case: "internal" });
      }
      if (deps.stillConnected?.() === false) return no({ case: "not_connected" });
      const result = await smtpSend(login, servers, [...approved.to, ...approved.cc, ...approved.bcc], source, deps.smtpTimes, () => deps.stillConnected?.() !== false);
      if (result.kind === "unknown") return { kind: "unknown", reason: { case: result.why } };
      if (result.kind === "not_sent") {
        const facts = result.code === undefined ? {} : { service_code: result.code };
        const which = ({ sign_in: "sign_in", recipient: "recipient_refused", email: "said_no", unreachable: "not_reached", timeout: "not_reached_timeout", stopped: "not_connected" } as const)[result.stage];
        return result.stage === "sign_in" ? { kind: "unauthorized", reason: { case: which, ...facts }, ...(result.said === undefined ? {} : { said: result.said }) } : no({ case: which, ...facts }, result.said);
      }
      return { kind: "sent" };
    },
    wasSent: (draftId) => open(async (m) => m.inSent((await draftOf(m, draftId)).found.messageId)),
    tidy: (draftId) =>
      open(async (m) => {
        const number = numberOf(store, mailbox, draftId);
        const found = number === undefined ? undefined : await m.draft(number);
        if (number === undefined || found === undefined) return;
        let copy = await m.inSent(found.messageId);
        for (let i = 0; i < 2 && !copy; i++) {
          await new Promise((resolve) => setTimeout(resolve, deps.copyWaitMs ?? 4_000));
          copy = await m.inSent(found.messageId);
        }
        if (!copy) {
          const { email } = await draftOf(m, draftId);
          await m.addToSent(composeEmail({ ...email, from: login.address, messageId: found.messageId, inReplyTo: found.inReplyTo, references: messageIds(found.references) }, { bcc: false, date: yahooHandedAt(store, mailbox, draftId) ?? now() }));
        }
        if (!(await m.removeDraft(number))) throw new EmailServiceError("refused");
      }),
  };
}
