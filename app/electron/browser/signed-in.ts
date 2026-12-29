// The browser for sites the owner is signed in to, and its lock (D230, D247). It is a second `StudioBrowser`, apart from the one
// that reads public pages, and its store is only in memory. What has to last goes into one of the wallet's locked files.
//
// - Locked is the normal state. Then there is no page and the store is empty, so there is nothing here to open.
// - It locks five minutes after the last use, and when `lock` is called: `main.ts` does that when the screen locks, the
//   computer sleeps, another person's account comes to the front, or Studio quits.
// - Use is what Studio does with a page and what the owner does in one. A page that moves by itself is not use.
// - Only lasting cookies are kept, as in any browser that is closed. The rest, and what a site stores outside cookies, goes.
// - Whatever fills, reads or empties the store runs one after another (`inTurn`), and `round` tells a lock that came meanwhile.
// - Nothing here is logged: cookies are as good as passwords.
import type { Cookie, CookiesSetDetails } from "electron";
import type { WalletAnswer, WalletHelper, WalletRefusal } from "../wallet/helper";
import type { StudioBrowser } from "./browser";
import { failure } from "./types";
import type { BrowserResult } from "./types";

/** The locked file's name. It holds every kept cookie, so nobody sees from outside which sites there are. */
const SAVED = Object.freeze({ item: "signed-in" });
const IDLE_MS = 5 * 60_000;
/** How long a changed cookie may wait for the file: what a crash can lose. */
const SAVE_MS = 5_000;
/** For one turn at the store, which takes a moment. If Chromium's network process ends in the middle, the store never answers. */
const TURN_MS = 10_000;
/** The helper takes no more in one file. */
const MOST = 4 << 20;

interface Kept {
  readonly version: number;
  readonly cookies: readonly Cookie[];
}
const NOTHING: Kept = Object.freeze({ version: 1, cookies: [] });

export interface CookieStore {
  get(filter: Record<string, never>): Promise<Cookie[]>;
  set(cookie: CookiesSetDetails): Promise<void>;
  /** Tells of every cookie that is added, changed or gone. */
  onChange(listener: () => void): void;
}

export interface SignedInSites {
  /** The browser, behind the lock: while that is on, every call that opens or reads a page answers `stopped`. */
  readonly browser: Pick<StudioBrowser, "open" | "read" | "scroll" | "follow" | "show" | "hide" | "stop" | "state" | "onEvent">;
  /** Asks the owner, if anything is saved, and brings the sign-ins back. `refused` can't be helped by asking again. */
  unlock(): Promise<WalletAnswer>;
  /** The page is closed at once. Done when the store is empty and the sign-ins are in their file. */
  lock(): Promise<void>;
  /**
   * Signs out of every site in both of Studio's browsers and deletes what was saved. Works while locked and asks nobody: it only
   * deletes. It doesn't touch saved logins. A failure means that something may be left.
   */
  signOutOfEverything(): Promise<WalletAnswer>;
  /** Chromium lost the store (its network process ended). Locks without saving, so the file keeps what it had. */
  lost(): void;
  /** The owner is at the page. */
  used(): void;
  locked(): boolean;
}

export interface SignedInOptions {
  readonly browser: StudioBrowser;
  /** The one that reads public pages. The owner can sign in there too, while it is shown. */
  readonly publicBrowser: Pick<StudioBrowser, "clearProfile">;
  readonly cookies: () => CookieStore;
  readonly wallet: Pick<WalletHelper, "seal" | "open" | "lock" | "remove">;
  readonly idleMs?: number;
  readonly saveMs?: number;
}

const DONE = Object.freeze({ ok: true } as const);
const no = (why: WalletRefusal) => ({ ok: false, why }) as const;

/**
 * Whose cookie it is, near enough to group by: `shop.test` for `www.shop.test`, `shop.co.uk` for `www.shop.co.uk`. Chromium
 * has the exact list but doesn't offer it. It only decides what is left out of a file that would be too big.
 */
function siteOf({ domain = "" }: Cookie): string {
  const names = domain.replace(/^\./, "").split(".");
  return names.slice((names.at(-2)?.length ?? 9) <= 3 ? -3 : -2).join(".");
}

/** What goes into the file. One site can store more than fits, and must not cost the others: the largest sites go first. */
export function packed(cookies: readonly Cookie[], most = MOST): Buffer {
  const sites = new Map<string, { size: number; cookies: Cookie[] }>();
  for (const cookie of cookies) {
    const site = sites.get(siteOf(cookie)) ?? { size: 0, cookies: [] };
    site.size += Buffer.byteLength(JSON.stringify(cookie)) + 1;
    site.cookies.push(cookie);
    sites.set(siteOf(cookie), site);
  }
  const smallest = [...sites.values()].sort((a, b) => a.size - b.size);
  let room = most - Buffer.byteLength(JSON.stringify(NOTHING));
  const kept = smallest.filter((site) => (room -= site.size) >= 0).flatMap((site) => site.cookies);
  return Buffer.from(JSON.stringify({ ...NOTHING, cookies: kept } satisfies Kept));
}

/** A cookie without `hostOnly` goes to the site's other names as well, so that must come back as it was. */
function toSet({ name, value, domain = "", hostOnly, path = "/", secure = false, httpOnly = false, expirationDate, sameSite }: Cookie): CookiesSetDetails {
  const url = `${secure ? "https" : "http"}://${domain.replace(/^\./, "")}${path}`;
  return { url, name, value, path, secure, httpOnly, sameSite, ...(hostOnly === true ? {} : { domain }), ...(expirationDate === undefined ? {} : { expirationDate }) };
}

export function createSignedInSites({ browser, publicBrowser, cookies, wallet, idleMs = IDLE_MS, saveMs = SAVE_MS }: SignedInOptions): SignedInSites {
  let open = false;
  /** Something may be in the store. */
  let filled = false;
  /** How often the store has changed, and up to which change the file has it. */
  let changes = 0;
  let written = 0;
  let listening = false;
  /** Goes up with every lock. */
  let round = 0;
  /** Goes up when the store was lost, and when everything is signed out: what was read before that is not to be written. */
  let voided = 0;
  let writing = false;
  let unlocking: Promise<WalletAnswer> | undefined;
  let idle: NodeJS.Timeout | undefined;
  let saving: NodeJS.Timeout | undefined;
  let last: Promise<unknown> = Promise.resolve();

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

  /** What is to be kept, read out of the store. */
  async function lasting(): Promise<Buffer | undefined> {
    const kept = (await cookies().get({})).filter((cookie) => cookie.expirationDate !== undefined);
    return kept.length === 0 ? undefined : packed(kept);
  }
  /** Not awaited `inTurn`: a helper that hangs must not hold up the emptying. Its own calls run in the order they were made. */
  async function keep(secret: Buffer | undefined, upTo: number): Promise<void> {
    const kept = await (secret === undefined ? wallet.remove(SAVED.item) : wallet.seal(SAVED, secret));
    secret?.fill(0);
    if (kept.ok) written = Math.max(written, upTo);
  }
  function save(): void {
    saving = undefined;
    // One at a time, or a helper that hangs would have a queue, and signing out would wait behind it.
    if (writing) return void (saving = setTimeout(save, saveMs));
    const mine = round;
    void inTurn(async () => {
      const upTo = changes;
      if (round !== mine || written === upTo) return;
      const secret = await lasting();
      // After a lock that came meanwhile, the lock does the saving itself.
      if (round !== mine) return void secret?.fill(0);
      writing = true;
      void keep(secret, upTo).finally(() => (writing = false));
    }).catch(() => undefined);
  }
  function onChange(): void {
    if (!open) return;
    changes += 1;
    saving ??= setTimeout(save, saveMs);
  }

  function used(): void {
    if (!open) return;
    clearTimeout(idle);
    idle = setTimeout(() => void lock(), idleMs);
  }

  /** The part of a lock that can't wait. Answers whether it was open. */
  function shut(): boolean {
    const was = open;
    round += 1;
    open = false;
    unlocking = undefined;
    clearTimeout(idle);
    clearTimeout(saving);
    saving = undefined;
    wallet.lock();
    browser.stop();
    return was;
  }
  async function empty(): Promise<void> {
    await browser.clearProfile();
    filled = false;
  }

  async function lock(): Promise<void> {
    const save = shut() && written !== changes;
    const upTo = changes;
    const before = voided;
    const saved = await inTurn(async () => {
      let read: { readonly secret: Buffer | undefined } | undefined;
      try {
        if (save) read = { secret: await lasting() };
      } catch {
        // The last saved file stays. Emptying the store matters more.
      }
      if (filled) await empty().catch(() => undefined);
      if (read !== undefined && voided === before) return { done: keep(read.secret, upTo) };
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
        const kept = secret === undefined ? NOTHING : (JSON.parse(secret.toString("utf8")) as Kept);
        if (kept.version !== NOTHING.version) return no("failed");
        // Whatever is left there from before must not be taken over.
        await empty();
        filled = true;
        const store = cookies();
        if (!listening) store.onChange(onChange);
        listening = true;
        // One that Chromium no longer takes is dropped. The others still work.
        const set = await Promise.allSettled(kept.cookies.map((cookie) => store.set(toSet(cookie))));
        // The lock that came meanwhile waits for its turn, and empties the store.
        if (over()) return no("cancelled");
        // The store itself doesn't work. Opened like this, the next save would replace the good file.
        if (set.length > 0 && set.every((one) => one.status === "rejected")) return no("failed");
        written = changes;
        open = true;
        used();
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

  async function signOutOfEverything(): Promise<WalletAnswer> {
    shut();
    voided += 1;
    // In its turn, so that it comes after a file that was already on its way. Not awaited there: the helper may take its time.
    let removed: Promise<WalletAnswer> | undefined;
    const cleared = await inTurn(async () => {
      removed = wallet.remove(SAVED.item);
      return Promise.allSettled([empty(), publicBrowser.clearProfile()]);
    }).catch(() => undefined);
    const gone = await removed;
    if (gone?.ok !== true) return gone ?? no("failed");
    return cleared?.every((one) => one.status === "fulfilled") === true ? DONE : no("failed");
  }

  async function use<T>(work: () => Promise<BrowserResult<T>>): Promise<BrowserResult<T>> {
    if (!open) return failure("stopped");
    const mine = round;
    used();
    const result = await work();
    // A page may take a while, and it counts from when it was there.
    if (round !== mine) return failure("stopped");
    used();
    return result;
  }

  return {
    browser: {
      open: (address) => use(() => browser.open(address)),
      read: () => use(() => browser.read()),
      scroll: (step) => use(() => browser.scroll(step)),
      follow: (linkId) => use(() => browser.follow(linkId)),
      // Shown only to be watched so far: the menu's keys don't reach Studio from such a page on Windows and Linux (`window-mouse.ts`).
      // A screen where the owner signs in needs another way first.
      show: (window, bounds) => (open ? browser.show(window, bounds) : failure("stopped")),
      hide: () => browser.hide(),
      stop: () => browser.stop(),
      state: () => browser.state(),
      onEvent: (listener) => browser.onEvent(listener),
    },
    unlock,
    lock,
    signOutOfEverything,
    lost,
    used,
    locked: () => !open,
  };
}
