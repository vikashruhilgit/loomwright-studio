// The sites the owner stays signed in to, and their lock (D252, D263). They live in the owner's kept tabs (`owner-browser.ts`), whose
// store is only in memory. What has to last goes into one of the wallet's locked files.
//
// - Locked is the normal state. Then there is no kept tab and the store is empty, so there is nothing here to open.
// - A site comes in only by the owner's word (`keep`): its sign-in moves from the ordinary store into the kept one.
// - It locks five minutes after the last use, and when `lock` is called: `main.ts` does that when the screen locks, the
//   computer sleeps, another person's account comes to the front, or Studio quits.
// - Use is the owner's mouse and keys in a kept tab, and a page in sight that the owner hears. A page that moves by itself is not use.
// - Saved are the lasting cookies of the listed sites. The rest, and what a site stores outside cookies, goes with the lock.
// - Whatever fills, reads or empties the store runs one after another (`inTurn`), and `round` tells a lock that came meanwhile. What the
//   owner asks for on a site runs one after another too (`oneByOne`).
// - Every call to the store has a limit. One that runs past it may still do its work later, so the store is given up for a new one.
// - A site belongs to one entry of the list only, as its own or as one that its sign-in went through. Others can have gone through it too (`asks`).
// - Nothing here is logged or told to the kernel: no cookie, no site, not even how many there are.
import { siteAt, siteOf } from "../../src/api/whose-site";
import type { WalletAnswer, WalletHelper, WalletRefusal } from "../wallet/helper";
import type { StudioBrowser } from "./browser";
import { hostOf, sameCookie } from "./cookie-jar";
import type { CookieJar, JarCookie } from "./cookie-jar";
import { localPlace } from "./local-pages";
import type { NeverAsk } from "./never-ask";
import type { Led, OwnerBrowser, TabStore } from "./owner-browser";
import { nameAt } from "./sign-in-hint";
import { LOST, hasLogins, siteFor } from "../wallet/logins";
import type { LoginAnswer, LoginRefusal, SavedLogin, SavedLogins } from "../wallet/logins";
import { openTogether } from "../wallet/one-touch";

/** The locked file's name. It holds every kept cookie, so nobody sees from outside which sites there are. */
const SAVED = Object.freeze({ item: "signed-in" });
const VERSION = 2;
const IDLE_MS = 5 * 60_000;
/** A page can play what nobody notices, so hearing it counts only this long after the owner's last touch. */
const HEARD_MS = 3 * 60 * 60_000;
/** How long a changed cookie may wait for the file: what a crash can lose. */
const SAVE_MS = 5_000;
/** For one call to a store, which takes a moment. If Chromium's network process ends in the middle, the store never answers. */
const ANSWER_MS = 10_000;
/** A page that was just closed can still get an answer with a cookie in it, so clearing one site looks twice, this far apart. */
const AGAIN_MS = 200;
const CLEAR_TRIES = 10;
/** A page can change its cookies while they are copied. Then they are copied again, up to this often in all. */
const COPIES = 3;
/** Lies in the kept store while it is filled. If it isn't there, Chromium lost the store, and an empty one says nothing about the sites. */
const MARK: JarCookie = Object.freeze({ name: "studio", value: "1", domain: "studio.invalid", path: "/", secure: true, httpOnly: true, session: true, expires: -1 });
const isMark = (cookie: JarCookie): boolean => cookie.domain === MARK.domain;
/** The helper takes no more in one file. */
const MOST = 4 << 20;
/** A cookie that ends within this isn't moved: it would be missing a moment later. */
const SOON_S = 10;

/** A site the owner stays signed in to. `since` is when that began. */
interface Named {
  readonly name: string;
  readonly since: string;
}
export interface SignedInSite extends Named {
  /** The file has this one's sign-in. */
  readonly saved: boolean;
  /** Its kept tabs, by their numbers. */
  readonly tabs: readonly number[];
}
/**
 * `site`: whose cookies are its own. `asks`: every other site its sign-in went through. `through`: those of them whose cookies come and
 * go with this one, because no other entry has them. All as `siteOf` names them.
 */
interface KeptSite extends Named {
  readonly site: string;
  readonly through: readonly string[];
  readonly asks: readonly string[];
  /** Where it opens, without what follows `?` or `#`. */
  readonly address: string;
}
interface Kept {
  readonly version: number;
  readonly cookies: readonly JarCookie[];
  readonly sites: readonly KeptSite[];
}

/**
 * Why the tab stayed ordinary, with its sign-in where it was.
 * - `not-lasting`: the site ends its sign-in with its page. `already`: the site is kept, so its kept tab is the one to use.
 * - `no-finger`: nothing can be locked away here now. `locked`: the saved ones weren't opened, or a lock came. `moved`: the tab went to another site.
 * - `off`: this Studio doesn't offer it.
 */
export type KeepRefusal = "not-lasting" | "already" | "no-finger" | "locked" | "moved" | "failed" | "off";
/**
 * Not `saved`: the sign-in isn't in the file, so it is gone with the next lock. `left`: the ordinary tabs may still be signed in there too.
 * After signing out of one site `left` means the same. `also`: kept sites whose sign-in had gone through this one. Asked there again, it now answers with this sign-in.
 */
export type KeepAnswer = { readonly kept: true; readonly saved: boolean; readonly left: boolean; readonly also: readonly string[] } | { readonly kept: false; readonly why: KeepRefusal };

export type SignOutAnswer = { readonly ok: true; readonly left?: true } | Exclude<WalletAnswer, { readonly ok: true }>;

export interface SignedInSites {
  /** Which store an address opens in: for `OwnerBrowserOptions.storeFor`. */
  storeFor(address: string, opener?: string): TabStore;
  /** Whether a kept tab on its way from one address to the next stays kept: for `OwnerBrowserOptions.mayFollow`. */
  mayFollow(from: string, to: string, byLink: boolean): boolean;
  /** The owner says "I'm signed in" in this ordinary tab. Its site moves to the kept store with all its tabs, and is saved. `host`: the one the owner was shown when they said it. */
  keep(tab: number, host?: string): Promise<KeepAnswer>;
  /** Whether Studio may ask by itself if the owner wants to stay signed in at this address (D325). Asks nobody. While they are locked it can't know that the site is already kept. */
  mayAsk(address: string): Promise<boolean>;
  /** Whether Studio may read a login that is typed at this address, to offer to save it (D328). Not where it doesn't ask. */
  mayRead(address: string): Promise<boolean>;
  /** Whether that login is still to be saved. While they are locked nobody knows, so then it is. */
  wantsLogin(login: Pick<SavedLogin, "site" | "username">): boolean;
  /** The owner's answer to the question in this ordinary tab: save the login typed there, stay signed in, or both. One touch at most. */
  remember(tab: number, host: string, what: { readonly stay: boolean; readonly login: boolean }): Promise<RememberAnswer>;
  /** The saved logins, without passwords. None while locked. `trouble`: why their list didn't open. */
  logins(): { readonly list: readonly SavedLogin[]; readonly trouble?: LoginRefusal; readonly unlisted: number };
  /** `password` is overwritten. */
  changeLogin(id: string, to: { readonly username: string; readonly password?: Buffer }): Promise<LoginAnswer<{ readonly left?: true }>>;
  removeLogin(id: string): Promise<LoginAnswer<{ readonly left?: true }>>;
  /** All of them, for when their list can't be opened. */
  removeLogins(): Promise<LoginAnswer>;
  /** Whether a login is saved for this exact address and can be used now. False while locked. */
  hasLogin(address: string): boolean;
  /** The owner pressed "Fill in" for this login in the tab in front (D333). One touch, then the page has it. `site`: the one they were shown. `moved`: that page isn't there any more, or doesn't ask for it. `unsure`: it may have it. */
  fillLogin(tab: number, id: string, site: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly why: LoginRefusal | "moved" | "unsure" }>;
  /** Shows the login's site: an ordinary tab that is there, else a new one. */
  openLogin(id: string): boolean | "no-room";
  /** The owner says whether Studio asks about the site of this ordinary tab. False if that didn't work, or holds only until Studio quits. */
  ask(tab: number, host: string, again: boolean): Promise<boolean>;
  /** The hosts in ordinary tabs where Studio never asks, as far as it is known by now. "unreadable": it asks nowhere. */
  neverHere(): readonly string[] | "unreadable";
  /** Saves again after an answer without `saved`. */
  saveAgain(name: string): Promise<"saved" | "not-saved" | "locked">;
  /** Shows a listed site: its tab if it has one, else a new one. */
  open(name: string): boolean | "no-room";
  /**
   * Signs out of one site, and of those its sign-in went through. The others stay as they are, but a tab that had been on this site closes too.
   * The site's ordinary tabs close as well, and what they stored goes.
   */
  signOutOf(name: string): Promise<SignOutAnswer>;
  /**
   * Closes all the owner's tabs, signs out of every site in all of Studio's browsers and deletes what was saved. Works while locked and
   * asks nobody: it only deletes. It doesn't touch saved logins. A failure means that something may be left.
   */
  signOutOfEverything(): Promise<WalletAnswer>;
  /** Whether the owner's finger can open and lock anything here now, and whether sign-ins are saved. Asks nobody. */
  look(): Promise<{ readonly ready: boolean; readonly saved: boolean }>;
  /** Asks the owner, if anything is saved, and brings the sign-ins back. `refused` can't be helped by asking again. */
  unlock(): Promise<WalletAnswer>;
  /** The kept tabs are closed at once. Done when the store is empty and the sign-ins are in their file. `forget`: the tabs don't come back. */
  lock(forget?: boolean): Promise<void>;
  /** Empty while locked. */
  sites(): readonly SignedInSite[];
  /** How many tabs come back with the next unlock. */
  waiting(): number;
  locked(): boolean;
  /** Something of the above may have changed. */
  onChange(listener: () => void): void;
  /** Chromium lost the store (its network process ended). Locks without saving, so the file keeps what it had. */
  lost(): void;
  /** The store no longer answers, and its tabs are closed. Locks, if something was open, and begins with a new one. */
  renew(): void;
  /** The owner is at a kept tab. */
  used(): void;
}

export interface RememberAnswer {
  readonly stay?: KeepAnswer;
  readonly login?: LoginAnswer;
}
export interface SignedInOptions {
  readonly tabs: Pick<OwnerBrowser, "act" | "tabs" | "visits" | "origins" | "emptied" | "renew" | "end" | "move" | "wait" | "close" | "heard" | "dropAnswers" | "takeLogin" | "forgetLogins" | "fillIn">;
  readonly jars: Readonly<Record<TabStore, CookieJar>>;
  /** The one that reads public pages for Wright. */
  readonly publicBrowser: Pick<StudioBrowser, "clearProfile">;
  readonly wallet: Pick<WalletHelper, "state" | "seal" | "open" | "lock" | "remove">;
  /** The saved logins. They open with the sign-ins, by the same touch, and lock with them (D328). They may not lock by themselves. */
  readonly logins?: SavedLogins;
  /** Where Studio never asks. Missing: it never asks by itself. */
  readonly never?: NeverAsk;
  /** Whether this Studio offers it at all. Off, nothing is ever opened, kept or saved. */
  readonly on: boolean;
  readonly idleMs?: number;
  readonly saveMs?: number;
  /** For the tests. */
  readonly againMs?: number;
}

export { siteAt, siteOf };

const DONE = Object.freeze({ ok: true } as const);
const no = (why: WalletRefusal) => ({ ok: false, why }) as const;

const ownerOf = (cookie: JarCookie): string => siteOf(hostOf(cookie));
const entryOf = ({ site, since }: Pick<KeptSite, "site" | "since">): string => `${site} ${since}`;
const plain = (address: string): string => {
  const url = new URL(address);
  return `${url.origin}${url.pathname}`;
};
const namesOf = (sites: readonly Pick<KeptSite, "site" | "through">[]): ReadonlySet<string> => new Set(sites.flatMap(({ site, through }) => [site, ...through]));
/** A site that no entry has any more goes to the first that asks there: its sign-in needs it the next time. */
function handedOn(sites: readonly KeptSite[]): readonly KeptSite[] {
  const taken = new Set(namesOf(sites));
  return sites.map((one) => {
    const free = one.asks.filter((name) => !taken.has(name));
    for (const name of free) taken.add(name);
    return free.length === 0 ? one : { ...one, through: [...one.through, ...free] };
  });
}
/** A cookie tied to a surrounding site belongs here only if that one does too. */
const belongs = (cookie: JarCookie, names: ReadonlySet<string>): boolean => names.has(ownerOf(cookie)) && (cookie.partitionKey === undefined || names.has(siteAt(cookie.partitionKey.topLevelSite) ?? ""));

/** What goes into the file. One site can store more than fits, and must not cost the others: the largest sites go first. */
export function packed(cookies: readonly JarCookie[], listed: readonly KeptSite[], most = MOST): { readonly secret: Buffer; readonly sites: ReadonlySet<string> } {
  const sites = new Map<string, { size: number; cookies: JarCookie[] }>();
  for (const cookie of cookies) {
    const site = sites.get(ownerOf(cookie)) ?? { size: 0, cookies: [] };
    site.size += Buffer.byteLength(JSON.stringify(cookie)) + 1;
    site.cookies.push(cookie);
    sites.set(ownerOf(cookie), site);
  }
  const smallest = [...sites].sort(([, a], [, b]) => a.size - b.size);
  let room = most - Buffer.byteLength(JSON.stringify({ version: VERSION, cookies: [], sites: listed } satisfies Kept));
  const kept = new Map(smallest.filter(([, site]) => (room -= site.size) >= 0));
  // A site with nothing in the file isn't signed in to after the next unlock. One with only a part of it stays, to be signed out of.
  const stay = listed.filter((one) => [...namesOf([one])].some((name) => kept.has(name)));
  return { secret: Buffer.from(JSON.stringify({ version: VERSION, cookies: [...kept.values()].flatMap((site) => site.cookies), sites: stay } satisfies Kept)), sites: new Set(kept.keys()) };
}

/** What goes into the file, or nothing if it is to go. `sites`: those with anything in it. */
interface Saving {
  /** The entries of the list it is made from. */
  readonly listed: readonly KeptSite[];
  readonly secret: Buffer | undefined;
  readonly sites: ReadonlySet<string>;
}

const values = (cookies: readonly JarCookie[]): string => JSON.stringify(cookies.map((cookie) => [sameCookie(cookie), cookie.value, cookie.expires]).sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)));

const wait = (ms: number): Promise<void> => (ms === 0 ? Promise.resolve() : new Promise((done) => setTimeout(done, ms)));
function limited<T>(work: Promise<T>, tooLate = (): void => undefined): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      tooLate();
      reject(new Error("no answer"));
    }, ANSWER_MS);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export function createSignedInSites({ tabs, jars, publicBrowser, wallet, logins, never, on, idleMs = IDLE_MS, saveMs = SAVE_MS, againMs = AGAIN_MS }: SignedInOptions): SignedInSites {
  let open = false;
  /** Something may be in the store. */
  let filled = false;
  /** Goes up when the store is given up for a new one. */
  let renewed = 0;
  /** How often the store or the list has changed, up to which change nothing is left to save, and up to which one the file really has it. */
  let changes = 0;
  let written = 0;
  let filed = 0;
  let filedSites: ReadonlySet<string> = new Set();
  /** The entries of the list that the file is made from, by `entryOf`. A site can be in the file as another one's, and only then be kept itself. */
  let filedList: ReadonlySet<string> = new Set();
  let listening = false;
  /** Goes up with every lock. */
  let round = 0;
  /** Goes up when everything is signed out: what was read before that is not to be written. */
  let voided = 0;
  let writing = false;
  /** Something was saved when the helper last answered. */
  let hadSaved = false;
  /** Why the list of logins didn't open, and how many of them it doesn't name. */
  let trouble: LoginRefusal | undefined;
  let unlisted = 0;
  /** Passwords that wait here for the finger. A lock overwrites them. */
  const holding = new Set<Buffer>();
  let unlocking: Promise<WalletAnswer> | undefined;
  let locking: Promise<void> = Promise.resolve();
  let touched = 0;
  let idle: NodeJS.Timeout | undefined;
  let saving: NodeJS.Timeout | undefined;
  let last: Promise<unknown> = Promise.resolve();
  let lastAsked: Promise<unknown> = Promise.resolve();
  let listed: readonly KeptSite[] = [];
  /** Where the tabs were that a lock closed. */
  let parked: readonly ({ readonly address: string } & Led)[] = [];
  const listeners = new Set<() => void>();
  const tell = (): void => {
    for (const listener of listeners) listener();
  };

  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = last.then(work);
    last = done.catch(() => undefined);
    return done;
  }
  function oneByOne<T>(work: () => Promise<T>): Promise<T> {
    const done = lastAsked.then(work);
    lastAsked = done.catch(() => undefined);
    return done;
  }

  /** A new store in place of one that no longer answers. Whatever the old one does later, no page and no file sees it. */
  function renew(): void {
    if (open) lost();
    renewed += 1;
    tabs.renew("kept");
    filled = false;
    listening = false;
  }
  /** The kept store's calls. All of them go through here. */
  const jar: Omit<CookieJar, "onChange" | "empty" | "hold"> = {
    all: () => limited(jars.kept.all(), renew),
    put: (cookies) => {
      filled = true;
      return limited(jars.kept.put(cookies), renew);
    },
    clear: (origins) => limited(jars.kept.clear(origins), renew),
  };
  /** Never fails: a store that can't be emptied is given up. */
  async function empty(): Promise<void> {
    try {
      await limited(jars.kept.empty());
      tabs.emptied("kept");
      filled = false;
    } catch {
      renew();
    }
  }

  /** What is to be kept, read out of the store. `sites` are those with anything in it. Fails if Chromium lost the store. */
  async function lasting(): Promise<Saving> {
    const all = await jar.all();
    if (!all.some(isMark)) {
      if (open) lost();
      throw new Error("lost");
    }
    const names = namesOf(listed);
    const kept = all.filter((cookie) => !cookie.session && belongs(cookie, names));
    return { listed, ...(kept.length === 0 ? { secret: undefined, sites: new Set<string>() } : packed(kept, listed)) };
  }
  /** Not awaited `inTurn`: a helper that hangs must not hold up the emptying. Its own calls run in the order they were made. */
  async function write({ secret, sites, listed: made }: Saving, upTo: number, before: number): Promise<boolean> {
    // `before` is `voided` from when this began. Everything was signed out since, so the file must not come back.
    if (voided !== before) {
      secret?.fill(0);
      return false;
    }
    const kept = await (secret === undefined ? wallet.remove(SAVED.item) : wallet.seal(SAVED, secret));
    secret?.fill(0);
    if (!kept.ok) return false;
    written = Math.max(written, upTo);
    filed = Math.max(filed, upTo);
    filedSites = sites;
    filedList = new Set(made.map(entryOf));
    tell();
    return true;
  }
  function save(): void {
    saving = undefined;
    // One at a time, or a helper that hangs would have a queue, and signing out would wait behind it.
    if (writing) return void (saving = setTimeout(save, saveMs));
    const mine = round;
    const before = voided;
    void inTurn(async () => {
      const upTo = changes;
      if (round !== mine || written === upTo) return;
      const read = await lasting();
      // After a lock that came meanwhile, the lock does the saving itself.
      if (round !== mine) return void read.secret?.fill(0);
      writing = true;
      void write(read, upTo, before).finally(() => (writing = false));
    }).catch(() => undefined);
  }
  function onCookie(): void {
    if (!open) return;
    changes += 1;
    saving ??= setTimeout(save, saveMs);
  }

  function idled(): void {
    if (tabs.heard() && Date.now() - touched < HEARD_MS) return void (idle = setTimeout(idled, idleMs));
    void lock();
  }
  function used(): void {
    if (!open) return;
    touched = Date.now();
    clearTimeout(idle);
    idle = setTimeout(idled, idleMs);
  }

  /** The part of a lock that can't wait. Answers whether it was open. */
  function shut(forget: boolean): boolean {
    const was = open;
    round += 1;
    open = false;
    if (was) parked = [...tabs.tabs("kept").filter(({ address }) => siteAt(address) !== undefined).map(({ address, headed: _, id: __, ...led }) => ({ ...led, address: plain(address) })), ...parked];
    if (forget) parked = [];
    unlocking = undefined;
    trouble = undefined;
    unlisted = 0;
    logins?.lock();
    tabs.forgetLogins();
    for (const password of holding) password.fill(0);
    clearTimeout(idle);
    clearTimeout(saving);
    saving = undefined;
    wallet.lock();
    tabs.end("kept");
    tell();
    return was;
  }

  function lock(forget = false): Promise<void> {
    const toSave = shut(forget) && written !== changes;
    const upTo = changes;
    const before = voided;
    const done = inTurn(async () => {
      // If this fails, the last saved file stays. Emptying the store matters more.
      const read = toSave ? await lasting().catch(() => undefined) : undefined;
      if (filled) await empty();
      listed = [];
      return { file: read === undefined ? undefined : write(read, upTo, before) };
    });
    locking = done.then(async ({ file }) => void (await file)).catch(() => undefined);
    return locking;
  }

  function lost(): void {
    written = changes;
    void lock();
  }

  async function fill(): Promise<WalletAnswer> {
    const mine = round;
    const over = (): boolean => round !== mine;
    // A lock before this one may not have given the helper its file yet.
    await inTurn(async () => undefined);
    if (over()) return no("cancelled");
    if (logins === undefined) return fillWith(await wallet.open([SAVED]), over);
    const { signIns, logins: list } = await openTogether(wallet, SAVED, over);
    const done = await fillWith(signIns, over).catch(() => no("failed"));
    // Only with the sign-ins: there is one lock for both.
    if (!done.ok || over()) {
      if (list.ok) for (const secret of list.secrets) secret.fill(0);
      return done.ok ? no("cancelled") : done;
    }
    const opened = await logins.unlock(list);
    if (over()) return no("cancelled");
    if (opened.ok) unlisted = opened.unlisted;
    else trouble = opened.why;
    tell();
    return done;
  }
  async function fillWith(answer: WalletAnswer<{ readonly secrets: readonly Buffer[] }>, over: () => boolean): Promise<WalletAnswer> {
    const secret = answer.ok ? answer.secrets[0] : undefined;
    if (!answer.ok && answer.why !== "missing") return over() ? no("cancelled") : answer;
    return inTurn(async () => {
      try {
        if (over()) return no("cancelled");
        const kept: Kept = secret === undefined ? { version: VERSION, cookies: [], sites: [] } : JSON.parse(secret.toString("utf8"));
        if (kept.version !== VERSION) return no("failed");
        // Whatever is left there from before must not be taken over.
        await empty();
        // The lock that came meanwhile waits for its turn, and empties the store. Nothing more goes in.
        if (over()) return no("cancelled");
        filled = true;
        if (!listening) jars.kept.onChange(onCookie);
        listening = true;
        const marked = await jar.put([MARK]);
        if (over()) return no("cancelled");
        // One that Chromium no longer takes is dropped. The others still work.
        const taken = await jar.put(kept.cookies);
        if (over()) return no("cancelled");
        // The store itself doesn't work. Opened like this, the next save would replace the good file.
        if (marked === 0 || (kept.cookies.length > 0 && taken === 0)) {
          await empty();
          return no("failed");
        }
        written = changes;
        // One without `asks` was saved before there was such a thing.
        listed = handedOn(kept.sites.map((one) => ({ ...one, asks: (one as Partial<KeptSite>).asks ?? one.through })));
        filedSites = new Set(kept.cookies.map(ownerOf));
        filedList = new Set(kept.sites.map(entryOf));
        open = true;
        used();
        // Only now, because `storeFor` needs the list. None loads before the owner picks it. What finds no room waits for the next unlock.
        const back = parked;
        parked = [];
        parked = back.filter(({ address, ...led }) => typeof tabs.wait(address, led) !== "number");
        tell();
        return DONE;
      } catch {
        // The error may quote what was read.
        if (filled) await empty();
        return over() ? no("cancelled") : no("failed");
      } finally {
        secret?.fill(0);
      }
    });
  }

  function unlock(): Promise<WalletAnswer> {
    if (!on) return Promise.resolve(no("unavailable"));
    if (open) {
      used();
      return Promise.resolve(DONE);
    }
    if (unlocking !== undefined) return unlocking;
    const mine: Promise<WalletAnswer> = fill()
      .catch(() => no("failed"))
      .finally(() => {
        if (unlocking === mine) unlocking = undefined;
      });
    unlocking = mine;
    return mine;
  }

  async function look(): Promise<{ readonly ready: boolean; readonly saved: boolean }> {
    if (!on) return { ready: false, saved: false };
    let state = await wallet.state();
    if (!state.ready && state.why === "failed") state = await wallet.state();
    // A call that failed doesn't say that nothing is saved.
    if (!state.ready && state.why === "failed" && state.items.length === 0) return { ready: false, saved: hadSaved };
    hadSaved = state.items.includes(SAVED.item) || (logins !== undefined && hasLogins(state.items));
    return { ready: state.ready, saved: hadSaved };
  }

  /** Brings a tab forward. `tab`: which one, or why there is none. */
  function shown(tab: ReturnType<typeof tabs.wait>): boolean | "no-room" {
    if (typeof tab !== "number") return tab ?? false;
    tabs.act({ do: "pick", tab });
    return true;
  }
  async function mayAsk(address: string): Promise<boolean> {
    const site = siteAt(address);
    // Such a page is never in the store that the sign-ins come from.
    if (localPlace(address) !== undefined) return false;
    if (!on || never === undefined || site === undefined || listed.some((one) => one.site === site)) return false;
    return !(await never.has(site)) && (await look()).ready;
  }
  async function ask(tab: number, host: string, again: boolean): Promise<boolean> {
    const address = addressOf(tab) ?? "";
    const site = siteAt(address);
    if (!on || never === undefined || site === undefined || nameAt(address) !== host) return false;
    // Before the list is written, which can take a while.
    if (!again) tabs.forgetLogins(site);
    // A list that can't be read is given up when the owner says so, and only then.
    const done = again ? (never.known() === "unreadable" ? never.clear() : never.remove(site)) : never.add(site);
    return limited(done).catch(() => false);
  }
  const wantsLogin = ({ site, username }: Pick<SavedLogin, "site" | "username">): boolean => !(open && trouble !== undefined) && logins?.list().some((one) => one.site === site && one.username === username) !== true;
  async function remember(id: number, host: string, { stay, login: save }: { readonly stay: boolean; readonly login: boolean }): Promise<RememberAnswer> {
    const mine = round;
    const typed = tabs.takeLogin(id, host);
    if (typed !== undefined) holding.add(typed.password);
    let login: LoginAnswer | undefined;
    try {
      if (!save) typed?.password.fill(0);
      if (save) {
        if (logins === undefined || typed === undefined) login = no("missing");
        else {
          const opened = await unlock();
          // The other one would ask for the finger again.
          if (!opened.ok || round !== mine) return { login: { ok: false, why: "locked" }, ...(stay ? { stay: { kept: false, why: "locked" } as const } : {}) };
          used();
          // The sign-ins are open, and the logins aren't.
          login = trouble !== undefined ? { ok: false, why: trouble } : await logins.add({ address: typed.site, username: typed.username, password: typed.password });
          if (login.ok) hadSaved = true;
          tell();
        }
      }
    } finally {
      if (typed !== undefined) {
        typed.password.fill(0);
        holding.delete(typed.password);
      }
    }
    return { ...(login === undefined ? {} : { login }), ...(stay ? { stay: round === mine ? await keep(id, host) : ({ kept: false, why: "locked" } as const) } : {}) };
  }
  /** What the owner does with a saved login. It keeps the sign-ins open too. */
  async function withLogins<T>(work: (from: SavedLogins) => Promise<LoginAnswer<T>>): Promise<LoginAnswer<T>> {
    if (logins === undefined) return { ok: false, why: "unavailable" };
    used();
    const done = await work(logins);
    tell();
    return done;
  }

  async function fillLogin(id: number, login: string, site: string): ReturnType<SignedInSites["fillLogin"]> {
    if (!open || logins === undefined) return { ok: false, why: "locked" };
    used();
    if (logins.list().find((one) => one.id === login)?.site !== site) return { ok: false, why: "missing" };
    const into = await tabs.fillIn(id, site);
    if (into === undefined) return { ok: false, why: "moved" };
    // What the page said counts, also when a lock comes right after.
    let said = "nothing" as "filled" | "nothing" | "unsure";
    try {
      const done = await logins.use(login, site, async ({ username, password }, locked) => {
        if (!locked.aborted) said = await into.fill(username, password);
        return said;
      }, into.over);
      if (said === "filled") return { ok: true };
      if (said === "unsure") return { ok: false, why: "unsure" };
      if (!done.ok) return done.why === "cancelled" && into.over.aborted && open ? { ok: false, why: "moved" } : done;
      return { ok: false, why: "moved" };
    } finally {
      into.end();
    }
  }

  let readsNever = false;
  /** Waits for nothing: the key store may be asking the owner, and the window needs the rest of the answer. */
  function neverHere(): readonly string[] | "unreadable" {
    const hosts = on && never !== undefined ? tabs.tabs("own").flatMap(({ address }) => {
      const [name, site] = [nameAt(address), siteAt(address)];
      return name === undefined || site === undefined ? [] : [{ name, site }];
    }) : [];
    if (never === undefined || hosts.length === 0) return [];
    const list = never.known();
    if (list === undefined) {
      if (!readsNever) void never.read().then(tell, () => undefined).finally(() => (readsNever = false));
      readsNever = true;
      return [];
    }
    return list === "unreadable" ? list : [...new Set(hosts.filter(({ site }) => list.has(site)).map(({ name }) => name))];
  }

  /** Where these sites may have stored something. `all` is false when Studio doesn't know every place. */
  function originsOf(store: TabStore, names: ReadonlySet<string>, cookies: readonly JarCookie[]): { readonly origins: readonly string[]; readonly all: boolean } {
    const asked = tabs.origins(store);
    const hosts = cookies.filter((cookie) => names.has(ownerOf(cookie))).map(hostOf);
    const origins = new Set([...(asked ?? []).filter((origin) => names.has(siteAt(origin) ?? "")), ...hosts.flatMap((host) => [`https://${host}`, `http://${host}`])]);
    return { origins: [...origins], all: asked !== undefined };
  }
  /** For one step that asks the stores many times. */
  async function held<T>(work: () => Promise<T>): Promise<T> {
    const letGo = [jars.own.hold(), jars.kept.hold()];
    try {
      return await work();
    } finally {
      for (const go of letGo) go();
    }
  }
  /**
   * The sites that leave the ordinary store with this one. Those its sign-in went through stay: they may be in use in other tabs. So
   * after a lock, such a site can sign in to this one again without a finger.
   */
  const ordinaryOf = ({ site }: Pick<KeptSite, "site" | "through">): ReadonlySet<string> => new Set([site]);
  /** Clears these sites out of a store until two looks in a row find nothing of theirs. False if something may be left. */
  async function clearOut(store: TabStore, names: ReadonlySet<string>, goOn: () => boolean = () => true): Promise<boolean> {
    const from = store === "kept" ? jar : { all: () => limited(jars.own.all()), clear: (origins: readonly string[]) => limited(jars.own.clear(origins)) };
    let clean = false;
    for (let tries = 0; tries < CLEAR_TRIES && goOn(); tries += 1) {
      // Each time: a page that was just closed may have asked for something with its last breath.
      tabs.dropAnswers(store, (host) => names.has(siteOf(host)));
      const theirs = (await from.all()).filter((cookie) => names.has(ownerOf(cookie)));
      if (tries > 0 && theirs.length === 0) {
        if (clean) return originsOf(store, names, []).all;
        clean = true;
      } else {
        clean = false;
        await from.clear(originsOf(store, names, theirs).origins);
      }
      await wait(againMs);
    }
    return false;
  }

  const addressOf = (id: number): string | undefined => tabs.tabs("own").find((tab) => tab.id === id)?.address;
  function keep(id: number, host?: string): Promise<KeepAnswer> {
    if (!on) return Promise.resolve({ kept: false, why: "off" });
    // Of now: a lock that comes while this waits is the later word.
    const mine = round;
    // The error may quote a cookie.
    return oneByOne(() => held(() => keepIt(id, mine, host))).catch(() => ({ kept: false, why: "failed" }));
  }
  async function keepIt(id: number, mine: number, host: string | undefined): Promise<KeepAnswer> {
    const before = voided;
    const refused = (why: KeepRefusal): KeepAnswer => ({ kept: false, why });
    const site = siteAt(addressOf(id) ?? "");
    if (site === undefined) return refused(tabs.tabs("kept").some((tab) => tab.id === id) ? "already" : "failed");
    // The whole name: two that share an ending can be two people's.
    const still = (): boolean => siteAt(addressOf(id) ?? "") === site && (host === undefined || nameAt(addressOf(id) ?? "") === host);
    const gone = (): KeepRefusal => (addressOf(id) === undefined ? "failed" : "moved");
    if (!still()) return refused(gone());
    const { ready } = await look();
    if (round !== mine) return refused("locked");
    if (!ready) return refused("no-finger");
    if (!(await unlock()).ok || round !== mine) return refused("locked");
    if (listed.some((one) => one.site === site)) return refused("already");
    const visits = tabs.visits(id);
    if (!still()) return refused(gone());
    if (visits === undefined) return refused("failed");
    const been = [...visits].filter(([, visit]) => visit.before !== true).map(([host, turns]) => ({ site: siteOf(host), ...turns }));
    const since = Math.min(...been.filter((one) => one.site === site).map((one) => one.first));
    // One that another kept site has brought stays as that has it: this tab may be signed in there as somebody else.
    const others = namesOf(listed);
    const asks = [...new Set(been.filter((one) => one.site !== site && one.last > since).map((one) => one.site))];
    const through = asks.filter((name) => !others.has(name));
    const names = namesOf([{ site, through }]);
    const soon = Date.now() / 1_000 + SOON_S;
    const here = async (): Promise<readonly JarCookie[]> => (await limited(jars.own.all())).filter((cookie) => belongs(cookie, names) && (cookie.session || cookie.expires > soon));
    const lasts = (cookies: readonly JarCookie[]): boolean => cookies.some((cookie) => !cookie.session && ownerOf(cookie) === site);
    let cookies = await here();
    if (!lasts(cookies)) return refused("not-lasting");
    let also: readonly string[] = [];

    const why = await inTurn(async (): Promise<KeepRefusal | undefined> => {
      if (round !== mine) return "locked";
      const store = renewed;
      const old = (await jar.all()).filter((cookie) => names.has(ownerOf(cookie)));
      const take = async (given: readonly JarCookie[]): Promise<boolean> => {
        await jar.clear(originsOf("kept", names, [...old, ...cookies]).origins);
        await jar.put(given);
        const there = new Map((await jar.all()).map((cookie) => [sameCookie(cookie), cookie.value]));
        return given.every((cookie) => there.get(sameCookie(cookie)) === cookie.value);
      };
      /** Nothing half done may stay: neither a sign-in that isn't listed, nor a listed site's with other cookies. */
      const putBack = async (): Promise<void> => {
        // A new store has nothing of it, and what isn't listed goes with the lock that came.
        if (renewed !== store || (round !== mine && old.length === 0)) return;
        const now = Date.now() / 1_000;
        const back = await take(old.filter((cookie) => cookie.session || cookie.expires > now)).catch(() => false);
        if (!back && renewed === store) renew();
      };
      let why: KeepRefusal | undefined;
      try {
        for (let copies = 1; ; copies += 1) {
          if (!(await take(cookies))) why = "failed";
          if (round !== mine) why = "locked";
          if (why !== undefined) break;
          const now = await here();
          if (round !== mine) why = "locked";
          else if (!still()) why = gone();
          else if (!lasts(now)) why = "not-lasting";
          if (why !== undefined || copies === COPIES || values(now) === values(cookies)) break;
          cookies = now;
        }
      } catch {
        why = round === mine ? "failed" : "locked";
      }
      const address = addressOf(id);
      if (why !== undefined || address === undefined) {
        await putBack();
        return why ?? "failed";
      }
      // From here to the last tab nothing else can come in between.
      // Where another site led the tab isn't where the owner's own list goes.
      const led = tabs.tabs("own").some((tab) => tab.id === id && tab.brought === true);
      const one: KeptSite = { name: new URL(address).hostname.replace(/^www\./, ""), site, through, asks, since: new Date().toISOString(), address: led ? `${new URL(address).origin}/` : plain(address) };
      also = listed.filter((other) => other.asks.includes(site)).map(({ name }) => name);
      listed = [...listed.map((other) => ({ ...other, through: other.through.filter((name) => name !== site) })), one];
      changes += 1;
      used();
      // They load again in the kept store. Only those with the same whole name: under a shared ending another may be a stranger's.
      for (const tab of tabs.tabs("own")) if (nameAt(tab.address) === nameAt(address) && siteAt(tab.address) === site) tabs.move(tab.id, "kept");
      return undefined;
    });
    if (why !== undefined) return refused(why);
    // The owner's later word.
    void never?.remove(site);
    tell();
    // What the site has there is signed in as well. A tab that stayed can bring it back.
    const cleared = await clearOut("own", ordinaryOf({ site, through })).catch(() => false);
    const left = !cleared || tabs.tabs("own").some(({ address }) => siteAt(address) === site);
    return { kept: true, saved: await saveNow(site, mine, before), left, also };
  }

  /** A lock that comes meanwhile saves it itself. */
  async function saveNow(site: string, mine: number, before: number): Promise<boolean> {
    // Also when no cookie changed: the list did.
    if (round === mine) changes += 1;
    const upTo = changes;
    try {
      if (round === mine) {
        const read = await inTurn(lasting);
        if (round === mine) return (await write(read, upTo, before)) && voided === before && read.sites.has(site);
        read.secret?.fill(0);
      }
    } catch {
      if (round === mine) return false;
    }
    await locking;
    return voided === before && filed >= upTo && filedSites.has(site);
  }
  function saveAgain(name: string): Promise<"saved" | "not-saved" | "locked"> {
    const mine = round;
    return oneByOne(async () => {
      const site = listed.find((one) => one.name === name)?.site;
      if (!open || round !== mine || site === undefined) return "locked";
      used();
      return (await saveNow(site, mine, voided)) ? "saved" : "not-saved";
    });
  }

  function signOutOf(name: string): Promise<SignOutAnswer> {
    const mine = round;
    return oneByOne(() => held(() => signOutOfIt(name, mine))).catch(() => no("failed"));
  }
  function ordinaryTabs(one: KeptSite): readonly number[] {
    const names = ordinaryOf(one);
    return tabs.tabs("own").filter(({ address }) => names.has(siteAt(address) ?? "")).map(({ id }) => id);
  }
  /** Out of the ordinary store too, where the owner may have signed in beside the kept one. Its answer is what is then true. */
  async function outOfOrdinary(one: KeptSite): Promise<SignOutAnswer> {
    tabs.close(ordinaryTabs(one));
    return (await clearOut("own", ordinaryOf(one)).catch(() => false)) ? DONE : { ok: true, left: true };
  }
  async function signOutOfIt(name: string, mine: number): Promise<SignOutAnswer> {
    const one = listed.find((site) => site.name === name);
    if (!open || round !== mine || one === undefined) return no("missing");
    used();
    const names = namesOf([one]);
    const forgetParked = (): void => void (parked = parked.filter(({ address }) => !names.has(siteAt(address) ?? "")));
    listed = listed.filter((site) => site !== one);
    changes += 1;
    const upTo = changes;
    const before = voided;
    // The file first: if Studio ends in the middle, the site must not come back.
    const read = await inTurn(lasting).catch(() => undefined);
    const gone = read !== undefined && (await write(read, upTo, before));
    if (round !== mine) {
      // The lock has emptied everything, and saved without this site if it could.
      await locking;
      if (filed < upTo) return no("failed");
      forgetParked();
      return outOfOrdinary(one);
    }
    if (!gone) {
      listed = [...listed, one];
      // Something may have been saved without it.
      onCookie();
      return no("failed");
    }
    forgetParked();
    // Before the clearing, or a page would write its data back. Also those that have the site on their way back.
    tabs.close([
      ...ordinaryTabs(one),
      ...tabs.tabs("kept").filter(({ id, address, headed }) => {
        const visits = tabs.visits(id);
        return visits === undefined || names.has(siteAt(address) ?? "") || headed?.some((host) => names.has(siteOf(host))) === true || [...visits.keys()].some((host) => names.has(siteOf(host)));
      }).map(({ id }) => id),
    ]);
    tell();
    const cleared = await inTurn(() => clearOut("kept", names, () => round === mine)).catch(() => false);
    // The way that always works: everything goes from the store, and the file has the others.
    if (!cleared && round === mine) await lock();
    else if (!cleared) await locking;
    else if (round === mine) {
      // Not before its sign-in is gone, or that would be saved again as the other one's.
      listed = handedOn(listed);
      onCookie();
    }
    return outOfOrdinary(one);
  }

  function signOutOfEverything(): Promise<WalletAnswer> {
    const done = signOutOfAll();
    // Who waits for what a lock saves waits for this as well.
    locking = done.then(
      () => undefined,
      () => undefined,
    );
    return done;
  }
  async function signOutOfAll(): Promise<WalletAnswer> {
    shut(true);
    // A login's question too: deleting the file would wait behind it.
    wallet.lock(true);
    tabs.end("own");
    voided += 1;
    // In its turn, so that it comes after a file that was already on its way. Not awaited there: the helper may take its time.
    let removed: Promise<WalletAnswer> | undefined;
    const cleared = await inTurn(async () => {
      const upTo = changes;
      // Again: one may have begun while this waited for its turn.
      wallet.lock(true);
      removed = wallet.remove(SAVED.item).then((answer) => {
        // Now the file has nothing.
        if (answer.ok) [filed, filedSites, filedList] = [Math.max(filed, upTo), new Set(), new Set()];
        return answer;
      });
      listed = [];
      const kept = limited(jars.kept.empty()).then(() => {
        tabs.emptied("kept");
        filled = false;
      });
      return Promise.allSettled([
        kept.catch((error: unknown) => {
          renew();
          throw error;
        }),
        limited(jars.own.empty()).then(() => tabs.emptied("own")),
        limited(publicBrowser.clearProfile()),
        // It tells where the owner has accounts.
        limited(never?.clear() ?? Promise.resolve(true)).then((done) => {
          if (!done) throw new Error("left");
        }),
      ]);
    });
    const gone = await removed;
    if (gone?.ok !== true) return gone ?? no("failed");
    return cleared.every((one) => one.status === "fulfilled") ? DONE : no("failed");
  }

  return {
    storeFor: (address, opener) => {
      const site = siteAt(address);
      if (!open || site === undefined || !listed.some((one) => one.site === site)) return "own";
      return opener === undefined || siteAt(opener) === site ? "kept" : "own";
    },
    mayFollow: (from, to, byLink) => {
      const [here, there] = [siteAt(from), siteAt(to)];
      if (!open || here === undefined || there === undefined) return false;
      // What a page chose stays on the one site. What the owner chose may also ask again where its sign-in went through, whoever has that
      // in the list. Never the other way round: from there it would lead to every site that asks there.
      return listed.some((one) => (one.site === here || one.through.includes(here)) && (one.site === there || (!byLink && one.asks.includes(there))));
    },
    keep,
    mayAsk,
    ask,
    mayRead: async (address) => logins !== undefined && siteFor(address) !== undefined && (await mayAsk(address)),
    wantsLogin,
    remember,
    logins: () => (open ? { list: logins?.list() ?? [], unlisted, ...(trouble === undefined ? {} : { trouble }) } : { list: [], unlisted: 0 }),
    changeLogin: (id, { username, password }) =>
      withLogins((from) => from.change(id, { ...(from.list().some((one) => one.id === id && one.username === username) ? {} : { username }), ...(password === undefined ? {} : { password }) })).finally(() => password?.fill(0)),
    removeLogin: (id) => withLogins((from) => from.remove(id)),
    removeLogins: () =>
      withLogins(async (from) => {
        // A list that is well is never given up as a whole, whoever says so.
        if (!open || trouble === undefined || !LOST.has(trouble)) return { ok: false, why: open ? "failed" : "locked" };
        const mine = round;
        const gone = await from.removeAll();
        if (!gone.ok) return gone;
        // Empty now, and open like the sign-ins beside it. Nothing is there to ask a finger for.
        const again = open && round === mine ? await from.unlock({ ok: false, why: "missing" }) : undefined;
        if (round === mine) [trouble, unlisted] = [again?.ok === false ? again.why : undefined, 0];
        return gone;
      }),
    hasLogin: (address) => open && logins?.list().some(({ site }) => site === siteFor(address)) === true,
    fillLogin,
    openLogin: (id) => {
      const site = open ? logins?.list().find((one) => one.id === id)?.site : undefined;
      if (site === undefined) return false;
      used();
      const there = tabs.tabs("own").find(({ address }) => siteFor(address) === site)?.id ?? tabs.wait(`${site}/`);
      return shown(there);
    },
    neverHere,
    saveAgain,
    open: (name) => {
      const one = listed.find((site) => site.name === name);
      if (!open || one === undefined) return false;
      used();
      const id = tabs.tabs("kept").find(({ address }) => siteAt(address) === one.site)?.id ?? tabs.wait(one.address);
      return shown(id);
    },
    signOutOf,
    signOutOfEverything,
    look,
    unlock,
    lock,
    sites: () => {
      if (!open) return [];
      const kept = tabs.tabs("kept");
      return listed.map((one) => ({ name: one.name, since: one.since, saved: filedList.has(entryOf(one)) && filedSites.has(one.site), tabs: kept.filter(({ address }) => siteAt(address) === one.site).map(({ id }) => id) }));
    },
    waiting: () => parked.length,
    locked: () => !open,
    onChange: (listener) => void listeners.add(listener),
    lost,
    renew,
    used,
  };
}
