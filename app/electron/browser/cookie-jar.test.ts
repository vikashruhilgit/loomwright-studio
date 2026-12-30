// The cookie store over a stand-in Electron: what is asked of Chromium, and that Studio's blank page always goes. Chromium's own part is
// tried in `e2e/signed-in.spec.ts`.
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({ made: [] as { closed: boolean; preferences: Record<string, unknown>; loads: string[] }[], views: [] as WeakRef<object>[], answer: vi.fn() }));
vi.mock("electron", () => ({
  WebContentsView: class {
    readonly webContents;
    constructor({ webPreferences }: { webPreferences: Record<string, unknown> }) {
      const page = { closed: false, preferences: webPreferences, loads: [] as string[] };
      electron.made.push(page);
      electron.views.push(new WeakRef(this));
      this.webContents = {
        setWindowOpenHandler: () => undefined,
        loadURL: async (url: string) => void page.loads.push(url),
        debugger: { attach: () => undefined, sendCommand: (call: string, given?: unknown) => electron.answer(call, given) },
        isDestroyed: () => page.closed,
        close: () => (page.closed = true),
      };
    }
  },
}));
const closed = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("./browser", () => ({ closeConnections: closed }));
const { createCookieJar, hostOf, sameCookie } = await import("./cookie-jar");
type Cookie = import("./cookie-jar").JarCookie;

const cookie = (more: Partial<Cookie> = {}): Cookie => ({ name: "sign-in", value: "made-up", domain: "shop.test", path: "/", secure: true, httpOnly: true, session: false, expires: 4e9, ...more });
function store() {
  let left = 0;
  return { cookies: { get: vi.fn(async () => Array.from({ length: left })), on: vi.fn() }, clearData: vi.fn(async (_what?: unknown) => void (left = Math.max(0, left - 1))), clearAuthCache: vi.fn(async () => undefined), leave: (n: number) => void (left = n) };
}
const jarOf = (made: ReturnType<typeof store>) => createCookieJar(() => made as never);
beforeEach(() => {
  electron.made.length = 0;
  electron.views.length = 0;
  electron.answer.mockReset();
});

describe("reading and writing", () => {
  it("reads only what a cookie is, and leaves out one whose surrounding site isn't told", async () => {
    const tied = cookie({ partitionKey: { topLevelSite: "https://mail.test", hasCrossSiteAncestor: true } });
    electron.answer.mockResolvedValue({ cookies: [{ ...cookie(), size: 9, priority: "Medium" }, tied, { ...cookie({ name: "opaque" }), partitionKeyOpaque: true }] });
    expect(await jarOf(store()).all()).toEqual([cookie(), tied]);
  });
  it("gives a host's own cookie no domain, a session's no end, and a tied one its surrounding site", async () => {
    electron.answer.mockResolvedValue({ success: true });
    const partitionKey = { topLevelSite: "https://mail.test", hasCrossSiteAncestor: true };
    expect(await jarOf(store()).put([cookie(), cookie({ domain: ".shop.test", secure: false, path: "/a", session: true, expires: -1 }), cookie({ partitionKey })])).toBe(3);
    const [own, wide, tied] = electron.answer.mock.calls.map(([, given]) => given as Record<string, unknown>);
    expect(own).toMatchObject({ url: "https://shop.test/", expires: 4e9 });
    expect(own).not.toHaveProperty("domain");
    expect(wide).toMatchObject({ url: "http://shop.test/a", domain: ".shop.test" });
    expect(wide).not.toHaveProperty("expires");
    expect(tied).toMatchObject({ partitionKey });
  });
  it("counts what the store took, and one that fails costs no other", async () => {
    electron.answer.mockResolvedValueOnce({ success: true }).mockRejectedValueOnce(new Error("made-up")).mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({ success: true });
    expect(await jarOf(store()).put(["a", "b", "c", "d"].map((name) => cookie({ name })))).toBe(2);
  });
  it("uses a closed-off blank page, and closes it also after a failure", async () => {
    const made = store();
    electron.answer.mockRejectedValue(new Error("made-up"));
    await expect(jarOf(made).all()).rejects.toThrow();
    expect(electron.made).toMatchObject([{ closed: true, loads: ["about:blank"], preferences: { session: made, sandbox: true, contextIsolation: true, nodeIntegration: false } }]);
    expect(await jarOf(made).put([])).toBe(0);
    expect(electron.made).toHaveLength(1);
  });
  it("shares one page while it is held, also between calls at once, and closes it after", async () => {
    let of = store();
    const jar = createCookieJar(() => of as never);
    electron.answer.mockResolvedValue({ cookies: [] });
    const letGo = [jar.hold(), jar.hold()];
    await Promise.all([jar.all(), jar.all()]);
    await jar.put([cookie()]);
    expect(electron.made).toMatchObject([{ closed: false, loads: ["about:blank"] }]);
    // Not one that failed, nor one of a store that was given up.
    electron.answer.mockRejectedValueOnce(new Error("made-up"));
    await expect(jar.all()).rejects.toThrow();
    await jar.all();
    of = store();
    await jar.all();
    expect(electron.made.map((page) => page.closed)).toEqual([true, true, false]);
    letGo[0]?.();
    letGo[0]?.();
    await jar.all();
    expect(electron.made.map((page) => page.closed)).toEqual([true, true, false]);
    letGo[1]?.();
    expect(electron.made[2]?.closed).toBe(true);
    await jar.all();
    expect(electron.made.map((page) => page.closed)).toEqual([true, true, true, true]);
  });
  it("one call that fails doesn't take the page from another", async () => {
    const jar = jarOf(store());
    let answer = (_: unknown): void => undefined;
    electron.answer.mockReturnValueOnce(new Promise((done) => (answer = done))).mockRejectedValueOnce(new Error("made-up"));
    const letGo = jar.hold();
    const [slow, bad] = [jar.all(), jar.all()];
    await expect(bad).rejects.toThrow();
    expect(electron.made).toMatchObject([{ closed: false }]);
    answer({ cookies: [] });
    expect(await slow).toEqual([]);
    expect(electron.made).toMatchObject([{ closed: true }]);
    letGo();
  });
  it("a call that outlasts the holding ends with a page that is closed", async () => {
    const jar = jarOf(store());
    let answer = (_: unknown): void => undefined;
    electron.answer.mockReturnValue(new Promise((done) => (answer = done)));
    const letGo = jar.hold();
    const late = jar.all();
    await new Promise((done) => setTimeout(done, 0));
    letGo();
    // Chromium fails what a page still asks when it closes.
    expect(electron.made).toMatchObject([{ closed: false }]);
    answer({ cookies: [] });
    await late;
    expect(electron.made).toMatchObject([{ closed: true }]);
  });
  it("holds the page's view as long as the call takes, and no longer", async () => {
    // Electron ends the page of a view that JavaScript has cleaned up, in the middle of whatever it does.
    setFlagsFromString("--expose-gc");
    const cleanUp = runInNewContext("gc") as () => void;
    const there = async (): Promise<boolean> => {
      for (let i = 0; i < 3; i += 1) {
        await new Promise((done) => setTimeout(done, 5));
        cleanUp();
      }
      return electron.views[0]?.deref() !== undefined;
    };
    let during: boolean | undefined;
    electron.answer.mockImplementation(async () => {
      during = await there();
      return { cookies: [] };
    });
    await jarOf(store()).all();
    expect([during, await there()]).toEqual([true, false]);
  });
});

describe("clearing", () => {
  it("clears a site both inside others and with others inside it, and nothing when no site is named", async () => {
    const made = store();
    // Without a site named, Electron would clear everything.
    await jarOf(made).clear([]);
    expect(made.clearData).not.toHaveBeenCalled();
    await jarOf(made).clear(["https://shop.test"]);
    expect(made.clearData.mock.calls).toEqual([[{ origins: ["https://shop.test"], originMatchingMode: "origin-in-all-contexts" }], [{ origins: ["https://shop.test"] }]]);
  });
  it("empties until nothing is left, and says when something stays", async () => {
    const made = store();
    made.leave(3);
    await jarOf(made).empty();
    expect([closed.mock.calls.length, made.clearData.mock.calls.length, made.clearAuthCache.mock.calls.length]).toEqual([1, 3, 1]);
    made.clearData.mockImplementation(async () => undefined);
    made.leave(1);
    await expect(jarOf(made).empty()).rejects.toThrow("not cleared");
  });
});

it("two cookies are the same by name, place and surrounding site, not by value", () => {
  expect(sameCookie(cookie())).toBe(sameCookie(cookie({ value: "other" })));
  for (const more of [{ name: "x" }, { domain: ".shop.test" }, { path: "/a" }, { partitionKey: { topLevelSite: "https://mail.test", hasCrossSiteAncestor: true } }]) expect(sameCookie(cookie(more))).not.toBe(sameCookie(cookie()));
  expect(hostOf(cookie({ domain: ".shop.test" }))).toBe("shop.test");
});
