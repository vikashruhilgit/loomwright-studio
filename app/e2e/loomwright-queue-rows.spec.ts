// 2026-12-11 (owner): the Queue tab's live or parked run card keeps the run's state and Resume in its head, then lists
// the run's own items as Done, In progress, Next and Parked with lane and PR. In the built app against the fixture
// kernel, one load per state: running (wave progress, lanes by state, the coordinator session, the item groups),
// stranded (Resume and the reply box in the card, no separate card below), and done (no card; Start is on Automate
// runs). It writes each state's light and dark screenshot of the runs section: to the test's output dir, or to
// `QUEUE_ROWS_SHOTS=<dir>`. Run `npm run build` first. The values are run automate-2026-12-09-005520's own, shortened.
//
// The e2e project has no `jsx`, so the test ids below are repeated from `PlanRunStatus.tsx` and `QueueRuns.tsx`.
import { mkdirSync, readFileSync, statSync } from "node:fs";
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
const plan = (status: string): LoomwrightBacklogPlan => ({ kind: "plan", path: PLAN, origin: "checkout", title: "All open backlog items", status: null, index: false, items, runs: [{ run_id: RUN, status, origin: "checkout", parallel: 3, waves: WAVES, own: true, shared_items: 43 }] });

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
const runOf = (status: string): Extract<LoomwrightAutomateRun, { kind: "run" }> => ({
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

// D97, live 2026-12-15 (`automate-2026-12-09-005520`, read-only): L16 and L17 parked at `awaiting_merge` with their
// PRs, no lane process. The row read "Stranded", "Reply to the run", and session 602's words as the run's state,
// including a command for the owner to type.
const lanesParked: PausedRunView = {
  ...stranded,
  stranded: false,
  lane_counts: { total: 18, running: 0, waiting: 0, done: 15, abandoned: 1, stopped: 2 },
  lane_runs: [
    { lane: "L16", run_id: `${RUN}-L16`, item: "item-16.md", state: "awaiting_merge", pr: "https://github.com/vikashruhilgit/loomwright/pull/1193" },
    { lane: "L17", run_id: `${RUN}-L17`, item: "item-17.md", state: "awaiting_merge", pr: "https://github.com/vikashruhilgit/loomwright/pull/1195" },
    { lane: "L18", run_id: `${RUN}-L18`, item: "item-18.md", state: "abandoned", pr: null },
  ],
  parked_lanes: [
    { lane: "L16", state: "awaiting_merge" },
    { lane: "L17", state: "awaiting_merge" },
  ],
  last_session: {
    id: 602,
    status: "completed",
    message: `**L16** (PR #1193) and **L17** (PR #1195) are converted and waiting to be merged through the wave PR.\n\nThe wave PR is yours to merge, as always. After you merge it, run \`/automate --resume ${RUN}\` to close the wave out and plan the next one.`,
  },
};

test("lanes parked: the row keeps the parallel framing, frames the session's words as its report, and offers Resume for its command", async ({}, testInfo) => {
  const page = await open({ plan: plan("running"), parked: [lanesParked], running: null, lanes: [] });
  const r = row(page);
  await expect(r.getByTestId("loomwright-plan-run")).toHaveAttribute("data-state", "parked");
  await expect(r.getByTestId("loomwright-plan-run")).not.toContainText("Stranded");
  await expect(r.getByTestId("loomwright-plan-run-reason")).toHaveText("Its coordinator ended while its lanes wait for it: L16 awaiting merge, L17 awaiting merge. Resume wakes the coordinator.");
  await expect(r.getByTestId("loomwright-plan-run-last")).toContainText("Session 602's report, in its own words (Studio hasn't checked it):");
  await expect(r.getByTestId("session-report-command")).toHaveText(`It asks you to run /automate --resume ${RUN}. You don't type commands in Studio: Resume does exactly that.`);
  await expect(r.getByTestId("loomwright-plan-run-resume")).toBeEnabled();
  await expect(r.getByTestId("parked-run-reply")).toContainText("Reply to the run's coordinator");
  await expect(r.getByTestId("parked-run-reply-lanes")).toHaveText("Its lanes are parked, waiting for it. Your reply goes to the session that runs them, which carries on from it.");
  await screenshots(page, "lanes-parked", testInfo);
});

test("done: no card; the Queue points to Automate runs, where Start is", async ({}, testInfo) => {
  const page = await open({ plan: { ...plan("done"), items: items.map((i, n) => ({ ...i, checked: n < 3 })) }, parked: [], running: null, lanes: [] });
  await expect(page.getByTestId("loomwright-queue-runs-none")).toHaveText("No run is live or parked in this project. Start one on Automate runs");
  await expect(row(page)).toHaveCount(0);
  await screenshots(page, "done", testInfo);
});

// ---- 2026-12-11 (owner): a run whose items span several plans, with lane run files ---------------------------------
// Seen live: the all-open-items run (42 items from many plans) and its lane `-L5` claimed four other plans' rows with
// Stranded/Resume or "Reading its run". The kernel now marks the run's own plan (`own`), lists no lane file under a plan,
// and nests lanes under their parent with runs in progress first. `LIVE_AUTOMATE_RUNS=<json>` and
// `LIVE_PAUSED_RUNS=<json>` swap in the kernel's answers read from a live checkout (the PR's acceptance evidence);
// without them the scene is this fixture. Screenshots go to `QUEUE_ROWS_SHOTS` as above.

const HOST = ".supervisor/requirements/_BACKLOG-2026-12-03-190500-host-contract.md";
const PLAIN = ".supervisor/requirements/_BACKLOG-2026-11-13-220000-plain-language.md";
const sharing = (path: string, title: string, n: number): LoomwrightBacklogPlan => ({
  kind: "plan",
  path,
  origin: "checkout",
  title,
  status: null,
  index: false,
  items: items.slice(1, 1 + n).map((i) => ({ ...i, checked: false })),
  runs: [{ run_id: RUN, status: "running", origin: "checkout", parallel: 3, waves: WAVES, own: false, shared_items: n }],
});
const laneRow = (n: number, status: string, pr: number | null) => ({
  run_id: `${RUN}-L${n}`,
  lane: `L${n}`,
  status,
  pause_reason: status === "paused" ? "awaiting_merge" : null,
  item: items[n]?.path ?? null,
  check: status === "done" ? ("done" as const) : ("open" as const),
  current_status: status === "paused" ? "awaiting_merge" : null,
  prs: pr === null ? [] : [{ url: `https://github.com/vikashruhilgit/loomwright/pull/${pr}`, number: pr, kind: "item" as const }],
});

function sharedScene(): { readonly page: LoomwrightAutomateRunsResponse; readonly parked: readonly PausedRunView[]; readonly live: boolean } {
  const liveRuns = process.env.LIVE_AUTOMATE_RUNS;
  const livePaused = process.env.LIVE_PAUSED_RUNS;
  if (liveRuns !== undefined && livePaused !== undefined) {
    const page = { ...(JSON.parse(readFileSync(liveRuns, "utf8")) as Omit<LoomwrightAutomateRunsResponse, "workspace_id">), workspace_id: 1 };
    const parked = (JSON.parse(readFileSync(livePaused, "utf8")) as { runs: PausedRunView[] }).runs.filter((r) => r.checkout === CHECKOUT.replace("/Users/owner", process.env.HOME ?? "")).map((r) => ({ ...r, checkout: CHECKOUT, workspace_id: 1 }));
    return { page, parked, live: true };
  }
  const run: LoomwrightAutomateRun = { ...runOf("running"), lane_runs: [laneRow(1, "done", null), laneRow(2, "done", null), laneRow(3, "done", null), laneRow(4, "paused", 1151), laneRow(5, "paused", 1152)] };
  const older: LoomwrightAutomateRun = { ...runOf("done"), run_id: "automate-2026-12-08-223227", title: "an earlier run", parallel: null, waves: null, lane_runs: [] };
  const plans = [plan("running"), sharing(HOST, "Host contract for Studio's action area", 5), sharing(PLAIN, "Plain language to the owner", 5)];
  return { page: { workspace_id: 1, total: 2, offset: 0, limit: 50, runs: [run, older], meta: null, plans }, parked: [stranded], live: false };
}

async function openShared(hash: string): Promise<{ readonly page: Page; readonly live: boolean }> {
  const scene = sharedScene();
  const base = routes({ plan: plan("running"), parked: scene.parked, running: null, lanes: [] });
  const liveWorkspace: LoomwrightWorkspaceResponse = { ...workspace, path: scene.live ? CHECKOUT : workspace.path };
  fixture = await startFixtureKernel({ routes: { ...base, "GET /loomwright/workspaces/:id": ok(liveWorkspace), "GET /loomwright/workspaces/:id/automate-runs": ok(scene.page) } as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1800 });
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  return { page, live: scene.live };
}

async function shot(page: Page, locator: ReturnType<Page["locator"]>, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.QUEUE_ROWS_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await locator.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

const planRow = (page: Page, path: string) => page.locator(`[data-testid="loomwright-backlogs"] [data-testid="loomwright-plan"][data-plan="${path}"]`);

test("a run whose items span several plans: only its own plan carries it; the others say they share items, never Resume", async ({}, testInfo) => {
  const { page, live } = await openShared("#/loomwright/1/automate-runs");
  const own = planRow(page, PLAN);
  await expect(own.getByTestId("loomwright-plan-run")).toHaveAttribute("data-state", "stranded");
  await expect(own.getByTestId("loomwright-plan-run")).toHaveAttribute("data-run", RUN);
  await expect(own.getByTestId("loomwright-plan-run-progress")).toHaveText("Wave 1 done (PR #1148 merged, 3 lanes closed out) · wave 2 under way");
  // Exactly one row on the tab carries the run's state, and no row names a lane's run file.
  await expect(page.getByTestId("loomwright-plan-run")).toHaveCount(1);
  await expect(page.locator(`[data-testid="loomwright-plan-run"][data-run*="-L"]`)).toHaveCount(0);
  const shared = page.locator(`[data-testid="loomwright-backlogs"] [data-testid="loomwright-plan-shared-run"][data-run="${RUN}"]`);
  expect(await shared.count()).toBeGreaterThanOrEqual(2);
  for (const note of await shared.all()) await expect(note).toContainText(`of its items are in run ${RUN}, which another plan started.`);
  await expect(page.getByTestId("loomwright-plan-run-resume")).toHaveCount(0);
  if (!live) await expect(planRow(page, HOST).getByTestId("loomwright-plan-shared-run")).toHaveText(`5 of its items are in run ${RUN}, which another plan started. See that run`);
  await shot(page, page.getByTestId("loomwright-backlogs"), live ? "live-backlogs" : "shared-backlogs", testInfo);

  const sections = page.getByTestId("loomwright-automate-section");
  await expect(sections.first()).toHaveAttribute("data-section", "in_progress");
  const inProgress = sections.first().getByTestId("loomwright-automate-run");
  await expect(inProgress).toHaveCount(1);
  await expect(inProgress).toHaveAttribute("data-run", RUN);
  await expect(inProgress.getByTestId("loomwright-automate-lane-summary")).toHaveText("Lanes: L1–L3 done · L4, L5 waiting for merge");
  await expect(page.locator(`[data-testid="loomwright-automate-run"][data-run*="${RUN}-L"]`)).toHaveCount(0);
  await expect(sections.nth(1)).toHaveAttribute("data-section", "done");
  await inProgress.getByTestId("loomwright-automate-lane-summary").click();
  await expect(inProgress.getByTestId("loomwright-automate-lane-run")).toHaveCount(5);
  await shot(page, sections.first(), live ? "live-runs-in-progress" : "shared-runs-in-progress", testInfo);
});

test("the Queue tab's card for that run: stranded, Resume, wave progress, and no card for a lane", async ({}, testInfo) => {
  const { page, live } = await openShared("#/loomwright/1/queue");
  const r = row(page);
  await expect(r.getByTestId("loomwright-plan-run")).toHaveAttribute("data-state", "stranded");
  await expect(r.getByTestId("loomwright-plan-run-resume")).toBeVisible();
  await expect(r.getByTestId("loomwright-plan-run-progress")).toHaveText("Wave 1 done (PR #1148 merged, 3 lanes closed out) · wave 2 under way");
  await expect(page.getByTestId("loomwright-queue-run-card")).toHaveCount(1);
  await shot(page, page.getByTestId("loomwright-queue-runs"), live ? "live-queue" : "shared-queue", testInfo);
});

