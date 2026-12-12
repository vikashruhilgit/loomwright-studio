// A lane held before it writes code (`scope_hold`) in the built app against the fixture kernel: from Loomwright 18.15.0
// its Lanes block shows Loomwright's own question (here L6's LP-SCOPE widening, the hold seen live 2026-12-10 13:23Z
// on run automate-2026-12-09-005520) with its options as buttons, and the same question is an Approvals card the kernel
// holds, with no note (a scope decision carries none). On an older Loomwright the hold reads read-only and says what
// Studio needs. It writes light and dark screenshots: to the test's output dir, or to `SCOPE_SHOTS=<dir>`. Run
// `npm run build` first. Fake data only (no real kernel).
//
// The e2e project has no `jsx`, so the test ids below are repeated from `LaneRuns.tsx` and `QuestionCard.tsx`.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { Approval, LaneDetail, LanePageView, LaneQuestion, LoomwrightWorkspaceResponse, PausedRunsResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/studio-sandbox";
const RUN = "automate-2026-12-09-005520";
const AT = "2026-12-10T13:23:05Z";
const THEMES = ["light", "dark"] as const;
const LP_SCOPE_TEXT = "L6 (28m-lane-scope-card.md) plans files outside its Touches: app/src/screens/loomwright/LaneRuns.tsx app/src/api/contract.ts. Extend its Touches to cover them, revise the plan to stay inside them, or stop this item?";
const OPTIONS = ["Extend Touches", "Revise plan", "Stop"];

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
  loomwright: { plugin_version: "18.16.1" },
  reports: [],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: { plugin_version: "18.16.1", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] },
  actions: [],
  bodies: {},
  stale_bodies: {},
};

const steps = (states: readonly string[]): LaneDetail["steps"] =>
  ["Pick", "Plan", "Build", "Heal", "Drain", "Decide", "Merge"].map((name, i) => ({ id: name.toLowerCase(), name, state: states[i] ?? "pending", started_at: null, ended_at: null }));

const hold = (answerable: boolean): LaneQuestion => ({
  lane: "L6",
  tool_use_id: "scope_hold",
  question: LP_SCOPE_TEXT,
  header: "LP-SCOPE",
  options: OPTIONS,
  asked_at: AT,
  scope: { gate: "LP-SCOPE", answerable, waits_for: null, check: ["clear", "widening — app/src/screens/loomwright/LaneRuns.tsx", "widening — app/src/api/contract.ts"] },
});

function lanePage(answerable: boolean): LanePageView {
  const lane = (over: Partial<LaneDetail>): LaneDetail => ({
    lane: "L5",
    kernel_state: "running",
    state: "running",
    reason: null,
    item: ".supervisor/requirements/wave/28l-lane-tell.md",
    branch: "lw/28l-lane-tell",
    pr: null,
    pr_state: null,
    ci: null,
    ci_slot: null,
    started_at: "2026-12-10T12:40:00Z",
    ended_at: null,
    steps: steps(["done", "done", "active"]),
    wave: { wave: 2, state: "working", pr: null, branch: null },
    counted_tokens: 241_300,
    partial: false,
    holds: null,
    progress: [{ kind: "tool", at: "2026-12-10T13:20:00Z", tool: "Bash", text: "Run the kernel's tests", session: "s-5" }],
    questions: [],
    tell: "working",
    ...over,
  });
  return {
    lane_run: 7,
    parent_run_id: RUN,
    coordinator_session: 431,
    agent: "lw-manager",
    settled: false,
    counts: { total: 2, running: 1, waiting: 1, done: 0, abandoned: 0, stopped: 0 },
    generated_at: "2026-12-10T13:24:00Z",
    run_started_at: "2026-12-09T00:55:20Z",
    lanes: [
      lane({}),
      lane({ lane: "L6", kernel_state: "stopped", state: "scope_hold", reason: "scope_hold", item: ".supervisor/requirements/wave/28m-lane-scope-card.md", branch: "lw/28m-lane-scope-card", steps: steps(["done", "held"]), progress: [], questions: [hold(answerable)], tell: "ready", counted_tokens: 58_900 }),
    ],
    read_error: null,
    lane_states_read: true,
  };
}

const card: Approval = {
  id: 141,
  requesting_agent: "lw-manager",
  requesting_session: null,
  action: "Lane L6 is held: LP-SCOPE",
  payload: {
    kind: "owner_question",
    tool: "AskUserQuestion",
    questions: [{ question: LP_SCOPE_TEXT, header: "LP-SCOPE", multiSelect: false, options: OPTIONS.map((label) => ({ label, description: "" })) }],
    source: "lane-question",
    lane_run: 7,
    parent_run_id: RUN,
    lane: "L6",
    tool_use_id: "scope_hold",
    hold_key: `${AT}|LP-SCOPE|${OPTIONS.join("|")}`,
  },
  requested_at: AT,
  status: "pending",
  decision: null,
  decided_by: null,
  decided_at: null,
  playbook: null,
};

const ok = (body: unknown) => ({ status: 200, body });

async function open(hash: string, answerable: boolean, posted: unknown[] = []): Promise<Page> {
  const parked: PausedRunsResponse = { runs: [], unreadable: [] };
  const run = lanePage(answerable);
  fixture = await startFixtureKernel({
    routes: {
      "GET /status": ok(cannedStatus()),
      "GET /loomwright/overview": ok({ workspaces: [workspace] }),
      "GET /loomwright/workspaces/:id": ok(workspace),
      "GET /loomwright/workspaces/:id/lanes/:run_id": ok({ workspace_id: 1, run }),
      "GET /loomwright/workspaces/:id/lanes": ok({ workspace_id: 1, runs: [] }),
      "GET /automate/paused-runs": ok(parked),
      "GET /approvals": ok({ approvals: answerable ? [card] : [] }),
      "POST /loomwright/workspaces/:id/lanes/answer": (req: FixtureRequest) => {
        posted.push(req.body);
        return ok({ ok: true, status: "released", line: "L6 is released and relaunched.", lines: ["lane-answer: L6 LP-SCOPE — Extend Touches ⇒ lane-scope-decide continue", "lane-scope-decide: released L6 (continue)"] });
      },
    } as never,
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1400 });
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.SCOPE_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `scope-hold-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.screenshot({ path, fullPage: true, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("Lanes (Loomwright 18.15.0+): a held lane shows Loomwright's question and its own options, and answers through the lane route", async ({}, testInfo) => {
  const posted: unknown[] = [];
  const page = await open(`#/loomwright/1/lanes?run=${RUN}`, true, posted);
  const row = page.getByTestId("loomwright-lane-scope-hold");
  await expect(row).toHaveAttribute("data-answerable", "true");
  await expect(row.getByTestId("loomwright-lane-scope-question")).toHaveText(LP_SCOPE_TEXT);
  await expect(row.getByTestId("loomwright-lane-answer")).toHaveText(OPTIONS);
  await expect(row.getByTestId("loomwright-lane-scope-readonly")).toHaveCount(0);
  await row.scrollIntoViewIfNeeded();
  await screenshots(page, "lanes-answerable", testInfo);
  await row.getByRole("button", { name: "Extend Touches" }).click();
  await expect(page.getByTestId("loomwright-lane-scope-outcome")).toHaveText("L6 is released and relaunched.");
  expect(posted).toEqual([{ parent_run_id: RUN, lane: "L6", tool_use_id: "scope_hold", label: "Extend Touches" }]);
});

test("Approvals: the held lane's card asks Loomwright's question with its options and no note", async ({}, testInfo) => {
  const page = await open("#/approvals", true);
  const q = page.getByTestId("question-card");
  await expect(q.getByTestId("question-text")).toHaveText(LP_SCOPE_TEXT);
  await expect(q.getByTestId("question-option")).toHaveCount(3);
  await expect(q.getByTestId("question-note")).toHaveCount(0);
  await expect(q.getByTestId("question-gate")).toContainText("is held before it writes code until you decide");
  await q.getByRole("radio", { name: "Extend Touches" }).check();
  await screenshots(page, "approvals-card", testInfo);
});

test("Lanes (Loomwright older than 18.15.0): the hold reads read-only and says what Studio needs", async ({}, testInfo) => {
  const page = await open(`#/loomwright/1/lanes?run=${RUN}`, false);
  const row = page.getByTestId("loomwright-lane-scope-hold");
  await expect(row).toHaveAttribute("data-answerable", "false");
  await expect(row.getByTestId("loomwright-lane-answer")).toHaveCount(0);
  await expect(row.getByTestId("loomwright-lane-scope-readonly")).toHaveText("Deciding a held lane here needs Loomwright 18.15.0 or later. Update Loomwright, or decide it with Loomwright.");
  await row.scrollIntoViewIfNeeded();
  await screenshots(page, "lanes-read-only", testInfo);
});
