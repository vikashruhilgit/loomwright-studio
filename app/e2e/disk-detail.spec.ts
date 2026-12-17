// The disk detail page (D133) in the built app against the fixture kernel: System health's Disk free block links to
// it; it shows free of total, each section with its stamp, the rows with their kind and why each is or isn't safe,
// and the named cleanups. Clean… opens the confirmation in place with its D71 check; one D71 can't cover is report only; Ask for approval
// asks the kernel for one card and nothing more. It writes the page's light and dark screenshots: to the test's
// output dir, or to `DISK_SHOTS=<dir>`. Run `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from `src/screens/health/disk-model.ts`.
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { DiskResponse, HealthReading } from "../src/api/contract";
import { DISK_DOCKER_DOWN, DISK_READING } from "../src/screens/health/disk-fixture";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const THEMES = ["light", "dark"] as const;

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
const pageErrors: string[] = [];

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
  expect(pageErrors.splice(0), "the window logged no uncaught page errors").toEqual([]);
});

const HEALTH: HealthReading = {
  schema_version: 1,
  at: "2026-12-17T10:00:00.000Z",
  source: "kernel",
  fallback_reason: null,
  loomwright: { status: "ok", version: "18.28.0", machine_health: true, hold: true, message: null },
  load: { one: 6.2, five: 5.8, fifteen: 5.1 },
  cpus: 12,
  memory: { total_mb: 24576, free_mb: 900, available_mb: 9000, compressed_mb: 3000, pressure: "normal", swap_used_mb: 1024, swap_total_mb: 4096 },
  disks: [
    { mount: "/System/Volumes/Data", holds: ["home", "tmp"], free_mb: 66_560, total_mb: 471_040 },
    { mount: "/", holds: ["root"], free_mb: 66_560, total_mb: 471_040 },
  ],
  processes: [],
  processes_note: null,
  admission: null,
  warnings: [],
};

const ok = (body: unknown) => ({ status: 200, body });

async function open(disk: DiskResponse): Promise<Page> {
  fixture = await startFixtureKernel({
    routes: {
      "GET /status": ok(cannedStatus()),
      "GET /health": ok({ health: HEALTH }),
      "GET /health/summary": ok({ summary: { at: HEALTH.at, load1: 6.2, cpus: 12, swap_used_mb: 1024, pressure: "normal", warnings: [] } }),
      "GET /health/disk": ok(disk),
      "POST /health/disk/measure": ok({ measuring: true }),
      "POST /health/disk/clean": ok({ approval_id: 57, deduped: false }),
    } as never,
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1200 });
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.DISK_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `disk-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    // The page scrolls inside the shell, so the tall viewport is what makes the whole page one screenshot.
    await page.screenshot({ path, fullPage: true, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("Disk: System health's Disk free block opens the page, which shows what takes space and why each is or isn't safe", async ({}, testInfo) => {
  const page = await open(DISK_READING);
  await page.setViewportSize({ width: 1280, height: 3400 });
  await page.getByRole("button", { name: "System health" }).click();
  await expect(page.getByTestId("health-screen")).toBeVisible();
  await page.getByTestId("health-disk-link").click();
  await expect(page.getByTestId("disk-screen")).toBeVisible();
  await expect(page.getByTestId("disk-composition")).toContainText("65 GB free of 460 GB");
  const sections = page.getByTestId("disk-section");
  await expect(sections).toHaveCount(5);
  const docker = sections.filter({ has: page.locator('[id="disk-h-docker"]') });
  await expect(docker.getByTestId("disk-stamp")).toHaveText(/^Measured .+ ago, took 2\.1 s\.$/);
  await expect(docker.getByTestId("disk-action")).toHaveCount(5);
  await expect(page.locator('[data-action="docker.volume-prune"][data-safety="risky"]')).toContainText("may lose data");
  await expect(page.locator('[data-testid="disk-row"][data-kind="worktree"]').nth(1)).toContainText("Not safe to remove");
  // Nothing is open, ticked or asked for until the owner presses something.
  await expect(page.getByTestId("disk-confirm")).toHaveCount(0);
  await expect(page.locator("input[type=checkbox]:checked")).toHaveCount(0);
  await screenshots(page, "page", testInfo);
});

test("Disk: a cleanup is confirmed in place with its no-loss check, one D71 can't cover is report only, and the ask only raises an approval card", async ({}, testInfo) => {
  const page = await open(DISK_READING);
  await page.setViewportSize({ width: 1280, height: 1400 });
  await page.evaluate(() => {
    window.location.hash = "#/health/disk";
  });
  // D71: a volume prune can lose data no check here can see, so it is shown, command and all, but not offered.
  const volume = page.locator('[data-testid="disk-action"][data-action="docker.volume-prune"]');
  await expect(volume).toHaveAttribute("data-offered", "no");
  await expect(volume.getByTestId("disk-report-only")).toHaveText("Report only");
  await expect(volume.getByTestId("disk-clean")).toHaveCount(0);
  await expect(volume.getByTestId("disk-check")).toContainText("Report only (D71)");
  const build = page.locator('[data-testid="disk-action"][data-action="docker.builder-prune"]');
  await build.getByTestId("disk-clean").click();
  const confirm = build.getByTestId("disk-confirm");
  await expect(confirm).toContainText("Nothing is removed until you approve it");
  await expect(confirm).toContainText("docker builder prune -a -f");
  await expect(build.getByTestId("disk-check")).toContainText("Nothing unsaved: a cache Docker rebuilds");
  const askButton = build.getByTestId("disk-confirm-ask");
  await build.scrollIntoViewIfNeeded();
  await page.emulateMedia({ reducedMotion: "reduce" });
  const dir = process.env.DISK_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    for (const [el, name] of [[build, "disk-confirm"], [volume, "disk-report-only"]] as const) {
      const file = `${name}-${theme}.png`;
      const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
      await el.screenshot({ path, animations: "disabled" });
      expect(statSync(path).size).toBeGreaterThan(1000);
    }
  }
  await askButton.click();
  await expect(build.getByTestId("disk-asked")).toHaveText("Card #57 is waiting in Approvals. Nothing is removed until you approve it.");
  await expect(build.getByRole("link", { name: "#57" })).toHaveAttribute("href", "#/approvals/57");
});

test("Disk: Docker's daemon down is said so; the du-heavy sections wait for Measure", async ({}, testInfo) => {
  const page = await open(DISK_DOCKER_DOWN);
  await page.setViewportSize({ width: 1280, height: 1600 });
  await page.evaluate(() => {
    window.location.hash = "#/health/disk";
  });
  const docker = page.locator('[data-testid="disk-section"][data-section="docker"]');
  await expect(docker).toHaveAttribute("data-state", "unavailable");
  await expect(docker.getByTestId("disk-note")).toContainText("daemon didn't answer");
  await expect(page.locator('[data-testid="disk-section"][data-section="caches"]').getByTestId("disk-stamp")).toHaveText("Not measured yet.");
  await screenshots(page, "docker-down", testInfo);
});

// The live case: `DISK_LIVE_READING=<file>` is a `GET /health/disk` answer the kernel's scans read from this Mac,
// read-only. Skipped without the file.
test("Disk: the page over a live read-only scan of this machine", async ({}, testInfo) => {
  const file = process.env.DISK_LIVE_READING;
  test.skip(file === undefined, "DISK_LIVE_READING is not set");
  const live = JSON.parse(readFileSync(file as string, "utf8")) as DiskResponse;
  const page = await open(live);
  await page.setViewportSize({ width: 1280, height: 4200 });
  await page.evaluate(() => {
    window.location.hash = "#/health/disk";
  });
  await expect(page.getByTestId("disk-section")).toHaveCount(5);
  await screenshots(page, "live", testInfo);
});
