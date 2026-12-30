// The first start on a Windows PC, in the built app, against a PC played from a file (`electron/setup/stand-in.ts`): each
// page light, dark and in a contrast theme, and one whole way from the yes to Studio's window. It runs on any computer.
// The real Windows is tried by `windows-first-start.spec.ts`. Run `npm run build` first.
import { mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { PLAYED_PC_ENV } from "../electron/setup/stand-in";
import type { PlayedPc } from "../electron/setup/stand-in";
import type { ProjectCopiesResponse, WindowsPc } from "../src/api/contract";
import { contrastRows } from "./contrast";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const PC: WindowsPc = { build: 26_100, chip_fits: true, memory_gb: 16, drive: "C:", free_gb: 212, virtualization: "on", linux: "off" };
const pc = (change: Partial<WindowsPc> = {}): PlayedPc => ({ reading: { pc: { ...PC, ...change }, started: change.linux === "on" } });
const ON = pc({ linux: "on" });
/** Studio's Linux is in and the kernel answers, and the accounts haven't been done or left. */
const RUNS: PlayedPc = { ...ON, linux: "whole", kernel: true, saved: { yes: true } };
const COPIES: ProjectCopiesResponse = {
  connected: true,
  projects: [
    { repo: "someone/studio-sandbox", state: "copying", percent: 42, mb: 40 },
    { repo: "someone/garden-planner", state: "failed", why: "space", at: "2026-12-28T10:00:00.000Z" },
    { repo: "someone/recipe-box", state: "done" },
    { repo: "someone/a-project-with-quite-a-long-name-that-has-to-fit", state: "none" },
  ],
};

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
  /** Changes the PC while the app looks at it. */
  set(next: PlayedPc): void;
  asked(): string[];
}

async function start(first: PlayedPc, copies?: ProjectCopiesResponse): Promise<Played> {
  const dir = mkdtempSync(join(tmpdir(), "studio-e2e-setup-"));
  const file = join(dir, "pc.json");
  const set = (next: PlayedPc): void => {
    writeFileSync(`${file}.new`, JSON.stringify(next));
    // Windows refuses this while the app is reading the file, which it does all the time.
    for (let tries = 0; ; tries += 1) {
      try {
        return renameSync(`${file}.new`, file);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EPERM" || tries === 200) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
    }
  };
  set(first);
  writeFileSync(`${file}.asked`, "");
  fixture = await startFixtureKernel(copies === undefined ? {} : { routes: { "GET /workspaces/copies": () => ({ status: 200, body: copies }) } });
  app = await launchApp({ ...fixture.env, STUDIO_APP_PREFS_DIR: dir, STUDIO_APP_FAKE_OS: "1", [PLAYED_PC_ENV]: file });
  const page = await app.firstWindow();
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  return { page, set, asked: () => readFileSync(`${file}.asked`, "utf8").split("\n").filter(Boolean) };
}

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const YES = "Set up this PC";

/** Each page, how to get to it, and its title. */
const PAGES: readonly (readonly [name: string, title: string, first: PlayedPc, on?: (played: Played) => Promise<void>, copies?: ProjectCopiesResponse])[] = [
  ["check", "Set up Studio on this PC", pc()],
  ["ready", "Set up Studio on this PC", ON],
  ["asking", "Waiting for your yes in Windows", pc(), ({ page }) => page.getByRole("button", { name: YES }).click()],
  ["turning-on", "Windows is turning the part on", { ...pc(), turned: "answered" }, ({ page }) => page.getByRole("button", { name: YES }).click()],
  ["asking-long", "Windows still waits for a yes", pc(), async ({ page, set }) => {
    await page.getByRole("button", { name: YES }).click();
    await expect(heading(page, "Waiting for your yes in Windows")).toBeVisible();
    set({ ...pc(), minutes_later: 4 });
  }],
  ["turning-on-long", "This takes longer than usual", { ...pc(), turned: "answered" }, async ({ page, set }) => {
    await page.getByRole("button", { name: YES }).click();
    await expect(heading(page, "Windows is turning the part on")).toBeVisible();
    set({ ...pc(), turned: "answered", minutes_later: 11 });
  }],
  ["said-no", "Set up Studio on this PC", { ...pc(), turned: { end: "refused" } }, async ({ page }) => {
    await page.getByRole("button", { name: YES }).click();
    await expect(page.getByRole("button", { name: "Ask again" })).toBeVisible();
  }],
  ["restart", "Restart the PC to go on", { ...pc(), turned: { end: "ended", code: 0 } }, ({ page }) => page.getByRole("button", { name: YES }).click()],
  ["linux", "Putting in Studio's Linux", { ...ON, copy: 62 }, async ({ page }) => {
    await page.getByRole("button", { name: YES }).click();
    await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "62");
  }],
  ["kernel", "Starting Wright's kernel", { ...ON, copy: 100 }, ({ page }) => page.getByRole("button", { name: YES }).click()],
  ["failed", "Studio's Linux isn't in yet", { ...ON, copy: { why: "space", code: "Wsl/Service/RegisterDistro/ERROR_DISK_FULL", said: "There is not enough space on the disk." } }, ({ page }) => page.getByRole("button", { name: YES }).click()],
  ["virtualization", "One setting of the PC is off", pc({ virtualization: "off" })],
  ["windows-old", "This Windows is too old", pc({ build: 19_045 })],
  ["not-allowed", "Your company has turned Linux off", pc({ linux: "not_allowed" })],
  ["no-space", "Not enough free space", pc({ free_gb: 4 })],
  ["no-answer", "Studio couldn't look at this PC", { reading: null }],
  ["accounts", "Wright's kernel is running", RUNS],
  ["project", "Choose your first project", RUNS, ({ page }) => expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42"), COPIES],
];

for (const [name, title, first, on, copies] of PAGES) {
  test(`the page "${name}" fits its window and can be read, light, dark and in a contrast theme`, async ({}, info) => {
    const played = await start(first, copies);
    const { page } = played;
    await expect(page.getByTestId("windows-setup")).toBeVisible();
    await on?.(played);
    await expect(heading(page, title)).toBeVisible();
    await expect(page.getByTestId("sidebar")).toHaveCount(0);
    // As Windows draws it: the pointer isn't over anything.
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
    const wide = await page.locator(".wset-page").evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(wide).toBe(0);
  });
}

test("one yes, a no in Windows, a copy that breaks off, and at the end Studio's own window", async () => {
  const { page, set, asked } = await start(pc());
  await page.getByRole("button", { name: YES }).click();
  await expect(heading(page, "Waiting for your yes in Windows")).toBeFocused();
  set({ ...pc(), turned: { end: "refused" } });
  await expect(page.getByText("so nothing has changed")).toBeVisible();
  expect(asked()).toEqual(["install"]);

  // The administrator says yes, and this PC needs no restart.
  set({ ...ON, turned: { end: "ended", code: 0 }, copy: { why: "windows", code: "wsl_1", said: "The pipe broke." } });
  await page.getByRole("button", { name: "Ask again" }).click();
  await expect(heading(page, "Studio's Linux isn't in yet")).toBeVisible();
  await page.getByRole("button", { name: "Show the actual error" }).click();
  await expect(page.getByTestId("failure-details")).toContainText("The pipe broke.");

  set({ ...ON, copy: 100 });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(heading(page, "Starting Wright's kernel")).toBeVisible();
  set({ ...ON, linux: "whole", copy: 100, kernel: true });
  await expect(heading(page, "Wright's kernel is running")).toBeVisible();
  await expect(page.getByTestId("sidebar")).toHaveCount(0);
  await page.getByRole("button", { name: "Do this later" }).click();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await expect(page.getByTestId("windows-setup")).toHaveCount(0);
  expect(asked()).toEqual(["install", "install", "save", "bring in", "save", "bring in", "kernel", "don't open again", "forget"]);
});

test("Windows takes long: Check again only looks, and it goes on once the part is on, though Windows' program never ends", async () => {
  const { page, set, asked } = await start({ ...pc(), turned: "answered" });
  await page.getByRole("button", { name: YES }).click();
  await expect(heading(page, "Windows is turning the part on")).toBeVisible();
  set({ ...pc(), turned: "answered", minutes_later: 11 });
  await expect(heading(page, "This takes longer than usual")).toBeFocused();
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByText(/^Studio looked at \d{1,2}:\d{2}.*: not on yet\.$/)).toBeVisible();
  expect(asked()).toEqual(["install"]);
  set({ ...ON, turned: "answered", minutes_later: 11, copy: 30 });
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "30");
  expect(asked()).toEqual(["install", "save", "bring in"]);
});

test("after the restart it goes on by itself, and a PC that was put right goes on with Check again", async () => {
  const { page, set, asked } = await start({ ...pc({ virtualization: "off" }), saved: { yes: true, turned_on_at: 1 }, restarted: true });
  await page.getByRole("button", { name: "Open Recovery settings" }).click();
  await expect.poll(asked).toEqual(["settings recovery"]);
  set({ ...ON, saved: { yes: true }, copy: 30 });
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "30");
});

test("with Studio's Linux there no setup page is ever drawn", async () => {
  const { page, asked } = await start({ ...ON, linux: "whole", kernel: true });
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await expect(page.getByTestId("windows-setup")).toHaveCount(0);
  expect(asked()).toEqual(["kernel"]);
});
