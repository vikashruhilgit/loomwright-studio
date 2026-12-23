// D118 in the built app against the fixture kernel: the Lanes page of a per-PR run (`wave: off`, a rolling lane pool)
// and of a wave run (the live run is one). A per-PR run says its lane PRs merge on their own, reads Loomwright's last
// fill as "Running K of N lanes" with one line per slot that runs no lane, shows no wave line, and says who acts next
// on each lane; a wave run keeps its wave line without "being worked now" and shows no count Loomwright did not give.
// It writes the per-PR page's light and dark screenshots: to the test's output dir, or to `LANES_SHOTS=<dir>`. Run
// `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from `LanesTab.tsx`.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { LaneDetail, LanePageView, LoomwrightWorkspaceResponse, PausedRunsResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/studio-sandbox";
const RUN = "automate-2026-12-17-090000";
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
  repo: "vikashruhilgit/studio-sandbox",
  state: "ready",
  loomwright: { plugin_version: "18.13.1" },
  reports: [],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: { plugin_version: "18.13.1", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] },
  actions: [],
  bodies: {},
  stale_bodies: {},
};

const steps = (states: readonly string[]): LaneDetail["steps"] =>
  ["Pick", "Plan", "Build", "Heal", "Drain", "Decide", "Merge"].map((name, i) => ({ id: name.toLowerCase(), name, state: states[i] ?? "pending", started_at: null, ended_at: null }));

function lane(over: Partial<LaneDetail>): LaneDetail {
  return {
    lane: "L1",
    kernel_state: "running",
    state: "running",
    reason: null,
    item: ".supervisor/requirements/wave/a.md",
    branch: "lw/item-a",
    pr: null,
    pr_state: null,
    ci: null,
    ci_slot: null,
    started_at: "2026-12-10T09:15:00Z",
    ended_at: null,
    steps: steps(["done", "active"]),
    wave: { wave: 2, state: "working", pr: null, branch: null },
    counted_tokens: 182_400,
    partial: false,
    holds: null,
    progress: [
      { kind: "text", at: "2026-12-10T10:02:00Z", tool: null, text: "Reading the requirement.", session: "s-1" },
      { kind: "tool", at: "2026-12-10T10:03:00Z", tool: "Bash", text: "Run the app's tests", session: "s-1" },
    ],
    questions: [],
    tell: "working",
    ...over,
  };
}

const PR = (n: number): string => `https://github.com/vikashruhilgit/studio-sandbox/pull/${n}`;

/** A per-PR run of `--parallel 3`: L1 working, L2 parked on its own PR for the owner, L3 merged and closing out. */
const perPr: LanePageView = {
  lane_run: 9,
  parent_run_id: RUN,
  coordinator_session: 512,
  agent: "lw-manager",
  settled: false,
  counts: { total: 3, running: 1, waiting: 1, done: 0, abandoned: 0, stopped: 1 },
  generated_at: "2026-12-17T09:04:00Z",
  run_started_at: "2026-12-17T09:00:00Z",
  mode: "per_pr",
  fill: {
    at: "2026-12-17T09:01:00Z",
    running: 1,
    max: 3,
    slots: [
      { slot: 2, kind: "owner_card", text: "L2's PR #202 waits for your merge", fixable: true, fix: "review and merge PR #202", item: ".supervisor/requirements/pool/b.md", lane: "L2" },
      { slot: 3, kind: "same_files", text: "pool/d.md shares app/src/screens/loomwright/LanesTab.tsx with L1", fixable: false, fix: "L1 merges", item: ".supervisor/requirements/pool/d.md", lane: null },
    ],
  },
  lanes: [
    lane({ lane: "L1", wave: null, pr: PR(201), pr_state: "OPEN", ci: "pending", next: { who: "loomwright", words: "The lane: it is working" } }),
    lane({ lane: "L2", kernel_state: "stopped", state: "awaiting_merge", item: ".supervisor/requirements/pool/b.md", wave: null, pr: PR(202), pr_state: "OPEN", ci: "green", steps: steps(["done", "done", "done", "done", "done", "done", "waiting"]), tell: "ready", next: { who: "owner", words: "You: review and merge its PR" } }),
    lane({ lane: "L3", kernel_state: "stopped", state: "merged", item: ".supervisor/requirements/pool/c.md", wave: null, pr: PR(203), pr_state: "MERGED", steps: steps(["done", "done", "done", "done", "done", "done", "done"]), tell: "closed", next: { who: "coordinator", words: "Loomwright's coordinator: it closes the lane out and fills the free slot" } }),
  ],
  read_error: null,
  lane_states_read: true,
};

/** A wave run (the live run's shape): wave 1 built and open, wave 2's lane still working; Loomwright reports no fill. */
const waveRun: LanePageView = {
  ...perPr,
  mode: "wave",
  fill: null,
  lanes: [
    lane({ lane: "L1", kernel_state: "stopped", state: "ready_for_release", wave: { wave: 1, state: "open", pr: PR(300), branch: "wave/run-w1" }, pr: PR(301), pr_state: "OPEN", tell: "ready", next: { who: "coordinator", words: "Loomwright's coordinator: it builds the wave PR once the wave's lanes are ready" } }),
    lane({ lane: "L2", wave: { wave: 2, state: "working", pr: null, branch: null }, next: { who: "loomwright", words: "The lane: it is working" } }),
  ],
};

const ok = (body: unknown) => ({ status: 200, body });

async function open(run: LanePageView): Promise<Page> {
  const parked: PausedRunsResponse = { runs: [], unreadable: [] };
  fixture = await startFixtureKernel({
    routes: {
      "GET /status": ok(cannedStatus()),
      "GET /loomwright/overview": ok({ workspaces: [workspace] }),
      "GET /loomwright/workspaces/:id": ok(workspace),
      "GET /loomwright/workspaces/:id/lanes/:run_id": ok({ workspace_id: 1, run }),
      "GET /loomwright/workspaces/:id/lanes": ok({ workspace_id: 1, runs: [] }),
      "GET /automate/paused-runs": ok(parked),
    } as never,
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 2000 });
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
    const file = `lanes-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.screenshot({ path, fullPage: true, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("Lanes, per-PR run: running K of N with each free slot's reason, who acts next per lane, and no wave line", async ({}, testInfo) => {
  const page = await open(perPr);
  const pool = page.getByTestId("lanes-pool");
  await expect(pool.getByTestId("lanes-mode")).toHaveText("Each lane's PR merges on its own: this run builds no wave PR.");
  await expect(pool.getByTestId("lanes-fill")).toContainText("Running 1 of 3 lanes");
  await expect(pool.getByTestId("lanes-fill-slot")).toHaveText([
    "Slot 2: L2's PR #202 waits for your merge (you can free it: review and merge PR #202)",
    "Slot 3: pool/d.md shares app/src/screens/loomwright/LanesTab.tsx with L1 (clears when: L1 merges)",
  ]);
  const lanes = page.getByTestId("lanes-lane");
  await expect(lanes).toHaveCount(3);
  await expect(page.getByTestId("lanes-wave")).toHaveCount(0);
  const lane = (name: string) => page.locator(`[data-testid="lanes-lane"][data-lane="${name}"]`);
  await expect(lane("L1").getByTestId("lanes-next")).toHaveText("The lane: it is working");
  await expect(lane("L2").getByTestId("lanes-next")).toHaveAttribute("data-who", "owner");
  await lane("L3").getByRole("button", { name: "Show L3 in full" }).click();
  await expect(lane("L3").getByTestId("lanes-next")).toHaveText("Loomwright's coordinator: it closes the lane out and fills the free slot");
  await expect(page.getByText(/being worked now/)).toHaveCount(0);
  await screenshots(page, "per-pr", testInfo);
});

test("Lanes, wave run: the wave line stays, without 'being worked now', and no count Loomwright did not give", async ({}, testInfo) => {
  const page = await open(waveRun);
  const lanes = page.getByTestId("lanes-lane");
  const l1 = page.locator('[data-testid="lanes-lane"][data-lane="L1"]');
  const l2 = page.locator('[data-testid="lanes-lane"][data-lane="L2"]');
  await expect(lanes).toHaveCount(2);
  await expect(l1.getByTestId("lanes-wave")).toContainText("Wave 1 (open)", { useInnerText: true });
  await expect(l2.getByTestId("lanes-wave")).toHaveText("Wave 2, whose PR is not built yet");
  await expect(l1.getByTestId("lanes-next")).toHaveText("Loomwright's coordinator: it builds the wave PR once the wave's lanes are ready");
  await expect(page.getByTestId("lanes-pool")).toHaveCount(0);
  await expect(page.getByText(/being worked now/)).toHaveCount(0);
  await screenshots(page, "wave", testInfo);
});
