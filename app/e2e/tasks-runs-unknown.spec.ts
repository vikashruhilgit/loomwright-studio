// D196 in the built app: while the Loomwright runs are not known, the Tasks board says so and counts nothing as zero;
// a run that was missed comes back by itself. The live case is 2026-12-24 about 21:00 IST: two lanes were working while
// the board said "69 cards · 0 working" and "Nothing is running.".
//
// With `TASKS_RUNS_EVIDENCE=1` the pictures go to the committed `docs/design/evidence/tasks-runs-unknown/`, else to the
// per-test output dir.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import { contrastRows } from "./contrast";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { feedEvent, item, stamp, tasksKernel, tasksRoutes } from "./fixtures/tasks";

const EVIDENCE = process.env.TASKS_RUNS_EVIDENCE === "1";
const DIR = fileURLToPath(new URL("../../docs/design/evidence/tasks-runs-unknown/", import.meta.url));
const CARD = "parked-run-automate-2026-12-24-090000";
const RUN = {
  agent: "mason", checkout: "/work/sandbox", repo: "o/r", run_id: "automate-2026-12-24-090000", title: "All open items", pause_reason: null, item: null, pr: null, stranded: false, blocked: "lanes_running", resume_at: null, board_column: "working",
  lanes: [{ lane: "L31", state: "running" }, { lane: "L32", state: "running" }], lane_counts: { total: 2, running: 2, waiting: 0, done: 0, abandoned: 0, stopped: 0 },
};

type Answer = { readonly status: number; readonly body: unknown };
const LISTED: Answer = { status: 200, body: { runs: [RUN], unreadable: [] } };
const REFUSED: Answer = { status: 500, body: { error: "internal" } };
const UNREADABLE: Answer = { status: 200, body: { runs: [], unreadable: [{ agent: "mason", checkout: RUN.checkout, reason: "lane_table_unreadable" }] } };

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
/** What the runs' read answers; `undefined` holds it until there is something to say. */
let answer: Answer | undefined;

test.afterEach(async () => {
  answer = LISTED; // lets a held read go
  await app?.close();
  await fixture?.close();
  app = undefined;
  fixture = undefined;
});

async function openTasks(): Promise<Page> {
  const items = [
    item("task", 7, "parked", { title: "Check for new PRs", started: stamp(60), updated: stamp(50) }),
    item("task", 5, "done", { title: "Review PR #2", started: stamp(90), updated: stamp(70) }),
  ];
  fixture = await startFixtureKernel({
    routes: {
      ...tasksRoutes(tasksKernel({ items })),
      "GET /automate/paused-runs": async () => {
        while (answer === undefined) await new Promise((done) => setTimeout(done, 50));
        return answer;
      },
    },
    events: [feedEvent(1, "task_created", { task: 7 })],
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  await go(page, "#/tasks");
  await expect(page.getByTestId("tasks-col-work")).toBeVisible();
  return page;
}

const go = (page: Page, hash: string): Promise<void> => page.evaluate((h) => void (window.location.hash = h), hash);

async function claimsNoZero(page: Page): Promise<void> {
  await expect(page.getByTestId("tasks-col-work")).not.toContainText("Nothing is running.");
  await expect(page.getByTestId("tasks-subtitle")).not.toContainText("0 working");
  await expect(page.getByTestId("tasks-chip-state-work").locator(".tasks-chip-count")).toContainText("–");
  await expect(page.getByTestId("tasks-chip-kind-loomwright_run").locator(".tasks-chip-count")).toContainText("–");
}

/** The state in both themes, with its words at 4.5:1. */
async function shoot(page: Page, info: TestInfo, state: string): Promise<void> {
  await page.mouse.move(0, 0);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
    const words = await contrastRows(page, ".tasks-none, .tasks-filter-status, .tasks-chip");
    expect(words.filter((r) => r.ratio < 4.5), `${state} ${theme}: text under 4.5:1`).toEqual([]);
    if (EVIDENCE) mkdirSync(DIR, { recursive: true });
    const path = EVIDENCE ? join(DIR, `${state}-${theme}.png`) : info.outputPath(`${state}-${theme}.png`);
    await page.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size).toBeGreaterThan(1000);
  }
  await page.evaluate(() => void delete document.documentElement.dataset.theme);
}

test("D196: while the runs are first read the cards show and the board claims no zero; the run then lands in Working", async ({}, info) => {
  answer = undefined;
  const page = await openTasks();
  await expect(page.getByTestId("tasks-runs-reading")).toBeVisible();
  await expect(page.getByTestId("task-card-task:7")).toBeVisible();
  await claimsNoZero(page);
  await shoot(page, info, "reading");
  answer = LISTED;
  await expect(page.getByTestId("tasks-col-work").getByTestId(CARD)).toBeVisible();
  await expect(page.getByTestId("tasks-subtitle")).toHaveText("3 cards · 1 working");
  await shoot(page, info, "known");

  // Leaving and coming back while the read is slow: the run stays, with when it was read.
  await go(page, "#/budget");
  await expect(page.getByTestId("screen-tasks")).toHaveCount(0);
  answer = undefined;
  await go(page, "#/tasks");
  await expect(page.getByTestId(CARD)).toBeVisible();
  await expect(page.getByTestId("tasks-runs-again")).toContainText("Showing them as read at");
  await shoot(page, info, "earlier");
});

test("D196: a failed first read says so and claims no zero, and the run comes back by itself with no kernel event", async ({}, info) => {
  answer = REFUSED;
  const page = await openTasks();
  await expect(page.getByTestId("tasks-runs-failed")).toHaveText("The Loomwright runs couldn't be read (500 · internal).");
  await claimsNoZero(page);
  await shoot(page, info, "failed");
  answer = UNREADABLE;
  await page.getByTestId("tasks-runs-retry").click();
  await expect(page.getByTestId("tasks-runs-failed")).toHaveText("The kernel couldn't read the Loomwright runs in sandbox (lane_table_unreadable).");
  await claimsNoZero(page);
  await shoot(page, info, "one-project");
  answer = LISTED;
  await expect(page.getByTestId("tasks-col-work").getByTestId(CARD)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("tasks-runs-failed")).toHaveCount(0);
});
