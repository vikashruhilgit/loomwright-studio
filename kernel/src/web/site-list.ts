// The sites whose own rules forbid automated use (D230), each with the page the rule was read on and the date. Studio
// never opens them. Keep it small and true: an entry goes in only after somebody has read the site's official rule, and
// `rule` says it in our own words. It is not a list of every such site, and it is not legal advice.
import { bareHost } from "./addresses.js";

export interface ForbiddenSite {
  readonly name: string;
  /** The site's address. Its subdomains are covered too. */
  readonly site: string;
  /** What the rule says, in our own words: a whole sentence for the owner. */
  readonly rule: string;
  /** The official page the rule was read on. */
  readonly source: string;
  /** The day it was read, `YYYY-MM-DD`. */
  readonly readOn: string;
  /** What the site does allow instead. Never a way round the rule. */
  readonly ways: readonly string[];
}

export const LOOK_YOURSELF = "Look at it yourself in your own browser, without Studio reading the page.";

export const FORBIDDEN_SITES: readonly ForbiddenSite[] = Object.freeze([
  {
    name: "LinkedIn",
    site: "linkedin.com",
    rule: "LinkedIn doesn't permit tools it hasn't approved, AI agents included, to copy its pages or act on them, even when you ask for it. It may restrict the account of someone who uses one.",
    source: "https://www.linkedin.com/help/linkedin/answer/a1341387",
    readOn: "2026-12-28",
    ways: [
      "Let Studio read the emails LinkedIn sends you, through your connected email. You choose in LinkedIn what it emails.",
      "Ask LinkedIn for a download of your own data (Settings & Privacy, Data Privacy, Download your data) and give Studio the file.",
      LOOK_YOURSELF,
    ],
  },
  {
    name: "Apple",
    site: "apple.com",
    rule: "Apple's website terms forbid using a robot or any other automatic means to open, copy or watch any part of its site.",
    source: "https://www.apple.com/legal/internet-services/terms/site.html",
    readOn: "2026-12-28",
    ways: [LOOK_YOURSELF],
  },
  {
    name: "eBay",
    site: "ebay.com",
    rule: "eBay's user agreement forbids automated access for any purpose without its permission, and names bots driven by an AI model.",
    source: "https://www.ebay.com/help/policies/member-behaviour-policies/user-agreement?id=4259",
    readOn: "2026-12-28",
    ways: [LOOK_YOURSELF],
  },
  {
    name: "YouTube",
    site: "youtube.com",
    rule: "YouTube's terms forbid automated access. The exceptions are public search engines and those with its written permission.",
    source: "https://www.youtube.com/static?template=terms",
    readOn: "2026-12-28",
    ways: ["YouTube has an official data connection for programs (the YouTube Data API). Studio isn't connected to it today.", LOOK_YOURSELF],
  },
  {
    name: "X",
    site: "x.com",
    rule: "X's terms forbid reading or searching it by any means other than the connections it publishes, and forbid copying its pages without its written consent.",
    source: "https://x.com/en/tos",
    readOn: "2026-12-28",
    ways: ["X has an official connection for programs (the X API). Studio isn't connected to it today.", LOOK_YOURSELF],
  },
]);

/** The entry for a host: the site itself or a subdomain of it, never a name that only contains it. */
export function forbiddenSite(hostname: string, list: readonly ForbiddenSite[] = FORBIDDEN_SITES): ForbiddenSite | undefined {
  const host = bareHost(hostname);
  return list.find(({ site }) => host === site || host.endsWith(`.${site}`));
}
