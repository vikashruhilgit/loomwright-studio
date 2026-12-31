// Filling in a saved login (D333) in the real app: made-up sites over https that this file serves, made-up logins, and a stand-in for the
// wallet's helper, so nobody is asked. No real site is visited.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import type { Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import type { OwnerBrowser } from "../electron/browser/owner-browser";
import { BROWSER_TEST_ENV, OWN_TABS_TEST_HANDLE } from "../electron/browser/test-seam";
import type { BrowserTestSetup } from "../electron/browser/test-seam";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { FILL_PAGES, IN_FIELDS, PASSWORD as ODD, USERNAME } from "./fixtures/fill-pages";

test.skip(process.platform === "win32", "Windows has no wallet helper yet, and starts no script as a program");

const SITE = "https://shop.test";
const PASSWORD = "made-up pässword 4e1f";
const FORM = `<form action="/in" method="post"><input class="n" name="who" autocomplete="username"><input class="p" id="p" name="word" type="password"><button id="go" style="width:120px;height:40px">Sign in</button></form>`;
let server: Server;
let dir = "";
let profile = "";
let output = "";
let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;
/** What the made-up site was sent. */
let sent: string[] = [];

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-made-up-site-"));
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  // Made for this run, and nobody trusts it but this test.
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=shop.test", "-keyout", key, "-out", cert], { stdio: "ignore" });
  server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    if (req.url === "/in") {
      let body = "";
      req.on("data", (chunk) => (body += String(chunk)));
      return void req.on("end", () => {
        sent.push(body);
        res.writeHead(303, { Location: "/account", "Set-Cookie": "lasting=made-up; Max-Age=86400; HttpOnly; Secure" }).end();
      });
    }
    const page = FILL_PAGES[Number(/^\/page\/(\d+)$/.exec(req.url ?? "")?.[1])];
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html><title>shop</title>${page?.html ?? (req.url === "/account" ? "<h1>Hello</h1>" : FORM)}`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  kernel = await startFixtureKernel();
});
test.afterAll(async () => {
  server.close();
  await kernel?.close();
  rmSync(dir, { recursive: true, force: true });
});
test.beforeEach(() => {
  output = "";
  sent = [];
  profile = mkdtempSync(join(tmpdir(), "studio-tabs-e2e-"));
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(profile, { recursive: true, force: true });
});

const studio = (): ElectronApplication => app as ElectronApplication;
async function start(): Promise<Page> {
  const { port } = server.address() as AddressInfo;
  const setup: BrowserTestSetup = { hosts: { "shop.test": port, "other.test": port }, allow: ["shop.test", "other.test"], wallet: { program: join(import.meta.dirname, "fixtures", "wallet-stand-in.mjs") } };
  app = await launchApp({ ...kernel?.env, [BROWSER_TEST_ENV]: JSON.stringify(setup) }, profile);
  for (const stream of [app.process().stdout, app.process().stderr]) stream?.on("data", (chunk) => (output += String(chunk)));
  const window = await app.firstWindow();
  await window.evaluate(() => void (location.hash = "#/browser"));
  await studio().evaluate((_electron, handle) => (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.session("own").setCertificateVerifyProc((_request, answer) => answer(0)), OWN_TABS_TEST_HANDLE);
  return window;
}
const act = (action: object): Promise<void> => studio().evaluate((_electron, [handle, what]) => (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.act(what), [OWN_TABS_TEST_HANDLE, action] as const);
type Shown = { readonly tabs: readonly { readonly id: number; readonly address: string; readonly loading: boolean; readonly fills?: string }[]; readonly open: number | null };
const state = (): Promise<Shown> => studio().evaluate((_electron, handle) => (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.state() as never, OWN_TABS_TEST_HANDLE);
const front = async () => {
  const { tabs, open } = await state();
  return tabs.find(({ id }) => id === open);
};
async function go(address: string, anew = false): Promise<number> {
  if (anew) await act({ do: "new" });
  const id = (await state()).open ?? 0;
  await act({ do: "open", tab: id, words: address });
  await expect.poll(front).toMatchObject({ address, loading: false });
  return id;
}
const inPage = <T>(address: string, code: string): Promise<T> =>
  studio().evaluate(({ webContents }, [at, text]) => webContents.getAllWebContents().find((c) => c.getURL() === at)?.executeJavaScript(text, true) as Promise<never>, [address, code] as const);
/** The owner's own keys in the page, as Electron takes them. */
async function signInByHand(): Promise<void> {
  await go(`${SITE}/form`, true);
  await studio().evaluate(
    async ({ webContents }, [at, name, word]) => {
      const page = webContents.getAllWebContents().find((c) => c.getURL() === at);
      if (page === undefined) throw new Error("no page");
      page.focus();
      const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
      for (const [field, text] of [[".n", name], [".p", word]] as const) {
        await page.executeJavaScript(`document.querySelector("${field}").focus()`, true);
        for (const keyCode of text) {
          for (const type of ["keyDown", "char", "keyUp"] as const) page.sendInputEvent({ type, keyCode });
          await wait(20);
        }
      }
      await wait(600);
      for (const type of ["keyDown", "char", "keyUp"] as const) page.sendInputEvent({ type, keyCode: "Enter" });
    },
    [`${SITE}/form`, USERNAME, PASSWORD] as const,
  );
  await expect.poll(async () => (await front())?.address).toBe(`${SITE}/account`);
}
/** Saves the password, without staying signed in. */
async function save(window: Page): Promise<void> {
  await signInByHand();
  const offer = window.getByTestId("stay-offer");
  await expect(offer).toContainText(USERNAME);
  await window.waitForTimeout(1_000);
  await offer.getByLabel("Stay signed in").uncheck();
  await offer.getByRole("button", { name: "Remember", exact: true }).click();
  await expect.poll(() => files().filter(({ name }) => /^[0-9a-f]{32}\.locked$/.test(name)).length).toBe(1);
  await expect(offer).toHaveCount(0);
  sent = [];
}
const files = () => readdirSync(profile, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
const line = (window: Page) => window.getByTestId("fill-offer");

test("the owner's way: unlocked, filled in after one press, and signed in by their own", async () => {
  let window = await start();
  await save(window);
  await studio().close();

  window = await start();
  await go(`${SITE}/form`, true);
  await window.waitForTimeout(1_500);
  // Locked, nothing says that there is one.
  await expect(line(window)).toHaveCount(0);
  await window.getByTestId("own-row").getByRole("button", { name: "Sign-ins, locked", exact: true }).click();
  await window.getByTestId("sign-ins").getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(line(window)).toContainText(USERNAME);
  await expect(line(window)).toContainText("Saved for shop.test");
  await expect(window.getByTestId("sign-ins")).toHaveCount(0);
  expect(await inPage(`${SITE}/form`, IN_FIELDS)).toEqual(["", ""]);
  await window.waitForTimeout(1_100);
  await line(window).getByRole("button", { name: `Fill in ${USERNAME}`, exact: true }).click();
  await expect.poll(() => inPage(`${SITE}/form`, IN_FIELDS)).toEqual([USERNAME, PASSWORD]);
  await expect(line(window)).toHaveCount(0);
  // Nothing was sent, and the page isn't read for Wright now.
  expect([sent, (await front())?.address]).toEqual([[], `${SITE}/form`]);
  expect(await studio().evaluate((_electron, [handle, at]) => { const tabs = (globalThis as unknown as Record<string, OwnerBrowser>)[handle]; return tabs?.read(tabs.state().open, at); }, [OWN_TABS_TEST_HANDLE, `${SITE}/form`] as const)).toEqual({ ok: false, why: "password" });
  expect(await window.evaluate((word) => document.documentElement.outerHTML.includes(word), PASSWORD)).toBe(false);
  await inPage(`${SITE}/form`, `document.getElementById("go").click()`);
  await expect.poll(async () => (await front())?.address).toBe(`${SITE}/account`);
  // Back, the page is loaded again. Chromium puts the username back, as after typing, and no password.
  await act({ do: "back", tab: (await state()).open });
  await expect.poll(front).toMatchObject({ address: `${SITE}/form`, loading: false });
  expect((await inPage<string[]>(`${SITE}/form`, IN_FIELDS))[1]).toBe("");
  expect(await inPage(`${SITE}/form`, "document.documentElement.outerHTML")).not.toContain(PASSWORD);
  expect(sent.map((body) => Object.fromEntries(new URLSearchParams(body)))).toEqual([{ who: USERNAME, word: PASSWORD }]);
  await studio().close();
  app = undefined;
  const forms = [Buffer.from(PASSWORD), Buffer.from(PASSWORD, "utf16le"), Buffer.from(PASSWORD, "latin1"), Buffer.from(encodeURIComponent(PASSWORD)), Buffer.from(Buffer.from(PASSWORD).toString("base64"))];
  expect([files().filter((entry) => forms.some((form) => readFileSync(join(entry.parentPath, entry.name)).includes(form))).map(({ name }) => name), output.includes(PASSWORD)]).toEqual([[], false]);
});

/** Everything but the finger: the same call as after a press, with something of the page's own in between. */
const fill = (late?: string, moves?: { readonly to: string; readonly after: number }): Promise<"filled" | "nothing" | "unsure" | undefined> =>
  studio().evaluate(
    async ({ webContents }, [handle, site, username, password, between, away]) => {
      const tabs = (globalThis as unknown as Record<string, OwnerBrowser>)[handle];
      const { open, tabs: all = [] } = tabs?.state() ?? {};
      const page = webContents.getAllWebContents().find((c) => c.getURL() === all.find(({ id }) => id === open)?.address);
      const into = await tabs?.fillIn(open ?? 0, site);
      if (into === undefined) return undefined;
      if (between !== undefined) await page?.executeJavaScript(between, true);
      if (away !== undefined) {
        void page?.executeJavaScript(`location.href = ${JSON.stringify(away.to)}`, true).catch(() => undefined);
        await new Promise((done) => setTimeout(done, away.after));
      }
      const done = await into.fill(username, Buffer.from(password));
      into.end();
      return done;
    },
    [OWN_TABS_TEST_HANDLE, SITE, USERNAME, ODD, late, moves] as const,
  );

test("fills ordinary forms, and leaves alone what isn't one or changed meanwhile", async () => {
  test.setTimeout(240_000);
  await save(await start());
  for (const [at, one] of FILL_PAGES.entries()) {
    const address = `${SITE}/page/${at}`;
    await go(address);
    // Its line comes once the page is looked at.
    if (one.fills !== null && one.late === undefined) await expect.poll(async () => (await front())?.fills, { message: one.name }).toBe(SITE);
    const done = await fill(one.late);
    const there = (await front())?.address ?? "";
    expect({ name: one.name, has: await inPage(there, IN_FIELDS), done: done === "filled" }).toEqual({ name: one.name, has: one.fills ?? ["", ""], done: (one.fills?.[1] ?? "") !== "" });
    if (one.html.includes('id="heard"')) expect(await inPage(there, `document.getElementById("heard").textContent`)).toBe("heard");
  }
});

test("a page that comes in between gets nothing, however closely it comes", async () => {
  test.setTimeout(240_000);
  await save(await start());
  const got: (readonly [string, string])[] = [];
  for (let turn = 0; turn < 30; turn += 1) {
    await go(`${SITE}/form`);
    const to = turn % 2 === 0 ? "https://other.test/form" : `${SITE}/other-form`;
    await fill(undefined, { to, after: turn % 10 });
    await expect.poll(front).toMatchObject({ address: to, loading: false });
    got.push(await inPage(to, IN_FIELDS));
  }
  expect(got).toEqual(Array(30).fill(["", ""]));
});
