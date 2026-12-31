// @vitest-environment jsdom
// Noticing that somebody has signed in (D325), on a stand-in page. In a real one: `e2e/signed-in.spec.ts`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IN_PASSWORD_SCRIPT, STILL_ASKS_SCRIPT, createSignInHints } from "./sign-in-hint";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setUp({ may = async () => true }: { may?: (address: string) => Promise<boolean> } = {}) {
  const page = { at: "https://shop.test/sign-in" as string | undefined, busy: false, inPassword: true as unknown, stillAsks: false as unknown, asked: [] as string[] };
  const tab = {
    address: () => page.at,
    loading: () => page.busy,
    ask: async (script: string) => (page.asked.push(script), script === IN_PASSWORD_SCRIPT ? page.inPassword : page.stillAsks),
  };
  const changed = vi.fn();
  const hints = createSignInHints({ may, changed, now: () => Date.now() });
  const wait = (ms = 1_000) => vi.advanceTimersByTimeAsync(ms);
  return {
    page, hints, changed, wait,
    type: async () => (hints.typed(1, tab), await wait(10)),
    go: async (address: string, ms = 1_000) => ((page.at = address), hints.moved(1, tab, address, true), await wait(ms)),
    offer: () => hints.offered(1),
  };
}

describe("a sign-in", () => {
  it("is noticed once a password was typed, a lasting cookie came and the site went on", async () => {
    const it = setUp();
    await it.type();
    it.hints.cookie("shop.test", true);
    await it.go("https://www.shop.test/account");
    expect([it.offer(), it.changed.mock.calls.length]).toEqual(["shop.test", 1]);
    it.hints.answered(1);
    expect(it.offer()).toBeUndefined();
  });
  it("isn't, when one of them is missing", async () => {
    const none = setUp();
    none.page.inPassword = false;
    await none.type();
    none.hints.cookie("shop.test", true);
    await none.go("https://shop.test/account");
    const noCookie = setUp();
    await noCookie.type();
    noCookie.hints.cookie("counter.test", true);
    await noCookie.go("https://shop.test/account");
    const before = setUp();
    before.hints.cookie("shop.test", true);
    await before.wait(10);
    await before.type();
    await before.go("https://shop.test/account");
    // A form that was closed, and a counter's cookie.
    const stayed = setUp();
    await stayed.type();
    stayed.hints.cookie("shop.test", false);
    await stayed.wait();
    const elsewhere = setUp();
    await elsewhere.type();
    elsewhere.hints.cookie("shop.test", true);
    await elsewhere.go("https://bank.test/");
    expect([none, noCookie, before, stayed, elsewhere].map((one) => one.offer())).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
  it("on one page counts with a cookie that no script can have set", async () => {
    const it = setUp();
    await it.type();
    it.hints.cookie("shop.test", true);
    await it.wait();
    expect(it.offer()).toBe("shop.test");
  });
  it("waits while the site still asks for a password or a code, and while it loads", async () => {
    const it = setUp();
    it.page.stillAsks = true;
    await it.type();
    it.hints.cookie("shop.test", true);
    await it.go("https://shop.test/code");
    expect(it.offer()).toBeUndefined();
    it.page.stillAsks = false;
    it.page.busy = true;
    await it.go("https://shop.test/account");
    expect(it.offer()).toBeUndefined();
    it.page.busy = false;
    await it.go("https://shop.test/account");
    expect(it.offer()).toBe("shop.test");
  });
  it("only an answer of the right kind counts, and an old one is forgotten", async () => {
    const odd = setUp();
    odd.page.inPassword = "yes";
    await odd.type();
    odd.hints.cookie("shop.test", true);
    await odd.go("https://shop.test/account");
    const silent = setUp();
    silent.page.stillAsks = undefined;
    await silent.type();
    silent.hints.cookie("shop.test", true);
    await silent.go("https://shop.test/account");
    const old = setUp();
    await old.type();
    old.hints.cookie("shop.test", true);
    await old.wait(500);
    old.page.busy = true;
    await old.wait(11 * 60_000);
    old.page.busy = false;
    await old.go("https://shop.test/account");
    expect([odd.offer(), silent.offer(), old.offer()]).toEqual([undefined, undefined, undefined]);
  });
});

describe("the question", () => {
  const signIn = async (it: ReturnType<typeof setUp>) => {
    await it.go("https://shop.test/sign-in");
    await it.type();
    await it.wait(10);
    it.hints.cookie("shop.test", true);
    await it.go("https://shop.test/account");
  };
  it("comes once for each visit", async () => {
    const it = setUp();
    await signIn(it);
    it.hints.answered(1);
    await signIn(it);
    expect(it.offer()).toBeUndefined();
    await it.go("https://bank.test/");
    await signIn(it);
    expect(it.offer()).toBe("shop.test");
  });
  it("goes when the page is another host's, and with the tab", async () => {
    const it = setUp();
    await signIn(it);
    await it.go("https://shop.test/more");
    expect(it.offer()).toBe("shop.test");
    await it.go("https://post.shop.test/");
    expect(it.offer()).toBeUndefined();
    const gone = setUp();
    await signIn(gone);
    gone.hints.gone(1);
    expect(gone.offer()).toBeUndefined();
  });
  it("doesn't come where Studio may not ask, or when the page went on while that was found out", async () => {
    const never = setUp({ may: async () => false });
    await signIn(never);
    let say = (_: boolean): void => undefined;
    const slow = setUp({ may: () => new Promise((done) => (say = done)) });
    await signIn(slow);
    await slow.go("https://bank.test/", 10);
    say(true);
    await slow.wait();
    expect([never.offer(), slow.offer()]).toEqual([undefined, undefined]);
  });
  it("isn't thought about again and again where Studio may not ask", async () => {
    const may = vi.fn(async () => false);
    const it = setUp({ may });
    await signIn(it);
    for (let n = 0; n < 20; n += 1) (it.hints.cookie("shop.test", true), await it.wait(700));
    expect(may).toHaveBeenCalledTimes(1);
  });
  it("a page that keeps setting cookies isn't asked on and on, and one nobody typed in is never asked", async () => {
    const it = setUp();
    it.hints.cookie("shop.test", true);
    await it.wait();
    expect(it.page.asked).toEqual([]);
    it.page.stillAsks = true;
    await it.type();
    for (let n = 0; n < 400; n += 1) (it.hints.cookie("shop.test", true), await it.wait(200));
    expect(it.page.asked.length).toBeLessThan(40);
  });
});

describe("what the page is asked", () => {
  const run = (script: string): unknown => window.eval(script);
  beforeEach(() => {
    Element.prototype.checkVisibility = () => true;
    Element.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 100, 20);
  });
  it("whether the keyboard is in a password field: yes or no, never what is in it", () => {
    document.body.innerHTML = `<input id="name"><input id="p" type="password" value="made-up"><input id="shown" type="text" name="password"><div id="host"></div>`;
    const at = (id: string): unknown => (document.getElementById(id)?.focus(), run(IN_PASSWORD_SCRIPT));
    expect([at("name"), at("p"), at("shown")]).toEqual([false, true, true]);
    const inside = document.getElementById("host")?.attachShadow({ mode: "open" });
    if (inside !== undefined) inside.innerHTML = `<input type="password">`;
    inside?.querySelector("input")?.focus();
    expect(run(IN_PASSWORD_SCRIPT)).toBe(true);
    expect(`${IN_PASSWORD_SCRIPT}${STILL_ASKS_SCRIPT}`).not.toMatch(/\.value|innerText|textContent/);
  });
  it("whether it still asks for a password or a code", () => {
    const asks = (html: string): unknown => ((document.body.innerHTML = html), run(STILL_ASKS_SCRIPT));
    expect([asks("<h1>Hello</h1><input name=q>"), asks("<input type=password>"), asks("<input autocomplete=one-time-code>"), asks("<input name=otp>"), asks("<input type=hidden name=otp>")]).toEqual([false, true, true, true, false]);
  });
});
