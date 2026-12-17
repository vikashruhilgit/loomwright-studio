// The Loomwright overview's workspace card (D131) in the built app against the fixture kernel, with the owner's own
// case: a live /automate run, two attention signals from backlog, nine reports most of which found nothing, a
// readiness check never run and a catch-up pending on the installed 18.28.0. A quiet workspace and one whose
// Loomwright does not resolve sit under it. Each theme's screenshot of the cards goes to the test's output dir, or to
// `OVERVIEW_CARD_SHOTS=<dir>` (the PR's before/after evidence). Run `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from the components.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { LoomwrightReportState, LoomwrightSignalHit, LoomwrightWorkspaceOverview } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const VERSION = "18.28.0";
const RUN = "automate-2026-12-17-202218";
const HOUR_AGO = "2026-12-17T19:41:00.000Z";
const DAYS_AGO = "2026-12-13T10:02:00.000Z";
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

function report(name: string, over: Partial<LoomwrightReportState> = {}): LoomwrightReportState {
  return {
    report: name,
    source: "pinned",
    plugin_version: "18.27.2",
    status: "ok",
    reason: null,
    started_at: DAYS_AGO,
    finished_at: DAYS_AGO,
    age_seconds: 4 * 86_400,
    has_result: true,
    stale: false,
    running: false,
    host_mode_unsafe: false,
    declared: true,
    scope: null,
    ...over,
  };
}

function signal(id: string, explain: string): LoomwrightSignalHit {
  return { id, report: "backlog", severity: "attention", source: "pinned", explain, resolve: { command: "backlog", args: [] }, state: "hit", stale: false, fingerprint: null };
}

const fresh = { started_at: HOUR_AGO, finished_at: HOUR_AGO, age_seconds: 3600 };

const busy: LoomwrightWorkspaceOverview = {
  workspace_id: 1,
  path: "/Users/owner/studio-work/loomwright",
  repo: "vikashruhilgit/loomwright",
  state: "ready",
  loomwright: { plugin_version: VERSION },
  reports: [
    report("backlog"),
    report("janitor"),
    report("feature-scorecard"),
    report("curation-status"),
    report("machine-load"),
    report("loop-evidence"),
    report("machine-health"),
    report("setup-status", { status: null, finished_at: null, started_at: null, age_seconds: null, has_result: false }),
    report("automation-profile.get", fresh),
  ],
  signals: [signal("backlog-unknown", "Some items have no readable state."), signal("backlog-follow-up", "Follow-up drafts are waiting for a decision.")],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: {
    plugin_version: VERSION,
    from_version: "18.27.2",
    pending: [{ kind: "report", name: "automation-profile.get", script: null, reason: "new in this version" }],
    withheld: [],
    effects: "declared",
  },
  running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] },
};

const quiet: LoomwrightWorkspaceOverview = {
  ...busy,
  workspace_id: 2,
  path: "/Users/owner/studio-work/studio-sandbox",
  repo: "vikashruhilgit/studio-sandbox",
  reports: [report("backlog", fresh), report("janitor", fresh)],
  signals: [],
  readiness: { running: false, result: { workspace_id: 2, path: "/Users/owner/studio-work/studio-sandbox", started_at: HOUR_AGO, finished_at: HOUR_AGO, checks: [{ id: "a", state: "ok" }, { id: "b", state: "ok" }] as never } },
  catch_up: { plugin_version: VERSION, from_version: null, pending: [], withheld: [], effects: "declared" },
  running: { loomwright: { state: "idle", run_ids: [] }, sessions: [] },
};

const missing: LoomwrightWorkspaceOverview = {
  ...quiet,
  workspace_id: 3,
  path: "/Users/owner/code/scratch",
  repo: null,
  loomwright: { error: "loomwright_unavailable", message: "No Loomwright install resolves for this folder." },
  reports: [],
  readiness: { running: false, result: null },
};

const ok = (body: unknown) => () => ({ status: 200, body });

async function open(): Promise<Page> {
  fixture = await startFixtureKernel({ routes: { "GET /status": ok(cannedStatus()), "GET /loomwright/overview": ok({ workspaces: [quiet, missing, busy] }) } as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1800 });
  await page.evaluate(() => {
    window.location.hash = "#/loomwright";
  });
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.OVERVIEW_CARD_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.locator("ol.loomwright-rows").screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("the workspace card leads with the run and what needs the owner", async ({}, testInfo) => {
  const page = await open();
  await expect(page.getByTestId("loomwright-row")).toHaveCount(3);
  // Rows sort what needs the owner first.
  const card = page.getByTestId("loomwright-row").first();
  await expect(card.getByRole("heading", { level: 2 })).toHaveText("vikashruhilgit/loomwright");
  // The catch-up is secondary and says it re-runs reports on the installed version; its tooltip says it installs nothing.
  const catchUp = card.getByTestId("loomwright-catch-up");
  await expect(catchUp).toHaveText(`Refresh reports on ${VERSION}`);
  await expect(catchUp).toHaveAttribute("data-variant", "secondary");
  await expect(catchUp).toHaveAttribute("title", /It installs nothing\.$/);
  // One status line: the version, the last refresh, readiness.
  await expect(card.getByTestId("loomwright-version")).toHaveText(`Loomwright ${VERSION}`);
  await expect(card.getByTestId("loomwright-readiness")).toHaveText("Readiness not checked yet");
  // The run, in words, links to its page.
  const run = card.getByTestId("loomwright-running").getByRole("link", { name: "Automate run" });
  await expect(run).toHaveAttribute("href", `#/loomwright/1/automate-runs?run=${RUN}`);
  await expect(card.getByTestId("loomwright-running")).toContainText(RUN);
  // What needs the owner: each signal with its link.
  await expect(card.getByRole("heading", { level: 3, name: "Needs you" })).toBeVisible();
  await expect(card.getByTestId("loomwright-attention")).toHaveText("2 attention");
  await expect(card.getByTestId("loomwright-signal")).toHaveCount(2);
  await expect(card.getByRole("link", { name: "Open backlog" })).toHaveCount(2);
  // The reports fold: closed, counted, and every report inside under its plain name.
  const fold = card.getByTestId("loomwright-reports");
  await expect(fold.getByTestId("loomwright-reports-summary")).toHaveText("9 · 1 with signals · 1 with no result yet · 7 found nothing");
  await expect(fold.getByText("Automation profile", { exact: true })).toBeHidden();
  // The quiet workspace says so in its status line.
  const calm = page.getByTestId("loomwright-row").nth(1);
  await expect(calm.getByTestId("loomwright-running")).toHaveText("Nothing running");
  await expect(calm.getByTestId("loomwright-attention")).toHaveText("No signals");
  await screenshots(page, "overview-card", testInfo);
  // Open by keyboard: the fold's summary takes focus and Enter opens it.
  await fold.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(fold.getByText("Automation profile", { exact: true })).toBeVisible();
  await expect(fold.locator('[data-report="automation-profile.get"]')).toHaveAttribute("title", "automation-profile.get: 0 signals, 1 h ago");
  await expect(fold.locator('[data-report="setup-status"]')).toHaveText("Setup status: no result yet");
  await expect(fold.locator('[data-report="backlog"]')).toHaveText("Backlog: 2 signals, 4 d ago");
  await screenshots(page, "overview-card-reports-open", testInfo);
});
