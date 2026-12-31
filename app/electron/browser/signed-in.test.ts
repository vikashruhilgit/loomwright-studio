// The sites the owner stays signed in to and their lock (D252, D263), on stand-in tabs, stores and wallet, with made-up cookies. The real
// ones are in `e2e/signed-in.spec.ts`; the real wallet's own tests are `electron/wallet/helper.test.ts`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WalletAnswer, WalletHelper } from "../wallet/helper";
import { sameCookie } from "./cookie-jar";
import type { JarCookie } from "./cookie-jar";
import type { Led, TabStore, Visit } from "./owner-browser";
import { createSignedInSites, packed, siteOf } from "./signed-in";

const MINUTE = 60_000;
const cookie = (more: Partial<JarCookie> = {}): JarCookie => ({ name: "sign-in", value: "made-up", domain: "shop.test", path: "/", secure: true, httpOnly: true, sameSite: "Lax", session: false, expires: 4e9, ...more });
const SHOP = { name: "shop.test", site: "shop.test", through: ["login.test"], since: "2026-12-01T10:00:00.000Z", address: "https://shop.test/" };
const MAIL = { name: "mail.test", site: "mail.test", through: ["login.test"], since: "2026-12-02T10:00:00.000Z", address: "https://mail.test/in" };

const isMark = (c: JarCookie): boolean => c.domain === "studio.invalid";
/** A store as the jar shows it, and what was asked of it. A call that answers late does its work in the store it was made for. */
function jarOf(name: string, did: string[]) {
  let box: { held: JarCookie[] } = { held: [] };
  let tell = (): void => undefined;
  const at = (c: JarCookie): string => c.domain.replace(/^\./, "");
  /** What the next call of this kind waits for before it does its work. */
  const slow: Partial<Record<"all" | "put" | "clear" | "empty", Promise<unknown>>> = {};
  const turn = async (kind: keyof typeof slow): Promise<{ held: JarCookie[] }> => {
    const [mine, until] = [box, slow[kind]];
    delete slow[kind];
    if (until !== undefined) await until;
    return mine;
  };
  const jar = {
    all: vi.fn(async (): Promise<readonly JarCookie[]> => (await turn("all")).held),
    put: vi.fn(async (cookies: readonly JarCookie[]) => {
      const mine = await turn("put");
      const taken = cookies.filter((c) => c.name !== "bad");
      mine.held = [...mine.held.filter((c) => !taken.some((other) => sameCookie(other) === sameCookie(c))), ...taken];
      if (taken.length > 0) tell();
      return taken.length;
    }),
    clear: vi.fn(async (origins: readonly string[]) => {
      const mine = await turn("clear");
      did.push(`${name} clears`);
      const sites = origins.map((origin) => siteOf(new URL(origin).hostname));
      mine.held = mine.held.filter((c) => !sites.includes(siteOf(at(c))));
      tell();
    }),
    empty: vi.fn(async () => {
      const mine = await turn("empty");
      mine.held = [];
      did.push(`${name} empties`);
    }),
    hold: vi.fn(() => () => void did.push(`${name} lets go`)),
    onChange: (listener: () => void) => void (tell = listener),
  };
  return {
    jar, slow,
    held: () => box.held.filter((c) => !isMark(c)),
    site: (given: JarCookie[]): void => ((box.held = [...box.held.filter(isMark), ...given]), tell()),
    /** Chromium's network process ended: the store is there, and empty. */
    crash: (): void => void (box.held = []),
    renew: (): void => void (box = { held: [] }),
  };
}

function setUp(saved?: readonly JarCookie[], sitesSaved: readonly (typeof SHOP)[] = [SHOP], on = true) {
  const did: string[] = [];
  let file = saved === undefined ? undefined : JSON.stringify({ version: 2, cookies: saved, sites: sitesSaved });
  const wallet = {
    state: vi.fn(async (): ReturnType<WalletHelper["state"]> => ({ ready: true, items: file === undefined ? [] : ["signed-in"] })),
    open: vi.fn(async (): Promise<WalletAnswer<{ secrets: readonly Buffer[] }>> => (file === undefined ? { ok: false, why: "missing" } : { ok: true, secrets: [Buffer.from(file)] })),
    seal: vi.fn(async (_item: unknown, secret: Uint8Array): Promise<WalletAnswer> => {
      file = Buffer.from(secret).toString();
      did.push("seal");
      return { ok: true };
    }),
    remove: vi.fn(async (): Promise<WalletAnswer> => {
      file = undefined;
      did.push("remove");
      return { ok: true };
    }),
    lock: vi.fn(),
  };
  const sitesNever = new Set<string>();
  const never = {
    known: vi.fn((): ReadonlySet<string> | "unreadable" | undefined => sitesNever),
    read: vi.fn(async (): Promise<unknown> => undefined),
    has: vi.fn(async (site: string) => sitesNever.has(site)),
    add: vi.fn(async (site: string) => (sitesNever.add(site), true)),
    remove: vi.fn(async (site: string) => (sitesNever.delete(site), true)),
    clear: vi.fn(async () => (sitesNever.clear(), true)),
  };
  const kept = jarOf("kept", did);
  const own = jarOf("own", did);
  let list: { id: number; address: string; store: TabStore; waiting?: true; brought?: true; byLink?: true }[] = [];
  const been = new Map<number, ReadonlyMap<string, Visit> | undefined>();
  const origins: Record<TabStore, readonly string[] | undefined> = { own: [], kept: [] };
  let heard = false;
  const tabs = {
    act: vi.fn(),
    tabs: (store: TabStore) => list.filter((tab) => tab.store === store).map(({ id, address, brought, byLink }) => ({ id, address, ...(brought ? { brought } : {}), ...(byLink ? { byLink } : {}) })),
    visits: (id: number) => been.get(id),
    origins: (store: TabStore) => origins[store],
    emptied: vi.fn(),
    renew: vi.fn((store: TabStore) => {
      list = list.filter((tab) => tab.store !== store);
      kept.renew();
      did.push(`${store} is new`);
    }),
    end: vi.fn((store: TabStore) => {
      list = list.filter((tab) => tab.store !== store);
      did.push(`${store} ends`);
    }),
    move: vi.fn((id: number, into: TabStore) => {
      list = list.map((tab) => (tab.id === id ? { ...tab, store: into } : tab));
      did.push(`tab ${id} moves`);
    }),
    wait: vi.fn((address: string, _led?: Led) => list.length >= 30 ? "no-room" : (list.push({ id: list.length + 100, address, store: sites.storeFor(address), waiting: true }), list.length + 99)),
    close: vi.fn((ids: readonly number[]) => {
      list = list.filter((tab) => !ids.includes(tab.id));
      did.push(`tabs ${ids.join()} close`);
    }),
    heard: () => heard,
    dropAnswers: vi.fn(),
    takeLogin: vi.fn((_tab: number, _host: string): { site: string; username: string; password: Buffer } | undefined => undefined),
    forgetLogins: vi.fn(),
    fillIn: async () => undefined,
  };
  const publicBrowser = { clearProfile: vi.fn(async () => undefined) };
  const sites = createSignedInSites({ tabs, jars: { own: own.jar, kept: kept.jar }, publicBrowser, wallet, never, on, againMs: 0 });
  /** An ordinary tab that was on these hosts one after another. */
  const visit = (id: number, address: string, ...hosts: string[]): void => {
    list.push({ id, address, store: "own" });
    const turns = new Map<string, Visit>();
    hosts.forEach((host, turn) => turns.set(host, { first: turns.get(host)?.first ?? turn, last: turn }));
    been.set(id, turns);
  };
  return {
    sites, wallet, never, sitesNever, tabs, publicBrowser, did, visit, origins,
    jar: kept.jar, own: own.jar, slow: kept.slow, ownSlow: own.slow, crash: kept.crash,
    /** What another kept or ordinary tab was on. */
    beenOn: (id: number, ...hosts: string[]): void => void been.set(id, new Map(hosts.map((host, turn) => [host, { first: turn, last: turn }]))), site: kept.site, ownSite: own.site, store: kept.held, ownStore: own.held,
    list: () => list,
    go: (id: number, address: string): void => void (list = list.map((tab) => (tab.id === id ? { ...tab, address } : tab))),
    hear: (on: boolean): void => void (heard = on),
    file: () => (file === undefined ? undefined : (JSON.parse(file) as { cookies: JarCookie[] }).cookies),
    listed: () => (file === undefined ? undefined : (JSON.parse(file) as { sites: (typeof SHOP)[] }).sites),
  };
}
const kept = { kept: true, saved: true, left: false, also: [] } as const;
const refused = (why: string) => ({ kept: false, why });
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
/** A promise and its end. */
function later(): { until: Promise<void>; now: () => void } {
  let now = (): void => undefined;
  const until = new Promise<void>((done) => (now = done));
  return { until, now };
}
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("while it is locked", () => {
  it("opens nothing and starts nothing", async () => {
    const { sites, jar, tabs } = setUp([cookie()]);
    expect(sites.locked()).toBe(true);
    expect([sites.storeFor("https://shop.test/"), sites.sites()]).toEqual(["own", []]);
    sites.open("shop.test");
    await sites.lock();
    expect([tabs.act, tabs.wait, jar.empty, jar.all, jar.put].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
  });
  it.each(["refused", "cancelled", "unavailable", "failed", "locked_out"] as const)("stays so when the wallet says %s", async (why) => {
    const { sites, wallet, jar } = setUp([cookie()]);
    wallet.open.mockResolvedValue({ ok: false, why });
    expect(await sites.unlock()).toEqual({ ok: false, why });
    expect([sites.locked(), jar.put.mock.calls.length, wallet.remove.mock.calls.length]).toEqual([true, 0, 0]);
  });
  it("stays so when the file is of another version", async () => {
    const { sites, wallet } = setUp();
    wallet.open.mockResolvedValue({ ok: true, secrets: [Buffer.from('{"version":1,"cookies":[]}')] });
    expect(await sites.unlock()).toEqual({ ok: false, why: "failed" });
    expect(sites.locked()).toBe(true);
  });
});

describe("unlocking", () => {
  it("brings the cookies back as they were, asks once, and drops one that isn't taken", async () => {
    const tied = cookie({ sameSite: "None", partitionKey: { topLevelSite: "https://login.test", hasCrossSiteAncestor: true } });
    const saved = [cookie(), cookie({ name: "bad" }), tied, cookie({ domain: ".shop.test", secure: false, path: "/a" })];
    const { sites, wallet, store } = setUp(saved);
    expect(await Promise.all([sites.unlock(), sites.unlock()])).toEqual([{ ok: true }, { ok: true }]);
    expect(wallet.open).toHaveBeenCalledTimes(1);
    expect(store()).toEqual(saved.filter((c) => c.name !== "bad"));
    expect(sites.sites()).toEqual([{ name: "shop.test", since: SHOP.since, saved: true, tabs: [] }]);
  });
  it("overwrites what it was given", async () => {
    const { sites, wallet } = setUp();
    const secret = Buffer.from('{"version":2,"cookies":[],"sites":[]}');
    wallet.open.mockResolvedValue({ ok: true, secrets: [secret] });
    await sites.unlock();
    expect(secret.every((byte) => byte === 0)).toBe(true);
  });
  it("is undone by a lock that comes while the owner is asked, or while the cookies go in", async () => {
    const { sites, wallet, jar, store } = setUp([cookie()]);
    let touch = (_: WalletAnswer<{ secrets: Buffer[] }>): void => undefined;
    wallet.open.mockReturnValueOnce(new Promise((done) => (touch = done)));
    const first = sites.unlock();
    await settle();
    const locked = sites.lock();
    touch({ ok: true, secrets: [Buffer.from(JSON.stringify({ version: 2, cookies: [cookie()], sites: [SHOP] }))] });
    expect(await first).toEqual({ ok: false, why: "cancelled" });
    await locked;
    expect(jar.put).not.toHaveBeenCalled();

    let going = (): void => undefined;
    jar.put.mockImplementationOnce((c) => new Promise((done) => (going = () => (void c, done(1)))));
    const second = sites.unlock();
    await settle();
    const again = sites.lock();
    going();
    expect(await second).toEqual({ ok: false, why: "cancelled" });
    await again;
    expect([sites.locked(), store()]).toEqual([true, []]);
  });
});

describe("locking", () => {
  it("closes the tabs at once, then empties the store, then saves the lasting cookies of listed sites only", async () => {
    const { sites, did, site, file, store, wallet } = setUp([cookie({ value: "older" })]);
    await sites.unlock();
    site([cookie(), cookie({ name: "until-closed", session: true, expires: -1 }), cookie({ name: "stranger", domain: "advert.test" })]);
    did.length = 0;
    const done = sites.lock();
    expect([did, sites.locked(), wallet.lock.mock.calls.length]).toEqual([["kept ends"], true, 1]);
    await done;
    expect(did).toEqual(["kept ends", "kept empties", "seal"]);
    expect([store(), file()?.map((c) => c.name)]).toEqual([[], ["sign-in"]]);
  });
  it("empties the store even when the cookies can't be read, and keeps the older file", async () => {
    const { sites, did, site, jar, file, store } = setUp([cookie({ value: "older" })]);
    await sites.unlock();
    site([cookie()]);
    jar.all.mockRejectedValue(new Error("made-up"));
    did.length = 0;
    await sites.lock();
    expect([did, store(), file()?.[0]?.value]).toEqual([["kept ends", "kept empties"], [], "older"]);
  });
  it("gives up a store that would not be emptied, and goes on in a new one", async () => {
    const { sites, jar, store, site, tabs } = setUp();
    await sites.unlock();
    jar.empty.mockRejectedValueOnce(new Error("made-up"));
    site([cookie({ name: "left" })]);
    await sites.lock();
    expect([store(), tabs.renew.mock.calls]).toEqual([[], [["kept"]]]);
    jar.empty.mockRejectedValueOnce(new Error("made-up"));
    expect(await sites.unlock()).toEqual({ ok: true });
    expect(tabs.renew).toHaveBeenCalledTimes(2);
  });
  it("comes at once when the tabs' store no longer answers, and the next unlock goes on in a new one", async () => {
    const { sites, store, tabs } = setUp([cookie()]);
    await sites.unlock();
    sites.renew();
    expect([sites.locked(), store(), tabs.renew.mock.calls]).toEqual([true, [], [["kept"]]]);
    expect(await sites.unlock()).toEqual({ ok: true });
    expect([sites.locked(), store().length > 0]).toEqual([false, true]);
  });
  it("comes five minutes after the last use, and a page that changes by itself is no use", async () => {
    const { sites, site } = setUp();
    await sites.unlock();
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    sites.used();
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    sites.used();
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    site([cookie()]);
    expect(sites.locked()).toBe(false);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(sites.locked()).toBe(true);
    sites.used();
    expect(sites.locked()).toBe(true);
  });
  it("waits for a page that the owner hears, but not for longer than three hours", async () => {
    const { sites, hear } = setUp();
    await sites.unlock();
    hear(true);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(sites.locked()).toBe(false);
    hear(false);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(sites.locked()).toBe(true);
    await sites.unlock();
    hear(true);
    await vi.advanceTimersByTimeAsync(175 * MINUTE);
    expect(sites.locked()).toBe(false);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(sites.locked()).toBe(true);
  });
  it("brings its tabs back with the next unlock, without what followed the address, and loads none", async () => {
    const { sites, tabs, list } = setUp([cookie()]);
    await sites.unlock();
    list().push({ id: 1, address: "https://shop.test/order?code=1#x", store: "kept" }, { id: 2, address: "https://elsewhere.test/", store: "kept" });
    await sites.lock();
    expect([list(), sites.waiting()]).toEqual([[], 2]);
    await sites.unlock();
    // The one that had strayed comes back as an ordinary tab.
    expect(list().map(({ address, store }) => [address, store])).toEqual([["https://shop.test/order", "kept"], ["https://elsewhere.test/", "own"]]);
    expect([tabs.act.mock.calls.length, sites.waiting()]).toEqual([0, 0]);
  });
  it("keeps in mind through the lock which of them another site had led there", async () => {
    const { sites, tabs, list } = setUp([cookie()]);
    await sites.unlock();
    list().push({ id: 1, address: "https://shop.test/a", store: "kept" }, { id: 2, address: "https://shop.test/b?c", store: "kept", brought: true }, { id: 3, address: "https://shop.test/c", store: "kept", byLink: true });
    await sites.lock();
    await sites.unlock();
    expect(tabs.wait.mock.calls).toEqual([["https://shop.test/a", {}], ["https://shop.test/b", { brought: true }], ["https://shop.test/c", { byLink: true }]]);
  });
  it("forgets them for another account, also after the screen had locked, and for signing out", async () => {
    for (const forget of [(s: ReturnType<typeof setUp>["sites"]) => s.lock(true), (s: ReturnType<typeof setUp>["sites"]) => s.signOutOfEverything()]) {
      const { sites, list } = setUp([cookie()]);
      await sites.unlock();
      list().push({ id: 1, address: "https://shop.test/", store: "kept" });
      await sites.lock();
      expect(sites.waiting()).toBe(1);
      await forget(sites);
      expect(sites.waiting()).toBe(0);
    }
  });
});

describe("saving", () => {
  it("follows a change within seconds, once for many, and not when nothing changed", async () => {
    const { sites, wallet, site, file } = setUp([cookie({ value: "older" })]);
    await sites.unlock();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(wallet.seal).not.toHaveBeenCalled();
    for (const value of ["a", "b", "c"]) site([cookie({ value })]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect([wallet.seal.mock.calls.length, file()?.[0]?.value]).toEqual([1, "c"]);
    await sites.lock();
    expect(wallet.seal).toHaveBeenCalledTimes(1);
  });
  it("tries again at the lock when it failed, and removes the file when nothing is left to keep", async () => {
    const { sites, wallet, site, file } = setUp([cookie({ value: "older" })]);
    await sites.unlock();
    wallet.seal.mockResolvedValueOnce({ ok: false, why: "failed" });
    site([cookie({ value: "newer" })]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(file()?.[0]?.value).toBe("older");
    await sites.lock();
    expect(file()?.[0]?.value).toBe("newer");
    await sites.unlock();
    site([]);
    await sites.lock();
    expect(file()).toBeUndefined();
  });
  it("leaves out a cookie tied to a site that isn't in the list", async () => {
    const { sites, site, file } = setUp([cookie()]);
    await sites.unlock();
    const tied = (topLevelSite: string) => cookie({ name: topLevelSite, partitionKey: { topLevelSite, hasCrossSiteAncestor: true } });
    site([cookie(), tied("https://login.test"), tied("https://elsewhere.test")]);
    await sites.lock();
    expect(file()?.map((c) => c.name)).toEqual(["sign-in", "https://login.test"]);
  });
});

describe("when something under it fails", () => {
  it("empties the store at once although the helper hangs on a save", async () => {
    const { sites, wallet, site, store } = setUp([cookie({ value: "older" })]);
    await sites.unlock();
    wallet.seal.mockReturnValue(new Promise(() => undefined));
    site([cookie()]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(wallet.seal).toHaveBeenCalledTimes(1);
    void sites.lock();
    await settle();
    expect([store(), wallet.seal.mock.calls.length]).toEqual([[], 2]);
  });
  it("keeps the good file when the store was lost or takes nothing", async () => {
    const { sites, site, file, jar } = setUp([cookie({ value: "good" })]);
    await sites.unlock();
    site([]);
    sites.lost();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect([sites.locked(), file()?.[0]?.value]).toEqual([true, "good"]);
    jar.put.mockResolvedValue(0);
    expect(await sites.unlock()).toEqual({ ok: false, why: "failed" });
    expect(file()?.[0]?.value).toBe("good");
  });
  it("signs out without a queue of saves in front, although the helper hangs", async () => {
    const { sites, wallet, site } = setUp([cookie({ value: "older" })]);
    await sites.unlock();
    wallet.seal.mockReturnValue(new Promise(() => undefined));
    for (let i = 0; i < 10; i += 1) {
      site([cookie({ value: String(i) })]);
      await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(wallet.seal).toHaveBeenCalledTimes(1);
    expect(await sites.signOutOfEverything()).toEqual({ ok: true });
    // Nobody's question holds it up.
    expect(wallet.lock).toHaveBeenCalledWith(true);
    // The saved logins stay (D252).
    expect(wallet.remove.mock.calls).toEqual([["signed-in"]]);
  });
  it("still signs out and still opens after a store that never answered", async () => {
    const { sites, jar, site, file } = setUp([cookie()]);
    await sites.unlock();
    site([cookie({ value: "newer" })]);
    jar.all.mockReturnValueOnce(new Promise(() => undefined));
    const locked = sites.lock();
    const out = sites.signOutOfEverything();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await out).toEqual({ ok: true });
    await locked;
    expect(file()).toBeUndefined();
    jar.empty.mockReturnValueOnce(new Promise(() => undefined));
    const stuck = sites.unlock();
    await vi.advanceTimersByTimeAsync(10_000);
    // In a new store.
    expect([await stuck, sites.locked()]).toEqual([{ ok: true }, false]);
  });
  it("never says that it signed out when the emptying gave no answer", async () => {
    const { sites, jar, file } = setUp([cookie()]);
    jar.empty.mockReturnValueOnce(new Promise(() => undefined));
    const out = sites.signOutOfEverything();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([await out, file(), sites.locked()]).toEqual([{ ok: false, why: "failed" }, undefined, true]);
    expect(await sites.signOutOfEverything()).toEqual({ ok: true });
  });
  it("writes nothing that it read from a store lost during a lock or an unlock", async () => {
    const { sites, site, file, jar } = setUp([cookie({ value: "good" })]);
    await sites.unlock();
    site([cookie({ value: "newer" })]);
    let answer = (_: JarCookie[]): void => undefined;
    jar.all.mockReturnValueOnce(new Promise((done) => (answer = done)));
    const locked = sites.lock();
    await settle();
    sites.lost();
    answer([]);
    await locked;
    expect(file()?.[0]?.value).toBe("good");
    jar.put.mockImplementationOnce(async () => (sites.lost(), 1));
    expect(await sites.unlock()).toEqual({ ok: false, why: "cancelled" });
    expect([sites.locked(), file()?.[0]?.value]).toEqual([true, "good"]);
  });
  it("leaves out the largest site when it is too much for one file, under all its names", () => {
    const flood = Array.from({ length: 40 }, (_, i) => cookie({ name: `n${i}`, domain: `s${i}.flood.test`, value: "x".repeat(200) }));
    const mine = [cookie(), cookie({ domain: ".shop.co.uk" })];
    const { cookies } = JSON.parse(packed([...flood, ...mine], [], 4_000).secret.toString()) as { cookies: JarCookie[] };
    expect(cookies.map((c) => c.domain).sort()).toEqual([".shop.co.uk", "shop.test"]);
    expect(packed([...flood, ...mine], [], 4_000).secret.length).toBeLessThanOrEqual(4_000);
  });
});

describe("Sign out of everything", () => {
  it("works while locked, asks nobody, and clears every store and the file", async () => {
    const { sites, wallet, jar, own, publicBrowser, file, did } = setUp([cookie()]);
    expect(await sites.signOutOfEverything()).toEqual({ ok: true });
    expect(wallet.open).not.toHaveBeenCalled();
    expect(did).toEqual(["kept ends", "own ends", "remove", "kept empties", "own empties"]);
    expect([jar.empty.mock.calls.length, own.empty.mock.calls.length, publicBrowser.clearProfile.mock.calls.length, file()]).toEqual([1, 1, 1, undefined]);
  });
  it("leaves nothing behind when a change was about to be saved or a lock was at work", async () => {
    const { sites, site, file, store } = setUp();
    await sites.unlock();
    site([cookie()]);
    void sites.lock();
    expect(await sites.signOutOfEverything()).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect([file(), store(), sites.locked()]).toEqual([undefined, [], true]);
  });
  it("does all it can and says so when a part failed", async () => {
    const { sites, wallet, jar, publicBrowser } = setUp([cookie()]);
    jar.empty.mockRejectedValueOnce(new Error("made-up"));
    expect(await sites.signOutOfEverything()).toEqual({ ok: false, why: "failed" });
    expect([publicBrowser.clearProfile.mock.calls.length, wallet.remove.mock.calls.length]).toEqual([1, 1]);
    wallet.remove.mockResolvedValueOnce({ ok: false, why: "unavailable" });
    expect(await sites.signOutOfEverything()).toEqual({ ok: false, why: "unavailable" });
  });
});

describe("asking by itself", () => {
  it("may where nothing speaks against it: not a kept site, nor one the owner said never to, nor without a finger", async () => {
    const { sites, wallet, visit } = setUp([cookie()]);
    visit(1, "https://www.bank.test/in", "www.bank.test");
    // While they are locked it can't know that the shop is kept.
    expect([await sites.mayAsk("https://www.bank.test/in"), await sites.mayAsk("https://shop.test/"), await sites.mayAsk("about:blank")]).toEqual([true, true, false]);
    await sites.unlock();
    expect([await sites.mayAsk("https://post.shop.test/"), await sites.ask(1, "bank.test", false), await sites.mayAsk("https://post.bank.test/"), sites.neverHere()]).toEqual([false, true, false, ["bank.test"]]);
    expect([await sites.ask(1, "bank.test", true), await sites.mayAsk("https://www.bank.test/in"), sites.neverHere()]).toEqual([true, true, []]);
    wallet.state.mockResolvedValue({ ready: false, why: "no-finger", items: ["signed-in"] } as never);
    expect(await sites.mayAsk("https://www.bank.test/in")).toBe(false);
  });
  it("takes the owner's word only for the site they saw, in an ordinary tab, and where this is on", async () => {
    const { sites, visit, sitesNever } = setUp();
    visit(1, "https://bank.test/", "bank.test");
    expect([await sites.ask(1, "shop.test", false), await sites.ask(9, "bank.test", false), sitesNever.size]).toEqual([false, false, 0]);
    const off = setUp(undefined, undefined, false);
    off.visit(1, "https://bank.test/", "bank.test");
    expect([await off.sites.ask(1, "bank.test", false), await off.sites.mayAsk("https://bank.test/"), off.wallet.state.mock.calls.length]).toEqual([false, false, 0]);
  });
  it("keeping a site takes it off that list, and signing out of everything deletes the list or says that it couldn't", async () => {
    const { sites, visit, ownSite, sitesNever, never } = setUp();
    visit(1, "https://shop.test/", "shop.test");
    ownSite([cookie()]);
    for (const site of ["shop.test", "bank.test"]) sitesNever.add(site);
    expect([await sites.keep(1), [...sitesNever]]).toEqual([kept, ["bank.test"]]);
    never.clear.mockResolvedValueOnce(false);
    expect([await sites.signOutOfEverything(), sitesNever.size]).toEqual([{ ok: false, why: "failed" }, 1]);
    expect([await sites.signOutOfEverything(), sitesNever.size]).toEqual([{ ok: true }, 0]);
  });
});

describe("a key store that waits for the owner", () => {
  it("holds up neither the window's answer nor signing out of everything, and its answer is told once it comes", async () => {
    const { sites, visit, never, sitesNever, file } = setUp([cookie()]);
    visit(1, "https://bank.test/", "bank.test");
    const told = vi.fn();
    sites.onChange(told);
    const { until, now } = later();
    never.known.mockReturnValue(undefined);
    never.read.mockReturnValue(until);
    never.clear.mockReturnValueOnce(new Promise(() => undefined));
    expect([sites.neverHere(), sites.neverHere(), never.read.mock.calls.length]).toEqual([[], [], 1]);
    never.known.mockReturnValue(sitesNever.add("bank.test"));
    now();
    await settle();
    expect([told.mock.calls.length > 0, sites.neverHere()]).toEqual([true, ["bank.test"]]);
    never.add.mockReturnValueOnce(new Promise(() => undefined));
    const adds = sites.ask(1, "bank.test", false);
    const out = sites.signOutOfEverything();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([await adds, await out, file()]).toEqual([false, { ok: false, why: "failed" }, undefined]);
    expect(await sites.signOutOfEverything()).toEqual({ ok: true });
  });
  it("a list that can't be read is said, and given up only at the owner's word", async () => {
    const { sites, visit, never } = setUp();
    expect(sites.neverHere()).toEqual([]);
    visit(1, "https://bank.test/", "bank.test");
    never.known.mockReturnValue("unreadable");
    expect([sites.neverHere(), await sites.ask(1, "bank.test", false), never.clear.mock.calls.length]).toEqual(["unreadable", true, 0]);
    expect([await sites.ask(1, "bank.test", true), never.clear.mock.calls.length]).toEqual([true, 1]);
  });
  it("the helper isn't started for a site on that list", async () => {
    const { sites, sitesNever, wallet } = setUp();
    sitesNever.add("bank.test");
    expect([await sites.mayAsk("https://bank.test/"), wallet.state.mock.calls.length]).toEqual([false, 0]);
  });
});

describe("whether something is saved", () => {
  it("isn't answered with no because the helper failed", async () => {
    const { sites, wallet } = setUp([cookie()]);
    const failed = { ready: false, why: "failed", items: [] } as never;
    wallet.state.mockResolvedValueOnce(failed);
    expect(await sites.look()).toEqual({ ready: true, saved: true });
    wallet.state.mockResolvedValueOnce(failed).mockResolvedValueOnce(failed);
    expect(await sites.look()).toEqual({ ready: false, saved: true });
  });
});

describe("I'm signed in", () => {
  /** The owner came to the shop, signed in at another site on the way, and is back. */
  function atShop(...saved: Parameters<typeof setUp>) {
    const it = setUp(...saved);
    it.visit(1, "https://www.shop.test/account?from=1#top", "news.test", "www.shop.test", "login.test", "www.shop.test");
    it.ownSite([cookie(), cookie({ name: "short", session: true, expires: -1 }), cookie({ domain: ".login.test" }), cookie({ domain: "news.test" }), cookie({ name: "tied", domain: "shop.test", partitionKey: { topLevelSite: "https://news.test", hasCrossSiteAncestor: true } })]);
    return it;
  }

  it("moves the site's sign-in and its tabs, empties it out of the ordinary store, and saves it", async () => {
    const { sites, visit, store, ownStore, file, listed, list, did } = atShop();
    visit(2, "https://shop.test/other", "shop.test");
    visit(3, "https://news.test/", "news.test");
    expect(await sites.keep(1)).toEqual(kept);
    // What the tab was on before the shop is no part of it, nor is what is tied to that.
    expect(store().map((c) => [c.name, c.domain])).toEqual([["sign-in", "shop.test"], ["short", "shop.test"], ["sign-in", ".login.test"]]);
    expect(file()?.map((c) => c.domain)).toEqual(["shop.test", ".login.test"]);
    expect(ownStore().map((c) => c.domain)).toEqual([".login.test", "news.test"]);
    expect(list().map((tab) => tab.store)).toEqual(["kept", "kept", "own"]);
    expect(did.indexOf("tab 2 moves")).toBeLessThan(did.indexOf("own clears"));
    expect(listed()).toMatchObject([{ name: "shop.test", site: "shop.test", through: ["login.test"], address: "https://www.shop.test/account" }]);
    expect(sites.sites()).toMatchObject([{ name: "shop.test" }]);
  });
  it("lists the site's front page when another site had led the tab to where it is", async () => {
    const { sites, list, listed } = atShop();
    list().forEach((tab) => void (tab.brought = true));
    expect(await sites.keep(1)).toEqual(kept);
    expect(listed()).toMatchObject([{ address: "https://www.shop.test/" }]);
  });
  it("leaves a tab with another name under the same ending where it is, and says that it is there", async () => {
    const { sites, visit, list } = atShop();
    visit(2, "https://stranger.shop.test/", "stranger.shop.test");
    expect(await sites.keep(1)).toEqual({ ...kept, left: true });
    expect(list().map((tab) => tab.store)).toEqual(["kept", "own"]);
  });
  it("uses one blank page in each store for all of it", async () => {
    const { sites, jar, own, did } = atShop();
    expect(await sites.keep(1)).toEqual(kept);
    expect([own.hold, jar.hold].map((hold) => hold.mock.calls.length)).toEqual([1, 1]);
    expect(did.slice(-2)).toEqual(["own lets go", "kept lets go"]);
    // After a failure as well.
    own.all.mockRejectedValueOnce(new Error("made-up"));
    expect(await sites.keep(1)).toMatchObject({ kept: false });
    expect(did.filter((one) => one === "own lets go")).toHaveLength(2);
  });
  it("asks for the finger first when others are saved, and keeps those", async () => {
    const { sites, wallet, file } = atShop([cookie({ domain: "mail.test" })], [{ ...MAIL, through: [] }]);
    expect(await sites.keep(1)).toEqual(kept);
    expect(wallet.open).toHaveBeenCalledTimes(1);
    expect(new Set(file()?.map((c) => c.domain))).toEqual(new Set(["mail.test", "shop.test", ".login.test"]));
  });
  it("leaves the tab and its store as they are whenever it can't", async () => {
    const cases: [string, (it: ReturnType<typeof setUp>) => void][] = [
      ["no-finger", ({ wallet }) => wallet.state.mockResolvedValue({ ready: false, why: "unavailable", items: [] })],
      ["locked", ({ wallet }) => wallet.open.mockResolvedValue({ ok: false, why: "cancelled" })],
      ["not-lasting", ({ ownSite }) => ownSite([cookie({ session: true, expires: -1 }), cookie({ domain: ".login.test" })])],
      ["moved", ({ wallet, go }) => wallet.open.mockImplementation(async () => (go(1, "https://other.test/"), { ok: false, why: "missing" }))],
      ["moved", ({ own, ownStore, go }) => own.all.mockImplementationOnce(async () => (go(1, "https://other.test/"), ownStore()))],
      ["failed", ({ jar }) => {
        const real = jar.put.getMockImplementation() as typeof jar.put;
        jar.put.mockImplementation(async (cookies) => (cookies.some(isMark) ? real(cookies) : 0));
      }],
      ["failed", ({ own }) => own.all.mockRejectedValue(new Error("made-up"))],
    ];
    for (const [said, change] of cases) {
      const it = atShop();
      change(it);
      const before = it.ownStore();
      expect(await it.sites.keep(1), said).toEqual(refused(said));
      expect([it.ownStore(), it.list()[0]?.store, it.sites.sites(), it.file(), it.store()], said).toEqual([before, "own", [], undefined, []]);
    }
  });
  it("is refused when the tab isn't on the site the owner was shown", async () => {
    const { sites, visit, ownSite } = setUp();
    visit(1, "https://www.shop.test/", "www.shop.test");
    ownSite([cookie()]);
    expect([await sites.keep(1, "mail.test"), await sites.keep(1, "other.shop.test"), await sites.keep(1, "shop.test")]).toEqual([refused("moved"), refused("moved"), kept]);
    // Pressed twice: the first press has moved it.
    expect(await sites.keep(1, "shop.test")).toEqual(refused("already"));
  });
  it("doesn't call a tab that was closed meanwhile one that moved", async () => {
    const { sites, wallet, list } = atShop();
    wallet.open.mockImplementation(async () => (list().splice(0), { ok: false, why: "missing" }));
    expect(await sites.keep(1, "shop.test")).toEqual(refused("failed"));
  });
  it("knows a site by the name the owner was shown, also where that is short", async () => {
    const { sites, visit, ownSite } = setUp();
    visit(1, "https://www.gov.uk/", "www.gov.uk");
    ownSite([cookie({ domain: "www.gov.uk" })]);
    expect([await sites.keep(1, "gov.uk"), sites.sites()[0]?.name]).toEqual([kept, "gov.uk"]);
  });
  it("isn't called saved when only another site's way through it is in the file", async () => {
    const { sites, visit, ownSite, wallet } = setUp([cookie(), cookie({ domain: "login.test", value: "mine" })]);
    await sites.unlock();
    visit(1, "https://login.test/", "login.test");
    ownSite([cookie({ domain: "login.test", value: "theirs" })]);
    wallet.seal.mockResolvedValueOnce({ ok: false, why: "failed" });
    expect(await sites.keep(1, "login.test")).toMatchObject({ kept: true, saved: false });
    expect(sites.sites().map((one) => [one.name, one.saved])).toEqual([["shop.test", true], ["login.test", false]]);
  });
  it("is listed with its tabs, and with whether the file has it", async () => {
    const { sites, visit, ownSite, wallet } = setUp();
    visit(1, "https://shop.test/", "shop.test");
    ownSite([cookie()]);
    wallet.seal.mockResolvedValueOnce({ ok: false, why: "failed" });
    await sites.keep(1, "shop.test");
    expect(sites.sites()).toMatchObject([{ name: "shop.test", saved: false, tabs: [1] }]);
    const told = vi.fn();
    sites.onChange(told);
    await sites.saveAgain("shop.test");
    expect([sites.sites()[0]?.saved, told.mock.calls.length]).toEqual([true, 1]);
  });
  it("is refused for an empty tab, a kept one, and where this Studio doesn't offer it", async () => {
    const { sites, list } = setUp();
    list().push({ id: 5, address: "https://shop.test/", store: "kept" });
    expect([await sites.keep(4), await sites.keep(5)]).toEqual([refused("failed"), refused("already")]);
    const off = atShop(undefined, [], false);
    expect([await off.sites.keep(1), await off.sites.unlock(), await off.sites.look()]).toEqual([refused("off"), { ok: false, why: "unavailable" }, { ready: false, saved: false }]);
    expect([off.wallet.state, off.wallet.open, off.own.all, off.jar.empty].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });
  it("says when it isn't saved, and can save again", async () => {
    const { sites, wallet, list, file } = atShop();
    wallet.seal.mockResolvedValueOnce({ ok: false, why: "failed" });
    expect(await sites.keep(1)).toEqual({ ...kept, saved: false });
    expect([list()[0]?.store, file()]).toEqual(["kept", undefined]);
    expect(await sites.saveAgain("shop.test")).toBe("saved");
    expect(file()).toHaveLength(2);
  });
  it("is undone by a lock in the middle", async () => {
    const { sites, own, ownStore, list, file } = atShop();
    let answer = (_: readonly JarCookie[]): void => undefined;
    own.all.mockReturnValueOnce(new Promise((done) => (answer = done)));
    const kept = sites.keep(1);
    await settle();
    void sites.lock();
    answer(ownStore());
    expect([await kept, list()[0]?.store, sites.locked(), file()]).toEqual([refused("locked"), "own", true, undefined]);
  });
});

describe("which store an address opens in", () => {
  it("the kept one for a listed site, typed or from its own page, and never from another", async () => {
    const { sites } = setUp([cookie(), cookie({ domain: "mail.test" })], [SHOP, MAIL]);
    await sites.unlock();
    const cases: [string, string | undefined, TabStore][] = [
      ["https://shop.test/", undefined, "kept"],
      ["https://www.shop.test/a", undefined, "kept"],
      ["https://www.shop.test/a", "https://shop.test/", "kept"],
      // Named by its host alone, as a stricter page has it.
      ["https://shop.test/a", "https://mail.test/", "own"],
      ["https://shop.test/a", "https://advert.test/", "own"],
      ["https://shop.test/a", "about:blank", "own"],
      // Only on the way to a sign-in, not in the list itself.
      ["https://login.test/", undefined, "own"],
      ["https://shop.test.advert.test/", undefined, "own"],
      ["https://notshop.test/", undefined, "own"],
      ["https://shop.test./", undefined, "own"],
      ["about:blank", undefined, "own"],
    ];
    for (const [address, opener, store] of cases) expect(sites.storeFor(address, opener), `${address} from ${opener}`).toBe(store);
  });
  it("opens a listed site in its tab if it has one, else where it was when it was kept", async () => {
    const { sites, tabs, list } = setUp([cookie(), cookie({ domain: "mail.test" })], [SHOP, MAIL]);
    await sites.unlock();
    list().push({ id: 1, address: "https://shop.test/deep", store: "kept" });
    sites.open("shop.test");
    expect([tabs.act.mock.calls, tabs.wait.mock.calls]).toEqual([[[{ do: "pick", tab: 1 }]], []]);
    sites.open("mail.test");
    expect(tabs.wait).toHaveBeenCalledWith("https://mail.test/in");
    expect(tabs.act).toHaveBeenLastCalledWith({ do: "pick", tab: list().at(-1)?.id });
  });
});

describe("answers that come late, or in another order", () => {
  const LATE = 11_000;

  it("an emptying that ends long after the lock harms neither the next session nor its file", async () => {
    const { sites, slow, site, store, file } = setUp([cookie()]);
    await sites.unlock();
    const { until, now } = later();
    slow.empty = until;
    const locked = sites.lock();
    await vi.advanceTimersByTimeAsync(LATE);
    await locked;
    expect(await sites.unlock()).toEqual({ ok: true });
    now();
    await settle();
    expect([sites.sites().length, store().length]).toEqual([1, 1]);
    site([cookie({ value: "newer" })]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(file()?.[0]?.value).toBe("newer");
    await sites.signOutOf("shop.test");
    await sites.lock();
    expect([store(), file()]).toEqual([[], undefined]);
  });
  it("a filling that ends after the lock leaves nothing in the store", async () => {
    for (const call of ["empty", "put"] as const) {
      const { sites, slow, store } = setUp([cookie()]);
      const { until, now } = later();
      slow[call] = until;
      const opened = sites.unlock();
      await settle();
      const locked = sites.lock();
      await vi.advanceTimersByTimeAsync(LATE);
      now();
      await Promise.all([opened, locked]);
      expect([await opened, sites.locked(), store()], call).toEqual([{ ok: false, why: "cancelled" }, true, []]);
    }
  });
  it("a store that can't be read for the last save is empty after the lock all the same", async () => {
    const { sites, slow, site, store, file } = setUp([cookie({ value: "older" })]);
    await sites.unlock();
    site([cookie()]);
    slow.all = new Promise(() => undefined);
    const locked = sites.lock();
    await vi.advanceTimersByTimeAsync(LATE);
    await locked;
    expect([store(), file()?.[0]?.value]).toEqual([[], "older"]);
  });
  it("a store that Chromium lost doesn't take the file with it, however the news comes", async () => {
    for (const next of ["save", "lock", "sign out"] as const) {
      const { sites, crash, site, file } = setUp([cookie({ value: "good" }), cookie({ domain: "mail.test" })], [SHOP, { ...MAIL, through: [] }]);
      await sites.unlock();
      site([cookie({ value: "newer" }), cookie({ domain: "mail.test" })]);
      crash();
      if (next === "lock") await sites.lock();
      else if (next === "save") await vi.advanceTimersByTimeAsync(5_000);
      else expect(await sites.signOutOf("mail.test")).toEqual({ ok: false, why: "failed" });
      expect([sites.locked(), file()?.map((c) => c.value)], next).toEqual([true, ["good", "made-up"]]);
    }
  });
  it("keeping goes on after an ordinary store that never answered", async () => {
    const { sites, visit, ownSite, ownSlow } = setUp();
    visit(1, "https://shop.test/", "shop.test");
    ownSite([cookie()]);
    ownSlow.all = new Promise(() => undefined);
    const first = sites.keep(1);
    await vi.advanceTimersByTimeAsync(LATE);
    expect([await first, await sites.keep(1)]).toEqual([refused("failed"), kept]);
  });
  it("a lock after the press is the last word, also while the helper is still asked whether it is ready", async () => {
    const { sites, visit, ownSite, wallet } = setUp();
    visit(1, "https://shop.test/", "shop.test");
    ownSite([cookie()]);
    const { until, now } = later();
    wallet.state.mockImplementationOnce(async () => (await until, { ready: true, items: [] }));
    const first = sites.keep(1);
    await settle();
    void sites.lock();
    now();
    expect([await first, sites.locked(), wallet.open.mock.calls.length]).toEqual([refused("locked"), true, 0]);
  });
  it("signing out takes the ordinary tab along that waits to be kept, too", async () => {
    const { sites, visit, ownSite, ownStore, wallet, store, file } = setUp([cookie({ value: "older" })]);
    await sites.unlock();
    visit(1, "https://shop.test/", "shop.test");
    ownSite([cookie({ value: "newer" })]);
    const { until, now } = later();
    const real = wallet.remove.getMockImplementation() as () => Promise<WalletAnswer>;
    wallet.remove.mockImplementationOnce(async () => (await until, real()));
    const out = sites.signOutOf("shop.test");
    await settle();
    const again = sites.keep(1);
    await settle();
    now();
    expect([await out, await again]).toEqual([{ ok: true }, refused("failed")]);
    expect([store(), ownStore(), file(), sites.sites()]).toEqual([[], [], undefined, []]);
  });
  it("signs out of a site that has no tab, as after a restart: the file first, then what it stored", async () => {
    const { sites, did, listed, store } = setUp([cookie(), cookie({ domain: "mail.test" })], [SHOP, { ...MAIL, through: [] }]);
    await sites.unlock();
    did.length = 0;
    expect(await sites.signOutOf("shop.test")).toEqual({ ok: true });
    expect([did.indexOf("seal"), did.indexOf("kept clears") > 0, sites.locked()]).toEqual([0, true, false]);
    expect([listed()?.map((one) => one.name), store().map((c) => c.domain), sites.sites().map((one) => one.name)]).toEqual([["mail.test"], ["mail.test"], ["mail.test"]]);
  });
  it("one that can't be signed out of comes back alone", async () => {
    const { sites, wallet, visit, ownSite, listed } = setUp([cookie(), cookie({ domain: "mail.test" })], [SHOP, { ...MAIL, through: [] }]);
    await sites.unlock();
    visit(1, "https://news.test/", "news.test");
    ownSite([cookie({ domain: "news.test" })]);
    wallet.seal.mockResolvedValueOnce({ ok: false, why: "failed" });
    const all = await Promise.all([sites.signOutOf("shop.test"), sites.keep(1), sites.signOutOf("mail.test")]);
    expect(all).toEqual([{ ok: false, why: "failed" }, kept, { ok: true }]);
    expect([sites.sites().map((one) => one.name), listed()?.map((one) => one.name)]).toEqual([["shop.test", "news.test"], ["shop.test", "news.test"]]);
  });
  it("says that a site is signed out when the lock that came in between has saved it so", async () => {
    const { sites, wallet, file } = setUp([cookie(), cookie({ domain: "mail.test" })], [SHOP, { ...MAIL, through: [] }]);
    await sites.unlock();
    const { until, now } = later();
    wallet.seal.mockImplementationOnce(async () => (await until, { ok: false, why: "failed" }));
    const out = sites.signOutOf("shop.test");
    await settle();
    const locked = sites.lock();
    now();
    expect(await out).toEqual({ ok: true });
    await locked;
    expect(file()?.map((c) => c.domain)).toEqual(["mail.test"]);
  });
});

describe("signing out of everything is the last word", () => {
  it("over a site that is just being signed out of, and over a save", async () => {
    for (const other of ["sign out", "save again", "lock"] as const) {
      const { sites, slow, did, file } = setUp([cookie(), cookie({ domain: "mail.test" })], [SHOP, { ...MAIL, through: [] }]);
      await sites.unlock();
      const { until, now } = later();
      slow.all = until;
      const first = other === "sign out" ? sites.signOutOf("shop.test") : other === "save again" ? sites.saveAgain("shop.test") : sites.lock();
      await settle();
      const all = sites.signOutOfEverything();
      now();
      const said = await first;
      expect(await all, other).toEqual({ ok: true });
      expect([file(), did.includes("seal")], other).toEqual([undefined, false]);
      if (other !== "lock") expect(said, other).toEqual(other === "sign out" ? { ok: true } : "not-saved");
      expect(await sites.unlock()).toEqual({ ok: true });
      expect(sites.sites(), other).toEqual([]);
    }
  });
  it.each([false, true])("and nothing is called saved after it (a lock follows: %s)", async (follows) => {
    const { sites, visit, ownSite, own, wallet } = setUp();
    visit(1, "https://shop.test/", "shop.test");
    ownSite([cookie()]);
    const { until, now } = later();
    const real = own.clear.getMockImplementation() as (origins: readonly string[]) => Promise<void>;
    own.clear.mockImplementationOnce(async (origins) => (await until, real(origins)));
    const first = sites.keep(1);
    // The changed cookies are saved in the meantime.
    await vi.advanceTimersByTimeAsync(5_000);
    const slow = later();
    const remove = wallet.remove.getMockImplementation() as () => Promise<WalletAnswer>;
    wallet.remove.mockImplementationOnce(async () => (await slow.until, remove()));
    const all = sites.signOutOfEverything();
    await settle();
    if (follows) void sites.lock();
    now();
    await settle();
    slow.now();
    expect([await first, await all]).toEqual([{ ...kept, saved: false }, { ok: true }]);
  });
});

describe("a keeping that breaks off, or whose site changes meanwhile", () => {
  /** Mail came in through login.test. The tab is on that one, signed in as somebody else. */
  async function atLogin() {
    const it = setUp([cookie({ domain: "mail.test" }), cookie({ domain: "login.test", value: "mine" })], [MAIL]);
    await it.sites.unlock();
    it.visit(1, "https://login.test/", "login.test");
    it.ownSite([cookie({ domain: "login.test", value: "theirs" })]);
    return it;
  }
  const values = (cookies: readonly JarCookie[] | undefined) => cookies?.map((c) => c.value).sort();
  it("puts back what was there, also under a lock", async () => {
    for (const how of ["fails", "is locked"] as const) {
      const it = await atLogin();
      const real = it.own.all.getMockImplementation() as () => Promise<readonly JarCookie[]>;
      it.own.all.mockImplementationOnce(real).mockImplementationOnce(async () => {
        if (how === "fails") throw new Error("no");
        void it.sites.lock();
        return real();
      });
      expect(await it.sites.keep(1), how).toEqual(refused(how === "fails" ? "failed" : "locked"));
      if (how === "fails") expect(values(it.store())).toEqual(["made-up", "mine"]);
      await it.sites.lock();
      expect([values(it.file()), it.ownStore().length], how).toEqual([["made-up", "mine"], 1]);
    }
  });
  it("gives the store up when that fails too, and the file keeps what it had", async () => {
    const { sites, jar, visit, ownSite, store, file } = setUp([cookie({ domain: "mail.test" })], [{ ...MAIL, through: [] }]);
    await sites.unlock();
    visit(1, "https://shop.test/", "shop.test");
    ownSite([cookie()]);
    const real = jar.all.getMockImplementation() as () => Promise<readonly JarCookie[]>;
    jar.all.mockImplementationOnce(real).mockRejectedValueOnce(new Error("no")).mockRejectedValueOnce(new Error("no"));
    expect(await sites.keep(1)).toEqual(refused("failed"));
    expect([sites.locked(), store(), file()?.map((c) => c.domain)]).toEqual([true, [], ["mail.test"]]);
  });
  it("puts nothing into the new store when the old one gave no answer", async () => {
    const it = await atLogin();
    it.slow.put = new Promise(() => undefined);
    const first = it.sites.keep(1);
    await vi.advanceTimersByTimeAsync(11_000);
    expect([await first, it.sites.locked(), it.store(), values(it.file())]).toEqual([refused("locked"), true, [], ["made-up", "mine"]]);
  });
  it("leaves the others open when a cookie has ended meanwhile", async () => {
    const it = setUp([cookie({ domain: "mail.test" }), cookie({ domain: "login.test", value: "mine", expires: Date.now() / 1_000 + 5 })], [MAIL]);
    await it.sites.unlock();
    it.visit(1, "https://login.test/", "login.test");
    it.ownSite([cookie({ domain: "login.test", value: "theirs" })]);
    const real = it.own.all.getMockImplementation() as () => Promise<readonly JarCookie[]>;
    it.own.all.mockImplementationOnce(real).mockImplementationOnce(async () => (vi.setSystemTime(Date.now() + 6_000), it.go(1, "https://news.test/"), real()));
    expect([await it.sites.keep(1), it.sites.locked(), values(it.store())]).toEqual([refused("moved"), false, ["made-up"]]);
  });
  it("takes the newest sign-in, and none that is gone", async () => {
    const { sites, visit, own, ownSite, store, file } = setUp();
    visit(1, "https://shop.test/", "shop.test");
    ownSite([cookie({ value: "1" })]);
    const real = own.all.getMockImplementation() as () => Promise<readonly JarCookie[]>;
    own.all.mockImplementationOnce(real).mockImplementationOnce(async () => (ownSite([cookie({ value: "2" })]), real()));
    expect([await sites.keep(1), values(store()), values(file())]).toEqual([kept, ["2"], ["2"]]);
    const gone = setUp();
    gone.visit(1, "https://shop.test/", "shop.test");
    gone.ownSite([cookie()]);
    const all = gone.own.all.getMockImplementation() as () => Promise<readonly JarCookie[]>;
    gone.own.all.mockImplementationOnce(all).mockImplementationOnce(async () => []);
    expect([await gone.sites.keep(1), gone.store()]).toEqual([refused("not-lasting"), []]);
  });
  it("says whose way in it was when the owner keeps that one with another sign-in", async () => {
    const { sites, store } = await atLogin();
    expect([await sites.keep(1), values(store())]).toEqual([{ ...kept, also: ["mail.test"] }, ["made-up", "theirs"]]);
  });
});

describe("what one site can do to another", () => {
  const EVIL = "https://evil.test/";
  /** Mail is kept and signs in through login.test. The tab on evil.test has passed through both, signed in as somebody else. */
  async function two() {
    const it = setUp([cookie({ domain: "mail.test" }), cookie({ domain: "login.test", value: "mine" })], [MAIL]);
    await it.sites.unlock();
    it.visit(1, EVIL, "evil.test", "login.test", "mail.test", "evil.test");
    it.ownSite([cookie({ domain: "evil.test" }), cookie({ domain: "login.test", value: "theirs" }), cookie({ domain: "mail.test", value: "theirs" })]);
    return it;
  }
  it("what a kept site has brought stays as it is, whether the other is kept or not", async () => {
    const mine = (cookies: readonly JarCookie[] | undefined) => cookies?.filter((c) => c.domain !== "evil.test").map((c) => c.value).sort();
    const { sites, store, file, listed } = await two();
    expect(await sites.keep(1)).toEqual(kept);
    expect([mine(store()), mine(file()), listed()?.at(-1)?.through]).toEqual([["made-up", "mine"], ["made-up", "mine"], []]);
    const other = await two();
    other.own.all.mockImplementationOnce(async () => (other.go(1, "https://news.test/"), other.ownStore()));
    expect(await other.sites.keep(1)).toEqual(refused("moved"));
    expect([mine(other.store()), other.store().length]).toEqual([["made-up", "mine"], 2]);
  });
  it("the site that is named goes, also when another had passed through it", async () => {
    const { sites, visit, ownSite, store, file } = setUp();
    visit(1, EVIL, "evil.test", "shop.test", "evil.test");
    ownSite([cookie({ domain: "evil.test" }), cookie({ value: "first" })]);
    expect(await sites.keep(1)).toEqual(kept);
    visit(2, "https://shop.test/", "shop.test");
    // The owner hears whose way in it was.
    expect(await sites.keep(2)).toEqual({ ...kept, also: ["evil.test"] });
    expect(await sites.signOutOf("shop.test")).toEqual({ ok: true });
    for (const cookies of [store(), file()]) expect(cookies?.map((c) => c.domain)).toEqual(["evil.test"]);
  });
  it("a kept site isn't kept a second time over the first", async () => {
    const { sites, visit, ownSite, store } = setUp([cookie({ value: "mine" })]);
    visit(1, "https://shop.test/", "shop.test");
    ownSite([cookie({ value: "theirs" })]);
    expect([await sites.keep(1), store()[0]?.value]).toEqual([refused("already"), "mine"]);
  });
  it("signing out closes a tab that has the site on its way back, and one whose way isn't known", async () => {
    const { sites, list, beenOn } = setUp([cookie(), cookie({ domain: "mail.test" })], [SHOP, { ...MAIL, through: [] }]);
    await sites.unlock();
    for (const id of [1, 2, 3]) list().push({ id, address: "https://mail.test/", store: "kept" });
    beenOn(1, "www.shop.test", "mail.test");
    beenOn(2, "mail.test");
    await sites.signOutOf("shop.test");
    expect(list().map((tab) => tab.id)).toEqual([2]);
  });
});

describe("the ordinary store after keeping", () => {
  const atShop = () => {
    const it = setUp();
    it.visit(1, "https://shop.test/", "shop.test");
    it.ownSite([cookie()]);
    return it;
  };
  it("is looked at again, because an answer on its way can bring a cookie back", async () => {
    const { sites, own, ownSite, ownStore } = atShop();
    const real = own.clear.getMockImplementation() as (origins: readonly string[]) => Promise<void>;
    own.clear.mockImplementationOnce(async (origins) => (await real(origins), ownSite([cookie({ value: "renewed" })])));
    expect([await sites.keep(1), ownStore()]).toEqual([kept, []]);
  });
  it("isn't said to be clear when it isn't, or when nobody knows", async () => {
    const unsure: ((it: ReturnType<typeof setUp>) => void)[] = [({ own }) => own.clear.mockRejectedValue(new Error("made-up")), ({ own }) => own.clear.mockResolvedValue(undefined), ({ origins }) => void (origins.own = undefined)];
    for (const change of unsure) {
      const it = atShop();
      change(it);
      expect(await it.sites.keep(1)).toEqual({ ...kept, left: true });
    }
  });
});

it("tabs that find no room after an unlock wait for the next one, and opening a site says so", async () => {
  const { sites, list } = setUp([cookie()]);
  await sites.unlock();
  list().push({ id: 1, address: "https://shop.test/", store: "kept" });
  await sites.lock();
  for (let id = 1; id <= 30; id += 1) list().push({ id, address: "https://news.test/", store: "own" });
  await sites.unlock();
  expect([sites.waiting(), sites.open("shop.test")]).toEqual([1, "no-room"]);
  list().length = 0;
  await sites.lock();
  await sites.unlock();
  expect([sites.waiting(), list().length]).toEqual([0, 1]);
});

describe("signing out of one site", () => {
  const two = () => setUp([cookie(), cookie({ domain: "mail.test" }), cookie({ domain: ".login.test" })], [SHOP, { ...MAIL, through: [] }]);

  it("closes its tabs, writes the file before it clears, and leaves the others alone", async () => {
    const { sites, list, did, file, listed, store, beenOn } = two();
    await sites.unlock();
    list().push({ id: 1, address: "https://www.shop.test/", store: "kept" }, { id: 2, address: "https://mail.test/", store: "kept" }, { id: 3, address: "https://shop.test/", store: "own" });
    beenOn(1, "www.shop.test");
    beenOn(2, "mail.test");
    did.length = 0;
    expect(await sites.signOutOf("shop.test")).toEqual({ ok: true });
    expect(did.slice(0, 3)).toEqual(["seal", "tabs 3,1 close", "kept clears"]);
    expect(list().map((tab) => tab.id)).toEqual([2]);
    // What only this site had brought goes along.
    for (const cookies of [file(), store()]) expect(cookies?.map((c) => c.domain)).toEqual(["mail.test"]);
    expect([listed()?.map((one) => one.name), sites.locked(), sites.storeFor("https://shop.test/")]).toEqual([["mail.test"], false, "own"]);
  });
  it("signs out of a second sign-in in the ordinary tabs too, and leaves the sites it went through", async () => {
    const { sites, ownSite, ownStore, tabs, visit, list } = two();
    visit(1, "https://shop.test/", "shop.test");
    ownSite([cookie({ value: "second" }), cookie({ domain: "login.test" })]);
    await sites.unlock();
    expect(await sites.keep(1)).toEqual(refused("already"));
    expect(await sites.signOutOf("shop.test")).toEqual({ ok: true });
    expect([list(), ownStore().map((c) => c.domain)]).toEqual([[], ["login.test"]]);
    // What is still under way in either store counts no more.
    for (const store of ["own", "kept"] as const) {
      const [, theirs] = tabs.dropAnswers.mock.calls.find(([name]) => name === store) ?? [];
      expect(["www.shop.test", "news.test"].map((host) => theirs?.(host))).toEqual([true, false]);
    }
  });
  it("says so when a sign-in may be left in the ordinary tabs", async () => {
    const { sites, own, file } = two();
    await sites.unlock();
    own.clear.mockRejectedValue(new Error("made-up"));
    expect(await sites.signOutOf("shop.test")).toEqual({ ok: true, left: true });
    expect(file()?.map((c) => c.domain)).toEqual(["mail.test"]);
  });
  it("locks when it can't be sure that the store is clear, and the others are in the file", async () => {
    const unsure: ((it: ReturnType<typeof setUp>) => void)[] = [({ jar }) => jar.clear.mockResolvedValue(undefined), ({ jar, site }) => jar.clear.mockImplementation(async () => site([cookie({ value: "renewed" }), cookie({ domain: "mail.test" })])), ({ jar }) => jar.clear.mockRejectedValue(new Error("made-up")), ({ origins }) => void (origins.kept = undefined)];
    for (const change of unsure) {
      const it = two();
      await it.sites.unlock();
      change(it);
      expect(await it.sites.signOutOf("shop.test")).toEqual({ ok: true });
      expect([it.sites.locked(), it.store(), it.file()?.map((c) => c.domain)]).toEqual([true, [], ["mail.test"]]);
    }
  });
  it("changes nothing when the file can't be written", async () => {
    const { sites, wallet, list, store, file } = two();
    await sites.unlock();
    list().push({ id: 1, address: "https://shop.test/", store: "kept" });
    wallet.seal.mockResolvedValueOnce({ ok: false, why: "failed" });
    expect(await sites.signOutOf("shop.test")).toEqual({ ok: false, why: "failed" });
    expect([list().length, store().length, file()?.length, sites.sites().length]).toEqual([1, 3, 3, 2]);
  });
  it("holds although a lock comes in the middle", async () => {
    const { sites, wallet, file, list } = two();
    await sites.unlock();
    list().push({ id: 1, address: "https://shop.test/orders", store: "kept" }, { id: 2, address: "https://mail.test/", store: "kept" });
    const real = wallet.seal.getMockImplementation() as NonNullable<ReturnType<typeof wallet.seal.getMockImplementation>>;
    let go = (): void => undefined;
    wallet.seal.mockImplementationOnce(async (...given) => (await new Promise<void>((done) => (go = done)), real(...given)));
    const out = sites.signOutOf("shop.test");
    await settle();
    const locked = sites.lock();
    go();
    expect(await out).toEqual({ ok: true });
    await locked;
    expect(file()?.map((c) => c.domain)).toEqual(["mail.test"]);
    // Nor does its tab come back.
    expect(sites.waiting()).toBe(1);
    await sites.unlock();
    expect(list().map((tab) => tab.address)).toEqual(["https://mail.test/"]);
  });
  it("closes a tab of the site that emptied itself, because it can still go back", async () => {
    const { sites, list, beenOn } = two();
    await sites.unlock();
    list().push({ id: 1, address: "", store: "kept" });
    beenOn(1, "shop.test");
    expect(await sites.signOutOf("shop.test")).toEqual({ ok: true });
    expect(list()).toEqual([]);
  });
});

it("groups hosts by who owns them", () => {
  expect(siteOf("shop.com.")).not.toBe(siteOf("evil.com."));
  // Each of these belongs to somebody else, as in Chromium.
  expect(["a.github.io", "b.a.github.io", "a.web.tr", "a.id.au", "github.io", "co.uk"].map(siteOf)).toEqual(["a.github.io", "a.github.io", "a.web.tr", "a.id.au", "github.io", "co.uk"]);
  expect(["www.shop.test", ".shop.test", "a.b.shop.co.uk", "127.0.0.1", "::1", "localhost", "news.com"].map(siteOf)).toEqual(["shop.test", "shop.test", "shop.co.uk", "127.0.0.1", "::1", "localhost", "news.com"]);
});

it("a kept tab stays kept on its own site, and where the sign-in went through only if the owner chose the address", async () => {
  const { sites } = setUp([cookie(), cookie({ domain: "mail.test" })], [SHOP, { ...MAIL, through: [] }]);
  const follows = (from: string, to: string): boolean[] => [false, true].map((byLink) => sites.mayFollow(from, to, byLink));
  expect(follows("https://shop.test/", "https://shop.test/a")).toEqual([false, false]);
  await sites.unlock();
  expect(follows("https://shop.test/", "https://www.shop.test/a")).toEqual([true, true]);
  expect(follows("https://shop.test/", "https://login.test/")).toEqual([true, false]);
  expect(follows("https://login.test/", "https://shop.test/")).toEqual([true, true]);
  // Another kept site is another site.
  for (const to of ["https://mail.test/", "https://news.test/", "about:blank"]) expect(follows("https://shop.test/", to)).toEqual([false, false]);
  expect(follows("https://news.test/", "https://news.test/a")).toEqual([false, false]);
});

describe("two kept sites that sign in through the same third", () => {
  async function both() {
    const it = setUp([], []);
    it.ownSite([cookie(), cookie({ domain: "login.test", value: "third" }), cookie({ domain: "work.test" })]);
    it.visit(1, "https://shop.test/", "shop.test", "login.test", "shop.test");
    it.visit(2, "https://work.test/", "work.test", "login.test", "work.test");
    for (const id of [1, 2]) expect(await it.sites.keep(id)).toMatchObject({ kept: true });
    return it;
  }
  it("can both ask it again, and it leads to neither", async () => {
    const { sites, listed, visit } = await both();
    expect(listed()).toMatchObject([{ through: ["login.test"], asks: ["login.test"] }, { through: [], asks: ["login.test"] }]);
    const asks = (): boolean[] => ["shop", "work"].map((name) => sites.mayFollow(`https://${name}.test/`, "https://login.test/", false));
    expect([asks(), sites.mayFollow("https://work.test/", "https://login.test/", true)]).toEqual([[true, true], false]);
    // Also when it is kept itself. Then it is a site like any other, and no way into the two.
    visit(3, "https://login.test/", "login.test");
    expect(await sites.keep(3)).toMatchObject({ kept: true, also: ["shop.test", "work.test"] });
    expect(asks()).toEqual([true, true]);
    for (const name of ["shop", "work"]) expect(sites.mayFollow("https://login.test/", `https://${name}.test/`, false)).toBe(false);
  });
  it("the second takes it over when the first is signed out, without its old sign-in", async () => {
    const { sites, listed, file, store, site } = await both();
    expect(await sites.signOutOf("shop.test")).toEqual({ ok: true });
    expect([file()?.map((c) => c.domain), store().map((c) => c.domain)]).toEqual([["work.test"], ["work.test"]]);
    site([...store(), cookie({ domain: "login.test", value: "new" })]);
    await sites.lock();
    expect([listed()?.map((one) => one.through), file()?.map((c) => c.domain).sort()]).toEqual([[["login.test"]], ["login.test", "work.test"]]);
  });
});
it("signing out closes a kept tab that is only on its way to the site", async () => {
  const { sites, tabs, list, beenOn } = setUp([cookie(), cookie({ domain: "mail.test" })], [SHOP, { ...MAIL, through: [] }]);
  await sites.unlock();
  list().push({ id: 1, address: "https://mail.test/", store: "kept" }, { id: 2, address: "https://mail.test/", store: "kept" });
  beenOn(1, "mail.test");
  beenOn(2, "mail.test");
  const real = tabs.tabs;
  tabs.tabs = (store) => real(store).map((tab) => (tab.id === 1 ? { ...tab, headed: ["www.shop.test"] } : tab));
  expect(await sites.signOutOf("shop.test")).toEqual({ ok: true });
  expect(list().map((tab) => tab.id)).toEqual([2]);
});
