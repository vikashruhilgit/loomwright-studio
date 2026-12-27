// D222, part 4: the warnings to plug in the Mac, in the built app against the fixture kernel: the strip on Lanes, Runs
// and System health, the Power card, and the battery alerts row in Settings. Every power figure is a stand-in. It
// writes light and dark screenshots at two widths: to the test's output dir, or to `POWER_SHOTS=<dir>`. Run
// `npm run build` first.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { HealthReading, PowerAlertsSetting, PowerReading, PowerView } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { liveScene, runsRoutes } from "./fixtures/runs";
import { settingsFixture } from "./fixtures/settings";

const MIN = 60_000;
const SLEPT = { asleep_ms: 437 * MIN, of_ms: 465 * MIN };
const at = (h: number, m: number): string => new Date(2026, 11, 26, h, m).toISOString();
const NIGHT = { asleep_ms: SLEPT.asleep_ms, from: at(3, 2), to: at(10, 42) };
const BATTERY: PowerReading = { lid_closed: false, plugged_in: false, battery_percent: 35, minutes_left: 50, charging: false };
const CHARGER: PowerReading = { ...BATTERY, plugged_in: true, battery_percent: 64, minutes_left: null, charging: true };
const viewOf = (over: Partial<PowerView>): PowerView => ({ read_at: at(10, 47), power: BATTERY, run_working: true, warnings: [], sleep: null, ...over });
const UNPLUGGED = viewOf({ warnings: [{ kind: "unplugged", key: "unplugged:1", slept: null }] });
const LOW = viewOf({ power: { ...BATTERY, battery_percent: 11, minutes_left: 14 }, warnings: [{ kind: "low", key: "low:1", slept: null }] });
const AFTER_SLEEP = viewOf({ power: { ...BATTERY, battery_percent: 24, minutes_left: 33 }, warnings: [{ kind: "slept", key: "slept:1", slept: SLEPT }], sleep: NIGHT });
const PLUGGED_IN = viewOf({ power: CHARGER, run_working: null });

const READING: HealthReading = {
  schema_version: 1,
  at: at(10, 47),
  source: "kernel",
  fallback_reason: null,
  loomwright: { status: "ok", version: "19.2.0", machine_health: false, hold: false, message: null },
  load: { one: 5.1, five: 4.6, fifteen: 4.2 },
  cpus: 12,
  memory: { total_mb: 24576, use: { used_mb: 11469, app_mb: 7782, wired_mb: 2458, compressed_mb: 1229 }, free_mb: 4230, pressure: "normal", swap_used_mb: 512, swap_total_mb: 2048 },
  disks: [{ mount: "/", holds: ["root", "home"], free_mb: 41984, total_mb: 471482 }],
  processes: [],
  processes_note: null,
  admission: null,
  warnings: [],
} as unknown as HealthReading;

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

const go = (page: Page, hash: string): Promise<void> => page.evaluate((h) => void (window.location.hash = h), hash);

async function open(hash: string, first: PowerView): Promise<{ readonly page: Page; readonly set: (v: PowerView) => void; readonly puts: unknown[] }> {
  let power = first;
  let alerts: PowerAlertsSetting = { state: "unset", low_percent: 20, alerts: "all" };
  const puts: unknown[] = [];
  const routes = {
    ...settingsFixture().options.routes,
    ...runsRoutes(liveScene()),
    "GET /health": { status: 200, body: { health: READING, freshness: { age_s: 1, refreshing: false, note: null }, kills: [], holds: [] } },
    "GET /loomwright/workspaces/:id/lanes": { status: 200, body: { workspace_id: 1, runs: [] } },
    "GET /power": () => ({ status: 200, body: { power, alerts } }),
    "PUT /power/alerts": (r: { readonly body?: unknown }) => {
      puts.push(r.body);
      alerts = { state: "set", ...(r.body as Omit<PowerAlertsSetting, "state">) };
      return { status: 200, body: { alerts } };
    },
  };
  fixture = await startFixtureKernel({ routes: routes as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await go(page, hash);
  return { page, set: (v) => void (power = v), puts };
}

/** Both widths and themes; at each, nothing is wider than the element it is in. */
async function shots(page: Page, name: string, fits: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.POWER_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, size] of [[1280, "wide"], [820, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => void (document.documentElement.dataset.theme = value), theme);
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
      const wide = await page.getByTestId(fits).evaluate((el) => [el.scrollWidth, el.clientWidth]);
      expect(wide[0], `${name} fits at ${width}px`).toBeLessThanOrEqual(wide[1] as number);
      const file = `${name}-${size}-${theme}.png`;
      await page.screenshot({ path: dir === undefined ? testInfo.outputPath(file) : join(dir, file), animations: "disabled" });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

test("the strip: charger out, low, plugged in; hidden stays hidden on the next page", async ({}, testInfo) => {
  const { page, set } = await open("#/loomwright/1/runs", UNPLUGGED);
  const strip = page.getByTestId("power-strip");
  await expect(page.getByTestId("loomwright-run-card").first()).toBeVisible();
  await expect(strip).toContainText("Plug in the Mac.It is on battery at 35%, about 50 minutes, and a run is working.");
  await shots(page, "runs-unplugged", "power-strip", testInfo);
  await strip.getByRole("button", { name: "Hide" }).click();
  await expect(strip).toHaveCount(0);
  await go(page, "#/loomwright/1/lanes");
  await expect(page.getByTestId("lanes-no-runs")).toBeVisible();
  await expect(strip).toHaveCount(0);
  set(LOW);
  await expect(strip).toContainText("Plug in the Mac now. The battery is at 11%, about 14 minutes left.", { timeout: 20_000 });
  await expect(strip.getByRole("button")).toHaveCount(0);
  await shots(page, "lanes-low", "power-strip", testInfo);
  set(PLUGGED_IN);
  await expect(strip).toHaveCount(0, { timeout: 20_000 });
});

test("System health: the strip after a night asleep, and the Power card", async ({}, testInfo) => {
  const { page } = await open("#/health", AFTER_SLEEP);
  await expect(page.getByTestId("power-strip")).toContainText("Plug in the Mac and keep the lid open.It was asleep for 7 h 17 min of the last 7 h 45 min, so this run barely moved.");
  await expect(page.getByTestId("health-power")).toContainText("Lid open. Asleep for 7 h 17 min, from 03:02 to 10:42.");
  await shots(page, "health-after-sleep", "health-power", testInfo);
});

test("Settings, This Mac: the battery alerts row saves the percent and the choice", async ({}, testInfo) => {
  const { page, puts } = await open("#/settings/mac", PLUGGED_IN);
  await expect(page.getByTestId("settings-power-caption")).toContainText("Charging now, 64%.");
  await shots(page, "settings", "settings-power", testInfo);
  await page.getByTestId("settings-power-low").fill("30");
  await page.getByTestId("settings-power-low").press("Enter");
  await expect.poll(() => puts).toEqual([{ low_percent: 30, alerts: "all" }]);
  await page.getByTestId("settings-power-alerts").selectOption("off");
  await expect.poll(() => puts.length).toBe(2);
  await expect(page.getByTestId("settings-power-caption")).toContainText("No alerts.");
  expect(puts).toEqual([{ low_percent: 30, alerts: "all" }, { low_percent: 30, alerts: "off" }]);
});
