// Fetches a site's `robots.txt` (RFC 9309). It obeys the browser's own address rules: every name is looked up and judged,
// and the connection goes to exactly the address that was judged (`addresses.ts`), again after each redirect. It sends no
// cookie, says who it is, and keeps the site's words out of every error.
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { IncomingMessage } from "node:http";
import { bareHost, only, refuseAddress } from "./addresses.js";
import type { Vet } from "./addresses.js";
import { ROBOTS_NAME } from "./robots.js";
import { forbiddenSite } from "./site-list.js";

/** Sent with this one request. It gives Studio's name and what the visit is for, and nothing about the owner. */
export const ROBOTS_USER_AGENT = `${ROBOTS_NAME} (checks a site's rules before opening a page for its user)`;
export const ROBOTS_LIMITS = Object.freeze({
  /** For the whole read, redirects and name lookups included. */
  ms: 5_000,
  /** The standard's least is 500 KiB. */
  bytes: 512 * 1024,
  redirects: 5,
});

/** `cut`: the file was longer than the limit. `unknown`: whether the site has rules, or what they are, could not be found out. */
export type RobotsFile = { readonly kind: "file"; readonly text: string; readonly cut: boolean } | { readonly kind: "none" } | { readonly kind: "unknown" };
export type ReadRobots = (origin: string) => Promise<RobotsFile>;

const UNKNOWN: RobotsFile = { kind: "unknown" };

/**
 * Words and marks that stand on a page that checks for robots, and not on another page of a site that uses such a check.
 * A site can send one in place of its rules with a 200, and read as a file it has no rule in it. Any other page there means
 * the site has no such file: many answer every address with their front page.
 */
export const CHECK_WORDS: readonly string[] = ["verify you are human", "verify that you are human", "are you a robot", "not a robot", "checking your browser", "unusual traffic", "just a moment...", "enable javascript and cookies to continue", "enable js and disable any ad blocker", "cf-chl", "cf_chl", "captcha-delivery", "px-captcha", "_incapsula_resource"];
/** What a person would read, without the scripts: a front page may load a captcha for its own form. */
function shown(html: string): string {
  const [first = "", ...rest] = html.split(/<script\b/);
  return [first, ...rest.map((piece) => piece.split("</script").slice(1).join(" "))].join(" ").replace(/<[^<>]*>/g, " ");
}
function checksForRobots(answer: IncomingMessage, text: string): boolean {
  if (answer.headers["cf-mitigated"] !== undefined) return true;
  // Rules never begin with a tag, so such words in a comment of theirs don't count.
  if (!/^[\s\uFEFF]*</.test(text)) return false;
  const low = text.toLowerCase();
  return CHECK_WORDS.some((words) => low.includes(words)) || /\bcaptcha\b/.test(shown(low));
}

function body(answer: IncomingMessage, limit: number): Promise<RobotsFile> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const done = (cut: boolean): void => {
      const text = Buffer.concat(chunks).subarray(0, limit).toString("utf8");
      resolve(checksForRobots(answer, text) ? UNKNOWN : { kind: "file", text, cut });
    };
    answer.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size <= limit) return;
      done(true);
      answer.destroy();
    });
    answer.on("end", () => done(false));
    // Broken off half way: the missing half may hold the refusal.
    answer.on("error", () => resolve(UNKNOWN));
    answer.on("close", () => resolve(UNKNOWN));
  });
}

export function createRobotsReader(vet: Vet, limits: { readonly ms: number; readonly bytes: number; readonly redirects: number } = ROBOTS_LIMITS): ReadRobots {
  async function step(url: URL, signal: AbortSignal): Promise<RobotsFile | URL> {
    const secure = url.protocol === "https:";
    const judged = await vet(url.hostname, Number(url.port || (secure ? 443 : 80)));
    if (!judged.ok || signal.aborted) return UNKNOWN;
    const answer = await new Promise<IncomingMessage>((resolve, reject) => {
      const send = secure ? httpsRequest : httpRequest;
      send(
        {
          host: bareHost(url.hostname),
          port: judged.port,
          path: url.pathname + url.search,
          // Nothing is looked up a second time.
          lookup: only(judged.addresses),
          agent: false,
          signal,
          headers: { Host: url.host, "User-Agent": ROBOTS_USER_AGENT, Accept: "text/plain, */*;q=0.1", "Accept-Encoding": "identity" },
        },
        resolve,
      )
        .on("error", reject)
        .end();
    });
    const status = answer.statusCode ?? 0;
    if (status === 200 && /^(identity)?$/i.test(answer.headers["content-encoding"] ?? "")) return body(answer, limits.bytes);
    answer.on("error", () => undefined);
    answer.destroy();
    if (status === 404 || status === 410) return { kind: "none" };
    if (![301, 302, 303, 307, 308].includes(status) || answer.headers.location === undefined) return UNKNOWN;
    return new URL(answer.headers.location, url);
  }

  async function follow(origin: string, signal: AbortSignal): Promise<RobotsFile> {
    let url = new URL("/robots.txt", origin);
    for (let hops = 0; hops <= limits.redirects; hops += 1) {
      const next = await step(url, signal);
      if (!(next instanceof URL)) return next;
      // From sealed to open: anyone on the way could then rewrite the rules.
      if (url.protocol === "https:" && next.protocol !== "https:") return UNKNOWN;
      if (refuseAddress(next.href) !== undefined || forbiddenSite(next.hostname) !== undefined) return UNKNOWN;
      url = next;
    }
    return UNKNOWN;
  }

  return (origin) => {
    const stop = new AbortController();
    return new Promise((resolve) => {
      // A name lookup can't be called off, so the clock settles the answer by itself.
      const timer = setTimeout(() => {
        resolve(UNKNOWN);
        stop.abort();
      }, limits.ms);
      // Any error is dropped whole: its text can quote the site.
      follow(origin, stop.signal).then(resolve, () => resolve(UNKNOWN)).finally(() => clearTimeout(timer));
    });
  };
}
