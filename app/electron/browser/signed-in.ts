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

/** As it was set, or it would not come back the same: a cookie without `hostOnly` goes to the site's other names as well. */
function toSet({ name, value, domain = "", hostOnly, path = "/", secure = false, httpOnly = false, expirationDate, sameSite }: Cookie): CookiesSetDetails {
  const url = `${secure ? "https" : "http"}://${domain.replace(/^\./, "")}${path}`;
  return { url, name, value, path, secure, httpOnly, sameSite, ...(hostOnly === true ? {} : { domain }), ...(expirationDate === undefined ? {} : { expirationDate }) };
}

export function createSignedInSites({ browser, publicBrowser, cookies, wallet, idleMs = IDLE_MS, saveMs = SAVE_MS }: SignedInOptions): SignedInSites {
  let open = false;
  /** Something may be in the store. */
  let filled = false;
  /** The store holds something that the file doesn't. */
  let changed = false;
  let listening = false;
  /** Goes up with every lock. */
  let round = 0;
  let unlocking: Promise<WalletAnswer> | undefined;
  let idle: NodeJS.Timeout | undefined;
  let saving: NodeJS.Timeout | undefined;
  let last: Promise<unknown> = Promise.resolve();

  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = last.then(work);
    last = done.catch(() => undefined);
    return done;
  }

  /** What is to be kept, read out of the store. */
  async function lasting(): Promise<Buffer | undefined> {
    const kept = (await cookies().get({})).filter((cookie) => cookie.expirationDate !== undefined);
    return kept.length === 0 ? undefined : Buffer.from(JSON.stringify({ ...NOTHING, cookies: kept } satisfies Kept));
  }
  async function keep(secret: Buffer | undefined): Promise<void> {
    const kept = await (secret === undefined ? wallet.remove(SAVED.item) : wallet.seal(SAVED, secret));
    secret?.fill(0);
    if (!kept.ok) changed = true;
  }
  function save(): void {
    saving = undefined;
    const mine = round;
    void inTurn(async () => {
      if (round !== mine || !changed) return;
      changed = false;
      const secret = await lasting();
      if (round === mine) return keep(secret);
      // A lock came meanwhile. It does the saving itself.
      secret?.fill(0);
      changed = true;
    }).catch(() => (changed = true));
  }
  function onChange(): void {
    if (!open) return;
    changed = true;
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

  function lock(): Promise<void> {
    const was = shut();
    return inTurn(async () => {
      let secret: Buffer | undefined;
      const save = was && changed;
      let read = false;
      try {
        if (save) {
          secret = await lasting();
          read = true;
        }
      } catch {
        // The last saved file stays. Emptying the store matters more.
      }
      if (filled) await empty().catch(() => undefined);
      changed = false;
      if (read) await keep(secret);
    });
  }

  async function fill(): Promise<WalletAnswer> {
    const mine = round;
    const over = (): boolean => round !== mine;
    // A lock before this one may still be writing the file.
    await inTurn(async () => undefined);
    if (over()) return no("cancelled");
    const answer = await wallet.open([SAVED]);
    const secret = answer.ok ? answer.secrets[0] : undefined;
    if (!answer.ok && answer.why !== "missing") return over() ? no("cancelled") : answer;
    return inTurn(async () => {
      try {
        if (over()) return no("cancelled");
        const kept = secret === undefined ? NOTHING : (JSON.parse(secret.toString("utf8")) as Kept);
        if (kept.version !== NOTHING.version) return no("failed");
        // What an emptying that failed has left must not be taken over.
        if (filled) await empty();
        filled = true;
        const store = cookies();
        if (!listening) store.onChange(onChange);
        listening = true;
        // One that Chromium no longer takes is dropped. The others still work.
        await Promise.allSettled(kept.cookies.map((cookie) => store.set(toSet(cookie))));
        // The lock that came meanwhile waits for its turn, and empties the store.
        if (over()) return no("cancelled");
        changed = false;
        open = true;
        used();
        return DONE;
      } catch {
        // The error may quote what was read.
        return no("failed");
      } finally {
        secret?.fill(0);
      }
    });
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
    return inTurn(async () => {
      changed = false;
      const cleared = await Promise.allSettled([empty(), publicBrowser.clearProfile()]);
      const removed = await wallet.remove(SAVED.item);
      if (!removed.ok) return removed;
      return cleared.every((one) => one.status === "fulfilled") ? DONE : no("failed");
    });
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
      show: (window, bounds) => (open ? browser.show(window, bounds) : failure("stopped")),
      hide: () => browser.hide(),
      stop: () => browser.stop(),
      state: () => browser.state(),
      onEvent: (listener) => browser.onEvent(listener),
    },
    unlock,
    lock,
    signOutOfEverything,
    used,
    locked: () => !open,
  };
}
