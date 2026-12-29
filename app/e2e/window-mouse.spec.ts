// The mouse on Studio stays Studio's, whatever page is in the window (electron/browser/window-mouse.ts): with a real mouse, a click
// beside the page presses Studio's button, and a drag on the page moves no window. Only on GitHub's machines. The browser task's page
// proves it on the Mac and on Windows; on Linux that one passes without it too.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import type { StudioBrowser } from "../electron/browser/browser";
import { BROWSER_TEST_ENV, BROWSER_TEST_HANDLE } from "../electron/browser/test-seam";
import type { BrowserTestSetup } from "../electron/browser/test-seam";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { startOwnPages } from "./fixtures/own-pages";
import type { OwnPages } from "./fixtures/own-pages";
import { hasRealInput, realInput } from "./real-input";
import type { Spot } from "./real-input";

test.skip(!hasRealInput, "It uses the real mouse, so only GitHub's machines run it.");

/** A page that calls itself a title bar, far beyond its own edges. */
const BAR = `<body style="margin:0;overflow:hidden;user-select:none"><div style="position:fixed;left:-3000px;top:-3000px;width:9000px;height:9000px;-webkit-app-region:drag">x</div>`;
/** A frame that fills its page, for a page that is itself no such bar. */
const FRAME_STYLE = "position:fixed;left:0;top:0;width:100%;height:100%;border:0";
const framing = (address: string): string => `<body style="margin:0"><iframe src="${address}" style="${FRAME_STYLE}"></iframe>`;
const FRAMES = { "the same site": "http://one.test/", "another site": "http://two.test/" };
let app: ElectronApplication;
let kernel: FixtureKernel;
let pages: OwnPages;
let dir = "";

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-window-mouse-"));
  pages = await startOwnPages({ "/": BAR, "/calm": "<p>Nothing here.</p>", "/frame-same": framing(FRAMES["the same site"]), "/frame-other": framing(FRAMES["another site"]) });
  kernel = await startFixtureKernel();
  const setup: BrowserTestSetup = { hosts: { "one.test": pages.port, "two.test": pages.port }, allow: ["one.test"] };
  app = await launchApp({ ...kernel.env, [BROWSER_TEST_ENV]: JSON.stringify(setup) }, join(dir, "profile"));
});
test.afterEach(async () => {
  await app.close().catch(() => undefined);
  await kernel.close();
  await pages.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function inFront(): Promise<Page> {
  const studio = await app.firstWindow();
  await expect(studio.getByTestId("sidebar")).toBeVisible();
  await app.evaluate(({ app: electron, BaseWindow }) => {
    const window = BaseWindow.getAllWindows().find((one) => "webContents" in one);
    window?.setBounds({ x: 40, y: 60, width: 900, height: 500 });
    window?.show();
    window?.moveTop();
    electron.focus({ steal: true });
    window?.focus();
  });
  return studio;
}

/** `shown`: true once the page is in the window again after going to another screen and back. */
async function studioKeepsTheMouse(studio: Page, shown: () => Promise<boolean>): Promise<void> {
  const input = realInput();
  const bounds = (inner: boolean) => app.evaluate(({ BaseWindow }, content) => {
    const window = BaseWindow.getAllWindows().find((one) => "webContents" in one);
    return (content ? window?.getContentBounds() : window?.getBounds()) ?? { x: 0, y: 0, width: 0, height: 0 };
  }, inner);
  const spotOf = async (what: Locator): Promise<Spot> => {
    const [box, at] = [await what.boundingBox(), await bounds(true)];
    if (box === null) throw new Error("not on screen");
    return [Math.round(at.x + box.x + box.width / 2), Math.round(at.y + box.y + box.height / 2)];
  };
  const before = await bounds(false);
  await input.click(await spotOf(studio.getByTestId("sidebar").getByRole("button", { name: /^Team/ })));
  await expect(studio.getByTestId("screen-team")).toBeVisible();
  await studio.evaluate(() => void (window.location.hash = "#/browser"));
  await expect.poll(shown).toBe(true);
  await studio.waitForTimeout(1_000);
  const { x, y } = await bounds(true);
  await input.drag([x + 600, y + 300], [x + 660, y + 340]);
  await studio.waitForTimeout(1_000);
  expect(await bounds(false)).toEqual(before);
}

const there = async (studio: Page): Promise<boolean> => (await studio.getByTestId("own-page").getAttribute("data-there", { timeout: 2_000 }).catch(() => null)) === "";

async function ownerOpens(address: string): Promise<Page> {
  const studio = await inFront();
  await studio.evaluate(() => void (window.location.hash = "#/browser"));
  await studio.getByRole("list", { name: "Tabs" }).getByRole("button", { name: /^New tab/ }).click();
  const field = studio.getByRole("textbox", { name: "Address or search" });
  await field.fill(address);
  await field.press("Enter");
  await expect.poll(() => there(studio)).toBe(true);
  await studio.waitForTimeout(1_000);
  return studio;
}

test("beside a page the owner opened", async () => {
  const studio = await ownerOpens("http://one.test/");
  await studioKeepsTheMouse(studio, () => there(studio));
});

// The page is drawn before Studio's rule reaches it, as happens now and then on a busy machine.
test("beside a page the owner opened, when the rule comes late", async () => {
  await app.evaluate(({ app: electron }) => {
    electron.on("web-contents-created", (_event, contents) => {
      const insert = contents.insertCSS.bind(contents);
      contents.insertCSS = async (...what) => {
        await new Promise((done) => setTimeout(done, 700));
        return insert(...what);
      };
    });
  });
  const studio = await ownerOpens("http://one.test/");
  await studioKeepsTheMouse(studio, () => there(studio));
});

/** The frames in the owner's page: whether each still calls itself a title bar, and whether it runs in a process of its own. */
const framesOf = (address: string) => app.evaluate(async ({ webContents }, url) => {
  const main = webContents.getAllWebContents().find((one) => one.getURL() === url)?.mainFrame;
  return Promise.all((main?.frames ?? []).map(async (frame) => ({
    address: frame.url,
    bar: (await frame.executeJavaScript(`getComputedStyle(document.querySelector("div")).getPropertyValue("-webkit-app-region")`)) as string,
    apart: frame.processId !== main?.processId,
  })));
}, address);

// Studio's rule goes into the page's own document and not into its frames. Chromium tells a window only of the places in a page's
// own document, so a frame can't take the mouse. An Electron where that changes fails here.
for (const [site, path] of [["the same site", "/frame-same"], ["another site", "/frame-other"]] as const) {
  for (const late of [false, true]) {
    test(`beside a page the owner opened, with a frame from ${site}${late ? " added later" : ""}`, async () => {
      const [page, frame] = [`http://one.test${late ? "/calm" : path}`, FRAMES[site]];
      const studio = await ownerOpens(page);
      if (late) {
        expect(await framesOf(page)).toEqual([]);
        await app.evaluate(async ({ webContents }, { url, address, style }) => {
          await webContents.getAllWebContents().find((one) => one.getURL() === url)?.executeJavaScript(
            `{ const frame = document.createElement("iframe"); frame.style = ${JSON.stringify(style)}; frame.src = ${JSON.stringify(address)}; document.body.append(frame); } 0`,
          );
        }, { url: page, address: frame, style: FRAME_STYLE });
      }
      const bar = [{ address: frame, bar: "drag", apart: site === "another site" }];
      await expect.poll(() => framesOf(page).catch(() => null)).toEqual(bar);
      await studio.waitForTimeout(1_000);
      await studioKeepsTheMouse(studio, () => there(studio));
      expect(await framesOf(page)).toEqual(bar);
    });
  }
}

test("beside the page of a browser task", async () => {
  const studio = await inFront();
  const shown = await app.evaluate(async ({ BaseWindow }, handle) => {
    const browser = (globalThis as unknown as Record<string, StudioBrowser>)[handle];
    const window = BaseWindow.getAllWindows().find((one) => "webContents" in one);
    if (browser === undefined || window === undefined || !(await browser.open("http://one.test/calm")).ok) return false;
    // It arrives while it is shown: a page tells of its places when it is drawn, and its hidden window has a frame.
    return browser.show(window, { x: 300, y: 60, width: 600, height: 400 }).ok && (await browser.open("http://one.test/")).ok;
  }, BROWSER_TEST_HANDLE);
  expect(shown).toBe(true);
  await studio.waitForTimeout(1_000);
  await studioKeepsTheMouse(studio, () => app.evaluate((_electron, handle) => (globalThis as unknown as Record<string, StudioBrowser>)[handle]?.state().shown === true, BROWSER_TEST_HANDLE));
});
