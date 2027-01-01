// The start of the bottom bar, in the real window: the sidebar's fold button and Wright. The microphone and macOS are
// stand-ins (`STUDIO_APP_FAKE_OS`), and the test has its own Electron profile, so it never touches the installed Studio's.
//
// `STUDIO_EVIDENCE=1` also writes the pictures to `docs/design/evidence/wright-bottom-bar/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { chatFixture } from "./fixtures/chat";

const EVIDENCE = fileURLToPath(new URL("../../docs/design/evidence/wright-bottom-bar/", import.meta.url));
/** The window's smallest size (`electron/main.ts`). */
const SMALLEST = { width: 900, height: 560 };
const USUAL = { width: 1180, height: 800 };

let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;
let dir = "";

test.describe.configure({ timeout: 120_000 });
test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-app-prefs-"));
  writeFileSync(join(dir, "microphone-fake.json"), JSON.stringify({ status: "granted" }));
  kernel = await startFixtureKernel(chatFixture().options);
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function shot(page: Page, name: string, outputDir: string, bar = false): Promise<void> {
  const evidence = process.env.STUDIO_EVIDENCE === "1";
  if (evidence) mkdirSync(EVIDENCE, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
    await page.waitForTimeout(200);
    const path = `${evidence ? EVIDENCE : `${outputDir}/`}${name}-${theme}.png`;
    const { width, height } = page.viewportSize() ?? USUAL;
    if (!bar) await page.screenshot({ path });
    else {
      // Enlarged, to judge the drawing.
      const cdp = await page.context().newCDPSession(page);
      const { data } = await cdp.send("Page.captureScreenshot", { clip: { x: 0, y: height - 72, width: Math.min(420, width), height: 72, scale: 2 } });
      await cdp.detach();
      writeFileSync(path, Buffer.from(data, "base64"));
    }
  }
  await page.evaluate(() => void (document.documentElement.dataset.theme = "light"));
}

/** Everything in the bar is inside it and the window, and nothing overlaps. */
async function fits(page: Page): Promise<void> {
  const seen = await page.getByTestId("dock").evaluate((bar) => {
    const box = bar.getBoundingClientRect();
    // The talk's arrow lies over the edge, and icons that are folded into the menu aren't seen.
    const buttons = [...bar.querySelectorAll("button")].filter((b) => !b.matches(".talk-move") && getComputedStyle(b).visibility !== "hidden").map((b) => b.getBoundingClientRect());
    return {
      inside: buttons.every((b) => b.left >= box.left && b.right <= box.right && b.top >= box.top && b.bottom <= box.bottom),
      apart: buttons.every((b, i) => i === 0 || b.left >= (buttons[i - 1] as DOMRect).right),
      window: box.right <= window.innerWidth && box.bottom <= window.innerHeight && document.documentElement.scrollWidth <= window.innerWidth && document.documentElement.scrollHeight <= window.innerHeight,
    };
  });
  expect(seen).toEqual({ inside: true, apart: true, window: true });
}

/** Until the talk's short move is over (`talk.css`). During it, it is up to 30 points from where it comes to rest, and a press meant for it lands beside it. */
const atRest = (strip: Locator): Promise<void> => strip.evaluate(async (el) => void (await Promise.all(el.getAnimations().map((move) => move.finished))));

/** Where the bar's own icons are, without the talk's between them (D310). */
const lefts = (page: Page): Promise<number[]> => page.getByTestId("dock").evaluate((bar) => [...bar.querySelectorAll("button")].filter((b) => b.closest(".talk-strip") === null).map((b) => b.getBoundingClientRect().left));

test("the words of every icon stay inside the window, by the keyboard and under the pointer", async () => {
  app = await launchApp({ ...(kernel as FixtureKernel).env, STUDIO_APP_PREFS_DIR: dir, STUDIO_APP_FAKE_OS: "1" }, dir);
  const page = await app.firstWindow();
  await page.setViewportSize(USUAL);
  const dock = page.getByTestId("dock");
  const last = dock.getByRole("button", { name: "Settings", exact: true });
  await expect(last).toBeVisible();
  await page.keyboard.press("Shift");
  let shown = 0;
  for (const button of await dock.getByRole("button").all()) {
    shown += await button.evaluate((b) => {
      b.focus();
      return getComputedStyle(b, "::after").content === "none" ? 0 : 1;
    });
    await fits(page);
  }
  // One that can't be pressed shows none.
  expect(shown).toBeGreaterThan(10);
  await last.blur();

  // The pointer stays on the last one, and so do its words: every frame, for a second.
  const at = await last.boundingBox();
  if (at === null) throw new Error("no Settings button");
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await expect.poll(() => last.evaluate((b) => b.matches(":hover"))).toBe(true);
  const frames = await last.evaluate(async (b) => {
    const seen: boolean[] = [];
    for (let i = 0; i < 60; i += 1) {
      await new Promise((done) => requestAnimationFrame(done));
      seen.push(b.matches(":hover") && document.documentElement.scrollWidth <= window.innerWidth);
    }
    return seen;
  });
  expect(frames.filter((still) => !still)).toEqual([]);
});

test("the bar starts with the fold button and Wright; nothing in it moves during a talk", async ({}, info) => {
  app = await launchApp({ ...(kernel as FixtureKernel).env, STUDIO_APP_PREFS_DIR: dir, STUDIO_APP_FAKE_OS: "1" }, dir);
  const page = await app.firstWindow();
  await page.setViewportSize(USUAL);
  const dock = page.getByTestId("dock");
  const wright = dock.locator(".dock-wright");
  const strip = page.getByTestId("talk-strip");
  await expect(wright).toHaveAttribute("aria-label", "Talk to Wright");
  await expect(page.getByTestId("sidebar").locator(":scope > :last-child")).toHaveClass("nav-group");
  expect(await dock.getByRole("button").evaluateAll((all) => all.slice(0, 4).map((b) => b.getAttribute("aria-label")))).toEqual(["Collapse sidebar", "Talk to Wright", "System health", "Approvals"]);
  await fits(page);
  await shot(page, "after-open", info.outputDir);

  // Its words open to the right, inside the window.
  await wright.hover();
  expect(await wright.evaluate((b) => getComputedStyle(b, "::after").content)).toBe('"Talk to Wright  ⌘J"');
  expect(await wright.evaluate((b) => getComputedStyle(b, "::after").left)).toBe("0px");
  await shot(page, "bar-hover", info.outputDir, true);
  await page.mouse.move(600, 300);

  // By keyboard: fold, Wright, then System health, as they stand.
  const fold = dock.locator(".dock-fold");
  await fold.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".window")).toHaveClass("window folded");
  await expect(fold).toHaveAttribute("aria-label", "Expand sidebar");
  await expect(fold).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(wright).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dock.getByRole("button", { name: "System health" })).toBeFocused();
  await dock.getByRole("button", { name: "System health" }).blur();
  await fits(page);
  await shot(page, "after-folded", info.outputDir);
  await fold.click();

  const before = await lefts(page);
  await wright.click();
  await expect(strip).toContainText("Listening");
  await expect(wright).toHaveAttribute("aria-label", "Put the talk on hold");
  await page.mouse.move(600, 300);
  await wright.blur();
  expect(await lefts(page)).toEqual(before);
  await shot(page, "after-talk", info.outputDir);
  await shot(page, "bar-talk", info.outputDir, true);
  await wright.click();
  await expect(strip).toContainText("On hold");
  await expect(wright).toHaveAttribute("aria-label", "Carry on talking");
  expect(await lefts(page)).toEqual(before);
  await wright.click();
  await expect(strip).toContainText("Listening");

  // Its arrow gives the talk a slim row of its own, and the bar is as it was.
  const arrow = strip.locator(".talk-move");
  await strip.hover({ position: { x: 60, y: 14 } });
  await expect(arrow.locator("svg")).toBeVisible();
  await arrow.click();
  await expect(strip).toHaveAttribute("data-place", "row");
  expect((await strip.boundingBox())?.height).toBeLessThanOrEqual(46);
  expect(await lefts(page)).toEqual(before);
  await fits(page);
  await arrow.click();
  await expect(strip).toHaveAttribute("data-place", "bar");
  // Dragged by its End button, up and down again: it moves, and the talk goes on.
  for (const [place, by] of [["row", -40], ["bar", 40]] as const) {
    await atRest(strip);
    const end = await strip.getByRole("button", { name: "End talk" }).boundingBox();
    if (end === null) throw new Error("no End button");
    const [x, y] = [end.x + end.width / 2, end.y + end.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + by, { steps: 4 });
    // Pulled down, the row stays inside the window.
    if (place === "bar") await fits(page);
    await page.mouse.up();
    await expect(strip).toHaveAttribute("data-place", place);
  }
  await atRest(strip);
  await expect(strip).toContainText("Listening");

  // The smallest window, during a talk, open and folded.
  await page.setViewportSize(SMALLEST);
  await fits(page);
  await shot(page, "after-smallest", info.outputDir);
  await fold.click();
  await fits(page);
  // D312: too short for every entry, the rail scrolls to the last, and its tip still stands beside it, over the page.
  await page.setViewportSize({ width: SMALLEST.width, height: 300 });
  const last = page.locator(".nav-item").last();
  await last.hover();
  await expect(last).toBeInViewport({ ratio: 1 });
  expect(await last.evaluate((el) => parseFloat(getComputedStyle(el, "::after").left) >= el.getBoundingClientRect().right)).toBe(true);
  await page.mouse.move(600, 100);
  await page.setViewportSize(SMALLEST);
  await fold.click();
  // Zoomed in, the budget icons are one button. Nothing leaves the bar, and they come back.
  const more = dock.getByRole("button", { name: /^Budget/ });
  await expect(more).toHaveCount(0);
  await page.setViewportSize({ width: 520, height: 560 });
  await more.click();
  await expect(dock.getByRole("menuitem")).toHaveCount(4);
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  expect(await dock.evaluate((bar) => Math.max(...[...bar.querySelectorAll("button")].filter((b) => getComputedStyle(b).visibility !== "hidden").map((b) => b.getBoundingClientRect().right)) <= window.innerWidth)).toBe(true);
  await page.setViewportSize(USUAL);
  await expect(more).toHaveCount(0);
  appendFileSync(join(dir, "talk-fake.jsonl"), `${JSON.stringify({ t: "turn", text: "End the talk." })}\n`);
  await expect(strip).toHaveCount(0);
  await expect(wright).toHaveAttribute("aria-label", "Talk to Wright");
  expect(await lefts(page)).toEqual(before);

  // Each look reads at this size.
  for (const look of ["whale", "spool", "jellyfish"]) {
    await page.evaluate((l) => {
      localStorage.setItem("loomwright-studio.wright-look", l);
      window.dispatchEvent(new StorageEvent("storage", { key: "loomwright-studio.wright-look" }));
    }, look);
    await expect(wright.locator("svg")).toHaveClass(`wright-mark wright-mark-${look}`);
    await shot(page, `bar-${look}`, info.outputDir, true);
  }
});
