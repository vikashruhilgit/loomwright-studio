// Studio's window (`electron/studio-window.ts`) as each computer's own window system treats it: its sizes, who has the keyboard,
// the menu's keys, moving it, closing it and opening it again. A real mouse and keyboard, so only on GitHub's machines.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { TRAY_SEAM_ENV, TRAY_SEAM_GLOBAL } from "../src/screens/menubar/state";
import { launchApp, openPlainWindow } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { menubarKernel, menubarRoutes } from "./fixtures/menubar";
import { hasRealInput, realInput } from "./real-input";
import type { RealInput, Spot } from "./real-input";

test.skip(!hasRealInput, "It uses the real mouse and keyboard, so only GitHub's machines run it.");

let app: ElectronApplication;
let kernel: FixtureKernel;
let input: RealInput;
let dir = "";

test.beforeAll(() => void (input = realInput()));
test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-window-"));
  kernel = await startFixtureKernel({ routes: menubarRoutes(menubarKernel()) });
  app = await launchApp({ ...kernel.env, STUDIO_APP_PREFS_DIR: join(dir, "prefs"), STUDIO_APP_FAKE_OS: "1", [TRAY_SEAM_ENV]: "1" }, join(dir, "profile"));
});
test.afterEach(async () => {
  await app.close().catch(() => undefined);
  await kernel.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** The window in front, as when the owner works in it. */
async function inFront(page: Page): Promise<void> {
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
}
const bounds = () => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.getContentBounds() ?? { x: 0, y: 0, width: 0, height: 0 });
const at = async (x: number, y: number): Promise<Spot> => {
  const window = await bounds();
  return [Math.round(window.x + x), Math.round(window.y + y)];
};
const messageBox = (page: Page) => page.getByRole("textbox", { name: "Message Wright" });
const pressBox = async (page: Page): Promise<void> => {
  const box = await messageBox(page).boundingBox();
  if (box === null) throw new Error("no message box");
  await input.click(await at(box.x + 20, box.y + box.height / 2));
};

test("Studio fills its window at every size, in full screen too", async () => {
  // A size that comes too late shows after one change only: the next one hides it.
  const page = await app.firstWindow();
  await inFront(page);
  const filled = async (): Promise<void> => {
    await expect.poll(async () => {
      const { width, height } = await bounds();
      const inside = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
      return [(inside[0] ?? 0) - width, (inside[1] ?? 0) - height];
    }).toEqual([0, 0]);
  };
  type Change = "small" | "large" | "maximize" | "unmaximize" | "full" | "window";
  const change = (to: Change) =>
    app.evaluate(({ BaseWindow }, what) => {
      const window = BaseWindow.getAllWindows()[0];
      if (what === "small") window?.setSize(900, 560);
      if (what === "large") window?.setSize(1100, 700);
      if (what === "maximize") window?.maximize();
      if (what === "unmaximize") window?.unmaximize();
      if (what === "full") window?.setFullScreen(true);
      if (what === "window") window?.setFullScreen(false);
    }, to);
  await filled();
  for (const to of ["small", "large", "maximize", "unmaximize"] as const) {
    const before = await bounds();
    await change(to);
    await expect.poll(async () => (await bounds()).width !== before.width).toBe(true);
    await filled();
  }
  const before = await bounds();
  await change("full");
  await expect.poll(async () => (await bounds()).height, { timeout: 15_000 }).toBeGreaterThan(before.height);
  await filled();
  await change("window");
  await expect.poll(async () => (await bounds()).height, { timeout: 15_000 }).toBe(before.height);
  await filled();
});

test("the keyboard and the menu's keys are Studio's, also after the window was put away", async () => {
  const page = await app.firstWindow();
  await inFront(page);
  await pressBox(page);
  await input.key("a");
  await expect(messageBox(page)).toHaveValue("a");

  // Put away and brought back: the keys go where they went before.
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.minimize());
  await expect.poll(() => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.isMinimized())).toBe(true);
  await app.evaluate(({ app: electron, BaseWindow }) => {
    BaseWindow.getAllWindows()[0]?.restore();
    electron.focus({ steal: true });
    BaseWindow.getAllWindows()[0]?.focus();
  });
  await expect.poll(() => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.isFocused())).toBe(true);
  await input.key("b");
  await expect(messageBox(page)).toHaveValue("ab");

  // Edit and View are the app's menu, which finds what has the keyboard by itself.
  await app.evaluate(({ clipboard }) => clipboard.writeText("before"));
  await input.key("a", "held");
  await input.key("c", "held");
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe("ab");
  const zoom = () => app.evaluate(({ BaseWindow }) => (BaseWindow.getAllWindows()[0] as Electron.BrowserWindow | undefined)?.webContents.getZoomFactor() ?? 0);
  await input.key("-", "held");
  await expect.poll(zoom).toBeLessThan(1);
  await input.key("0", "held");
  await expect.poll(zoom).toBe(1);

  // Studio's own keys on Linux are the Mac's, which no Linux keyboard has.
  if (process.platform === "linux") return;
  await input.key("k", "held");
  await expect(page.getByRole("textbox", { name: "Command" })).toBeFocused();
  await input.key("Escape");
  await expect(page.getByRole("textbox", { name: "Command" })).toHaveCount(0);
});

test("the title bar moves the window, and its buttons can still be pressed", async () => {
  const page = await app.firstWindow();
  await inFront(page);
  await page.getByTestId("sidebar").getByRole("button", { name: /^Team/ }).click();
  await expect(page.getByTestId("screen-team")).toBeVisible();
  const back = await page.locator(".titlebar").getByRole("button", { name: /^Back/ }).boundingBox();
  if (back === null) throw new Error("no Back");
  await input.click(await at(back.x + back.width / 2, back.y + back.height / 2));
  await expect(messageBox(page)).toBeVisible();
  // On Linux the window has the system's title bar, above Studio.
  if (process.platform === "linux") return;
  // macOS keeps a window on the screen while it is dragged, so on GitHub's low Mac screen the tall one stops early, any app's.
  // How far a drag of 60 and 40 points moves a window of this height. Beside Studio's window an ordinary one, so that a limit
  // of the system isn't taken for one of ours.
  const studio = await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.id ?? 0);
  const plain = await openPlainWindow(app);
  const screen = await app.evaluate(({ screen: screens }) => screens.getPrimaryDisplay().workArea);
  const moved = async (id: number, height: number): Promise<readonly [x: number, y: number]> => {
    const place = () => app.evaluate(({ BaseWindow }, which) => BaseWindow.fromId(which)?.getBounds() ?? { x: 0, y: 0, width: 0, height: 0 }, id);
    await app.evaluate(({ app: electron, BaseWindow }, [which, high]) => {
      for (const other of BaseWindow.getAllWindows()) if (other.id !== which) other.hide();
      const window = BaseWindow.fromId(which);
      window?.setMinimumSize(200, 200);
      window?.show();
      // It stays on GitHub's small screens, before the drag and after it: macOS moves one that doesn't.
      window?.setBounds({ x: 40, y: 60, width: 900, height: high });
      electron.focus({ steal: true });
      window?.focus();
    }, [id, height] as const);
    await expect.poll(async () => (await place()).height).toBe(height);
    await page.waitForTimeout(1_000);
    const from = await place();
    await input.drag([from.x + 100, from.y + 10], [from.x + 160, from.y + 50]);
    await page.waitForTimeout(1_000);
    const to = await place();
    console.log(`a drag of 60, 40: ${JSON.stringify({ window: id === studio ? "Studio" : "ordinary", height, from, to, screen })}`);
    return [to.x - from.x, to.y - from.y];
  };
  const low = { studio: await moved(studio, 360), plain: await moved(plain, 360) };
  const high = { studio: await moved(studio, 640), plain: await moved(plain, 640) };
  for (const both of [low, high]) for (const way of [0, 1] as const) expect(Math.abs(both.studio[way] - both.plain[way]), JSON.stringify({ low, high, screen })).toBeLessThanOrEqual(3);
  expect(low.studio[0]).toBeGreaterThan(40);
  expect(low.studio[1]).toBeGreaterThan(25);
});

test("closing the window ends what it held, and the next one works like the first", async () => {
  const page = await app.firstWindow();
  await inFront(page);
  const ended = new Promise<void>((done) => app.process().once("exit", () => done()));
  // With its key, which on Linux the menu has too, but no page keeps there.
  if (process.platform === "linux") await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.close()).catch(() => undefined);
  else await input.key("w", "held");
  // Without a menu bar or tray to come back from, closing the window ends Studio.
  if (process.platform === "linux") return ended;
  await expect.poll(() => app.evaluate(({ BaseWindow, webContents }) => [BaseWindow.getAllWindows().length, webContents.getAllWebContents().length])).toEqual([0, 0]);
  const opened = app.waitForEvent("window");
  await app.evaluate((_electron, key) => void (globalThis as unknown as Record<string, { click(id: string): Promise<void> }>)[key]?.click("open"), TRAY_SEAM_GLOBAL);
  const next = await opened;
  await inFront(next);
  await pressBox(next);
  await input.key("c");
  await expect(messageBox(next)).toHaveValue("c");
  await app.evaluate(({ app: electron }) => electron.quit()).catch(() => undefined);
  return ended;
});
