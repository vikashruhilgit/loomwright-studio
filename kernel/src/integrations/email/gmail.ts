// Gmail behind the kernel's email actions (D214): the one file that knows
// Google's tool names, arguments and answer shapes. `tools.ts` asks for a
// search, a conversation, a message or a draft in the kernel's own words, so
// another mail service would be another `EmailService`, with no change to a
// tool, a tick or a playbook.
//
// Google's answers are untrusted (invariant 3), and everything in an email is
// its sender's. Each field is read by name and checked; anything else is
// dropped. An id reaches Google only in the shape of one. What the server says
// about a failure is never kept: a failure is a fixed code.
//
// Read from Google's tool pages on 2026-12-25 (the shapes are NEEDS
// VERIFICATION live, `docs/OPEN_QUESTIONS.md` D214). Two facts the code leans on:
//   - `update_draft` removes attachments it is not handed again, and
//     `get_draft` does not list them; but it answers the `RAW` form only for a
//     draft with a body alone. So a draft is changed only once it reads as RAW.
//   - `update_draft` keeps the old value of a field sent empty.
//
// Sending (D220) names a draft and nothing else, so what goes out is the draft
// as it stands. On a personal account Google puts its own question before every
// send to someone else (its elicitation guide, read 2026-12-26), and says it
// must be shown to the person: `sendDraft` hands it back, and never answers it.
import { McpClientError, callMcpToolAsking, callMcpToolData } from "../mcp/client.js";
import type { McpAnswerFacts, McpAskingResult, McpHttpOptions, McpQuestionAnswer } from "../mcp/client.js";

/** A message or a draft in Google's id shape. */
export const EMAIL_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** One message as the kernel reads it. Every text is its sender's: untrusted data. */
export interface EmailMessage {
  readonly message_id: string;
  readonly from: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly date: string;
  readonly subject: string;
  /** A search's preview. */
  readonly preview?: string;
  /** A read's whole body, as plain text. */
  readonly body?: string;
  /** The attached files' names: Studio opens none. */
  readonly attachments?: readonly string[];
}

export interface EmailConversation {
  readonly thread_id: string;
  /** Messages in the whole conversation: a search answers only some of them. Absent when the service doesn't say. */
  readonly messages_total?: number;
  readonly messages: readonly EmailMessage[];
  /** A read that couldn't look everywhere for the conversation (Yahoo). */
  readonly incomplete?: true;
}

/** What a draft says. An absent field of a change keeps what the draft has. */
export interface EmailDraftFields {
  readonly to?: readonly string[] | undefined;
  readonly cc?: readonly string[] | undefined;
  readonly bcc?: readonly string[] | undefined;
  readonly subject?: string | undefined;
  readonly body?: string | undefined;
}

export interface SavedDraft {
  readonly draft_id: string;
  /** Where the owner opens it, only when it is an address of Gmail's. */
  readonly url?: string;
  /** The version before the change is still in the Drafts folder too (Yahoo, which can't change a draft in place). */
  readonly old_left?: true;
}

/** A draft as it would go out. */
export interface EmailDraft {
  readonly from: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  /** Its text. For a draft with formatting alone, the service's plain version of it. */
  readonly body: string;
  /** Its formatted version, or empty. */
  readonly html: string;
  readonly url?: string;
}

/** The service's own question before it sends, with the answers Studio offers; `state` goes back with the answer. */
export interface EmailSendQuestion {
  readonly title: string;
  readonly message: string;
  readonly allow: string;
  readonly deny: string;
  /** Its words for allowing these recipients for good (D257). Absent when it didn't offer that. */
  readonly always?: string;
  /** `always`: it offered that answer. */
  readonly state: { readonly key: string; readonly field: string; readonly value: string; readonly state: string; readonly always?: true };
}

/**
 * Why a send did not end as `sent`, safe to record: which case, with the answer's numbers and field names (`McpAnswerFacts`).
 * Not sent: `turned_down` (before it ran), `said_no` (it ran and Gmail refused), `question_unknown` (a question without the
 * two answers Studio offers), `sign_in`, `not_called`. Unknown: `dropped` and `timeout` (no answer), `unreadable`,
 * `server_error` (a JSON-RPC error that doesn't say the call never ran), `no_message_id` (a success without the id Google
 * documents), and a failure without a clear reason after which the draft is `draft_there`, `draft_gone` or `draft_unread`.
 * Before the sending (`step`): `keychain`, `sign_in_expired` and `not_connected` (no usable sign-in), `permission_needed` and `permission_changed` (it can't send, or not any more: D251), `draft_refused` (Gmail
 * wouldn't give the draft) and `internal` (Studio's own failure).
 * Yahoo only (D320), all of them not sent: `recipient_refused` (its server refused one of the people, so nobody got it), `draft_changed`
 * (the draft was no longer what the card shows when it was read a last time), `not_reached` and `not_reached_timeout` (no
 * connection, or no answer, before the text was handed over).
 */
export interface EmailSendReason extends McpAnswerFacts {
  readonly case: "turned_down" | "said_no" | "question_unknown" | "sign_in" | "not_called" | "dropped" | "timeout" | "unreadable" | "server_error" | "no_message_id" | "draft_there" | "draft_gone" | "draft_unread" | "keychain" | "sign_in_expired" | "permission_needed" | "permission_changed" | "not_connected" | "draft_refused" | "internal" | "recipient_refused" | "draft_changed" | "not_reached" | "not_reached_timeout";
  /** Which step failed; the sending when absent. */
  readonly step?: "sign_in" | "draft";
}

/**
 * How a send ended. `sent`: the service confirmed it. `asks`: nothing was sent, and the service wants the owner's answer.
 * `refused`: nothing was sent. `unknown`: it may or may not have been sent, so it must never be tried again by itself.
 */
export type EmailSendResult =
  | { readonly kind: "sent"; readonly url?: string }
  | { readonly kind: "asks"; readonly question: EmailSendQuestion }
  | {
      readonly kind: "refused" | "unauthorized" | "unknown";
      readonly reason: EmailSendReason;
      /** Gmail's own words, as it sent them: untrusted. Only `failureWords` (`./failure-words.ts`) makes them fit to keep. */
      readonly said?: string;
    };

/**
 * Why an email call failed. `refused`: Gmail ran the call and said no.
 * `unreadable`: it answered something the kernel cannot read. `not_plain`: Gmail
 * would not give the draft and named no passing reason: it holds more than text,
 * or is gone, or something Studio can't tell. `search_words`: a search with words
 * the service can't look for. `already_sent`: that draft was sent, or it isn't known yet whether it was. `reply_address`: an
 * answer to that email would go to an address Studio can't write to. `too_many_folders`:
 * not found, and not every folder was looked in. The rest are the MCP client's.
 */
export type EmailFailureCode = "refused" | "unreadable" | "not_plain" | "search_words" | "unauthorized" | "unreachable" | "timeout" | "protocol" | "refused_url" | "already_sent" | "reply_address" | "too_many_folders";

export class EmailServiceError extends Error {
  readonly code: EmailFailureCode;
  readonly facts: McpAnswerFacts;
  constructor(code: EmailFailureCode, facts: McpAnswerFacts = {}) {
    super(`email: ${code}`);
    this.name = "EmailServiceError";
    this.code = code;
    this.facts = facts;
  }
}

/** What a search found. */
export interface EmailSearch {
  readonly conversations: readonly EmailConversation[];
  readonly more: boolean;
  /** Part of the mailbox was not looked at, so there may be more nobody knows of (Yahoo, in a very large mailbox). */
  readonly unlooked?: true;
}

/** A mail service, in the kernel's words. Every call throws only `EmailServiceError`. */
export interface EmailService {
  search(query: string, limit: number): Promise<EmailSearch>;
  readConversation(threadId: string): Promise<EmailConversation>;
  readMessage(messageId: string): Promise<EmailMessage>;
  createDraft(fields: EmailDraftFields, replyTo: string | undefined): Promise<SavedDraft>;
  changeDraft(draftId: string, fields: EmailDraftFields): Promise<SavedDraft>;
  /** The draft as it is now; `not_plain` when it holds more than text, or is gone. */
  readDraft(draftId: string): Promise<EmailDraft>;
  /** Send the draft as it is now, once. With `answer`, carrying the owner's yes to the service's question, and with `always` their lasting one. `approved` is the email the owner said yes to, for a service that is handed the text and not a draft's id. Never throws. */
  sendDraft(draftId: string, answer?: EmailSendQuestion["state"], always?: boolean, approved?: EmailDraft): Promise<EmailSendResult>;
  /** Whether the Sent folder has the email of this draft. `false` proves nothing. Only for a service that leaves it to Studio (Yahoo). */
  wasSent?(draftId: string): Promise<boolean>;
  /** After a send: a copy in Sent when there is none, and the draft away. Only for a service that does neither by itself (Yahoo). Safe to repeat. */
  tidy?(draftId: string): Promise<void>;
}

type Obj = Record<string, unknown>;
const asObj = (value: unknown): Obj | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Obj) : undefined);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
const objs = (value: unknown): Obj[] => (Array.isArray(value) ? value.map(asObj).filter((v): v is Obj => v !== undefined) : []);

/** A message with a usable id, or nothing. */
function messageOf(raw: Obj, whole: boolean): EmailMessage[] {
  const id = text(raw["id"]);
  if (!EMAIL_ID.test(id)) return [];
  const head = { message_id: id, from: text(raw["sender"]), to: texts(raw["toRecipients"]), cc: texts(raw["ccRecipients"]), date: text(raw["date"]), subject: text(raw["subject"]) };
  if (!whole) return [{ ...head, preview: text(raw["snippet"]) }];
  const files = objs(raw["attachments"]).map((a) => text(a["filename"]) || "(no name)");
  return [{ ...head, body: text(raw["plaintextBody"]), ...(files.length === 0 ? {} : { attachments: files }) }];
}

/** A conversation with a usable id, or nothing. */
function conversationOf(raw: Obj, whole: boolean): EmailConversation[] {
  const id = text(raw["id"]);
  if (!EMAIL_ID.test(id)) return [];
  const messages = objs(raw["messages"]).flatMap((m) => messageOf(m, whole));
  const total = raw["messageCount"];
  return [{ thread_id: id, messages_total: typeof total === "number" && Number.isSafeInteger(total) && total >= messages.length ? total : messages.length, messages }];
}

/** An email's page, only when it is one of Gmail's. */
function pageOf(raw: Obj): { readonly url?: string } {
  const url = text(raw["viewUrl"]);
  return /^https:\/\/mail\.google\.com\/[\x21-\x7e]{0,500}$/.test(url) ? { url } : {};
}

/** A saved draft's id and its page in Gmail. */
function savedOf(raw: Obj): SavedDraft {
  const id = text(raw["id"]);
  if (!EMAIL_ID.test(id)) throw new EmailServiceError("unreadable");
  return { draft_id: id, ...pageOf(raw) };
}

/**
 * The only answers of Google's that Studio offers. `ALWAYS` is for the email's own recipients (D257); Google's wider ones, such
 * as for the whole tool, are left out. Whatever Google remembers, Studio's own card asks about every send (D212).
 */
const ALLOW = "ALLOW_ONCE";
const DENY = "DENY_ONCE";
const ALWAYS = "ALLOW_AUDIENCE_ALWAYS";

/** Only the fields that were given: an absent one is never sent. */
const given = (fields: EmailDraftFields): Obj => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));

/** Gmail at `serverUrl`, signed in with `accessToken` (held only by the returned object, for one call of a tool). */
export function gmailService(serverUrl: string, accessToken: string, http?: McpHttpOptions): EmailService {
  const call = async (tool: string, args: Obj, onRefusal: EmailFailureCode = "refused"): Promise<Obj> => {
    let answer;
    try {
      answer = await callMcpToolData(serverUrl, accessToken, tool, args, http);
    } catch (err) {
      throw err instanceof McpClientError ? new EmailServiceError(err.code, err.facts) : new EmailServiceError("protocol");
    }
    if (answer.is_error) {
      const code = answer.facts.service_code;
      // A limit, a permission or a fault at Google says nothing about the draft.
      throw new EmailServiceError(code !== undefined && (code === 401 || code === 403 || code === 408 || code === 429 || code >= 500) ? "refused" : onRefusal, answer.facts);
    }
    const data = asObj(answer.data);
    if (data === undefined) throw new EmailServiceError("unreadable");
    return data;
  };
  return {
    async search(query, limit) {
      // An empty object is Google's "nothing found".
      const data = await call("search_threads", { query, pageSize: limit });
      return { conversations: objs(data["threads"]).flatMap((t) => conversationOf(t, false)), more: text(data["nextPageToken"]) !== "" };
    },
    async readConversation(threadId) {
      const [found] = conversationOf(await call("get_thread", { threadId, messageFormat: "PLAIN_TEXT" }), true);
      if (found === undefined) throw new EmailServiceError("unreadable");
      return found;
    },
    async readMessage(messageId) {
      const [found] = messageOf(await call("get_message", { messageId, messageFormat: "PLAIN_TEXT" }), true);
      if (found === undefined) throw new EmailServiceError("unreadable");
      return found;
    },
    async createDraft(fields, replyTo) {
      return savedOf(await call("create_draft", { ...given(fields), ...(replyTo === undefined ? {} : { replyToMessageId: replyTo }) }));
    },
    async changeDraft(draftId, fields) {
      await call("get_draft", { draftId, messageFormat: "RAW" }, "not_plain");
      return savedOf(await call("update_draft", { draftId, ...given(fields) }));
    },
    async readDraft(draftId) {
      // Answered only for a draft with a body alone, which is how an attached file is noticed.
      await call("get_draft", { draftId, messageFormat: "RAW" }, "not_plain");
      const raw = await call("get_draft", { draftId, messageFormat: "FULL_CONTENT" }, "not_plain");
      if (raw["id"] !== draftId) throw new EmailServiceError("unreadable");
      const html = text(raw["htmlBody"]);
      let body = text(raw["plaintextBody"]);
      if (body === "" && html !== "") body = text((await call("get_draft", { draftId, messageFormat: "PLAIN_TEXT" }, "not_plain"))["plaintextBody"]);
      return { from: text(raw["sender"]), to: texts(raw["toRecipients"]), cc: texts(raw["ccRecipients"]), bcc: texts(raw["bccRecipients"]), subject: text(raw["subject"]), body, html, ...pageOf(raw) };
    },
    async sendDraft(draftId, given, always = false) {
      const answer = given === undefined ? undefined : { key: given.key, field: given.field, value: always && given.always === true ? ALWAYS : ALLOW, state: given.state };
      let result: McpAskingResult;
      try {
        result = await callMcpToolAsking(serverUrl, accessToken, "send_message", { draftId }, answer satisfies McpQuestionAnswer | undefined, http);
      } catch (err) {
        const { code, facts } = err instanceof McpClientError ? err : new McpClientError("protocol");
        if (code === "refused_url") return { kind: "unauthorized", reason: { case: "not_called", ...facts } };
        return { kind: "unknown", reason: { case: code === "unreachable" ? "dropped" : code === "timeout" ? "timeout" : "unreadable", ...facts } };
      }
      const said = !("said" in result) || result.said === undefined ? {} : { said: result.said };
      if (result.kind === "unauthorized") return { kind: "unauthorized", reason: { case: "sign_in", ...result.facts }, ...said };
      if (result.kind === "failed") return { kind: "unknown", reason: { case: result.facts.rpc_code === undefined ? "unreadable" : "server_error", ...result.facts }, ...said };
      if (result.kind === "refused") return { kind: "refused", reason: { case: "turned_down", ...result.facts }, ...said };
      if (result.kind === "asks") {
        const { key, field, state, title, message, options } = result.question;
        const [allow, deny, always] = [ALLOW, DENY, ALWAYS].map((value) => options.find((o) => o.value === value)?.label);
        // A question without these two answers is not one the owner's yes or no fits.
        if (allow === undefined || deny === undefined) return { kind: "refused", reason: { case: "question_unknown" } };
        return { kind: "asks", question: { title, message, allow, deny, ...(always === undefined ? {} : { always }), state: { key, field, value: ALLOW, state, ...(always === undefined ? {} : { always: true }) } } };
      }
      if (!result.is_error) {
        const sent = asObj(result.data);
        return sent !== undefined && EMAIL_ID.test(text(sent["id"])) ? { kind: "sent", ...pageOf(sent) } : { kind: "unknown", reason: { case: "no_message_id", ...result.facts } };
      }
      if (result.error_code !== undefined && result.error_code >= 400 && result.error_code < 500 && result.error_code !== 408 && result.error_code !== 499) return { kind: "refused", reason: { case: "said_no", ...result.facts }, ...said };
      // A failure that is no clear no: the email may still go out. A draft still there proves nothing, as Google doesn't say how soon a sent one goes.
      try {
        await call("get_draft", { draftId, messageFormat: "MINIMAL" });
        return { kind: "unknown", reason: { case: "draft_there", ...result.facts }, ...said };
      } catch (err) {
        return { kind: "unknown", reason: { case: err instanceof EmailServiceError && err.code === "refused" ? "draft_gone" : "draft_unread", ...result.facts }, ...said };
      }
    },
  };
}
