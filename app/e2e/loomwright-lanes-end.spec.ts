// D179: the Lanes page in the built app against the fixture kernel, on the live run automate-2026-12-17-202218's
// ended lanes (Loomwright's `lane-status --json` `end`, loomwright#1293): L16 deferred after a no-PR stop, its item
// done by L17 in #1286; L18 to L21 each deferred over a clash with L15 (#1284), cleared, the item retried, folded into
// one row "deferred 4 times". It writes the page's light and dark screenshots: to the test's output dir, or to
// `LANES_SHOTS=<dir>`. Run `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from `LanesTab.tsx`.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { LaneDetail, LaneEnd, LanePageView, LoomwrightWorkspaceResponse, PausedRunsResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/loomwright";
const RUN = "automate-2026-12-17-202218";
const THEMES = ["light", "dark"] as const;
const PR_1284 = "https://github.com/vikashruhilgit/loomwright/pull/1284";
const PR_1286 = "https://github.com/vikashruhilgit/loomwright/pull/1286";
const ROUTING = ".supervisor/requirements/2026-12-06-090001-review-loop-honours-the-repos-routing.md";
const GUARD = ".supervisor/requirements/archive-approved/07-unattended-runs-refuse-to-continue-with-the-test-integrity-guard-unarmed.md";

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
  loomwright: { plugin_version: "18.35.0" },
  reports: [],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: { plugin_version: "18.35.0", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] },
  actions: [],
  bodies: {},
  stale_bodies: {},
};

const DONE_STEPS: LaneDetail["steps"] = ["Pick", "Plan", "Build", "Heal", "Drain", "Decide", "Merge"].map((name) => ({ id: name.toLowerCase(), name, state: "done", started_at: null, ended_at: null }));

function lane(name: string, over: Partial<LaneDetail>): LaneDetail {
  return {
    lane: name,
    kernel_state: "abandoned",
    state: "abandoned",
    reason: null,
    item: ROUTING,
    branch: null,
    pr: null,
    pr_state: null,
    ci: null,
    ci_slot: null,
    started_at: "2026-12-22T18:46:03Z",
    ended_at: null,
    steps: [],
    wave: null,
    counted_tokens: 410_000,
    partial: false,
    holds: null,
    progress: [],
    questions: [],
    tell: "closed",
    end: null,
    ...over,
  };
}

const defer = (retry: string | null, paths: readonly string[] = ["loomwright/scripts/test-dispatch-pr-review.sh"]): LaneEnd => ({
  outcome: "deferred",
  reason_code: "AUT-OVERLAP",
  reason: `Deferred to a later wave: it changes the same files as L15 (${paths[0] ?? ""})`,
  blocker: { lanes: [{ lane: "L15", pr: PR_1284 }], paths, paths_total: paths.length, cleared: true },
  item_fate: { state: "requeued", lane: retry, pr: null },
  clears_when: "it frees once L15 merges",
});

const run: LanePageView = {
  lane_run: 9,
  parent_run_id: RUN,
  coordinator_session: 731,
  agent: "lw-manager",
  settled: false,
  counts: { total: 7, running: 0, waiting: 0, done: 2, abandoned: 5, stopped: 0 },
  generated_at: "2026-12-23T11:06:19Z",
  run_started_at: "2026-12-17T14:52:18Z",
  lanes: [
    lane("L15", { kernel_state: "done", state: "removed", item: ".supervisor/requirements/generic-claim-budget/2026-12-04-082908-the-usage-budget-answers-from-an-owner-set-command.md", pr: PR_1284, pr_state: "MERGED", steps: DONE_STEPS, started_at: "2026-12-22T18:25:06Z" }),
    lane("L16", { item: GUARD, started_at: "2026-12-22T13:20:23Z", end: { outcome: "deferred", reason_code: "no_pr_stop", reason: "Deferred to a later wave after its plan stopped with no PR", blocker: null, item_fate: { state: "done_by", lane: "L17", pr: PR_1286 }, clears_when: "the owner refines the requirement; the next plan-waves plans it again" } }),
    lane("L17", { kernel_state: "done", state: "removed", item: GUARD, pr: PR_1286, pr_state: "MERGED", steps: DONE_STEPS, started_at: "2026-12-22T14:05:18Z" }),
    lane("L18", { started_at: "2026-12-22T18:46:03Z", end: { ...defer("L21", ["docs/evidence/review-loop-honours-routing.md", "loomwright/scripts/dispatch-pr-review.sh", "loomwright/scripts/resolve-routing.sh", "loomwright/scripts/test-dispatch-pr-review.sh", "loomwright/scripts/test-resolve-routing.sh", "loomwright/skills/review-heal/SKILL.md"]), blocker: { lanes: [{ lane: "L15", pr: PR_1284 }, { lane: "L19", pr: null }], paths: ["docs/evidence/review-loop-honours-routing.md", "loomwright/scripts/dispatch-pr-review.sh"], paths_total: 6, cleared: true } } }),
    lane("L19", { started_at: "2026-12-22T18:48:20Z", end: defer("L21") }),
    lane("L20", { started_at: "2026-12-22T22:21:32Z", end: defer("L21") }),
    lane("L21", { started_at: "2026-12-23T01:59:19Z", end: defer(null) }),
  ],
  read_error: null,
  lane_states_read: true,
};

const ok = (body: unknown) => ({ status: 200, body });

function routes() {
  const parked: PausedRunsResponse = { runs: [], unreadable: [] };
  return {
    "GET /status": ok(cannedStatus()),
    "GET /loomwright/overview": ok({ workspaces: [workspace] }),
    "GET /loomwright/workspaces/:id": ok(workspace),
    "GET /loomwright/workspaces/:id/lanes/:run_id": ok({ workspace_id: 1, run }),
    "GET /automate/paused-runs": ok(parked),
  };
}

async function open(): Promise<Page> {
  fixture = await startFixtureKernel({ routes: routes() as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1600 });
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#/loomwright/1/lanes?run=${RUN}`);
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.LANES_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `lanes-end-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.screenshot({ path, fullPage: true, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("Lanes (D179): each ended lane says how it ended and what became of its item; repeated defers fold into one row", async ({}, testInfo) => {
  const page = await open();
  const byName = (name: string) => page.locator(`[data-testid="lanes-lane"][data-lane="${name}"]`);
  await expect(page.getByTestId("lanes-lane")).toHaveCount(4);
  await expect(byName("L16").getByTestId("lanes-lane-summary")).toContainText("deferred — no PR", { useInnerText: true });
  await expect(byName("L16").getByTestId("lanes-row-fate")).toHaveText("done by L17");
  await expect(byName("L21").getByTestId("lanes-lane-summary")).toContainText("deferred 4 times — clash with L15, cleared", { useInnerText: true });
  await expect(byName("L21").getByTestId("lanes-row-fate")).toHaveText("queued to run again");
  await expect(page.getByTestId("lanes-list")).not.toContainText("abandoned");
  await screenshots(page, "collapsed", testInfo);

  await byName("L21").getByRole("button", { name: "Show L21 in full" }).click();
  await expect(byName("L21").getByTestId("lanes-end-repeat")).toHaveCount(3);
  await expect(byName("L21").getByTestId("lanes-end-retry")).toHaveCount(0);
  await byName("L16").getByRole("button", { name: "Show L16 in full" }).click();
  await expect(byName("L16").getByTestId("lanes-end-fate")).toContainText("done by L17 in PR #1286", { useInnerText: true });
  await screenshots(page, "opened", testInfo);
});
