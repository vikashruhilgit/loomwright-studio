// The Lanes page around the owner's Stop, in the built app against the fixture kernel, with invented data: every state in
// light and dark, in a wide and a narrow window. Live 2026-12-25 the Stop question split the lane's head over three lines,
// the page said "the kernel took too long to answer" while the stop worked, and then "stalled" with Continue in blue.
// `LANE_STOP_SHOTS=<dir>` writes the pictures.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import type { LaneDetail, LanePageView, LanesOverlapView, LoomwrightWorkspaceResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/studio-sandbox";
const RUN = "automate-2026-12-10-091500";
const STOPPED_AT = "2026-12-10T10:06:00Z";
const SHOTS = process.env.LANE_STOP_SHOTS;
let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
test.afterEach(async () => {
  await app?.close();
  await fixture?.close();
});
const workspace: LoomwrightWorkspaceResponse = {
  workspace_id: 1, path: CHECKOUT, repo: "vikashruhilgit/studio-sandbox", state: "ready", loomwright: { plugin_version: "19.2.0" }, reports: [], signals: [], schedule: null,
  readiness: { running: false, result: null }, catch_up: { plugin_version: "19.2.0", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] }, actions: [], bodies: {}, stale_bodies: {},
};
const steps = (states: readonly string[]): LaneDetail["steps"] =>
  ["Pick", "Plan", "Build", "Heal", "Drain", "Decide", "Merge"].map((name, i) => ({ id: name.toLowerCase(), name, state: states[i] ?? "pending", started_at: null, ended_at: null }));
const lane = (over: Partial<LaneDetail>): LaneDetail => ({
  lane: "L5", kernel_state: "running", state: "running", reason: null, item: ".supervisor/requirements/2026-12-06-090003-search-needs-a-real-end-to-end-run.md", branch: "lw/search-end-to-end-run",
  pr: null, pr_state: null, ci: null, ci_slot: null, started_at: "2026-12-10T09:15:00Z", ended_at: null, steps: steps(["done", "done", "active"]), wave: null, counted_tokens: 182_400, partial: false, holds: null,
  next: { who: "lane", words: "The lane: it is working" },
  progress: [
    { kind: "text", at: "2026-12-10T10:02:00Z", tool: null, text: "Reading the requirement and the search tests.", session: "s-1" },
    { kind: "tool", at: "2026-12-10T10:03:00Z", tool: "Bash", text: "Run the app's tests", session: "s-1" },
    { kind: "text", at: "2026-12-10T10:04:00Z", tool: null, text: "Two tests need a real index. Building one now.", session: "s-1" },
  ],
  questions: [], tell: "working", ...over,
} as LaneDetail);
const overlap: LanesOverlapView = { supported: true, loomwright_version: "19.2.0", repo: "vikashruhilgit/studio-sandbox", scope: { state: "read", lanes: [{ lane: "L5", read: "ok", why: null, base: "main", declared: ["app/src/search/index.ts", "app/e2e/search.spec.ts"], changed: [] }] }, open_prs: { state: "read", open_count: 0, cut: false, prs: [] }, read_at: "2026-12-10T10:05:00Z" };
const ok = (body: unknown) => ({ status: 200, body });
const DETAIL = "lane-remove: refused — L5 — metadata not pushed (local_ahead 1); its _lane-run wrapper was sent TERM and ended";
const READY = { state: "ready", why: null } as const;
const idle = steps(["done", "done", "active"]);
const died = (over: Partial<LaneDetail>): LaneDetail => lane({ kernel_state: "stopped", state: "died", reason: "process exited with no result", steps: idle, tell: "ready", continue: READY, ...over });
const stopped = (over: Partial<LaneDetail> = {}): LaneDetail =>
  died({ owner_stop: { state: "stopped", at: STOPPED_AT, detail: DETAIL, held: true }, next: { who: "owner", words: "You: it stays stopped until you continue it" }, ...over });
const STATES: Readonly<Record<string, LaneDetail>> = {
  normal: lane({}),
  stopped: stopped(),
  // Loomwright did not hold this one, so the coordinator may pick it up.
  checking: stopped({ owner_stop: { state: "stopped", at: STOPPED_AT, detail: DETAIL, held: false }, continue: { state: "coming", why: "The run's coordinator (session 1230) is working now and picks this lane up." }, next: { who: "coordinator", words: "The run's coordinator: it is busy with the run" } }),
  stalled: died({ next: { who: "owner", words: "You, or the run's coordinator: either may continue it" } }),
  question: lane({
    kernel_state: "awaiting_input", state: "awaiting_input", steps: steps(["done", "done", "waiting"]), tell: "waiting_question", next: { who: "owner", words: "You: answer its question" },
    questions: [{ lane: "L5", tool_use_id: "toolu_5", question: "Two lanes both change the search page. Should this one go on at the same time, or wait?", header: null, options: ["Go on", "Wait for L4"], asked_at: null }],
  }),
};

/** The app on L5's block. `now` is what the kernel reads; `stop` answers the owner's Stop and may change it. */
async function open(width: number, theme: "light" | "dark", now: { lane: LaneDetail }, stop: () => Promise<string>): Promise<{ page: Page; l5: Locator }> {
  const view = (): LanePageView => ({
    lane_run: 7, parent_run_id: RUN, coordinator_session: 412, agent: "lw-manager", settled: false,
    counts: { total: 3, running: now.lane.kernel_state === "running" ? 2 : 1, waiting: now.lane.kernel_state === "awaiting_input" ? 1 : 0, done: 1, abandoned: 0, stopped: now.lane.kernel_state === "stopped" ? 1 : 0 },
    generated_at: null, run_started_at: "2026-12-10T07:30:00Z", read_error: null, lane_states_read: true,
    lanes: [now.lane, lane({ lane: "L4", item: ".supervisor/requirements/search-page-keeps-its-filters.md" }), lane({ lane: "L3", item: ".supervisor/requirements/faster-first-search.md", kernel_state: "done", state: null, tell: "closed", ended_at: "2026-12-10T10:19:00Z" })],
  });
  fixture = await startFixtureKernel({
    routes: {
      "GET /status": ok(cannedStatus()), "GET /loomwright/overview": ok({ workspaces: [workspace] }), "GET /loomwright/workspaces/:id": ok(workspace),
      "GET /loomwright/workspaces/:id/lanes/:run_id": () => ok({ workspace_id: 1, run: view() }), "GET /loomwright/workspaces/:id/lanes": ok({ workspace_id: 1, runs: [] }),
      "GET /automate/paused-runs": ok({ runs: [], unreadable: [] }), "GET /loomwright/workspaces/:id/merge-overlap": ok({ workspace_id: 1, run_id: RUN, overlap, reading: false }),
      "POST /loomwright/workspaces/:id/lanes/stop": async () => ok({ ok: true, outcome: { lane: "L5", outcome: await stop(), detail: DETAIL } }),
    } as never,
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
  await page.setViewportSize({ width, height: 1500 });
  await page.evaluate((h) => { window.location.hash = h; }, `#/loomwright/1/lanes?run=${RUN}&lane=L5`);
  await expect(page.getByTestId("lanes-files").first()).toBeVisible();
  return { page, l5: page.locator('[data-testid="lanes-lane"][data-lane="L5"]') };
}

/** What holds in every state: a one-line head, even gaps between the block's parts, nothing past the window's edge. */
async function wellLaidOut(page: Page, l5: Locator, name: string): Promise<void> {
  const head = await l5.getByTestId("lanes-lane-summary").boundingBox();
  expect(head?.height ?? 0, `${name}: the head is one line`).toBeLessThanOrEqual(32);
  const gaps = await l5.evaluate((el) => {
    const parts = [...el.children].flatMap((c) => (c.classList.contains("lanes-lane-body") ? [...c.children] : [c])).map((c) => c.getBoundingClientRect());
    return parts.slice(1).map((r, i) => Math.round(r.top - (parts[i] as DOMRect).bottom));
  });
  expect(new Set(gaps), `${name}: even gaps`).toEqual(new Set([16]));
  const rows = await l5.locator(".lanes-facts > div").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  const perRow = [...new Set(rows)].map((top) => rows.filter((t) => t === top).length);
  expect(new Set(perRow).size, `${name}: no fact alone on a line`).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name}: no sideways scroll`).toBe(true);
  if (SHOTS === undefined) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), animations: "disabled" });
}

for (const width of [1180, 900]) {
  for (const theme of ["light", "dark"] as const) {
    test(`the owner's Stop, from the question to "stopped by you", ${width} ${theme}`, async () => {
      test.setTimeout(90_000);
      const now = { lane: STATES.normal as LaneDetail };
      let release: () => void = () => undefined;
      const { page, l5 } = await open(width, theme, now, async () => {
        // Longer than the app's usual 10 s limit: a stop may take minutes, and that is not a failure.
        await Promise.all([new Promise((r) => setTimeout(r, 11_000)), new Promise<void>((r) => { release = r; })]);
        now.lane = STATES.stopped as LaneDetail;
        return "stopped";
      });
      const shot = (name: string): Promise<void> => wellLaidOut(page, l5, `${name}-${width}-${theme}`);
      await shot("1-normal");
      await l5.getByTestId("lanes-stop-ask").click();
      await expect(l5.getByTestId("lanes-stop-question")).toBeFocused();
      await shot("2-asking");
      await l5.getByTestId("lanes-stop-confirm").click();
      await expect(l5.getByTestId("lanes-stopping")).toBeVisible();
      await page.waitForTimeout(10_500);
      await expect(l5.getByTestId("lanes-stopping")).toBeVisible();
      await expect(page.getByText("took too long")).toHaveCount(0);
      await shot("3-stopping");
      release();
      await expect(l5.getByTestId("lanes-owner-stopped")).toContainText("You stopped L5 at", { timeout: 15_000 });
      await expect(l5.getByText("stalled")).toHaveCount(0);
      await expect(page.getByTestId("lanes-needs-you")).toHaveCount(0);
      await expect(l5.getByTestId("lanes-continue-button")).toHaveAttribute("data-variant", "secondary");
      await shot("4-stopped");
      now.lane = STATES.checking as LaneDetail;
      await expect(l5.getByTestId("lanes-continue-why")).toHaveText("Off while the run is busy.", { timeout: 15_000 });
      const button = await l5.getByTestId("lanes-continue-button").boundingBox();
      const words = await l5.getByTestId("lanes-continue-why").boundingBox();
      expect((words?.x ?? 0) - ((button?.x ?? 0) + (button?.width ?? 0))).toBeGreaterThanOrEqual(8);
      await shot("5-checking");
      now.lane = STATES.stalled as LaneDetail;
      await expect(l5.getByTestId("lanes-stalled")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("lanes-needs-you-lane")).toContainText("L5");
      await expect(l5.getByTestId("lanes-continue-button")).toHaveAttribute("data-variant", "primary");
      await shot("6-stalled");
      now.lane = STATES.question as LaneDetail;
      await expect(l5.getByTestId("loomwright-lane-question")).toBeVisible({ timeout: 15_000 });
      await shot("7-question");
    });

    test(`a Stop that did not work, ${width} ${theme}`, async () => {
      const { page, l5 } = await open(width, theme, { lane: STATES.normal as LaneDetail }, async () => "term_sent");
      await l5.getByTestId("lanes-stop-ask").click();
      await l5.getByTestId("lanes-stop-confirm").click();
      await expect(l5.getByTestId("lanes-stop-said")).toContainText("L5 is still running.");
      await wellLaidOut(page, l5, `8-did-not-stop-${width}-${theme}`);
    });
  }
}
