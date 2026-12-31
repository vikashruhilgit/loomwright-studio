// The saved logins (D316), with made-up ones. Most run on a stand-in that keeps the files in memory and binds each to its name and
// site, as the helper does. The last part runs on the Mac's own helper with a stand-in for the finger (`npm run test:wallet`).
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWalletHelper } from "./helper";
import type { WalletAnswer, WalletHelper, WalletItem, WalletRefusal } from "./helper";
import { MOST_LOGINS, createSavedLogins, siteFor } from "./logins";
import type { LoginRefusal, SavedLogins } from "./logins";

const SHOP = "https://shop.test";
const PASSWORD = "made-up-pässword \"1\"";
const bytes = (text: string): Buffer => Buffer.from(text);
const refused = (why: LoginRefusal) => ({ ok: false, why });
const NAME = /^[0-9a-f]{32}$/;
/** Lets everything that is ready run. */
const settle = (): Promise<void> => new Promise((done) => setImmediate(done));

type Files = Map<string, { readonly site: string | undefined; readonly secret: Buffer }>;
function standIn(files: Files = new Map()) {
  const asked: string[] = [];
  const given: Buffer[] = [];
  let ready = true;
  let answer: WalletRefusal | "yes" | "wait" = "yes";
  /** Runs before each seal and remove. An answer from it is the answer; `after` says that it happened all the same. */
  let write: ((count: number) => { readonly after: boolean } | undefined) | undefined;
  let count = 0;
  /** `late`: what a question answers once it is let go, whatever took it back meanwhile. */
  let late: Promise<void> | undefined;
  const change = async (work: () => void): Promise<WalletAnswer> => {
    await settle();
    const wrong = write?.(count++);
    if (wrong === undefined || wrong.after) work();
    return wrong === undefined ? { ok: true } : { ok: false, why: "failed" };
  };
  /** What `state` and `seal` wait for, once. */
  let before: (() => void) | undefined;
  const wallet = {
    state: vi.fn(async (): ReturnType<WalletHelper["state"]> => (before?.(), ready ? { ready: true, items: [...files.keys()] } : { ready: false, why: "unavailable", items: [...files.keys()] })),
    seal: vi.fn((item: WalletItem, secret: Uint8Array) => {
      const copy = Buffer.from(secret);
      return change(() => void files.set(item.item, { site: item.site, secret: copy }));
    }),
    open: vi.fn(async ([item]: readonly WalletItem[], signal?: AbortSignal): Promise<WalletAnswer<{ readonly secrets: readonly Buffer[] }>> => {
      const file = files.get(item?.item ?? "");
      if (file === undefined) return { ok: false, why: "missing" };
      asked.push(item?.site ?? "the list");
      await late;
      if (answer === "wait") await new Promise((done) => signal?.addEventListener("abort", done));
      if (answer === "wait") return { ok: false, why: "cancelled" };
      if (answer !== "yes") return { ok: false, why: answer };
      if (file.site !== item?.site) return { ok: false, why: "refused" };
      const secret = Buffer.from(file.secret);
      given.push(secret);
      return { ok: true, secrets: [secret] };
    }),
    remove: vi.fn((item: string) => change(() => void files.delete(item))),
  };
  return {
    wallet, files, asked, given,
    ready: (is: boolean): void => void (ready = is),
    late: (is: typeof late): void => void (late = is),
    atState: (does: typeof before): void => void (before = does),
    answer: (is: typeof answer): void => void (answer = is),
    write: (does: typeof write): void => void ([write, count] = [does, 0]),
    list: (): string => files.get("logins")?.secret.toString() ?? "",
    named: (): string[] => [...files.keys()].filter((name) => NAME.test(name)),
  };
}
const open = (wallet: ReturnType<typeof standIn>["wallet"], idleMs?: number): SavedLogins => createSavedLogins({ wallet, on: true, ...(idleMs === undefined ? {} : { idleMs }) });
async function withOne() {
  const box = standIn();
  const logins = open(box.wallet);
  await logins.unlock();
  const added = await logins.add({ address: `${SHOP}/sign-in?next=1`, username: "ada", password: bytes(PASSWORD) });
  if (!added.ok) throw new Error(added.why);
  box.asked.length = 0;
  return { ...box, logins, login: added.login };
}
const passwordOf = async (logins: SavedLogins, id: string, address = SHOP): Promise<unknown> => {
  const answer = await logins.use(id, address, ({ username, password }) => [username, password.toString()]);
  return answer.ok ? answer.value : answer.why;
};

describe("whose site a login is for", () => {
  it("is the exact address, whatever comes after it", () => {
    expect(siteFor("https://Shop.test/a?b#c")).toBe(SHOP);
    expect(siteFor("https://shop.test:443")).toBe(SHOP);
    expect(siteFor("https://shop.test:8443/")).toBe("https://shop.test:8443");
    expect(siteFor("https://www.shop.test")).toBe("https://www.shop.test");
    // A look-alike with a Cyrillic letter has another name.
    expect(siteFor("https://shоp.test")).toBe("https://xn--shp-ted.test");
  });
  it("is nothing for an address where none may be saved", () => {
    for (const address of ["", "shop.test", "http://shop.test", "file:///a", "data:text/html,a", "about:blank", "blob:https://shop.test/1", "https://shop.test@other.test", "https://a:b@shop.test", "https://shop.test.", "https://[::1]", `https://${"a".repeat(63)}.${"b.".repeat(110)}test`]) expect(siteFor(address)).toBeUndefined();
  });
  it("is nothing at a port of this computer, where another program can come", () => {
    for (const address of ["https://localhost", "https://localhost:8443/in", "https://127.0.0.1:8443", "https://127.1", "https://[::1]:8443"]) expect(siteFor(address)).toBeUndefined();
  });
});

describe("saved logins", () => {
  it("are locked at first, and with nothing saved nobody is asked", async () => {
    const { wallet, asked, files } = standIn();
    const logins = open(wallet);
    expect([logins.locked(), logins.list(), await logins.look()]).toEqual([true, [], { ready: true, saved: false }]);
    expect(await logins.add({ address: SHOP, username: "ada", password: bytes("a") })).toEqual(refused("locked"));
    expect(await logins.unlock()).toEqual({ ok: true, unlisted: 0 });
    expect([logins.locked(), asked, files.size]).toEqual([false, [], 0]);
  });
  it("are listed without the password, which one touch then opens for that site", async () => {
    const { logins, login, asked, wallet } = await withOne();
    expect(login).toEqual({ id: expect.stringMatching(NAME), site: SHOP, username: "ada", saved: login.changed, changed: expect.any(String) });
    expect(logins.list()).toEqual([login]);
    expect(await passwordOf(logins, login.id, `${SHOP}/somewhere`)).toEqual(["ada", PASSWORD]);
    expect(asked).toEqual([SHOP]);
    const again = open(wallet);
    expect(await again.unlock()).toEqual({ ok: true, unlisted: 0 });
    expect([again.list(), await passwordOf(again, login.id)]).toEqual([[login], ["ada", PASSWORD]]);
    expect(asked).toEqual([SHOP, "the list", SHOP]);
  });
  it("are given to no other site, and nobody is asked for one", async () => {
    const { logins, login, asked } = await withOne();
    for (const address of ["http://shop.test", "https://www.shop.test", "https://shop.test:8443", "https://shop.test.evil.test", "https://shop.test@evil.test", "", "shop.test"]) expect(await passwordOf(logins, login.id, address)).toBe("other-site");
    expect(await passwordOf(logins, "0".repeat(32))).toBe("missing");
    expect(asked).toEqual([]);
  });
  it("show no site, name or number of letters by the names of their files, and no password in the list", async () => {
    const { files, list, named } = await withOne();
    expect([...files.keys()].sort()).toEqual(["logins", ...named()].sort());
    expect(named()).toHaveLength(1);
    expect(list()).toContain("ada");
    expect(list()).not.toContain("made-up");
  });
  it("change: a new password asks nobody, a new username alone asks once, and the site stays", async () => {
    const { logins, login, asked, ...box } = await withOne();
    await new Promise((done) => setTimeout(done, 2));
    const first = await logins.change(login.id, { password: bytes("second") });
    if (!first.ok) throw new Error(first.why);
    expect(asked).toEqual([]);
    expect(first.login).toMatchObject({ site: SHOP, username: "ada", saved: login.saved });
    expect(first.login.changed > login.changed).toBe(true);
    const then = await logins.change(first.login.id, { username: "grace" });
    if (!then.ok) throw new Error(then.why);
    expect(asked).toEqual([SHOP]);
    expect(logins.list()).toEqual([then.login]);
    expect(await passwordOf(logins, then.login.id)).toEqual(["grace", "second"]);
    // The older ones are gone from the disk.
    expect([...box.files.keys()].sort()).toEqual([then.login.id, "logins"].sort());
    expect(await logins.change(login.id, { username: "x" })).toEqual(refused("missing"));
    expect(await logins.change(then.login.id, {})).toEqual(refused("bad-login"));
  });
  it("are removed one by one without a question", async () => {
    const { logins, login, asked, files } = await withOne();
    const other = await logins.add({ address: "https://mail.test", username: "", password: bytes("b") });
    expect(await logins.remove(login.id)).toEqual({ ok: true });
    expect(await logins.remove(login.id)).toEqual(refused("missing"));
    expect(logins.list()).toEqual([other.ok && other.login]);
    expect(files.size).toBe(2);
    expect(asked).toEqual([]);
  });
  it("say so when a file couldn't be deleted, and delete it later", async () => {
    const { logins, login, files, write, wallet } = await withOne();
    write((count) => (count === 1 ? { after: false } : undefined));
    expect(await logins.remove(login.id)).toEqual({ ok: true, left: true });
    expect([logins.list(), files.has(login.id)]).toEqual([[], true]);
    write(undefined);
    expect(await open(wallet).unlock()).toEqual({ ok: true, unlisted: 0 });
    expect(files.has(login.id)).toBe(false);
  });
  it("take one login for a site and username only, and no odd ones", async () => {
    const { logins, login } = await withOne();
    const add = (address: string, username: string, password: Buffer) => logins.add({ address, username, password });
    expect(await add(SHOP, "ada", bytes("other"))).toEqual(refused("already"));
    expect(await add("http://shop.test", "ada", bytes("a"))).toEqual(refused("bad-site"));
    for (const [username, password] of [["a\nb", bytes("a")], ["é".repeat(161), bytes("a")], ["a", bytes("")], ["a", bytes("a\nb")], ["a", bytes("a\0")], ["a", Buffer.from([0xff])], ["a", Buffer.alloc(1_025, 97)]] as const) expect(await add(SHOP, username, password)).toEqual(refused("bad-login"));
    const second = await add(SHOP, "grace", bytes("a"));
    expect(second.ok && (await logins.change(second.login.id, { username: "ada" }))).toEqual(refused("already"));
    expect(await passwordOf(logins, login.id)).toEqual(["ada", PASSWORD]);
  });
  it("have an end", async () => {
    const box = await withOne();
    const saved = JSON.parse(box.list()) as { logins: object[] };
    const many = Array.from({ length: MOST_LOGINS }, (_, i) => ({ ...saved.logins[0], id: i.toString(16).padStart(32, "0"), username: `n${i}` }));
    box.files.set("logins", { site: undefined, secret: bytes(JSON.stringify({ version: 1, logins: many, going: [] })) });
    const logins = open(box.wallet);
    expect(await logins.unlock()).toEqual({ ok: true, unlisted: 1 });
    expect(await logins.add({ address: SHOP, username: "new", password: bytes("a") })).toEqual(refused("full"));
  });
  it("do nothing at all where Studio doesn't offer them", async () => {
    const { wallet } = await withOne();
    vi.clearAllMocks();
    const logins = createSavedLogins({ wallet, on: false });
    expect([await logins.look(), await logins.unlock(), await logins.removeAll()]).toEqual([{ ready: false, saved: false }, refused("unavailable"), refused("unavailable")]);
    expect(await logins.add({ address: SHOP, username: "a", password: bytes("a") })).toEqual(refused("locked"));
    for (const call of [wallet.state, wallet.open, wallet.seal, wallet.remove]) expect(call).not.toHaveBeenCalled();
  });
});

describe("a file that isn't as it was", () => {
  it("is told apart from an empty list, and nothing is written over it", async () => {
    const box = await withOne();
    const good = box.files.get("logins");
    const [line] = (JSON.parse(box.list()) as { logins: object[] }).logins;
    const list = (what: object): Buffer => bytes(JSON.stringify({ version: 1, logins: [line], going: [], ...what }));
    const bad: [Buffer, LoginRefusal][] = [
      [bytes(""), "damaged"], [bytes("null"), "damaged"], [bytes("{"), "damaged"], [list({ version: 0 }), "damaged"], [list({ logins: {} }), "damaged"], [list({ going: ["../x"] }), "damaged"],
      [list({ going: [box.login.id] }), "damaged"], [list({ logins: [line, line] }), "damaged"], [list({ version: 2 }), "newer"],
      ...[{ id: "logins" }, { site: "https://shop.test/" }, { site: "http://shop.test" }, { username: 1 }, { username: "a\nb" }, { saved: "x" }].map((wrong): [Buffer, LoginRefusal] => [list({ logins: [line, { ...line, id: "0".repeat(32), ...wrong }] }), "damaged"]),
    ];
    for (const [secret, why] of bad) {
      box.files.set("logins", { site: undefined, secret });
      const logins = open(box.wallet);
      expect(await logins.unlock()).toEqual(refused(why));
      expect([logins.locked(), await logins.add({ address: SHOP, username: "b", password: bytes("b") })]).toEqual([true, refused("locked")]);
      expect(box.files.get("logins")?.secret).toEqual(secret);
      expect(box.files.has(box.login.id)).toBe(true);
    }
    box.files.delete("logins");
    const logins = open(box.wallet);
    expect([await logins.look(), await logins.unlock()]).toEqual([{ ready: true, saved: true }, refused("list-gone")]);
    if (good !== undefined) box.files.set("logins", good);
    expect(await logins.unlock()).toEqual({ ok: true, unlisted: 0 });
  });
  it("passes on why the owner's finger didn't open it, and works again after", async () => {
    const { wallet, answer, login } = await withOne();
    const logins = open(wallet);
    for (const why of ["cancelled", "not_recognised", "locked_out", "refused"] as const) {
      answer(why);
      expect(await logins.unlock()).toEqual(refused(why));
    }
    answer("yes");
    expect(await logins.unlock()).toEqual({ ok: true, unlisted: 0 });
    answer("cancelled");
    expect([await passwordOf(logins, login.id), await logins.change(login.id, { username: "x" })]).toEqual(["cancelled", refused("cancelled")]);
    answer("yes");
    expect(await passwordOf(logins, login.id)).toEqual(["ada", PASSWORD]);
  });
  it("is not an empty list where nothing can be opened now", async () => {
    const { wallet, ready } = standIn();
    ready(false);
    expect(await open(wallet).unlock()).toEqual(refused("unavailable"));
  });
  it("gives no password that another list or login was put in place for", async () => {
    const { logins, login, files } = await withOne();
    const body = (what: object, password = "x"): Buffer => bytes(`${JSON.stringify({ version: 1, site: SHOP, username: "ada", ...what })}\n${password}`);
    for (const [secret, why] of [[body({ username: "eve" }), "damaged"], [body({ site: "https://evil.test" }), "damaged"], [body({}, ""), "damaged"], [body({ version: 2 }), "newer"], [bytes("x"), "damaged"]] as const) {
      files.set(login.id, { site: SHOP, secret });
      expect(await passwordOf(logins, login.id)).toBe(why);
    }
    files.set(login.id, { site: "https://evil.test", secret: body({}) });
    expect(await passwordOf(logins, login.id)).toBe("refused");
    files.delete(login.id);
    expect(await passwordOf(logins, login.id)).toBe("missing");
    expect(logins.list()).toEqual([login]);
  });
  it("says how many logins an older list doesn't know, and deletes none of them", async () => {
    const { logins, files, wallet } = await withOne();
    const older = files.get("logins");
    await logins.add({ address: "https://mail.test", username: "b", password: bytes("b") });
    if (older !== undefined) files.set("logins", older);
    expect(await open(wallet).unlock()).toEqual({ ok: true, unlisted: 1 });
    expect(files.size).toBe(3);
  });
  it("goes with all the others, also when nothing opens any more, and the list goes last", async () => {
    const { wallet, files, answer, asked, write, login } = await withOne();
    answer("refused");
    const logins = open(wallet);
    files.set("signed-in", { site: undefined, secret: bytes("x") });
    write((count) => (count === 0 ? { after: false } : undefined));
    expect(await logins.removeAll()).toEqual(refused("failed"));
    expect([...files.keys()].sort()).toEqual([login.id, "logins", "signed-in"].sort());
    write(undefined);
    expect(await logins.removeAll()).toEqual({ ok: true });
    expect([...files.keys()]).toEqual(["signed-in"]);
    expect(asked).toEqual([]);
  });
});

describe("a write that fails", () => {
  const does: Readonly<Record<string, (logins: SavedLogins, id: string) => Promise<{ readonly ok: boolean }>>> = {
    add: (logins) => logins.add({ address: "https://mail.test", username: "new", password: bytes("new") }),
    "change of the password": (logins, id) => logins.change(id, { password: bytes("new") }),
    "change of the username": (logins, id) => logins.change(id, { username: "new" }),
    remove: (logins, id) => logins.remove(id),
  };
  /** Everything that is saved, as the owner would find it. */
  const all = async (logins: SavedLogins): Promise<string> => JSON.stringify(await Promise.all(logins.list().map(async ({ id, site }) => [site, await passwordOf(logins, id, site)])));
  for (const [name, act] of Object.entries(does)) {
    // `after`: it happened, and Studio didn't hear of it. `ends`: Studio ends there, so nothing after it happens either.
    for (const after of [false, true]) for (const ends of [false, true]) it(`never loses a login: ${name}, ${after ? "done all the same" : "not done"}, ${ends ? "and Studio ends" : "and Studio goes on"}`, async () => {
      const whole = await withOne();
      const old = await all(whole.logins);
      expect((await act(whole.logins, whole.login.id)).ok).toBe(true);
      const changed = await all(whole.logins);
      expect(changed).not.toBe(old);
      for (let at = 0; ; at += 1) {
        const box = await withOne();
        let failed = false;
        box.write((count) => {
          if (count !== at && !(ends && count > at)) return undefined;
          failed = true;
          return { after: after && count === at };
        });
        const said = await act(box.logins, box.login.id);
        box.write(undefined);
        if (!failed) break;
        if (!ends && !said.ok) expect(await all(box.logins)).toBe(old);
        const next = open(box.wallet);
        expect(await next.unlock()).toEqual({ ok: true, unlisted: 0 });
        const found = await all(next);
        expect([old, changed]).toContain(found);
        if (said.ok) expect(found).toBe(changed);
        // Nothing is left over of what isn't listed.
        expect(box.files.size).toBe(next.list().length + 1);
        // The one that went on can go on, and what it then saves is whole.
        if (!ends) {
          const third = await box.logins.add({ address: "https://third.test", username: "c", password: bytes("c") });
          expect(third.ok).toBe(true);
          const last = open(box.wallet);
          await last.unlock();
          expect(last.list()).toHaveLength(box.logins.list().length);
        }
        expect(at).toBeLessThan(10);
      }
    });
  }
});

it("does what is asked for at once one after another, and loses none of it", async () => {
  const { logins, login, wallet, files } = await withOne();
  const said = await Promise.all([
    ...["a", "b", "c", "d"].map((username) => logins.add({ address: SHOP, username, password: bytes(username) })),
    logins.change(login.id, { password: bytes("new") }),
    logins.add({ address: SHOP, username: "a", password: bytes("twice") }),
    logins.remove(login.id),
  ]);
  expect(said.map((one) => (one.ok ? "ok" : one.why))).toEqual(["ok", "ok", "ok", "ok", "ok", "already", "missing"]);
  const next = open(wallet);
  expect(await next.unlock()).toEqual({ ok: true, unlisted: 0 });
  expect(await Promise.all(next.list().map(({ id }) => passwordOf(next, id)))).toEqual([["ada", "new"], ...["a", "b", "c", "d"].map((name) => [name, name])]);
  expect(files.size).toBe(6);
});

describe("the lock", () => {
  it("takes the list out of memory at once, and what was asked for before it isn't done", async () => {
    const { logins, login, files } = await withOne();
    const late = [logins.add({ address: "https://mail.test", username: "b", password: bytes("b") }), logins.remove(login.id), logins.change(login.id, { password: bytes("c") })];
    logins.lock();
    expect([logins.locked(), logins.list()]).toEqual([true, []]);
    expect(await Promise.all(late)).toEqual([refused("locked"), refused("locked"), refused("locked")]);
    expect(files.size).toBe(2);
    expect(await passwordOf(logins, login.id)).toBe("locked");
  });
  it("lets a write that began finish, whole, and brings nothing back into memory", async () => {
    for (const at of [0, 1, 2]) for (const to of [{ password: bytes("second") }, { username: "grace" }]) {
      const { logins, login, write, wallet } = await withOne();
      write((count) => (count === at ? void logins.lock() : undefined));
      expect(await logins.change(login.id, to)).toMatchObject({ ok: true });
      expect(logins.locked()).toBe(true);
      write(undefined);
      const next = open(wallet);
      await next.unlock();
      expect(await passwordOf(next, next.list()[0]?.id ?? "")).toEqual("password" in to ? ["ada", "second"] : ["grace", PASSWORD]);
    }
  });
  it("takes back its own question", async () => {
    const { wallet, answer, asked, login } = await withOne();
    const logins = open(wallet);
    answer("wait");
    const calls = [logins.unlock(), logins.unlock()];
    await settle();
    expect(asked).toEqual(["the list"]);
    logins.lock();
    expect(await Promise.all(calls)).toEqual([refused("cancelled"), refused("cancelled")]);
    answer("yes");
    expect(await logins.unlock()).toMatchObject({ ok: true });
    answer("wait");
    const using = passwordOf(logins, login.id);
    await settle();
    logins.lock();
    expect(await using).toBe("cancelled");
  });
  it("lets no answer in that comes after it: no password, no list, and nothing is saved", async () => {
    const { wallet, files, late, given, login, logins, atState } = await withOne();
    const next = open(wallet);
    const before = new Map(files);
    let letGo = (): void => undefined;
    const hold = (): void => late(new Promise((done) => (letGo = done)));
    hold();
    const opening = next.unlock();
    await settle();
    next.lock();
    letGo();
    expect([await opening, next.locked(), next.list()]).toEqual([refused("cancelled"), true, []]);
    // Also between the list and the look at the folder.
    atState(() => next.lock());
    expect([await next.unlock(), next.locked()]).toEqual([refused("cancelled"), true]);
    atState(undefined);
    for (const act of [(work: () => void) => logins.use(login.id, SHOP, work), () => logins.change(login.id, { username: "grace" })]) {
      await logins.unlock();
      const work = vi.fn();
      hold();
      const acting = act(work);
      await settle();
      logins.lock();
      letGo();
      expect(await acting).toEqual(refused("cancelled"));
      expect(work).not.toHaveBeenCalled();
      late(undefined);
    }
    expect(files).toEqual(before);
    expect(given.length).toBeGreaterThan(3);
    expect(given.every((secret) => secret.every((byte) => byte === 0))).toBe(true);
  });
  it("overwrites a password that still waits to be saved", async () => {
    const { logins, login } = await withOne();
    const mine = [bytes("a"), bytes("b")] as const;
    const calls = [logins.remove(login.id), logins.add({ address: SHOP, username: "b", password: mine[0] }), logins.change(login.id, { password: mine[1] })];
    logins.lock();
    expect(mine.map(([byte]) => byte)).toEqual([0, 0]);
    await Promise.all(calls);
  });
  it("comes with removing everything, which also takes what was only half written", async () => {
    const { logins, login, wallet } = await withOne();
    const all = logins.removeAll();
    expect(logins.locked()).toBe(true);
    expect(await all).toEqual({ ok: true });
    expect(wallet.remove.mock.calls).toContainEqual([login.id]);
    const box = await withOne();
    box.files.delete(box.login.id);
    await box.logins.removeAll();
    expect(box.wallet.remove.mock.calls.slice(-2)).toEqual([[box.login.id], ["logins"]]);
    box.wallet.state.mockResolvedValueOnce({ ready: false, why: "failed", items: [] });
    expect(await box.logins.removeAll()).toEqual(refused("failed"));
  });
  it("comes by itself after the last use, but not under a question", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { wallet, answer, late, login } = await withOne();
      const logins = open(wallet);
      await logins.unlock();
      vi.advanceTimersByTime(4 * 60_000);
      await passwordOf(logins, login.id);
      vi.advanceTimersByTime(4 * 60_000);
      expect(logins.locked()).toBe(false);
      let letGo = (): void => undefined;
      late(new Promise((done) => (letGo = done)));
      const using = passwordOf(logins, login.id);
      await settle();
      vi.advanceTimersByTime(9 * 60_000);
      expect(logins.locked()).toBe(false);
      answer("cancelled");
      letGo();
      await using;
      vi.advanceTimersByTime(5 * 60_000);
      expect(logins.locked()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a password in memory", () => {
  const zero = (buffer: Buffer): boolean => buffer.every((byte) => byte === 0);
  it("is overwritten once it is used, saved or refused, and by a lock before that", async () => {
    const { logins, login, given, wallet } = await withOne();
    let seen: Buffer = bytes("x");
    await logins.use(login.id, SHOP, ({ password }) => void (seen = password));
    expect([zero(seen), given.every(zero)]).toEqual([true, true]);
    expect(seen.buffer.byteLength).toBe(seen.length);
    const mine = [bytes("one"), bytes("two"), bytes("three\n"), bytes("four")];
    await logins.add({ address: "https://mail.test", username: "b", password: mine[0] as Buffer });
    await logins.change(logins.list()[0]?.id ?? "", { password: mine[1] as Buffer });
    await logins.add({ address: SHOP, username: "c", password: mine[2] as Buffer });
    const id = logins.list()[0]?.id ?? "";
    let wiped = false;
    let heard: unknown;
    expect(await logins.use(id, SHOP, ({ password }, locked) => {
      locked.addEventListener("abort", () => (heard = [zero(password), logins.locked()]));
      logins.lock();
      locked.throwIfAborted();
    })).toEqual(refused("cancelled"));
    expect(heard).toEqual([true, true]);
    await logins.unlock();
    expect(await logins.use(id, SHOP, async ({ password }, locked) => {
      logins.lock();
      wiped = zero(password) && locked.aborted;
    })).toEqual(refused("cancelled"));
    await logins.add({ address: SHOP, username: "d", password: mine[3] as Buffer });
    expect([wiped, mine.every(zero)]).toEqual([true, true]);
    // What went to the helper is overwritten too.
    expect(wallet.seal.mock.calls.every(([, secret]) => zero(secret as Buffer))).toBe(true);
  });
  it("is in no error, answer or log line", async () => {
    const said = (["log", "info", "warn", "error", "debug"] as const).map((how) => vi.spyOn(console, how).mockImplementation(() => undefined));
    const { logins, login, wallet } = await withOne();
    const answers: unknown[] = [logins.list(), await logins.use(login.id, SHOP, ({ password }) => { throw new Error(password.toString()); })];
    expect(answers[1]).toEqual(refused("failed"));
    wallet.seal.mockRejectedValueOnce(new Error(PASSWORD));
    answers.push(await logins.change(login.id, { password: bytes(PASSWORD) }), await logins.remove(login.id));
    expect(JSON.stringify(answers)).not.toContain("made-up");
    for (const spy of said) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});

describe.runIf(process.env.WALLET_TESTS === "1")("on the Mac's helper, with a stand-in for the finger", () => {
  let dir = "";
  beforeEach(() => void (dir = realpathSync(mkdtempSync(join(tmpdir(), "studio-logins-")))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const program = join(__dirname, "../../node_modules/.cache/wallet-stand-in");
  const wallet = (answer = "yes") => createWalletHelper({ program, folder: join(dir, "wallet"), env: { STAND_IN_ANSWER: answer } });

  it("adds, opens, changes and removes, with nothing readable on the disk", async () => {
    const logins = createSavedLogins({ wallet: wallet(), on: true });
    expect(await logins.unlock()).toEqual({ ok: true, unlisted: 0 });
    const added = await logins.add({ address: SHOP, username: "made-up-name", password: bytes(PASSWORD) });
    if (!added.ok) throw new Error(added.why);
    const next = createSavedLogins({ wallet: wallet(), on: true });
    expect(await next.unlock()).toEqual({ ok: true, unlisted: 0 });
    expect(await passwordOf(next, added.login.id)).toEqual(["made-up-name", PASSWORD]);
    const files = readdirSync(join(dir, "wallet"));
    expect(files.sort()).toEqual([`${added.login.id}.locked`, "logins.locked"].sort());
    for (const file of files) {
      const text = readFileSync(join(dir, "wallet", file), "utf8");
      const raw = Buffer.concat(Object.values(JSON.parse(text) as object).map((value) => Buffer.from(String(value), "base64"))).toString("latin1");
      for (const word of ["made-up", "shop.test", added.login.id]) expect(text + raw).not.toContain(word);
    }
    expect(await next.change(added.login.id, { username: "other" })).toMatchObject({ ok: true });
    expect(readdirSync(join(dir, "wallet"))).toHaveLength(2);
    expect(await next.remove(next.list()[0]?.id ?? "")).toEqual({ ok: true });
    expect(readdirSync(join(dir, "wallet"))).toEqual(["logins.locked"]);
  });
  it("doesn't take a damaged list for an empty one, and removes everything but the signed-in sites", async () => {
    const helper = wallet();
    await helper.seal({ item: "signed-in" }, bytes("x"));
    const logins = createSavedLogins({ wallet: helper, on: true });
    await logins.unlock();
    await logins.add({ address: SHOP, username: "a", password: bytes("a") });
    logins.lock();
    writeFileSync(join(dir, "wallet", "logins.locked"), "cut off");
    expect(await logins.unlock()).toEqual(refused("refused"));
    expect(await logins.removeAll()).toEqual({ ok: true });
    expect(readdirSync(join(dir, "wallet"))).toEqual(["signed-in.locked"]);
  });
});
