// D192: the loading system in the built app against the fixture kernel. A quick read shows no loader; a slow one shows a
// skeleton that moves four bars once and rests; a failed one gives way to the error card; a refresh and a return to a tab
// keep the old content; Studio's own start shows the large loader and no skeleton with it; reduced motion, another window
// in front and an overloaded Mac hold everything still. Light and dark, wide and narrow.
// It writes screenshots to the test's output dir, or to `LOADING_SHOTS=<dir>`. Run `npm run build` first.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureAnswer, FixtureKernel, FixtureRequest, FixtureRoute } from "./fixture-kernel";
import { budgetFixture } from "./fixtures/budget";
import { LIVE_RUN, liveScene, runsRoutes } from "./fixtures/runs";
import { BUDGET_TEST_IDS as BUDGET } from "../src/screens/budget/model";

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

/** Launches on a running fixture; the machine reads as idle unless a test says otherwise, so loaders may move. */
async function launch(kernel: FixtureKernel, hash: string): Promise<Page> {
  fixture = kernel;
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await go(page, hash);
  return page;
}

const go = (page: Page, hash: string): Promise<void> =>
  page.evaluate((h) => {
    window.location.hash = h;
  }, hash);

/** A route that waits while `hold()` is on. */
function gate(route: FixtureRoute): { readonly route: FixtureRoute; hold(): void; release(): void } {
  let held: Promise<void> | undefined;
  let open: () => void = () => undefined;
  return {
    route: async (req: FixtureRequest): Promise<FixtureAnswer> => {
      await held;
      return typeof route === "function" ? route(req) : route;
    },
    hold: () => {
      held = new Promise((resolve) => (open = resolve));
    },
    release: () => {
      held = undefined;
      open();
    },
  };
}

/** The loaders' own animations that are running now, by keyframe name. */
const running = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.playState === "running" && /^ld-(film|turn)/.test((a as CSSAnimation).animationName))
      .map((a) => (a as CSSAnimation).animationName),
  );

async function shots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.LOADING_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  for (const [width, size] of [[1280, "wide"], [900, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 1000 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
      // The picture of the state, not of a loader or a colour on its way in.
      await expect.poll(() => page.evaluate(() => document.getAnimations().filter((x) => x.playState === "running" && (x instanceof CSSTransition || (x as CSSAnimation).animationName === "ld-in")).length)).toBe(0);
      const [scroll, client] = await page.locator(".content").evaluate((el) => [el.scrollWidth, el.clientWidth]);
      expect(scroll, `${name} fits at ${width}px`).toBeLessThanOrEqual(client as number);
      const file = `${name}-${size}-${theme}.png`;
      await page.screenshot({ path: dir === undefined ? testInfo.outputPath(file) : join(dir, file) });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test("a slow read: a skeleton where the content lands, four bars move once and rest, then words and a way out", async ({}, testInfo) => {
  test.setTimeout(90_000);
  const fx = budgetFixture();
  fx.holdUsage();
  const kernel = await startFixtureKernel(fx.options);
  fx.attach(kernel);
  const page = await launch(kernel, "#/budget");
  const loading = page.getByTestId(BUDGET.loading);
  await expect(loading).toBeVisible();
  await expect(loading.locator(".ld-bar[data-move]")).toHaveCount(4);
  expect((await running(page)).filter((n) => n.startsWith("ld-turn")).length).toBeLessThanOrEqual(8); // two panes a bar
  await expect(loading).toHaveCSS("opacity", "1");
  await shots(page, "slow-skeleton", testInfo);
  // All at rest well before the words arrive.
  await expect.poll(() => running(page), { timeout: 5_000 }).toEqual([]);
  await expect(loading).toContainText("5 s", { timeout: 8_000 });
  await expect(loading.getByRole("button")).toHaveCount(0);
  fx.releaseUsage();
  await expect(page.getByTestId(BUDGET.dayTable)).toBeVisible();
  await expect(loading).toHaveCount(0);
});

test("a read that may take a minute: at 15 seconds it offers Try again and Stop waiting", async ({}, testInfo) => {
  test.setTimeout(90_000);
  const routes = runsRoutes(liveScene());
  let reads = 0;
  const lanes = (): Promise<FixtureAnswer> => {
    reads += 1;
    return new Promise(() => undefined);
  };
  const kernel = await startFixtureKernel({ routes: { ...routes, "GET /loomwright/workspaces/:id/lanes/:run_id": lanes } as never });
  const page = await launch(kernel, `#/loomwright/1/lanes?run=${LIVE_RUN}`);
  const state = page.getByTestId("lanes-state");
  await expect(state).toBeVisible();
  await expect(state.getByRole("button", { name: "Stop waiting" })).toBeVisible({ timeout: 25_000 });
  await shots(page, "slow-way-out", testInfo);
  await expect.poll(() => running(page), { timeout: 8_000 }).toEqual([]);
  const before = reads;
  await state.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => reads).toBeGreaterThan(before);
  await expect(state.getByRole("button")).toHaveCount(0);
});

test("a quick read never shows a loader", async () => {
  const fx = budgetFixture();
  const kernel = await startFixtureKernel(fx.options);
  fx.attach(kernel);
  const page = await launch(kernel, "#/chat");
  // From here, every frame records how visible any skeleton is.
  await page.evaluate(() => {
    const w = window as unknown as { __most: number };
    w.__most = 0;
    const look = (): void => {
      for (const el of document.querySelectorAll<HTMLElement>(".content .ld-area, .content .ld-screen")) w.__most = Math.max(w.__most, Number(getComputedStyle(el).opacity));
      requestAnimationFrame(look);
    };
    look();
  });
  await go(page, "#/budget");
  const started = Date.now();
  await expect(page.getByTestId(BUDGET.dayTable)).toBeVisible();
  const took = Date.now() - started;
  const most = await page.evaluate(() => (window as unknown as { __most: number }).__most);
  // On a machine too busy to answer in 0.2 s the read was not a quick one: nothing to say about it.
  test.skip(took > 180, `the read took ${took} ms here`);
  expect(most).toBe(0);
});

test("a failed read: the loader gives way to the error card, and nothing keeps loading", async ({}, testInfo) => {
  const fx = budgetFixture();
  fx.failUsage(true);
  const kernel = await startFixtureKernel(fx.options);
  fx.attach(kernel);
  const page = await launch(kernel, "#/budget");
  await expect(page.getByTestId(BUDGET.error)).toBeVisible();
  await expect(page.locator(".content [data-loading]")).toHaveCount(0);
  await shots(page, "failed", testInfo);
});

test("Loomwright: no false empty line while the runs are read, and a return to the tab keeps the last reading and says so", async ({}, testInfo) => {
  const routes = runsRoutes(liveScene());
  const runs = gate(routes["GET /loomwright/workspaces/:id/automate-runs"] as FixtureRoute);
  runs.hold();
  const kernel = await startFixtureKernel({ routes: { ...routes, "GET /loomwright/workspaces/:id/automate-runs": runs.route } as never });
  const page = await launch(kernel, "#/loomwright/1/runs");
  const state = page.getByTestId("loomwright-automate-runs-state");
  await expect(state).toBeVisible();
  await expect(state.locator(".ld-bar").first()).toBeVisible();
  await expect(page.getByTestId("loomwright-runs-idle")).toHaveCount(0);
  await shots(page, "runs-first-load", testInfo);
  runs.release();
  await expect(page.getByTestId("loomwright-run-card")).toHaveCount(1);
  await expect(state).toHaveCount(0);

  await go(page, "#/loomwright/1/lanes");
  await expect(page.getByTestId("loomwright-panel-lanes")).toBeVisible();
  runs.hold();
  await go(page, "#/loomwright/1/runs");
  await expect(page.getByTestId("loomwright-run-card")).toHaveCount(1);
  await expect(state).toHaveCount(0);
  const earlier = page.getByTestId("loomwright-earlier-reading");
  await expect(earlier).toContainText("Showing what was read at");
  // The note is laid over the page: the content is where it was.
  const before = await page.getByTestId("loomwright-run-card").boundingBox();
  await shots(page, "runs-return", testInfo);
  runs.release();
  await expect(earlier).toHaveCount(0);
  const after = await page.getByTestId("loomwright-run-card").boundingBox();
  expect(after?.y).toBe(before?.y);
});

test("Loomwright: the shared item list loads without a guess on both tabs, and a return to Requirements keeps it and says so", async ({}, testInfo) => {
  const routes = runsRoutes(liveScene());
  const files = gate(routes["GET /loomwright/workspaces/:id/requirements"] as FixtureRoute);
  files.hold();
  const kernel = await startFixtureKernel({ routes: { ...routes, "GET /loomwright/workspaces/:id/requirements": files.route } as never });
  const page = await launch(kernel, "#/loomwright/1/runs");
  // Runs: the run is known, its items are not yet, so Ready to start loads and gives no count.
  await expect(page.getByTestId("loomwright-run-card")).toHaveCount(1);
  await expect(page.getByTestId("loomwright-runs-items-state").locator(".ld-bar").first()).toBeVisible();
  await expect(page.getByTestId("loomwright-runs-ready")).not.toContainText("Every open item");
  await expect(page.getByTestId("loomwright-runs-filter-ready")).toHaveText("Ready to start");
  await page.getByTestId("loomwright-runs-filter-ready").click();
  await shots(page, "runs-items-loading", testInfo);

  await go(page, "#/loomwright/1/requirements");
  const state = page.getByTestId("lw-req-state");
  await expect(state.locator(".ld-bar").first()).toBeVisible();
  await expect(page.getByTestId("lw-req-filter")).toHaveCount(0);
  await shots(page, "requirements-first-load", testInfo);
  files.release();
  await expect(page.getByTestId("lw-req-ready")).toBeVisible();
  await expect(state).toHaveCount(0);
  const counts = await page.getByTestId("lw-req-filter").innerText();

  await go(page, "#/loomwright/1/lanes");
  await expect(page.getByTestId("loomwright-panel-lanes")).toBeVisible();
  files.hold();
  await go(page, "#/loomwright/1/requirements");
  const earlier = page.getByTestId("loomwright-earlier-reading");
  await expect(earlier).toContainText("Showing what was read at");
  await expect(page.getByTestId("lw-req-ready")).toBeVisible();
  expect(await page.getByTestId("lw-req-filter").innerText()).toBe(counts);
  await shots(page, "requirements-return", testInfo);
  files.release();
  await expect(earlier).toHaveCount(0);
  expect(await page.getByTestId("lw-req-filter").innerText()).toBe(counts);
});

test("Studio starting: the large loader alone, light running clockwise from one theme's strip, then the screen", async ({}, testInfo) => {
  const status = gate({ status: 200, body: cannedStatus() });
  status.hold();
  const kernel = await startFixtureKernel({ routes: { "GET /status": status.route } });
  const page = await launch(kernel, "#/budget");
  const start = page.getByTestId("studio-starting");
  await expect(start).toBeVisible();
  await expect(start).toContainText("Connecting to the kernel");
  // The way out's row is kept before its buttons show, so their arrival moves nothing.
  await expect(start.getByRole("button")).toHaveCount(0);
  expect((await start.locator(".ld-way").boundingBox())?.height ?? 0).toBeGreaterThan(0);
  // Never both in one area: every skeleton in the page is out of sight.
  for (const bar of await page.locator(".content .ld-bar").all()) await expect(bar).toBeHidden();
  expect((await running(page)).filter((n) => n.startsWith("ld-turn"))).toEqual([]);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await expect(page.locator(".ld-strip")).toHaveCSS("background-image", /running-light/);
  await shots(page, "app-start", testInfo);
  await expect(page.locator(".ld-strip")).toHaveCSS("background-image", /running-dark/);
  status.release();
  await expect(start).toHaveCount(0);
  await expect(page.getByTestId(BUDGET.screen)).toBeVisible();
});

test("everything holds still under reduced motion, behind another window, and on an overloaded Mac", async ({}, testInfo) => {
  const fx = budgetFixture();
  fx.holdUsage();
  const load = { load1: 12 };
  const kernel = await startFixtureKernel({
    ...fx.options,
    routes: { ...fx.options.routes, "GET /health/summary": () => ({ status: 200, body: { summary: { at: "2026-12-24T10:00:00Z", load1: load.load1, cpus: 12, swap_used_mb: 0, pressure: "normal", warnings: [] } } }) },
  });
  fx.attach(kernel);
  const page = await launch(kernel, "#/chat");
  const mode = (): Promise<string | undefined> => page.evaluate(() => document.documentElement.dataset.loaders);
  const reopen = async (): Promise<void> => {
    await go(page, "#/chat");
    await expect(page.getByTestId(BUDGET.loading)).toHaveCount(0);
    await go(page, "#/budget");
    await expect(page.getByTestId(BUDGET.loading)).toBeVisible();
  };
  await expect.poll(mode).toBe("play");
  await reopen();
  await expect.poll(async () => (await running(page)).length, { intervals: [50] }).toBeGreaterThan(0);

  await page.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event("blur"));
  });
  expect(await mode()).toBe("paused");
  expect(await running(page)).toEqual([]);
  await page.evaluate(() => {
    document.hasFocus = () => true;
    window.dispatchEvent(new Event("focus"));
  });

  await page.emulateMedia({ reducedMotion: "reduce" });
  await reopen();
  await expect(page.getByTestId(BUDGET.loading)).toHaveCSS("opacity", "1");
  expect(await running(page)).toEqual([]);
  await shots(page, "reduced-motion", testInfo);
  await page.emulateMedia({ reducedMotion: "no-preference" });

  // The Dock's own reading, on its own 15-second beat.
  load.load1 = 40;
  await expect.poll(mode, { timeout: 20_000 }).toBe("still");
  await reopen();
  expect(await running(page)).toEqual([]);
});

test("the overview's Running now row: a loader in the link's place, then the link with nothing moved; a failed read says so; no lane working is said", async ({}, testInfo) => {
  const run = { lane_run: 1, parent_run_id: LIVE_RUN, coordinator_session: 1, agent: "lw-manager", settled: false, coordinator_tokens: 0, lane_tokens: 0, lanes: [], questions: [], read_error: null, not_cli_login: [], last_stop: null };
  const scene = runsRoutes(liveScene()) as unknown as Record<string, FixtureRoute>;
  const steps = ["Pick", "Plan", "Build", "Heal", "Drain", "Decide", "Merge"].map((name) => ({ id: name.toLowerCase(), name, state: "done", started_at: null, ended_at: null }));
  const lane = { lane: "L1", kernel_state: "done", state: "removed", reason: null, item: ".supervisor/requirements/wave/note-wording.md", branch: "lw/note-wording", pr: null, pr_state: null, ci: null, ci_slot: null, started_at: "2026-12-24T09:15:00Z", ended_at: "2026-12-24T09:55:00Z", steps, wave: null, counted_tokens: 182_400, partial: false, holds: null, progress: [], questions: [], tell: "closed" };
  const idle = { ...run, counts: { total: 1, running: 0, waiting: 0, done: 1, abandoned: 0, stopped: 0 }, generated_at: null, run_started_at: "2026-12-24T09:10:00Z", lanes: [lane], lane_states_read: true };
  const read = { fails: true };
  const lanes = gate(() => (read.fails ? { status: 500, body: { error: "read_failed", message: "no" } } : { status: 200, body: { workspace_id: 1, runs: [run] } }));
  lanes.hold();
  const one = scene["GET /loomwright/workspaces/:id"];
  const workspace = (typeof one === "function" ? await one({ params: { id: 1 } } as never) : one)?.body as object;
  const kernel = await startFixtureKernel({
    routes: {
      ...scene,
      "GET /loomwright/overview": { status: 200, body: { workspaces: [{ ...workspace, running: { loomwright: { state: "live", run_ids: [LIVE_RUN] }, sessions: [] } }] } },
      "GET /loomwright/workspaces/:id/lanes": lanes.route,
      "GET /loomwright/workspaces/:id/lanes/:run_id": { status: 200, body: { workspace_id: 1, run: idle } },
    } as never,
  });
  const page = await launch(kernel, "#/loomwright");
  const row = page.getByTestId("loomwright-running-run");
  const reading = page.getByTestId("loomwright-running-lanes-reading");
  await expect(reading.locator(".ld")).toBeVisible();
  await expect(reading.getByRole("status")).toHaveText("Reading lanes…");
  expect((await running(page)).length).toBeLessThanOrEqual(1);
  const box = { row: await row.boundingBox(), spot: await reading.boundingBox() };
  await shots(page, "lanes-link-reading", testInfo);

  lanes.release();
  await expect(page.getByTestId("loomwright-running-lanes-failed")).toHaveText("Lanes can't be read");
  await expect(reading).toHaveCount(0);
  await shots(page, "lanes-link-failed", testInfo);

  read.fails = false;
  await go(page, "#/chat");
  await go(page, "#/loomwright");
  const link = page.getByTestId("loomwright-running-lanes-link");
  await expect(link).toBeVisible();
  // The loader held the link's exact room.
  expect(await row.boundingBox()).toEqual(box.row);
  expect(await link.boundingBox()).toEqual(box.spot);
  await link.click();
  await expect(page.getByTestId("lanes-idle")).toBeInViewport();
  await expect(page.getByTestId("lanes-idle")).toContainText("No lane is working right now.");
  await shots(page, "lanes-none-working", testInfo);
});
