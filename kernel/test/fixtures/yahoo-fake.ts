// A made-up Yahoo Mail for the tests (D320): an IMAP server and an SMTP server on this computer, over TLS with a throwaway
// certificate made for each run. It keeps to what Yahoo documents about its own: EMAILID and THREADID for every email, UIDONLY,
// at most 1,000 emails for one command (the newest first, and it says where it stopped), and an email that is gone the
// moment it is marked deleted. Never the real Yahoo, a real mailbox or the Keychain.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:tls";
import type { TLSSocket } from "node:tls";
import type { YahooServers } from "../../src/integrations/email/yahoo/servers.js";

export interface FakeEmail {
  uid: number;
  emailId: string;
  threadId: string | null;
  flags: string[];
  date: Date;
  source: string;
}
export interface FakeFolder {
  name: string;
  use?: string;
  uidNext: number;
  emails: FakeEmail[];
}
export type SmtpStep = "hello" | "auth" | "mail" | "rcpt" | "data" | "accept";

export interface FakeYahoo {
  readonly servers: YahooServers;
  readonly folders: Map<string, FakeFolder>;
  /** The passwords it takes, by address. */
  readonly passwords: Map<string, string>;
  /** Every IMAP command as it came, the password left out; and what SMTP was handed. */
  readonly imapLog: string[];
  readonly smtpLog: string[];
  readonly handed: { from: string; to: string[]; source: string }[];
  /** An answer in place of the SMTP server's own; `"drop"` ends the connection there, `"hang"` says nothing. */
  smtp: Partial<Record<SmtpStep, string | "drop" | "hang" | ((arg: string) => string | undefined)>>;
  /** Yahoo files what was sent in Sent by itself. */
  keepsSent: boolean;
  /** Capabilities left out. */
  without: string[];
  /** The answer to a sign-in in place of its own. */
  signInAnswer: string | undefined;
  /** No conversation is ever found by its number. */
  threadsBroken: boolean;
  /** Ends the IMAP connection at the first command that holds this. */
  dropAt: string | undefined;
  add(folder: string, email: Partial<FakeEmail> & { source: string }): FakeEmail;
  close(): Promise<void>;
}

const CAPABILITIES = ["IMAP4rev1", "AUTH=PLAIN", "ID", "NAMESPACE", "UIDPLUS", "MOVE", "ENABLE", "OBJECTID", "UIDONLY", "PARTIAL", "SPECIAL-USE", "MESSAGELIMIT=1000"];
const LIMIT = 1_000;

/** A plain email's source. */
export function emailSource(o: { from?: string; to?: string; subject?: string; body?: string; id?: string; extra?: string; type?: string; date?: string }): string {
  return [
    `From: ${o.from ?? "Ana <ana@example.test>"}`,
    `To: ${o.to ?? "sam.home@example.test"}`,
    `Subject: ${o.subject ?? "Hello"}`,
    `Date: ${o.date ?? "Fri, 25 Dec 2026 10:00:00 +0000"}`,
    `Message-ID: ${o.id ?? "<m1@example.test>"}`,
    ...(o.extra === undefined ? [] : [o.extra]),
    `Content-Type: ${o.type ?? "text/plain; charset=utf-8"}`,
    "",
    o.body ?? "Hi",
    "",
  ].join("\r\n");
}

// ---- A little MIME, enough for what the tests put in ----------------------------------

interface Part {
  headers: Map<string, string>;
  head: string;
  body: string;
  type: string;
  params: Map<string, string>;
  children: Part[];
}
function parsePart(source: string): Part {
  const cut = source.indexOf("\r\n\r\n");
  const head = cut === -1 ? source : source.slice(0, cut + 4);
  const body = cut === -1 ? "" : source.slice(cut + 4);
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const at = line.indexOf(":");
    if (at > 0) headers.set(line.slice(0, at).toLowerCase(), line.slice(at + 1).trim());
  }
  const [type = "text/plain", ...rest] = (headers.get("content-type") ?? "text/plain").split(";").map((s) => s.trim());
  const params = paramsOf(rest);
  const boundary = params.get("boundary");
  const children = boundary === undefined ? [] : body.split(`--${boundary}`).slice(1, -1).map((p) => parsePart(p.replace(/^\r\n/, "").replace(/\r\n$/, "")));
  return { headers, head, body, type: type.toLowerCase(), params, children };
}
const paramsOf = (list: string[]): Map<string, string> => new Map(list.filter((p) => p.includes("=")).map((p) => [p.slice(0, p.indexOf("=")).toLowerCase(), p.slice(p.indexOf("=") + 1).replace(/^"|"$/g, "")]));

// eslint-disable-next-line no-control-regex
const str = (s: string | undefined): string => (s === undefined ? "NIL" : /["\\\r\n\u0080-\uffff]/.test(s) ? `{${Buffer.byteLength(s, "utf8")}}\r\n${s}` : `"${s}"`);
const paramList = (m: Map<string, string>): string => (m.size === 0 ? "NIL" : `(${[...m].map(([k, v]) => `${str(k)} ${str(v)}`).join(" ")})`);
function people(value: string | undefined): string {
  if (value === undefined || value === "") return "NIL";
  const each = value.split(",").map((p) => {
    const m = (/^"?([^"<]*?)"?\s*<([^<>\s]+)@([^<>\s]+)>$/.exec(p.trim()) ?? /^()([^<>\s]+)@([^<>\s]+)$/.exec(p.trim()));
    return m === null ? "" : `(${str(m[1] === undefined || m[1] === "" ? undefined : m[1])} NIL ${str(m[2])} ${str(m[3])})`;
  });
  return `(${each.join("")})`;
}
function envelope(p: Part): string {
  const h = (n: string): string | undefined => p.headers.get(n);
  return `(${str(h("date"))} ${str(h("subject"))} ${people(h("from"))} ${people(h("sender") ?? h("from"))} ${people(h("reply-to") ?? h("from"))} ${people(h("to"))} ${people(h("cc"))} ${people(h("bcc"))} ${str(h("in-reply-to"))} ${str(h("message-id"))})`;
}
function structure(p: Part): string {
  const [main = "text", sub = "plain"] = p.type.split("/");
  if (p.children.length > 0) return `(${p.children.map(structure).join("")} ${str(sub)} ${paramList(p.params)} NIL NIL NIL)`;
  const [how, ...rest] = (p.headers.get("content-disposition") ?? "").split(";").map((s) => s.trim());
  const disposition = how === undefined || how === "" ? "NIL" : `(${str(how)} ${paramList(paramsOf(rest))})`;
  return `(${str(main)} ${str(sub)} ${paramList(p.params)} NIL NIL ${str(p.headers.get("content-transfer-encoding") ?? "7bit")} ${Buffer.byteLength(p.body)}${main === "text" ? ` ${p.body.split("\r\n").length}` : ""} NIL ${disposition} NIL NIL)`;
}
/** `BODY[<section>]` of an email. */
function section(root: Part, name: string): string {
  if (name === "") return root.head + root.body;
  if (name === "HEADER") return root.head;
  if (name === "TEXT") return root.body;
  const fields = /^HEADER\.FIELDS \(([^)]*)\)$/i.exec(name);
  if (fields !== null) return `${(fields[1] as string).split(" ").flatMap((f) => (root.headers.has(f.toLowerCase()) ? [`${f}: ${root.headers.get(f.toLowerCase())}\r\n`] : [])).join("")}\r\n`;
  const [, path = "", mime] = /^([\d.]+?)(\.MIME)?$/.exec(name) ?? [];
  let part: Part | undefined = root;
  if (root.children.length > 0) for (const n of path.split(".")) part = part?.children[Number(n) - 1];
  return part === undefined ? "" : mime === undefined ? part.body : part.head;
}

// ---- The IMAP side ----------------------------------------------------------------------

type Token = string | Token[];
/** A command's arguments. A quoted text or a literal starts with a mark, so it isn't taken for a word. */
function tokens(line: string): Token[] {
  const root: Token[] = [];
  const stack: Token[][] = [root];
  let at = 0;
  while (at < line.length) {
    const ch = line[at] as string;
    if (ch === " ") at++;
    else if (ch === "(") {
      const list: Token[] = [];
      (stack.at(-1) as Token[]).push(list);
      stack.push(list);
      at++;
    } else if (ch === ")") {
      stack.pop();
      at++;
    } else if (ch === '"') {
      let end = at + 1;
      let text = "";
      while (line[end] !== '"') {
        if (line[end] === "\\") end++;
        text += line[end++];
      }
      (stack.at(-1) as Token[]).push(text);
      at = end + 1;
    } else if (/^\{\d+\+?\}\r\n/.test(line.slice(at))) {
      const m = /^\{(\d+)\+?\}\r\n/.exec(line.slice(at)) as RegExpExecArray;
      const from = at + m[0].length;
      (stack.at(-1) as Token[]).push(line.slice(from, from + Number(m[1])));
      at = from + Number(m[1]);
    } else {
      let end = at;
      let depth = 0;
      while (end < line.length && (depth > 0 || !/[ ()]/.test(line[end] as string))) {
        if (line[end] === "[") depth++;
        if (line[end] === "]") depth--;
        end++;
      }
      (stack.at(-1) as Token[]).push(line.slice(at, end));
      at = end;
    }
  }
  return root;
}
const inSet = (set: string, uid: number, top: number): boolean =>
  set.split(",").some((piece) => {
    const [a, b] = piece.split(":").map((v) => (v === "*" ? top : Number(v)));
    return b === undefined ? uid === a : uid >= Math.min(a as number, b) && uid <= Math.max(a as number, b);
  });
const dayOf = (text: string): number => Date.parse(`${text} UTC`);

function matcher(keys: Token[], top: number, y: FakeYahoo): (e: FakeEmail) => boolean {
  const at = { i: 0 };
  const one = (): ((e: FakeEmail) => boolean) => {
    const key = keys[at.i++];
    if (Array.isArray(key)) return matcher(key, top, y);
    const word = String(key).toUpperCase();
    const next = (): string => String(keys[at.i++]);
    const header = (name: string): ((e: FakeEmail) => boolean) => {
      const want = next().toLowerCase();
      return (e) => decoded(parsePart(e.source).headers.get(name) ?? "").toLowerCase().includes(want);
    };
    switch (word) {
      case "ALL":
        return () => true;
      case "UID": {
        const set = next();
        return (e) => inSet(set, e.uid, top);
      }
      case "FROM":
      case "TO":
      case "CC":
      case "SUBJECT":
        return header(word.toLowerCase());
      case "HEADER":
        return header(next().toLowerCase());
      case "TEXT": {
        const want = next().toLowerCase();
        return (e) => e.source.toLowerCase().includes(want);
      }
      case "SINCE": {
        const day = dayOf(next());
        return (e) => e.date.getTime() >= day;
      }
      case "BEFORE": {
        const day = dayOf(next());
        return (e) => e.date.getTime() < day;
      }
      case "SEEN":
        return (e) => e.flags.includes("\\Seen");
      case "UNSEEN":
        return (e) => !e.flags.includes("\\Seen");
      case "FLAGGED":
        return (e) => e.flags.includes("\\Flagged");
      case "NOT": {
        const not = one();
        return (e) => !not(e);
      }
      case "EMAILID": {
        const id = next();
        return (e) => e.emailId === id;
      }
      case "THREADID": {
        const id = next();
        return (e) => !y.threadsBroken && e.threadId === id;
      }
      default:
        throw new Error(`the fake knows no search key ${word}`);
    }
  };
  const all: ((e: FakeEmail) => boolean)[] = [];
  while (at.i < keys.length) all.push(one());
  return (e) => all.every((m) => m(e));
}
const decoded = (text: string): string => text.replace(/=\?UTF-8\?B\?([^?]*)\?=\s*/gi, (_, b: string) => Buffer.from(b, "base64").toString("utf8"));

function imapSession(socket: TLSSocket, y: FakeYahoo, nextId: () => string): void {
  let text = "";
  let folder: FakeFolder | undefined;
  let uidOnly = false;
  let waiting: ((line: string) => void) | undefined;
  const say = (line: string): void => void socket.write(Buffer.from(`${line}\r\n`, "utf8"));
  const caps = (): string => CAPABILITIES.filter((c) => !y.without.includes(c.split("=")[0] as string)).join(" ");
  const signIn = (tag: string, user: string | undefined, pass: string | undefined): void => {
    if (y.signInAnswer !== undefined) return say(`${tag} ${y.signInAnswer}`);
    say(user !== undefined && pass !== undefined && y.passwords.get(user.toLowerCase()) === pass ? `${tag} OK [CAPABILITY ${caps()}] signed in` : `${tag} NO [AUTHENTICATIONFAILED] LOGIN Invalid credentials`);
  };
  const run = (line: string): void => {
    const [tag = "", first = "", ...rest] = tokens(line) as [string, string, ...Token[]];
    let command = first.toUpperCase();
    if (command === "UID") command = `UID ${String(rest.shift()).toUpperCase()}`;
    y.imapLog.push(command === "LOGIN" || command === "AUTHENTICATE" ? command : line.slice(tag.length + 1).slice(0, 300));
    if (y.dropAt !== undefined && line.includes(y.dropAt)) return void socket.destroy();
    const ok = (more = ""): void => say(`${tag} OK ${more}done`);
    const no = (why: string): void => say(`${tag} NO ${why}`);
    switch (command) {
      case "CAPABILITY":
        say(`* CAPABILITY ${caps()}`);
        return ok();
      case "ID":
        say("* ID NIL");
        return ok();
      case "NOOP":
      case "CLOSE":
        return ok();
      case "NAMESPACE":
        say('* NAMESPACE (("" "/")) NIL NIL');
        return ok();
      case "ENABLE":
        uidOnly = JSON.stringify(rest).includes("UIDONLY");
        say(`* ENABLED${uidOnly ? " UIDONLY" : ""}`);
        return ok();
      case "LOGIN":
        return signIn(tag, String(rest[0]), String(rest[1]));
      case "AUTHENTICATE": {
        const done = (answer: string): void => {
          const [, user, pass] = Buffer.from(answer, "base64").toString("utf8").split("\0");
          signIn(tag, user, pass);
        };
        if (typeof rest[1] === "string") return done(rest[1]);
        waiting = done;
        return say("+ ");
      }
      case "LOGOUT":
        say("* BYE");
        ok();
        return void socket.end();
      case "LIST":
      case "LSUB":
        if (!(JSON.stringify(rest).includes("*") || JSON.stringify(rest).includes("%"))) {
          say('* LIST (\\Noselect) "/" ""');
          return ok();
        }
        for (const f of y.folders.values()) say(`* ${command} (\\HasNoChildren${f.use === undefined ? "" : ` ${f.use}`}) "/" "${f.name}"`);
        return ok();
      case "SELECT":
      case "EXAMINE": {
        folder = y.folders.get(String(rest[0]));
        if (folder === undefined) return no("[NONEXISTENT] no such folder");
        say(`* ${folder.emails.length} EXISTS`);
        say("* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)");
        say("* OK [PERMANENTFLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)] ok");
        say("* OK [UIDVALIDITY 7] ok");
        say(`* OK [UIDNEXT ${folder.uidNext}] ok`);
        return ok(command === "SELECT" ? "[READ-WRITE] " : "[READ-ONLY] ");
      }
      case "UID SEARCH": {
        if (folder === undefined) return no("no folder");
        let keys = rest;
        let page: [number, number] | undefined;
        if (keys[0] === "RETURN") {
          const [from, to] = String((keys[1] as Token[])[1]).split(":").map(Number);
          page = [from as number, to as number];
          keys = keys.slice(2);
        }
        if (keys[0] === "CHARSET") keys = keys.slice(2);
        const top = folder.emails.at(-1)?.uid ?? 0;
        // At most the newest 1,000 emails of what the UID key names are looked at.
        const uidAt = keys.indexOf("UID");
        const named = folder.emails.filter((e) => uidAt === -1 || inSet(String(keys[uidAt + 1]), e.uid, top));
        const looked = page === undefined ? named.slice(-LIMIT) : named.slice(page[0] - 1, page[1]);
        const match = matcher(keys, top, y);
        say(`* SEARCH${looked.filter(match).map((e) => ` ${e.uid}`).join("")}`);
        return ok(page === undefined && looked.length < named.length ? `[MESSAGELIMIT ${LIMIT} ${looked[0]?.uid}] ` : "");
      }
      case "UID FETCH": {
        if (folder === undefined) return no("no folder");
        const top = folder.emails.at(-1)?.uid ?? 0;
        for (const e of folder.emails.filter((m) => inSet(String(rest[0]), m.uid, top)).slice(-LIMIT)) {
          const root = parsePart(e.source);
          const items = (Array.isArray(rest[1]) ? rest[1] : [rest[1] as Token]) as Token[];
          const out: string[] = [];
          for (const item of items.map(String)) {
            const body = /^(?:BODY|BINARY)(?:\.PEEK)?\[(.*)\](?:<(\d+)\.(\d+)>)?$/i.exec(item);
            if (body !== null) {
              const whole = Buffer.from(section(root, body[1] as string), "utf8");
              const part = body[2] === undefined ? whole : whole.subarray(Number(body[2]), Number(body[2]) + Number(body[3]));
              out.push(`BODY[${body[1]}]${body[2] === undefined ? "" : `<${body[2]}>`} {${part.length}}\r\n${part.toString("utf8")}`);
            } else if (item === "UID") out.push(`UID ${e.uid}`);
            else if (item === "RFC822.SIZE") out.push(`RFC822.SIZE ${Buffer.byteLength(e.source)}`);
            else if (item === "FLAGS") out.push(`FLAGS (${e.flags.join(" ")})`);
            else if (item === "ENVELOPE") out.push(`ENVELOPE ${envelope(root)}`);
            else if (item === "BODYSTRUCTURE") out.push(`BODYSTRUCTURE ${structure(root)}`);
            else if (item === "INTERNALDATE") out.push(`INTERNALDATE "${e.date.toUTCString().replace(/^\w+, (\d+) (\w+) (\d+) ([\d:]+) GMT$/, "$1-$2-$3 $4 +0000")}"`);
            else if (item === "EMAILID") out.push(`EMAILID (${e.emailId})`);
            else if (item === "THREADID") out.push(`THREADID ${e.threadId === null ? "NIL" : `(${e.threadId})`}`);
            else throw new Error(`the fake knows no item ${item}`);
          }
          say(uidOnly ? `* ${e.uid} UIDFETCH (${out.join(" ")})` : `* ${folder.emails.indexOf(e) + 1} FETCH (${out.join(" ")})`);
        }
        return ok();
      }
      case "UID STORE": {
        const f = folder as FakeFolder;
        const hit = f.emails.filter((e) => inSet(String(rest[0]), e.uid, f.emails.at(-1)?.uid ?? 0));
        if (JSON.stringify(rest).includes("Deleted")) {
          f.emails = f.emails.filter((e) => !hit.includes(e));
          say(`* VANISHED ${hit.map((e) => e.uid).join(",")}`);
        }
        return ok();
      }
      case "UID EXPUNGE":
        return ok();
      case "EXPUNGE":
        throw new Error("a plain EXPUNGE also removes what Studio didn't make");
      case "APPEND": {
        const f = y.folders.get(String(rest[0]));
        if (f === undefined) return no("[TRYCREATE] no such folder");
        const e = y.add(f.name, { source: Buffer.from(String(rest.at(-1)), "latin1").toString("utf8"), flags: (rest[1] as Token[]).map(String), emailId: nextId() });
        return ok(`[APPENDUID 7 ${e.uid}] `);
      }
      default:
        return say(`${tag} BAD the fake knows no ${command}`);
    }
  };
  socket.on("error", () => undefined);
  socket.on("data", (chunk: Buffer) => {
    text += chunk.toString("latin1");
    for (;;) {
      // A whole command, its literals included. A literal is asked for once.
      let at = 0;
      let end = -1;
      for (;;) {
        end = text.indexOf("\r\n", at);
        if (end === -1) return;
        const m = /\{(\d+)(\+?)\}$/.exec(text.slice(at, end));
        if (m === null) break;
        const from = end + 2;
        if (text.length < from + Number(m[1])) {
          if (text.length === from && m[2] === "") say("+ go on");
          return;
        }
        at = from + Number(m[1]);
      }
      const line = text.slice(0, end);
      text = text.slice(end + 2);
      if (waiting !== undefined) {
        const done = waiting;
        waiting = undefined;
        done(line);
      } else run(line);
    }
  });
  say(`* OK [CAPABILITY ${caps()}] made-up IMAP ready`);
}

// ---- The SMTP side ------------------------------------------------------------------------

function smtpSession(socket: TLSSocket, y: FakeYahoo): void {
  let text = "";
  let inData = false;
  let from = "";
  let to: string[] = [];
  const answer = (step: SmtpStep, own: string, arg = ""): boolean => {
    const set = y.smtp[step];
    const line = typeof set === "function" ? set(arg) : set;
    if (line === "drop") return (socket.destroy(), false);
    if (line === "hang") return false;
    socket.write(`${line ?? own}\r\n`);
    return line === undefined;
  };
  socket.on("error", () => undefined);
  socket.on("data", (chunk: Buffer) => {
    text += chunk.toString("latin1");
    for (;;) {
      if (inData) {
        const end = text.indexOf("\r\n.\r\n");
        if (end === -1) return;
        const source = Buffer.from(text.slice(0, end + 2).replace(/(^|\r\n)\.\./g, "$1."), "latin1").toString("utf8");
        text = text.slice(end + 5);
        inData = false;
        y.handed.push({ from, to, source });
        if (answer("accept", "250 OK, completed") && y.keepsSent) y.add("Sent", { source, flags: ["\\Seen"] });
        continue;
      }
      const end = text.indexOf("\r\n");
      if (end === -1) return;
      const line = text.slice(0, end);
      text = text.slice(end + 2);
      y.smtpLog.push(line.replace(/^(AUTH PLAIN) .*/, "$1"));
      if (/^EHLO/.test(line)) socket.write("250-made-up\r\n250-SIZE 41697280\r\n250-8BITMIME\r\n250 AUTH PLAIN LOGIN\r\n");
      else if (/^AUTH PLAIN /.test(line)) {
        const [, user = "", pass] = Buffer.from(line.slice(11), "base64").toString("utf8").split("\0");
        answer("auth", y.passwords.get(user.toLowerCase()) === pass ? "235 2.0.0 OK" : "535 5.7.8 Error: authentication failed");
      } else if (/^MAIL FROM/.test(line)) {
        from = line.slice(11, -1);
        to = [];
        answer("mail", "250 OK");
      } else if (/^RCPT TO/.test(line)) {
        if (answer("rcpt", "250 recipient ok", line.slice(9, -1))) to.push(line.slice(9, -1));
      } else if (line === "DATA") inData = answer("data", "354 go on");
      else if (line === "QUIT") socket.end("221 bye\r\n");
      else socket.write("500 what?\r\n");
    }
  });
  answer("hello", "220 made-up SMTP ready");
}

/** A throwaway certificate for `localhost`. */
function certificate(): { readonly key: string; readonly cert: string } {
  const dir = mkdtempSync(join(tmpdir(), "studio-yahoo-fake-"));
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { stdio: "ignore" });
    return { key: readFileSync(join(dir, "k.pem"), "utf8"), cert: readFileSync(join(dir, "c.pem"), "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
let made: ReturnType<typeof certificate> | undefined;

export async function startFakeYahoo(): Promise<FakeYahoo> {
  made ??= certificate();
  const { key, cert } = made;
  let ids = 1_000;
  const nextId = (): string => String(++ids);
  const sockets = new Set<TLSSocket>();
  const listen = async (on: (s: TLSSocket) => void): Promise<{ server: Server; port: number }> => {
    // An answer goes out in several small pieces. Without `noDelay` Linux holds each back until the one before is confirmed, about 40 ms every time.
    const server = createServer({ key, cert, noDelay: true }, (s) => {
      sockets.add(s);
      on(s);
    });
    server.on("tlsClientError", () => undefined);
    await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
    return { server, port: (server.address() as AddressInfo).port };
  };
  const imap = await listen((s) => imapSession(s, y, nextId));
  const smtp = await listen((s) => smtpSession(s, y));
  const y: FakeYahoo = {
    servers: { imap: { host: "localhost", port: imap.port }, smtp: { host: "localhost", port: smtp.port }, ca: cert },
    folders: new Map([["INBOX"], ["Archive", "\\Archive"], ["Bulk", "\\Junk"], ["Draft", "\\Drafts"], ["Sent", "\\Sent"], ["Trash", "\\Trash"], ["Family"]].map(([name, use]) => [name as string, { name: name as string, ...(use === undefined ? {} : { use }), uidNext: 1, emails: [] }])),
    passwords: new Map(),
    imapLog: [],
    smtpLog: [],
    handed: [],
    smtp: {},
    keepsSent: false,
    without: [],
    signInAnswer: undefined,
    threadsBroken: false,
    dropAt: undefined,
    add(name, e) {
      const f = y.folders.get(name) as FakeFolder;
      const uid = e.uid ?? f.uidNext;
      const email: FakeEmail = { uid, emailId: e.emailId ?? nextId(), threadId: e.threadId === undefined ? `9${uid}` : e.threadId, flags: e.flags ?? [], date: e.date ?? new Date("2026-12-25T10:00:00Z"), source: e.source };
      f.emails.push(email);
      f.uidNext = uid + 1;
      return email;
    },
    async close() {
      for (const s of sockets) s.destroy();
      await Promise.all([imap, smtp].map(({ server }) => new Promise((resolve) => server.close(resolve))));
    },
  };
  return y;
}
