// Settings, Talk (D221), in the real window: the voice and speed are kept past a restart, the sample starts and stops, and
// leaving the page ends it. The fake OS makes no sound and lists a fixed set of voices.
//
// `STUDIO_EVIDENCE=1` also writes the pictures to `docs/design/evidence/wright-voice/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { settingsFixture } from "./fixtures/settings";

const EVIDENCE = fileURLToPath(new URL("../../docs/design/evidence/wright-voice/", import.meta.url));
const AMAN = "Aman (English (India))";

let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;
let dir = "";

test.describe.configure({ timeout: 120_000 });
test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-app-prefs-"));
  const fx = settingsFixture();
  kernel = await startFixtureKernel(fx.options);
  fx.attach(kernel);
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function open(): Promise<Page> {
  await app?.close();
  app = await launchApp({ ...(kernel as FixtureKernel).env, STUDIO_APP_PREFS_DIR: dir, STUDIO_APP_FAKE_OS: "1" });
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/settings"));
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Talk" }).click();
  await expect(page.getByRole("combobox", { name: "Voice" })).toBeVisible();
  return page;
}
const calls = (): unknown => (existsSync(join(dir, "voice-calls.json")) ? JSON.parse(readFileSync(join(dir, "voice-calls.json"), "utf8") || "[]") : []);

async function shots(page: Page, outputDir: string): Promise<void> {
  const evidence = process.env.STUDIO_EVIDENCE === "1";
  if (evidence) mkdirSync(EVIDENCE, { recursive: true });
  for (const [width, size] of [[1280, "wide"], [900, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 640 });
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      // The picker keeps to its own side of the row, clear of the words.
      const words = await page.getByText("The English voices on this Mac.").boundingBox();
      const picker = await page.getByRole("combobox", { name: "Voice" }).boundingBox();
      expect((words?.x ?? 0) + (words?.width ?? 0)).toBeLessThanOrEqual(picker?.x ?? 0);
      expect(words?.height).toBeLessThan(24);
      await page.screenshot({ path: `${evidence ? EVIDENCE : `${outputDir}/`}talk-${size}-${theme}.png` });
    }
  }
}

test("the voice and speed are kept, and the sample plays, stops and ends on leaving", async ({}, testInfo) => {
  let page = await open();
  const picker = () => page.getByRole("combobox", { name: "Voice" });
  const slider = () => page.getByRole("slider", { name: "Speed" });
  const play = () => page.getByRole("button", { name: "Play sample" });
  const stop = () => page.getByRole("button", { name: "Stop", exact: true });
  await expect(picker()).toHaveValue("Rishi");
  await expect(slider()).toHaveValue("200");
  await expect(page.getByText("You can't talk to Wright yet, and Studio doesn't use your microphone.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Get more voices" })).toBeVisible();
  await shots(page, testInfo.outputDir);

  await picker().selectOption({ label: "Aman" });
  await slider().focus();
  for (let i = 0; i < 2; i += 1) await page.keyboard.press("ArrowRight");
  await expect(page.getByText("250 words a minute")).toBeVisible();
  await play().click();
  await expect(stop()).toBeVisible();
  await expect.poll(calls).toMatchObject([{ voice: AMAN, wordsPerMinute: 250 }]);
  await stop().click();
  await expect(play()).toBeVisible();

  // Leaving the page ends a sample that is still going.
  await play().click();
  await expect(stop()).toBeVisible();
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "This Mac" }).click();
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Talk" }).click();
  await expect(play()).toBeVisible();

  page = await open();
  await expect(picker()).toHaveValue(AMAN);
  await expect(slider()).toHaveValue("250");
});
