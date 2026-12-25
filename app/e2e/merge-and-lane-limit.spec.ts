// D119 in the built app against the fixture kernel. Merging and lanes' "Merging" is the project's one merge setting
// (Loomwright's automation-profile `merge` key): the owner's words, Loomwright's default said as such, and a save is
// exactly the owner's PUT. The overview's "Lanes at once, all runs" is the machine-wide lane limit beside "Runs at once":
// unset is no limit, and a lane the kernel holds for a slot shows with its run and Loomwright's recorded reason.
// The parallel-lane side of `merge` is the sibling Loomwright change (not yet released); the fixture serves the shape.
// It writes light and dark screenshots to the test's output dir, or to `D119_SHOTS=<dir>`. Run `npm run build` first.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { LaneLimitResponse, LoomwrightWorkspaceResponse, MergeModeResponse, PausedRunsResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/studio-sandbox";
const REPO = "vikashruhilgit/studio-sandbox";
const THEMES = ["light", "dark"] as const;
const REASON = "lane slots full: 2 of 2 lanes at once across all runs (Studio)";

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
  loomwright: { plugin_version: "18.24.2" },
  reports: [],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: { plugin_version: "18.24.2", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "idle", run_ids: [] }, sessions: [] },
  actions: [],
  bodies: {},
  stale_bodies: {},
};

const ok = (body: unknown) => ({ status: 200, body });

interface State {
  merge: "auto" | "ask" | "never";
  mergeSource: "profile" | "default";
  lanes: number | null;
  readonly puts: [string, unknown][];
}

const mergeOf = (s: State): MergeModeResponse => ({ workspace_id: 1, merge: { state: "available", value: s.merge, source: s.mergeSource, repo: REPO, advisory: null, plugin_version: "18.24.2" } });
const lanesOf = (s: State): LaneLimitResponse => ({
  limit: s.lanes === null ? { state: "unset", lanes_at_once: null } : { state: "set", lanes_at_once: s.lanes },
  max: 32,
  seen: { at: "2026-12-17T08:01:00.000Z", in_flight: 2, held: s.lanes === null ? [] : [{ lane_run: 9, parent_run_id: "automate-20261217-0800", checkout: CHECKOUT, lane: "L3", since: "2026-12-17T08:00:30Z", reason: REASON }], unread: [] },
});

function routes(s: State) {
  const parked: PausedRunsResponse = { runs: [], unreadable: [] };
  return {
    "GET /status": ok(cannedStatus()),
    "GET /loomwright/overview": ok({ workspaces: [workspace] }),
    "GET /loomwright/workspaces/:id": ok(workspace),
    "GET /automate/paused-runs": ok(parked),
    "GET /loomwright/workspaces/:id/merge-mode": () => ok(mergeOf(s)),
    "PUT /loomwright/workspaces/:id/merge-mode": (req: FixtureRequest) => {
      s.puts.push([req.path, req.body]);
      s.merge = (req.body as { value: State["merge"] }).value;
      s.mergeSource = "profile";
      return ok({ ok: true, merge: mergeOf(s).merge });
    },
    "GET /automate/lane-limit": () => ok(lanesOf(s)),
    "PUT /automate/lane-limit": (req: FixtureRequest) => {
      s.puts.push([req.path, req.body]);
      s.lanes = (req.body as { lanes_at_once: number | null }).lanes_at_once;
      return ok(lanesOf(s));
    },
  };
}

async function open(s: State, hash: string): Promise<Page> {
  fixture = await startFixtureKernel({ routes: routes(s) as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1600 });
  await page.evaluate((value) => {
    window.location.hash = value;
  }, hash);
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo, target: string): Promise<void> {
  const dir = process.env.D119_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `d119-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.getByTestId(target).screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("Merging and lanes: who merges a PR is three choices in full view; a pick says what it means, and Save sends exactly the owner's PUT", async ({}, testInfo) => {
  const s: State = { merge: "ask", mergeSource: "default", lanes: null, puts: [] };
  const page = await open(s, "#/loomwright/1/run-settings");
  const form = page.getByTestId("loomwright-settings-merge");
  await expect(form).toHaveAttribute("data-value", "ask");
  const group = form.getByRole("radiogroup", { name: "Who merges a PR" });
  await expect(group.getByRole("radio")).toHaveCount(3);
  await expect(group.getByRole("radio", { name: "Loomwright gets each PR ready and I merge it" })).toBeChecked();
  await expect(form.getByTestId("loomwright-settings-merge-waits")).toContainText("Every PR. Loomwright stops when it is ready and tells you.");
  await expect(form.getByTestId("loomwright-settings-merge-save")).toHaveCount(0);
  await group.getByRole("radio", { name: "Loomwright merges when everything is green" }).check();
  // What it will merge, and what still waits, is in view before Save.
  await expect(form.getByTestId("loomwright-settings-merge-itself")).toContainText("Only when Loomwright's whole merge check passes.");
  await expect(form.getByTestId("loomwright-settings-merge-waits")).toContainText("Any PR where one check fails or can't be read");
  await expect(form.getByTestId("loomwright-settings-merge-unsaved")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Merging and lanes Unsaved" })).toBeVisible();
  expect(s.puts).toEqual([]);
  await screenshots(page, "merge-unsaved", testInfo, "loomwright-settings-merge");
  await form.getByTestId("loomwright-settings-merge-save").click();
  await expect(form).toHaveAttribute("data-value", "auto");
  await expect(form.getByTestId("loomwright-settings-merge-saved")).toContainText("Saved. An ordinary run follows it from its next item");
  expect(s.puts).toEqual([["/loomwright/workspaces/1/merge-mode", { value: "auto" }]]);
});

test("Overview: Lanes at once sits beside Runs at once; unset is no limit; a save shows the held lane and Loomwright's reason", async ({}, testInfo) => {
  const s: State = { merge: "ask", mergeSource: "default", lanes: null, puts: [] };
  const page = await open(s, "#/loomwright");
  const control = page.getByTestId("loomwright-lane-limit");
  await expect(control.getByTestId("loomwright-lane-limit-now")).toHaveText("No limit. 2 lanes are running now.");
  await expect(page.getByTestId("loomwright-run-limit").locator("xpath=following-sibling::*[1]")).toHaveAttribute("data-testid", "loomwright-lane-limit");
  await expect(control.getByTestId("loomwright-lane-limit-held-lane")).toHaveCount(0);
  await control.getByLabel("Lanes at once").fill("2");
  expect(s.puts).toEqual([]);
  await control.getByTestId("loomwright-lane-limit-save").click();
  await expect(control).toHaveAttribute("data-state", "set");
  await expect(control.getByLabel("Lanes at once")).toHaveValue("2");
  await expect(control.getByTestId("loomwright-lane-limit-now")).toHaveText("2 lanes are running now.");
  expect(s.puts).toEqual([["/automate/lane-limit", { lanes_at_once: 2 }]]);
  await expect(control.getByTestId("loomwright-lane-limit-held-lane")).toHaveText([`L3 of automate-20261217-0800 waits for a lane slot: ${REASON} (since 2026-12-17T08:00:30Z). It starts when a lane finishes.`]);
  await screenshots(page, "lane-limit-held", testInfo, "loomwright-lane-limit");
});
