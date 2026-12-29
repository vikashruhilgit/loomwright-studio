// Settings, Talk, the microphone (D216, D221), in the real window: the panel, macOS's question, each way it can be off, a
// refusal changed in System Settings and the restart after it, and Get more voices. macOS is a stand-in
// (`STUDIO_APP_FAKE_OS`): nothing here opens the microphone, asks macOS or opens System Settings.
//
// `STUDIO_EVIDENCE=1` also writes the pictures to `docs/design/evidence/voice-microphone/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { settingsFixture } from "./fixtures/settings";

const EVIDENCE = fileURLToPath(new URL("../../docs/design/evidence/voice-microphone/", import.meta.url));
const REFUSED = "Off: macOS doesn't let Studio use the microphone.";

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

/** What the stand-in for macOS answers from now on. */
const macSays = (says: { status?: string; answer?: string; microphone?: boolean }): void => writeFileSync(join(dir, "microphone-fake.json"), JSON.stringify(says));
const calls = (): unknown => (existsSync(join(dir, "microphone-calls.json")) ? JSON.parse(readFileSync(join(dir, "microphone-calls.json"), "utf8") || "[]") : []);
const settingsNav = (page: Page, name: string) => page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name });

async function open(): Promise<Page> {
  await app?.close();
  app = await launchApp({ ...(kernel as FixtureKernel).env, STUDIO_APP_PREFS_DIR: dir, STUDIO_APP_FAKE_OS: "1" });
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/settings"));
  await settingsNav(page, "Talk").click();
  await expect(page.getByRole("combobox", { name: "Voice" })).toBeVisible();
  return page;
}
/** Leaves the Talk page and comes back, which reads the state again. */
async function reopen(page: Page): Promise<void> {
  await settingsNav(page, "This Mac").click();
  await settingsNav(page, "Talk").click();
}

async function shots(page: Page, outputDir: string, name: string): Promise<void> {
  const evidence = process.env.STUDIO_EVIDENCE === "1";
  if (evidence) mkdirSync(EVIDENCE, { recursive: true });
  for (const [width, size] of [[1280, "wide"], [900, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 640 });
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
      await page.getByTestId("settings-microphone").scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: `${evidence ? EVIDENCE : `${outputDir}/`}${name}-${size}-${theme}.png` });
    }
  }
}

test("macOS is asked once, after the panel, and a refusal is followed through a restart", async ({}, testInfo) => {
  macSays({ status: "not-determined", answer: "denied" });
  let page = await open();
  const section = () => page.getByTestId("settings-microphone");
  const allow = () => page.getByRole("button", { name: "Allow microphone" });
  await expect(section().getByText("Not allowed yet. macOS asks you once.")).toBeVisible();
  await shots(page, testInfo.outputDir, "not-asked");

  await allow().click();
  const panel = page.getByRole("dialog", { name: "Talk to Wright" });
  await expect(panel.getByText("No sound is saved or sent.")).toBeVisible();
  await shots(page, testInfo.outputDir, "first-use");
  await panel.getByRole("button", { name: "Not now" }).click();
  await expect(panel).toHaveCount(0);
  expect(calls()).toEqual([]);

  await allow().click();
  await panel.getByRole("button", { name: "Continue" }).click();
  await expect(section().getByText(REFUSED)).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(calls()).toEqual(["ask"]);
  await shots(page, testInfo.outputDir, "refused");

  await section().getByRole("button", { name: "Open System Settings" }).click();
  await expect.poll(calls).toEqual(["ask", "open microphone"]);
  macSays({ status: "granted" });
  await reopen(page);
  await expect(section().getByText("Allowed in macOS, but not in Studio yet.")).toBeVisible();
  await expect(section().getByRole("button")).toHaveCount(0);
  await shots(page, testInfo.outputDir, "restart");

  page = await open();
  await expect(section().getByText("Allowed in macOS. Studio uses it only during a talk you start, or while you try a phrase on this page.")).toBeVisible();
  await expect(section().getByRole("button")).toHaveCount(0);
  await shots(page, testInfo.outputDir, "allowed");
});

test("a blocked Mac and no microphone each say so, with no button; more voices opens its page", async ({}, testInfo) => {
  macSays({ status: "restricted" });
  const page = await open();
  const section = page.getByTestId("settings-microphone");
  await expect(section.getByText("Off: this Mac's settings block the microphone.")).toBeVisible();
  await expect(section.getByRole("button")).toHaveCount(0);
  await shots(page, testInfo.outputDir, "blocked");
  macSays({ status: "not-determined", microphone: false });
  await reopen(page);
  await expect(section.getByText("Studio found no microphone on this Mac.")).toBeVisible();
  await expect(section.getByRole("button")).toHaveCount(0);
  await shots(page, testInfo.outputDir, "no-microphone");
  await page.getByRole("button", { name: "Get more voices" }).click();
  await expect.poll(calls).toEqual(["open voices"]);
});
