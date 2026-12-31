// @vitest-environment jsdom
// Noticing that somebody has signed in (D325), on a stand-in page. In a real one: `e2e/signed-in.spec.ts`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IN_PASSWORD_SCRIPT, READ_AT_SPACE_SCRIPT, READ_SCRIPT, STILL_ASKS_SCRIPT, createSignInHints } from "./sign-in-hint";
import { readTyped } from "./typed-login";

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

describe("the login that was typed", () => {
  const PASSWORD = "made-up";
  const bytesOf = (text: string): number[] => [...Buffer.from(text)];
  function reading({ mayRead = async () => true, wants = () => true, may = async () => true }: { mayRead?: (address: string) => Promise<boolean>; wants?: (login: { site: string; username: string }) => boolean; may?: () => Promise<boolean> } = {}) {
    const page = { at: "https://shop.test/sign-in", inPassword: true, stillAsks: false, fields: ["https://shop.test", "ada", bytesOf(PASSWORD)] as unknown, reads: 0, loads: false, slow: undefined as Promise<void> | undefined };
    const answers: number[][] = [];
    const tab = {
      address: () => page.at,
      loading: () => page.loads,
      ask: async (script: string): Promise<unknown> => {
        if (script === IN_PASSWORD_SCRIPT) return page.inPassword;
        if (script === STILL_ASKS_SCRIPT) return page.stillAsks;
        page.reads += 1;
        const said = structuredClone(page.fields);
        if (Array.isArray(said) && Array.isArray(said[2])) answers.push(said[2] as number[]);
        await page.slow;
        return said;
      },
    };
    const changed = vi.fn();
    const hints = createSignInHints({ may, mayRead, wants, changed, now: () => Date.now() });
    const wait = (ms = 1_000) => vi.advanceTimersByTimeAsync(ms);
    const it = {
      page, tab, hints, changed, wait, answers,
      key: async (key: string, ms = 400) => (hints.typed(1, tab, key), await wait(ms)),
      click: async () => (hints.pressed(1, tab), await wait(10)),
      go: async (address: string) => ((page.at = address), hints.moved(1, tab, address, true), await wait()),
      signIn: async (how: "key" | "click" = "key") => {
        await it.key("x");
        await (how === "key" ? it.key("Enter") : it.click());
        hints.cookie("shop.test", true);
        await it.go("https://shop.test/account");
      },
      take: () => hints.take(1, "shop.test"),
    };
    return it;
  }

  it("is read when the form is sent off, with Enter or the mouse, and waits for the question", async () => {
    for (const how of ["key", "click"] as const) {
      const it = reading();
      await it.signIn(how);
      expect([it.page.reads, it.hints.offered(1), it.hints.login(1)]).toEqual([1, "shop.test", { site: "https://shop.test", username: "ada" }]);
      const login = it.take();
      expect([login?.password.toString(), it.hints.login(1), it.take()]).toEqual([PASSWORD, undefined, undefined]);
    }
  });
  it("isn't read while the owner types, nor before they were in a password field", async () => {
    const it = reading();
    for (const key of ["a", "b", "Tab", "c"]) await it.key(key);
    expect(it.page.reads).toBe(0);
    const before = reading();
    before.page.inPassword = false;
    await before.key("Enter");
    await before.click();
    expect(before.page.reads).toBe(0);
  });
  it("isn't read where Studio may not, and nobody is asked again there for each key", async () => {
    const mayRead = vi.fn(async () => false);
    const it = reading({ mayRead });
    await it.signIn();
    expect([it.page.reads, it.hints.offered(1), it.hints.login(1), mayRead.mock.calls]).toEqual([0, "shop.test", undefined, [["https://shop.test/sign-in"]]]);
    const plain = reading();
    plain.page.at = "http://shop.test/sign-in";
    await plain.key("x");
    await plain.key("Enter");
    expect(plain.page.reads).toBe(0);
  });
  it("isn't read at another address than the one that was asked about", async () => {
    const it = reading();
    await it.key("x");
    it.page.at = "https://shop.test:8443/sign-in";
    await it.click();
    expect(it.page.reads).toBe(0);
  });
  it("doesn't count when the owner says Never for the site while the page is still answering and has already gone on", async () => {
    const it = reading();
    await it.key("x");
    let answer = (): void => undefined;
    it.page.slow = new Promise((done) => (answer = done));
    await it.key("Enter");
    it.hints.cookie("shop.test", true);
    await it.go("https://shop.test/account");
    it.hints.forget("shop.test");
    answer();
    await it.wait(10);
    expect([it.hints.offered(1), it.hints.login(1), it.take()]).toEqual(["shop.test", undefined, undefined]);
  });
  it("isn't read when a lock comes while the page still says where the keyboard is", async () => {
    const it = reading();
    it.hints.typed(1, it.tab, "Enter");
    it.hints.forget();
    await it.wait();
    expect(it.page.reads).toBe(0);
    await it.key("x");
    await it.key("Enter");
    expect(it.page.reads).toBe(1);
  });
  it("isn't read from the next page, when it takes a while to find out whether it may be, nor while a page loads", async () => {
    let may = (_yes: boolean): void => undefined;
    const it = reading({ mayRead: () => new Promise((done) => (may = done)) });
    await it.key("x");
    await it.click();
    it.hints.moved(1, it.tab, "https://shop.test/sign-in", true);
    may(true);
    await it.wait();
    expect(it.page.reads).toBe(0);
    const loads = reading();
    await loads.key("x");
    loads.page.loads = true;
    await loads.click();
    expect(loads.page.reads).toBe(0);
  });
  it("counts when it was pasted and sent off at once", async () => {
    const it = reading();
    await it.key("v", 50);
    await it.key("Enter");
    it.hints.cookie("shop.test", true);
    await it.go("https://shop.test/account");
    expect(it.take()?.password.toString()).toBe(PASSWORD);
  });
  it("is overwritten as soon as no question can come of it", async () => {
    const ends: Record<string, (it: ReturnType<typeof reading>) => Promise<unknown> | void> = {
      "another site": (it) => it.go("https://bank.test/"),
      "the tab closes": (it) => it.hints.gone(1),
      "another key in a password field": (it) => it.key("x"),
      "a lock": (it) => it.hints.forget(),
      "never for this site": (it) => it.hints.forget("shop.test"),
      "ten minutes": (it) => it.wait(10 * 60_000),
    };
    for (const [name, end] of Object.entries(ends)) {
      const filled: Buffer[] = [];
      const alloc = vi.spyOn(Buffer, "alloc").mockImplementation((size) => (filled.push(Buffer.from(new Uint8Array(size))), filled.at(-1) as Buffer) as never);
      const it = reading();
      await it.key("x");
      await it.key("Enter");
      alloc.mockRestore();
      expect([name, filled.map(String)]).toEqual([name, [PASSWORD]]);
      await end(it);
      expect([name, filled.every((secret) => secret.every((byte) => byte === 0))]).toEqual([name, true]);
    }
  });
  it("is overwritten with the answer to the question, and when the question goes with the page", async () => {
    for (const end of [(it: ReturnType<typeof reading>) => it.hints.answered(1), (it: ReturnType<typeof reading>) => it.go("https://post.shop.test/")]) {
      const it = reading();
      await it.signIn();
      await end(it);
      expect([it.hints.offered(1), it.hints.login(1), it.take()]).toEqual([undefined, undefined, undefined]);
    }
  });
  it("goes from the question by itself, which stays", async () => {
    const it = reading();
    await it.signIn();
    it.changed.mockClear();
    await it.wait(10 * 60_000);
    expect([it.hints.offered(1), it.hints.login(1), it.changed.mock.calls.length]).toEqual(["shop.test", undefined, 1]);
  });
  it("doesn't count when it comes after the owner's no, a lock, or the way to another site", async () => {
    for (const end of [(it: ReturnType<typeof reading>) => it.hints.forget("shop.test"), (it: ReturnType<typeof reading>) => it.hints.forget(), (it: ReturnType<typeof reading>) => void (it.page.at = "https://bank.test/"), (it: ReturnType<typeof reading>) => it.hints.gone(1)]) {
      const it = reading();
      let now = (): void => undefined;
      it.page.slow = new Promise((done) => (now = done));
      await it.key("x");
      await it.key("Enter", 10);
      end(it);
      now();
      await it.wait(10);
      expect([it.page.reads, it.hints.take(1, "shop.test"), it.answers.every((bytes) => bytes.every((byte) => byte === 0))]).toEqual([1, undefined, true]);
      it.page.at = "https://shop.test/sign-in";
      it.hints.cookie("shop.test", true);
      await it.go("https://shop.test/account");
      expect(it.hints.login(1)).toBeUndefined();
    }
  });
  it("isn't offered when it is saved already, nor handed over for another site", async () => {
    const saved = reading({ wants: ({ site, username }) => site !== "https://shop.test" || username !== "ada" });
    await saved.signIn();
    expect([saved.hints.offered(1), saved.hints.login(1), saved.take()]).toEqual(["shop.test", undefined, undefined]);
    const it = reading();
    await it.signIn();
    expect([it.hints.take(1, "bank.test"), it.hints.take(2, "shop.test"), it.hints.login(1)?.username]).toEqual([undefined, undefined, "ada"]);
  });
  it("must be what a page can have answered", () => {
    const bytes = bytesOf(PASSWORD);
    const read = (answer: unknown, at = "https://shop.test") => readTyped(structuredClone(answer), at);
    expect(read(["https://shop.test", "", bytes])).toEqual({ site: "https://shop.test", username: "", password: Buffer.from(PASSWORD) });
    for (const wrong of [undefined, null, "x", [], ["https://bank.test", "ada", bytes], ["https://shop.test", 1, bytes], ["https://shop.test", "a\nb", bytes], ["https://shop.test", "a".repeat(321), bytes], ["https://shop.test", "ada", []], ["https://shop.test", "ada", "made-up"], ["https://shop.test", "ada", [256]], ["https://shop.test", "ada", [0.5]], ["https://shop.test", "ada", [0]], ["https://shop.test", "ada", [0xff]], ["https://shop.test", "ada", Array(1_025).fill(97)]]) expect(read(wrong)).toBeUndefined();
    expect(read(["http://shop.test", "ada", bytes], "http://shop.test")).toBeUndefined();
    const given = [...bytes];
    readTyped(["https://shop.test", "ada", given], "https://shop.test");
    expect(given.every((byte) => byte === 0)).toBe(true);
  });
});

describe("what the page is asked", () => {
  it("the username and the password that belong together", () => {
    // jsdom has neither.
    vi.stubGlobal("TextEncoder", TextEncoder);
    const read = (html: string, focus?: string, script = READ_SCRIPT): unknown => {
      document.body.innerHTML = html;
      if (focus !== undefined) document.getElementById(focus)?.focus();
      const said = run(script) as [string, string, number[]] | null;
      return said === null ? null : [said[1], Buffer.from(said[2]).toString()];
    };
    expect(read(`<input type=search value=boots><form><input value=ada><input type=password value=one></form>`)).toEqual(["ada", "one"]);
    expect(read(`<form><input type=email value=ada@post.test><input value=blue placeholder=colour><input type=password value=one></form>`)).toEqual(["ada@post.test", "one"]);
    // The name was asked for on the page before, and stands here for whoever saves it.
    expect(read(`<form><input type=password value=one><input autocomplete=username value=ada></form>`)).toEqual(["ada", "one"]);
    expect(read(`<form><input type=password value=one></form><form><input value=ada></form>`)).toEqual(["", "one"]);
    expect(read(`<form><input value=ada><input type=password value=old><input type=password value=new><input type=password value=new></form>`)).toEqual(["ada", "new"]);
    expect(read(`<form><input value=ada><input type=password value=one></form><form><input value=bea><input type=password id=here value=two></form>`, "here")).toEqual(["bea", "two"]);
    expect(read(`<form><input value=ada><input name=otp value=123><input type=password value="pä 1"></form>`)).toEqual(["ada", "pä 1"]);
    // A password that the page shows never passes for a username.
    expect(read(`<form><input name=user value=ada><input name=pwd value=one><input name=pwd2 type=password value=one></form>`)).toEqual(["ada", "one"]);
    expect(read(`<form><input name=current value=old><input name=new type=password value=one></form>`)).toEqual(["", "one"]);
    for (const name of ["oldpw", "userpw", "senha", "Kennwort"]) expect(read(`<form><input name=${name} value=old><input name=x type=password value=one></form>`)).toEqual(["", "one"]);
    // A field that says itself that it is for a username is one, whatever else it is called.
    expect(read(`<form><input name=passp-field-login autocomplete=username value=ada><input type=password value=one></form>`)).toEqual(["ada", "one"]);
    expect(read(`<form><input name=a value=one><input name=b type=password value=one></form>`)).toEqual(["", "one"]);
    expect(read(`<form><input name=user value=ada><label>Secret answer <input value=rex></label><input type=password value=one></form>`)).toEqual(["ada", "one"]);
    expect([read(`<input value=ada><input type=password>`), read(`<p>Hello</p>`), read(`<input type=password value=${"a".repeat(1_025)}>`)]).toEqual([null, null, null]);
    // A space is part of a password, and presses a button.
    expect(read(`<input type=password id=p value=half>`, "p", READ_AT_SPACE_SCRIPT)).toBeNull();
    expect(read(`<input type=password value=whole><button id=b>`, "b", READ_AT_SPACE_SCRIPT)).toEqual(["", "whole"]);
    vi.unstubAllGlobals();
  });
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
