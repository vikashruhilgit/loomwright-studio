// The owner's own tabs (D263) with a real mouse and keyboard: a page above Studio's drawing gets them, a dialog over the page keeps
// them, and Studio's keys work from the page. Only on GitHub's machines.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { startOwnPages } from "./fixtures/own-pages";
import type { OwnPages } from "./fixtures/own-pages";
import { hasRealInput, realInput } from "./real-input";
import type { Spot } from "./real-input";

test.skip(!hasRealInput, "It uses the real mouse and keyboard, so only GitHub's machines run it.");

const FILL = "position:fixed;left:0;width:100%;box-sizing:border-box;margin:0;border:0;font-size:30px";
const PAGE = `<input id="q" style="${FILL};top:0;height:40%"><a id="a" href="/next" target="_blank" style="${FILL};top:40%;height:60%;background:#cde">Next</a>`;
/** Keeps every key for itself, and wants a window at each letter. */
const GREEDY = `<div style="height:100vh">Greedy</div><script>addEventListener("keydown", (e) => { e.preventDefault(); if (e.key === "b") open("/next"); }, true)</script>`;
let app: ElectronApplication;
let kernel: FixtureKernel;
let pages: OwnPages;
let dir = "";

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-own-input-"));
  pages = await startOwnPages({ "/": PAGE, "/next": "Next", "/greedy": GREEDY });
  kernel = await startFixtureKernel();
  app = await launchApp({ ...kernel.env, ...pages.env }, join(dir, "profile"));
});
test.afterEach(async () => {
  await app.close().catch(() => undefined);
  await kernel.close();
  await pages.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const typed = (): Promise<string> => app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL() === "http://one.test/")?.executeJavaScript("q.value") as Promise<string>);

/** Studio in front, with a tab of the owner's on `address`; and where in its page a spot is, on the screen. */
async function pageAt(page: Page, address: string): Promise<(down: number) => Promise<Spot>> {
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await app.evaluate(({ app: electron, BaseWindow }) => {
    const window = BaseWindow.getAllWindows()[0];
    window?.setBounds({ x: 40, y: 60, width: 1000, height: 640 });
    window?.show();
    window?.moveTop();
    electron.focus({ steal: true });
    window?.focus();
  });
  await expect.poll(() => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.isFocused())).toBe(true);
  await page.evaluate(() => void (window.location.hash = "#/browser"));
  await page.getByRole("list", { name: "Tabs" }).getByRole("button", { name: /^New tab/ }).click();
  const field = page.getByRole("textbox", { name: "Address or search" });
  await field.fill(address);
  await field.press("Enter");
  const box = page.getByTestId("own-page");
  await expect(box).toHaveAttribute("data-there", "");
  return async (down) => {
    const frame = await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.getContentBounds() ?? { x: 0, y: 0 });
    const at = await box.boundingBox();
    if (at === null) throw new Error("no page");
    return [Math.round(frame.x + at.x + at.width / 2), Math.round(frame.y + at.y + at.height * down)];
  };
}

test("the mouse and the keys reach the page, a dialog over it keeps them, and Studio's keys still work", async () => {
  const input = realInput();
  const page: Page = await app.firstWindow();
  const spot = await pageAt(page, "http://one.test/");

  await input.click(await spot(0.2));
  await input.key("a");
  await expect.poll(typed).toBe("a");

  // A dialog over the page: the click and the key are Studio's, though the page is under the pointer.
  await page.evaluate(() => {
    const dialog = document.createElement("div");
    dialog.id = "over";
    dialog.setAttribute("aria-modal", "true");
    dialog.style.cssText = "position:fixed;inset:0;z-index:9999;background:#0008";
    dialog.addEventListener("mousedown", () => void (dialog.dataset.pressed = "yes"));
    document.body.append(dialog);
  });
  await expect.poll(() => app.evaluate(({ BaseWindow }) => (BaseWindow.getAllWindows()[0]?.contentView.children[0] as Electron.WebContentsView).webContents.getURL())).toBe("http://one.test/");
  await input.click(await spot(0.2));
  await input.key("b");
  await expect(page.locator("#over")).toHaveAttribute("data-pressed", "yes");
  // What holds a click back after a page closed itself does hold a real one back.
  await page.evaluate(() => void delete document.getElementById("over")?.dataset.pressed);
  const hold = (on: boolean): Promise<void> => app.evaluate(({ BaseWindow }, held) => {
    const contents = (BaseWindow.getAllWindows()[0] as unknown as { webContents: Electron.WebContents }).webContents;
    const own = globalThis as unknown as { heldBack: number; holdBack: (event: { preventDefault(): void }, mouse: { type: string }) => void };
    own.heldBack ??= 0;
    own.holdBack ??= (event, mouse) => {
      if (mouse.type !== "mouseDown" && mouse.type !== "mouseUp") return;
      own.heldBack += 1;
      event.preventDefault();
    };
    if (held) contents.on("before-mouse-event", own.holdBack as never);
    else contents.off("before-mouse-event", own.holdBack as never);
  }, on);
  await hold(true);
  await input.click(await spot(0.2));
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { heldBack: number }).heldBack)).toBe(2);
  await expect(page.locator("#over")).not.toHaveAttribute("data-pressed");
  await hold(false);
  await input.click(await spot(0.2));
  await expect(page.locator("#over")).toHaveAttribute("data-pressed", "yes");
  await page.evaluate(() => document.getElementById("over")?.remove());
  await expect.poll(() => app.evaluate(({ BaseWindow }) => (BaseWindow.getAllWindows()[0]?.contentView.children[1] as Electron.WebContentsView | undefined)?.webContents.getURL())).toBe("http://one.test/");
  expect(await typed()).toBe("a");

  // Studio's own keys on Linux are the Mac's, which no Linux keyboard has.
  await input.click(await spot(0.2));
  if (process.platform !== "linux") {
    await input.key("k", "held");
    await expect(page.getByRole("textbox", { name: "Command" })).toBeFocused();
    await input.key("b");
    await expect(page.getByRole("textbox", { name: "Command" })).toHaveValue("b");
    await input.key("Escape");
    await input.key("Escape");
    await expect(page.getByRole("textbox", { name: "Command" })).toHaveCount(0);
    expect(await typed()).toBe("a");
  }

  // The page is back above Studio's drawing a moment after what covered it is gone.
  await expect.poll(() => app.evaluate(({ BaseWindow }) => (BaseWindow.getAllWindows()[0]?.contentView.children[1] as Electron.WebContentsView | undefined)?.webContents.getURL())).toBe("http://one.test/");

  // The owner's own click opens a tab beside this one, and only one.
  await input.click(await spot(0.7));
  await expect(page.getByRole("list", { name: "Tabs" }).getByRole("button", { name: "Page /next", exact: true })).toHaveAttribute("aria-current", "true");
  expect(pages.asked.filter((a) => a === "GET one.test/next")).toHaveLength(1);
});

test("a page can't keep the keys for minimising, hiding and quitting, and a window it wants at a letter waits for the owner", async () => {
  const input = realInput();
  const page: Page = await app.firstWindow();
  const spot = await pageAt(page, "http://one.test/greedy");
  const studio = (): Promise<{ readonly small: boolean; readonly front: boolean }> => app.evaluate(({ BaseWindow }) => ({ small: BaseWindow.getAllWindows()[0]?.isMinimized() === true, front: BaseWindow.getAllWindows()[0]?.isFocused() === true }));
  await input.click(await spot(0.5));
  // A click counts for two seconds. A letter doesn't.
  await page.waitForTimeout(2_200);
  await input.key("b");
  const note = page.getByTestId("own-note");
  await expect(note).toContainText("It leads to http://one.test");
  expect(pages.asked).not.toContain("GET one.test/next");
  await page.waitForTimeout(600);
  await note.getByRole("button", { name: "Open it" }).click();
  await expect(page.getByRole("textbox", { name: "Address or search" })).toHaveValue("http://one.test/next");
  await page.getByRole("list", { name: "Tabs" }).getByRole("button", { name: "Page /greedy", exact: true }).click();
  await expect(page.getByTestId("own-page")).toHaveAttribute("data-there", "");

  // Studio's own keys on Linux are the Mac's, which no Linux keyboard has.
  if (process.platform === "linux") return;
  await input.click(await spot(0.5));
  await input.key("m", "held");
  await expect.poll(async () => (await studio()).small).toBe(true);
  if (process.platform !== "darwin") return;
  const back = async (): Promise<void> => {
    await app.evaluate(({ app: electron, BaseWindow }) => {
      electron.show();
      BaseWindow.getAllWindows()[0]?.restore();
      electron.focus({ steal: true });
      BaseWindow.getAllWindows()[0]?.focus();
    });
    await expect.poll(studio).toEqual({ small: false, front: true });
    // The window is still on its way to its place for a moment.
    await page.waitForTimeout(1_500);
    await input.click(await spot(0.5));
  };
  await back();
  await input.key("h", "held");
  await expect.poll(() => app.evaluate(({ app: electron }) => electron.isHidden())).toBe(true);
  await back();
  const gone = app.waitForEvent("close");
  await input.key("q", "held");
  await gone;
});
