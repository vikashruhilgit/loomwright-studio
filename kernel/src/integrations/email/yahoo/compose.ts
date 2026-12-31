// The email itself, as Studio writes it for Yahoo (D320): plain text with the few headers it needs. IMAP and SMTP take a
// finished message, where Gmail takes fields. Every value was checked before: addresses are plain ones, and nothing here
// can hold a line break of its own.
import { randomUUID } from "node:crypto";
import { PLAIN_ADDRESS } from "./servers.js";

export interface OutgoingEmail {
  readonly from: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  /** Lines end with `\n`. */
  readonly body: string;
  /** With its angle brackets. */
  readonly messageId: string;
  /** What it answers, and that conversation's ids, for a reply. */
  readonly inReplyTo?: string | undefined;
  readonly references?: readonly string[] | undefined;
}

/** One message id as a header holds it. */
const MESSAGE_ID = /<[\x21-\x3b\x3d\x3f-\x7e]{1,250}>/g;
/** The message ids in a header's text, at most the newest 20 and the first. Anything else in it is dropped. */
export function messageIds(text: string): readonly string[] {
  const all = text.slice(0, 20_000).match(MESSAGE_ID) ?? [];
  return all.length > 21 ? [all[0] as string, ...all.slice(-20)] : all;
}

export const newMessageId = (address: string): string => `<${randomUUID()}@${address.slice(address.lastIndexOf("@") + 1).toLowerCase()}>`;

const base64Lines = (text: string): string => (Buffer.from(text, "utf8").toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");
// eslint-disable-next-line no-control-regex
const ASCII = /^[\x09\x20-\x7e\n]*$/;

/** A subject for its header: as it is when plain and short, else encoded words, in lines of at most 76 characters with the header's name (RFC 2047). */
function subjectHeader(subject: string): string {
  // eslint-disable-next-line no-control-regex
  const line = subject.replace(/[\u0000-\u001f\u007f]+/g, " ");
  if (/^[\x20-\x7e]{0,66}$/.test(line) && !line.includes("=?")) return line;
  const words: string[] = [];
  let word = "";
  for (const ch of line) {
    if (Buffer.byteLength(word + ch, "utf8") > 39) {
      words.push(word);
      word = "";
    }
    word += ch;
  }
  return [...words, word].map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join("\r\n ");
}

/** The message as bytes. `bcc: true` only for the draft in the owner's own mailbox: what is sent never names a hidden recipient. */
export function composeEmail(email: OutgoingEmail, opts: { readonly bcc: boolean; readonly date: Date }): Buffer {
  const people = (name: string, list: readonly string[]): string[] => {
    if (!list.every((a) => PLAIN_ADDRESS.test(a))) throw new RangeError("not a plain address");
    return list.length === 0 ? [] : [`${name}: ${list.join(",\r\n ")}`];
  };
  const body = email.body.replace(/\r\n?/g, "\n");
  const plain = ASCII.test(body) && body.split("\n").every((l) => l.length <= 900);
  const headers = [
    ...people("From", [email.from]),
    ...people("To", email.to),
    ...people("Cc", email.cc),
    ...(opts.bcc ? people("Bcc", email.bcc) : []),
    `Subject: ${subjectHeader(email.subject)}`,
    `Date: ${opts.date.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: ${messageIds(email.messageId)[0] ?? newMessageId(email.from)}`,
    ...(email.inReplyTo === undefined ? [] : messageIds(email.inReplyTo).slice(0, 1).map((id) => `In-Reply-To: ${id}`)),
    ...(email.references === undefined || email.references.length === 0 ? [] : [`References: ${messageIds(email.references.join(" ")).join("\r\n ")}`]),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    `Content-Transfer-Encoding: ${plain ? "7bit" : "base64"}`,
  ];
  const text = plain ? body.replaceAll("\n", "\r\n") : base64Lines(`${body.replaceAll("\n", "\r\n")}\r\n`);
  return Buffer.from(`${headers.join("\r\n")}\r\n\r\n${text}\r\n`, "utf8");
}
