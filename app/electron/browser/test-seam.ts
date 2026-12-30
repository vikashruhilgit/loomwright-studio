// The tests' way in to Studio's browser (D230). Local addresses are refused, so a test on throwaway local pages needs a
// name that leads to its own server. A packaged app ignores all of this, whatever its environment says: there, no local
// port is reachable, the site check is the real one, and nothing outside the main process holds the browser.
import type { Lookup } from "./addresses";
import { systemLookup } from "./addresses";
import { LIMITS } from "./types";
import type { BrowserLimits, SiteCheck } from "./types";

/** JSON, `BrowserTestSetup`. Read in an unpackaged run only. */
export const BROWSER_TEST_ENV = "STUDIO_APP_BROWSER_TEST";
/** Where an unpackaged test run finds the browser, on the main process's `globalThis`. */
export const BROWSER_TEST_HANDLE = "studioBrowserForTests";

export const OWN_TABS_TEST_HANDLE = "ownTabsForTests";
export const SIGNED_IN_TEST_HANDLE = "signedInForTests";

export interface BrowserTestSetup {
  /** A name under `.test` (never a real site): a number is the test server's own port on this Mac, strings are what the name "resolves" to, one lookup after another (the last stays), judged like any other. */
  readonly hosts: Readonly<Record<string, number | readonly string[]>>;
  /** The names under `.test` the stand-in site check allows. Absent keeps the real check. */
  readonly allow?: readonly string[];
  readonly limits?: Partial<BrowserLimits>;
  /** For the signed-in sites: a program that stands in for the wallet's helper, and how long until they lock. */
  readonly wallet?: { readonly program: string; readonly idleMs?: number };
  /** Lets the page into the window on a system that isn't in `PROVEN_ON`: for the test that proves it. */
  readonly showAnywhere?: true;
}

export interface BrowserSeam {
  readonly lookup: Lookup;
  readonly testPort: (host: string) => number | undefined;
  readonly siteCheck: SiteCheck | undefined;
  readonly limits: BrowserLimits;
  readonly wallet: BrowserTestSetup["wallet"];
  readonly showAnywhere: boolean;
}

export function browserTestSeam(env: Readonly<Record<string, string | undefined>>, isPackaged: boolean): BrowserSeam | undefined {
  const text = env[BROWSER_TEST_ENV];
  if (isPackaged || text === undefined || text === "") return undefined;
  const setup = JSON.parse(text) as BrowserTestSetup;
  const hosts = new Map(Object.entries(setup.hosts).filter(([host]) => host.endsWith(".test")));
  const allow = setup.allow;
  const asked = new Map<string, number>();
  return {
    lookup: async (host) => {
      const answers = hosts.get(host);
      if (!Array.isArray(answers)) return systemLookup(host);
      const turn = asked.get(host) ?? 0;
      asked.set(host, turn + 1);
      const address = String(answers[Math.min(turn, answers.length - 1)]);
      return [{ address, family: address.includes(":") ? 6 : 4 }];
    },
    testPort: (host) => {
      const port = hosts.get(host);
      return typeof port === "number" ? port : undefined;
    },
    siteCheck: allow === undefined ? undefined : async (address) => (allow.includes(new URL(address).hostname) ? { allowed: true } : { allowed: false, message: "Not on the test's list." }),
    limits: { ...LIMITS, ...setup.limits },
    wallet: setup.wallet,
    showAnywhere: setup.showAnywhere === true,
  };
}
