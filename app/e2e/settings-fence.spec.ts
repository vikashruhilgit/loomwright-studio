// Settings, Kernel, Saved keys (D235), in the real window: turning the protection off asks first, and the kernel's answer
// is what the switch shows. `STUDIO_EVIDENCE=1` also writes the pictures to `docs/design/evidence/fence-switch/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { settingsFixture } from "./fixtures/settings";

const EVIDENCE = fileURLToPath(new URL("../../docs/design/evidence/fence-switch/", import.meta.url));
let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;

test.describe.configure({ timeout: 120_000 });
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
});

async function shots(page: Page, name: string, outputDir: string): Promise<void> {
  const evidence = process.env.STUDIO_EVIDENCE === "1";
  if (evidence) mkdirSync(EVIDENCE, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${evidence ? EVIDENCE : `${outputDir}/`}${name}-${theme}.png` });
  }
}

test("the switch for the saved keys: on, asks before off, off, on again", async ({}, testInfo) => {
  const fx = settingsFixture();
  let sessions = "on";
  const routes = { ...fx.options.routes, "GET /fence": () => ({ status: 200, body: { sessions } }), "PUT /fence": (req: { body: unknown }) => ({ status: 200, body: { sessions: (sessions = (req.body as { sessions: string }).sessions) } }) };
  kernel = await startFixtureKernel({ ...fx.options, routes } as typeof fx.options);
  fx.attach(kernel);
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/settings/kernel"));
  const toggle = page.getByTestId("settings-fence-toggle");
  await toggle.scrollIntoViewIfNeeded();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await shots(page, "on", testInfo.outputDir);
  await toggle.click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await shots(page, "asks", testInfo.outputDir);
  await page.getByRole("button", { name: "Turn off" }).click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await shots(page, "off", testInfo.outputDir);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(sessions).toBe("on");
});
