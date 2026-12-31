// Whether the owner has just signed in somewhere in an ordinary tab, so that Studio can ask if they want to stay signed in (D325) and to
// save the password (D328).
//
// - A guess and no more. It saves nothing, opens nothing and asks no finger: all that comes of it is a question with the site's name.
// - The page is asked two things, each answered with yes or no: whether the keyboard is in a password field, and whether such a field or
//   one for a code is still in sight. It is asked in a JavaScript world of its own, but the answer is still
//   the page's: a false one makes Studio ask needlessly about that page's own site.
// - A field is looked at only after the owner's own key in that page, and only in the page itself, not in a frame.
// - What stands in the fields is read (`typed-login.ts`) when the owner sends the form off: with Enter, a space or the mouse. Only where
//   `mayRead` says yes, which is asked first, so not on a site where they said "Never". Reading it later doesn't work: the page is gone.
// - It stays here, in the main process, until the question is answered or goes. It is overwritten at once when no question comes of it:
//   the tab goes to another site or closes, the owner types another password, the saved sign-ins lock, or ten minutes are over.
// - Of a cookie only its site, the time, and whether it lasts count here, never its name or value.
import { siteAt } from "../../src/api/whose-site";
import { siteFor } from "../wallet/logins";
import { readScript, readTyped } from "./typed-login";
import type { TypedLogin } from "./typed-login";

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

export const READ_SCRIPT = readScript(FIELDS, CODES, false);
export const READ_AT_SPACE_SCRIPT = readScript(FIELDS, CODES, true);

/** A site as the owner is shown it. */
export const nameAt = (address: string): string | undefined => URL.parse(address)?.hostname.replace(/^www\./, "");

export interface HintTab {
  /** Where its page is now. Undefined while there is none, or it isn't an ordinary tab. */
  readonly address: () => string | undefined;
  readonly loading: () => boolean;
  readonly ask: (script: string) => Promise<unknown>;
}
export interface SignInHints {
  /** The owner pressed a key in the tab's page. `key`: as the browser names it. */
  typed(tab: number, page: HintTab, key?: string): void;
  /** The owner pressed the mouse in the tab's page. */
  pressed(tab: number, page: HintTab): void;
  /** The tab's page changed its address, or another came, or it finished loading. `address`: where it is. */
  moved(tab: number, page: HintTab, address: string, on: boolean): void;
  /** A site's cookie was set. `closed`: no script of a page can have done that. */
  cookie(site: string, closed: boolean): void;
  /** The site to ask about in this tab, as it is shown. */
  offered(tab: number): string | undefined;
  /** The login that goes with that question, without its password. */
  login(tab: number): { readonly site: string; readonly username: string } | undefined;
  /** Hands it over, to whoever overwrites it. `name`: the site the owner was asked about. */
  take(tab: number, name: string): TypedLogin | undefined;
  /** Overwrites what was read, everywhere or on one site, and what is being read doesn't count. */
  forget(site?: string): void;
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
  /** Goes up when what is being read no longer counts. */
  turn: number;
  /** Where the keyboard was in a password field, and whether that may be read. */
  field?: { readonly origin: string; readonly may: Promise<boolean> } | undefined;
  /** How often the tab went on to another address or page. */
  moves: number;
  held?: (TypedLogin & { readonly at: number; readonly timer: NodeJS.Timeout }) | undefined;
  asked: number;
  looking: boolean;
  seen?: Seen | undefined;
  offer?: string | undefined;
  /** Studio asked about this site while the tab was there: once for each visit. */
  done?: string | undefined;
  timer?: NodeJS.Timeout | undefined;
}

export interface SignInHintsOptions {
  /** Whether Studio may ask about the site at this address. */
  readonly may: (address: string) => Promise<boolean>;
  /** Whether it may read what is typed there. Missing: it never does. */
  readonly mayRead?: ((address: string) => Promise<boolean>) | undefined;
  /** Whether this login is still to be saved. It may be saved already. */
  readonly wants?: ((login: { readonly site: string; readonly username: string }) => boolean) | undefined;
  /** An offer came or went. */
  readonly changed: () => void;
  readonly now?: () => number;
}
export function createSignInHints({ may, mayRead, wants = () => true, changed, now = () => performance.now() }: SignInHintsOptions): SignInHints {
  const tabs = new Map<number, Of & { page: HintTab }>();
  const cookies = new Map<string, { any: number; closed: number }>();
  /** How often everything typed was forgotten. */
  let forgot = 0;
  const of = (tab: number, page: HintTab): Of & { page: HintTab } => {
    const known = tabs.get(tab) ?? { turn: 0, moves: 0, asked: -Infinity, looking: false, page };
    known.page = page;
    tabs.set(tab, known);
    return known;
  };

  type Watched = Of & { page: HintTab };
  /** Answers whether there was one. */
  function drop(tab: Watched): boolean {
    tab.turn += 1;
    const { held } = tab;
    if (held === undefined) return false;
    clearTimeout(held.timer);
    held.password.fill(0);
    tab.held = undefined;
    return true;
  }
  /** What is in the fields now, if it may be read. `at`: when the owner pressed. */
  function read(tab: Watched, page: HintTab, at: number, script: string): void {
    const { field, turn, moves } = tab;
    const address = page.address();
    if (field === undefined || address === undefined || siteFor(address) !== field.origin) return;
    const counts = (): boolean => tab.page === page && tab.turn === turn && [...tabs.values()].includes(tab);
    void field.may
      .then(async (yes) => {
        // What comes next isn't what the owner sent off. While a page loads, a question waits for it and is answered by the next one.
        if (!yes || !counts() || tab.moves !== moves || page.loading()) return;
        const login = readTyped(await page.ask(script), field.origin);
        if (login === undefined) return;
        // By now the tab may be on its way elsewhere.
        if (!counts() || siteAt(page.address() ?? "") !== siteAt(field.origin) || (tab.held !== undefined && tab.held.at > at)) return void login.password.fill(0);
        drop(tab);
        tab.held = { ...login, at, timer: setTimeout(() => void (drop(tab) && tab.offer !== undefined && changed()), FORGET_MS) };
      })
      // The reason may quote what was read.
      .catch(() => undefined);
  }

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
    if (now() - seen.at > FORGET_MS || seen.looks >= MOST_LOOKS) {
      drop(tab);
      return void (tab.seen = undefined);
    }
    const set = cookies.get(seen.site);
    // Without a new address, a closed sign-in form and a counter's cookie would look the same.
    if (siteAt(address) !== seen.site || tab.done === seen.site || set === undefined || set.any <= seen.at || (!seen.on && set.closed <= seen.at)) return;
    seen.looks += 1;
    if ((await page.ask(STILL_ASKS_SCRIPT)) !== false) return;
    if (!(await may(address))) {
      // It won't be answered differently at the page's next cookie.
      if (tab.seen === seen) {
        tab.seen = undefined;
        drop(tab);
      }
      return;
    }
    const there = tab.page.address();
    if (tab.seen !== seen || tab.page !== page || there === undefined || siteAt(there) !== seen.site || nameAt(there) !== nameAt(address)) return;
    tab.seen = undefined;
    tab.done = seen.site;
    tab.field = undefined;
    tab.offer = nameAt(there);
    if (tab.held !== undefined && (siteAt(tab.held.site) !== seen.site || !wants(tab.held))) drop(tab);
    changed();
  }

  return {
    typed: (id, page, key) => {
      const tab = of(id, page);
      const at = now();
      const sends = key === "Enter" || key === " ";
      if (sends) read(tab, page, at, key === "Enter" ? READ_SCRIPT : READ_AT_SPACE_SCRIPT);
      // A password that was pasted can be sent off before the next look.
      if (tab.looking || (at - tab.asked < LOOK_EVERY_MS && key !== "Enter")) return;
      tab.asked = at;
      const address = page.address();
      const site = siteAt(address ?? "");
      if (address === undefined || site === undefined) return;
      tab.looking = true;
      const was = forgot;
      void page
        .ask(IN_PASSWORD_SCRIPT)
        .catch(() => false)
        .then((is) => {
          tab.looking = false;
          // The time of the key: the answer may come after the page went on.
          if (is !== true || tab.page !== page) return;
          tab.seen = { site, at, on: false, looks: 0 };
          // It isn't what was sent off before.
          if (tab.held !== undefined && at > tab.held.at && drop(tab) && tab.offer !== undefined) changed();
          const origin = siteFor(address);
          // After a lock the owner has to type again.
          if (forgot !== was || mayRead === undefined || origin === undefined || tab.done === site || tab.field?.origin === origin) return;
          tab.field = { origin, may: mayRead(address).catch(() => false) };
          if (key === "Enter") read(tab, page, at, READ_SCRIPT);
        });
      // A page that is stuck answers late or never.
      setTimeout(() => void (tab.looking = false), LOOK_EVERY_MS * 10);
    },
    pressed: (id, page) => {
      const tab = tabs.get(id);
      if (tab !== undefined) read(tab, page, now(), READ_SCRIPT);
    },
    moved: (id, page, address, on) => {
      const tab = of(id, page);
      if (on && tab.seen !== undefined) tab.seen.on = true;
      const site = siteAt(address);
      if (on) {
        tab.moves += 1;
        tab.field = undefined;
      }
      if (tab.held !== undefined && siteAt(tab.held.site) !== site) drop(tab);
      if (tab.done !== undefined && tab.done !== site) tab.done = undefined;
      if (tab.offer !== undefined && tab.offer !== nameAt(address)) {
        tab.offer = undefined;
        drop(tab);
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
    login: (id) => {
      const tab = tabs.get(id);
      return tab?.offer === undefined || tab.held === undefined ? undefined : { site: tab.held.site, username: tab.held.username };
    },
    take: (id, name) => {
      const tab = tabs.get(id);
      if (tab?.offer !== name || tab.held === undefined) return undefined;
      const { site, username, password, timer } = tab.held;
      clearTimeout(timer);
      tab.held = undefined;
      return { site, username, password };
    },
    forget: (site) => {
      let told = false;
      forgot += 1;
      for (const tab of tabs.values()) {
        // Also what is just being read, of whatever site.
        tab.turn += 1;
        if (site !== undefined && siteAt(tab.held?.site ?? tab.field?.origin ?? "") !== site) continue;
        tab.field = undefined;
        if (drop(tab) && tab.offer !== undefined) told = true;
      }
      if (told) changed();
    },
    answered: (id) => {
      const tab = tabs.get(id);
      if (tab?.offer === undefined) return;
      tab.offer = undefined;
      drop(tab);
      changed();
    },
    gone: (id) => {
      const tab = tabs.get(id);
      clearTimeout(tab?.timer);
      if (tab !== undefined) drop(tab);
      tabs.delete(id);
    },
  };
}
