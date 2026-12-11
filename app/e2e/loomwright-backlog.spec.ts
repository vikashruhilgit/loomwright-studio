// 2026-12-11: the Loomwright page's Backlog tab in the built app against the fixture kernel: one row per requirement
// item with its state, run, PR and lane, the state filter, and (for a Loomwright version Studio has not checked) the
// plain "hasn't checked" line. It writes each state's light and dark screenshot: to the test's output dir, or to
// `BACKLOG_SHOTS=<dir>`. Run `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from `BacklogTab.tsx`.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { LoomwrightReportState, LoomwrightWorkspaceResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/loomwright";
const AT = "2026-12-11T07:00:00.000Z";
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

const backlogReport: LoomwrightReportState = {
  report: "backlog",
  source: "pinned",
  plugin_version: "18.11.4",
  status: "ok",
  reason: null,
  started_at: AT,
  finished_at: AT,
  age_seconds: 60,
  has_result: true,
  stale: false,
  running: false,
  host_mode_unsafe: false,
  declared: true,
  scope: null,
};

const item = (name: string, state: string, over: Record<string, unknown> = {}) => ({ item: name, path: `.supervisor/requirements/${name}.md`, state, evidence: "## Status: pending", run: null, lane: null, pr: null, pr_state: null, ...over });

const BOARD = {
  schema_version: 1,
  item_count: 7,
  state_filter: null,
  totals: { in_flight: 2, conflict: 1, open: 1, parked: 1, done: 2, abandoned: 0, follow_up: 0, unknown: 0 },
  items: [
    item("wave2/lane-host-state-stable", "in_flight", { run: ".supervisor/automate/20261211-061200.md", lane: "L1", pr: 1162, pr_state: "OPEN", evidence: "lane L1 building" }),
    item("wave2/scope-question-contract", "in_flight", { run: ".supervisor/automate/20261211-061200.md", lane: "L2", evidence: "lane L2 planning" }),
    item("wave2/_BACKLOG", "open", { evidence: "the run's own plan doc" }),
    item("cockpit/declare-reports-in-capabilities", "open"),
    item("cockpit/janitor-plugin-cache-rows", "parked", { run: ".supervisor/automate/20261210-210000.md", evidence: "parked: waits for the owner's ruling" }),
    item("wave1/worker-push-before-stop", "conflict", { run: ".supervisor/automate/20261209-090000.md", pr: 1142, pr_state: "MERGED", evidence: "run file checks it off; its own stamp reads pending" }),
    item("wave1/push-retry-gate-marker", "done", { run: ".supervisor/automate/20261209-090000.md", pr: 1131, pr_state: "MERGED", evidence: "## Status: done" }),
    item("wave1/lane-children-gate-union", "done", { run: ".supervisor/automate/20261209-090000.md", pr: 1133, pr_state: "MERGED", evidence: "## Status: done" }),
  ],
  stale_runs: [],
};

function workspace(over: Partial<LoomwrightWorkspaceResponse> = {}): LoomwrightWorkspaceResponse {
  return {
    workspace_id: 1,
    path: CHECKOUT,
    repo: "vikashruhilgit/loomwright",
    state: "ready",
    loomwright: { plugin_version: "18.11.4" },
    reports: [backlogReport],
    signals: [],
    schedule: null,
    readiness: { running: false, result: null },
    catch_up: { plugin_version: "18.11.4", from_version: null, pending: [], withheld: [], effects: "pinned" },
    running: { loomwright: { state: "live", run_ids: ["20261211-061200"] }, sessions: [] },
    actions: [],
    bodies: { backlog: BOARD },
    stale_bodies: {},
    ...over,
  };
}

async function open(data: LoomwrightWorkspaceResponse): Promise<Page> {
  fixture = await startFixtureKernel({
    routes: {
      "GET /status": ok(cannedStatus()),
      "GET /loomwright/overview": ok({ workspaces: [data] }),
      "GET /loomwright/workspaces/:id": ok(data),
    } as never,
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, "#/loomwright/1/backlog");
  return page;
}

function ok(body: unknown) {
  return { status: 200, body };
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.BACKLOG_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const panel = page.getByTestId("loomwright-panel-backlog");
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `backlog-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await panel.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("one row per item with its state, run, PR and lane; done hidden until the filter shows it; no _BACKLOG row", async ({}, testInfo) => {
  const page = await open(workspace());
  const rows = page.getByTestId("loomwright-backlog-item");
  await expect(rows).toHaveCount(5);
  await expect(page.getByText("wave2/_BACKLOG")).toHaveCount(0);
  const first = rows.first();
  await expect(first).toHaveAttribute("data-state", "in_flight");
  await expect(first.getByTestId("loomwright-backlog-run")).toHaveText("20261211-061200");
  await expect(first.getByTestId("loomwright-backlog-pr")).toHaveText("#1162 open");
  await expect(first.getByTestId("loomwright-backlog-lane")).toHaveText("L1");
  await screenshots(page, "rows", testInfo);
  await page.getByTestId("loomwright-backlog-filter").selectOption("done");
  await expect(rows).toHaveCount(2);
  await screenshots(page, "done", testInfo);
});

test("an unchecked Loomwright version says so plainly", async ({}, testInfo) => {
  const page = await open(
    workspace({
      loomwright: { plugin_version: "18.16.0" },
      reports: [],
      bodies: {},
      catch_up: { plugin_version: "18.16.0", from_version: null, pending: [], withheld: [], effects: "unread" },
    }),
  );
  await expect(page.getByTestId("loomwright-backlog-absent")).toHaveText("Studio hasn't checked Loomwright 18.16.0 yet, so it doesn't read its backlog report.");
  await screenshots(page, "unchecked", testInfo);
});
