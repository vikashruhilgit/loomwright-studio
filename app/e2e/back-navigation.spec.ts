// The way back (D191) in the real window, on made-up data: the owner's own path (Loomwright, Lanes, a lane, its card,
// back), several steps both ways, a card opened by a notification, a place that has gone, the keyboard, an unsent
// draft, the mouse's buttons and the swipe, and light and dark at a wide and a narrow width.
//
// `STUDIO_EVIDENCE=1` also writes the pictures to `docs/design/evidence/back-navigation/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { launchApp } from "./electron-harness";
import { AT, newState, routes } from "./back-navigation-fixture";
import type { State } from "./back-navigation-fixture";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const EVIDENCE = fileURLToPath(new URL("../../docs/design/evidence/back-navigation/", import.meta.url));
const LANES = "#/loomwright/1/lanes";

let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;

test.describe.configure({ timeout: 120_000 });

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  kernel = undefined;
});

async function open(state: State): Promise<Page> {
  kernel = await startFixtureKernel({ routes: routes(state) });
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 640 });
  await expect(page.getByTestId("sidebar")).toBeVisible();
  return page;
}

const hashOf = (page: Page): Promise<string> => page.evaluate(() => window.location.hash);
const backOf = (page: Page) => page.getByTestId("nav-back");
const scrollOf = (page: Page): Promise<number> => page.evaluate(() => (document.querySelector(".content") as HTMLElement).scrollTop);
const go = (page: Page, hash: string): Promise<void> => page.evaluate((h) => void (window.location.hash = h), hash);
const row = (page: Page, lane: string) => page.locator(`[data-testid="lanes-now-lane"][data-lane="${lane}"]`);

/** Down the list to `lane`'s own card link, and through it to Approvals. Returns how far the list was scrolled. */
async function openCard(page: Page, lane: string, id: number): Promise<number> {
  await go(page, LANES);
  const link = row(page, lane).getByTestId("lane-question-answer-card");
  await link.scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);
  const at = await scrollOf(page);
  await link.click();
  await expect(page.getByTestId("approval-action")).toBeVisible();
  expect(await hashOf(page)).toBe(`#/approvals/${id}`);
  return at;
}

/** Going back must never answer, approve, decline, start or cancel anything. */
function expectNothingChanged(state: State): void {
  expect(state.writes).toEqual([]);
  // `/app/failures`: a page this fixture has no answer for is recorded as not read (D240). It is no act of the owner.
  const acts = (kernel?.requests ?? []).filter((r) => r.method !== "GET" && !/seen|read|heartbeat|^\/app\/failures$/.test(r.path));
  expect(acts).toEqual([]);
}

test("the owner's path: Loomwright, Lanes, lane L31, its card, and back to exactly that lane", async ({}, info) => {
  const state = newState();
  const page = await open(state);
  await expect(backOf(page), "nowhere to go back to: no control").toHaveCount(0);
  const at = await openCard(page, "L31", 130);
  expect(at, "the list was scrolled").toBeGreaterThan(300);
  const dir = process.env.STUDIO_EVIDENCE === "1" ? EVIDENCE : `${info.outputDir}/`;
  await expect(backOf(page)).toHaveAccessibleName("Back to Lane L31");
  for (const [width, size] of [[1280, "wide"], [900, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 640 });
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
      await page.waitForTimeout(150);
      // The control is whole, on one line, clear of the title and inside the bar.
      const box = await backOf(page).boundingBox();
      const title = await page.locator(".titlebar-title").boundingBox();
      if (box === null || title === null) throw new Error("the title bar is not drawn");
      expect(box.x + box.width).toBeLessThanOrEqual(title.x + 1);
      expect(box.height).toBeLessThanOrEqual(40);
      expect(title.x + title.width).toBeLessThanOrEqual(width);
      await page.screenshot({ path: `${dir}after-approval-${size}-${theme}.png` });
    }
  }
  await page.setViewportSize({ width: 1280, height: 640 });
  await page.evaluate(() => void (document.documentElement.dataset.theme = "light"));
  await backOf(page).click();
  await expect(row(page, "L31")).toBeInViewport();
  expect(await hashOf(page)).toBe(LANES);
  await expect.poll(() => scrollOf(page)).toBeGreaterThan(at - 4);
  expect(Math.abs((await scrollOf(page)) - at)).toBeLessThan(4);
  await expect(page.getByTestId("nav-returned")).toHaveText(/^Back at /);
  // Pressed again, Back goes one further, so the keyboard stays on it while it is there.
  await expect(backOf(page)).toBeFocused();
  await expect(backOf(page)).toHaveText("Back to Chat");
  await page.screenshot({ path: `${dir}after-back-on-lane.png` });
  expectNothingChanged(state);
});

test("several steps back and forward, by the control and by ⌘[ and ⌘]", async () => {
  const state = newState();
  const page = await open(state);
  await openCard(page, "L33", 132);
  await go(page, "#/memory");
  await expect(backOf(page)).toHaveText("Back to Approval #132");
  await go(page, "#/budget");
  await page.keyboard.press("Meta+[");
  await expect.poll(() => hashOf(page)).toBe("#/memory");
  await page.keyboard.press("Meta+[");
  await expect.poll(() => hashOf(page)).toBe("#/approvals/132");
  await expect(backOf(page)).toHaveText("Back to Lane L33");
  await page.keyboard.press("Meta+[");
  await expect.poll(() => hashOf(page)).toBe(LANES);
  // By the key, the keyboard is on the link the owner left from: never on a control that answers.
  await expect(row(page, "L33").getByTestId("lane-question-answer-card")).toBeFocused();
  await page.keyboard.press("Meta+[");
  await expect.poll(async () => ["", "#/chat"].includes(await hashOf(page))).toBe(true);
  await expect(backOf(page)).toHaveCount(0);
  await page.keyboard.press("Meta+[");
  for (const hash of [LANES, "#/approvals/132", "#/memory", "#/budget"]) {
    await page.keyboard.press("Meta+]");
    await expect.poll(() => hashOf(page)).toBe(hash);
  }
  expectNothingChanged(state);
});

test("a card opened by a notification has a way back to where the owner was", async () => {
  const state = newState();
  const page = await open(state);
  await go(page, "#/memory");
  await expect(backOf(page)).toHaveText("Back to Chat");
  // What the main process sends when a notification for card #130 is clicked.
  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.send("studio:navigate", "notification/5"));
  await expect.poll(() => hashOf(page)).toBe("#/approvals/130");
  await expect(backOf(page)).toHaveText("Back to Memory");
  await backOf(page).press("Enter");
  await expect.poll(() => hashOf(page)).toBe("#/memory");
  expectNothingChanged(state);
});

test("a place that has gone: back lands on its nearest parent and says so", async () => {
  const state = newState();
  const page = await open(state);
  await openCard(page, "L31", 130);
  await go(page, "#/memory");
  // Meanwhile card #130 is decided elsewhere and lane L31 leaves the run.
  state.approvals = state.approvals.filter((a) => a.id !== 130);
  state.lanes = state.lanes.filter((l) => l !== "L31");
  kernel?.appendEvent({ type: "event", id: 1, at: AT, kind: "approval_denied", session_id: null, task_id: null, payload: { approval_id: 130 } });
  await expect(page.getByTestId("dock").getByRole("button", { name: "Approvals" })).toHaveAttribute("data-tip", "Approvals, 1 waiting");
  await page.keyboard.press("Meta+[");
  await expect(page.getByTestId("nav-notice")).toContainText("130");
  await expect.poll(() => hashOf(page)).toBe("#/approvals");
  await page.keyboard.press("Meta+[");
  await expect.poll(() => hashOf(page)).toBe(LANES);
  await expect(page.getByTestId("nav-notice")).toContainText("Lane L31 is no longer");
  expectNothingChanged(state);
});

test("an unsent answer is kept, and ⌘[ does nothing while the owner types", async () => {
  const state = newState();
  const page = await open(state);
  await openCard(page, "L31", 130);
  const field = page.getByTestId("screen-approvals").getByRole("textbox").first();
  await field.fill("Save it, but only after");
  await page.keyboard.press("Meta+[");
  await page.waitForTimeout(300);
  expect(await hashOf(page), "typing: the key is left alone").toBe("#/approvals/130");
  await backOf(page).click();
  await expect.poll(() => hashOf(page)).toBe(LANES);
  await page.keyboard.press("Meta+]");
  await expect.poll(() => hashOf(page)).toBe("#/approvals/130");
  await expect(page.getByTestId("screen-approvals").getByRole("textbox").first()).toHaveValue("Save it, but only after");
  // A message to Wright is kept the same way, also when the owner leaves by the sidebar.
  await go(page, "#/chat");
  const composer = page.getByTestId("screen-chat").getByRole("textbox").first();
  await composer.fill("half a thought");
  await page.getByTestId("sidebar").getByRole("button", { name: /^Memory/ }).click();
  await expect.poll(() => hashOf(page)).toBe("#/memory");
  await page.getByTestId("sidebar").getByRole("button", { name: /^Chat/ }).click();
  await expect(page.getByTestId("screen-chat").getByRole("textbox").first()).toHaveValue("half a thought");
  expectNothingChanged(state);
});

test("a mouse's back button and a swipe are one step each, and never answer the card under the pointer", async () => {
  const state = newState();
  const page = await open(state);
  await openCard(page, "L31", 130);
  await go(page, "#/memory");
  const cdp = await page.context().newCDPSession(page);
  for (const type of ["mousePressed", "mouseReleased"] as const) await cdp.send("Input.dispatchMouseEvent", { type, x: 700, y: 400, button: "back", clickCount: 1 });
  await expect.poll(() => hashOf(page)).toBe("#/approvals/130");
  await page.waitForTimeout(300);
  expect(await hashOf(page), "one press, one step").toBe("#/approvals/130");
  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.emit("swipe", {}, "left"));
  await expect.poll(() => hashOf(page)).toBe(LANES);
  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.emit("swipe", {}, "right"));
  await expect.poll(() => hashOf(page)).toBe("#/approvals/130");
  expectNothingChanged(state);
});
