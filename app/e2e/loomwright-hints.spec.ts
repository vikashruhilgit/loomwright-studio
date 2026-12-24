// Hints become actions (2026-12-11 tabs rework, D72) in the built app against the fixture kernel: the Ready check's
// Pull (its confirm step, then exactly one owner POST), Insights' /dreaming and /pr-postmortem cards (their Run is the
// cockpit's one start path), Setup's Studio fixes as buttons, and Start's "Ask before each Start" in Manual. Each tab's
// light and dark screenshot goes to the test's output dir, or to `HINTS_SHOTS=<dir>`. Run `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from the components.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type {
  LoomwrightAutomateRunsResponse,
  LoomwrightCatalogueEntry,
  LoomwrightWorkspaceResponse,
  PluginUpdateResponse,
  ProjectManagerResponse,
  ReadyCheckResponse,
  ReadyCheckRow,
} from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/studio-sandbox";
const AT = "2026-12-11T09:00:00.000Z";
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

const command = (name: string, over: Partial<LoomwrightCatalogueEntry>): LoomwrightCatalogueEntry => ({
  name,
  kind: "command",
  description: null,
  effect: "local-write",
  exclusive: false,
  needs_input: [],
  secret_input: false,
  refuses: null,
  report: null,
  source: "pinned",
  mode: "manual",
  forced_manual: null,
  handled_by: null,
  changes: "It may write files in this checkout.",
  last_run: null,
  unavailable: null,
  ...over,
});

const workspace: LoomwrightWorkspaceResponse = {
  workspace_id: 1,
  path: CHECKOUT,
  repo: "vikashruhilgit/studio-sandbox",
  state: "ready",
  loomwright: { plugin_version: "18.11.4" },
  reports: [],
  signals: [],
  schedule: null,
  readiness: {
    running: false,
    result: {
      workspace_id: 1,
      path: CHECKOUT,
      started_at: AT,
      finished_at: AT,
      checks: [
        { id: "install", state: "ok", evidence: "Loomwright 18.11.4", fix: null },
        { id: "required_checks", state: "unknown", evidence: "Studio has not detected vikashruhilgit/studio-sandbox's policy", fix: { kind: "studio", place: "repo_policy", step: "Detect the repo's policy on Integrations, so Studio reads the default branch's protection." } },
        { id: "reports_first_run", state: "missing", evidence: "no report has run yet", fix: { kind: "studio", place: "refresh_reports", step: "Refresh this workspace's reports; a report that fails says why on its row." } },
        { id: "github_remote", state: "partial", evidence: "gh can't read the repo", fix: { kind: "manual", step: "Sign gh in to GitHub with an account that can read vikashruhilgit/studio-sandbox (check it with gh auth status), then run the readiness check again. Signing in takes your GitHub credentials, which Studio never handles." } },
      ],
    },
  },
  catch_up: { plugin_version: "18.11.4", from_version: null, pending: [], withheld: [], effects: "pinned" },
  running: { loomwright: { state: "idle", run_ids: [] }, sessions: [] },
  actions: [
    command("automate", { effect: "outward", exclusive: true, description: "Drive a backlog to reviewed PRs." }),
    command("dreaming", { effect: "outward", mode: "ask", description: "Reflect on past sessions and propose lessons; writes accepted items on approval." }),
    command("pr-postmortem", { description: "Read-only post-hoc analysis of an existing PR." }),
  ],
  bodies: {},
  stale_bodies: {},
};

const ROWS: readonly ReadyCheckRow[] = [
  { id: "base_branch", state: "ok", text: "Base branch main, from .supervisor/config.json.", fix_tab: null, action: null },
  { id: "checkout_branch", state: "ok", text: "This checkout is on main.", fix_tab: null, action: null },
  { id: "github", state: "warn", text: "Local main is 3 commits behind GitHub's. Pull brings it level now; a run also pulls it itself (git pull --ff-only) before it picks an item.", fix_tab: null, action: "pull" },
  { id: "runs", state: "ok", text: "No run is open.", fix_tab: null, action: null },
  { id: "lanes", state: "ok", text: "No parallel run is still out.", fix_tab: null, action: null },
];

const check = (rows: readonly ReadyCheckRow[]): ReadyCheckResponse => ({
  workspace_id: 1,
  base_branch: "main",
  base_source: "config",
  rows,
  remote: { checked_at: AT, commit: "b".repeat(40), reason: null },
  remote_running: false,
  attention: rows.filter((r) => r.state !== "ok").length,
});

interface State {
  rows: readonly ReadyCheckRow[];
  writes: string[];
}

function routes(s: State) {
  const ok = (body: unknown) => () => ({ status: 200, body });
  const runsPage: LoomwrightAutomateRunsResponse = {
    workspace_id: 1,
    total: 0,
    offset: 0,
    limit: 50,
    runs: [],
    meta: null,
    plans: [{ kind: "plan", path: ".supervisor/requirements/hints/_BACKLOG-hints.md", origin: "checkout", title: "Hints become actions", status: null, index: false, items: [{ path: "hints/a", checked: false }], runs: [] }],
  };
  const pluginUpdate: PluginUpdateResponse = {
    plugin: "loomwright@atelier",
    marketplace_name: "atelier",
    installed: { version: "18.11.4", reason: null },
    marketplace: { version: "18.11.4", reason: null },
    installed_pinned: true,
    binary: "/usr/local/bin/claude",
    commands: [],
    blockers: [],
    waiting: [],
    configured_dir: null,
    run: null,
    unattended: { enabled: false, set_at: null },
    hold: { hold: null, sessions: [], last: null },
  };
  const manager: ProjectManagerResponse = { workspace_id: 1, manager: "lw-manager", set_at: AT, status: { state: "assigned", manager: "lw-manager", set_at: AT } };
  return {
    "GET /status": ok(cannedStatus()),
    "GET /loomwright/overview": ok({ workspaces: [workspace] }),
    "GET /loomwright/workspaces/:id": ok(workspace),
    "GET /loomwright/workspaces/:id/manager": ok(manager),
    "GET /loomwright/workspaces/:id/automate-runs": ok(runsPage),
    "GET /loomwright/plugin-update": ok(pluginUpdate),
    "GET /loomwright/workspaces/:id/ready-check": () => ({ status: 200, body: check(s.rows) }),
    "POST /loomwright/workspaces/:id/ready-check/pull": () => {
      s.writes.push("POST /loomwright/workspaces/:id/ready-check/pull");
      s.rows = s.rows.map((r) => (r.id === "github" ? { ...r, state: "ok" as const, text: "Local main matches GitHub's.", action: null } : r));
      return { status: 200, body: { pull: { ok: true, branch: "main", from: "a".repeat(40), to: "b".repeat(40), moved: "files", message: "Pulled: local main now matches GitHub's." }, check: check(s.rows) } };
    },
    "PUT /loomwright/workspaces/:id/modes": (req: FixtureRequest) => {
      s.writes.push(`PUT /loomwright/workspaces/:id/modes ${JSON.stringify(req.body)}`);
      const body = req.body as { action: string; mode: string };
      return { status: 200, body: { workspace_id: 1, modes: [{ action: body.action, mode: body.mode, stored: true, set_at: AT, forced_manual: null }] } };
    },
  };
}

async function open(s: State, tab: string): Promise<Page> {
  fixture = await startFixtureKernel({ routes: routes(s) as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1500 });
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#/loomwright/1/${tab}`);
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.HINTS_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `hints-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.screenshot({ path, fullPage: true, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("the Ready check's Pull asks first, then sends the owner's one POST and shows what moved", async ({}, testInfo) => {
  const s: State = { rows: ROWS, writes: [] };
  const page = await open(s, "setup");
  const pull = page.getByTestId("loomwright-ready-pull");
  await expect(pull).toBeVisible();
  await pull.click();
  await expect(page.getByTestId("loomwright-ready-pull-confirm")).toContainText("never merges or resets");
  expect(s.writes).toEqual([]);
  await screenshots(page, "ready-pull-confirm", testInfo);
  await page.getByTestId("loomwright-ready-pull-now").click();
  await expect(page.getByTestId("loomwright-ready-pulled")).toHaveText("Pulled: local main now matches GitHub's.");
  await expect(page.getByTestId("loomwright-ready-pull")).toHaveCount(0);
  expect(s.writes).toEqual(["POST /loomwright/workspaces/:id/ready-check/pull"]);
  await screenshots(page, "ready-pulled", testInfo);
});

test("Setup's Studio fixes are buttons; a step Studio can't take says why", async ({}, testInfo) => {
  const s: State = { rows: ROWS, writes: [] };
  const page = await open(s, "setup");
  const fixes = page.getByTestId("loomwright-fix-studio");
  await expect(fixes).toHaveText(["Open Integrations", "Refresh reports"]);
  await expect(fixes.first()).toHaveAttribute("href", "#/integrations");
  await expect(page.getByTestId("loomwright-fix-step")).toContainText("which Studio never handles");
  await screenshots(page, "setup", testInfo);
});

test("Insights runs /dreaming and /pr-postmortem through their action cards", async ({}, testInfo) => {
  const s: State = { rows: ROWS, writes: [] };
  const page = await open(s, "insights");
  const area = page.getByTestId("loomwright-insight-actions");
  await expect(area.getByTestId("loomwright-card")).toHaveCount(2);
  await expect(area.getByTestId("loomwright-card").first()).toHaveAttribute("data-action", "dreaming");
  await expect(area.getByTestId("loomwright-card").nth(1)).toHaveAttribute("data-action", "pr-postmortem");
  await screenshots(page, "insights", testInfo);
});

test("Start in Manual offers Ask before each Start, which writes only the automate mode", async ({}, testInfo) => {
  const s: State = { rows: ROWS, writes: [] };
  const page = await open(s, "runs");
  await page.getByTestId("loomwright-runs-about").getByText("Start queues the run at once").click();
  const toAsk = page.getByTestId("loomwright-start-to-ask");
  await expect(toAsk).toBeVisible();
  await screenshots(page, "start-manual", testInfo);
  await toAsk.click();
  await expect(page.getByTestId("loomwright-start-mode")).toHaveAttribute("data-mode", "ask");
  expect(s.writes).toEqual(['PUT /loomwright/workspaces/:id/modes {"action":"automate","mode":"ask"}']);
});
