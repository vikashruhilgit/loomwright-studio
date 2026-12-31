// The kept sign-ins and the saved logins as one: one touch, one lock, and the owner's answer after a sign-in (D328). Both real stores, on a
// wallet in memory, with made-up logins. Each store's own tests are `signed-in.test.ts` and `wallet/logins.test.ts`.
import { describe, expect, it, vi } from "vitest";
import type { WalletAnswer, WalletHelper, WalletItem, WalletRefusal } from "../wallet/helper";
import { createSavedLogins, LIST } from "../wallet/logins";
import { openTogether } from "../wallet/one-touch";
import type { CookieJar, JarCookie } from "./cookie-jar";
import { createSignedInSites } from "./signed-in";
import type { SignedInOptions } from "./signed-in";
import type { FillIn } from "./owner-browser";

const SITE = "https://shop.test";
const PASSWORD = "made-up-password";
const bytes = (text: string): Buffer => Buffer.from(text);
const cookie: JarCookie = { name: "sign-in", value: "made-up", domain: "shop.test", path: "/", secure: true, httpOnly: true, sameSite: "Lax", session: false, expires: 4e9 };

function jarOf(): CookieJar {
  let held: readonly JarCookie[] = [];
  return {
    all: async () => held,
    put: async (cookies: readonly JarCookie[]) => ((held = [...held, ...cookies]), cookies.length),
    clear: async () => void (held = held.filter((one) => one.domain !== "shop.test")),
    empty: async () => void (held = []),
    hold: () => () => undefined,
    onChange: () => undefined,
  } as unknown as CookieJar;
}

type Files = Map<string, { readonly site?: string | undefined; readonly secret: Buffer }>;
function studio(files: Files = new Map()) {
  const asked: string[] = [];
  const given: Buffer[] = [];
  const spoilt = new Set<string>();
  let finger: WalletRefusal | "yes" | "wait" = "yes";
  let round = new AbortController();
  const wallet: WalletHelper = {
    state: async () => ({ ready: true, items: [...files.keys()] }),
    seal: async (item: WalletItem, secret: Uint8Array) => (files.set(item.item, { site: item.site, secret: Buffer.from(secret) }), { ok: true }),
    open: vi.fn(async (items: readonly WalletItem[], signal?: AbortSignal): Promise<WalletAnswer<{ readonly secrets: readonly Buffer[] }>> => {
      if (items.some(({ item }) => !files.has(item))) return { ok: false, why: "missing" };
      asked.push(items.map(({ item, site }) => site ?? item).join(" + "));
      const until = signal ?? round.signal;
      if (finger === "wait") await new Promise((done) => until.addEventListener("abort", done));
      if (finger !== "yes") return { ok: false, why: finger === "wait" ? "cancelled" : finger };
      if (items.some(({ item }) => spoilt.has(item))) return { ok: false, why: "refused" };
      const secrets = items.map(({ item }) => Buffer.from(files.get(item)?.secret ?? ""));
      given.push(...secrets);
      return { ok: true, secrets };
    }),
    lock: () => (round.abort(), void (round = new AbortController())),
    remove: async (item: string) => (files.delete(item), { ok: true }),
    wipe: async () => ({ ok: true }),
  };
  const own = jarOf();
  let list = [{ id: 1, address: `${SITE}/account`, store: "own" as "own" | "kept" }];
  let typed: { site: string; username: string; password: Buffer } | undefined;
  const tabs = {
    act: vi.fn(),
    tabs: (store: string) => list.filter((tab) => tab.store === store),
    visits: () => new Map([["shop.test", { first: 0, last: 1 }]]),
    origins: () => [],
    emptied: vi.fn(), renew: vi.fn(), end: vi.fn(), dropAnswers: vi.fn(), close: vi.fn(),
    move: (id: number, store: "own" | "kept") => void (list = list.map((tab) => (tab.id === id ? { ...tab, store } : tab))),
    wait: vi.fn((address: string) => (list.push({ id: 9, address, store: "own" }), 9)),
    heard: () => false,
    takeLogin: vi.fn(() => {
      const login = typed;
      typed = undefined;
      return login;
    }),
    forgetLogins: vi.fn(),
    fillIn: vi.fn(async (_tab: number, _site: string): Promise<FillIn | undefined> => undefined),
  };
  const never = { known: () => new Set<string>(), read: async () => undefined, has: vi.fn(async (site: string) => site === "never.test"), add: vi.fn(async () => true), remove: async () => true, clear: async () => true };
  const logins = createSavedLogins({ wallet, on: true, idleMs: null });
  const sites = createSignedInSites({ tabs: tabs as unknown as SignedInOptions["tabs"], jars: { own, kept: jarOf() }, publicBrowser: { clearProfile: async () => undefined } as unknown as SignedInOptions["publicBrowser"], wallet, never, logins, on: true, againMs: 0 });
  return {
    wallet: wallet as { -readonly [K in keyof WalletHelper]: WalletHelper[K] },
    sites, logins, files, asked, given, tabs, spoilt, own,
    finger: (is: typeof finger): void => void (finger = is),
    type: (password = bytes(PASSWORD), username = "ada", site = SITE): Buffer => ((typed = { site, username, password }), password),
    signedIn: () => own.put([cookie]),
    names: () => sites.logins().list.map(({ site, username }) => `${username} ${site}`),
  };
}
const blank = (secret: Buffer): boolean => secret.every((byte) => byte === 0);
/** A Studio started anew on what another one left. */
async function withBoth() {
  const first = studio();
  await first.signedIn();
  first.type();
  await first.sites.remember(1, "shop.test", { stay: true, login: true });
  await first.sites.lock();
  return studio(first.files);
}

describe("one touch", () => {
  it("opens both lists, and overwrites what it brought", async () => {
    const it = await withBoth();
    expect((await it.sites.look()).saved).toBe(true);
    expect([await it.sites.unlock(), it.asked, it.sites.sites().map(({ name }) => name), it.names()]).toEqual([{ ok: true }, ["signed-in + logins"], ["shop.test"], [`ada ${SITE}`]]);
    expect(it.given.map(blank)).toEqual([true, true]);
  });
  it("is asked for the one that is there, and for nothing when there is none", async () => {
    const none = studio();
    expect([await none.sites.unlock(), none.asked]).toEqual([{ ok: true }, []]);
    const both = await withBoth();
    both.files.delete("signed-in");
    expect([await both.sites.unlock(), both.asked, both.names()]).toEqual([{ ok: true }, ["logins"], [`ada ${SITE}`]]);
  });
  it("a spoilt list of logins costs no sign-in, and can be given up", async () => {
    const it = await withBoth();
    it.spoilt.add("logins");
    expect([await it.sites.unlock(), it.asked, it.sites.sites().length, it.sites.logins()]).toEqual([{ ok: true }, ["signed-in + logins", "signed-in", "logins"], 1, { list: [], unlisted: 0, trouble: "refused" }]);
    // Such a list takes none, and Studio doesn't ask to save one.
    it.type();
    expect([it.sites.wantsLogin({ site: SITE, username: "bea" }), await it.sites.remember(1, "shop.test", { stay: false, login: true })]).toEqual([false, { login: { ok: false, why: "refused" } }]);
    expect(await it.sites.removeLogins()).toEqual({ ok: true });
    expect([[...it.files.keys()], it.sites.logins(), it.sites.locked()]).toEqual([["signed-in"], { list: [], unlisted: 0 }, false]);
    it.type();
    expect(await it.sites.remember(1, "shop.test", { stay: false, login: true })).toEqual({ login: expect.objectContaining({ ok: true }) as unknown });
  });
  it("nothing opens when the owner takes the finger away, also with passwords alone", async () => {
    const it = await withBoth();
    it.files.delete("signed-in");
    it.finger("cancelled");
    expect([await it.sites.unlock(), it.sites.locked(), it.logins.locked()]).toEqual([{ ok: false, why: "cancelled" }, true, true]);
  });
  it("opens nothing, and so saves nothing over the old lists, when nobody can look or a file goes meanwhile", async () => {
    const it = await withBoth();
    const { state } = it.wallet;
    it.wallet.state = async () => ({ ready: false, why: "unavailable", items: [] });
    expect([await it.sites.unlock(), it.sites.locked()]).toEqual([{ ok: false, why: "unavailable" }, true]);
    it.wallet.state = async () => {
      const said = await state();
      it.files.delete("signed-in");
      return said;
    };
    expect([await it.sites.unlock(), it.sites.locked()]).toEqual([{ ok: false, why: "failed" }, true]);
  });
  it("says that the passwords are lost only when their own list was refused, and gives up no other", async () => {
    const it = await withBoth();
    const { open } = it.wallet;
    let calls = 0;
    it.wallet.open = async (...given) => ((calls += 1) === 1 ? { ok: false, why: "refused" } : open(...given));
    expect([await it.sites.unlock(), it.names(), it.sites.logins().trouble]).toEqual([{ ok: true }, [`ada ${SITE}`], undefined]);
    expect([await it.sites.removeLogins(), it.names()]).toEqual([{ ok: false, why: "failed" }, [`ada ${SITE}`]]);
    await it.sites.lock();
    expect([await it.sites.removeLogins(), it.files.has("logins")]).toEqual([{ ok: false, why: "locked" }, true]);
  });
  it("a list that ends the helper costs no sign-in either", async () => {
    const it = await withBoth();
    const { open } = it.wallet;
    it.wallet.open = async (items, signal) => (items.some(({ item }) => item === "logins") ? { ok: false, why: "failed" } : open(items, signal));
    expect([await it.sites.unlock(), it.sites.sites().length, it.sites.logins().trouble]).toEqual([{ ok: true }, 1, "failed"]);
  });
  it("opens neither when the sign-ins don't open", async () => {
    const it = await withBoth();
    it.spoilt.add("signed-in");
    expect([await it.sites.unlock(), it.sites.locked(), it.logins.locked(), it.names()]).toEqual([{ ok: false, why: "refused" }, true, true, []]);
    const no = await withBoth();
    no.finger("cancelled");
    expect([await no.sites.unlock(), no.asked.length, no.logins.locked()]).toEqual([{ ok: false, why: "cancelled" }, 1, true]);
  });
});

describe("one lock", () => {
  it("closes both, and what was typed goes with them", async () => {
    const it = await withBoth();
    await it.sites.unlock();
    it.tabs.forgetLogins.mockClear();
    void it.sites.lock();
    expect([it.logins.locked(), it.names(), it.tabs.forgetLogins.mock.calls]).toEqual([true, [], [[]]]);
  });
  it("takes the question back, and a password that waits for it is overwritten at once", async () => {
    const it = await withBoth();
    it.finger("wait");
    const password = it.type(undefined, "bea");
    const asked = it.sites.remember(1, "shop.test", { stay: true, login: true });
    await vi.waitFor(() => void expect(it.asked.length).toBe(1));
    void it.sites.lock();
    expect(blank(password)).toBe(true);
    expect(await asked).toEqual({ stay: { kept: false, why: "locked" }, login: { ok: false, why: "locked" } });
    it.finger("yes");
    await it.sites.unlock();
    expect(it.names()).toEqual([`ada ${SITE}`]);
  });
  it("signing out of everything leaves the saved logins (D252)", async () => {
    const it = await withBoth();
    await it.sites.unlock();
    expect(await it.sites.signOutOfEverything()).toEqual({ ok: true });
    expect([it.files.has("signed-in"), it.files.has("logins"), it.logins.locked(), (await it.sites.look()).saved]).toEqual([false, true, true, true]);
    await it.sites.unlock();
    expect(it.names()).toEqual([`ada ${SITE}`]);
  });
});

describe("the owner's answer after a sign-in", () => {
  it("does what was ticked, with one touch", async () => {
    for (const [stay, login] of [[true, true], [true, false], [false, true]] as const) {
      const it = await withBoth();
      await it.sites.unlock();
      await it.sites.signOutOf("shop.test");
      await it.sites.lock();
      it.asked.length = 0;
      it.tabs.move(1, "own");
      await it.signedIn();
      const password = it.type(undefined, "bea");
      const answer = await it.sites.remember(1, "shop.test", { stay, login });
      expect([answer.stay?.kept, answer.login?.ok, it.asked.length, blank(password)]).toEqual([stay ? true : undefined, login ? true : undefined, 1, true]);
      expect([it.sites.sites().length, it.names()]).toEqual([stay ? 1 : 0, login ? [`ada ${SITE}`, `bea ${SITE}`] : [`ada ${SITE}`]]);
    }
  });
  it("says when that one is saved already, and stays signed in all the same", async () => {
    const it = studio();
    await it.signedIn();
    it.type();
    await it.sites.remember(1, "shop.test", { stay: false, login: true });
    const password = it.type(bytes("another"));
    expect(it.sites.wantsLogin({ site: SITE, username: "ada" })).toBe(false);
    expect(it.sites.wantsLogin({ site: SITE, username: "bea" })).toBe(true);
    const answer = await it.sites.remember(1, "shop.test", { stay: true, login: true });
    expect([answer.login, answer.stay?.kept, blank(password)]).toEqual([{ ok: false, why: "already" }, true, true]);
  });
  it("says so when there is nothing to save any more", async () => {
    const it = studio();
    expect(await it.sites.remember(1, "shop.test", { stay: false, login: true })).toEqual({ login: { ok: false, why: "missing" } });
    expect(it.files.size).toBe(0);
  });
});

describe("a saved login", () => {
  it("is changed, deleted and opened from the list", async () => {
    const it = await withBoth();
    await it.sites.unlock();
    it.asked.length = 0;
    const id = (): string => it.sites.logins().list[0]?.id ?? "";
    const password = bytes("a-new-one");
    expect([await it.sites.changeLogin(id(), { username: "ada", password }), it.asked, blank(password)]).toEqual([expect.objectContaining({ ok: true }), [], true]);
    // The username is locked in with the password, so that has to be read.
    expect([(await it.sites.changeLogin(id(), { username: "bea" })).ok, it.asked, it.names()]).toEqual([true, [SITE], [`bea ${SITE}`]]);
    expect(await it.logins.use(id(), SITE, ({ password: now }) => now.toString())).toEqual({ ok: true, value: "a-new-one" });
    // The ordinary tab that is there comes forward, else there is a new one.
    it.sites.openLogin(id());
    it.tabs.move(1, "kept");
    it.sites.openLogin(id());
    expect([it.tabs.wait.mock.calls, it.tabs.act.mock.calls]).toEqual([[[`${SITE}/`]], [[{ do: "pick", tab: 1 }], [{ do: "pick", tab: 9 }]]]);
    expect([await it.sites.removeLogin(id()), it.names(), it.sites.openLogin(id())]).toEqual([{ ok: true }, [], false]);
  });
  it("Studio asks nothing about a page of this computer", async () => {
    const it = studio();
    for (const address of ["http://localhost:5173/in", "https://localhost:8443/", "http://127.0.0.1/", "http://[::1]:5173/"]) expect([await it.sites.mayAsk(address), await it.sites.mayRead(address)]).toEqual([false, false]);
  });
  it("tells when it is the room for a tab that is missing", async () => {
    const it = await withBoth();
    await it.sites.unlock();
    it.tabs.move(1, "own");
    const open = () => [it.sites.open("shop.test"), it.sites.openLogin(it.sites.logins().list[0]?.id ?? "")];
    it.tabs.tabs = () => [];
    it.tabs.wait.mockReturnValue("no-room" as never);
    expect(open()).toEqual(["no-room", "no-room"]);
    it.tabs.wait.mockReturnValue(undefined as never);
    expect(open()).toEqual([false, false]);
    expect(it.tabs.act).not.toHaveBeenCalled();
  });
  it("may be read only where Studio asks, and only for an address it can be saved for", async () => {
    const it = studio();
    expect([await it.sites.mayRead(`${SITE}/in`), await it.sites.mayRead("https://never.test/in"), await it.sites.mayRead("http://shop.test/in")]).toEqual([true, false, false]);
    await it.sites.ask(1, "shop.test", false);
    expect(it.tabs.forgetLogins).toHaveBeenCalledWith("shop.test");
  });
});

it("a lock that comes before the question means that nobody is asked", async () => {
  const open = vi.fn();
  const signIns = { item: "signed-in" };
  const wallet = { state: async () => ({ ready: true as const, items: [signIns.item, LIST.item] }), open };
  const no = { ok: false, why: "cancelled" };
  expect([await openTogether(wallet, signIns, () => true), open.mock.calls]).toEqual([{ signIns: no, logins: no }, []]);
});

describe("filling in (D333)", () => {
  async function ready() {
    const it = await withBoth();
    await it.sites.unlock();
    const [over, got] = [new AbortController(), [] as { username: string; text: string; password: Buffer }[]];
    const into = { over: over.signal, fill: vi.fn(async (username: string, password: Buffer) => (got.push({ username, text: password.toString(), password }), "filled" as "filled" | "nothing" | "unsure")), end: vi.fn() };
    it.tabs.fillIn.mockResolvedValue(into);
    return { ...it, over, into, got, id: it.sites.logins().list[0]?.id ?? "" };
  }
  it("asks once, with the site's name, and overwrites the password when the page has it", async () => {
    const it = await ready();
    expect([it.sites.hasLogin(`${SITE}/in`), it.sites.hasLogin("https://www.shop.test/"), it.sites.hasLogin("http://shop.test/")]).toEqual([true, false, false]);
    expect(await it.sites.fillLogin(1, it.id, SITE)).toEqual({ ok: true });
    expect([it.tabs.fillIn.mock.calls, it.asked.slice(1), it.got.map(({ username, text }) => [username, text]), it.got.map(({ password }) => blank(password)), it.given.map(blank)]).toEqual([[[1, SITE]], [SITE], [["ada", PASSWORD]], [true], [true, true, true]]);
    expect(it.into.end).toHaveBeenCalledOnce();
  });
  it("asks for no finger while locked, for a login of another site, or without a page for it", async () => {
    const it = await ready();
    expect([await it.sites.fillLogin(1, it.id, "https://other.test"), await it.sites.fillLogin(1, "f".repeat(32), SITE)]).toEqual([{ ok: false, why: "missing" }, { ok: false, why: "missing" }]);
    it.tabs.fillIn.mockResolvedValue(undefined);
    expect(await it.sites.fillLogin(1, it.id, SITE)).toEqual({ ok: false, why: "moved" });
    await it.sites.lock();
    expect([await it.sites.fillLogin(1, it.id, SITE), it.sites.hasLogin(SITE), it.asked.length]).toEqual([{ ok: false, why: "locked" }, false, 1]);
  });
  it("takes the question back when the page moves, or a lock comes", async () => {
    for (const how of ["moved", "cancelled"] as const) {
      const it = await ready();
      it.finger("wait");
      const done = it.sites.fillLogin(1, it.id, SITE);
      await vi.waitFor(() => expect(it.asked.length).toBe(2));
      if (how === "moved") it.over.abort();
      else void it.sites.lock();
      expect([await done, it.got, it.into.end.mock.calls.length]).toEqual([{ ok: false, why: how }, [], 1]);
    }
  });
  it("gives nothing to a page that moved just as the finger came", async () => {
    const it = await ready();
    const { open } = it.wallet;
    it.wallet.open = async (...given) => {
      const answer = await open(...given);
      it.over.abort();
      return answer;
    };
    expect([await it.sites.fillLogin(1, it.id, SITE), it.got, it.given.map(blank)]).toEqual([{ ok: false, why: "moved" }, [], [true, true, true]]);
  });
  it("says a no of the owner's, and a page that didn't take it", async () => {
    const it = await ready();
    it.finger("cancelled");
    expect(await it.sites.fillLogin(1, it.id, SITE)).toEqual({ ok: false, why: "cancelled" });
    it.finger("yes");
    it.into.fill.mockResolvedValueOnce("nothing");
    expect(await it.sites.fillLogin(1, it.id, SITE)).toEqual({ ok: false, why: "moved" });
    it.into.fill.mockResolvedValueOnce("unsure");
    expect(await it.sites.fillLogin(1, it.id, SITE)).toEqual({ ok: false, why: "unsure" });
    it.into.fill.mockRejectedValueOnce(new Error(PASSWORD));
    expect(await it.sites.fillLogin(1, it.id, SITE)).toEqual({ ok: false, why: "failed" });
  });
  it("goes by what the page said when a lock comes right after", async () => {
    for (const [said, answer] of [["filled", { ok: true }], ["unsure", { ok: false, why: "unsure" }]] as const) {
      const it = await ready();
      it.into.fill.mockImplementationOnce(async () => (void it.sites.lock(), said));
      expect(await it.sites.fillLogin(1, it.id, SITE)).toEqual(answer);
    }
  });
});
