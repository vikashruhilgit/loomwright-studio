// Handing one finished email to Yahoo's sending server (D320). A small client of its own and not a library: what the kernel
// must know is on which side of one moment a failure fell. Until the text has been handed over nothing was sent, whatever
// went wrong; after it, only the server's own yes or no counts, and silence is `unknown`. nodemailer, the usual library,
// also goes on when only some recipients are refused; here one refused recipient stops the email before its text is sent.
//
// Nothing here logs, and no answer carries the password: `said` is the server's own line.
import { connect } from "node:tls";
import type { TLSSocket } from "node:tls";
import { PLAIN_ADDRESS } from "./servers.js";
import type { YahooLogin, YahooServers } from "./servers.js";

export type SmtpOutcome =
  | { readonly kind: "sent" }
  /** `stage`: what the server said no to. `unreachable` and `timeout`: no answer, before the text was handed over. `stopped`: the mailbox was disconnected meanwhile. All of them: not sent. */
  | { readonly kind: "not_sent"; readonly stage: "sign_in" | "recipient" | "email" | "unreachable" | "timeout" | "stopped"; readonly code?: number; readonly said?: string }
  | { readonly kind: "unknown"; readonly why: "dropped" | "timeout" | "unreadable" };

export interface SmtpTimes {
  /** For each answer before the text. */
  readonly answerMs: number;
  /** For the answer to the text. */
  readonly acceptMs: number;
}
const TIMES: SmtpTimes = { answerMs: 30_000, acceptMs: 180_000 };
const MAX_REPLY = 64 * 1024;

interface Reply {
  readonly code: number;
  readonly lines: readonly string[];
}
class SmtpGone extends Error {
  readonly why: "dropped" | "timeout" | "unreadable";
  constructor(why: "dropped" | "timeout" | "unreadable") {
    super(`smtp: ${why}`);
    this.why = why;
  }
}

/** The server's answers, one at a time. */
class Replies {
  #text = "";
  #gone: SmtpGone | undefined;
  #wake: (() => void) | undefined;
  constructor(socket: TLSSocket) {
    const end = (): void => this.#end("dropped");
    socket.setEncoding("latin1");
    socket.on("data", (chunk: string) => {
      this.#text += chunk;
      if (this.#text.length > MAX_REPLY) this.#end("unreadable");
      this.#wake?.();
    });
    socket.on("error", end);
    socket.on("end", end);
    socket.on("close", end);
  }
  #end(why: SmtpGone["why"]): void {
    this.#gone ??= new SmtpGone(why);
    this.#wake?.();
  }
  /** A whole answer already here, taken off the text. */
  #take(): Reply | undefined {
    const lines: string[] = [];
    let at = 0;
    for (;;) {
      const end = this.#text.indexOf("\n", at);
      if (end === -1) return undefined;
      const line = this.#text.slice(at, end).replace(/\r$/, "");
      at = end + 1;
      const m = /^([2-5]\d\d)([ -]?)(.*)$/.exec(line);
      if (m === null) throw new SmtpGone("unreadable");
      lines.push(m[3] as string);
      if (m[2] === "-") continue;
      this.#text = this.#text.slice(at);
      return { code: Number(m[1]), lines };
    }
  }
  /** Something came that nobody asked for. Taken as the answer to what is said next, it would tell a lie. */
  get spoke(): boolean {
    return this.#text !== "";
  }
  async next(ms: number): Promise<Reply> {
    const until = Date.now() + ms;
    for (;;) {
      const reply = this.#take();
      if (reply !== undefined) return reply;
      if (this.#gone !== undefined) throw this.#gone;
      const left = until - Date.now();
      if (left <= 0) throw new SmtpGone("timeout");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.#wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.#wake = undefined;
    }
  }
}

/** Send `message` (its bytes, lines ending in CRLF) from the mailbox to `recipients`, once. Never throws. */
export async function smtpSend(login: YahooLogin, servers: YahooServers, recipients: readonly string[], message: Buffer, times: SmtpTimes = TIMES, mayGo: () => boolean = () => true): Promise<SmtpOutcome> {
  const people = [...new Set(recipients)];
  if (people.length === 0 || ![login.address, ...people].every((a) => PLAIN_ADDRESS.test(a))) return { kind: "not_sent", stage: "recipient" };
  const { host, port } = servers.smtp;
  const socket = connect({ host, port, servername: host, rejectUnauthorized: true, minVersion: "TLSv1.2", ...(servers.ca === undefined ? {} : { ca: servers.ca }) });
  const replies = new Replies(socket);
  let handedOver = false;
  // What the server says is kept for the owner to read. It never keeps the password, should a server repeat it.
  const secrets = [`\0${login.address}\0${login.password}`, login.password].map((s) => Buffer.from(s, "utf8").toString("base64")).concat(login.password).filter((s) => s !== "");
  const refused = (stage: "sign_in" | "recipient" | "email", { code, lines }: Reply): SmtpOutcome => ({ kind: "not_sent", stage, code, said: secrets.reduce((text, secret) => text.replaceAll(secret, "[password]"), lines.join(" ")).slice(0, 2_000) });
  const say = async (line: string): Promise<Reply> => {
    if (replies.spoke) throw new SmtpGone("unreadable");
    socket.write(`${line}\r\n`);
    return replies.next(times.answerMs);
  };
  const good = ({ code }: Reply): boolean => code >= 200 && code < 300;
  try {
    // Node checks the certificate before the first byte is written: a server that isn't Yahoo's hears nothing.
    const hello = await replies.next(times.answerMs);
    if (!good(hello)) return refused("email", hello);
    const greeted = await say("EHLO [127.0.0.1]");
    if (!good(greeted)) return refused("email", greeted);
    const ways = greeted.lines.find((l) => /^AUTH[ =]/i.test(l))?.toUpperCase().split(/[ =]/) ?? [];
    let signedIn: Reply;
    const how = ways.includes("PLAIN") ? "PLAIN" : "LOGIN";
    if (how === "PLAIN") signedIn = await say(`AUTH ${how} ${Buffer.from(`\0${login.address}\0${login.password}`, "utf8").toString("base64")}`);
    else {
      signedIn = await say(`AUTH ${how}`);
      if (signedIn.code === 334) signedIn = await say(Buffer.from(login.address, "utf8").toString("base64"));
      if (signedIn.code === 334) signedIn = await say(Buffer.from(login.password, "utf8").toString("base64"));
    }
    if (!good(signedIn)) return refused("sign_in", signedIn);
    const from = await say(`MAIL FROM:<${login.address}>`);
    if (!good(from)) return refused("email", from);
    for (const person of people) {
      const to = await say(`RCPT TO:<${person}>`);
      if (!good(to)) return refused("recipient", to);
    }
    const ready = await say("DATA");
    if (ready.code !== 354) return refused("email", ready);
    // A line that is a dot alone ends the text, so a dot at the start of a line is doubled.
    const text = message.toString("latin1").replace(/(^|\r\n)\./g, "$1..");
    if (replies.spoke) throw new SmtpGone("unreadable");
    // A Disconnect while Yahoo was answering: this is the last moment it still counts.
    if (!mayGo()) return { kind: "not_sent", stage: "stopped" };
    handedOver = true;
    socket.write(Buffer.from(`${text}${text.endsWith("\r\n") ? "" : "\r\n"}.\r\n`, "latin1"));
    const answer = await replies.next(times.acceptMs);
    if (good(answer)) return { kind: "sent" };
    return answer.code >= 400 ? refused("email", answer) : { kind: "unknown", why: "unreadable" };
  } catch (err) {
    const why = err instanceof SmtpGone ? err.why : "dropped";
    if (handedOver) return { kind: "unknown", why };
    return { kind: "not_sent", stage: why === "timeout" ? "timeout" : "unreachable" };
  } finally {
    // Whatever comes after the answer changes nothing, so a goodbye isn't waited for.
    if (!socket.destroyed) {
      socket.end("QUIT\r\n");
      setTimeout(() => socket.destroy(), 1_000).unref();
    }
  }
}
