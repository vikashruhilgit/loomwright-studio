// Settings, Talk (D216), in the real window: a new look shows everywhere at once, is there after a restart, and can't be a
// creature a crew member wears. Each test has its own Electron profile, so it never touches the installed Studio's.
//
// `STUDIO_EVIDENCE=1` also writes the pictures to `docs/design/evidence/wright-look/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chatFixture } from "./fixtures/chat";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const EVIDENCE = fileURLToPath(new URL("../../docs/design/evidence/wright-look/", import.meta.url));
/** Something only this look's drawing has. */
const MARK = { Whale: 'ellipse[cx="18"][cy="17"]', Spool: 'path[d^="M8 3h16v4H8z"]', Jellyfish: 'path[d^="M6 15a10 8"]' } as const;
type Look = keyof typeof MARK;

let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;
let dir = "";

test.describe.configure({ timeout: 120_000 });
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "studio-app-prefs-"));
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  kernel = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function open(): Promise<Page> {
  await app?.close();
  app = await launchApp({ ...(kernel as FixtureKernel).env, STUDIO_APP_PREFS_DIR: dir, STUDIO_APP_FAKE_OS: "1" }, dir);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  return page;
}
const go = (page: Page, hash: string) => page.evaluate((h) => void (window.location.hash = h), hash);
const button = (page: Page, look: Look) => page.getByTestId("settings-look").getByRole("button", { name: look });

/** Every Wright on this screen is `look`, crowned, and none is another look. */
async function everyWright(page: Page, look: Look): Promise<void> {
  const wrights = page.locator('.bot[aria-label^="Wright ·"]:visible');
  await expect(wrights.first()).toBeVisible();
  const count = await wrights.count();
  await expect(page.locator(`.bot[aria-label^="Wright ·"]:visible:has(${MARK[look]})`)).toHaveCount(count);
  await expect(page.locator('.bot[aria-label^="Wright ·"]:visible:has(.crown)')).toHaveCount(count);
}

async function shot(page: Page, name: string, outputDir: string): Promise<void> {
  const evidence = process.env.STUDIO_EVIDENCE === "1";
  if (evidence) mkdirSync(EVIDENCE, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `${evidence ? EVIDENCE : `${outputDir}/`}${name}-${theme}.png` });
  }
}

test("a look changes Wright on every screen, and is there after a restart", async ({}, testInfo) => {
  kernel = await startFixtureKernel(chatFixture("populated").options);
  let page = await open();
  await go(page, "#/settings/talk");
  await expect(button(page, "Whale")).toHaveAttribute("aria-pressed", "true");
  for (const look of ["Whale", "Spool", "Jellyfish"] as const) {
    await go(page, "#/settings/talk");
    await page.setViewportSize({ width: 900, height: 760 });
    await button(page, look).click();
    await expect(button(page, look)).toHaveAttribute("aria-pressed", "true");
    await shot(page, `settings-${look.toLowerCase()}-narrow`, testInfo.outputDir);
    await page.setViewportSize({ width: 1280, height: 760 });
    await go(page, "#/chat");
    await everyWright(page, look);
    await page.locator('.bot[aria-label^="Wright ·"]:visible').first().scrollIntoViewIfNeeded();
    await shot(page, `chat-${look.toLowerCase()}`, testInfo.outputDir);
    await go(page, "#/team");
    await everyWright(page, look);
  }
  page = await open();
  await go(page, "#/chat");
  await everyWright(page, "Jellyfish");
  // Pim, the octopus, is as it was.
  await expect(page.locator('.bot[aria-label^="Pim ·"]').first().locator('circle[cx="16"][cy="12"]').first()).toBeAttached();
});

test("a creature a crew member wears can't be picked, by mouse or keyboard", async ({}, testInfo) => {
  const fx = chatFixture("populated");
  const agents = fx.options.routes?.["GET /agents"] as unknown as () => { status: number; body: { agents: { id: string; avatar: { shape: string } }[] } };
  const { body } = agents();
  const roster = body.agents.map((a) => (a.id === "pim" ? { ...a, avatar: { ...a.avatar, shape: "jellyfish" } } : a));
  kernel = await startFixtureKernel({ ...fx.options, routes: { ...fx.options.routes, "GET /agents": () => ({ status: 200, body: { agents: roster } }) } });
  const page = await open();
  await go(page, "#/settings/talk");
  await expect(page.getByText("Pim wears it")).toBeVisible();
  await expect(button(page, "Jellyfish")).toBeDisabled();
  await page.setViewportSize({ width: 1280, height: 760 });
  await shot(page, "settings-worn", testInfo.outputDir);
  await button(page, "Whale").focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(button(page, "Spool")).toHaveAttribute("aria-pressed", "true");
});
