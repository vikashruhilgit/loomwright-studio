// Windows that a page of the owner's opens and can talk to (D290), in the built app: a sign-in of the usual kinds, the limits each
// window has, what an empty one shows, and who may send which page elsewhere. Every page is this test's own. A sign-in button in a
// frame needs the real mouse: `own-tabs-input.spec.ts`.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { browserScene } from "./fixtures/browser-page";
import { startOwnPages } from "./fixtures/own-pages";
import type { OwnPages } from "./fixtures/own-pages";

const button = (id: string, code: string): string => `<button id="${id}" style="display:block;width:300px;height:36px" onclick="${code}">${id}</button>`;
const SIGN_IN = "http://two.test/sign-in";
const PAGES = {
  "/shop": `<script>onmessage = (e) => { document.title = "Signed in as " + e.data; }</script>
    ${button("window", `window.w = window.open('${SIGN_IN}', 'w', 'width=400,height=500,zoomFactor=3,nodeIntegration=yes,javascript=no')`)}
    ${button("later", `window.w = window.open('', 'w', 'width=400'); setTimeout(() => { w.location = '${SIGN_IN}'; }, 600)`)}
    ${button("posted", "window.w = window.open('about:blank', 'posted'); document.getElementById('form').submit()")}
    ${button("writes", "window.w = window.open(''); w.document.write('<title>Receipt</title><p>Receipt</p>')")}
    ${button("alone", `window.w = window.open('${SIGN_IN}', '_blank', 'noopener')`)}
    ${button("nothing", "")}
    <form id="form" method="post" action="${SIGN_IN}" target="posted"><input name="q" value="1"></form>
    <a id="link" target="_blank" href="${SIGN_IN}" style="display:block;height:36px">link</a>`,
  "/sign-in": `<h1>Sign in</h1>${button("yes", "opener.postMessage('Ada', '*'); window.close()")}`,
  "/next": "<h1>Next</h1>",
  "/cookies": "<h1>Cookies</h1>",
  "/echo": "<h1>Echo</h1>",
  "/leads": `${button("cross", "window.open('http://two.test/echo')")}
    ${button("cut", "window.open('http://two.test/echo', '_blank', 'noopener')")}
    ${button("onward", "window.open('/to-two')")}
    ${button("late", "setTimeout(() => window.open('http://two.test/next'), 1200)")}
    ${button("own", "window.open('/echo')")}
    <a id="link" target="_blank" href="http://two.test/echo" style="display:block;height:36px">link</a>
    <a id="ownLink" target="_blank" href="/echo" style="display:block;height:36px">own link</a>`,
};
let app: ElectronApplication;
let kernel: FixtureKernel;
let pages: OwnPages;
let page: Page;
let dir = "";

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-own-windows-"));
  pages = await startOwnPages(PAGES);
  const scene = browserScene("idle");
  kernel = await startFixtureKernel({
    routes: {
      "GET /browser/tasks": () => ({ status: 200, body: scene.tasks }),
      "GET /agents": () => ({ status: 200, body: scene.agents }),
      "GET /agents/:id/edit": ({ params }) => ({ status: 200, body: scene.edit(params.id ?? "") }),
    },
  });
  app = await launchApp({ ...kernel.env, ...pages.env }, join(dir, "profile"));
  page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/browser"));
  await list().getByRole("button", { name: /^New tab/ }).click();
  await field().fill("http://one.test/shop");
  await field().press("Enter");
  await expect(tab("Page /shop")).toBeVisible();
  await expect(box()).toHaveAttribute("data-there", "");
  // Studio's own pages: its window and the box for Find. Until that box has loaded it has no address, and would count as one of the owner's.
  await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => c.getURL().startsWith("file:")).length)).toBe(2);
});
test.afterEach(async () => {
  await app.close().catch(() => undefined);
  await kernel.close();
  await pages.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const list = () => page.getByRole("list", { name: "Tabs" });
const tab = (name: string) => list().getByRole("button", { name, exact: true });
const field = () => page.getByRole("textbox", { name: "Address or search" });
const box = () => page.getByTestId("own-page");
/** The pages of the owner's tabs, oldest first, by what their address ends with; "" for an empty one. */
const all = (): Promise<string[]> => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => !c.getURL().startsWith("file:")).sort((a, b) => a.id - b.id).map((c) => c.getURL().replace(/^about:blank$/, "").replace(/^https?:\/\/[^/]*/, "")));
/** Runs a script in the page whose address ends so. */
const inside = <T>(end: string, code: string): Promise<T> =>
  app.evaluate(({ webContents }, [where, script]) => webContents.getAllWebContents().find((c) => c.getURL().endsWith(where))?.executeJavaScript(script) as never, [end, code] as const);
/** A click as Chromium gets it from the mouse. */
async function press(end: string, id: string): Promise<void> {
  const [x, y] = await inside<[number, number]>(end, `(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return [Math.round(r.x + 20), Math.round(r.y + 15)]; })()`);
  await app.evaluate(({ webContents }, [where, left, top]) => {
    const found = webContents.getAllWebContents().find((c) => c.getURL().endsWith(where));
    for (const type of ["mouseDown", "mouseUp"] as const) found?.sendInputEvent({ type, x: left, y: top, button: "left", clickCount: 1 });
  }, [end, x, y] as const);
}

test("a sign-in window tells the page behind it, closes, and the owner is back at that page", async () => {
  for (const how of ["window", "later", "posted"]) {
    await press("/shop", how);
    await expect(tab("Page /sign-in")).toBeVisible();
    await expect(field()).toHaveValue(SIGN_IN);
    await expect(box()).toHaveAttribute("data-there", "");
    await press("/sign-in", "yes");
    await expect(tab("Signed in as Ada")).toBeVisible();
    await expect(tab("Page /sign-in")).toHaveCount(0);
    await expect(field()).toHaveValue("http://one.test/shop");
    await inside("/shop", "document.title = 'Page /shop'");
    await expect(tab("Page /shop")).toBeVisible();
    // After a page closed itself nothing takes a click for a moment.
    await page.waitForTimeout(700);
  }
  expect(pages.asked.filter((a) => a.endsWith("two.test/sign-in"))).toEqual(["GET two.test/sign-in", "GET two.test/sign-in", "POST two.test/sign-in"]);
});

test("a new window has every limit of the first page, whatever the page asks for", async () => {
  const settings = (): Promise<Record<string, unknown>[]> =>
    app.evaluate(({ webContents, session }) =>
      webContents.getAllWebContents().filter((c) => !c.getURL().startsWith("file:")).sort((a, b) => a.id - b.id).map((c) => {
        const { session: _store, ...said } = (c as unknown as { getLastWebPreferences(): Record<string, unknown> }).getLastWebPreferences();
        return { ...said, ownStore: c.session === session.fromPartition("studio-own-tabs"), rtc: c.getWebRTCIPHandlingPolicy(), zoom: c.getZoomFactor() };
      }),
    );
  for (const how of ["window", "writes", "alone", "link"]) {
    await press("/shop", how);
    await expect.poll(async () => (await all()).length).toBe(2);
    const [first, made] = await settings();
    expect(first).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, disableDialogs: true, ownStore: true });
    expect(made).toEqual(first);
    if (how !== "writes") {
      await expect(tab("Page /sign-in")).toBeVisible();
      await expect(box()).toHaveAttribute("data-there", "");
      expect(await inside("/sign-in", `[typeof require, typeof window.documentPictureInPicture, typeof window.showOpenFilePicker, document.pictureInPictureEnabled, confirm("x"), opener !== null, open("http://one.test/next")]`)).toEqual(["undefined", "undefined", "undefined", false, false, how === "window", null]);
    }
    await page.getByRole("button", { name: /^Close (Page \/sign-in|New window)$/ }).click();
    await expect.poll(async () => (await all()).length).toBe(1);
    await expect(list().getByRole("listitem")).toHaveCount(3);
  }
});

test("a page that writes into an empty window isn't shown, and the window goes with the page", async () => {
  await press("/shop", "writes");
  await expect(tab("New window")).toBeVisible();
  await expect(page.getByText("Opening…", { exact: true })).toBeVisible();
  // It gives itself an address without loading anything.
  await inside("/shop", "w.document.defaultView.history.pushState(0, '', '/pretend'); 1");
  await expect(page.getByTestId("own-trouble")).toContainText("Studio doesn't show this window");
  await expect(tab("New window")).toBeVisible();
  await expect(field()).toHaveValue("");
  await expect(box()).toHaveCount(0);
  await expect(field()).not.toBeFocused();
  await inside("/shop", "location.href = '/next'; 1");
  await expect(tab("New window")).toHaveCount(0);
  await expect(field()).toHaveValue("http://one.test/next");
});

test("neither page swaps the other or brings itself forward, but right after the owner's press the page may send its window on", async () => {
  await press("/shop", "window");
  await expect(tab("Page /sign-in")).toBeVisible();
  await expect(box()).toHaveAttribute("data-there", "");
  // The window and the page behind it.
  expect(await inside("/sign-in", "(() => { try { opener.location = 'http://two.test/next'; return 'sent'; } catch (e) { return e.name; } })()")).toBe("SecurityError");
  await page.waitForTimeout(2_200);
  await inside("/shop", "w.location = 'http://two.test/next'; w.focus(); 1");
  await inside("/sign-in", "opener.focus(); 1");
  await page.waitForTimeout(700);
  expect(await all()).toEqual(["/shop", "/sign-in"]);
  await expect(field()).toHaveValue(SIGN_IN);
  await tab("Page /shop").click();
  await press("/shop", "nothing");
  await inside("/shop", "w.location = 'http://two.test/next'; 1");
  await expect(tab("Page /next")).toBeVisible();
  await expect(field()).toHaveValue("http://one.test/shop");
  // Sent back to nothing, it is no page to look at any more.
  await inside("/shop", "w.location = 'about:blank'; 1");
  await expect(tab("New window")).toBeVisible();
});

test("an address the owner types in the window ends the link", async () => {
  await press("/shop", "window");
  await expect(tab("Page /sign-in")).toBeVisible();
  await field().fill("http://two.test/next");
  await field().press("Enter");
  await expect(tab("Page /next")).toBeVisible();
  expect(await inside("/next", "opener === null")).toBe(true);
  expect(await inside("/shop", "w.closed")).toBe(true);
  await expect.poll(all).toEqual(["/shop", "/next"]);
});

async function type(address: string): Promise<void> {
  await field().fill(address);
  await field().press("Enter");
  await expect(field()).toHaveValue(address);
  await expect(box()).toHaveAttribute("data-there", "");
}

test("a site gets the cookies it keeps from other sites only from the owner's typing or its own pages", async () => {
  await type("http://two.test/cookies");
  await type("http://two.test/echo");
  expect(pages.brought.splice(0)).toEqual(["lax strict"]);
  const opened = async (id: string): Promise<string[]> => {
    await press("/leads", id);
    await expect(tab("Page /echo")).toBeVisible();
    await expect(box()).toHaveAttribute("data-there", "");
    await page.getByRole("button", { name: "Close Page /echo" }).click();
    await expect(tab("Page /echo")).toHaveCount(0);
    await page.waitForTimeout(700);
    return pages.brought.splice(0);
  };
  await type("http://one.test/leads");
  for (const id of ["cross", "cut", "onward", "link"]) expect([id, await opened(id)]).toEqual([id, ["lax"]]);
  // Held back, and opened at the owner's word.
  await inside("/leads", "window.open('http://two.test/echo'); 1");
  await expect(page.getByTestId("own-note")).toContainText("It leads to http://two.test");
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: "Open it" }).click();
  await expect(tab("Page /echo")).toBeVisible();
  await expect(box()).toHaveAttribute("data-there", "");
  await expect(page.getByRole("button", { name: "Back", exact: true })).toBeDisabled();
  expect(pages.brought.splice(0)).toEqual(["lax"]);
  // The address that stands there, typed by the owner.
  await type("http://two.test/echo");
  await expect.poll(() => pages.brought.splice(0)).toEqual(["lax strict"]);
  await page.getByRole("button", { name: "Close Page /echo" }).click();
  await page.waitForTimeout(700);
  await type("http://two.test/leads");
  for (const id of ["own", "ownLink"]) expect([id, await opened(id)]).toEqual([id, ["lax strict"]]);
});

test("a window from a page the owner has left opens behind the tab they went to", async () => {
  await type("http://one.test/leads");
  await list().getByRole("button", { name: /^New tab/ }).click();
  await expect(field()).toHaveValue("");
  await type("http://one.test/shop");
  await tab("Page /leads").click();
  await press("/leads", "late");
  await tab("Page /shop").click();
  await expect(tab("Page /next")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(tab("Page /shop")).toHaveAttribute("aria-current", "true");
  await expect(field()).toHaveValue("http://one.test/shop");
});

test("a page can't name what stands in its window's place", async () => {
  await inside("/shop", `document.getElementById("nothing").onclick = () => { window.w = window.open('${SIGN_IN}', 'w', 'webContents=1,width=300'); }; 1`);
  await press("/shop", "nothing");
  await expect(tab("Page /sign-in")).toBeVisible();
  await expect(box()).toHaveAttribute("data-there", "");
  expect(await inside("/sign-in", "window.opener === null")).toBe(true);
  expect(await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length)).toBe(1);
  await expect.poll(all).toEqual(["/shop", "/sign-in"]);
});
