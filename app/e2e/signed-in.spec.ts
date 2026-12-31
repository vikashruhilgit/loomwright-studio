// The sites the owner stays signed in to (D252, D263) in the real app: kept tabs, Chromium's real stores, made-up sites this file serves,
// a made-up sign-in, and a stand-in for the wallet's helper, so nobody is asked. No real site is visited. Most tests
// hold it by the main process's own handles; the first ones go the owner's way.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import type { StudioBrowser } from "../electron/browser/browser";
import type { OwnerBrowser } from "../electron/browser/owner-browser";
import type { SignedInSites } from "../electron/browser/signed-in";
import { BROWSER_TEST_ENV, BROWSER_TEST_HANDLE, OWN_TABS_TEST_HANDLE, SIGNED_IN_TEST_HANDLE } from "../electron/browser/test-seam";
import type { BrowserTestSetup } from "../electron/browser/test-seam";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

test.skip(process.platform === "win32", "Windows has no wallet helper yet, and starts no script as a program");

const MARKER = "made-up-sign-in-4c1e";
const SHOP = "http://shop.test/";
const MAIL = "http://mail.test/";
/** A link over the whole page that opens a new tab. */
const link = (to: string): string => `<a id="a" href="${to}" target="_blank" style="position:fixed;inset:0">x</a>`;
const PAGES: Readonly<Record<string, string>> = {
  "/links": link(`${SHOP}basket`),
  "/to-mail": link(`${MAIL}basket`),
  "/advert": `<iframe src="http://advert.test/inner" style="width:100%;height:300px"></iframe>`,
  "/letter": `<iframe sandbox="allow-scripts allow-popups" srcdoc='${link(`${SHOP}basket`)}' style="width:100%;height:300px"></iframe>`,
  "/inner": link(`${SHOP}basket`),
  "/to-out": link(`${SHOP}out`),
  "/to-on": link(`${SHOP}on`),
  "/framed": `<iframe src="http://advert.test/up" style="position:fixed;inset:0;width:100%;height:100%"></iframe>`,
  "/up": `<a id="a" href="${SHOP}basket" target="_top" style="position:fixed;inset:0">x</a>`,
  "/form": `<form action="/sign-in"><input name="who"><input id="p" type="password" autofocus></form><script>document.getElementById("p").focus()</script>`,
  "/on": `<script>location.replace("${MAIL}basket")</script>`,
};
/** Whether `/go` sends the tab on within its site. */
let sendsOn = false;
/** Lets the server answer what was asked of `/late`. */
let answerLate: (() => void)[] = [];
let server: Server;
/** `host/path cookies` of every request. */
let sent: string[] = [];
let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;
let profile = "";
let output = "";

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    if (!url.pathname.startsWith("/more")) sent.push(`${url.hostname}${url.pathname} ${req.headers.cookie ?? ""}`);
    const signIn = url.pathname === "/sign-in" ? { "Set-Cookie": [`lasting=${MARKER}; Max-Age=86400; HttpOnly; SameSite=Strict`, `short=${MARKER}`] } : {};
    // Cookies that keep coming, as many as the page can ask for.
    if (url.pathname === "/more") return void res.writeHead(200, { "Set-Cookie": `${url.search.slice(1)}=${MARKER}; Max-Age=86400; HttpOnly` }).end();
    if (url.pathname === "/late") return void answerLate.push(() => void res.writeHead(200, { "Set-Cookie": `late=${MARKER}; Max-Age=86400` }).end());
    if (url.pathname === "/out") return void res.writeHead(302, { Location: `${MAIL}basket` }).end();
    if (url.pathname === "/over") return void res.writeHead(302, { Location: `${MAIL}back` }).end();
    if (url.pathname === "/go" && sendsOn) return void res.writeHead(302, { Location: "/landed" }).end();
    if (url.pathname === "/nothing") return void res.writeHead(204).end();
    if (url.pathname === "/busy") return void res.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": `lasting=${MARKER}; Max-Age=86400` }).end(`<!doctype html><script>let n = 0; const go = () => fetch("/more?n" + (n++ % 50)).then(go, go); for (let i = 0; i < 30; i++) go();</script>`);
    res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "max-age=3600", ...signIn });
    res.end(`<!doctype html><title>${url.hostname}</title>${PAGES[url.pathname] ?? `<h1>${MARKER}</h1><input id="q"><script>localStorage.setItem("kept", "${MARKER}")</script>`}`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
test.afterAll(() => void server.close());
test.beforeEach(() => {
  sent = [];
  answerLate = [];
  sendsOn = false;
  output = "";
  profile = mkdtempSync(join(tmpdir(), "studio-tabs-e2e-"));
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  kernel = undefined;
  rmSync(profile, { recursive: true, force: true });
});

async function start(idleMs?: number): Promise<void> {
  kernel ??= await startFixtureKernel();
  const { port } = server.address() as AddressInfo;
  const setup: BrowserTestSetup = { hosts: { "shop.test": port, "mail.test": port, "advert.test": port }, allow: ["shop.test"], wallet: { program: join(import.meta.dirname, "fixtures", "wallet-stand-in.mjs"), ...(idleMs === undefined ? {} : { idleMs }) } };
  app = await launchApp({ ...kernel.env, [BROWSER_TEST_ENV]: JSON.stringify(setup) }, profile);
  for (const stream of [app.process().stdout, app.process().stderr]) stream?.on("data", (chunk) => (output += String(chunk)));
  await app.firstWindow();
}
const studio = (): ElectronApplication => app as ElectronApplication;
/** Calls the signed-in sites by name. */
const call = (method: keyof SignedInSites, ...given: readonly unknown[]): Promise<unknown> =>
  studio().evaluate((_electron, [handle, name, args]) => (globalThis as unknown as Record<string, Record<string, (...args: readonly unknown[]) => unknown>>)[handle]?.[name]?.(...args) as never, [SIGNED_IN_TEST_HANDLE, method, given] as const);
interface Tab {
  readonly id: number;
  readonly address: string;
  readonly page: boolean;
  readonly loading: boolean;
  readonly kept?: true;
}
const act = (action: object): Promise<void> => studio().evaluate((_electron, [handle, what]) => (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.act(what), [OWN_TABS_TEST_HANDLE, action] as const);
const state = (): Promise<{ readonly tabs: readonly Tab[]; readonly open: number | null }> =>
  studio().evaluate((_electron, handle) => (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.state() as never, OWN_TABS_TEST_HANDLE);
const shown = async (): Promise<string[]> => (await state()).tabs.map((tab) => `${tab.address} ${tab.kept === true ? "kept" : "ordinary"}`);
const there = (id: number, address: string): Promise<void> => expect.poll(async () => (await state()).tabs.find((tab) => tab.id === id), { message: address }).toMatchObject({ address, page: true, loading: false });
/** The owner opens a new tab and types the address. */
async function go(address: string): Promise<number> {
  await act({ do: "new" });
  const id = (await state()).open ?? 0;
  await act({ do: "open", tab: id, words: address });
  await there(id, address);
  return id;
}
/** Signs in on a site in an ordinary tab and says so. */
async function signIn(site: string): Promise<number> {
  const id = await go(`${site}sign-in`);
  expect(await call("keep", id)).toEqual({ kept: true, saved: true, left: false, also: [] });
  await there(id, `${site}sign-in`);
  return id;
}
const pages = (): Promise<number> => studio().evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => c.getURL().startsWith("http")).length);
/** What Chromium holds in a store. */
const held = (store: "kept" | "own" = "kept"): Promise<string[]> =>
  studio().evaluate(async (_electron, [handle, name]) => ((await (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.session(name).cookies.get({})) ?? []).map((c) => `${c.domain} ${c.name}`).filter((c) => !c.startsWith("studio.invalid")).sort(), [OWN_TABS_TEST_HANDLE, store] as const);
const files = () => readdirSync(profile, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
/** Every file that has the made-up sign-in in plain sight. */
const plain = (): string[] => files().filter((entry) => readFileSync(join(entry.parentPath, entry.name)).includes(MARKER)).map((entry) => entry.name);
const lockedFile = (): boolean => files().some((entry) => entry.name === "signed-in.locked");
/** Runs a script in the tab's page, as by the owner's hand. */
const inPage = <T>(address: string, code: string): Promise<T> => studio().evaluate(({ webContents }, [at, script]) => webContents.getAllWebContents().find((c) => c.getURL() === at)?.executeJavaScript(script, true) as never, [address, code] as const);

/** The key beside the address, the list it opens (D325), and the sidebar's line. */
const key = (window: Page) => window.getByRole("button", { name: /^Sign-ins(, locked)?$/ });
const list = (window: Page) => window.getByTestId("sign-ins");
const unlockLine = (window: Page) => window.getByRole("button", { name: "Sign-ins, locked. Unlock" });

test("the owner's way: kept under the key, locked, unlocked in the sidebar, and signed out of everything", async () => {
  await start();
  const window = await studio().firstWindow();
  await window.evaluate(() => void (location.hash = "#/browser"));
  await go(`${SHOP}sign-in`);
  const popup = list(window);
  await key(window).click();
  await expect(popup).toContainText("Forgotten when you quit Studio");
  await popup.getByRole("button", { name: "Stay signed in to shop.test" }).click();
  await expect(popup.getByRole("listitem")).toContainText("shop.test");
  expect(await shown()).toEqual([`${SHOP}sign-in kept`]);
  await expect.poll(() => lockedFile()).toBe(true);

  await popup.getByRole("button", { name: "Lock now" }).click();
  await expect.poll(shown).toEqual([]);
  await unlockLine(window).click();
  await expect.poll(shown).toEqual([`${SHOP}sign-in kept`]);
  await expect(unlockLine(window)).toHaveCount(0);

  await go(MAIL);
  await key(window).click();
  await list(window).getByRole("button", { name: "Sign out of everything…" }).click();
  await list(window).getByRole("button", { name: "Sign out of everything", exact: true }).click();
  await expect.poll(async () => [await shown(), await held(), await held("own"), lockedFile()]).toEqual([[], [], [], false]);
  await expect(list(window)).toHaveCount(0);
  await expect(key(window)).toHaveCount(0);
  await expect(unlockLine(window)).toHaveCount(0);
});

test("after a sign-in Studio asks by itself, without taking the keyboard, and Never for this site holds until it is undone", async () => {
  await start();
  const window = await studio().firstWindow();
  await window.evaluate(() => void (location.hash = "#/browser"));
  const offer = window.getByTestId("stay-offer");
  /** The owner's own keys in the page's form, as Electron takes them. */
  const signsIn = async (site: string): Promise<number> => {
    const id = await go(`${site}form`);
    await studio().evaluate(({ webContents }, at) => {
      const page = webContents.getAllWebContents().find((c) => c.getURL() === at);
      page?.focus();
      for (const type of ["keyDown", "char", "keyUp"] as const) page?.sendInputEvent({ type, keyCode: "a" });
    }, `${site}form`);
    await expect.poll(() => inPage<number>(`${site}form`, "document.getElementById('p').value.length")).toBe(1);
    await new Promise((done) => setTimeout(done, 500));
    await inPage(`${site}form`, "document.forms[0].submit()");
    await expect.poll(async () => (await state()).tabs.find((tab) => tab.id === id)?.address).toContain(`${site}sign-in`);
    return id;
  };
  const id = await signsIn(SHOP);
  await expect(offer).toContainText("Stay signed in to shop.test?");
  expect(await window.evaluate(() => document.activeElement?.closest("[data-testid=stay-offer]") === null)).toBe(true);
  // It takes no press right as it comes.
  await window.waitForTimeout(1_000);
  await offer.getByRole("button", { name: "Never for this site" }).click();
  await expect(offer).toHaveCount(0);
  await act({ do: "close", tab: id });

  await signsIn(SHOP);
  await window.waitForTimeout(2_500);
  await expect(offer).toHaveCount(0);
  await key(window).click();
  await list(window).getByRole("button", { name: "Ask again" }).click();
  await expect(list(window)).not.toContainText("doesn't ask here");
  await window.keyboard.press("Escape");

  await signsIn(MAIL);
  await expect(offer).toContainText("Stay signed in to mail.test?");
  await window.waitForTimeout(1_000);
  await offer.getByRole("button", { name: "Stay signed in" }).click();
  await expect.poll(async () => (await shown()).filter((one) => one.endsWith("kept"))).toHaveLength(1);
  await expect(offer).toHaveCount(0);
  expect(files().filter((entry) => entry.name !== "signed-in.locked" && /never-ask/.test(entry.parentPath + entry.name))).toEqual([]);
});

test("after a restart the sidebar says that sign-ins are locked, and the list signs out of a site that has no tab", async () => {
  await start();
  await signIn(SHOP);
  await signIn(MAIL);
  await call("lock");
  await studio().close();
  await start();
  const window = await studio().firstWindow();
  await window.evaluate(() => void (location.hash = "#/browser"));
  await expect(unlockLine(window)).toBeVisible();
  await act({ do: "new" });
  await key(window).click();
  await expect(list(window)).toContainText("Sign-ins are locked");
  await expect(list(window)).not.toContainText(".test");
  await list(window).getByRole("button", { name: "Unlock" }).click();
  await expect(list(window).getByRole("listitem")).toHaveCount(2);
  await expect(unlockLine(window)).toHaveCount(0);
  await list(window).getByRole("button", { name: "Sign out of shop.test" }).click();
  await expect(list(window).getByRole("listitem")).toHaveCount(1);
  expect([await call("locked"), await held(), lockedFile()]).toEqual([false, ["mail.test lasting"], true]);
  await list(window).getByRole("button", { name: "Open mail.test" }).click();
  await expect.poll(() => sent.at(-1)).toBe(`mail.test/sign-in lasting=${MARKER}`);
  await expect(list(window)).toHaveCount(0);

  // It lies over the page, and the last one closes it.
  await key(window).click();
  await list(window).getByRole("button", { name: "Sign out of mail.test" }).click();
  await expect.poll(async () => [(await shown()).filter((one) => one.endsWith("kept")), await held(), lockedFile()]).toEqual([[], [], false]);
  await act({ do: "new" });
  await expect(key(window)).toHaveCount(0);
  await go(SHOP);
  expect(sent.at(-1)).toBe("shop.test/ ");
});

test("a sign-in that is kept leaves the ordinary store, comes back after a lock and a restart, and is nowhere in plain sight", async () => {
  await start();
  const id = await signIn(SHOP);
  expect(await shown()).toEqual([`${SHOP}sign-in kept`]);
  expect([await held(), await held("own")]).toEqual([["shop.test lasting", "shop.test short"], []]);
  // The page was loaded once more in the kept store, with what it had set.
  expect(sent.at(-1)).toBe(`shop.test/sign-in lasting=${MARKER}; short=${MARKER}`);
  expect([lockedFile(), plain()]).toEqual([true, []]);

  await call("lock");
  expect([await call("locked"), await pages(), await held(), await shown(), await call("waiting")]).toEqual([true, 0, [], [], 1]);
  // Typed while locked, the site opens as an ordinary tab and is signed out.
  await act({ do: "close", tab: await go(SHOP) });
  expect(sent.at(-1)).toBe("shop.test/ ");

  sent = [];
  expect(await call("unlock")).toEqual({ ok: true });
  // The tab is back and waits for the owner.
  const [back] = (await state()).tabs;
  expect([await shown(), back?.page, sent]).toEqual([[`${SHOP}sign-in kept`], false, []]);
  await act({ do: "pick", tab: back?.id });
  await there(back?.id ?? 0, `${SHOP}sign-in`);
  expect(sent).toEqual([`shop.test/sign-in lasting=${MARKER}`]);
  expect(back?.id).not.toBe(id);
  const cookie = await studio().evaluate(async ({ session }) => (await session.fromPartition("studio-kept-tabs").cookies.get({ name: "lasting" }))[0]);
  expect(cookie).toMatchObject({ domain: "shop.test", hostOnly: true, httpOnly: true, secure: false, sameSite: "strict", session: false });

  await studio().close();
  expect(plain()).toEqual([]);
  await start();
  expect([await shown(), await call("waiting")]).toEqual([[], 0]);
  await call("unlock");
  await call("open", "shop.test");
  await expect.poll(() => sent.at(-1)).toBe(`shop.test/sign-in lasting=${MARKER}`);
});

test("signing out of one site leaves the other's tab as it is, and takes everything the site stored", async () => {
  await start();
  await signIn(SHOP);
  await signIn(MAIL);
  await inPage(`${SHOP}sign-in`, `localStorage.setItem("more", "1")`);
  await inPage(`${MAIL}sign-in`, `document.getElementById("q").value = "half a letter"; localStorage.setItem("more", "1")`);
  expect(await call("signOutOf", "shop.test")).toEqual({ ok: true });
  expect([await call("locked"), await shown(), await held()]).toEqual([false, [`${MAIL}sign-in kept`], ["mail.test lasting", "mail.test short"]]);
  expect(await inPage(`${MAIL}sign-in`, `document.getElementById("q").value + "/" + localStorage.getItem("more")`)).toBe("half a letter/1");
  await go(SHOP);
  expect([sent.at(-1), (await shown()).at(-1)]).toEqual(["shop.test/ ", `${SHOP} ordinary`]);
  await call("lock");
  await call("unlock");
  expect(await held()).toEqual(["mail.test lasting"]);
});

test("an answer that comes after a site has left a store brings no cookie back", async () => {
  await start();
  const ask = `void fetch("/late", { method: "POST", keepalive: true })`;
  const late = async (): Promise<void> => {
    await expect.poll(() => answerLate.length).toBe(1);
  };
  const answered = async (): Promise<void> => {
    for (const answer of answerLate.splice(0)) answer();
    await new Promise((done) => setTimeout(done, 1_500));
  };
  const id = await go(`${SHOP}sign-in`);
  await inPage(`${SHOP}sign-in`, ask);
  await late();
  expect(await call("keep", id)).toEqual({ kept: true, saved: true, left: false, also: [] });
  await answered();
  expect(await held("own")).toEqual([]);

  await there(id, `${SHOP}sign-in`);
  await signIn(MAIL);
  await inPage(`${SHOP}sign-in`, ask);
  await late();
  expect(await call("signOutOf", "shop.test")).toEqual({ ok: true });
  await answered();
  expect([await held(), await held("own")]).toEqual([["mail.test lasting", "mail.test short"], []]);
});

test("a new tab stays kept only when a page of the same site opens it", async () => {
  await start();
  await signIn(SHOP);
  await signIn(MAIL);
  // The same for an address the owner types in a tab that has a page: neither site has anything to do with the other.
  const typed = await go(`${SHOP}basket`);
  await act({ do: "open", tab: typed, words: `${SHOP}out` });
  await there(typed, `${MAIL}basket`);
  expect([(await shown()).at(-1), sent.at(-1)]).toEqual([`${MAIL}basket ordinary`, "mail.test/basket "]);
  /** Presses the link in the page or in the frame inside it, and answers how the basket was asked for. */
  const press = async (address: string, frame: boolean): Promise<string> => {
    await go(address);
    sent = [];
    await expect.poll(() => studio().evaluate(({ webContents }, [at, inside]) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL() === at);
      const target = inside ? contents?.mainFrame.frames[0] : contents?.mainFrame;
      return target?.executeJavaScript(`document.getElementById("a") !== null`).catch(() => false);
    }, [address, frame] as const)).toBe(true);
    await studio().evaluate(async ({ webContents }, [at, inside]) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL() === at) as Electron.WebContents;
      // A press in the page, which Studio asks for, and then the link itself: a made press doesn't reach another site's frame.
      for (const type of ["mouseDown", "mouseUp"] as const) contents.sendInputEvent({ type, x: 5, y: 590, button: "left", clickCount: 1 });
      await new Promise((done) => setTimeout(done, 100));
      await (inside ? contents.mainFrame.frames[0] : contents.mainFrame)?.executeJavaScript(`document.getElementById("a").click()`, true);
    }, [address, frame] as const);
    await expect.poll(() => sent.some((one) => one.includes("/basket"))).toBe(true);
    return sent.find((one) => one.includes("/basket")) ?? "";
  };
  const signedInAt = (host: string): string => `${host}/basket lasting=${MARKER}; short=${MARKER}`;
  // Pages with nothing of their own in the way of the press.
  expect(await press(`${SHOP}links`, false)).toBe(signedInAt("shop.test"));
  expect(await press(`${SHOP}to-mail`, false)).toBe("mail.test/basket ");
  // Sent on from the same site to another one, by its server or by its page: there the tab is an ordinary one.
  for (const way of ["to-out", "to-on"]) {
    expect(await press(`${SHOP}${way}`, false), way).toBe("mail.test/basket ");
    await expect.poll(async () => (await shown()).at(-1), { message: way }).toBe(`${MAIL}basket ordinary`);
  }
  expect(await press(`${SHOP}advert`, true)).toBe("shop.test/basket ");
  expect(await press(`${SHOP}letter`, true)).toBe("shop.test/basket ");
  expect(await press("http://advert.test/inner", false)).toBe("shop.test/basket ");
});

/** The page takes itself elsewhere. */
const leave = (address: string, to: string): Promise<unknown> => inPage(address, `void setTimeout(() => (location.href = "${to}"), 0)`);

test("two kept sites that signed in through the same third can both go there again, and only from an address the owner typed", async () => {
  await start();
  for (const site of [SHOP, "http://advert.test/"]) {
    const id = await go(`${site}sign-in`);
    await leave(`${site}sign-in`, `${MAIL}sign-in`);
    await there(id, `${MAIL}sign-in`);
    await leave(`${MAIL}sign-in`, `${site}sign-in`);
    await there(id, `${site}sign-in`);
    expect(await call("keep", id)).toMatchObject({ kept: true, saved: true });
    await there(id, `${site}sign-in`);
    await act({ do: "close", tab: id });
  }
  for (const site of [SHOP, "http://advert.test/"]) {
    await act({ do: "new" });
    const id = (await state()).open ?? 0;
    await act({ do: "open", tab: id, words: `${site}out` });
    await there(id, `${MAIL}basket`);
    expect([(await shown()).at(-1), sent.at(-1)], site).toEqual([`${MAIL}basket kept`, `mail.test/basket lasting=${MARKER}; short=${MARKER}`]);
  }
});

/** The owner clicks beside everything in that page. */
async function press(address: string): Promise<void> {
  await studio().evaluate(({ webContents }, at) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL() === at);
    for (const type of ["mouseDown", "mouseUp"] as const) contents?.sendInputEvent({ type, x: 5, y: 300, button: "left", clickCount: 1 });
  }, address);
  await new Promise((done) => setTimeout(done, 200));
}

test("once the owner has pressed something, a kept page may lead elsewhere in its tab, also after an address that nothing came of", async () => {
  await start();
  const id = await signIn(SHOP);
  const at = `${SHOP}sign-in`;
  await new Promise((done) => setTimeout(done, 700));
  await act({ do: "open", tab: id, words: `${SHOP}nothing` });
  await expect.poll(() => sent.some((one) => one.includes("/nothing"))).toBe(true);
  await there(id, at);
  await press(at);
  await leave(at, `${MAIL}basket`);
  await there(id, `${MAIL}basket`);
  expect(await shown()).toEqual([`${MAIL}basket kept`]);
});

test("after a lock, a tab that another site led there isn't the owner's choice to the site, and their own tab is", async () => {
  await start();
  const id = await signIn(SHOP);
  await new Promise((done) => setTimeout(done, 700));
  await press(`${SHOP}sign-in`);
  await leave(`${SHOP}sign-in`, MAIL);
  await there(id, MAIL);
  await leave(MAIL, `${SHOP}basket`);
  await there(id, `${SHOP}basket`);
  await go(SHOP);
  expect(await shown()).toEqual([`${SHOP}basket kept`, `${SHOP} kept`]);
  await call("lock");
  expect(await call("unlock")).toEqual({ ok: true });
  sent = [];
  for (const { id: back, address } of (await state()).tabs) {
    await act({ do: "pick", tab: back });
    await there(back, address);
  }
  // The sign-in is one that a site gets only for what the owner chose.
  expect(sent).toEqual(["shop.test/basket ", `shop.test/ lasting=${MARKER}`]);
  // One click further, the site knows them again.
  await leave(`${SHOP}basket`, `${SHOP}sign-in`);
  await expect.poll(() => sent.at(-1)).toBe(`shop.test/sign-in lasting=${MARKER}`);
});

/** Clicks the link in the frame of that page. */
const inFrame = (address: string): Promise<void> =>
  studio().evaluate(async ({ webContents }, at) => void (await webContents.getAllWebContents().find((c) => c.getURL() === at)?.mainFrame.frames[0]?.executeJavaScript(`void setTimeout(() => document.getElementById("a").click(), 0)`, true)), address);

test("after a lock no site gets more for an address than before it, whoever sent the tab there", async () => {
  await start();
  for (const site of [MAIL, SHOP]) await signIn(site);
  await expect.poll(shown).toEqual([`${MAIL}sign-in kept`, `${SHOP}sign-in kept`]);
  const id = (await state()).tabs.find(({ address }) => address.startsWith(SHOP))?.id ?? 0;
  const ways: readonly [string, string, () => Promise<unknown>][] = [
    // Two steps on another site: the second is that site's own.
    ["a site's own second step", `${MAIL}basket`, async () => (await leave(`${SHOP}sign-in`, MAIL), await there(id, MAIL), leave(MAIL, `${MAIL}basket`))],
    ["a site's own form", `${MAIL}form`, () => inPage(`${MAIL}basket`, `void setTimeout(() => { const form = document.createElement("form"); form.action = "/form"; form.method = "post"; document.body.append(form); form.submit(); }, 0)`)],
    ["a site's own way over another", `${MAIL}back`, () => leave(`${MAIL}form`, "http://advert.test/over")],
    ["a frame of another site", `${SHOP}basket`, async () => (await act({ do: "open", tab: id, words: `${SHOP}framed` }), await there(id, `${SHOP}framed`), await new Promise((done) => setTimeout(done, 700)), await press(`${SHOP}framed`), inFrame(`${SHOP}framed`))],
  ];
  await new Promise((done) => setTimeout(done, 700));
  await press(`${SHOP}sign-in`);
  const cookies = (): string => (sent.at(-1) ?? "").includes("lasting=") ? "signed in" : "not signed in";
  const seen: string[] = [];
  for (const [what, address, go] of ways) {
    await go();
    await there(id, address);
    seen.push(`${what}: ${cookies()}`);
    const before = cookies();
    const brought = await studio().evaluate((_electron, [handle, tab]) => (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.tabs("kept").find((one) => one.id === tab)?.brought === true, [OWN_TABS_TEST_HANDLE, id] as const);
    expect(brought, what).toBe(before === "not signed in");
  }
  expect(seen).toEqual(["a site's own second step: signed in", "a site's own form: signed in", "a site's own way over another: signed in", "a frame of another site: not signed in"]);
  await call("lock");
  expect(await call("unlock")).toEqual({ ok: true });
  const back = (await state()).tabs.find(({ address }) => address === `${SHOP}basket`)?.id ?? 0;
  await act({ do: "pick", tab: back });
  await there(back, `${SHOP}basket`);
  expect(sent.at(-1)).toBe("shop.test/basket ");
});

test("what another site chose isn't the owner's choice after a lock: its window, a way back, a reload, and where the site sends it on", async () => {
  await start();
  const signedIn = (path: string): boolean => (sent.filter((one) => one.startsWith(`shop.test${path} `)).at(-1) ?? "").includes("lasting=");
  /** Locked, unlocked and picked again. */
  const lockAndBack = async (address: string, arrives = address): Promise<void> => {
    await call("lock");
    expect(await call("unlock")).toEqual({ ok: true });
    const id = (await state()).tabs.find((tab) => tab.address === address)?.id ?? 0;
    sent = [];
    await act({ do: "pick", tab: id });
    await there(id, arrives);
  };
  const own = await go(`${SHOP}sign-in`);
  await go(`${MAIL}links`);
  await press(`${MAIL}links`);
  await inPage(`${MAIL}links`, `document.getElementById("a").click()`);
  await expect.poll(shown).toContain(`${SHOP}basket ordinary`);
  await expect.poll(async () => (await state()).tabs.find((tab) => tab.address === `${SHOP}basket`)?.loading).toBe(false);
  expect(signedIn("/basket")).toBe(false);
  expect(await call("keep", own)).toMatchObject({ kept: true });
  await expect.poll(shown).toContain(`${SHOP}basket kept`);
  await lockAndBack(`${SHOP}basket`);
  expect(signedIn("/basket")).toBe(false);

  /** A kept tab of the owner's that another site then leads to `path`. */
  const led = async (path: string): Promise<number> => {
    for (const { id } of (await state()).tabs) await act({ do: "close", tab: id });
    sendsOn = false;
    const id = await go(`${SHOP}first`);
    expect(signedIn("/first")).toBe(true);
    await new Promise((done) => setTimeout(done, 700));
    await press(`${SHOP}first`);
    await leave(`${SHOP}first`, MAIL);
    await there(id, MAIL);
    await leave(MAIL, `${SHOP}${path}`);
    await there(id, `${SHOP}${path}`);
    return id;
  };
  const before: string[] = [];
  for (const how of ["the owner's Back", "the page's own way back"]) {
    const id = await led("basket");
    await leave(`${SHOP}basket`, `${SHOP}next`);
    await there(id, `${SHOP}next`);
    sent = [];
    if (how === "the owner's Back") await act({ do: "back", tab: id });
    else await inPage(`${SHOP}next`, "void setTimeout(() => history.back(), 0)");
    await there(id, `${SHOP}basket`);
    before.push(`${how}: ${sent.length} asked, ${signedIn("/basket") ? "signed in" : "not signed in"}`);
    await lockAndBack(`${SHOP}basket`);
    expect(signedIn("/basket"), how).toBe(false);
  }
  const id = await led("go");
  sendsOn = true;
  sent = [];
  await act({ do: "reload", tab: id });
  await there(id, `${SHOP}landed`);
  before.push(`a reload that is sent on: ${signedIn("/landed") ? "signed in" : "not signed in"}`);
  await lockAndBack(`${SHOP}landed`);
  expect(signedIn("/landed"), "a reload").toBe(false);

  await led("go");
  await call("lock");
  sendsOn = true;
  await lockAndBack(`${SHOP}go`, `${SHOP}landed`);
  expect(signedIn("/landed"), "sent on after a lock").toBe(false);
  await lockAndBack(`${SHOP}landed`);
  expect(signedIn("/landed"), "after a second lock").toBe(false);

  // Back to the owner's own page is the owner's, before and after.
  const typed = await led("basket");
  await act({ do: "back", tab: typed });
  await there(typed, MAIL);
  await act({ do: "back", tab: typed });
  await there(typed, `${SHOP}first`);
  expect(signedIn("/first")).toBe(true);
  // Forward to what the other site chose is still that site's doing, and back once more the owner's.
  for (const [way, ...addresses] of [["forward", MAIL, `${SHOP}basket`], ["back", MAIL, `${SHOP}first`]] as const) {
    sent = [];
    for (const address of addresses) {
      await act({ do: way, tab: typed });
      await there(typed, address);
    }
    expect([signedIn("/basket"), signedIn("/first")], way).toEqual([false, way === "back"]);
    const [tab] = await studio().evaluate((_electron, handle) => (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.tabs("kept") ?? [], OWN_TABS_TEST_HANDLE);
    expect(tab?.brought === true, way).toBe(way === "forward");
  }
  await lockAndBack(`${SHOP}first`);
  expect(signedIn("/first"), "the owner's own page").toBe(true);
  // Chromium itself held the sign-in back each time.
  expect(before).toEqual(["the owner's Back: 1 asked, not signed in", "the page's own way back: 1 asked, not signed in", "a reload that is sent on: not signed in"]);
});

test("the screen's lock, sleep and another person's account lock it at once, and only the last forgets the tabs", async () => {
  await start();
  await signIn(SHOP);
  for (const [away, waiting] of [["lock-screen", 1], ["suspend", 1], ["user-did-resign-active", 0]] as const) {
    await call("unlock");
    await call("open", "shop.test");
    await expect.poll(pages, { message: away }).toBe(1);
    await studio().evaluate(({ powerMonitor }, name) => void powerMonitor.emit(name), away);
    expect([await call("locked"), await call("waiting")], away).toEqual([true, waiting]);
    await expect.poll(async () => [await pages(), await held()], { message: away }).toEqual([0, []]);
  }
});

test("the owner's own keys in a page keep it open, and it locks once they stop", async () => {
  await start(6_000);
  await signIn(SHOP);
  for (let i = 0; i < 14; i += 1) {
    await studio().evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().startsWith("http"))?.sendInputEvent({ type: "keyDown", keyCode: "a" }));
    await new Promise((done) => setTimeout(done, 600));
  }
  expect(await call("locked")).toBe(false);
  await expect.poll(() => call("locked"), { timeout: 15_000 }).toBe(true);
  expect(await pages()).toBe(0);
});

test("Sign out of everything works while locked, closes every tab, and nothing comes back", async () => {
  await start();
  await signIn(SHOP);
  await call("lock");
  await go(`${MAIL}sign-in`);
  expect([lockedFile(), await held("own")]).toEqual([true, ["mail.test lasting", "mail.test short"]]);
  expect(await call("signOutOfEverything")).toEqual({ ok: true });
  expect([lockedFile(), plain(), await shown(), await held("own"), await call("waiting")]).toEqual([false, [], [], [], 0]);
  await call("unlock");
  await go(SHOP);
  expect(sent.at(-1)).toBe("shop.test/ ");
});

test("neither the kernel nor the log hears of any of it", async () => {
  await start();
  const before = kernel?.requests.length ?? 0;
  await signIn(SHOP);
  await signIn(MAIL);
  await call("lock");
  await call("unlock");
  await call("signOutOf", "mail.test");
  await call("signOutOfEverything");
  // The tabs' own screen may ask the kernel for what it always asks for, never with a word of theirs.
  const heard = JSON.stringify([kernel?.requests.slice(before), kernel?.heartbeats, output]);
  for (const word of [MARKER, "shop.test", "mail.test", "signed-in", "kept"]) expect(heard).not.toContain(word);
});

test("a page that keeps setting cookies leaves none behind when it is signed out", async () => {
  test.slow();
  await start();
  // All of it runs inside the app, and starts from its own loop. A call from here can cut into Node in the middle of a read, and
  // stopping the browser at that point is an error that Studio itself can't make.
  const left = await studio().evaluate(
    (_electron, [handle, tabsHandle, address]) =>
      new Promise<string[]>((done, fail) => {
        const sites = (globalThis as unknown as Record<string, SignedInSites>)[handle] as SignedInSites;
        const tabs = (globalThis as unknown as Record<string, OwnerBrowser>)[tabsHandle] as OwnerBrowser;
        const wait = (ms: number): Promise<void> => new Promise((over) => setTimeout(over, ms));
        const rounds = async (): Promise<string[]> => {
          const found: string[] = [];
          for (let i = 0; i < 25; i += 1) {
            tabs.act({ do: "new" });
            const id = tabs.state().open;
            tabs.act({ do: "open", tab: id, words: address });
            for (let tries = 0; tries < 100 && tabs.state().tabs.find((tab) => tab.id === id)?.page !== true; tries += 1) await wait(20);
            await wait(100);
            const kept = await sites.keep(id ?? 0);
            if (!kept.kept || !kept.saved || kept.left) found.push(`round ${i}: ${JSON.stringify(kept)}`);
            for (const cookie of await tabs.session("own").cookies.get({})) found.push(`round ${i}: ordinary after keeping ${cookie.name}`);
            await wait(60 + i * 3);
            const said = await sites.signOutOfEverything();
            if (!said.ok) found.push(`round ${i}: ${said.why}`);
            await wait(100);
            for (const store of ["kept", "own"] as const) for (const cookie of await tabs.session(store).cookies.get({})) found.push(`round ${i}: ${store} ${cookie.name}`);
          }
          return found;
        };
        setImmediate(() => void rounds().then(done, fail));
      }),
    [SIGNED_IN_TEST_HANDLE, OWN_TABS_TEST_HANDLE, `${SHOP}busy`] as const,
  );
  expect(left).toEqual([]);
});

test("Chromium losing the store locks it, and the saved sign-in is still good", async () => {
  await start();
  await signIn(SHOP);
  await call("lock");
  await call("unlock");
  // More than once: most times, but not every time, the first call after it goes to the process that is gone.
  for (let i = 0; i < 4; i += 1) {
    await studio().evaluate(({ app: electron }) => {
      const network = electron.getAppMetrics().find((metric) => metric.serviceName === "network.mojom.NetworkService");
      process.kill(network?.pid ?? Number.NaN, "SIGKILL");
    });
    await expect.poll(() => call("locked")).toBe(true);
    expect(await call("unlock")).toEqual({ ok: true });
    expect(await held()).toEqual(["shop.test lasting"]);
  }
});

test("what the public browser stored is off the disk after signing out and one restart", async () => {
  await start();
  const visit = () => studio().evaluate((_electron, [handle, to]) => (globalThis as unknown as Record<string, StudioBrowser>)[handle]?.open(to), [BROWSER_TEST_HANDLE, SHOP] as const);
  expect(await visit()).toMatchObject({ ok: true });
  await studio().evaluate(({ session }) => session.fromPartition("persist:studio-browser").flushStorageData());
  await expect.poll(() => plain().length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(await call("signOutOfEverything")).toEqual({ ok: true });
  await studio().close();
  await start();
  expect(plain()).toEqual([]);
  expect(await visit()).toMatchObject({ ok: true });
});
