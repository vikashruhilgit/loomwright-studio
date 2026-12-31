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

function body(answer: IncomingMessage, limit: number): Promise<RobotsFile> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const text = (): string => Buffer.concat(chunks).subarray(0, limit).toString("utf8");
    answer.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size <= limit) return;
      resolve({ kind: "file", text: text(), cut: true });
      answer.destroy();
    });
    answer.on("end", () => resolve({ kind: "file", text: text(), cut: false }));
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
