// Whether the owner has just signed in somewhere in an ordinary tab, so that Studio can ask if they want to stay signed in (D325).
//
// - A guess and no more. It keeps nothing, opens nothing and asks no finger: all that comes of it is a question with the site's name.
// - The page is asked two things, each answered with yes or no: whether the keyboard is in a password field, and whether such a field or
//   one for a code is still in sight. Never what stands in a field. It is asked in a JavaScript world of its own, but the answer is still
//   the page's: a false one makes Studio ask needlessly about that page's own site.
// - A field is looked at only after the owner's own key in that page, and only in the page itself, not in a frame.
// - Of a cookie only its site, the time, and whether it lasts count here, never its name or value.
import { siteAt } from "../../src/api/whose-site";

/** While the owner types, the page is asked this often. */
const LOOK_EVERY_MS = 300;
/** A page that is still settling isn't asked. */
const SETTLE_MS = 600;
/** After the password a site may want a code, which takes a while. */
const FORGET_MS = 10 * 60_000;
/** How often one sign-in is looked at. A page can change its cookies all the time. */
const MOST_LOOKS = 30;

const FIELDS = 'input[type="password" i], input:is([name*="passw" i], [id*="passw" i]):is(:not([type]), [type="text" i]), input[autocomplete~="current-password" i], input[autocomplete~="new-password" i]';
const CODES = 'input[autocomplete~="one-time-code" i], input:is([name*="otp" i], [id*="otp" i], [name*="2fa" i], [id*="2fa" i], [name*="mfa" i], [id*="mfa" i], [name*="verif" i], [id*="verif" i]):not([type="hidden" i], [type="checkbox" i], [type="radio" i], [type="submit" i], [type="button" i])';
/** Whether the keyboard is in a password field. */
export const IN_PASSWORD_SCRIPT = `(() => { let e = document.activeElement; while (e instanceof Element && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement; return e instanceof HTMLInputElement && e.matches(${JSON.stringify(FIELDS)}); })()`;
/** Whether the page still asks for a password or a code. */
export const STILL_ASKS_SCRIPT = `(() => { const look = (root) => [...root.querySelectorAll("*")].some((e) => (e.matches(${JSON.stringify(`${FIELDS}, ${CODES}`)}) && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && e.getBoundingClientRect().width > 1) || (e.shadowRoot !== null && look(e.shadowRoot))); return look(document); })()`;

/** A site as the owner is shown it. */
export const nameAt = (address: string): string | undefined => URL.parse(address)?.hostname.replace(/^www\./, "");

export interface HintTab {
  /** Where its page is now. Undefined while there is none, or it isn't an ordinary tab. */
  readonly address: () => string | undefined;
  readonly loading: () => boolean;
  readonly ask: (script: string) => Promise<unknown>;
}
export interface SignInHints {
  /** The owner pressed a key in the tab's page. */
  typed(tab: number, page: HintTab): void;
  /** The tab's page changed its address, or another came, or it finished loading. `address`: where it is. */
  moved(tab: number, page: HintTab, address: string, on: boolean): void;
  /** A site's cookie was set. `closed`: no script of a page can have done that. */
  cookie(site: string, closed: boolean): void;
  /** The site to ask about in this tab, as it is shown. */
  offered(tab: number): string | undefined;
  /** The owner has answered, or gone on without. */
  answered(tab: number): void;
  gone(tab: number): void;
}

interface Seen {
  site: string;
  at: number;
  /** The tab has gone on to another address since. */
  on: boolean;
  looks: number;
}
interface Of {
  asked: number;
  looking: boolean;
  seen?: Seen | undefined;
  offer?: string | undefined;
  /** Studio asked about this site while the tab was there: once for each visit. */
  done?: string | undefined;
  timer?: NodeJS.Timeout | undefined;
}

/** `may`: whether Studio may ask about the site at this address. `changed`: an offer came or went. */
export function createSignInHints({ may, changed, now = () => performance.now() }: { readonly may: (address: string) => Promise<boolean>; readonly changed: () => void; readonly now?: () => number }): SignInHints {
  const tabs = new Map<number, Of & { page: HintTab }>();
  const cookies = new Map<string, { any: number; closed: number }>();
  const of = (tab: number, page: HintTab): Of & { page: HintTab } => {
    const known = tabs.get(tab) ?? { asked: -Infinity, looking: false, page };
    known.page = page;
    tabs.set(tab, known);
    return known;
  };

  function soon(tab: Of & { page: HintTab }): void {
    if (tab.seen === undefined) return;
    clearTimeout(tab.timer);
    tab.timer = setTimeout(() => {
      tab.timer = undefined;
      void look(tab).catch(() => undefined);
    }, SETTLE_MS);
  }
  async function look(tab: Of & { page: HintTab }): Promise<void> {
    const { seen, page } = tab;
    const address = page.address();
    // It is looked at again once it has loaded.
    if (seen === undefined || address === undefined || page.loading()) return;
    if (now() - seen.at > FORGET_MS || seen.looks >= MOST_LOOKS) return void (tab.seen = undefined);
    const set = cookies.get(seen.site);
    // Without a new address, a closed sign-in form and a counter's cookie would look the same.
    if (siteAt(address) !== seen.site || tab.done === seen.site || set === undefined || set.any <= seen.at || (!seen.on && set.closed <= seen.at)) return;
    seen.looks += 1;
    if ((await page.ask(STILL_ASKS_SCRIPT)) !== false) return;
    if (!(await may(address))) {
      // It won't be answered differently at the page's next cookie.
      if (tab.seen === seen) tab.seen = undefined;
      return;
    }
    const there = tab.page.address();
    if (tab.seen !== seen || tab.page !== page || there === undefined || siteAt(there) !== seen.site || nameAt(there) !== nameAt(address)) return;
    tab.seen = undefined;
    tab.done = seen.site;
    tab.offer = nameAt(there);
    changed();
  }

  return {
    typed: (id, page) => {
      const tab = of(id, page);
      const at = now();
      if (tab.looking || at - tab.asked < LOOK_EVERY_MS) return;
      tab.asked = at;
      const address = page.address();
      const site = siteAt(address ?? "");
      if (address === undefined || site === undefined) return;
      tab.looking = true;
      void page
        .ask(IN_PASSWORD_SCRIPT)
        .catch(() => false)
        .then((is) => {
          tab.looking = false;
          // The time of the key: the answer may come after the page went on.
          if (is === true && tab.page === page) tab.seen = { site, at, on: false, looks: 0 };
        });
      // A page that is stuck answers late or never.
      setTimeout(() => void (tab.looking = false), LOOK_EVERY_MS * 10);
    },
    moved: (id, page, address, on) => {
      const tab = of(id, page);
      if (on && tab.seen !== undefined) tab.seen.on = true;
      const site = siteAt(address);
      if (tab.done !== undefined && tab.done !== site) tab.done = undefined;
      if (tab.offer !== undefined && tab.offer !== nameAt(address)) {
        tab.offer = undefined;
        changed();
      }
      soon(tab);
    },
    cookie: (site, closed) => {
      const at = now();
      const theirs = [...tabs.values()].filter(({ seen }) => seen?.site === site);
      if (theirs.length === 0) return;
      // Only of sites where somebody has just typed a password.
      for (const old of cookies.keys()) if (![...tabs.values()].some(({ seen }) => seen?.site === old)) cookies.delete(old);
      cookies.set(site, { any: at, closed: closed ? at : (cookies.get(site)?.closed ?? -Infinity) });
      // Not put off again and again by a page that keeps setting one.
      for (const tab of theirs) if (tab.timer === undefined) soon(tab);
    },
    offered: (id) => tabs.get(id)?.offer,
    answered: (id) => {
      const tab = tabs.get(id);
      if (tab?.offer === undefined) return;
      tab.offer = undefined;
      changed();
    },
    gone: (id) => {
      clearTimeout(tabs.get(id)?.timer);
      tabs.delete(id);
    },
  };
}
