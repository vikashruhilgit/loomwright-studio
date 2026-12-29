// The sites the owner stays signed in to, and their lock (D252, D263). They live in the owner's kept tabs (`owner-browser.ts`), whose
// store is only in memory. What has to last goes into one of the wallet's locked files.
//
// - Locked is the normal state. Then there is no kept tab and the store is empty, so there is nothing here to open.
// - A site comes in only by the owner's word (`keep`): its sign-in moves from the ordinary store into the kept one.
// - It locks five minutes after the last use, and when `lock` is called: `main.ts` does that when the screen locks, the
//   computer sleeps, another person's account comes to the front, or Studio quits.
// - Use is the owner's mouse and keys in a kept tab, and a page in sight that the owner hears. A page that moves by itself is not use.
// - Saved are the lasting cookies of the listed sites. The rest, and what a site stores outside cookies, goes with the lock.
// - Whatever fills, reads or empties the store runs one after another (`inTurn`), and `round` tells a lock that came meanwhile.
// - Nothing here is logged or told to the kernel: no cookie, no site, not even how many there are.
import type { WalletAnswer, WalletHelper, WalletRefusal } from "../wallet/helper";
import type { StudioBrowser } from "./browser";
import { hostOf, sameCookie } from "./cookie-jar";
import type { CookieJar, JarCookie } from "./cookie-jar";
import type { OwnerBrowser, TabStore } from "./owner-browser";

/** The locked file's name. It holds every kept cookie, so nobody sees from outside which sites there are. */
const SAVED = Object.freeze({ item: "signed-in" });
const VERSION = 2;
const IDLE_MS = 5 * 60_000;
/** A page can play what nobody notices, so hearing it counts only this long after the owner's last touch. */
const HEARD_MS = 3 * 60 * 60_000;
/** How long a changed cookie may wait for the file: what a crash can lose. */
const SAVE_MS = 5_000;
/** For one turn at the store, which takes a moment. If Chromium's network process ends in the middle, the store never answers. */
const TURN_MS = 10_000;
/** The helper takes no more in one file. */
const MOST = 4 << 20;
/** A cookie that ends within this isn't moved: it would be missing a moment later. */
const SOON_S = 10;

/** A site the owner stays signed in to. `since` is when that began. */
export interface SignedInSite {
  readonly name: string;
  readonly since: string;
}
/** `site`: whose cookies are its own. `through`: other sites the tab went to on the way. Both as `siteOf` names them. */
interface KeptSite extends SignedInSite {
  readonly site: string;
  readonly through: readonly string[];
  /** Where it opens, without what follows `?` or `#`. */
  readonly address: string;
}
interface Kept {
  readonly version: number;
  readonly cookies: readonly JarCookie[];
  readonly sites: readonly KeptSite[];
}

/**
 * - `not-saved`: the tab is kept, but the sign-in isn't in the file, so it is gone with the next lock.
 * - `not-lasting`: the site ends its sign-in with its page. The tab stays ordinary, as it does for all that follow.
 * - `no-finger`: nothing can be locked away here now. `locked`: the saved ones weren't opened. `moved`: the tab went to another site.
 * - `off`: this Studio doesn't offer it.
 */
export type KeepAnswer = "saved" | "not-saved" | "not-lasting" | "no-finger" | "locked" | "moved" | "failed" | "off";

export interface SignedInSites {
  /** Which store an address opens in: for `OwnerBrowserOptions.storeFor`. */
  storeFor(address: string, opener?: string): TabStore;
  /** The owner says "I'm signed in" in this ordinary tab. Its site moves to the kept store with all its tabs, and is saved. */
  keep(tab: number): Promise<KeepAnswer>;
  /** Saves again after `not-saved`. */
  saveAgain(name: string): Promise<"saved" | "not-saved" | "locked">;
  /** Shows a listed site: its tab if it has one, else a new one. */
  open(name: string): void;
  /** Signs out of one site. The others and their tabs stay as they are. */
  signOutOf(name: string): Promise<WalletAnswer>;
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
  /** The owner is at a kept tab. */
  used(): void;
}

export interface SignedInOptions {
  readonly tabs: Pick<OwnerBrowser, "act" | "tabs" | "visits" | "origins" | "emptied" | "end" | "move" | "wait" | "close" | "heard">;
  readonly jars: Readonly<Record<TabStore, CookieJar>>;
  /** The one that reads public pages for Wright. */
  readonly publicBrowser: Pick<StudioBrowser, "clearProfile">;
  readonly wallet: Pick<WalletHelper, "state" | "seal" | "open" | "lock" | "remove">;
  /** Whether this Studio offers it at all. Off, nothing is ever opened, kept or saved. */
  readonly on: boolean;
  readonly idleMs?: number;
  readonly saveMs?: number;
}

const DONE = Object.freeze({ ok: true } as const);
const no = (why: WalletRefusal) => ({ ok: false, why }) as const;

/** Names under which others register theirs, where a country has them: `co.uk`, `com.au`. */
const SHARED = /^(ac|co|com|edu|go|gob|gov|gouv|govt|ltd|me|mil|ne|net|nhs|nom|or|org|plc|sch)$/;
/**
 * Whose host it is, near enough to group by: `shop.test` for `www.shop.test`, `shop.co.uk` for `www.shop.co.uk`. Chromium has the exact
 * list but doesn't offer it. Where this is too coarse (`a.github.io` and `b.github.io`), two sites count as one, so signing out of one
 * signs out of both.
 */
export function siteOf(host: string): string {
  const names = host.replace(/^\./, "").split(".");
  // A number has no names in it.
  if (host.includes(":") || /^\d+$/.test(names.at(-1) ?? "")) return host;
  return names.slice(names.at(-1)?.length === 2 && SHARED.test(names.at(-2) ?? "") ? -3 : -2).join(".");
}
const ownerOf = (cookie: JarCookie): string => siteOf(hostOf(cookie));
/** Undefined for anything that isn't a web address. */
function siteAt(address: string): string | undefined {
  const url = URL.parse(address);
  return url !== null && /^https?:$/.test(url.protocol) ? siteOf(url.hostname) : undefined;
}
const plain = (address: string): string => {
  const url = new URL(address);
  return `${url.origin}${url.pathname}`;
};
const namesOf = (sites: readonly Pick<KeptSite, "site" | "through">[]): ReadonlySet<string> => new Set(sites.flatMap(({ site, through }) => [site, ...through]));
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

export function createSignedInSites({ tabs, jars, publicBrowser, wallet, on, idleMs = IDLE_MS, saveMs = SAVE_MS }: SignedInOptions): SignedInSites {
  const jar = jars.kept;
  let open = false;
  /** Something may be in the store. */
  let filled = false;
  /** How often the store or the list has changed, and up to which change the file has it. */
  let changes = 0;
  let written = 0;
  let listening = false;
  /** Goes up with every lock. */
  let round = 0;
  /** Goes up when the store was lost, and when everything is signed out: what was read before that is not to be written. */
  let voided = 0;
  let writing = false;
  let keeping = false;
  let unlocking: Promise<WalletAnswer> | undefined;
  let touched = 0;
  let idle: NodeJS.Timeout | undefined;
  let saving: NodeJS.Timeout | undefined;
  let last: Promise<unknown> = Promise.resolve();
  let listed: readonly KeptSite[] = [];
  /** Where the tabs were that a lock closed. */
  let parked: readonly string[] = [];
  const listeners = new Set<() => void>();
  const tell = (): void => {
    for (const listener of listeners) listener();
  };

  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = last.then(
      () =>
        new Promise<T>((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new Error("no answer"));
            if (open || unlocking !== undefined) void lock();
          }, TURN_MS);
          work()
            .then(resolve, reject)
            .finally(() => clearTimeout(timer));
        }),
    );
    last = done.catch(() => undefined);
    return done;
  }

  /** What is to be kept, read out of the store. `sites` are those with anything in it. */
  async function lasting(): Promise<{ readonly secret: Buffer | undefined; readonly sites: ReadonlySet<string> }> {
    const all = await jar.all();
    const names = namesOf(listed);
    const kept = all.filter((cookie) => !cookie.session && belongs(cookie, names));
    return kept.length === 0 ? { secret: undefined, sites: new Set() } : packed(kept, listed);
  }
  /** Not awaited `inTurn`: a helper that hangs must not hold up the emptying. Its own calls run in the order they were made. */
  async function write(secret: Buffer | undefined, upTo: number): Promise<boolean> {
    const kept = await (secret === undefined ? wallet.remove(SAVED.item) : wallet.seal(SAVED, secret));
    secret?.fill(0);
    if (kept.ok) written = Math.max(written, upTo);
    return kept.ok;
  }
  function save(): void {
    saving = undefined;
    // One at a time, or a helper that hangs would have a queue, and signing out would wait behind it.
    if (writing) return void (saving = setTimeout(save, saveMs));
    const mine = round;
    void inTurn(async () => {
      const upTo = changes;
      if (round !== mine || written === upTo) return;
      const { secret } = await lasting();
      // After a lock that came meanwhile, the lock does the saving itself.
      if (round !== mine) return void secret?.fill(0);
      writing = true;
      void write(secret, upTo).finally(() => (writing = false));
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
    if (was) parked = tabs.tabs("kept").map(({ address }) => address).filter((address) => siteAt(address) !== undefined).map(plain);
    if (forget) parked = [];
    unlocking = undefined;
    clearTimeout(idle);
    clearTimeout(saving);
    saving = undefined;
    wallet.lock();
    tabs.end("kept");
    tell();
    return was;
  }
  async function empty(): Promise<void> {
    await jar.empty();
    tabs.emptied("kept");
    filled = false;
  }

  async function lock(forget = false): Promise<void> {
    const save = shut(forget) && written !== changes;
    const upTo = changes;
    const before = voided;
    const saved = await inTurn(async () => {
      let read: { readonly secret: Buffer | undefined } | undefined;
      try {
        if (save) read = await lasting();
      } catch {
        // The last saved file stays. Emptying the store matters more.
      }
      if (filled) await empty().catch(() => undefined);
      listed = [];
      if (read !== undefined && voided === before) return { done: write(read.secret, upTo) };
      read?.secret?.fill(0);
      return { done: undefined };
    }).catch(() => undefined);
    await saved?.done;
  }

  function lost(): void {
    voided += 1;
    written = changes;
    void lock();
  }

  async function fill(): Promise<WalletAnswer> {
    const mine = round;
    const over = (): boolean => round !== mine;
    // A lock before this one may not have given the helper its file yet.
    await inTurn(async () => undefined).catch(() => undefined);
    if (over()) return no("cancelled");
    const answer = await wallet.open([SAVED]);
    const secret = answer.ok ? answer.secrets[0] : undefined;
    if (!answer.ok && answer.why !== "missing") return over() ? no("cancelled") : answer;
    return inTurn(async () => {
      try {
        if (over()) return no("cancelled");
        const kept: Kept = secret === undefined ? { version: VERSION, cookies: [], sites: [] } : JSON.parse(secret.toString("utf8"));
        if (kept.version !== VERSION) return no("failed");
        // Whatever is left there from before must not be taken over.
        await empty();
        filled = true;
        if (!listening) jar.onChange(onCookie);
        listening = true;
        // One that Chromium no longer takes is dropped. The others still work.
        const taken = await jar.put(kept.cookies);
        // The lock that came meanwhile waits for its turn, and empties the store.
        if (over()) return no("cancelled");
        // The store itself doesn't work. Opened like this, the next save would replace the good file.
        if (kept.cookies.length > 0 && taken === 0) return no("failed");
        written = changes;
        listed = kept.sites;
        open = true;
        used();
        // Only now, because `storeFor` needs the list. None loads before the owner picks it.
        const back = parked;
        parked = [];
        for (const address of back) tabs.wait(address);
        tell();
        return DONE;
      } catch {
        // The error may quote what was read.
        return no("failed");
      } finally {
        secret?.fill(0);
      }
    }).catch(() => no("failed"));
  }

  function unlock(): Promise<WalletAnswer> {
    if (!on) return Promise.resolve(no("unavailable"));
    if (open) {
      used();
      return Promise.resolve(DONE);
    }
    if (unlocking !== undefined) return unlocking;
    const mine: Promise<WalletAnswer> = fill().finally(() => {
      if (unlocking === mine) unlocking = undefined;
    });
    unlocking = mine;
    return mine;
  }

  async function look(): Promise<{ readonly ready: boolean; readonly saved: boolean }> {
    if (!on) return { ready: false, saved: false };
    const { ready, items } = await wallet.state();
    return { ready, saved: items.includes(SAVED.item) };
  }

  /** Where these sites may have stored something. Undefined when Studio doesn't know all of it. */
  function originsOf(store: TabStore, names: ReadonlySet<string>, cookies: readonly JarCookie[]): { readonly origins: readonly string[]; readonly all: boolean } {
    const asked = tabs.origins(store);
    const hosts = cookies.filter((cookie) => names.has(ownerOf(cookie))).map(hostOf);
    const origins = new Set([...(asked ?? []).filter((origin) => names.has(siteAt(origin) ?? "")), ...hosts.flatMap((host) => [`https://${host}`, `http://${host}`])]);
    return { origins: [...origins], all: asked !== undefined };
  }

  async function keep(id: number): Promise<KeepAnswer> {
    if (!on) return "off";
    if (keeping) return "failed";
    keeping = true;
    try {
      return await keepIt(id);
    } catch {
      // The error may quote a cookie.
      return "failed";
    } finally {
      keeping = false;
    }
  }
  async function keepIt(id: number): Promise<KeepAnswer> {
    const site = siteAt(addressOf(id) ?? "");
    if (site === undefined) return "failed";
    const still = (): boolean => siteAt(addressOf(id) ?? "") === site;
    if (!(await look()).ready) return "no-finger";
    if (!(await unlock()).ok) return "locked";
    const mine = round;
    const visits = tabs.visits(id);
    if (!still()) return "moved";
    if (visits === undefined) return "failed";
    const been = [...visits].map(([host, turns]) => ({ site: siteOf(host), ...turns }));
    const since = Math.min(...been.filter((one) => one.site === site).map((one) => one.first));
    const through = [...new Set(been.filter((one) => one.site !== site && one.last > since).map((one) => one.site))];
    const names = namesOf([{ site, through }]);
    const soon = Date.now() / 1_000 + SOON_S;
    const all = await jars.own.all();
    const cookies = all.filter((cookie) => belongs(cookie, names) && (cookie.session || cookie.expires > soon));
    if (!cookies.some((cookie) => !cookie.session && ownerOf(cookie) === site)) return "not-lasting";
    const arrived = await inTurn(async () => {
      if (round !== mine) return false;
      await jar.put(cookies);
      const there = new Map((await jar.all()).map((cookie) => [sameCookie(cookie), cookie.value]));
      if (cookies.every((cookie) => there.get(sameCookie(cookie)) === cookie.value)) return true;
      // Never half a sign-in, unless the site was in the list before: then its own is still among it.
      const strangers = new Set([...names].filter((name) => !namesOf(listed).has(name)));
      await jar.clear(originsOf("kept", strangers, cookies).origins);
      return false;
    });
    if (round !== mine) return "locked";
    if (!arrived) return "failed";
    const address = addressOf(id);
    if (address === undefined || !still()) {
      await signOutOfUnlisted(names, cookies);
      return "moved";
    }
    const name = new URL(address).hostname.replace(/^www\./, "");
    const before = listed.find((one) => one.site === site);
    listed = [...listed.filter((one) => one !== before), { name, site, through: [...new Set([...(before?.through ?? []), ...through])], since: new Date().toISOString(), address: plain(address) }];
    used();
    // They load again in the kept store. After that no page of the site is left to write into the ordinary one.
    for (const tab of tabs.tabs("own")) if (siteAt(tab.address) === site) tabs.move(tab.id, "kept");
    tell();
    // What the site has there is signed in as well. Other sites it went through may be in use in other tabs, so theirs stays.
    await jars.own.clear(originsOf("own", new Set([site]), all).origins).catch(() => undefined);
    const saved = await saveAgain(name);
    return saved;
  }
  const addressOf = (id: number): string | undefined => tabs.tabs("own").find((tab) => tab.id === id)?.address;
  async function signOutOfUnlisted(names: ReadonlySet<string>, cookies: readonly JarCookie[]): Promise<void> {
    const strangers = new Set([...names].filter((name) => !namesOf(listed).has(name)));
    await inTurn(() => jar.clear(originsOf("kept", strangers, cookies).origins)).catch(() => lost());
  }

  async function saveAgain(name: string): Promise<"saved" | "not-saved" | "locked"> {
    const site = listed.find((one) => one.name === name)?.site;
    if (!open || site === undefined) return "locked";
    used();
    // Also when no cookie changed: the list did. If this fails, the lock tries once more.
    changes += 1;
    const mine = round;
    const upTo = changes;
    try {
      const read = await inTurn(lasting);
      // The lock has saved it, or tried.
      if (round !== mine) return read.secret?.fill(0), "locked";
      return (await write(read.secret, upTo)) && read.sites.has(site) ? "saved" : "not-saved";
    } catch {
      return open ? "not-saved" : "locked";
    }
  }

  async function signOutOf(name: string): Promise<WalletAnswer> {
    const one = listed.find((site) => site.name === name);
    if (!open || one === undefined) return no("missing");
    used();
    const before = listed;
    listed = listed.filter((site) => site !== one);
    const stay = namesOf(listed);
    const gone = new Set([...namesOf([one])].filter((site) => !stay.has(site)));
    changes += 1;
    const mine = round;
    const upTo = changes;
    const whole = voided;
    // The file first: if Studio ends in the middle, the site must not come back.
    const read = await inTurn(lasting).catch(() => undefined);
    // A store that was lost has nothing in it, and that is not what is left.
    if (read === undefined || voided !== whole || !(await write(read.secret, upTo))) {
      if (round === mine) listed = before;
      return no("failed");
    }
    // A lock that came meanwhile has emptied everything.
    if (round !== mine) return DONE;
    // Before the clearing, or a page would write its data back.
    tabs.close(tabs.tabs("kept").filter(({ address }) => gone.has(siteAt(address) ?? "")).map(({ id }) => id));
    tell();
    const cleared = await inTurn(async () => {
      if (round !== mine) return true;
      const old = (await jar.all()).filter((cookie) => gone.has(ownerOf(cookie)));
      const { origins, all } = originsOf("kept", gone, old);
      if (!all) return false;
      await jar.clear(origins);
      // A frame of the site in another tab may have been given new ones. Those are nobody's sign-in, and are never saved.
      const left = new Map((await jar.all()).map((cookie) => [sameCookie(cookie), cookie.value]));
      return !old.some((cookie) => left.get(sameCookie(cookie)) === cookie.value);
    }).catch(() => false);
    // The way that always works: everything goes from the store, and the file has the others.
    if (!cleared && round === mine) await lock();
    return DONE;
  }

  async function signOutOfEverything(): Promise<WalletAnswer> {
    shut(true);
    tabs.end("own");
    voided += 1;
    // In its turn, so that it comes after a file that was already on its way. Not awaited there: the helper may take its time.
    let removed: Promise<WalletAnswer> | undefined;
    const cleared = await inTurn(async () => {
      removed = wallet.remove(SAVED.item);
      listed = [];
      return Promise.allSettled([empty(), jars.own.empty().then(() => tabs.emptied("own")), publicBrowser.clearProfile()]);
    }).catch(() => undefined);
    const gone = await removed;
    if (gone?.ok !== true) return gone ?? no("failed");
    return cleared?.every((one) => one.status === "fulfilled") === true ? DONE : no("failed");
  }

  return {
    storeFor: (address, opener) => {
      const site = siteAt(address);
      if (!open || site === undefined || !listed.some((one) => one.site === site)) return "own";
      return opener === undefined || siteAt(opener) === site ? "kept" : "own";
    },
    keep,
    saveAgain,
    open: (name) => {
      const one = listed.find((site) => site.name === name);
      if (!open || one === undefined) return;
      used();
      const id = tabs.tabs("kept").find(({ address }) => siteAt(address) === one.site)?.id ?? tabs.wait(one.address);
      if (id !== undefined) tabs.act({ do: "pick", tab: id });
    },
    signOutOf,
    signOutOfEverything,
    look,
    unlock,
    lock,
    sites: () => (open ? listed.map(({ name, since }) => ({ name, since })) : []),
    waiting: () => parked.length,
    locked: () => !open,
    onChange: (listener) => void listeners.add(listener),
    lost,
    used,
  };
}
