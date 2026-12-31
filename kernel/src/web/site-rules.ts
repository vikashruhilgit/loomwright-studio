// May Studio look at this address? (D230.) Two checks, before a page is asked for: the sites known to forbid automated use
// (`site-list.ts`), then the site's own `robots.txt`, read live. The browser asks this for every address, redirect and
// move, and there is no way to say "do it anyway".
//
// When it can't be found out, the answer is no: a site's silence and a site that couldn't be asked are not the same.
import { forbiddenSite, LOOK_YOURSELF } from "./site-list.js";
import { parseRobots, robotsAllow } from "./robots.js";
import type { RobotsRules } from "./robots.js";
import type { ReadRobots } from "./robots-read.js";
import type { SiteRefusal } from "./types.js";

/** How long an answer is kept, in memory only. The standard's most is a day. */
export const KEEP_MS = 60 * 60_000;
/** A failed read is tried again sooner. */
export const KEEP_UNKNOWN_MS = 60_000;
const KEEP_SITES = 100;
/** Longer than any honest address. */
export const MAX_ADDRESS = 4_000;

const ASK_THE_SITE = "See whether the site offers what you need another way, such as email updates or a feed.";

/** The one answer, always with a plain reason in Studio's own words. */
export type SiteAnswer =
  | { readonly allowed: true; readonly verdict: "allowed"; readonly message: string }
  | { readonly allowed: false; readonly verdict: "forbidden" | "not-known"; readonly message: string; readonly site: SiteRefusal };
export type SiteRules = (address: string) => Promise<SiteAnswer>;

type Known = { readonly kind: "rules"; readonly rules: RobotsRules; readonly cut: boolean; readonly readOn: string } | { readonly kind: "none" } | { readonly kind: "unknown" };

const notKnown = (message: string, ways: readonly string[]): SiteAnswer => ({ allowed: false, verdict: "not-known", message, site: { verdict: "not-known", ways } });

export function createSiteRules(read: ReadRobots, now: () => number = Date.now): SiteRules {
  /** By origin: the rules of `http` and `https`, or of another port, are separate files. */
  const kept = new Map<string, { readonly known: Promise<Known>; until: number }>();

  async function learn(origin: string): Promise<Known> {
    try {
      const file = await read(origin);
      return file.kind === "file" ? { kind: "rules", rules: parseRobots(file.text), cut: file.cut, readOn: new Date(now()).toISOString().slice(0, 10) } : file;
    } catch {
      return { kind: "unknown" };
    }
  }

  function rulesOf(origin: string): Promise<Known> {
    const held = kept.get(origin);
    if (held !== undefined && now() < held.until) return held.known;
    kept.delete(origin);
    // Kept from the moment it is asked, so a second question waits for the same read.
    const entry = { known: learn(origin), until: Number.POSITIVE_INFINITY };
    kept.set(origin, entry);
    void entry.known.then(({ kind }) => (entry.until = now() + (kind === "unknown" ? KEEP_UNKNOWN_MS : KEEP_MS)));
    const [oldest] = kept.keys();
    if (kept.size > KEEP_SITES && oldest !== undefined) kept.delete(oldest);
    return entry.known;
  }

  return async (address) => {
    const url = new URL(address);
    const listed = forbiddenSite(url.hostname);
    if (listed !== undefined) {
      const { name, rule, source, readOn, ways } = listed;
      return { allowed: false, verdict: "forbidden", message: `Studio doesn't open ${name}. ${rule}`, site: { verdict: "forbidden", by: "list", source, readOn, ways } };
    }
    if (address.length > MAX_ADDRESS) return notKnown("This address is too long for Studio to check against the site's rules, so Studio hasn't opened it.", [LOOK_YOURSELF]);
    const known = await rulesOf(url.origin);
    if (known.kind === "none") return { allowed: true, verdict: "allowed", message: "The site has no rules file (robots.txt), so nothing in one forbids this page." };
    if (known.kind === "unknown") return notKnown("Studio couldn't read this site's rules for automated visitors, so it hasn't opened the page.", ["Try again later.", LOOK_YOURSELF]);
    const allowed = robotsAllow(known.rules, url);
    if (allowed === undefined) return notKnown("This site's rules file is too tangled for Studio to check, so it hasn't opened the page.", [LOOK_YOURSELF]);
    if (!allowed) {
      return {
        allowed: false,
        verdict: "forbidden",
        message: "This site's rules file (robots.txt) tells automated visitors to stay away from this page, so Studio hasn't opened it.",
        site: { verdict: "forbidden", by: "robots.txt", source: `${url.origin}/robots.txt`, readOn: known.readOn, ways: [ASK_THE_SITE, LOOK_YOURSELF] },
      };
    }
    // What was read doesn't forbid it, but the part that wasn't read may.
    if (known.cut) return notKnown("This site's rules file is too long for Studio to read to the end, so it hasn't opened the page.", [LOOK_YOURSELF]);
    return { allowed: true, verdict: "allowed", message: "The site's rules file (robots.txt) doesn't forbid this page." };
  };
}
