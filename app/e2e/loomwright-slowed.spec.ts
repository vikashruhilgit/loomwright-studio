// D222, part 3: a lane and a run at work say when the Mac's sleep slowed them, on the Lanes page (the row open and
// folded), in its Running now list and on the run's card. In the built app against the fixture kernel, with the night of
// 2026-12-25/26's figures. It writes light and dark screenshots at two widths: to the test's output dir, or to
// `SLOWED_SHOTS=<dir>`. Run `npm run build` first.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { LaneDetail, LanePageView } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { LIVE_RUN, liveScene, runsRoutes } from "./fixtures/runs";

const MIN = 60_000;
const SLOWED = { asleep_ms: 437 * MIN, of_ms: 465 * MIN };
const WORDS = "Slowed: the Mac was asleep for 7 h 17 min of the last 7 h 45 min.";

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

const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

const lane = (name: string, item: string, over: Partial<LaneDetail>): LaneDetail => ({
  lane: name,
  kernel_state: "running",
  state: "running",
  reason: null,
  item: `.supervisor/requirements/${item}.md`,
  branch: null,
  pr: null,
  pr_state: null,
  ci: null,
  ci_slot: null,
  started_at: ago(509 * MIN),
  ended_at: null,
  steps: ["Pick", "Plan", "Build", "Heal", "Drain", "Decide", "Merge"].map((s, i) => ({ id: s.toLowerCase(), name: s, state: i < 2 ? "done" : i === 2 ? "active" : "pending", started_at: null, ended_at: null })),
  wave: null,
  next: { who: "loomwright", words: "The lane, it is working" },
  holds: null,
  counted_tokens: 1_840_000,
  partial: false,
  progress: [],
  questions: [],
  tell: "ready_working",
  end: null,
  ...over,
});

const lanesPage = (): LanePageView => ({
  lane_run: 9,
  parent_run_id: LIVE_RUN,
  coordinator_session: 731,
  agent: "lw-manager",
  settled: false,
  counts: { total: 2, running: 1, waiting: 0, done: 1, abandoned: 0, stopped: 0 },
  generated_at: ago(0),
  run_started_at: ago(5 * 1440 * MIN),
  lanes: [
    lane("L36", "2026-12-21-shorter-start-up-report", { kernel_state: "done", state: "removed", steps: [], started_at: ago(700 * MIN), ended_at: ago(636 * MIN), tell: "closed", asleep: { total_ms: 0, working_ms: 0 } }),
    lane("L37", "08c-config-check-instruction-files", { slowed: SLOWED, asleep: { total_ms: 437 * MIN, working_ms: 437 * MIN } }),
  ],
  read_error: null,
  lane_states_read: true,
});

async function open(hash: string): Promise<Page> {
  const scene = liveScene();
  scene.runs = scene.runs.map((r) => (r.kind === "run" && r.run_id === LIVE_RUN ? { ...r, slowed: SLOWED } : r));
  const routes = { ...runsRoutes(scene), "GET /loomwright/workspaces/:id/lanes/:run_id": { status: 200, body: { workspace_id: 1, run: lanesPage() } } };
  fixture = await startFixtureKernel({ routes: routes as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  return page;
}

/** Both widths and themes; at each, nothing is wider than the element shown. */
async function shots(page: Page, name: string, testId: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.SLOWED_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const shown = page.getByTestId(testId).first();
  for (const [width, size] of [[1280, "wide"], [820, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 1000 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
      const wide = await shown.evaluate((el) => [el.scrollWidth, el.clientWidth]);
      expect(wide[0], `${name} fits at ${width}px`).toBeLessThanOrEqual(wide[1] as number);
      const file = `${name}-${size}-${theme}.png`;
      await shown.screenshot({ path: dir === undefined ? testInfo.outputPath(file) : join(dir, file), animations: "disabled" });
    }
  }
}

test("Lanes: the lane at work says it, open and folded; its time leaves the sleep out and its details keep the total", async ({}, testInfo) => {
  const page = await open(`#/loomwright/1/lanes?run=${LIVE_RUN}`);
  const l37 = page.locator('[data-testid="lanes-lane"][data-lane="L37"]');
  await expect(l37.getByTestId("loomwright-slowed")).toHaveText(WORDS);
  await expect(l37.getByTestId("lanes-elapsed")).toHaveText("working 1h 12m");
  await expect(l37.getByTestId("lanes-asleep")).toHaveText("7 h 17 min");
  await expect(page.getByTestId("loomwright-slowed")).toHaveCount(1);
  await shots(page, "lane", "lanes-lane", testInfo);
  await l37.getByTestId("lanes-lane-toggle").click();
  await expect(l37.getByTestId("lanes-asleep")).toHaveCount(0);
  await expect(l37.getByTestId("loomwright-slowed")).toHaveText(WORDS);
});

test("Runs: the run's card says it too", async ({}, testInfo) => {
  const page = await open("#/loomwright/1/runs");
  await expect(page.getByTestId("loomwright-run-card").getByTestId("loomwright-slowed")).toHaveText(WORDS);
  await shots(page, "run-card", "loomwright-run-card", testInfo);
});
