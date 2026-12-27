// Two failures that used to be silent (D240), in the real window: a kill switch that went on without stopping everything,
// and an app setting that could not be written to disk. `STUDIO_EVIDENCE=1` also writes the pictures to
// `docs/evidence/honest-errors/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { menubarKernel, menubarRoutes } from "./fixtures/menubar";
import { settingsFixture } from "./fixtures/settings";

const EVIDENCE = fileURLToPath(new URL("../../docs/evidence/honest-errors/", import.meta.url));
let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;

test.describe.configure({ timeout: 120_000 });
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  kernel = undefined;
});

async function shots(page: Page, name: string, outputDir: string): Promise<void> {
  const evidence = process.env.STUDIO_EVIDENCE === "1";
  if (evidence) mkdirSync(EVIDENCE, { recursive: true });
  // No tooltip over the words.
  await page.mouse.move(0, 0);
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(evidence ? EVIDENCE : outputDir, `${name}-${theme}.png`), animations: "disabled" });
  }
}

test("a kill switch that is on but could not stop a lane says which, and why a press away", async ({}, testInfo) => {
  const state = menubarKernel();
  const routes = menubarRoutes(state);
  const engage = routes["POST /stop-all"] as (req: never) => unknown;
  const kept: unknown[] = [];
  const lanes = [{ parent_run_id: "automate-2026-12-28-091500", lanes: [{ lane: "L1", outcome: "removed", detail: "removed" }, { lane: "L2", outcome: "term_sent", detail: "its _lane-run wrapper was sent TERM and still runs" }] }];
  kernel = await startFixtureKernel({
    routes: {
      ...routes,
      "POST /stop-all": (req: never) => (engage(req), { status: 200, body: { engaged: true, sessions: [{ id: 41, status: "stopped" }], lanes } }),
      "POST /app/failures": (req: { body: unknown }) => (kept.push(req.body), { status: 200, body: { recorded: true } }),
    },
  } as unknown as Parameters<typeof startFixtureKernel>[0]);
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/menubar"));
  const panel = page.getByTestId("screen-menubar");
  await page.getByRole("button", { name: "Kill switch…" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Engage kill switch" }).click();
  await expect(panel).toHaveAttribute("data-state", "killed");
  const line = panel.getByTestId("menubar-failure");
  await expect(line).toHaveText("The kill switch is on, but something may still be running. Studio couldn't confirm that lane L2 of run automate-2026-12-28-091500 stopped. Look at Sessions and Lanes.");
  await panel.getByRole("button", { name: "Show the actual error" }).click();
  await expect(panel.getByTestId("failure-details")).toContainText("still runs");
  await expect.poll(() => kept).toEqual([expect.objectContaining({ action: "The kill switch", code: "not_all_stopped", happened: "unknown" })]);
  await shots(page, "kill-switch-left-a-lane", testInfo.outputDir);
  await panel.getByRole("button", { name: "Resume" }).click();
  await expect(line).toHaveCount(0);
});

test("a theme that can't be written to disk says so under its row, and is saved once it can be", async ({}, testInfo) => {
  const fx = settingsFixture();
  kernel = await startFixtureKernel(fx.options);
  fx.attach(kernel);
  // A file where the folder should be: every write to it fails, as on a full or read-only disk.
  mkdirSync(testInfo.outputDir, { recursive: true });
  const prefsDir = join(testInfo.outputDir, "prefs");
  writeFileSync(prefsDir, "");
  app = await launchApp({ ...kernel.env, STUDIO_APP_PREFS_DIR: prefsDir, STUDIO_APP_FAKE_OS: "1" });
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/settings/mac"));
  await page.getByTestId("settings-theme-dark").click();
  const line = page.getByTestId("settings-not-saved");
  await expect(line).toHaveText("The theme changed, but Studio couldn't save it. It may go back when Studio starts again.");
  await expect(page.getByTestId("settings-theme-dark")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Show the actual error" }).click();
  await expect(page.getByTestId("failure-details")).toContainText("not_saved");
  await expect(page.getByTestId("failure-details")).not.toContainText(prefsDir);
  await shots(page, "setting-not-saved", testInfo.outputDir);

  rmSync(prefsDir);
  await page.getByTestId("settings-theme-dark").click();
  await expect(line).toHaveCount(0);
});
