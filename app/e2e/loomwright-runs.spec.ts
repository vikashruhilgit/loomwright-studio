// D188 (owner, 2026-12-24): Runs and Automate runs are one tab. In the built app against the fixture kernel: the live
// run once, on its card, with its plan; what waits on the owner; the quick filter and its counts, alone and with the
// search, by mouse and keyboard; a plan wholly inside a run offers no Start; 94 finished runs in pages; the old links;
// and what the tab says for a parked run, no runs, a missing board and failed reads. Nothing overflows at 820px.
// It writes light and dark screenshots to the test's output dir, or to `RUNS_SHOTS=<dir>`. Run `npm run build` first.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureAnswer, FixtureKernel, FixtureRequest } from "./fixture-kernel";
import type { LoomwrightActionStartBody } from "../src/api/contract";
import { CONTACTS_RUN, DOCS_RUN, LIVE_RUN, PARKED_RUN, PLAN_INSIDE, PLAN_READY, boardOf, finishedRuns, idle, liveScene, longScene, parkedPaused, parkedRun, readyPlan, runsRoutes, sharedScene } from "./fixtures/runs";
import type { RunsScene } from "./fixtures/runs";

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

async function open(scene: RunsScene, hash = "#/loomwright/1/runs", routes: object = runsRoutes(scene)): Promise<Page> {
  fixture = await startFixtureKernel({ routes: routes as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1000 });
  await go(page, hash);
  await expect(page.getByTestId("loomwright-runs")).toBeVisible();
  return page;
}

const go = (page: Page, hash: string): Promise<void> =>
  page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
const chip = (page: Page, f: string) => page.getByTestId(`loomwright-runs-filter-${f}`);
const chips = (page: Page): Promise<string[]> => page.getByTestId("loomwright-runs-filter").getByRole("button").allTextContents();
const listed = async (page: Page): Promise<readonly number[]> => [await page.getByTestId("loomwright-run-card").count(), await page.getByTestId("loomwright-plan").count(), await page.getByTestId("loomwright-automate-run").count()];

/** The tab at both widths and themes; at each, nothing is wider than the tab. */
async function shots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.RUNS_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, size] of [[1280, "wide"], [820, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 1000 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
      const wide = await page.getByTestId("loomwright-runs").evaluate((el) => [el.scrollWidth, el.clientWidth]);
      expect(wide[0], `${name} fits its tab at ${width}px`).toBeLessThanOrEqual(wide[1] as number);
      const file = `runs-${name}-${size}-${theme}.png`;
      await page.getByTestId("loomwright-runs").screenshot({ path: dir === undefined ? testInfo.outputPath(file) : join(dir, file), animations: "disabled" });
    }
  }
  await page.setViewportSize({ width: 1280, height: 1000 });
}

/** The Requirements tab, at both widths and themes; at each, nothing is wider than the tab. */
async function reqShots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.RUNS_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, size] of [[1280, "wide"], [820, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 1000 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      const wide = await page.getByTestId("lw-req").evaluate((el) => [el.scrollWidth, el.clientWidth]);
      expect(wide[0], `${name} fits its tab at ${width}px`).toBeLessThanOrEqual(wide[1] as number);
      const file = `requirements-${name}-${size}-${theme}.png`;
      await page.getByTestId("lw-req").screenshot({ path: dir === undefined ? testInfo.outputPath(file) : join(dir, file), animations: "disabled" });
    }
  }
  await page.setViewportSize({ width: 1280, height: 1000 });
}

test("a live parallel run shows once, with its plan, its lanes at work and what waits on the owner", async ({}, testInfo) => {
  const page = await open(liveScene());
  const card = page.getByTestId("loomwright-run-card");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("2 things need you");
  await expect(card.getByTestId("loomwright-automate-facts")).toContainText("5 of 11 items done · 5 lanes at once");
  const lanes = card.getByTestId("loomwright-automate-lane");
  await expect(lanes).toHaveCount(4);
  await expect(lanes.nth(0)).toHaveAttribute("data-needs", "true");
  await expect(lanes.nth(1)).toHaveAttribute("data-needs", "true");
  await expect(lanes.nth(2)).not.toHaveAttribute("data-needs", "true");
  await expect(card.getByTestId("loomwright-automate-lanes-rest")).toHaveText("Other lanes: 5 done.");
  await expect(card.getByTestId("loomwright-run-plan")).toContainText("Plan: All open items, one parallel run");
  await expect(card.getByTestId("loomwright-automate-lanes-open")).toHaveAttribute("href", `#/loomwright/1/lanes?run=${LIVE_RUN}`);
  // D193: the run's other items left, and the items no run holds, are the ones Requirements lists.
  await expect(card.getByTestId("loomwright-run-items-left")).toHaveText("6 items left: 4 in the lanes above, 2 more here");
  await expect(page.getByTestId("loomwright-runs-ready").getByTestId("loomwright-runs-folder")).toHaveCount(3);
  await expect(page.getByTestId("loomwright-runs-blocked")).toContainText("Doesn't say which files it changes");
  // Only the plan with something to start has Start; the one inside the run says which run has its items.
  await expect(page.getByTestId("loomwright-plan")).toHaveCount(1);
  await expect(page.getByTestId("loomwright-plan")).toHaveAttribute("data-plan", PLAN_READY);
  await page.getByTestId("loomwright-backlogs-all").click();
  const inside = page.locator(`[data-testid="loomwright-plan"][data-plan="${PLAN_INSIDE}"]`);
  await expect(inside.getByTestId("loomwright-plan-start-button")).toHaveCount(0);
  await expect(inside.getByTestId("loomwright-plan-all-in-run")).toHaveText(`All 2 items left are in run ${LIVE_RUN}`);
  await page.getByTestId("loomwright-backlogs-all").click();
  const actions = page.getByTestId("loomwright-studio-actions");
  await expect(actions.getByTestId("loomwright-recent-run").first()).toBeHidden();
  await expect(page.getByTestId("loomwright-live-session")).toContainText("session 91 (lw-manager, running)");
  await shots(page, "live", testInfo);
});

/** The kernel's page starts: what was sent, and what each answers. A start's items then stand where the kernel put them. */
function starts(scene: RunsScene, outcome: string, after: (items: readonly string[]) => void) {
  const sent: LoomwrightActionStartBody[] = [];
  const route = (req: FixtureRequest): FixtureAnswer => {
    const body = req.body as LoomwrightActionStartBody;
    sent.push(body);
    after(body.items ?? []);
    return { status: 200, body: { mode: "auto", step: null, deduped: false, run: { id: 9, workspace_id: 1, action: "automate", args: null, status: "done", started_by: "owner", mode: "auto", approval_id: null, session_id: null, outcome, started_at: "2026-12-24T10:00:00.000Z", ended_at: "2026-12-24T10:00:01.000Z" } } };
  };
  return { sent, routes: { ...runsRoutes(scene), "POST /loomwright/workspaces/:id/actions/:action/start": route } };
}

const tick = (page: Page, name: string) => page.getByTestId("lw-req-ready").getByRole("checkbox", { name });

test("D194: ticked items join the run that is going, and the page says what its limit leaves room for", async ({}, testInfo) => {
  const scene = liveScene();
  const s = starts(scene, "added: Added 2 items to the running run; they start as lanes free up.", (items) => {
    scene.runs = scene.runs.map((r) => (r.kind === "run" && r.run_id === LIVE_RUN ? { ...r, items: [...r.items, ...items.map((path) => ({ path, check: "open" as const, reason: null, current: false, current_status: null, branch: null, prs: [], brief: null }))] } : r));
  });
  const page = await open(scene, undefined, s.routes);
  await page.getByRole("link", { name: "Choose items in docs" }).click();
  await tick(page, "Every item in docs").check();
  const dock = page.getByTestId("lw-req-dock");
  await expect(dock).toBeInViewport();
  await expect(dock.getByTestId("lw-req-dock-words")).toContainText("The run's limit is 14 items, which leaves room for 3");
  // What the running run won't take has no tick, only its reason.
  await expect(page.getByTestId("lw-req-blocked").getByRole("checkbox")).toHaveCount(0);
  await reqShots(page, "ticked", testInfo);
  const before = await page.getByTestId("lw-req-ready").getByTestId("lw-req-file").count();
  await dock.getByRole("button", { name: "Add to the current run" }).click();
  await expect(page.getByTestId("lw-req-dock-outcome")).toContainText("Added 2 items to the running run");
  expect(s.sent).toHaveLength(1);
  expect(s.sent[0]?.args).toEqual([]);
  const items = s.sent[0]?.items ?? [];
  await expect(page.getByTestId("lw-req-ready").getByTestId("lw-req-file")).toHaveCount(before - items.length);
  await reqShots(page, "added", testInfo);
});

test("D194: with no run going the same ticks start one, which then waits in the queue on both tabs", async ({}, testInfo) => {
  const scene = liveScene({ runs: finishedRuns(20), paused: [], lanes: [], approvals: [], running: idle });
  const s = starts(scene, "queued: run queue 7, lw-manager's run", (items) => {
    scene.waiting = items.map((path) => ({ path, queue_id: 7 }));
  });
  const page = await open(scene, undefined, s.routes);
  await page.getByRole("link", { name: "Choose items in docs" }).click();
  await tick(page, "Every item in docs").check();
  const dock = page.getByTestId("lw-req-dock");
  await dock.getByTestId("lw-req-dock-options").click();
  await expect(dock.getByTestId("lw-req-dock-words")).toContainText("A new run works");
  await reqShots(page, "new-run", testInfo);
  await dock.getByRole("button", { name: "Start a run" }).click();
  // The click returns before the fixture kernel has the request.
  await expect.poll(() => s.sent[0]?.items?.length ?? 0).toBeGreaterThan(0);
  const n = s.sent[0]?.items?.length ?? 0;
  await expect(page.getByTestId("lw-req-queued").getByTestId("lw-req-file")).toHaveCount(n);
  await expect(page.getByTestId("lw-req-queued").getByRole("checkbox")).toHaveCount(0);
  await page.evaluate(() => {
    window.location.hash = "#/loomwright/1/runs";
  });
  await expect(page.getByTestId("loomwright-runs-queued").getByRole("heading", { level: 3 })).toHaveText(`Waiting to start ${n}`);
  // The plan that names the same items no longer offers to run them a second time.
  await expect(page.locator(`[data-testid="loomwright-plan"][data-plan="${PLAN_READY}"]`)).toHaveCount(0);
  await shots(page, "waiting", testInfo);
});

test("Requirements and Runs show the same items: every count matches, and Choose items opens the folder there", async ({}, testInfo) => {
  const page = await open(liveScene());
  await expect.poll(() => chips(page)).toContain("Ready to start 5");
  await expect(page.getByTestId("loomwright-run-items-left")).toContainText("6 items left");
  await page.getByRole("link", { name: "Choose items in docs" }).click();
  await expect(page.getByTestId("lw-req-ready").getByRole("heading", { level: 3 })).toHaveText("Ready to start 5");
  await expect(page.locator('[data-testid="lw-req-folder"][data-folder="docs"]')).toBeInViewport();
  await expect(page.getByTestId("lw-req-blocked").getByRole("heading", { level: 3 })).toHaveText("Can't start yet 1");
  await expect(page.getByTestId("lw-req-in-run").getByRole("heading", { level: 3 })).toHaveText("In a run 6");
  await expect(page.getByTestId("lw-req-in-run").getByTestId("lw-req-file").first()).toContainText("Asks you a question in lane L10");
  await expect(page.getByTestId("lw-req-filter").getByRole("button")).toHaveText(["To do 12", "Drafts to decide 3", "Parked 0", "Done and abandoned 9", "Plans and notes 8"]);
  const built = page.locator('[data-testid="lw-req-file"][data-built="named"]');
  await expect(built).toHaveCount(1);
  await expect(built).toContainText("PR 398 is merged and says it builds this, so a run may find nothing left to do.");
  await reqShots(page, "todo", testInfo);
  await page.getByTestId("lw-req-filter-drafts").click();
  await reqShots(page, "drafts", testInfo);
  // D195: ticked drafts have their own bar, and only what belongs to it.
  await page.getByRole("checkbox", { name: /^Every draft from / }).first().check();
  await expect(page.getByTestId("lw-req-drafts-dock")).toContainText("2 drafts ticked");
  await expect(page.getByTestId("lw-req-drafts-send")).toHaveText("Turn into requirements");
  await reqShots(page, "drafts-ticked", testInfo);
  await page.getByTestId("lw-req-filter-todo").click();
  await page.getByRole("link", { name: "See the run" }).click();
  await expect(page.getByTestId("loomwright-run-card")).toBeVisible();
});

test("a long run lists only the lanes at work; its finished lanes are one count, never rows that say removed", async ({}, testInfo) => {
  const page = await open(longScene());
  await shots(page, "long", testInfo);
  const card = page.getByTestId("loomwright-run-card");
  const lanes = card.getByTestId("loomwright-automate-lane");
  await expect(lanes).toHaveCount(2);
  await expect(lanes.nth(0)).toHaveAttribute("data-lane", "L30");
  await expect(lanes.nth(1)).toHaveAttribute("data-lane", "L31");
  await expect(lanes.nth(1).getByTestId("lane-earlier-tries")).toContainText("2 earlier tries");
  // 21 items checked off: L29 is merged but not closed out, so its item is not done yet and its lane says why.
  await expect(card.getByTestId("loomwright-automate-facts")).toContainText("21 of 29 items done");
  await expect(card.getByTestId("loomwright-automate-lanes-rest")).toHaveText("Other lanes: 21 done, 1 closing out.");
  await expect(card).not.toContainText("removed");
});

test("the quick filter's counts are what it lists, alone and with the search, by mouse and keyboard", async ({}, testInfo) => {
  const page = await open(liveScene());
  await expect.poll(() => chips(page)).toEqual(["All", "Needs you 1", "Running 1", "Ready to start 5", "Can't start yet 1", "Done 94"]);
  for (const [f, want] of [["needs", [1, 0, 0]], ["running", [1, 0, 0]], ["ready", [0, 1, 0]], ["blocked", [0, 0, 0]], ["done", [0, 0, 49]], ["all", [1, 1, 49]]] as const) {
    await chip(page, f).click();
    await expect(chip(page, f)).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => listed(page), f).toEqual(want);
    await shots(page, `filter-${f}`, testInfo);
  }
  // Keyboard: Tab moves between the filters, Space presses one.
  await chip(page, "blocked").focus();
  await page.keyboard.press("Tab");
  await expect(chip(page, "done")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(chip(page, "done")).toHaveAttribute("aria-pressed", "true");
  // Pages: 94 finished runs, none twice.
  const range = page.getByTestId("loomwright-automate-range");
  await expect(range).toHaveText("1 to 49 of 94");
  await page.getByTestId("loomwright-automate-older").click();
  await expect(range).toHaveText("50 to 94 of 94");
  await expect.poll(() => listed(page)).toEqual([0, 0, 45]);
  // The search narrows every count and keeps the filter.
  await page.getByTestId("loomwright-search-input").fill("audit trail");
  await expect.poll(() => chips(page)).toEqual(["All", "Needs you 0", "Running 0", "Ready to start 0", "Can't start yet 0", "Done 12"]);
  await expect.poll(() => listed(page)).toEqual([0, 0, 12]);
  await chip(page, "needs").click();
  await expect.poll(() => listed(page)).toEqual([0, 0, 0]);
  await expect(page.getByTestId("loomwright-runs-filter-none")).toHaveText('Nothing under Needs you matches "audit trail". 12 matches under All.');
  await shots(page, "search-needs", testInfo);
  await chip(page, "all").click();
  await page.getByTestId("loomwright-search-input").fill("archive-gaps");
  await expect(page.getByTestId("loomwright-backlogs-rest-state")).toContainText("1 in a run");
  await expect(page.getByTestId("loomwright-runs")).not.toHaveAttribute("aria-busy", "true");
  await shots(page, "search-all", testInfo);
  await page.getByTestId("loomwright-search-input").fill("zebra");
  await expect(page.getByTestId("loomwright-search-none")).toBeVisible();
  await shots(page, "search-none", testInfo);
});

test("old links open the right thing: the tab, a run on a later page, a lane's run file, and a plan", async ({}, testInfo) => {
  const old = finishedRuns(94)[80]!.run_id;
  const page = await open(liveScene(), `#/loomwright/1/automate-runs?run=${old}`);
  const linked = page.getByTestId("loomwright-runs-linked").getByTestId("loomwright-automate-run");
  await expect(linked).toHaveAttribute("data-run", old);
  await expect(linked.getByTestId("loomwright-automate-item").first()).toBeVisible();
  await expect(linked).toBeInViewport();
  await expect(linked.getByTestId("loomwright-run-details")).toBeVisible();
  await shots(page, "linked", testInfo);
  await go(page, `#/loomwright/1/automate-runs?run=${LIVE_RUN}-L7`);
  await expect(page.getByTestId("loomwright-run-card").getByTestId("loomwright-automate-item").first()).toBeVisible();
  await go(page, `#/loomwright/1/automate-runs?plan=${encodeURIComponent(PLAN_READY)}`);
  await expect(page.getByTestId("loomwright-plan")).toHaveCount(1);
  await expect(page.getByTestId("loomwright-plan")).toHaveAttribute("data-plan", PLAN_READY);
  await go(page, "#/loomwright/1/automate-runs");
  await expect(page.getByRole("link", { name: /^Runs/, exact: false }).and(page.locator('[aria-current="page"]'))).toHaveCount(1);
});

test("a parked run leads with what it waits for, and its Resume is on the Queue tab", async ({}, testInfo) => {
  const page = await open(liveScene({ runs: [parkedRun, ...finishedRuns(3)], paused: [parkedPaused], lanes: [], approvals: [], running: { loomwright: { state: "parked", run_ids: [] }, sessions: [] }, plans: [readyPlan], board: boardOf([readyPlan]) }));
  const card = page.getByTestId("loomwright-run-card");
  await expect(card).toHaveAttribute("data-run", PARKED_RUN);
  await expect(card).toHaveAttribute("data-state", "parked");
  await expect(card.getByTestId("loomwright-run-need")).toContainText("PR #381 waits for your merge.");
  await expect.poll(() => chips(page)).toEqual(["All", "Needs you 1", "Running 0", "Ready to start 5", "Can't start yet 0", "Done 3"]);
  await shots(page, "parked", testInfo);
});

test("no runs, a missing board, a failed read and an unreadable run state each say so", async ({}, testInfo) => {
  const scene = liveScene({ runs: [], paused: [], lanes: [], approvals: [], running: idle, plans: [], board: boardOf([]), actions: [], meta: { meta: null }, attention: 0 });
  const page = await open(scene);
  await expect(page.getByTestId("loomwright-runs-idle")).toHaveText("No run is live or parked in this project.");
  await expect(page.getByTestId("loomwright-runs-done-none")).toBeVisible();
  await shots(page, "empty", testInfo);
  const again = async (next: RunsScene): Promise<void> => {
    Object.assign(scene, { runsAnswer: undefined }, next);
    await go(page, "#/loomwright");
    await expect(page.getByTestId("loomwright-runs")).toHaveCount(0);
    await go(page, "#/loomwright/1/runs");
  };
  await again(liveScene({ board: undefined }));
  await expect(page.getByTestId("loomwright-backlogs-no-board")).toContainText("Refresh reads it");
  await shots(page, "no-board", testInfo);
  await again(liveScene({ meta: { meta: { branch: "loomwright-meta", error: "git_failed" } } as never, running: { loomwright: { error: "run_state_unreadable", message: "bad lock file" }, sessions: [] } as never }));
  await expect(page.getByTestId("loomwright-runs-problem")).toContainText("The run state can't be read");
  await expect(page.getByTestId("loomwright-automate-meta")).toContainText("can't be read (git_failed)");
  await shots(page, "unreadable", testInfo);
  await again(liveScene({ runsAnswer: { status: 409, body: { error: "run_state_unreadable", message: "Loomwright's run files can't be read" } } }));
  // D192: back on the tab, the earlier reading stays; the page and the line over it both say it is not a new one.
  await expect(page.getByTestId("loomwright-automate-runs-stale")).toContainText("The last read failed, so this is the earlier good one.");
  await expect(page.getByTestId("loomwright-earlier-reading")).toContainText("The new read failed.");
  await expect(page.getByTestId("loomwright-run-card")).toContainText(LIVE_RUN);
  await shots(page, "failed", testInfo);
  scene.runsAnswer = undefined;
  await page.getByTestId("loomwright-runs-retry").click();
  await expect(page.getByTestId("loomwright-run-card")).toHaveCount(1);
});

test("D295: an item in another run too says so on Requirements and in a run's own list, by pointer and by keyboard", async () => {
  const page = await open(sharedScene(), `#/loomwright/1/runs?run=${CONTACTS_RUN}`);
  const details = page.getByTestId("lw-also-details");
  const inRun = page.getByTestId("loomwright-automate-item").filter({ hasText: "import-csv" }).getByTestId("lw-also-mark");
  await inRun.hover();
  await expect(details).toContainText("Also in 2 other runs");
  await expect(details).toContainText("This item: being built");
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);

  await go(page, "#/loomwright/1/requirements");
  const row = page.getByTestId("lw-req").getByRole("button", { name: /^Also in 2 other runs\. contacts and search, parked\. This item: waiting, 3rd of 4\./ });
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(details).toBeVisible();
  // Whole, in the window and clear of the sidebar, though its row's box cuts off what overflows it.
  await expect(details).toBeInViewport({ ratio: 1 });
  const [box, main] = [await details.boundingBox(), await page.locator("main").first().boundingBox()];
  expect(box?.x ?? 0).toBeGreaterThanOrEqual(main?.x ?? 0);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(`#/loomwright/1/runs?run=${CONTACTS_RUN}`);

  await go(page, "#/loomwright/1/requirements");
  const one = page.getByTestId("lw-req").getByRole("link", { name: "Also in another run. docs, first pass, done. This item: done, PR 398." });
  await one.click();
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(`#/loomwright/1/runs?run=${DOCS_RUN}`);
});
