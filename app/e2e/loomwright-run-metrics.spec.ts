// D121: a run's speed figures where the run opens on the Runs tab, in the built app against the fixture kernel: each
// figure with its source and window, a figure the records can't carry as "Not enough data" with the kernel's reason,
// and a per-PR run's wave figure as "Doesn't apply". The figures are the live run's (automate-2026-12-09-005520, read
// from a copy on 2026-12-17). It writes a light and a dark screenshot of each to the test's output dir, or to
// `RUN_METRICS_SHOTS=<dir>`. Run `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from `RunMetrics.tsx`.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { LoomwrightAutomateRunsResponse, LoomwrightRunDetailResponse, LoomwrightRunMetric, LoomwrightRunMetricsResponse, LoomwrightWorkspaceResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/loomwright";
const RUN = "automate-2026-12-09-005520";
const AT = "2026-12-17T02:41:00.000Z";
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
  repo: "vikashruhilgit/loomwright",
  state: "ready",
  loomwright: { plugin_version: "18.24.2" },
  reports: [],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: { plugin_version: "18.24.2", from_version: null, pending: [], withheld: [], effects: "pinned" },
  running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] },
  actions: [],
  bodies: {},
  stale_bodies: {},
} as never;

const run = (parallel: number) =>
  ({
    kind: "run",
    origin: "checkout",
    run_id: RUN,
    title: `all open backlog items (parallel ${parallel})`,
    status: "running",
    pause_reason: null,
    source: { kind: "backlog", value: ".supervisor/requirements/_BACKLOG-all-open-items.md" },
    parallel,
    items: [],
    checked: 19,
    first_at: null,
    last_at: null,
    waves: null,
    lane_runs: [],
  }) as never;

const source = (what: string) => what;
const ok = (key: LoomwrightRunMetric["key"], value: number, text: string, from: string, to: string, notes: string[] = []): LoomwrightRunMetric => ({ key, state: "ok", value, text, notes, source: source(key.replace(/_/g, " ")), window: { from, to } });

/** The live run's figures (wave mode, parallel 3), with idle slots as not enough data to show the refusal. */
const WAVE: LoomwrightRunMetricsResponse = {
  workspace_id: 1,
  run_id: RUN,
  shape: "wave",
  parallel: 3,
  computed_at: AT,
  metrics: [
    ok("items_per_day", 2.29, "2.3 items a day (19 of 42 done in 8.3 days)", "2026-12-08T19:26:01Z", AT, ["Counted to now: a paused run's days count too."]),
    ok("hours_per_item", 26.8, "26.8 h per item, start to done (median of 19 items)", "2026-12-08T19:28:54Z", "2026-12-16T19:04:23Z", ["Fastest 7.4 h, slowest 41.3 h."]),
    ok("first_pass_waves", 0, "0 of 2 waves built on the first try", "2026-12-15T07:48:33Z", "2026-12-16T18:41:29Z", [
      "12 wave-build starts: 2 opened a PR, 6 failed (4 local CI, 2 merge conflict), 2 refused before building, 2 duplicate starts behind another build's lock (not counted).",
    ]),
    ok("first_pass_lanes", 0.32, "6 of 19 lane PRs ready after one review pass with no fixes", "2026-12-08T19:28:54Z", "2026-12-16T19:05:11Z"),
    ok("owner_minutes_per_item", 166, "166 owner minutes per done item (19 done)", "2026-12-08T19:31:00Z", AT, ["45 questions the owner answered waited 52.5 h in all."]),
    ok("tokens_per_item", 7_757_640, "7.8M tokens per done item", "2026-12-08T19:30:45Z", "2026-12-17T02:18:52Z"),
    { key: "idle_slot_hours", state: "not_enough_data", reason: "Studio has not recorded this run's lane states (it records them on each change since D101, 2026-12-16)", source: "lane states", window: null },
  ],
};

/** The same run in per-PR mode: no wave PR, so no wave figure. */
const PER_PR: LoomwrightRunMetricsResponse = {
  ...WAVE,
  shape: "per_pr",
  metrics: WAVE.metrics.map((m) => (m.key === "first_pass_waves" ? { key: m.key, state: "not_applicable", reason: "a per-PR run builds no wave: each lane PR merges on its own", source: m.source, window: null } : m)),
};

function routes(metrics: LoomwrightRunMetricsResponse, parallel: number) {
  const ok = (body: unknown) => ({ status: 200, body });
  const runs: LoomwrightAutomateRunsResponse = { workspace_id: 1, total: 1, offset: 0, limit: 50, meta: null, plans: [], runs: [run(parallel)] } as never;
  const detail: LoomwrightRunDetailResponse = { workspace_id: 1, run: run(parallel), meta: null, config: [`parallel: ${parallel}`], current: [], progress: [], progress_cut: 0 };
  return {
    "GET /status": ok(cannedStatus()),
    "GET /loomwright/overview": ok({ workspaces: [workspace] }),
    "GET /loomwright/workspaces/:id": ok(workspace),
    "GET /loomwright/workspaces/:id/automate-runs": ok(runs),
    "GET /loomwright/workspaces/:id/automate-runs/:run_id": ok(detail),
    "GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics": ok(metrics),
    "GET /loomwright/workspaces/:id/manager/answers": ok({ workspace_id: 1, answers: [], suggestions: [] }),
  };
}

async function open(metrics: LoomwrightRunMetricsResponse, parallel = 3): Promise<Page> {
  fixture = await startFixtureKernel({ routes: routes(metrics, parallel) as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1400 });
  await page.evaluate((hash) => {
    window.location.hash = hash;
    // The old link: it must keep opening the run (D188).
  }, `#/loomwright/1/automate-runs?run=${RUN}`);
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.RUN_METRICS_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const panel = page.getByTestId("loomwright-run-metrics");
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `run-metrics-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await panel.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("a wave run's page shows each figure with its source and window, and says when the data can't carry one", async ({}, testInfo) => {
  const page = await open(WAVE);
  const rows = page.getByTestId("loomwright-run-metric");
  await expect(rows).toHaveCount(7);
  const row = (key: string) => page.locator(`[data-testid="loomwright-run-metric"][data-key="${key}"]`);
  await expect(row("items_per_day")).toHaveAttribute("data-state", "ok");
  await expect(row("items_per_day")).toContainText("Items per day");
  await expect(row("items_per_day").getByTestId("loomwright-run-metric-figure")).toHaveText("2.3 items a day (19 of 42 done in 8.3 days)");
  await expect(row("items_per_day").getByTestId("loomwright-run-metric-source")).toContainText("From items per day, ");
  await expect(row("items_per_day").getByTestId("loomwright-run-metric-source")).toContainText(" to ");
  await expect(row("first_pass_waves").getByTestId("loomwright-run-metric-figure")).toHaveText("0 of 2 waves built on the first try");
  await expect(row("first_pass_waves")).toContainText("12 wave-build starts: 2 opened a PR, 6 failed");
  await expect(row("owner_minutes_per_item").getByTestId("loomwright-run-metric-figure")).toHaveText("166 owner minutes per done item (19 done)");
  await expect(row("idle_slot_hours")).toHaveAttribute("data-state", "not_enough_data");
  await expect(row("idle_slot_hours").getByTestId("loomwright-run-metric-figure")).toHaveText(
    "Not enough data: Studio has not recorded this run's lane states (it records them on each change since D101, 2026-12-16).",
  );
  // No window for a figure with none.
  await expect(row("idle_slot_hours").getByTestId("loomwright-run-metric-source")).toHaveText("From lane states.");
  await screenshots(page, "wave", testInfo);
});

test("a per-PR run's page says the wave figure doesn't apply", async ({}, testInfo) => {
  const page = await open(PER_PR);
  const waves = page.locator('[data-testid="loomwright-run-metric"][data-key="first_pass_waves"]');
  await expect(waves).toHaveAttribute("data-state", "not_applicable");
  await expect(waves.getByTestId("loomwright-run-metric-figure")).toHaveText("Doesn't apply: a per-PR run builds no wave: each lane PR merges on its own.");
  await expect(page.locator('[data-testid="loomwright-run-metric"][data-key="first_pass_lanes"]').getByTestId("loomwright-run-metric-figure")).toHaveText(
    "6 of 19 lane PRs ready after one review pass with no fixes",
  );
  await screenshots(page, "per-pr", testInfo);
});
