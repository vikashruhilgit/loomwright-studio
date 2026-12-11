// 2026-12-11 (owner): the Queue tab's live or parked run card keeps the run's state and Resume in its head, then lists
// the run's own items as Done, In progress, Next and Parked with lane and PR. In the built app against the fixture
// kernel, one load per state: running (wave progress, lanes by state, the coordinator session, the item groups),
// stranded (Resume and the reply box in the card, no separate card below), and done (no card; Start is on Automate
// runs). It writes each state's light and dark screenshot of the runs section: to the test's output dir, or to
// `QUEUE_ROWS_SHOTS=<dir>`. Run `npm run build` first. The values are run automate-2026-12-09-005520's own, shortened.
//
// The e2e project has no `jsx`, so the test ids below are repeated from `PlanRunStatus.tsx` and `QueueRuns.tsx`.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { LaneRunView, LoomwrightAutomateRun, LoomwrightAutomateRunsResponse, LoomwrightBacklogPlan, LoomwrightCatalogueEntry, LoomwrightWorkspaceResponse, PausedRunView, RunQueueResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/studio-work/loomwright";
const RUN = "automate-2026-12-09-005520";
const PLAN = ".supervisor/requirements/_BACKLOG-2026-12-05-153000-all-open-items.md";
const AT = "2026-12-11T07:00:00.000Z";
const THEMES = ["light", "dark"] as const;
const WAVES = { current: 2, built: [{ wave: 1, round: 2, pr: 1148, merged: true }], closed_out: 3 };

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

const automateEntry: LoomwrightCatalogueEntry = {
  name: "automate",
  kind: "command",
  description: "Drive a backlog to reviewed PRs.",
  effect: "outward",
  exclusive: true,
  needs_input: [],
  secret_input: false,
  refuses: null,
  report: null,
  source: "pinned",
  mode: "auto",
  forced_manual: null,
  handled_by: null,
  changes: "It may push branches and open or update pull requests.",
  last_run: null,
  unavailable: null,
};

const workspace: LoomwrightWorkspaceResponse = {
  workspace_id: 1,
  path: CHECKOUT,
  repo: "vikashruhilgit/loomwright",
  state: "ready",
  loomwright: { plugin_version: "18.16.0" },
  reports: [],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: { plugin_version: "18.16.0", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] },
  actions: [automateEntry],
  bodies: {},
  stale_bodies: {},
};

const items = Array.from({ length: 43 }, (_, i) => ({ path: `.supervisor/requirements/item-${String(i).padStart(2, "0")}.md`, checked: i === 0 }));
const plan = (status: string): LoomwrightBacklogPlan => ({ kind: "plan", path: PLAN, origin: "checkout", title: "All open backlog items", status: null, index: false, items, runs: [{ run_id: RUN, status, origin: "checkout", parallel: 3, waves: WAVES }] });

const lanes: LaneRunView = {
  lane_run: 7,
  parent_run_id: RUN,
  coordinator_session: 429,
  agent: "lw-manager",
  settled: false,
  coordinator_tokens: 0,
  lane_tokens: 0,
  lanes: [
    { lane: "L4", item: "item-04.md", state: "running", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false },
    { lane: "L5", item: "item-05.md", state: "awaiting_merge", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false },
    { lane: "L6", item: "item-06.md", state: "running", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false },
  ],
  questions: [],
  read_error: null,
  not_cli_login: [],
  last_stop: null,
};

const stranded: PausedRunView = {
  agent: "lw-manager",
  checkout: CHECKOUT,
  repo: "vikashruhilgit/loomwright",
  run_id: RUN,
  title: "all open backlog items (parallel 3)",
  pause_reason: null,
  item: null,
  pr: null,
  stranded: true,
  lanes: [],
  lane_counts: { total: 6, running: 0, waiting: 0, done: 3, abandoned: 0, stopped: 3 },
  lane_runs: [
    { lane: "L4", run_id: null, item: "item-04.md", state: "stopped", pr: null },
    { lane: "L5", run_id: null, item: "item-05.md", state: "awaiting_merge", pr: "https://github.com/vikashruhilgit/loomwright/pull/1150" },
    { lane: "L6", run_id: null, item: "item-06.md", state: "stopped", pr: null },
  ],
  workspace_id: 1,
  blocked: null,
  resume_at: null,
  last_session: { id: 456, status: "completed", message: "The lane helpers were refused, so I could not read the lanes. Stopping here; the run needs you." },
  reply_blocked: null,
};

interface Scene {
  readonly plan: LoomwrightBacklogPlan;
  readonly parked: readonly PausedRunView[];
  readonly running: { readonly session_id: number; readonly agent: string } | null;
  readonly lanes: readonly LaneRunView[];
}

const ok = (body: unknown) => ({ status: 200, body });

/** The run file as the kernel reads it: item 0 done (its PR merged), lanes on items 4 to 6, item 7 skipped, the rest next. */
const runOf = (status: string): LoomwrightAutomateRun => ({
  kind: "run",
  origin: "checkout",
  run_id: RUN,
  title: "all open backlog items (parallel 3)",
  status,
  pause_reason: null,
  source: { kind: "backlog", value: PLAN },
  parallel: 3,
  items: items.slice(0, 9).map((i, n) => ({
    path: i.path,
    check: n === 0 ? ("done" as const) : n === 7 ? ("skipped" as const) : ("open" as const),
    reason: n === 7 ? "needs the owner's ruling on the cache format" : null,
    current: false,
    current_status: null,
    branch: null,
    prs: n === 0 ? [{ url: "https://github.com/vikashruhilgit/loomwright/pull/1131", number: 1131, kind: "item" as const }] : n === 5 ? [{ url: "https://github.com/vikashruhilgit/loomwright/pull/1150", number: 1150, kind: "item" as const }] : [],
    brief: null,
  })),
  checked: 1,
  first_at: AT,
  last_at: AT,
  waves: WAVES,
});

function routes(scene: Scene) {
  const run = runOf(scene.plan.runs[0]?.status ?? "done");
  const page: LoomwrightAutomateRunsResponse = { workspace_id: 1, total: 1, offset: 0, limit: 50, runs: [run], meta: null, plans: [scene.plan] };
  const queue: RunQueueResponse = {
    limit: { state: "unset", runs_at_once: null, effective: 1 },
    running: scene.running === null ? [] : [{ ...scene.running, checkout: CHECKOUT }],
    queued: [],
    checkouts: [{ checkout: CHECKOUT, running: scene.running, queued: [], busy: null, blocked_by: [] }],
  };
  return {
    "GET /status": ok(cannedStatus()),
    "GET /agents": ok({ agents: [{ id: "lw-manager", display_name: "LW Manager", avatar: { shape: "octopus", hue: "crew-teal" }, status: "active" }] }),
    "GET /loomwright/overview": ok({ workspaces: [workspace] }),
    "GET /loomwright/workspaces/:id": ok(workspace),
    "GET /loomwright/workspaces/:id/automate-runs": ok(page),
    "GET /loomwright/workspaces/:id/manager": ok({ workspace_id: 1, manager: "lw-manager", set_at: AT, status: { state: "assigned", manager: "lw-manager", set_at: AT } }),
    "GET /loomwright/workspaces/:id/manager/answers": ok({ workspace_id: 1, answers: [], suggestions: [] }),
    "GET /loomwright/workspaces/:id/lanes": ok({ workspace_id: 1, runs: scene.lanes }),
    "GET /automate/run-queue": ok(queue),
    "GET /automate/paused-runs": ok({ runs: scene.parked, unreadable: [] }),
  };
}

async function open(scene: Scene): Promise<Page> {
  fixture = await startFixtureKernel({ routes: routes(scene) as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1400 });
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, "#/loomwright/1/queue");
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.QUEUE_ROWS_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const section = page.getByTestId("loomwright-queue-runs");
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `queue-run-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await section.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

const row = (page: Page) => page.locator(`[data-testid="loomwright-queue-runs"] [data-testid="loomwright-queue-run-card"][data-run="${RUN}"]`);

test("running: the wave, the lanes by state and the coordinator session, then the run's items by group with lane and PR", async ({}, testInfo) => {
  const page = await open({ plan: plan("running"), parked: [], running: { session_id: 457, agent: "lw-manager" }, lanes: [lanes] });
  const r = row(page);
  await expect(r.getByTestId("loomwright-plan-run")).toHaveAttribute("data-state", "running");
  await expect(r.getByTestId("loomwright-plan-start-button")).toHaveCount(0);
  await expect(r.getByTestId("loomwright-plan-run-progress")).toHaveText("Wave 1 done (PR #1148 merged, 3 lanes closed out) · wave 2 under way");
  await expect(r.getByTestId("loomwright-plan-run-lanes")).toContainText("Lanes: 2 running, 1 awaiting merge.");
  await expect(r.getByTestId("loomwright-plan-run-session")).toHaveText("session 457 in Sessions");
  await expect(r.getByTestId("loomwright-queue-group")).toHaveCount(4);
  await expect(r.locator('[data-testid="loomwright-queue-group"][data-group="in_progress"] [data-testid="loomwright-queue-item"]')).toHaveCount(3);
  await expect(r.locator('[data-testid="loomwright-queue-group"][data-group="parked"]')).toContainText("needs the owner's ruling");
  await screenshots(page, "running", testInfo);
});

test("stranded: Resume and the reply box in the row, and no separate card below", async ({}, testInfo) => {
  const page = await open({ plan: plan("running"), parked: [stranded], running: null, lanes: [] });
  const r = row(page);
  await expect(r.getByTestId("loomwright-plan-run")).toHaveAttribute("data-state", "stranded");
  await expect(r.getByTestId("loomwright-plan-run-resume")).toBeEnabled();
  await expect(r.getByTestId("parked-run-reply")).toBeVisible();
  await expect(r.getByTestId("loomwright-plan-run-progress")).toHaveText("Wave 1 done (PR #1148 merged, 3 lanes closed out) · wave 2 under way");
  await expect(page.getByTestId("loomwright-queue-parked")).toHaveCount(0);
  await screenshots(page, "stranded", testInfo);
});

test("done: no card; the Queue points to Automate runs, where Start is", async ({}, testInfo) => {
  const page = await open({ plan: { ...plan("done"), items: items.map((i, n) => ({ ...i, checked: n < 3 })) }, parked: [], running: null, lanes: [] });
  await expect(page.getByTestId("loomwright-queue-runs-none")).toHaveText("No run is live or parked in this project. Start one on Automate runs");
  await expect(row(page)).toHaveCount(0);
  await screenshots(page, "done", testInfo);
});
