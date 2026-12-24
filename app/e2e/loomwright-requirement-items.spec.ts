// D187 (the Backlog tab's spec of 2026-12-11, moved): the Requirements tab's item table in the built app against the
// fixture kernel. An old Backlog link opens it. One row per requirement item with its state, run, PR and lane, the state
// filter, a board row with no file and a file with no board row, and (for a Loomwright version Studio has not checked)
// the plain "hasn't checked" line over the files. Hundreds of long-named items page, and in a narrow window no row is
// wider than the panel. It writes each state's light and dark screenshot: to the test's output dir, or to
// `REQUIREMENT_ITEMS_SHOTS=<dir>`. Run `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from `RequirementsTab.tsx` and `RequirementItems.tsx`.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { LoomwrightReportState, LoomwrightWorkspaceResponse, RequirementFile, RequirementsResponse } from "../src/api/contract";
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

const R = ".supervisor/requirements";
const file = (name: string, title: string, over: Partial<RequirementFile> = {}): RequirementFile => ({ path: `${R}/${name}.md`, title, place: "meta", local: "same", size: 900, board: null, ...over });

// `wave1/lane-children-gate-union` is on the board with no file here; `cockpit/00-overview` is a file the board has no row for.
const LIST: RequirementsResponse = {
  workspace_id: 1,
  meta: { branch: "loomwright-meta", commit: "9f1c2ab", freshness: { source: "mirror", fetched_at: AT, last_failure: null }, error: null },
  requirements: [
    file("cockpit/00-overview", "The cockpit: overview"),
    file("cockpit/declare-reports-in-capabilities", "Loomwright declares its reports in its capabilities"),
    file("cockpit/janitor-plugin-cache-rows", "The janitor names plugin cache rows"),
    file("wave1/push-retry-gate-marker", "A push retry keeps its gate marker"),
    file("wave1/worker-push-before-stop", "A worker pushes before it stops"),
    file("wave2/lane-host-state-stable", "A lane's host state stays stable across a resume", { local: "changed_here" }),
    file("wave2/scope-question-contract", "The scope question has a contract"),
  ],
  plans: [file("wave2/_BACKLOG", "Wave 2 plan", { plan_items: [{ path: `${R}/wave2/lane-host-state-stable.md`, checked: false }, { path: `${R}/wave2/scope-question-contract.md`, checked: false }] })],
  proposed: [],
  drafts: [file("wave2/lane-host-state-stable", "A lane's host state stays stable across a resume", { place: "checkout", local: "changed_here" })],
  checkout_error: null,
  truncated: false,
  board_read: true,
  threads: [],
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

async function open(data: LoomwrightWorkspaceResponse, list: RequirementsResponse = LIST): Promise<Page> {
  fixture = await startFixtureKernel({
    routes: {
      "GET /status": ok(cannedStatus()),
      "GET /loomwright/overview": ok({ workspaces: [data] }),
      "GET /loomwright/workspaces/:id": ok(data),
      "GET /loomwright/workspaces/:id/requirements": ok(list),
      "GET /approvals": ok({ approvals: [] }),
    } as never,
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.evaluate((hash) => {
    window.location.hash = hash;
    // The old Backlog tab's link (D187).
  }, "#/loomwright/1/backlog");
  await expect(page.getByTestId("lw-req")).toBeVisible();
  return page;
}

function ok(body: unknown) {
  return { status: 200, body };
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.REQUIREMENT_ITEMS_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const panel = page.getByTestId("loomwright-panel-requirements");
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `items-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await panel.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("one row per item with its state, run, PR and lane; done hidden until the filter shows it; no _BACKLOG row", async ({}, testInfo) => {
  const page = await open(workspace());
  const strip = page.getByRole("navigation", { name: "Project" }).getByRole("link");
  await expect(strip.first()).toHaveText("Requirements");
  await expect(strip.first()).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "Backlog", exact: true })).toHaveCount(0);
  const items = page.getByTestId("lw-req").getByRole("region", { name: "Requirements", exact: true });
  const rows = items.getByTestId("lw-req-file");
  await expect(rows).toHaveCount(6);
  await expect(items.getByText("wave2/_BACKLOG")).toHaveCount(0);
  const first = rows.first();
  await expect(first).toHaveAttribute("data-path", `${R}/wave2/lane-host-state-stable.md`);
  await expect(first).toHaveAttribute("data-state", "in_flight");
  await expect(first).toContainText("Changed here, not published");
  await expect(first.getByTestId("lw-req-run")).toHaveText("20261211-061200");
  await expect(first.getByTestId("lw-req-pr")).toHaveText("#1162 open");
  await expect(first.getByTestId("lw-req-lane")).toHaveText("L1");
  await expect(rows.last()).toContainText("Not on the board");
  await screenshots(page, "default", testInfo);
  await page.getByTestId("lw-req-filter").selectOption("state:done");
  await expect(rows).toHaveCount(2);
  // The board names this one, and no file was listed for it: it still shows, and says so.
  await expect(rows.first()).toHaveAttribute("data-path", "wave1/lane-children-gate-union");
  await expect(rows.first().getByTestId("lw-req-no-file")).toBeVisible();
  await screenshots(page, "done", testInfo);
});

test("a Loomwright version Studio has not checked says so plainly, and the files still list", async ({}, testInfo) => {
  const page = await open(
    workspace({ loomwright: { plugin_version: "18.16.0" }, catch_up: { plugin_version: "18.16.0", from_version: null, pending: [], withheld: [], effects: "unread" }, reports: [], bodies: {} } as Partial<LoomwrightWorkspaceResponse>),
  );
  await expect(page.getByTestId("lw-req-board-absent")).toHaveText("Studio hasn't checked Loomwright 18.16.0 yet, so it doesn't read its backlog report. So this tab shows no states, runs, PRs or lanes.");
  await expect(page.getByTestId("lw-req").getByRole("region", { name: "Requirements", exact: true }).getByTestId("lw-req-file")).toHaveCount(7);
  await expect(page.getByTestId("lw-req-filter")).toHaveCount(0);
  await screenshots(page, "unchecked", testInfo);
});

test("hundreds of long-named items page, and nothing is wider than a narrow window's panel", async ({}, testInfo) => {
  const long = "a-merge-verdict-records-every-reason-it-was-held-for-and-says-which-of-them-a-later-head-settled";
  const names = Array.from({ length: 260 }, (_, i) => `archive-approved/2026-12-06-${String(i).padStart(3, "0")}-${long}`);
  const items = names.map((name, i) => item(name, i % 2 === 0 ? "open" : "in_flight", i % 2 === 0 ? {} : { run: ".supervisor/automate/automate-2026-12-17-202218.md", lane: "L30", pr: 1300 + i, pr_state: "OPEN" }));
  const board = { ...BOARD, item_count: items.length, totals: { open: 130, in_flight: 130, follow_up: 0, unknown: 0 }, items };
  const list = { ...LIST, requirements: names.map((name, i) => file(name, `Item ${i}: a merge verdict records every reason it was held for, and says which of them a later head settled`)), plans: [], drafts: [] };
  const page = await open(workspace({ bodies: { backlog: board } }), list);
  const rows = page.getByTestId("lw-req").getByRole("region", { name: "Requirements", exact: true }).getByTestId("lw-req-file");
  await expect(rows).toHaveCount(200);
  await page.getByTestId("lw-req-more").click();
  await expect(rows).toHaveCount(260);
  for (const width of [1280, 760]) {
    await page.setViewportSize({ width, height: 900 });
    const over = await page.getByTestId("lw-req").getByRole("region", { name: "Requirements", exact: true }).evaluate((el) => {
      const right = el.getBoundingClientRect().right;
      return [...el.querySelectorAll("td, td *")].filter((n) => n.getBoundingClientRect().right > right + 1).length;
    });
    expect(over, `cells past the panel's edge at ${width}px`).toBe(0);
    await page.getByTestId("lw-req-filter").scrollIntoViewIfNeeded();
    const dir = process.env.REQUIREMENT_ITEMS_SHOTS;
    const name = `items-long-${width}.png`;
    await page.screenshot({ path: dir === undefined ? testInfo.outputPath(name) : join(dir, name), animations: "disabled" });
  }
});
