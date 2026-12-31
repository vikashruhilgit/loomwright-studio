// Reads one public web page for the kernel (D324), with no browser, no session and no AI. It keeps the rules of Wright's
// own browsing: only http and https, only the public internet, the closed list of sites and the site's `robots.txt`, all
// asked again after each redirect, and the connection goes only to the addresses that were judged. It sends no cookie and
// no sign-in, says who it is, and runs none of the page's code.
//
// When a page can't be read, the answer is a fixed code (`PAGE_PROBLEMS`) and Studio stops there. A sign-in, a check for
// robots or a refusal is never worked around. Nothing of the site's words is in a problem.
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { IncomingMessage } from "node:http";
import { bareHost, createVet, only, refuseAddress, systemLookup } from "./addresses.js";
import type { Vet } from "./addresses.js";
import { linesOf } from "./page-text.js";
import { createRobotsReader } from "./robots-read.js";
import { ROBOTS_NAME } from "./robots.js";
import { createSiteRules } from "./site-rules.js";
import type { SiteRules } from "./site-rules.js";

export const PAGE_USER_AGENT = `${ROBOTS_NAME} (looks at this page now and then to tell its user when it changes)`;

export const PAGE_LIMITS = Object.freeze({
  /** For the whole look: the site's rules, name lookups, redirects and the page. */
  ms: 30_000,
  bytes: 3 * 1024 * 1024,
  redirects: 5,
  /** How much of a refusal's page is read, to tell a check for robots from a plain no. */
  refusalBytes: 64 * 1024,
});

/**
 * Why a page wasn't read. `lasts`: it won't pass by itself, so the owner is told at once; the others may be over at the
 * next look (`../triggers/watch.ts` waits for a few in a row).
 */
export const PAGE_PROBLEMS = Object.freeze({
  "not-web": { says: "It isn't an http or https address.", lasts: true },
  "private-address": { says: "The address is on this computer or on a private network. Studio only looks at public pages.", lasts: true },
  "site-password": { says: "The address has a name or password in it. Studio only looks at pages that need none.", lasts: true },
  "site-refused": { says: "The site's rules don't allow automated visitors on this page, so Studio stays away from it.", lasts: true },
  "rules-unread": { says: "The site's rules for automated visitors couldn't be read, so Studio hasn't opened the page.", lasts: false },
  "needs-sign-in": { says: "The page asks for a sign-in. Studio signs in nowhere for this.", lasts: true },
  "bot-check": { says: "The site checks for robots before it shows the page. Studio doesn't try to get past that.", lasts: true },
  "refused": { says: "The site refused to show the page to Studio.", lasts: true },
  "gone": { says: "The page isn't there any more.", lasts: true },
  "not-a-page": { says: "The address isn't a web page or a feed that Studio can read as text.", lasts: true },
  "too-big": { says: "The page is bigger than Studio reads for this.", lasts: true },
  "moves-in-circles": { says: "The page keeps sending visitors on to another address.", lasts: true },
  "unsafe-move": { says: "The page sends visitors from a secure address to an open one, so Studio didn't follow.", lasts: true },
  "asked-to-wait": { says: "The site asked for fewer visits, so Studio waits before the next look.", lasts: false },
  "not-found": { says: "The site's name couldn't be found.", lasts: false },
  "site-trouble": { says: "The site answered with an error of its own.", lasts: false },
  "no-answer": { says: "The site didn't answer, or not in time.", lasts: false },
} as const);
export type PageProblem = keyof typeof PAGE_PROBLEMS;

/** What tells the page from a sign-in, a check or a half of it that a site may send in its place. */
export interface PageMarks {
  /** The host and path the page came from in the end, after redirects. */
  readonly place: string;
  readonly password: boolean;
  /** Words of a check for robots stand on it. An article may have them too. */
  readonly robots: boolean;
  /** Its source ends as a whole page does. */
  readonly closed: boolean;
  /** It has little text beside a sign-in or a check, so it may be nothing else. A small page with a new sign-in box looks the same. */
  readonly alone?: "needs-sign-in" | "bot-check";
}

export type PageRead =
  | { readonly ok: true; readonly lines: readonly string[]; readonly marks: PageMarks }
  /** `says` is the site rules' own fuller sentence, when they were what said no. `waitMs`: how long the site asked to be left alone. */
  | { readonly ok: false; readonly problem: PageProblem; readonly says?: string; readonly waitMs?: number };
export type ReadPage = (address: string) => Promise<PageRead>;

const no = (problem: PageProblem, more: { readonly says?: string; readonly waitMs?: number } = {}): PageRead => ({ ok: false, problem, ...more });

/** An address where people sign in, judged by its path alone. */
const SIGN_IN_PATH = /(?:^|[/._-])(?:(?:service-?)?log-?_?(?:in|on)|sign-?_?(?:in|on)|sso|saml2?|adfs|oauth2?|openid-connect|authenticate|authorize|sessions?\/new)(?:[/._-]|$)/i;
const PASSWORD_FIELD = /<input\b[^>]{0,500}\btype\s*=\s*["']?password\b/i;
/** Words of the known checks for robots. They only count on a refusal, or on a page with almost no text. */
const BOT_CHECK = ["captcha", "verify you are human", "verify that you are human", "are you a robot", "not a robot", "checking your browser", "unusual traffic", "cf-chl", "challenge-platform", "just a moment...", "datadome", "enable javascript and cookies to continue"];
/** A page with less text than this shows little else than its check or its sign-in. */
const FEW_CHARS = 700;

const READABLE = /^(?:text\/html|application\/xhtml\+xml|text\/plain|(?:text|application)\/xml|application\/(?:rss|atom)\+xml)$/;

/** The body up to `limit` bytes; `cut` when there was more. Rejects when it breaks off. */
function body(answer: IncomingMessage, limit: number): Promise<{ readonly bytes: Buffer; readonly cut: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    answer.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size <= limit) return;
      resolve({ bytes: Buffer.concat(chunks).subarray(0, limit), cut: true });
      answer.destroy();
    });
    answer.on("end", () => resolve({ bytes: Buffer.concat(chunks), cut: false }));
    answer.on("error", reject);
    answer.on("close", () => reject(new Error("cut off")));
  });
}

function decode(bytes: Buffer, contentType: string): string {
  const named = /charset\s*=\s*["']?([\w-]{1,40})/i.exec(contentType)?.[1] ?? /<meta\b[^>]{0,300}\bcharset\s*=\s*["']?([\w-]{1,40})/i.exec(bytes.subarray(0, 2048).toString("latin1"))?.[1] ?? "utf-8";
  try {
    return new TextDecoder(named).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function looksLikeBotCheck(answer: IncomingMessage, text: string): boolean {
  if (answer.headers["cf-mitigated"] !== undefined) return true;
  const low = text.toLowerCase();
  return BOT_CHECK.some((words) => low.includes(words));
}

/** `Retry-After` in milliseconds, at most a day. */
function waitOf(answer: IncomingMessage): number | undefined {
  const text = answer.headers["retry-after"];
  if (text === undefined) return undefined;
  const ms = /^\d{1,9}$/.test(text) ? Number(text) * 1000 : Date.parse(text) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 24 * 60 * 60_000) : undefined;
}

export interface PageReaderDeps {
  readonly vet: Vet;
  readonly rules: SiteRules;
  readonly limits?: { readonly ms: number; readonly bytes: number; readonly redirects: number; readonly refusalBytes: number };
}

export function createPageReader({ vet, rules, limits = PAGE_LIMITS }: PageReaderDeps): ReadPage {
  async function ask(url: URL, signal: AbortSignal): Promise<IncomingMessage | PageRead> {
    const secure = url.protocol === "https:";
    const judged = await vet(url.hostname, Number(url.port || (secure ? 443 : 80)));
    if (!judged.ok) return no(judged.reason);
    if (signal.aborted) return no("no-answer");
    return new Promise<IncomingMessage>((resolve, reject) => {
      const send = secure ? httpsRequest : httpRequest;
      send(
        {
          host: bareHost(url.hostname),
          port: judged.port,
          path: url.pathname + url.search,
          // Nothing is looked up a second time, so a name can't answer differently to the check and to the connection.
          lookup: only(judged.addresses),
          agent: false,
          signal,
          ...(secure ? { rejectUnauthorized: true } : {}),
          headers: { Host: url.host, "User-Agent": PAGE_USER_AGENT, Accept: "text/html, application/xhtml+xml, application/rss+xml, application/atom+xml, text/plain;q=0.8, */*;q=0.1", "Accept-Encoding": "identity" },
        },
        resolve,
      )
        .on("error", reject)
        .end();
    });
  }

  async function follow(address: string, signal: AbortSignal): Promise<PageRead> {
    const refusedFirst = refuseAddress(address);
    if (refusedFirst !== undefined) return no(refusedFirst);
    const first = new URL(address);
    let url = first;
    url.hash = "";
    for (let hops = 0; hops <= limits.redirects; hops += 1) {
      // Asked for every address on the way, redirects included.
      const may = await rules(url.href);
      if (!may.allowed) return no(may.verdict === "forbidden" ? "site-refused" : "rules-unread", { says: [may.message, ...may.site.ways].join(" ") });
      const answer = await ask(url, signal);
      if ("ok" in answer) return answer;
      const status = answer.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && answer.headers.location !== undefined) {
        answer.on("error", () => undefined);
        answer.destroy();
        let next: URL;
        try {
          next = new URL(answer.headers.location, url);
        } catch {
          return no("site-trouble");
        }
        next.hash = "";
        if (url.protocol === "https:" && next.protocol === "http:") return no("unsafe-move");
        const refused = refuseAddress(next.href);
        if (refused !== undefined) return no(refused);
        if (SIGN_IN_PATH.test(next.pathname) && !SIGN_IN_PATH.test(first.pathname)) return no("needs-sign-in");
        url = next;
        continue;
      }
      return read(answer, status, bareHost(url.hostname) + url.pathname);
    }
    return no("moves-in-circles");
  }

  async function read(answer: IncomingMessage, status: number, place: string): Promise<PageRead> {
    const drop = (result: PageRead): PageRead => {
      answer.on("error", () => undefined);
      answer.destroy();
      return result;
    };
    if (status === 401 || status === 407) return drop(no("needs-sign-in"));
    if (status === 404 || status === 410) return drop(no("gone"));
    if (status !== 200) {
      const { bytes } = await body(answer, limits.refusalBytes);
      if (looksLikeBotCheck(answer, bytes.toString("latin1"))) return no("bot-check");
      if (status === 429) {
        const waitMs = waitOf(answer);
        return no("asked-to-wait", waitMs === undefined ? {} : { waitMs });
      }
      return no(status >= 400 && status < 500 ? "refused" : "site-trouble");
    }
    const contentType = answer.headers["content-type"] ?? "";
    const type = (contentType.split(";")[0] ?? "").trim().toLowerCase();
    if (!READABLE.test(type) || !/^(identity)?$/i.test(answer.headers["content-encoding"] ?? "")) return drop(no("not-a-page"));
    const { bytes, cut } = await body(answer, limits.bytes);
    // A part of a page isn't compared: where it breaks off would look like a change.
    if (cut) return no("too-big");
    const text = decode(bytes, contentType);
    const lines = linesOf(text, type === "text/plain" ? "text" : type.includes("html") ? "html" : "feed");
    const password = PASSWORD_FIELD.test(text);
    const robots = looksLikeBotCheck(answer, text);
    const few = type.includes("html") && lines.reduce((sum, line) => sum + line.length, 0) < FEW_CHARS;
    const alone = !few ? undefined : robots ? "bot-check" : password ? "needs-sign-in" : undefined;
    return { ok: true, lines, marks: { place, password, robots, ...(alone === undefined ? {} : { alone }), closed: /<\/(?:html|rss|feed|rdf:rdf)\s*>/i.test(text) } };
  }

  return (address) => {
    const stop = new AbortController();
    return new Promise((resolve) => {
      // A name lookup can't be called off, so the clock settles the answer by itself.
      const timer = setTimeout(() => {
        resolve(no("no-answer"));
        stop.abort();
      }, limits.ms);
      // Any error is dropped whole: its text can quote the site.
      follow(address, stop.signal).then(resolve, () => resolve(no("no-answer"))).finally(() => clearTimeout(timer));
    });
  };
}

let real: ReadPage | undefined;
/** The kernel's one reader, so a site's rules are kept for its next page. */
export function pageReader(): ReadPage {
  if (real === undefined) {
    const vet = createVet(systemLookup);
    real = createPageReader({ vet, rules: createSiteRules(createRobotsReader(vet)) });
  }
  return real;
}
