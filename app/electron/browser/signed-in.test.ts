// The lock of the signed-in sites (D247), on a stand-in browser, store and wallet, with made-up cookies. The real store and
// browser are in `e2e/signed-in.spec.ts`; the real wallet's own tests are `electron/wallet/helper.test.ts`.
import type { Cookie } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WalletAnswer } from "../wallet/helper";
import type { StudioBrowser } from "./browser";
import { createSignedInSites, packed } from "./signed-in";

const MINUTE = 60_000;
const cookie = (more: Partial<Cookie> = {}): Cookie => ({ name: "sign-in", value: "made-up", domain: "shop.test", hostOnly: true, path: "/", secure: true, httpOnly: true, sameSite: "lax", expirationDate: 4e9, ...more });
const page = { ok: true, value: { address: "https://shop.test/", title: "", status: 200 } } as const;

function setUp(saved?: readonly Cookie[]) {
  const did: string[] = [];
  let store: Cookie[] = [];
  let tell = (): void => undefined;
  let file = saved === undefined ? undefined : JSON.stringify({ version: 1, cookies: saved });
  const wallet = {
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
  const browser = {
    open: vi.fn(async () => page),
    read: vi.fn(async () => page),
    stop: vi.fn(() => void did.push("stop")),
    clearProfile: vi.fn(async () => {
      store = [];
      did.push("clear");
    }),
  };
  const publicBrowser = { clearProfile: vi.fn(async () => undefined) };
  const cookies = {
    get: vi.fn(async () => store),
    set: vi.fn(async (c: object) => {
      if ((c as Cookie).name === "bad") throw new Error("made-up");
      store.push(c as Cookie);
      tell();
    }),
    onChange: (listener: () => void) => (tell = listener),
  };
  const sites = createSignedInSites({ browser: browser as unknown as StudioBrowser, publicBrowser, cookies: () => cookies, wallet });
  const site = (given: Cookie[]): void => {
    store = given;
    tell();
  };
  return { sites, wallet, browser, publicBrowser, cookies, did, site, store: () => store, file: () => (file === undefined ? undefined : (JSON.parse(file) as { cookies: Cookie[] }).cookies) };
}
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("while it is locked", () => {
  it("opens nothing and starts nothing", async () => {
    const { sites, browser, cookies } = setUp([cookie()]);
    expect(sites.locked()).toBe(true);
    expect(await sites.browser.open("https://shop.test/")).toMatchObject({ ok: false, reason: "stopped" });
    expect(sites.browser.show({} as never, {} as never)).toMatchObject({ ok: false, reason: "stopped" });
    await sites.lock();
    expect([browser.open, browser.clearProfile, cookies.get, cookies.set].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });
  it.each(["refused", "cancelled", "unavailable", "failed", "locked_out"] as const)("stays so when the wallet says %s", async (why) => {
    const { sites, wallet, cookies } = setUp([cookie()]);
    wallet.open.mockResolvedValue({ ok: false, why });
    expect(await sites.unlock()).toEqual({ ok: false, why });
    expect([sites.locked(), cookies.set.mock.calls.length, wallet.remove.mock.calls.length]).toEqual([true, 0, 0]);
  });
  it("stays so when the file is of another version", async () => {
    const { sites, wallet } = setUp();
    wallet.open.mockResolvedValue({ ok: true, secrets: [Buffer.from('{"version":2,"cookies":[]}')] });
    expect(await sites.unlock()).toEqual({ ok: false, why: "failed" });
    expect(sites.locked()).toBe(true);
  });
});

describe("unlocking", () => {
  it("brings the cookies back as they were, asks once, and drops one that isn't taken", async () => {
    const { sites, wallet, cookies } = setUp([cookie(), cookie({ name: "bad" }), cookie({ domain: ".shop.test", hostOnly: false, secure: false, path: "/a" })]);
    expect(await Promise.all([sites.unlock(), sites.unlock()])).toEqual([{ ok: true }, { ok: true }]);
    expect(wallet.open).toHaveBeenCalledTimes(1);
    expect(cookies.set.mock.calls[0]?.[0]).toEqual({ url: "https://shop.test/", name: "sign-in", value: "made-up", path: "/", secure: true, httpOnly: true, sameSite: "lax", expirationDate: 4e9 });
    expect(cookies.set.mock.calls[2]?.[0]).toMatchObject({ url: "http://shop.test/a", domain: ".shop.test" });
    expect(await sites.browser.open("https://shop.test/")).toEqual(page);
  });
  it("overwrites what it was given", async () => {
    const { sites, wallet } = setUp();
    const secret = Buffer.from('{"version":1,"cookies":[]}');
    wallet.open.mockResolvedValue({ ok: true, secrets: [secret] });
    await sites.unlock();
    expect(secret.every((byte) => byte === 0)).toBe(true);
  });
  it("is undone by a lock that comes while the owner is asked, or while the cookies go in", async () => {
    const { sites, wallet, cookies, store } = setUp([cookie()]);
    let touch = (_: WalletAnswer<{ secrets: Buffer[] }>): void => undefined;
    wallet.open.mockReturnValueOnce(new Promise((done) => (touch = done)));
    const first = sites.unlock();
    await settle();
    const locked = sites.lock();
    touch({ ok: true, secrets: [Buffer.from(JSON.stringify({ version: 1, cookies: [cookie()] }))] });
    expect(await first).toEqual({ ok: false, why: "cancelled" });
    await locked;
    expect(cookies.set).not.toHaveBeenCalled();

    let going = (): void => undefined;
    cookies.set.mockImplementationOnce((c) => new Promise((done) => (going = () => (store().push(c as Cookie), done(undefined)))));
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
  it("closes the page at once, then empties the store, then saves the lasting cookies only", async () => {
    const { sites, did, site, file, store, wallet } = setUp();
    await sites.unlock();
    const { expirationDate: _, ...short } = cookie({ name: "until-closed" });
    site([cookie(), short]);
    did.length = 0;
    const done = sites.lock();
    expect([did, sites.locked(), wallet.lock.mock.calls.length]).toEqual([["stop"], true, 1]);
    await done;
    expect(did).toEqual(["stop", "clear", "seal"]);
    expect([store(), file()?.map((c) => c.name)]).toEqual([[], ["sign-in"]]);
  });
  it("empties the store even when the cookies can't be read, and keeps the older file", async () => {
    const { sites, did, site, cookies, file, store } = setUp([cookie({ value: "older" })]);
    await sites.unlock();
    site([cookie()]);
    cookies.get.mockRejectedValue(new Error("made-up"));
    did.length = 0;
    await sites.lock();
    expect([did, store(), file()?.[0]?.value]).toEqual([["stop", "clear"], [], "older"]);
  });
  it("tries again to empty a store that would not, and doesn't open over what was left", async () => {
    const { sites, browser, store, site } = setUp();
    await sites.unlock();
    browser.clearProfile.mockRejectedValueOnce(new Error("made-up"));
    site([cookie({ name: "left" })]);
    await sites.lock();
    expect(store()).toHaveLength(1);
    browser.clearProfile.mockRejectedValueOnce(new Error("made-up"));
    expect(await sites.unlock()).toEqual({ ok: false, why: "failed" });
    await sites.lock();
    expect(store()).toEqual([]);
  });
  it("comes five minutes after the last use, and a page that changes by itself is no use", async () => {
    const { sites, site } = setUp();
    await sites.unlock();
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    await sites.browser.read();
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
  it("hands out nothing that arrives after it", async () => {
    const { sites, browser } = setUp();
    await sites.unlock();
    let answer = (_: typeof page): void => undefined;
    browser.read.mockReturnValueOnce(new Promise((done) => (answer = done)));
    const read = sites.browser.read();
    void sites.lock();
    answer(page);
    expect(await read).toMatchObject({ ok: false, reason: "stopped" });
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
});

describe("when something under it fails", () => {
  it("empties the store at once although the helper hangs on a save", async () => {
    const { sites, wallet, site, store } = setUp();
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
    const { sites, site, file, cookies } = setUp([cookie({ value: "good" })]);
    await sites.unlock();
    site([]);
    sites.lost();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect([sites.locked(), file()?.[0]?.value]).toEqual([true, "good"]);
    cookies.set.mockRejectedValue(new Error("made-up"));
    expect(await sites.unlock()).toEqual({ ok: false, why: "failed" });
    expect(file()?.[0]?.value).toBe("good");
  });
  it("signs out without a queue of saves in front, although the helper hangs", async () => {
    const { sites, wallet, site } = setUp();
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
    const { sites, browser, site, file, cookies } = setUp([cookie()]);
    await sites.unlock();
    site([cookie({ value: "newer" })]);
    cookies.get.mockReturnValueOnce(new Promise(() => undefined));
    const locked = sites.lock();
    const out = sites.signOutOfEverything();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await out).toEqual({ ok: true });
    await locked;
    expect(file()).toBeUndefined();
    browser.clearProfile.mockReturnValueOnce(new Promise(() => undefined));
    const stuck = sites.unlock();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await stuck).toEqual({ ok: false, why: "failed" });
    expect(sites.locked()).toBe(true);
    expect(await sites.unlock()).toEqual({ ok: true });
  });
  it("never says that it signed out when the emptying gave no answer", async () => {
    const { sites, browser, file } = setUp([cookie()]);
    browser.clearProfile.mockReturnValueOnce(new Promise(() => undefined));
    const out = sites.signOutOfEverything();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([await out, file(), sites.locked()]).toEqual([{ ok: false, why: "failed" }, undefined, true]);
    expect(await sites.signOutOfEverything()).toEqual({ ok: true });
  });
  it("writes nothing that it read from a store lost during a lock or an unlock", async () => {
    const { sites, site, file, cookies } = setUp([cookie({ value: "good" })]);
    await sites.unlock();
    site([cookie({ value: "newer" })]);
    let answer = (_: Cookie[]): void => undefined;
    cookies.get.mockReturnValueOnce(new Promise((done) => (answer = done)));
    const locked = sites.lock();
    await settle();
    sites.lost();
    answer([]);
    await locked;
    expect(file()?.[0]?.value).toBe("good");
    cookies.set.mockImplementationOnce(async () => sites.lost());
    expect(await sites.unlock()).toEqual({ ok: false, why: "cancelled" });
    expect([sites.locked(), file()?.[0]?.value]).toEqual([true, "good"]);
  });
  it("leaves out the largest site when it is too much for one file, under all its names", () => {
    const flood = Array.from({ length: 40 }, (_, i) => cookie({ name: `n${i}`, domain: `s${i}.flood.test`, value: "x".repeat(200) }));
    const mine = [cookie(), cookie({ domain: ".shop.co.uk" })];
    const { cookies } = JSON.parse(packed([...flood, ...mine], 4_000).toString()) as { cookies: Cookie[] };
    expect(cookies.map((c) => c.domain).sort()).toEqual([".shop.co.uk", "shop.test"]);
    expect(packed([...flood, ...mine], 4_000).length).toBeLessThanOrEqual(4_000);
  });
});

describe("Sign out of everything", () => {
  it("works while locked, asks nobody, and clears both browsers and the file", async () => {
    const { sites, wallet, browser, publicBrowser, file } = setUp([cookie()]);
    expect(await sites.signOutOfEverything()).toEqual({ ok: true });
    expect(wallet.open).not.toHaveBeenCalled();
    expect([browser.clearProfile.mock.calls.length, publicBrowser.clearProfile.mock.calls.length, file()]).toEqual([1, 1, undefined]);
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
    const { sites, wallet, browser, publicBrowser } = setUp([cookie()]);
    browser.clearProfile.mockRejectedValueOnce(new Error("made-up"));
    expect(await sites.signOutOfEverything()).toEqual({ ok: false, why: "failed" });
    expect([publicBrowser.clearProfile.mock.calls.length, wallet.remove.mock.calls.length]).toEqual([1, 1]);
    wallet.remove.mockResolvedValueOnce({ ok: false, why: "unavailable" });
    expect(await sites.signOutOfEverything()).toEqual({ ok: false, why: "unavailable" });
  });
});
