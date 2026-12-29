// Wright's page of the Browser screen (D230, D263), in the built app against the fixture kernel: the one row above the page, the four
// states, the sign on the bottom bar and in the menu bar, and Stop. No site is opened.
//
// Pictures: with `BROWSER_PAGE_SHOTS=<dir>` they are written there, otherwise to the test's output dir.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { TRAY_SEAM_ENV, TRAY_SEAM_GLOBAL } from "../src/screens/menubar/state";
import type { BrowserSignModel } from "../src/screens/menubar/state";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { browserScene } from "./fixtures/browser-page";
import type { BrowserScene } from "./fixtures/browser-page";

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
let scene: BrowserScene = "working";
let stopped: string[] = [];
let asked: unknown[] = [];

test.beforeEach(async () => {
  stopped = [];
  asked = [];
  fixture = await startFixtureKernel({
    routes: {
      "GET /browser/tasks": () => ({ status: 200, body: browserScene(scene).tasks }),
      "GET /browser/tasks/:id": () => ({ status: 200, body: browserScene(scene).task }),
      "GET /agents": () => ({ status: 200, body: browserScene(scene).agents }),
      "GET /agents/:id/edit": ({ params }) => ({ status: 200, body: browserScene(scene).edit(params.id ?? "") }),
      "POST /ask": ({ body }) => {
        asked.push(body);
        return { status: 202, body: { message_id: 60, queue_id: 60 } };
      },
      "POST /browser/tasks/:id/stop": ({ params }) => {
        stopped.push(params.id ?? "");
        scene = "stopped";
        return { status: 200, body: { stopped: true } };
      },
    },
  });
});
test.afterEach(async () => {
  await app?.close();
  await fixture?.close();
  app = fixture = undefined;
});

async function open(first: BrowserScene): Promise<Page> {
  scene = first;
  app = await launchApp({ ...(fixture as FixtureKernel).env, [TRAY_SEAM_ENV]: "1" });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1180, height: 760 });
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => void (window.location.hash = "#/browser"));
  await expect(page.getByTestId("browser-row")).toBeVisible();
  return page;
}

const sign = (launched: ElectronApplication): Promise<BrowserSignModel | undefined> =>
  launched.evaluate((_electron, key) => (globalThis as unknown as Record<string, { browser(): BrowserSignModel | undefined } | undefined>)[key]?.browser(), TRAY_SEAM_GLOBAL);

test("at work: one row of 40 points, the page to the window's edges, and Stop ends it everywhere", async ({}, info) => {
  const page = await open("working");
  const row = page.getByTestId("browser-row");
  await expect(row).toContainText("tidewater.example/news/winter-sailings");
  expect((await row.boundingBox())?.height).toBe(40);
  await expect(page.locator(".titlebar")).toHaveCount(0);
  // The Mac drags the window by the row; its button must still take a click.
  expect(await row.evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-app-region"))).toBe("drag");
  await expect(page.getByRole("list", { name: "Tabs" }).getByRole("button").first()).toHaveAccessibleName("Wright · reading");
  await expect.poll(async () => (await sign(app as ElectronApplication))?.items.map((i) => i.label)).toEqual(["Wright is using Studio's browser", "Show it", "Stop"]);
  const dir = process.env.BROWSER_PAGE_SHOTS ?? info.outputPath("shots");
  mkdirSync(dir, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(dir, `working-${theme}.png`), animations: "disabled" });
  }

  // The sign is on the other screens too, and the list of tabs isn't.
  await page.evaluate(() => void (window.location.hash = "#/settings"));
  await expect(page.locator(".titlebar")).toBeVisible();
  await expect(page.getByRole("list", { name: "Tabs" })).toHaveCount(0);
  await page.getByRole("group", { name: "Studio's browser" }).getByRole("button", { name: "Stop the browser task" }).click();
  await expect(page.getByRole("group", { name: "Studio's browser" })).toHaveCount(0);
  expect(stopped).toEqual(["7"]);
  await page.evaluate(() => void (window.location.hash = "#/browser"));
  await expect(page.getByRole("heading", { name: /^You stopped this at/ })).toBeVisible();

  // One press sends the owner's own message again.
  await page.getByRole("button", { name: "Start again" }).dblclick();
  await expect(page.getByText("Your message was sent to Wright again. The answer comes in Chat.")).toBeVisible();
  expect(asked).toEqual([{ text: "When do the winter boats to Little Skerry run?", agent: "wright" }]);
});

test("the menu bar's Show it opens the Browser screen, and its Stop ends the task", async () => {
  const page = await open("working");
  await page.evaluate(() => void (window.location.hash = "#/team"));
  const launched = app as ElectronApplication;
  const press = (id: string): Promise<void> =>
    launched.evaluate(async (_electron, [key, item]) => (globalThis as unknown as Record<string, { clickBrowser(id: string): Promise<void> }>)[key as string]?.clickBrowser(item as string), [TRAY_SEAM_GLOBAL, id] as const);
  await expect.poll(async () => (await sign(launched))?.task).toBe(7);
  await press("show");
  await expect(page.getByTestId("browser-row")).toBeVisible();
  await press("stop");
  await expect.poll(() => sign(launched)).toBeUndefined();
  expect(stopped).toEqual(["7"]);
});

test("nobody may browse: the button opens Wright's Edit form at its browser part, and changes nothing", async () => {
  const page = await open("off");
  await page.getByRole("button", { name: "Let Wright use it" }).click();
  await expect(page.getByTestId("team-browser")).toBeFocused();
  await expect(page.getByTestId("team-browser")).toBeInViewport();
  await expect(page.getByTestId("team-browser").getByRole("radio", { name: "Off" })).toBeChecked();
});
