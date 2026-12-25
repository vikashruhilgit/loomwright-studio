// D99 in the built app against the fixture kernel: Merging and lanes' "Parallel runs" wave PR switch. The fixture serves
// what the kernel serves from Loomwright's `automation-profile.sh get --json` (the `wave` key, loomwright#1200, merged
// but not yet released, so it is STUBBED here), and an 18.22.0 install that has the get/set but no `wave` key.
// It writes light and dark screenshots to the test's output dir, or to `WAVE_SHOTS=<dir>`. Run `npm run build` first.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { LoomwrightWorkspaceResponse, PausedRunsResponse, WaveModeResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/studio-sandbox";
const REPO = "vikashruhilgit/studio-sandbox";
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

const workspace: LoomwrightWorkspaceResponse = {
  workspace_id: 1,
  path: CHECKOUT,
  repo: REPO,
  state: "ready",
  loomwright: { plugin_version: "18.23.0" },
  reports: [],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: { plugin_version: "18.23.0", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "idle", run_ids: [] }, sessions: [] },
  actions: [],
  bodies: {},
  stale_bodies: {},
};

const ok = (body: unknown) => ({ status: 200, body });

const AVAILABLE: WaveModeResponse = { workspace_id: 1, wave: { state: "available", value: "on", source: "default", repo: REPO, advisory: null, plugin_version: "18.23.0" } };
const ABSENT: WaveModeResponse = {
  workspace_id: 1,
  wave: { state: "absent", why: "This Loomwright (18.22.0) has no wave PR setting. Loomwright's wave PR setting comes in a release after 18.22.0; update Loomwright to set it here.", plugin_version: "18.22.0" },
};

function routes(wave: WaveModeResponse) {
  const parked: PausedRunsResponse = { runs: [], unreadable: [] };
  return {
    "GET /status": ok(cannedStatus()),
    "GET /loomwright/overview": ok({ workspaces: [workspace] }),
    "GET /loomwright/workspaces/:id": ok(workspace),
    "GET /loomwright/workspaces/:id/wave-mode": ok(wave),
    "GET /automate/paused-runs": ok(parked),
  };
}

async function open(wave: WaveModeResponse): Promise<Page> {
  fixture = await startFixtureKernel({ routes: routes(wave) as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1600 });
  await page.evaluate(() => {
    window.location.hash = "#/loomwright/1/run-settings";
  });
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo, target: string): Promise<void> {
  const dir = process.env.WAVE_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `wave-mode-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.getByTestId(target).screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("Merging and lanes: the wave PR switch shows Loomwright's default and the cost of off, and saves nothing unasked", async ({}, testInfo) => {
  const page = await open(AVAILABLE);
  const form = page.getByTestId("loomwright-settings-wave");
  await expect(form).toHaveAttribute("data-value", "on");
  await expect(form.getByTestId("loomwright-settings-wave-now")).toContainText("Loomwright's default.");
  await expect(form.getByTestId("loomwright-settings-wave-save")).toBeDisabled();
  await expect(form.getByTestId("loomwright-settings-wave-save")).toBeHidden();
  await form.getByTestId("loomwright-settings-wave-value").selectOption("off");
  await expect(form.getByTestId("loomwright-settings-wave-value")).toHaveValue("off");
  await expect(form.getByTestId("loomwright-settings-wave-unsaved")).toBeVisible();
  // The cost of off is in view before Save: the status says what the pick does.
  await expect(form.getByTestId("loomwright-settings-wave-now")).toContainText("Each lane gets its own PR; no wave PR; more CI and review runs.");
  expect(fixture?.requests.some((r) => r.method === "PUT")).toBe(false);
  await screenshots(page, "available", testInfo, "loomwright-settings-wave");
});

test("Merging and lanes on 18.22.0: no wave PR switch, and why", async ({}, testInfo) => {
  const page = await open(ABSENT);
  await expect(page.getByTestId("loomwright-settings-wave-why")).toContainText("This Loomwright (18.22.0) has no wave PR setting");
  await expect(page.getByTestId("loomwright-settings-wave-value")).toHaveCount(0);
  await screenshots(page, "absent", testInfo, "loomwright-settings-wave-absent");
});
