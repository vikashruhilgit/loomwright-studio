// The first start on a Mac from a DMG, in the built app, against a Mac played from a file (`electron/setup/mac-stand-in.ts`):
// each page light, dark and in a contrast theme, one whole way from the yes to Studio's window, and a later DMG's band. It
// runs on any computer. The real Mac is tried by `mac-first-start.spec.ts`. Run `npm run build` first.
import { mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { PLAYED_MAC_ENV } from "../electron/setup/mac-stand-in";
import type { PlayedMac } from "../electron/setup/mac-stand-in";
import { contrastRows } from "./contrast";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

// On Windows a played PC has the first start.
test.skip(process.platform === "win32", "the Mac's pages");

const MAC: PlayedMac = { reading: { macos: "26.1", free_gb: 212 } };
const OLD: PlayedMac = { ...MAC, installed: { ours: true, version: "0.0.1+old" }, kernel: true };
const YES = "Set up this Mac";

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  await fixture?.close();
  fixture = undefined;
});

interface Played {
  readonly page: Page;
  /** Changes the Mac while the app looks at it. */
  set(next: PlayedMac): void;
  asked(): string[];
}

async function start(first: PlayedMac): Promise<Played> {
  const dir = mkdtempSync(join(tmpdir(), "studio-e2e-mac-setup-"));
  const file = join(dir, "mac.json");
  const set = (next: PlayedMac): void => {
    writeFileSync(`${file}.new`, JSON.stringify(next));
    renameSync(`${file}.new`, file);
  };
  set(first);
  writeFileSync(`${file}.asked`, "");
  fixture = await startFixtureKernel();
  app = await launchApp({ ...fixture.env, STUDIO_APP_PREFS_DIR: dir, STUDIO_APP_FAKE_OS: "1", [PLAYED_MAC_ENV]: file });
  const page = await app.firstWindow();
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  return { page, set, asked: () => readFileSync(`${file}.asked`, "utf8").split("\n").filter(Boolean) };
}

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const press = (page: Page, name: string): Promise<void> => page.getByRole("button", { name, exact: true }).click();

const PAGES: readonly (readonly [name: string, title: string, first: PlayedMac, on?: (page: Page) => Promise<void>])[] = [
  ["move", "Drag Studio to Applications first", { ...MAC, place: "disk" }],
  ["check", "Set up Studio on this Mac", MAC],
  ["no-space", "Not enough free space", { reading: { macos: "26.1", free_gb: 1 } }],
  ["copying", "Setting up Studio", { ...MAC, copy: 62 }, async (page) => {
    await press(page, YES);
    await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "62");
  }],
  ["failed", "Studio's background part didn't start", { ...MAC, copy: "ok", install: { ok: false, said: "the new kernel ended at once" } }, (page) => press(page, YES)],
  ["missing", "Studio is running", { ...MAC, saved: { yes: true }, installed: { ours: true, version: "0.0.2+new" }, kernel: true }],
];

for (const [name, title, first, on] of PAGES) {
  test(`the Mac's page "${name}" fits its window and can be read, light, dark and in a contrast theme`, async ({}, info) => {
    const { page } = await start(first);
    await expect(page.getByTestId("mac-setup")).toBeVisible();
    await on?.(page);
    await expect(heading(page, title)).toBeVisible();
    await expect(page.getByTestId("sidebar")).toHaveCount(0);
    await page.mouse.move(2, 200);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.screenshot({ path: info.outputPath(`${name}-${scheme}.png`) });
      // A button that can't be pressed is pale on purpose, as everywhere in Studio.
      const low = (await contrastRows(page, ".wset h1, .wset h2, .wset p, .wset li, .wset small, .wset strong, .wset .btn:not(:disabled), .wset-value, .wset-note, .wset-mark")).filter((row) => row.ratio < 4.5);
      expect(low, `${name}, ${scheme}`).toEqual([]);
    }
    await page.emulateMedia({ forcedColors: "active", colorScheme: "dark", reducedMotion: "reduce" });
    await page.screenshot({ path: info.outputPath(`${name}-contrast.png`) });
    expect(await page.locator(".wset-page").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  });
}

test("one yes, a start that fails, and at the end Studio's own window", async () => {
  const { page, set, asked } = await start({ ...MAC, copy: "ok", install: { ok: false, said: "it ended at once" } });
  await expect(heading(page, "Set up Studio on this Mac")).toBeVisible();
  expect(asked()).toEqual([]);
  await press(page, YES);
  await expect(heading(page, "Studio's background part didn't start")).toBeFocused();
  await press(page, "Show the actual error");
  await expect(page.getByTestId("failure-details")).toContainText("it ended at once");
  set({ ...MAC, copy: "ok", install: { ok: true }, kernel: true });
  await press(page, "Try again");
  await expect(heading(page, "Studio is running")).toBeFocused();
  await press(page, "Ask macOS for it");
  await press(page, "Open Studio");
  await expect(page.getByTestId("sidebar")).toBeVisible();
  expect(asked()).toEqual(['save {"yes":true}', "unpack", "install", 'save {"yes":true}', "unpack", "install", "help git", "save {}"]);
});

test("a later DMG: the band, the wait for a running session, and the change", async ({}, info) => {
  const { page, set, asked } = await start({ ...OLD, sessions: 1, copy: "ok" });
  const band = page.getByTestId("kernel-update-band");
  await expect(band).toContainText("Studio's install isn't finished: one part is still from before.");
  await page.screenshot({ path: info.outputPath("band.png") });
  expect(asked()).toEqual([]);
  await press(page, "Finish installing");
  await expect(band).toContainText("It waits for 1 session to finish, and then changes over.");
  expect(asked()).toEqual(["unpack"]);
  set({ ...OLD, copy: "ok", install: { ok: false, said: "no" } });
  await expect(band).toContainText("Studio went back to the one from before.", { timeout: 15_000 });
  set({ ...OLD, copy: "ok", install: { ok: true } });
  await press(page, "Try again");
  await expect(band).toBeHidden({ timeout: 15_000 });
});

test("a kernel from the code is left alone for good", async ({}, info) => {
  const { page, asked } = await start({ ...OLD, installed: { ours: false, version: "0.0.0" } });
  const band = page.getByTestId("kernel-update-band");
  await expect(band).toContainText("put in from the code");
  await page.screenshot({ path: info.outputPath("own.png") });
  await press(page, "Change it…");
  await expect(band).toContainText("Your data stays.");
  await page.screenshot({ path: info.outputPath("own-asks.png") });
  await press(page, "Cancel");
  await press(page, "Leave it");
  await expect(band).toHaveCount(0);
  expect(asked()).toEqual(['save {"keep_own":true}']);
});
