// The Lanes page in the built app against the fixture kernel: a parallel run whose wave 1 lanes are finished (done,
// abandoned, merged) above wave 2's live ones. Each finished lane is one line until the owner opens it; the parked, the
// questioned and the running lanes stay full, and a running lane's "Tell this lane" says it can be told once it parks.
// It writes the page's light and dark screenshots: to the test's output dir, or to `LANES_SHOTS=<dir>`. Run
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
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/studio-sandbox";
const RUN = "automate-2026-12-10-091500";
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

const done = (n: number, file: string, pr: number, state: LaneDetail["kernel_state"], lw: string, prState: string | null): LaneDetail =>
  lane({
    lane: `L${n}`,
    kernel_state: state,
    state: lw,
    item: `.supervisor/requirements/wave/${file}`,
    branch: `lw/${file.replace(/\.md$/, "")}`,
    pr: prState === null ? null : `https://github.com/vikashruhilgit/studio-sandbox/pull/${pr}`,
    pr_state: prState,
    ended_at: "2026-12-10T08:40:00Z",
    steps: steps(["done", "done", "done", "done", "done", "done", "done"]),
    wave: { wave: 1, state: "merged", pr: "https://github.com/vikashruhilgit/studio-sandbox/pull/120", branch: "lw/automate/w1" },
    tell: "closed",
  });

const run: LanePageView = {
  lane_run: 7,
  parent_run_id: RUN,
  coordinator_session: 412,
  agent: "lw-manager",
  settled: false,
  counts: { total: 6, running: 1, waiting: 1, done: 2, abandoned: 1, stopped: 1 },
  generated_at: "2026-12-10T10:04:00Z",
  run_started_at: "2026-12-10T07:30:00Z",
  lanes: [
    done(1, "lanes-collapse.md", 121, "done", "removed", "MERGED"),
    done(2, "note-wording.md", 122, "done", "removed", "MERGED"),
    done(3, "dark-contrast.md", 0, "abandoned", "abandoned", null),
    lane({
      lane: "L4",
      kernel_state: "awaiting_input",
      state: "awaiting_input",
      item: ".supervisor/requirements/wave/queue-order.md",
      questions: [{ lane: "L4", tool_use_id: "toolu_4", question: "Two plans touch RunQueue.tsx. Go on in parallel?", header: "AUT-OVERLAP", options: ["Continue", "Stop here"], asked_at: null }],
      steps: steps(["done", "waiting"]),
      tell: "waiting_question",
    }),
    lane({ lane: "L5", item: ".supervisor/requirements/wave/lane-tell.md", pr: "https://github.com/vikashruhilgit/studio-sandbox/pull/125", pr_state: "OPEN", ci: "pending", steps: steps(["done", "done", "active"]) }),
    lane({ lane: "L6", kernel_state: "stopped", state: "parked", item: ".supervisor/requirements/wave/settings-copy.md", steps: steps(["done", "done", "held"]), tell: "ready" }),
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
    "GET /loomwright/workspaces/:id/lanes": ok({ workspace_id: 1, runs: [listed(RUN, false, run.lanes.length), listed("automate-2026-12-08-143000", true, 4)] }),
    "GET /automate/paused-runs": ok(parked),
  };
}

function listed(id: string, settled: boolean, n: number) {
  return { lane_run: settled ? 2 : 1, parent_run_id: id, coordinator_session: 339, agent: "lw-manager", settled, coordinator_tokens: 0, lane_tokens: 0, lanes: Array.from({ length: n }, (_, i) => ({ lane: `L${i + 1}`, item: null, state: "done", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false })), questions: [], read_error: null, not_cli_login: [], last_stop: null };
}

async function open(hash = `#/loomwright/1/lanes?run=${RUN}`): Promise<Page> {
  fixture = await startFixtureKernel({ routes: routes() as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 2500 });
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, hash);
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

test("Lanes: Working first puts what waits on you and what runs above the finished lanes, each one line that opens to the full block", async ({}, testInfo) => {
  const page = await open();
  const lanes = page.getByTestId("lanes-lane");
  const byName = (name: string) => page.locator(`[data-testid="lanes-lane"][data-lane="${name}"]`);
  await expect(lanes).toHaveCount(6);
  // Working first (the default): L4's question, L5 running, L6 parked, then done newest first, then abandoned.
  await expect(page.getByTestId("lanes-sort")).toHaveValue("working");
  await expect.poll(() => lanes.evaluateAll((els) => els.map((el) => el.getAttribute("data-lane")))).toEqual(["L4", "L5", "L6", "L2", "L1", "L3"]);
  for (const [name, collapsed] of [["L1", true], ["L2", true], ["L3", true], ["L4", false], ["L5", false], ["L6", false]] as const) {
    if (collapsed) await expect(byName(name)).toHaveAttribute("data-collapsed", "true");
    else await expect(byName(name)).not.toHaveAttribute("data-collapsed", "true");
  }
  // innerText: the visible words (the PR link's Copy control has a hidden tooltip).
  await expect(byName("L1").getByTestId("lanes-lane-summary")).toContainText("PR #121 MERGED", { useInnerText: true });
  await expect(byName("L1").getByTestId("lanes-progress")).toHaveCount(0);
  // A running lane can't be told now; Loomwright refuses a note to a live session (lane_running), so the box says so.
  await expect(byName("L5").getByTestId("lanes-tell-status")).toHaveText("You can write to it once it pauses. This Loomwright can't pass a note to a working lane, so its PR may merge first.");
  await expect(byName("L6").getByTestId("lanes-tell")).toHaveAttribute("data-tell", "ready");
  await screenshots(page, "collapsed", testInfo);

  await byName("L1").getByRole("button", { name: "Show L1 in full" }).click();
  await expect(byName("L1")).not.toHaveAttribute("data-collapsed", "true");
  await expect(byName("L1").getByTestId("lanes-progress")).toBeVisible();
  await expect(byName("L2")).toHaveAttribute("data-collapsed", "true");
  await screenshots(page, "one-opened", testInfo);
});

test("Lanes with no run picked: Running now lists each working lane one click from its block; finished runs under History", async ({}, testInfo) => {
  const page = await open("#/loomwright/1/lanes");
  const now = page.getByTestId("lanes-now");
  await expect(now.getByTestId("lanes-now-lane")).toHaveCount(3);
  await expect(page.getByTestId("lanes-history-run")).toHaveText("automate-2026-12-08-143000 4 lanes, finished");
  await screenshots(page, "running-now", testInfo);
  const first = now.getByTestId("lanes-now-lane").first();
  const name = await first.getAttribute("data-lane");
  await first.getByTestId("lanes-now-open").click();
  await expect(page.locator(`[data-testid="lanes-lane"][data-lane="${name}"]`)).toHaveAttribute("data-focused", "true");
});

// D116 (2026-12-16 live case): the owner typed a note to L19 while the page read the lanes again under load; a read that
// came back with the lane's state unreadable turned its box off, the focused box lost focus, and the next keys went to
// the window's shortcuts (`/` opened the palette). The box keeps its focus and its text across a read that changes
// whether the lane can be told; only Send follows the kernel's `tell`.
test("Tell this lane: the note box keeps focus and keys across a lane read that turns the lane untellable", async () => {
  let unreadable = false;
  fixture = await startFixtureKernel({
    routes: {
      ...routes(),
      "GET /loomwright/workspaces/:id/lanes/:run_id": () =>
        ok({ workspace_id: 1, run: unreadable ? { ...run, lane_states_read: false, lanes: run.lanes.map((l) => ({ ...l, kernel_state: null, tell: "closed" })) } : run }),
    } as never,
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#/loomwright/1/lanes?run=${RUN}&lane=L6`);
  const l6 = page.locator('[data-testid="lanes-lane"][data-lane="L6"]');
  const box = l6.getByTestId("lanes-tell-text");
  await expect(l6.getByTestId("lanes-tell")).toHaveAttribute("data-tell", "ready");
  await box.click();
  await page.keyboard.type("Merge origin/main ");
  unreadable = true;
  await expect(l6.getByTestId("lanes-tell")).toHaveAttribute("data-tell", "closed", { timeout: 10_000 });
  await page.keyboard.type("/and renumber");
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("Merge origin/main /and renumber");
  await expect(page.getByTestId("command-palette")).toBeHidden();
  await expect(l6.getByTestId("lanes-tell-send")).toBeDisabled();
});

// D123 (2026-12-17 live case): coordinator 714 was killed after delivering L21's answer, and the relaunched L21 died
// with it. The Lanes tab read "L21 stopped · Step: Decide · result: success" with no control, and the Manager told the
// owner to run a CLI command. A stalled lane now reads "stalled" with why, and Continue wakes the run's coordinator
// once, through the kernel: the second read says a resume is coming and the button stays off.
test("Continue on a stalled lane: says why it stalled, sends one wake, and is off while that wake is coming", async ({}, testInfo) => {
  let woken = false;
  const stalled = lane({
    lane: "L21",
    kernel_state: "stopped",
    state: "stalled",
    reason: "process gone after answer toolu_019a written 03:09:27Z, no resumed process",
    item: ".supervisor/requirements/wave/settings-copy.md",
    steps: steps(["done", "done", "done", "done", "done", "active"]),
    progress: [{ kind: "text", at: "2026-12-10T10:02:00Z", tool: null, text: "result: success", session: "s-21" }],
    tell: "ready",
  });
  const page_ = (): LanePageView => ({
    ...run,
    lanes: [{ ...stalled, continue: woken ? { state: "coming", why: "A resume of this run is queued; it picks this lane up." } : { state: "ready", why: null } }],
  });
  fixture = await startFixtureKernel({
    routes: {
      ...routes(),
      "GET /loomwright/workspaces/:id/lanes/:run_id": () => ok({ workspace_id: 1, run: page_() }),
      "POST /loomwright/workspaces/:id/lanes/continue": (req: FixtureRequest) => {
        expect(req.body).toEqual({ parent_run_id: RUN, lane: "L21" });
        woken = true;
        return ok({ ok: true, outcome: "queued", queue_id: 15461, lane: "L21" });
      },
    } as never,
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1400 });
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#/loomwright/1/lanes?run=${RUN}`);
  const l21 = page.locator('[data-testid="lanes-lane"][data-lane="L21"]');
  await expect(l21.getByTestId("lanes-stalled")).toContainText("L21 ended before it finished.");
  await expect(l21.getByTestId("lanes-reason")).toHaveText("Loomwright says: process gone after answer toolu_019a written 03:09:27Z, no resumed process");
  await expect(l21).not.toContainText("stopped");
  await expect(l21.getByTestId("lanes-continue")).toHaveAttribute("data-state", "ready");
  await screenshots(page, "stalled", testInfo);

  await l21.getByTestId("lanes-continue-button").click();
  await expect(l21.getByTestId("lanes-continue-said")).toHaveText("Continuing L21: the run's coordinator was woken and picks it up.");
  await expect(l21.getByTestId("lanes-continue")).toHaveAttribute("data-state", "coming", { timeout: 10_000 });
  await expect(l21.getByTestId("lanes-continue-button")).toBeDisabled();
  expect(fixture.requests.filter((r) => r.method === "POST" && r.path.endsWith("/lanes/continue"))).toHaveLength(1);
});
