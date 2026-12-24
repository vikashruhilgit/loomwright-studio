// D186 (2026-12-24, owner), live in workspace 3: every item left in a plan was in the running run, one of its items was
// already done there, and the saved backlog board, a day old, still read all of them open. The row said "1 still to do"
// with an active Start. In the built app against the fixture kernel: that plan now waits with those
// that have nothing to start (D188): no Start, a link to the run, and the page says how old the board is. A second plan has work left: its Start waits on an
// approval card, the owner leaves the page to approve it, and the row shows the answer when they are back.
// It writes the Ready to start section's light and dark screenshots to the test's output dir, or to `PLAN_DONE_SHOTS=<dir>`.
// `PLAN_DONE_LIVE=<json>` ({plans, board}) shows copies of real data in place of the fixture's. Run `npm run build` first.
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { LoomwrightActionRun, LoomwrightAutomateRunsResponse, LoomwrightBacklogPlan, LoomwrightCatalogueEntry, LoomwrightReportState, LoomwrightWorkspaceResponse, RunQueueResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/studio-work/loomwright";
const RUN = "automate-2026-12-17-202218";
const REQ = ".supervisor/requirements";
const DIR = `${REQ}/archive-gaps-2026-12-21`;
const PLAN = `${DIR}/_BACKLOG-2026-12-21-231606-archive-gaps-market-p1s.md`;
const OTHER = `${REQ}/_BACKLOG-2026-12-20-090000-docs.md`;
const ITEMS = [`${DIR}/2026-12-21-231601-risk-classifier.md`, `${DIR}/2026-12-21-231602-pin-actions.md`, `${DIR}/2026-12-21-231603-unread-diff.md`];
const DOCS = `${REQ}/2026-12-20-090001-docs.md`;
const AT = "2026-12-23T04:34:23.044Z";
const ALREADY = `Its one open item is already in the running run ${RUN}; nothing new was started.`;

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

const automate: LoomwrightCatalogueEntry = {
  name: "automate", kind: "command", description: "Drive a backlog to reviewed PRs.", effect: "outward", exclusive: true, needs_input: [], secret_input: false, refuses: null, report: null,
  source: "pinned", mode: "ask", forced_manual: null, handled_by: null, changes: "It may push branches and open or update pull requests.", last_run: null, unavailable: null,
};
const backlogReport: LoomwrightReportState = {
  report: "backlog", source: "pinned", plugin_version: "19.1.0", status: "ok", reason: null, started_at: AT, finished_at: AT, age_seconds: 104_000, has_result: true, stale: false, running: false,
  host_mode_unsafe: false, declared: true, retry: null, scope: null,
};
const boardOf = (paths: readonly string[]): unknown => ({
  schema_version: 1,
  item_count: paths.length,
  totals: { open: paths.length },
  items: paths.map((p) => ({ item: p.slice(`${REQ}/`.length, -3), path: p, state: "open", evidence: "## Status: pending", run: null, lane: null, pr: null, pr_state: null })),
  stale_runs: [],
});
const planOf = (path: string, title: string, items: LoomwrightBacklogPlan["items"], shared: number): LoomwrightBacklogPlan => ({
  kind: "plan", path, origin: "checkout", title, status: "pending", index: false, items,
  runs: [{ run_id: RUN, status: "running", origin: "checkout", parallel: 5, waves: null, own: false, shared_items: shared }],
});
const plans: readonly LoomwrightBacklogPlan[] = [
  planOf(PLAN, "Archive gaps: the market P1s", [
    { path: ITEMS[0] as string, checked: false, run_check: "done", status: "done", queued_in: null },
    { path: ITEMS[1] as string, checked: false, run_check: "open", status: "open", queued_in: RUN },
    { path: ITEMS[2] as string, checked: false, run_check: "open", status: "open", queued_in: RUN },
  ], 3),
  planOf(OTHER, "Docs", [{ path: DOCS, checked: false, run_check: null, status: "open", queued_in: null }], 0),
];

const ok = (body: unknown) => ({ status: 200, body });

async function open(data: { readonly plans: readonly LoomwrightBacklogPlan[]; readonly board: unknown }, start: { run: LoomwrightActionRun }): Promise<Page> {
  const workspace: LoomwrightWorkspaceResponse = {
    workspace_id: 1, path: CHECKOUT, repo: "vikashruhilgit/loomwright", state: "ready", loomwright: { plugin_version: "19.1.0" }, reports: [backlogReport], signals: [], schedule: null,
    readiness: { running: false, result: null }, catch_up: { plugin_version: "19.1.0", from_version: null, pending: [], withheld: [], effects: "unread" },
    running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] }, actions: [automate], bodies: { backlog: data.board }, stale_bodies: {},
  };
  const page: LoomwrightAutomateRunsResponse = { workspace_id: 1, total: 0, offset: 0, limit: 50, runs: [], meta: null, plans: data.plans };
  const queue: RunQueueResponse = { limit: { state: "unset", runs_at_once: null, effective: 1 }, running: [], queued: [], checkouts: [{ checkout: CHECKOUT, running: null, queued: [], busy: null, blocked_by: [] }] };
  const routes = {
    "GET /status": ok(cannedStatus()),
    "GET /agents": ok({ agents: [{ id: "lw-manager", display_name: "LW Manager", avatar: { shape: "octopus", hue: "crew-teal" }, status: "active" }] }),
    "GET /loomwright/overview": ok({ workspaces: [workspace] }),
    "GET /loomwright/workspaces/:id": ok(workspace),
    "GET /loomwright/workspaces/:id/automate-runs": ok(page),
    "GET /loomwright/workspaces/:id/manager": ok({ workspace_id: 1, manager: "lw-manager", set_at: AT, status: { state: "assigned", manager: "lw-manager", set_at: AT } }),
    "GET /loomwright/workspaces/:id/manager/answers": ok({ workspace_id: 1, answers: [], suggestions: [] }),
    "GET /loomwright/workspaces/:id/lanes": ok({ workspace_id: 1, runs: [] }),
    "GET /automate/run-queue": ok(queue),
    "GET /automate/paused-runs": ok({ runs: [], unreadable: [] }),
    "POST /loomwright/workspaces/:id/actions/:action/start": () => ok({ mode: "ask", run: start.run, step: null, deduped: false }),
    "GET /loomwright/action-runs/:id": () => ok({ run: start.run }),
  };
  fixture = await startFixtureKernel({ routes: routes as never });
  app = await launchApp(fixture.env);
  const window = await app.firstWindow();
  window.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(window.getByTestId("sidebar")).toBeVisible();
  await window.setViewportSize({ width: 1280, height: 1400 });
  await go(window, "#/loomwright/1/runs");
  return window;
}

const go = (page: Page, hash: string): Promise<void> =>
  page.evaluate((h) => {
    window.location.hash = h;
  }, hash);

async function shots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.PLAN_DONE_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.getByTestId("loomwright-backlogs").screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

const waiting: LoomwrightActionRun = {
  id: 22, workspace_id: 1, action: "automate", args: null, started_by: "owner", mode_at_start: "ask", approval_id: 345, session_id: null, status: "awaiting_approval", outcome: null, started_at: AT, finished_at: null,
};
const row = (page: Page, path: string) => page.locator(`[data-testid="loomwright-backlogs"] [data-testid="loomwright-plan"][data-plan="${path}"]`);

test("a plan whose items are done or queued in the running run: no Start, a link to the run, and the board's age", async ({}, testInfo) => {
  const file = process.env.PLAN_DONE_LIVE;
  const data = file === undefined ? { plans, board: boardOf([...ITEMS, DOCS]) } : (JSON.parse(readFileSync(file, "utf8")) as { plans: LoomwrightBacklogPlan[]; board: unknown });
  const page = await open(data, { run: waiting });
  if (file === undefined) await expect(page.getByTestId("loomwright-plan")).toHaveCount(1);
  await page.getByTestId("loomwright-backlogs-all").click();
  const r = row(page, PLAN);
  await expect(r).toContainText("In a run");
  await expect(r.getByTestId("loomwright-plan-facts")).toContainText("2 in a running run · 1 done");
  await expect(r.getByTestId("loomwright-plan-facts")).not.toContainText("to start");
  await expect(r.getByTestId("loomwright-plan-start-button")).toHaveCount(0);
  await expect(r.getByTestId("loomwright-plan-all-in-run-link")).toHaveAttribute("href", `#/loomwright/1/runs?run=${RUN}`);
  await page.getByTestId("loomwright-runs-about").getByText("About this page").click();
  await expect(page.getByTestId("loomwright-backlogs-board-age")).toContainText("(1 d ago)");
  await r.getByRole("button", { name: "Archive gaps: the market P1s" }).click();
  await expect(r.getByTestId("loomwright-plan-item-place").first()).toHaveText("Done in a run (the saved board still says open)");
  await shots(page, file === undefined ? "in-run" : "live", testInfo);
});

test("a Start that waited on an approval card shows its answer when the owner is back on the page", async ({}, testInfo) => {
  const start = { run: waiting };
  const page = await open({ plans, board: boardOf([...ITEMS, DOCS]) }, start);
  const r = row(page, OTHER);
  await r.getByTestId("loomwright-plan-start-button").click();
  await r.getByTestId("loomwright-plan-start-approval").click();
  await expect(page.getByTestId("loomwright-backlogs")).toHaveCount(0);
  start.run = { ...waiting, status: "done", outcome: `already: ${ALREADY}`, finished_at: AT };
  await go(page, "#/loomwright/1/runs");
  await expect(r.getByTestId("loomwright-plan-start-outcome")).toHaveText(ALREADY);
  await shots(page, "answer", testInfo);
});
