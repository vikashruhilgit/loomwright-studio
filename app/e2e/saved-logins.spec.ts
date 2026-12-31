// Saving a password after a sign-in (D328) in the real app: a made-up site over https that this file serves, made-up logins, and a
// stand-in for the wallet's helper, so nobody is asked. No real site is visited.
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

test.skip(process.platform === "win32", "Windows has no wallet helper yet, and starts no script as a program");

const SHOP = "https://shop.test/";
const PASSWORD = "made-up pässword 7d2c";
const NEW = "another made-up 91ab";
const FORM = `<form action="/in" method="post"><input name="who" autocomplete="username"><input id="p" name="word" type="password"><button id="go" style="width:120px;height:40px">Sign in</button></form>`;
let server: Server;
let dir = "";
let profile = "";
let output = "";
let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-made-up-site-"));
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  // Made for this run, and nobody trusts it but this test.
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=shop.test", "-keyout", key, "-out", cert], { stdio: "ignore" });
  server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    if (req.url === "/in") return void res.writeHead(303, { Location: "/account", "Set-Cookie": "lasting=made-up; Max-Age=86400; HttpOnly; Secure" }).end();
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html><title>shop</title>${req.url === "/form" ? FORM : "<h1>Hello</h1>"}`);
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
  const setup: BrowserTestSetup = { hosts: { "shop.test": port }, allow: ["shop.test"], wallet: { program: join(import.meta.dirname, "fixtures", "wallet-stand-in.mjs") } };
  app = await launchApp({ ...kernel?.env, [BROWSER_TEST_ENV]: JSON.stringify(setup) }, profile);
  for (const stream of [app.process().stdout, app.process().stderr]) stream?.on("data", (chunk) => (output += String(chunk)));
  const window = await app.firstWindow();
  await window.evaluate(() => void (location.hash = "#/browser"));
  await studio().evaluate((_electron, handle) => (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.session("own").setCertificateVerifyProc((_request, answer) => answer(0)), OWN_TABS_TEST_HANDLE);
  return window;
}
const act = (action: object): Promise<void> => studio().evaluate((_electron, [handle, what]) => (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.act(what), [OWN_TABS_TEST_HANDLE, action] as const);
const state = (): Promise<{ readonly tabs: readonly { readonly id: number; readonly address: string; readonly loading: boolean; readonly login?: object }[]; readonly open: number | null }> =>
  studio().evaluate((_electron, handle) => (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.state() as never, OWN_TABS_TEST_HANDLE);
/** The owner's own keys and mouse in the page, as Electron takes them. */
async function signIn(username: string, password: string, how: "Enter" | "mouse"): Promise<void> {
  await act({ do: "new" });
  const id = (await state()).open ?? 0;
  await act({ do: "open", tab: id, words: `${SHOP}form` });
  await expect.poll(async () => (await state()).tabs.find((tab) => tab.id === id)).toMatchObject({ address: `${SHOP}form`, loading: false });
  await studio().evaluate(
    async ({ webContents }, [at, name, word, way]) => {
      const page = webContents.getAllWebContents().find((c) => c.getURL() === at);
      if (page === undefined) throw new Error("no page");
      page.focus();
      const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const type = async (text: string): Promise<void> => {
        for (const keyCode of text) {
          page.sendInputEvent({ type: "keyDown", keyCode });
          page.sendInputEvent({ type: "char", keyCode });
          page.sendInputEvent({ type: "keyUp", keyCode });
          await wait(20);
        }
      };
      await page.executeJavaScript(`document.forms[0].who.focus()`, true);
      await type(name);
      await page.executeJavaScript(`document.getElementById("p").focus()`, true);
      await type(word);
      await wait(600);
      if (way === "Enter") for (const kind of ["keyDown", "char", "keyUp"] as const) page.sendInputEvent({ type: kind, keyCode: "Enter" });
      else {
        const { x, y } = (await page.executeJavaScript(`(({ x, y, width, height }) => ({ x: Math.round(x + width / 2), y: Math.round(y + height / 2) }))(document.getElementById("go").getBoundingClientRect())`)) as { x: number; y: number };
        for (const kind of ["mouseDown", "mouseUp"] as const) page.sendInputEvent({ type: kind, x, y, button: "left", clickCount: 1 });
      }
    },
    [`${SHOP}form`, username, password, how] as const,
  );
  await expect.poll(async () => (await state()).tabs.find((tab) => tab.id === id)?.address).toBe(`${SHOP}account`);
}
const offer = (window: Page) => window.getByTestId("stay-offer");
const list = (window: Page) => window.getByTestId("sign-ins");
const key = (window: Page) => window.getByRole("button", { name: /^Sign-ins(, locked)?$/ });
const files = () => readdirSync(profile, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
/** Every file that has one of the made-up passwords in plain sight. */
const plain = (): string[] => files().filter((entry) => [PASSWORD, NEW].some((word) => readFileSync(join(entry.parentPath, entry.name)).includes(word))).map(({ name }) => name);
const locked = (): number => files().filter(({ name }) => /^[0-9a-f]{32}\.locked$/.test(name)).length;
const inWindow = (window: Page): Promise<boolean> => window.evaluate(([one, other]) => document.documentElement.outerHTML.includes(one) || document.documentElement.outerHTML.includes(other), [PASSWORD, NEW] as const);

test("the owner's way: saved after a sign-in, listed after a restart, changed and deleted, and no password in plain sight", async () => {
  let window = await start();
  await signIn("ada.lind", PASSWORD, "Enter");
  await expect(offer(window)).toContainText("Remember shop.test?");
  await expect(offer(window)).toContainText("ada.lind");
  expect([locked(), await inWindow(window), JSON.stringify(await state()).includes(PASSWORD)]).toEqual([0, false, false]);
  // It takes no press right as it comes.
  await window.waitForTimeout(1_000);
  await offer(window).getByRole("button", { name: "Remember" }).click();
  await expect.poll(locked).toBe(1);
  await expect(offer(window)).toHaveCount(0);
  // Studio doesn't wait for it when it quits.
  await expect.poll(() => files().some(({ name }) => name === "signed-in.locked")).toBe(true);
  await studio().close();

  window = await start();
  await act({ do: "new" });
  await key(window).click();
  await expect(list(window)).not.toContainText("ada.lind");
  await list(window).getByRole("button", { name: "Unlock" }).click();
  await expect(list(window).getByRole("listitem")).toHaveCount(1);
  await expect(list(window).getByRole("listitem")).toContainText("ada.lind");
  await expect(list(window).getByRole("listitem")).not.toContainText("Signed out");
  await window.waitForTimeout(1_100);
  await list(window).getByRole("button", { name: "Change ada.lind at shop.test" }).click();
  await window.waitForTimeout(1_100);
  await list(window).getByLabel("Password").fill(NEW);
  await list(window).getByRole("button", { name: "Save" }).click();
  await expect(list(window).getByRole("listitem")).toHaveCount(1);
  expect([locked(), await inWindow(window)]).toEqual([1, false]);
  await window.waitForTimeout(1_100);
  await list(window).getByRole("button", { name: "Delete the password of ada.lind at shop.test" }).click();
  await window.waitForTimeout(1_100);
  await list(window).getByRole("button", { name: "Delete the password of ada.lind at shop.test" }).click();
  await expect(list(window).getByRole("listitem")).toContainText("no password saved");
  expect(locked()).toBe(0);
  await studio().close();
  app = undefined;
  expect([plain(), [PASSWORD, NEW].some((word) => output.includes(word))]).toEqual([[], false]);
});

test("sent off with the mouse it is read as well, and after Never for this site nothing is", async () => {
  const window = await start();
  await signIn("ada.lind", PASSWORD, "mouse");
  await expect(offer(window)).toContainText("ada.lind");
  await window.waitForTimeout(1_000);
  await offer(window).getByRole("button", { name: "Never for this site" }).click();
  await expect(offer(window)).toHaveCount(0);
  await signIn("ada.lind", PASSWORD, "Enter");
  await window.waitForTimeout(2_500);
  await expect(offer(window)).toHaveCount(0);
  expect([(await state()).tabs.some(({ login }) => login !== undefined), locked()]).toEqual([false, 0]);
});
