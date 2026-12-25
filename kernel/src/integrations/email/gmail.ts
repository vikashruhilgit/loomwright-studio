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
import { McpClientError, callMcpToolData } from "../mcp/client.js";
import type { McpHttpOptions } from "../mcp/client.js";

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
  /** Messages in the whole conversation: a search answers only some of them. */
  readonly messages_total: number;
  readonly messages: readonly EmailMessage[];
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
}

/**
 * Why an email call failed. `refused`: Gmail ran the call and said no.
 * `unreadable`: it answered something the kernel cannot read. `not_plain`: the
 * draft holds more than text, or is gone. The rest are the MCP client's.
 */
export type EmailFailureCode = "refused" | "unreadable" | "not_plain" | "unauthorized" | "unreachable" | "timeout" | "protocol" | "refused_url";

export class EmailServiceError extends Error {
  readonly code: EmailFailureCode;
  constructor(code: EmailFailureCode) {
    super(`email: ${code}`);
    this.name = "EmailServiceError";
    this.code = code;
  }
}

/** A mail service, in the kernel's words. Every call throws only `EmailServiceError`. */
export interface EmailService {
  search(query: string, limit: number): Promise<{ readonly conversations: readonly EmailConversation[]; readonly more: boolean }>;
  readConversation(threadId: string): Promise<EmailConversation>;
  readMessage(messageId: string): Promise<EmailMessage>;
  createDraft(fields: EmailDraftFields, replyTo: string | undefined): Promise<SavedDraft>;
  changeDraft(draftId: string, fields: EmailDraftFields): Promise<SavedDraft>;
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

/** A saved draft's id and its page in Gmail. */
function savedOf(raw: Obj): SavedDraft {
  const id = text(raw["id"]);
  if (!EMAIL_ID.test(id)) throw new EmailServiceError("unreadable");
  const url = text(raw["viewUrl"]);
  return { draft_id: id, ...(/^https:\/\/mail\.google\.com\/[\x21-\x7e]{0,500}$/.test(url) ? { url } : {}) };
}

/** Only the fields that were given: an absent one is never sent. */
const given = (fields: EmailDraftFields): Obj => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));

/** Gmail at `serverUrl`, signed in with `accessToken` (held only by the returned object, for one call of a tool). */
export function gmailService(serverUrl: string, accessToken: string, http?: McpHttpOptions): EmailService {
  const call = async (tool: string, args: Obj, onRefusal: EmailFailureCode = "refused"): Promise<Obj> => {
    let answer;
    try {
      answer = await callMcpToolData(serverUrl, accessToken, tool, args, http);
    } catch (err) {
      throw new EmailServiceError(err instanceof McpClientError ? err.code : "protocol");
    }
    if (answer.is_error) throw new EmailServiceError(onRefusal);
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
  };
}
