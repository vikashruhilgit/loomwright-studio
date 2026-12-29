// The sites the owner stays signed in to and their lock (D252, D263), on stand-in tabs, stores and wallet, with made-up cookies. The real
// ones are in `e2e/signed-in.spec.ts`; the real wallet's own tests are `electron/wallet/helper.test.ts`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WalletAnswer, WalletHelper } from "../wallet/helper";
import { sameCookie } from "./cookie-jar";
import type { JarCookie } from "./cookie-jar";
import type { TabStore, Visit } from "./owner-browser";
import { createSignedInSites, packed, siteOf } from "./signed-in";

const MINUTE = 60_000;
const cookie = (more: Partial<JarCookie> = {}): JarCookie => ({ name: "sign-in", value: "made-up", domain: "shop.test", path: "/", secure: true, httpOnly: true, sameSite: "Lax", session: false, expires: 4e9, ...more });
const SHOP = { name: "shop.test", site: "shop.test", through: ["login.test"], since: "2026-12-01T10:00:00.000Z", address: "https://shop.test/" };
const MAIL = { name: "mail.test", site: "mail.test", through: ["login.test"], since: "2026-12-02T10:00:00.000Z", address: "https://mail.test/in" };

/** A store as the jar shows it, and what was asked of it. */
function jarOf(name: string, did: string[]) {
  let held: JarCookie[] = [];
  let tell = (): void => undefined;
  const at = (c: JarCookie): string => c.domain.replace(/^\./, "");
  const jar = {
    all: vi.fn(async (): Promise<readonly JarCookie[]> => held),
    put: vi.fn(async (cookies: readonly JarCookie[]) => {
      const taken = cookies.filter((c) => c.name !== "bad");
      held = [...held.filter((c) => !taken.some((other) => sameCookie(other) === sameCookie(c))), ...taken];
      if (taken.length > 0) tell();
      return taken.length;
    }),
    clear: vi.fn(async (origins: readonly string[]) => {
      did.push(`${name} clears`);
      const sites = origins.map((origin) => siteOf(new URL(origin).hostname));
      held = held.filter((c) => !sites.includes(siteOf(at(c))));
      tell();
    }),
    empty: vi.fn(async () => {
      held = [];
      did.push(`${name} empties`);
    }),
    onChange: (listener: () => void) => void (tell = listener),
  };
  return { jar, held: () => held, site: (given: JarCookie[]): void => ((held = given), tell()) };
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
  const kept = jarOf("kept", did);
  const own = jarOf("own", did);
  let list: { id: number; address: string; store: TabStore; waiting?: true }[] = [];
  const been = new Map<number, ReadonlyMap<string, Visit> | undefined>();
  const origins: Record<TabStore, readonly string[] | undefined> = { own: [], kept: [] };
  let heard = false;
  const tabs = {
    act: vi.fn(),
    tabs: (store: TabStore) => list.filter((tab) => tab.store === store).map(({ id, address }) => ({ id, address })),
    visits: (id: number) => been.get(id),
    origins: (store: TabStore) => origins[store],
    emptied: vi.fn(),
    end: vi.fn((store: TabStore) => {
      list = list.filter((tab) => tab.store !== store);
      did.push(`${store} ends`);
    }),
    move: vi.fn((id: number, into: TabStore) => {
      list = list.map((tab) => (tab.id === id ? { ...tab, store: into } : tab));
      did.push(`tab ${id} moves`);
    }),
    wait: vi.fn((address: string) => (list.push({ id: list.length + 100, address, store: sites.storeFor(address), waiting: true }), list.length + 99)),
    close: vi.fn((ids: readonly number[]) => {
      list = list.filter((tab) => !ids.includes(tab.id));
      did.push(`tabs ${ids.join()} close`);
    }),
    heard: () => heard,
  };
  const publicBrowser = { clearProfile: vi.fn(async () => undefined) };
  const sites = createSignedInSites({ tabs, jars: { own: own.jar, kept: kept.jar }, publicBrowser, wallet, on });
  /** An ordinary tab that was on these hosts one after another. */
  const visit = (id: number, address: string, ...hosts: string[]): void => {
    list.push({ id, address, store: "own" });
    const turns = new Map<string, Visit>();
    hosts.forEach((host, turn) => turns.set(host, { first: turns.get(host)?.first ?? turn, last: turn }));
    been.set(id, turns);
  };
  return {
    sites, wallet, tabs, publicBrowser, did, visit, origins,
    jar: kept.jar, own: own.jar, site: kept.site, ownSite: own.site, store: kept.held, ownStore: own.held,
    list: () => list,
    go: (id: number, address: string): void => void (list = list.map((tab) => (tab.id === id ? { ...tab, address } : tab))),
    hear: (on: boolean): void => void (heard = on),
    file: () => (file === undefined ? undefined : (JSON.parse(file) as { cookies: JarCookie[] }).cookies),
    listed: () => (file === undefined ? undefined : (JSON.parse(file) as { sites: (typeof SHOP)[] }).sites),
  };
}
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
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
    expect(sites.sites()).toEqual([{ name: "shop.test", since: SHOP.since }]);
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
    jar.put.mockImplementationOnce((c) => new Promise((done) => (going = () => (store().push(...c), done(1)))));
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
  it("tries again to empty a store that would not, and doesn't open over what was left", async () => {
    const { sites, jar, store, site } = setUp();
    await sites.unlock();
    jar.empty.mockRejectedValueOnce(new Error("made-up"));
    site([cookie({ name: "left" })]);
    await sites.lock();
    expect(store()).toHaveLength(1);
    jar.empty.mockRejectedValueOnce(new Error("made-up"));
    expect(await sites.unlock()).toEqual({ ok: false, why: "failed" });
    await sites.lock();
    expect(store()).toEqual([]);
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
    expect(await stuck).toEqual({ ok: false, why: "failed" });
    expect(sites.locked()).toBe(true);
    expect(await sites.unlock()).toEqual({ ok: true });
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
    expect(await sites.keep(1)).toBe("saved");
    // What the tab was on before the shop is no part of it, nor is what is tied to that.
    expect(store().map((c) => [c.name, c.domain])).toEqual([["sign-in", "shop.test"], ["short", "shop.test"], ["sign-in", ".login.test"]]);
    expect(file()?.map((c) => c.domain)).toEqual(["shop.test", ".login.test"]);
    expect(ownStore().map((c) => c.domain)).toEqual([".login.test", "news.test"]);
    expect(list().map((tab) => tab.store)).toEqual(["kept", "kept", "own"]);
    expect(did.indexOf("tab 2 moves")).toBeLessThan(did.indexOf("own clears"));
    expect(listed()).toMatchObject([{ name: "shop.test", site: "shop.test", through: ["login.test"], address: "https://www.shop.test/account" }]);
    expect(sites.sites()).toMatchObject([{ name: "shop.test" }]);
  });
  it("asks for the finger first when others are saved, and keeps those", async () => {
    const { sites, wallet, file } = atShop([cookie({ domain: "mail.test" })], [MAIL]);
    expect(await sites.keep(1)).toBe("saved");
    expect(wallet.open).toHaveBeenCalledTimes(1);
    expect(new Set(file()?.map((c) => c.domain))).toEqual(new Set(["mail.test", "shop.test", ".login.test"]));
  });
  it("leaves the tab and its store as they are whenever it can't", async () => {
    const cases: [string, (it: ReturnType<typeof setUp>) => void][] = [
      ["no-finger", ({ wallet }) => wallet.state.mockResolvedValue({ ready: false, why: "unavailable", items: [] })],
      ["locked", ({ wallet }) => wallet.open.mockResolvedValue({ ok: false, why: "cancelled" })],
      ["not-lasting", ({ ownSite }) => ownSite([cookie({ session: true, expires: -1 }), cookie({ domain: ".login.test" })])],
      ["moved", ({ wallet, go }) => wallet.open.mockImplementation(async () => (go(1, "https://other.test/"), { ok: false, why: "missing" }))],
      ["moved", ({ jar, go }) => jar.all.mockImplementationOnce(async () => (go(1, "https://other.test/"), [cookie(), cookie({ name: "short" }), cookie({ domain: ".login.test" })]))],
      ["failed", ({ jar }) => jar.put.mockResolvedValue(0)],
      ["failed", ({ own }) => own.all.mockRejectedValue(new Error("made-up"))],
    ];
    for (const [said, change] of cases) {
      const it = atShop();
      change(it);
      const before = it.ownStore();
      expect(await it.sites.keep(1), said).toBe(said);
      expect([it.ownStore(), it.list()[0]?.store, it.sites.sites(), it.file(), it.store()], said).toEqual([before, "own", [], undefined, []]);
    }
  });
  it("is refused for an empty tab, a kept one, and where this Studio doesn't offer it", async () => {
    const { sites, list } = setUp();
    list().push({ id: 5, address: "https://shop.test/", store: "kept" });
    expect([await sites.keep(4), await sites.keep(5)]).toEqual(["failed", "failed"]);
    const off = atShop(undefined, [], false);
    expect([await off.sites.keep(1), await off.sites.unlock(), await off.sites.look()]).toEqual(["off", { ok: false, why: "unavailable" }, { ready: false, saved: false }]);
    expect([off.wallet.state, off.wallet.open, off.own.all, off.jar.empty].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });
  it("says when it isn't saved, and can save again", async () => {
    const { sites, wallet, list, file } = atShop();
    wallet.seal.mockResolvedValueOnce({ ok: false, why: "failed" });
    expect(await sites.keep(1)).toBe("not-saved");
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
    expect([await kept, list()[0]?.store, sites.locked(), file()]).toEqual(["locked", "own", true, undefined]);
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

describe("signing out of one site", () => {
  const two = () => setUp([cookie(), cookie({ domain: "mail.test" }), cookie({ domain: ".login.test" })], [SHOP, MAIL]);

  it("closes its tabs, writes the file before it clears, and leaves the others alone", async () => {
    const { sites, list, did, file, listed, store } = two();
    await sites.unlock();
    list().push({ id: 1, address: "https://www.shop.test/", store: "kept" }, { id: 2, address: "https://mail.test/", store: "kept" }, { id: 3, address: "https://shop.test/", store: "own" });
    did.length = 0;
    expect(await sites.signOutOf("shop.test")).toEqual({ ok: true });
    expect(did).toEqual(["seal", "tabs 1 close", "kept clears"]);
    expect(list().map((tab) => tab.id)).toEqual([2, 3]);
    // Both went through the same one to sign in.
    for (const cookies of [file(), store()]) expect(cookies?.map((c) => c.domain)).toEqual(["mail.test", ".login.test"]);
    expect([listed()?.map((one) => one.name), sites.locked(), sites.storeFor("https://shop.test/")]).toEqual([["mail.test"], false, "own"]);
  });
  it("takes along what only this site went through", async () => {
    const { sites, store } = setUp([cookie(), cookie({ domain: "mail.test" }), cookie({ domain: ".login.test" })], [SHOP, { ...MAIL, through: [] }]);
    await sites.unlock();
    await sites.signOutOf("shop.test");
    expect(store().map((c) => c.domain)).toEqual(["mail.test"]);
  });
  it("locks when it can't be sure that the store is clear, and the others are in the file", async () => {
    const unsure: ((it: ReturnType<typeof setUp>) => void)[] = [({ jar }) => jar.clear.mockResolvedValue(undefined), ({ jar }) => jar.clear.mockRejectedValue(new Error("made-up")), ({ origins }) => void (origins.kept = undefined)];
    for (const change of unsure) {
      const it = two();
      await it.sites.unlock();
      change(it);
      expect(await it.sites.signOutOf("shop.test")).toEqual({ ok: true });
      expect([it.sites.locked(), it.store(), it.file()?.map((c) => c.domain)]).toEqual([true, [], ["mail.test", ".login.test"]]);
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
    const { sites, wallet, file } = two();
    await sites.unlock();
    const real = wallet.seal.getMockImplementation() as NonNullable<ReturnType<typeof wallet.seal.getMockImplementation>>;
    let go = (): void => undefined;
    wallet.seal.mockImplementationOnce(async (...given) => (await new Promise<void>((done) => (go = done)), real(...given)));
    const out = sites.signOutOf("shop.test");
    await settle();
    const locked = sites.lock();
    go();
    expect(await out).toEqual({ ok: true });
    await locked;
    expect(file()?.map((c) => c.domain)).toEqual(["mail.test", ".login.test"]);
  });
});

it("groups hosts by who owns them", () => {
  expect(["www.shop.test", ".shop.test", "a.b.shop.co.uk", "127.0.0.1", "::1", "localhost", "news.com"].map(siteOf)).toEqual(["shop.test", "shop.test", "shop.co.uk", "127.0.0.1", "::1", "localhost", "news.com"]);
});
