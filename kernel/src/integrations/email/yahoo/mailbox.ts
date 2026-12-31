// Reading a Yahoo mailbox over IMAP (D320), through `imapflow`: open, do one piece of work, close. There is no standing
// connection. What the code leans on, from Yahoo's developer pages and the library's notes on it:
//
//   - Yahoo gives every email a number that stays with it (EMAILID) and every conversation one (THREADID, RFC 8474). Those are
//     the ids agents get; an IMAP UID belongs to one folder and is only where an email was last seen.
//   - A folder with more than 1,000 emails shows only its newest 1,000 to an app that doesn't ask otherwise (UIDONLY, RFC 9586),
//     and even then a command answers for at most 1,000. So a folder is walked in steps, newest first, and a walk that ran
//     out of time says so. A server without either is refused: it would miss old email without a word.
//   - An email is gone the moment it is marked deleted.
//
// Everything in an email is its sender's: untrusted. Attached files are named from the email's outline and never fetched.
// The library's log is off, and none of its errors leaves this file: they can hold what the server said, or a command.
import type { FetchMessageObject, ImapFlow, MessageAddressObject, MessageStructureObject } from "imapflow";
import { EMAIL_ID, EmailServiceError } from "../gmail.js";
import type { EmailMessage } from "../gmail.js";
import { textOfHtml } from "./html-text.js";
import type { SearchQuery } from "./search-words.js";
import type { YahooLogin, YahooServers } from "./servers.js";

/** How long one piece of work may take, and how long it goes on looking for more before it settles for what it has. */
export interface MailboxTimes {
  readonly wholeMs: number;
  readonly lookMs: number;
}
export const MAILBOX_TIMES: MailboxTimes = { wholeMs: 90_000, lookMs: 45_000 };

/** The most bytes of one email's text that are fetched. */
const MAX_TEXT_BYTES = 400_000;
/** And of a draft's, which must be read whole: more than the longest one Studio writes. */
const MAX_DRAFT_BYTES = 2_000_000;
const MAX_FOLDERS = 60;
const STEP = 1_000;

/** Where an email was last seen, by mailbox and id. In memory only, and only numbers: a hint that saves a walk, always checked. */
interface Place {
  readonly path: string;
  readonly uid: number;
  readonly validity: string;
  readonly thread: string;
}
const places = new Map<string, Place>();
const MAX_PLACES = 5_000;
const placeKey = (login: YahooLogin, id: string): string => `${login.address.toLowerCase()} ${id}`;
export const forgetPlaces = (address: string): void => {
  for (const key of places.keys()) if (key.startsWith(`${address.toLowerCase()} `)) places.delete(key);
};

/** A conversation id for an email Yahoo gives none for: a conversation of that one email. */
const ALONE = "alone-";

const codeOf = (err: unknown): { readonly code?: unknown; readonly authenticationFailed?: unknown; readonly serverResponseCode?: unknown; readonly responseStatus?: unknown } => (typeof err === "object" && err !== null ? err : {});

/** The library's error as one of ours. A password counts as refused only when Yahoo says exactly that: a limit or a fault there must not end a sign-in. */
export function mailboxError(err: unknown): EmailServiceError {
  if (err instanceof EmailServiceError) return err;
  const e = codeOf(err);
  if (e.serverResponseCode === "AUTHENTICATIONFAILED") return new EmailServiceError("unauthorized");
  if (e.authenticationFailed === true || e.responseStatus === "NO" || e.responseStatus === "BAD") return new EmailServiceError("refused");
  const code = typeof e.code === "string" ? e.code : "";
  if (/TIMEOUT|TIMEDOUT/i.test(code)) return new EmailServiceError("timeout");
  if (code === "UidOnlyNotSupported" || code === "MissingServerExtension" || code === "MessageLimitExceeded") return new EmailServiceError("protocol");
  return new EmailServiceError("unreachable");
}

/** An open mailbox, for one piece of work. */
export class Mailbox {
  readonly #c: ImapFlow;
  readonly #login: YahooLogin;
  readonly #lookUntil: number;
  #folders: { readonly look: readonly string[]; readonly drafts?: string; readonly sent?: string; readonly more: boolean } | undefined;

  constructor(client: ImapFlow, login: YahooLogin, lookUntil: number) {
    this.#c = client;
    this.#login = login;
    this.#lookUntil = lookUntil;
  }

  /** The folders to look in, and where drafts and sent emails are. Trash, spam and drafts are never searched, as in Gmail. */
  async folders(): Promise<{ readonly look: readonly string[]; readonly drafts?: string; readonly sent?: string; readonly more: boolean }> {
    if (this.#folders !== undefined) return this.#folders;
    const all = (await this.#c.list()).filter((f) => !f.flags.has("\\Noselect") && !f.flags.has("\\NonExistent"));
    const use = (f: { specialUse?: string | undefined; name: string }): string => f.specialUse ?? (/^(bulk|bulk mail|spam|junk|trash|drafts?)$/i.test(f.name) ? "left out" : "");
    const rank = (f: (typeof all)[number]): number => (f.path.toUpperCase() === "INBOX" ? 0 : use(f) === "\\Sent" ? 1 : use(f) === "\\Archive" ? 2 : 3);
    const look = all.filter((f) => f.path.toUpperCase() === "INBOX" || ["", "\\Sent", "\\Archive", "\\Inbox", "\\Flagged", "\\Important"].includes(use(f))).sort((a, b) => rank(a) - rank(b));
    const at = (name: string): string | undefined => all.find((f) => f.specialUse === name)?.path;
    const drafts = at("\\Drafts");
    const sent = at("\\Sent");
    this.#folders = { look: look.slice(0, MAX_FOLDERS).map((f) => f.path), more: look.length > MAX_FOLDERS, ...(drafts === undefined ? {} : { drafts }), ...(sent === undefined ? {} : { sent }) };
    return this.#folders;
  }

  /** Open `path`; `""` as its validity when the server names none. */
  async #open(path: string, write = false): Promise<{ readonly next: number; readonly exists: number; readonly validity: string }> {
    const box = await this.#c.mailboxOpen(path, { readOnly: !write });
    return { next: box.uidNext, exists: box.exists, validity: String(box.uidValidity) };
  }

  /** The UIDs in the open folder that match, newest first, at most about `want`. `more`: not all of the folder was looked at. */
  async #find(box: { readonly next: number; readonly exists: number }, query: SearchQuery, want: number): Promise<{ readonly uids: readonly number[]; readonly more: boolean }> {
    if (box.exists === 0) return { uids: [], more: false };
    const ask = async (extra: SearchQuery): Promise<number[]> => {
      const uids = await this.#c.search({ ...query, ...extra } as Parameters<ImapFlow["search"]>[0], { uid: true });
      if (!Array.isArray(uids)) throw new EmailServiceError("refused");
      return uids;
    };
    // Steps of UIDs. When most numbers in the folder are no longer in use, the used ones are listed first instead.
    const steps: string[] = [];
    if (Number.isSafeInteger(box.next) && box.next > 1 && box.next <= 4 * box.exists + 4 * STEP) for (let top = box.next - 1; top >= 1; top -= STEP) steps.push(`${Math.max(1, top - STEP + 1)}:${top}`);
    else {
      const used = await this.#c.search({ uid: "1:*" }, { uid: true });
      if (!Array.isArray(used)) throw new EmailServiceError("refused");
      for (let end = used.length; end > 0; end -= STEP) steps.push(`${used[Math.max(0, end - STEP)]}:${used[end - 1]}`);
    }
    const uids: number[] = [];
    for (const [i, step] of steps.entries()) {
      if (Date.now() > this.#lookUntil) return { uids, more: true };
      uids.push(...(await ask({ uid: step })).reverse());
      if (uids.length >= want) return { uids: uids.slice(0, want), more: uids.length > want || i < steps.length - 1 };
    }
    return { uids, more: false };
  }

  /** The emails `uids` name in the open folder, with who, when and what about. Never what they are made of: one email can have tens of thousands of parts. One without a usable id is left out. */
  async #heads(path: string, validity: string, uids: readonly number[]): Promise<Head[]> {
    if (uids.length === 0) return [];
    const found = await this.#c.fetchAll(uids.join(","), { uid: true, envelope: true, internalDate: true, threadId: true }, { uid: true });
    return found.flatMap((m) => {
      const head = headOf(m, path);
      if (head === undefined) return [];
      const key = placeKey(this.#login, head.id);
      places.delete(key);
      places.set(key, { path, uid: head.uid, validity, thread: head.thread });
      if (places.size > MAX_PLACES) places.delete(places.keys().next().value as string);
      return [head];
    });
  }

  /** The newest emails that match, over every folder. `unlooked`: some of the mailbox was not looked at. */
  async search(query: SearchQuery, want: number): Promise<{ readonly found: readonly Head[]; readonly more: boolean; readonly unlooked: boolean }> {
    const { look, more: tooMany } = await this.folders();
    const found = new Map<string, Head>();
    let more = false;
    let unlooked = tooMany;
    for (const path of look) {
      if (Date.now() > this.#lookUntil) {
        unlooked = true;
        break;
      }
      const box = await this.#open(path);
      const hits = await this.#find(box, query, want);
      if (hits.more && hits.uids.length < want) unlooked = true;
      else more ||= hits.more;
      for (const head of await this.#heads(path, box.validity, hits.uids)) if (!found.has(head.id)) found.set(head.id, head);
    }
    return { found: [...found.values()].sort((a, b) => b.at - a.at), more, unlooked };
  }

  /** One email's outline, wherever it is. */
  async #locate(id: string): Promise<Head> {
    const place = places.get(placeKey(this.#login, id));
    if (place !== undefined) {
      try {
        const box = await this.#open(place.path);
        const head = box.validity === place.validity ? (await this.#heads(place.path, box.validity, [place.uid])).find((h) => h.id === id) : undefined;
        if (head !== undefined) return head;
      } catch (err) {
        // The folder may be gone. Without a connection there is nothing to go on with.
        if (mailboxError(err).code !== "refused") throw err;
      }
    }
    const { look, more: tooMany } = await this.folders();
    for (const path of look) {
      const box = await this.#open(path);
      const { uids, more } = await this.#find(box, { emailId: id }, 1);
      const [head] = await this.#heads(path, box.validity, uids);
      if (head?.id === id) return head;
      if (more && uids.length === 0) throw new EmailServiceError("timeout");
    }
    // Folders were left out: it may be in one of those.
    throw new EmailServiceError(tooMany ? "too_many_folders" : "refused");
  }

  async readMessage(id: string): Promise<EmailMessage> {
    return this.#read(await this.#locate(id));
  }

  /** A whole conversation, oldest first, the newest 50 emails of it. The text of those in `skip` isn't asked for; `reading` hears whose is next. `incomplete`: Studio couldn't look everywhere for it. */
  async readConversation(thread: string, skip: ReadonlySet<string> = new Set(), reading: (id: string) => void = () => undefined): Promise<{ readonly messages: readonly EmailMessage[]; readonly total: number; readonly incomplete: boolean }> {
    if (thread.startsWith(ALONE)) return { messages: [await this.readMessage(thread.slice(ALONE.length))], total: 1, incomplete: false };
    const { found, more, unlooked } = await this.search({ threadId: thread }, 100);
    let heads = [...found];
    let incomplete = more || unlooked;
    if (heads.length === 0) {
      // Yahoo names the conversation of an email but found none by that number: the emails already seen are shown, and it is said.
      incomplete = true;
      const seen = [...places].filter(([key, p]) => p.thread === thread && key.startsWith(placeKey(this.#login, ""))).map(([key]) => key.slice(placeKey(this.#login, "").length));
      if (seen.length === 0) throw new EmailServiceError(unlooked ? "timeout" : "refused");
      heads = [];
      for (const id of seen.slice(-10)) heads.push(await this.#locate(id));
      heads.sort((a, b) => b.at - a.at);
    }
    const messages: EmailMessage[] = [];
    let open = "";
    for (const head of heads.slice(0, 50)) {
      if (Date.now() > this.#lookUntil && messages.length > 0) {
        incomplete = true;
        break;
      }
      if (skip.has(head.id)) {
        incomplete = true;
        messages.unshift({ ...messageOf(head), body: "[Studio could not read this email]" });
        continue;
      }
      reading(head.id);
      if (open !== head.path) await this.#open(head.path);
      open = head.path;
      messages.unshift(await this.#read(head));
    }
    return { messages, total: heads.length, incomplete };
  }

  /** What the email `uid` in the open folder is made of. */
  async #outline(uid: number): Promise<Outline> {
    const got = await this.#c.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true });
    if (got === false) throw new EmailServiceError("refused");
    return outlineOf(got.bodyStructure);
  }

  /** The text of the email `head`, whose folder is open. */
  async #read(head: Head): Promise<EmailMessage> {
    const outline = await this.#outline(head.uid);
    const body = await this.#textOf(head.uid, outline);
    return { ...messageOf(head), body, ...(outline.files.length === 0 ? {} : { attachments: outline.files }) };
  }

  async #textOf(uid: number, outline: Outline, maxBytes = MAX_TEXT_BYTES): Promise<string> {
    const get = async (part: string): Promise<string> => {
      const got = await this.#c.download(String(uid), part, { uid: true, maxBytes });
      if (got.content === undefined) throw new EmailServiceError("unreadable");
      const chunks: Buffer[] = [];
      for await (const chunk of got.content) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks).toString("utf8").replace(/\r\n?/g, "\n");
    };
    const texts: string[] = [];
    for (const part of (outline.plain.length > 0 ? outline.plain : outline.html).slice(0, 5)) texts.push(outline.plain.length > 0 ? await get(part) : textOfHtml(await get(part)));
    return texts.join("\n");
  }

  /** What a reply to `id` needs of it. */
  async forReply(id: string): Promise<{ readonly message: EmailMessage; readonly replyTo: readonly string[]; readonly messageId: string; readonly references: string }> {
    const head = await this.#locate(id);
    const message = await this.#read(head);
    return { message, replyTo: head.replyTo, messageId: head.messageId, references: await this.#header(head.uid, "references") };
  }

  async #header(uid: number, name: string): Promise<string> {
    const got = await this.#c.fetchOne(String(uid), { uid: true, headers: [name] }, { uid: true });
    return got === false || got.headers === undefined ? "" : got.headers.toString("latin1").slice(name.length + 1);
  }

  /** The draft whose id at Yahoo is `id`, as it stands in the Drafts folder, or `undefined` when none has it. That folder stays open, to write in. */
  async draft(id: string): Promise<DraftFound | undefined> {
    const { drafts } = await this.folders();
    if (drafts === undefined) throw new EmailServiceError("refused");
    const box = await this.#open(drafts, true);
    const { uids, more } = await this.#find(box, { emailId: id }, 1);
    if (uids.length === 0 && more) throw new EmailServiceError("timeout");
    const head = (await this.#heads(drafts, box.validity, uids)).find((h) => h.id === id);
    if (head === undefined) return undefined;
    const outline = await this.#outline(head.uid);
    return { uid: head.uid, plain: outline.simple, message: messageOf(head), bcc: head.bcc, body: await this.#textOf(head.uid, outline, MAX_DRAFT_BYTES), messageId: head.messageId, inReplyTo: await this.#header(head.uid, "in-reply-to"), references: await this.#header(head.uid, "references") };
  }

  /** Save `source` as a draft and answer the id Yahoo gave it. Any failure after the hand-over leaves it unsure whether it was saved. */
  async saveDraft(source: Buffer, messageId: string): Promise<string> {
    const { drafts } = await this.folders();
    if (drafts === undefined) throw new EmailServiceError("refused");
    const saved = await this.#c.append(drafts, source, ["\\Draft", "\\Seen"]);
    if (saved === false) throw new EmailServiceError("refused");
    const box = await this.#open(drafts);
    const uids = saved.uid === undefined ? (await this.#find(box, { header: { "message-id": messageId } }, 1)).uids : [saved.uid];
    const head = (await this.#heads(drafts, box.validity, uids)).find((h) => h.messageId === messageId);
    if (head === undefined) throw new EmailServiceError("unreadable");
    return head.id;
  }

  /** Remove the draft `id` that Studio made, and nothing else. `false`: it is still there, or can't be told. */
  async removeDraft(id: string): Promise<boolean> {
    // Without UIDPLUS the only way to remove one would also remove everything else marked for it.
    if (!this.#c.capabilities.has("UIDPLUS")) return false;
    const found = await this.draft(id);
    if (found === undefined) return true;
    return await this.#c.messageDelete(String(found.uid), { uid: true });
  }

  /** Whether the Sent folder has the email `messageId`: only the newest thousand are looked at. */
  async inSent(messageId: string): Promise<boolean> {
    const { sent } = await this.folders();
    if (sent === undefined) throw new EmailServiceError("refused");
    const box = await this.#open(sent);
    if (box.exists === 0) return false;
    const uids = await this.#c.search({ header: { "message-id": messageId }, uid: `${Math.max(1, box.next - STEP)}:${Math.max(1, box.next - 1)}` }, { uid: true });
    if (!Array.isArray(uids)) throw new EmailServiceError("refused");
    return uids.length > 0;
  }

  async addToSent(source: Buffer): Promise<void> {
    const { sent } = await this.folders();
    if (sent !== undefined) await this.#c.append(sent, source, ["\\Seen"]);
  }
}

export interface DraftFound {
  readonly uid: number;
  /** It is one plain text and nothing else. */
  readonly plain: boolean;
  readonly message: EmailMessage;
  readonly bcc: readonly string[];
  readonly body: string;
  readonly messageId: string;
  readonly inReplyTo: string;
  readonly references: string;
}

/** What an email is made of. */
interface Outline {
  readonly plain: readonly string[];
  readonly html: readonly string[];
  readonly files: readonly string[];
  readonly simple: boolean;
}

export interface Head {
  readonly id: string;
  readonly thread: string;
  readonly uid: number;
  readonly path: string;
  readonly at: number;
  readonly from: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly replyTo: readonly string[];
  readonly date: string;
  readonly subject: string;
  readonly messageId: string;
}

const personOf = (a: MessageAddressObject): string[] => (a.address === undefined || a.address === "" ? [] : [a.name === undefined || a.name === "" || a.name === a.address ? a.address : `${a.name} <${a.address}>`]);
const people = (list: readonly MessageAddressObject[] | undefined): string[] => (list ?? []).flatMap(personOf);
const plainAddresses = (list: readonly MessageAddressObject[] | undefined): string[] => (list ?? []).flatMap((a) => (a.address === undefined || a.address === "" ? [] : [a.address]));

export const messageOf = (h: Head): EmailMessage => ({ message_id: h.id, from: h.from, to: h.to, cc: h.cc, date: h.date, subject: h.subject });

function outlineOf(root: MessageStructureObject | undefined): Outline {
  const plain: string[] = [];
  const html: string[] = [];
  const files: string[] = [];
  const queue: { readonly node: MessageStructureObject; readonly depth: number }[] = root === undefined ? [] : [{ node: root, depth: 0 }];
  for (let seen = 0; queue.length > 0 && seen < 500; seen++) {
    const { node, depth } = queue.shift() as (typeof queue)[number];
    const type = node.type.toLowerCase();
    if (node.childNodes !== undefined && type.startsWith("multipart/")) {
      if (depth < 20) queue.unshift(...node.childNodes.slice(0, 501).map((child) => ({ node: child, depth: depth + 1 })));
      continue;
    }
    const name = node.dispositionParameters?.["filename"] ?? node.parameters?.["name"];
    const attached = node.disposition?.toLowerCase() === "attachment" || name !== undefined;
    const part = node.part ?? "1";
    if (!attached && type === "text/plain") plain.push(part);
    else if (!attached && type === "text/html") html.push(part);
    else if (attached || !type.startsWith("text/")) files.push(name ?? "(no name)");
  }
  if (queue.length > 0) files.unshift("(there are more parts than Studio looks at, so files may be missing here)");
  return { plain, html, files, simple: root !== undefined && root.childNodes === undefined && plain.length === 1 };
}

function headOf(m: FetchMessageObject, path: string): Head | undefined {
  const id = m.emailId;
  if (id === undefined || !EMAIL_ID.test(id)) return undefined;
  const env = m.envelope ?? {};
  const received = m.internalDate === undefined ? undefined : new Date(m.internalDate);
  const written = env.date === undefined ? undefined : new Date(env.date);
  const when = [written, received].find((d) => d !== undefined && !Number.isNaN(d.getTime()));
  return {
    id,
    thread: m.threadId !== undefined && EMAIL_ID.test(m.threadId) ? m.threadId : `${ALONE}${id}`.slice(0, 128),
    uid: m.uid,
    path,
    at: (received !== undefined && !Number.isNaN(received.getTime()) ? received : when)?.getTime() ?? 0,
    from: people(env.from)[0] ?? "",
    to: people(env.to),
    cc: people(env.cc),
    bcc: people(env.bcc),
    replyTo: plainAddresses(env.replyTo !== undefined && env.replyTo.length > 0 ? env.replyTo : env.from),
    date: when?.toISOString() ?? "",
    subject: env.subject ?? "",
    messageId: env.messageId ?? "",
  };
}

/** Sign in, do `work`, close. Throws only `EmailServiceError`, whatever went wrong and wherever. */
export async function withMailbox<T>(login: YahooLogin, servers: YahooServers, work: (mailbox: Mailbox) => Promise<T>, times: MailboxTimes = MAILBOX_TIMES): Promise<T> {
  // Loaded when first needed: the `studio` command never reads email.
  const { ImapFlow: Client } = await import("imapflow");
  const { host, port } = servers.imap;
  const client = new Client({
    host,
    port,
    secure: true,
    servername: host,
    auth: { user: login.address, pass: login.password },
    logger: false,
    clientInfo: { name: "Loomwright Studio" },
    disableAutoIdle: true,
    disableCompression: true,
    uidOnly: true,
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 60_000,
    maxLiteralSize: 4 * 1024 * 1024,
    maxResponseSize: 16 * 1024 * 1024,
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2", ...(servers.ca === undefined ? {} : { ca: servers.ca }) },
  });
  // Without a listener a dropped connection would end the kernel. The call under way fails by itself.
  client.on("error", () => undefined);
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new EmailServiceError("timeout")), times.wholeMs);
    });
    return await Promise.race([
      (async () => {
        await client.connect();
        if (!client.capabilities.has("OBJECTID")) throw new EmailServiceError("protocol");
        return await work(new Mailbox(client, login, Date.now() + times.lookMs));
      })(),
      late,
    ]);
  } catch (err) {
    throw mailboxError(err);
  } finally {
    clearTimeout(timer);
    client.close();
  }
}
