// The owner's saved usernames and passwords (D316), in the wallet's locked files (`helper.ts`). The window sees the list and
// never a password (`browser/kept-tabs-link.ts`, D328).
//
// - Each login has a file of its own with a random name, bound to its exact site. One touch opens one, and the question names the site.
// - `logins` is one more locked file: which logins there are, with sites and usernames and without passwords. One touch opens it,
//   and it stays in memory until the lock. Without it a login's file can't be opened, because nobody knows its site.
// - The list decides. A new file is written before the list names it and an old one deleted after, so a login is always there whole,
//   as it was or as it is to be. The list also names the files that are `going`: those are deleted, also after a crash.
// - After a write that failed nobody knows whether it happened, so nothing is deleted until a later one has worked.
// - A password is only in a `Buffer` here, never in a text, an error or a log line, and is overwritten as soon as it isn't needed.
//   On its way to and from the helper it is a text for a moment, which JavaScript clears when it likes.
// - Signing out of everything (`browser/signed-in.ts`) doesn't touch any of it (D252).
import { randomBytes } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { isThisComputer } from "../browser/local-pages";
import type { WalletAnswer, WalletHelper, WalletRefusal } from "./helper";

export const LIST = Object.freeze({ item: "logins" });
const VERSION = 1;
const IDLE_MS = 5 * 60_000;
export const MOST_LOGINS = 1_000;
const MOST_USERNAME = 320;
const MOST_PASSWORD = 1_024;
/** The name of a login's file. It doesn't say what it is for. */
const NAME = /^[0-9a-f]{32}$/;
/** What the helper takes as a site. */
const SITE = /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;
const MOST_SITE = 260;
const NEWLINE = 0x0a;

export interface SavedLogin {
  /** Another one after each change. */
  readonly id: string;
  /** As `siteFor` names it. */
  readonly site: string;
  /** Empty where a site asks for none. */
  readonly username: string;
  readonly saved: string;
  readonly changed: string;
}
interface List {
  readonly logins: readonly SavedLogin[];
  /** Files that no login needs any more. */
  readonly going: readonly string[];
}

/**
 * - `locked`: the list isn't open, or a lock came. `other-site`: the login belongs to another site. `already`: there is one with this site and username.
 * - `list-gone`: there are logins but no list. `damaged`: something else is in the file than Studio wrote. `newer`: a newer Studio wrote it.
 *   None of the three is an empty list, and nothing is written over it.
 * - The rest are the helper's. `missing`: no such login, or its file is gone.
 */
export type LoginRefusal = WalletRefusal | "locked" | "bad-site" | "bad-login" | "other-site" | "already" | "full" | "list-gone" | "damaged" | "newer";
/** The locked list, already asked for by who opened it together with something else. */
export type OpenedList = WalletAnswer<{ readonly secrets: readonly Buffer[] }>;
export type LoginAnswer<T = object> = ({ readonly ok: true } & T) | { readonly ok: false; readonly why: LoginRefusal };

export interface SavedLogins {
  /** Whether the owner's finger can open anything here now, and whether any login is saved. Asks nobody. */
  look(): Promise<{ readonly ready: boolean; readonly saved: boolean }>;
  /** Asks the owner once, if anything is saved, and opens the list. `unlisted`: how many logins' files are there that the list doesn't know. Someone may have put an older list in its place. `given`: the list is open already, so nobody is asked. It is overwritten. */
  unlock(given?: OpenedList): Promise<LoginAnswer<{ readonly unlisted: number }>>;
  /** At once. The list and every opened password go from memory. What is being written is finished. */
  lock(): void;
  locked(): boolean;
  /** Without passwords. Empty while locked. */
  list(): readonly SavedLogin[];
  /** Needs the open list, and asks nobody. `password` is overwritten, whatever the answer. */
  add(login: { readonly address: string; readonly username: string; readonly password: Buffer }): Promise<LoginAnswer<{ readonly login: SavedLogin }>>;
  /** The site can't change. A new username alone asks the owner once, because the password has to be read. `password` is overwritten, whatever the answer. */
  change(id: string, to: { readonly username?: string; readonly password?: Buffer }): Promise<LoginAnswer<{ readonly login: SavedLogin; readonly left?: true }>>;
  /** Asks nobody. `left`: it is off the list, but its locked file couldn't be deleted yet. */
  remove(id: string): Promise<LoginAnswer<{ readonly left?: true }>>;
  /** Works while locked and asks nobody: the way out when nothing opens any more. After a failure some may be left. */
  removeAll(): Promise<LoginAnswer>;
  /**
   * Asks the owner once and gives this one login to `work`. The password is overwritten when `work` is done, and by a lock even before
   * that: `locked` says so, and the answer is then `cancelled`, whatever `work` did. `address` is where it is to be used, and must be on the login's exact site.
   * `until` takes the question back, and what comes after that isn't used.
   */
  use<T>(id: string, address: string, work: (login: { readonly username: string; readonly password: Buffer }, locked: AbortSignal) => T | Promise<T>, until?: AbortSignal): Promise<LoginAnswer<{ readonly value: T }>>;
}

export interface SavedLoginsOptions {
  /** The same one as the signed-in sites have, so that two questions never come at once. */
  readonly wallet: Pick<WalletHelper, "state" | "seal" | "open" | "remove">;
  /** Whether this Studio offers it at all. Off, nothing is ever opened, saved or deleted. */
  readonly on: boolean;
  /** Null: it doesn't lock by itself, because it locks with something else. */
  readonly idleMs?: number | null;
}

/** Whether any of the locked files is a login's, or their list. */
export const hasLogins = (items: readonly string[]): boolean => items.some((item) => item === LIST.item || NAME.test(item));

/** The list is there and will not open again, or its logins have none. Only then may the owner give up all of them at once. */
export const LOST: ReadonlySet<LoginRefusal> = new Set(["refused", "damaged", "list-gone"]);

const no = <W extends LoginRefusal>(why: W) => ({ ok: false, why }) as const;

/** The exact site of an address: `https`, the whole name and the port. `www.shop.test` and `shop.test` are two. Undefined where no login may be saved: at a port of this computer, one program can take the place of another. */
export function siteFor(address: string): string | undefined {
  const url = URL.parse(address);
  // `https://shop.test@other.test` reads like the wrong one of the two.
  if (url === null || url.protocol !== "https:" || url.username !== "" || url.password !== "" || isThisComputer(url.hostname)) return undefined;
  return url.origin.length <= MOST_SITE && SITE.test(url.origin) ? url.origin : undefined;
}

export const okUsername = (text: string): boolean => Buffer.byteLength(text) <= MOST_USERNAME && !/\p{Cc}/u.test(text);
export const okPassword = (bytes: Buffer): boolean => bytes.length > 0 && bytes.length <= MOST_PASSWORD && isUtf8(bytes) && !bytes.some((byte) => byte < 0x20 || byte === 0x7f);

/** Memory of its own: `Buffer.from` and `Buffer.concat` put small ones in a block that other parts of the app share. */
function joined(...parts: readonly (string | Buffer)[]): Buffer {
  const all = Buffer.alloc(parts.reduce((size, part) => size + Buffer.byteLength(part), 0));
  let at = 0;
  for (const part of parts) at += typeof part === "string" ? all.write(part, at) : part.copy(all, at);
  return all;
}

function readLogin(value: unknown): SavedLogin | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { id, site, username, saved, changed } = value as Readonly<Record<string, unknown>>;
  const time = (text: unknown): text is string => typeof text === "string" && !Number.isNaN(Date.parse(text));
  if (typeof id !== "string" || !NAME.test(id) || typeof site !== "string" || siteFor(site) !== site || typeof username !== "string" || !okUsername(username) || !time(saved) || !time(changed)) return undefined;
  return { id, site, username, saved, changed };
}
/** Whoever can write in the folder can lock a list of their own away, so nothing in it is taken as given. */
function readList(secret: Buffer): List | "damaged" | "newer" {
  try {
    const { version, logins, going } = JSON.parse(secret.toString("utf8")) as Readonly<Record<string, unknown>>;
    if (typeof version === "number" && version > VERSION) return "newer";
    if (version !== VERSION || !Array.isArray(logins) || !Array.isArray(going)) return "damaged";
    const read = logins.map(readLogin).filter((login) => login !== undefined);
    const ids = new Set(read.map(({ id }) => id));
    // One bad line makes all of it bad: without it, the next change would drop a login in silence.
    if (read.length !== logins.length || ids.size !== read.length || !going.every((id): id is string => typeof id === "string" && NAME.test(id) && !ids.has(id))) return "damaged";
    return { logins: read, going };
  } catch {
    // The reason may quote what was read.
    return "damaged";
  }
}
/** The password comes last and as it is, so that it never has to be a text. */
const loginFile = (site: string, username: string, password: Buffer): Buffer => joined(`${JSON.stringify({ version: VERSION, site, username })}\n`, password);
/** The password in it, in memory of its own. The file has to say the same as the list. */
function passwordIn(secret: Buffer, login: SavedLogin): Buffer | "damaged" | "newer" {
  try {
    const end = secret.indexOf(NEWLINE);
    const { version, site, username } = JSON.parse(secret.subarray(0, Math.max(end, 0)).toString("utf8")) as Readonly<Record<string, unknown>>;
    if (typeof version === "number" && version > VERSION) return "newer";
    const password = secret.subarray(end + 1);
    return version === VERSION && site === login.site && username === login.username && okPassword(password) ? joined(password) : "damaged";
  } catch {
    return "damaged";
  }
}

export function createSavedLogins({ wallet, on, idleMs = IDLE_MS }: SavedLoginsOptions): SavedLogins {
  /** The open list. Undefined while locked. */
  let current: List | undefined;
  let unlisted = 0;
  /** From one lock to the next. Its signal takes back this store's own questions, and tells whatever comes back late that a lock came. */
  let round = new AbortController();
  /** Questions of this store that are out. */
  let asking = 0;
  let unlocking: Promise<LoginAnswer<{ readonly unlisted: number }>> | undefined;
  let idle: NodeJS.Timeout | undefined;
  let last: Promise<unknown> = Promise.resolve();
  /** Every password that is in memory here: opened, or given to be saved. A lock overwrites them. */
  const opened = new Set<Buffer>();

  /** Whatever changes the files runs one after another. Nothing here fails with an error: it could quote what was read. */
  function inTurn<T>(work: () => Promise<LoginAnswer<T>>): Promise<LoginAnswer<T>> {
    const done = last.then(work).catch(() => no("failed"));
    last = done;
    return done;
  }
  function used(): void {
    if (current === undefined || idleMs === null) return;
    clearTimeout(idle);
    idle = setTimeout(() => (asking > 0 ? used() : lock()), idleMs);
  }
  function lock(): void {
    const over = round;
    round = new AbortController();
    current = undefined;
    unlisted = 0;
    unlocking = undefined;
    clearTimeout(idle);
    for (const password of opened) password.fill(0);
    opened.clear();
    // Last: whoever hears it must find everything locked.
    over.abort();
  }
  async function ask(item: { readonly item: string; readonly site?: string }, mine: AbortSignal): Promise<{ readonly ok: true; readonly secret: Buffer } | { readonly ok: false; readonly why: WalletRefusal }> {
    asking += 1;
    try {
      const answer: WalletAnswer<{ readonly secrets: readonly Buffer[] }> = await wallet.open([item], mine);
      if (!answer.ok) return answer;
      const secret = answer.secrets[0];
      return secret === undefined ? no("failed") : { ok: true, secret };
    } finally {
      asking -= 1;
    }
  }

  /** `mine`: the round it belongs to. A lock that came meanwhile doesn't stop it, but nothing goes back into memory then. */
  async function writeList(list: List, mine: AbortSignal): Promise<WalletAnswer> {
    const secret = joined(JSON.stringify({ version: VERSION, ...list }));
    const answer = await wallet.seal(LIST, secret).finally(() => secret.fill(0));
    if (answer.ok && !mine.aborted) current = list;
    return answer;
  }
  /** Only after the list on disk is known to name them as `going`. Answers with those that stayed. */
  async function clean(list: List, mine: AbortSignal): Promise<readonly string[]> {
    const stayed: string[] = [];
    for (const id of list.going) if (!(await wallet.remove(id)).ok) stayed.push(id);
    if (!mine.aborted && current !== undefined) current = { ...current, going: stayed };
    return stayed;
  }
  /** Writes a login under a new name, in place of `old` if there is one. */
  async function put(list: List, login: Omit<SavedLogin, "id">, password: Buffer, mine: AbortSignal, old?: string): Promise<LoginAnswer<{ readonly login: SavedLogin; readonly left?: true }>> {
    // Before anything is waited for: a lock overwrites `password`, and that must not be what is saved.
    const secret = loginFile(login.site, login.username, password);
    try {
      const id = randomBytes(16).toString("hex");
      // Named as `going` first: if Studio ends before the last step, the next unlock deletes it.
      const before: List = { ...list, going: [...list.going, id] };
      const begun = await writeList(before, mine);
      if (!begun.ok) return begun;
      const sealed = await wallet.seal({ item: id, site: login.site }, secret);
      if (!sealed.ok) {
        await clean(before, mine);
        return sealed;
      }
      const whole: SavedLogin = { id, ...login };
      const after: List = { logins: old === undefined ? [...list.logins, whole] : list.logins.map((one) => (one.id === old ? whole : one)), going: [...list.going, ...(old === undefined ? [] : [old])] };
      const written = await writeList(after, mine);
      if (!written.ok) return written;
      const stayed = await clean(after, mine);
      return { ok: true, login: whole, ...(old !== undefined && stayed.includes(old) ? { left: true as const } : {}) };
    } finally {
      secret.fill(0);
    }
  }

  /** The open list, for something the owner asked for in round `mine`. */
  const listOf = (mine: AbortSignal): List | undefined => (!mine.aborted ? current : undefined);

  async function openList(mine: AbortSignal, given?: OpenedList): Promise<LoginAnswer<{ readonly unlisted: number }>> {
    if (mine.aborted) return no("cancelled");
    if (current !== undefined) return { ok: true, unlisted };
    const secret = given?.ok === true ? given.secrets[0] : undefined;
    const answer = given === undefined ? await ask(LIST, mine) : !given.ok ? given : secret === undefined ? no("failed") : ({ ok: true, secret } as const);
    try {
      if (mine.aborted) return no("cancelled");
      if (!answer.ok && answer.why !== "missing") return answer;
      const read = answer.ok ? readList(answer.secret) : undefined;
      if (typeof read === "string") return no(read);
      const { items, ...state } = await wallet.state();
      if (mine.aborted) return no("cancelled");
      // Where the folder can't be read there seem to be no logins.
      if (!state.ready && (read === undefined || state.why === "failed")) return no(state.why);
      const files = items.filter((item) => NAME.test(item));
      if (read === undefined && files.length > 0) return no("list-gone");
      const list = read ?? { logins: [], going: [] };
      const known = new Set([...list.logins.map(({ id }) => id), ...list.going]);
      current = list;
      unlisted = files.filter((id) => !known.has(id)).length;
      used();
      const found = unlisted;
      await clean(list, mine);
      return !mine.aborted ? { ok: true, unlisted: found } : no("cancelled");
    } finally {
      if (answer.ok) answer.secret.fill(0);
    }
  }

  /** The password of one login, after the owner's finger. It is in `opened` until `letGo`. */
  async function read(login: SavedLogin, round: AbortSignal, until?: AbortSignal): Promise<LoginAnswer<{ readonly password: Buffer }>> {
    const mine = until === undefined ? round : AbortSignal.any([round, until]);
    const answer = await ask({ item: login.id, site: login.site }, mine);
    if (!answer.ok) return !mine.aborted ? answer : no("cancelled");
    try {
      if (mine.aborted) return no("cancelled");
      const password = passwordIn(answer.secret, login);
      if (typeof password === "string") return no(password);
      opened.add(password);
      used();
      return { ok: true, password };
    } finally {
      answer.secret.fill(0);
    }
  }
  function letGo(password: Buffer): void {
    password.fill(0);
    opened.delete(password);
  }

  return {
    async look() {
      if (!on) return { ready: false, saved: false };
      const { ready, items } = await wallet.state();
      return { ready, saved: hasLogins(items) };
    },
    unlock(given) {
      const wipe = (): void => void (given?.ok === true && given.secrets.forEach((secret) => secret.fill(0)));
      if (!on || unlocking !== undefined) wipe();
      if (!on) return Promise.resolve(no("unavailable"));
      if (current !== undefined) used();
      if (unlocking !== undefined) return unlocking;
      const mine = round.signal;
      const asked = inTurn(() => openList(mine, given)).finally(() => {
        wipe();
        if (unlocking === asked) unlocking = undefined;
      });
      unlocking = asked;
      return asked;
    },
    lock,
    locked: () => current === undefined,
    list: () => current?.logins ?? [],
    add({ address, username, password }) {
      const mine = round.signal;
      opened.add(password);
      used();
      return inTurn(async () => {
        const list = listOf(mine);
        if (list === undefined) return no("locked");
        const site = siteFor(address);
        if (site === undefined) return no("bad-site");
        if (!okUsername(username) || !okPassword(password)) return no("bad-login");
        if (list.logins.some((one) => one.site === site && one.username === username)) return no("already");
        if (list.logins.length >= MOST_LOGINS) return no("full");
        const now = new Date().toISOString();
        return put(list, { site, username, saved: now, changed: now }, password, mine);
      }).finally(() => letGo(password));
    },
    change(id, { username, password }) {
      const mine = round.signal;
      if (password !== undefined) opened.add(password);
      used();
      return inTurn(async () => {
        const list = listOf(mine);
        if (list === undefined) return no("locked");
        const login = list.logins.find((one) => one.id === id);
        if (login === undefined) return no("missing");
        const name = username ?? login.username;
        if ((username === undefined && password === undefined) || !okUsername(name) || (password !== undefined && !okPassword(password))) return no("bad-login");
        if (list.logins.some((one) => one !== login && one.site === login.site && one.username === name)) return no("already");
        const next = { site: login.site, username: name, saved: login.saved, changed: new Date().toISOString() };
        if (password !== undefined) return put(list, next, password, mine, id);
        const old = await read(login, mine);
        if (!old.ok) return old;
        try {
          return !mine.aborted ? await put(list, next, old.password, mine, id) : no("cancelled");
        } finally {
          letGo(old.password);
        }
      }).finally(() => password && letGo(password));
    },
    remove(id) {
      const mine = round.signal;
      used();
      return inTurn<{ readonly left?: true }>(async () => {
        const list = listOf(mine);
        if (list === undefined) return no("locked");
        if (!list.logins.some((one) => one.id === id)) return no("missing");
        const after: List = { logins: list.logins.filter((one) => one.id !== id), going: [...list.going, id] };
        const written = await writeList(after, mine);
        if (!written.ok) return written;
        return (await clean(after, mine)).includes(id) ? { ok: true, left: true } : { ok: true };
      });
    },
    removeAll() {
      if (!on) return Promise.resolve(no("unavailable"));
      // Also those that `state` doesn't name, because they were never whole.
      const known = current === undefined ? [] : [...current.logins.map(({ id }) => id), ...current.going];
      lock();
      return inTurn<object>(async () => {
        const { items, ...state } = await wallet.state();
        if (!state.ready && items.length === 0 && state.why === "failed") return no("failed");
        // The list last: until then nobody can take what is left for an empty one.
        let gone = true;
        for (const id of new Set([...known, ...items.filter((item) => NAME.test(item))])) gone = (await wallet.remove(id)).ok && gone;
        return gone && (await wallet.remove(LIST.item)).ok ? { ok: true } : no("failed");
      });
    },
    async use(id, address, work, until) {
      const mine = round.signal;
      const login = current?.logins.find((one) => one.id === id);
      if (current === undefined) return no("locked");
      if (login === undefined) return no("missing");
      if (siteFor(address) !== login.site) return no("other-site");
      used();
      let password: Buffer | undefined;
      try {
        const answer = await read(login, mine, until);
        if (!answer.ok) return answer;
        password = answer.password;
        if (mine.aborted || until?.aborted === true) return no("cancelled");
        const value = await work({ username: login.username, password }, mine);
        return mine.aborted ? no("cancelled") : { ok: true, value };
      } catch {
        // The error could quote it.
        return no(mine.aborted ? "cancelled" : "failed");
      } finally {
        if (password !== undefined) letGo(password);
      }
    },
  };
}
