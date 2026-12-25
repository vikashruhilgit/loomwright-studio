// The "This machine" settings group and the project's Settings tab (D139) in the built app against the fixture
// kernel, in the owner's own state of 2026-12-18: 2 runs at once, no lane limit with 3 lanes running, nobody watching
// the machine, Stuck lanes on its default. Each element's light and dark screenshot goes to the test's output dir, or
// to `SETTINGS_ROWS_SHOTS=<dir>` (the PR's before/after evidence). Run `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from the components.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page, TestInfo } from "@playwright/test";
import type {
  LaneDetail,
  LaneLimitResponse,
  LanePageView,
  LaneWatchdogResponse,
  LoomwrightWorkspaceResponse,
  MachineWatchResponse,
  PausedRunsResponse,
  PluginUpdateResponse,
  RunQueueResponse,
} from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/studio-sandbox";
const REPO = "vikashruhilgit/studio-sandbox";
const RUN = "automate-2026-12-17-080000";
const AT = "2026-12-17T08:00:00.000Z";
const VERSION = "18.28.0";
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

const report = (name: string) => ({
  report: name,
  source: "pinned" as const,
  plugin_version: "18.27.2",
  status: "ok" as const,
  reason: null,
  started_at: AT,
  finished_at: AT,
  age_seconds: 3600,
  has_result: true,
  stale: false,
  running: false,
  host_mode_unsafe: false,
  declared: true,
  scope: null,
});

const workspace: LoomwrightWorkspaceResponse = {
  workspace_id: 1,
  path: CHECKOUT,
  repo: REPO,
  state: "ready",
  loomwright: { plugin_version: VERSION },
  reports: [report("backlog"), report("janitor")],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  // The reports came from 18.27.2: the catch-up re-runs them on the installed 18.28.0 (it installs nothing).
  catch_up: {
    plugin_version: VERSION,
    from_version: "18.27.2",
    pending: [
      { kind: "report", name: "backlog", script: null, reason: "new in this version" },
      { kind: "report", name: "janitor", script: null, reason: "new in this version" },
    ],
    withheld: [],
    effects: "declared",
  },
  running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] },
  actions: [],
  bodies: {},
  stale_bodies: {},
};

const second: LoomwrightWorkspaceResponse = {
  ...workspace,
  workspace_id: 2,
  path: "/Users/owner/code/loomwright",
  repo: "vikashruhilgit/loomwright",
  catch_up: { plugin_version: VERSION, from_version: null, pending: [], withheld: [], effects: "declared" },
  running: { loomwright: { state: "idle", run_ids: [] }, sessions: [] },
};

const update: PluginUpdateResponse = {
  plugin: "loomwright@atelier",
  marketplace_name: "atelier",
  installed: { version: VERSION, reason: null },
  marketplace: { version: VERSION, reason: null },
  installed_pinned: true,
  installed_cockpit: { effects: "declared", sections: "declared" },
  binary: "/usr/local/bin/claude",
  commands: ["claude plugin marketplace update atelier", "claude plugin update loomwright@atelier"],
  blockers: [],
  waiting: [],
  configured_dir: null,
  run: null,
  unattended: { enabled: true, set_at: AT },
  hold: { hold: null, sessions: [], last: null },
};

const runQueue: RunQueueResponse = { limit: { state: "set", runs_at_once: 2, effective: 2 }, running: [], queued: [], checkouts: [] };
const laneLimit: LaneLimitResponse = { limit: { state: "unset", lanes_at_once: null }, max: 32, seen: { at: AT, in_flight: 3, held: [], unread: [] } };
const watch: MachineWatchResponse = { enabled: false, watcher: null, set_at: null, state: "off", granted: false, tool: "mcp__kernel__machine_watch", pending_approval: null, holders: [], rule: null, crossing: null };
const watchdog: LaneWatchdogResponse = {
  setting: { state: "unset", after_minutes: null, action: null, effective: { after_minutes: 20, action: "wake_or_card" }, default: { after_minutes: 20, action: "wake_or_card" } },
  waits: [],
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
    started_at: "2026-12-17T08:05:00Z",
    ended_at: null,
    steps: steps(["done", "active"]),
    wave: null,
    counted_tokens: 182_400,
    partial: false,
    holds: null,
    progress: [{ kind: "text", at: "2026-12-17T08:10:00Z", tool: null, text: "Reading the requirement.", session: "s-1" }],
    questions: [],
    tell: "working",
    ...over,
  };
}

const lanes: LanePageView = {
  lane_run: 7,
  parent_run_id: RUN,
  coordinator_session: 412,
  agent: "lw-manager",
  settled: false,
  counts: { total: 3, running: 2, waiting: 1, done: 0, abandoned: 0, stopped: 0 },
  generated_at: "2026-12-17T08:12:00Z",
  run_started_at: AT,
  lanes: [
    lane({ lane: "L1", item: ".supervisor/requirements/wave/settings-copy.md" }),
    lane({ lane: "L2", item: ".supervisor/requirements/wave/queue-order.md", pr: `https://github.com/${REPO}/pull/125`, pr_state: "OPEN", ci: "pending", steps: steps(["done", "done", "active"]) }),
    lane({
      lane: "L3",
      kernel_state: "awaiting_input",
      state: "awaiting_input",
      item: ".supervisor/requirements/wave/lane-tell.md",
      questions: [{ lane: "L3", tool_use_id: "toolu_3", question: "Two plans touch RunQueue.tsx. Go on in parallel?", header: "AUT-OVERLAP", options: ["Continue", "Stop here"], asked_at: null }],
      steps: steps(["done", "waiting"]),
      tell: "waiting_question",
    }),
  ],
  read_error: null,
  lane_states_read: true,
};

const ok = (body: unknown) => () => ({ status: 200, body });

function routes() {
  const parked: PausedRunsResponse = { runs: [], unreadable: [] };
  return {
    "GET /status": ok(cannedStatus()),
    "GET /loomwright/overview": ok({ workspaces: [workspace, second] }),
    "GET /loomwright/workspaces/:id": ok(workspace),
    "GET /loomwright/plugin-update": ok(update),
    "GET /automate/run-queue": ok(runQueue),
    "GET /automate/lane-limit": ok(laneLimit),
    "GET /automate/lane-watchdog": ok(watchdog),
    "GET /loomwright/machine-watch": ok(watch),
    "GET /automate/paused-runs": ok(parked),
    "GET /agents": ok({ agents: [{ id: "lw-manager", display_name: "LW Manager", avatar: { shape: "fish", hue: "crew-teal" }, status: "active", created_by: null, approval_id: null, model: null, settings_error: null, tokens_today: 0, tokens_per_day: null }] }),
    "GET /loomwright/workspaces/:id/manager": ok({ workspace_id: 1, manager: "lw-manager", set_at: AT, status: { state: "assigned", manager: "LW Manager" } }),
    "GET /loomwright/workspaces/:id/manager/questions": ok({
      workspace_id: 1,
      allowed_kinds: [{ kind: "AUT-SUMMARY", state: "known" }],
      set_at: AT,
      answers_nothing: false,
      selectable: ["run_stop_question", "AUT-SUMMARY"],
      catalog: { version: VERSION, codes: [{ code: "AUT-SUMMARY", policy: "auto", labels: ["Keep summary", "Drop summary"], purpose: "Keep or drop the summary draft of a finished run" }, { code: "LP-CLARIFY", policy: "human-only", labels: ["Answer", "Skip"], purpose: "A plan needs one more fact from you" }] },
    }),
    "GET /loomwright/workspaces/:id/manager/answers": ok({ workspace_id: 1, answers: [] }),
    "GET /standing-answers": ok({ workspace_id: 1, standing_answers: [] }),
    "GET /loomwright/workspaces/:id/wave-mode": ok({ workspace_id: 1, wave: { state: "available", value: "on", source: "default", repo: REPO, advisory: null, plugin_version: VERSION } }),
    "GET /loomwright/workspaces/:id/merge-mode": ok({ workspace_id: 1, merge: { state: "available", value: "ask", source: "default", repo: REPO, advisory: null, plugin_version: VERSION } }),
    "GET /loomwright/workspaces/:id/cleanup-mode": ok({ workspace_id: 1, cleanup: { state: "available", value: "ask", source: "default", repo: REPO, advisory: null, plugin_version: VERSION } }),
    "GET /loomwright/workspaces/:id/risk-paths": ok({ workspace_id: 1, risk_paths: { state: "available", value: [".github/workflows/", "hooks/", "scripts/guard-*"], source: "profile", repo: REPO, advisory: null, plugin_version: VERSION } }),
    "GET /loomwright/workspaces/:id/append-files": ok({ workspace_id: 1, append_files: { state: "available", value: [], source: "default", repo: REPO, advisory: null, plugin_version: VERSION } }),
    "GET /loomwright/workspaces/:id/lane-default": ok({ workspace_id: 1, parallel: { state: "available", value: 4, source: "profile", repo: REPO, advisory: null, plugin_version: VERSION }, wave: { state: "available", value: "on", source: "default", repo: REPO, advisory: null, plugin_version: VERSION } }),
    "GET /loomwright/workspaces/:id/item-refresh": ok({ workspace_id: 1, on: false }),
    "GET /loomwright/workspaces/:id/merge-overlap/policy": ok({ workspace_id: 1, repo: REPO, supported: true, why: null, policy: { mode: "warn", source: "default", note: null, simple: { max_files: 2, max_hunks: 3, max_hunk_lines: 20 } } }),
    "GET /loomwright/workspaces/:id/ready-check": ok({
      workspace_id: 1,
      base_branch: "main",
      base_source: "config",
      rows: [
        { id: "base_branch", state: "ok", text: "Base branch main, from .supervisor/config.json.", fix_tab: null, action: null },
        { id: "github", state: "warn", text: "Local main is 3 commits behind GitHub's.", fix_tab: null, action: "pull" },
      ],
      remote: { checked_at: AT, commit: "b".repeat(40), reason: null },
      remote_running: false,
      attention: 1,
    }),
    "GET /loomwright/workspaces/:id/lanes/:run_id": ok({ workspace_id: 1, run: lanes }),
    "GET /loomwright/workspaces/:id/lanes": ok({
      workspace_id: 1,
      runs: [{ lane_run: 7, parent_run_id: RUN, coordinator_session: 412, agent: "lw-manager", settled: false, coordinator_tokens: 0, lane_tokens: 0, lanes: [], questions: [], read_error: null, not_cli_login: [], last_stop: null }],
    }),
  };
}

async function open(hash: string): Promise<Page> {
  fixture = await startFixtureKernel({ routes: routes() as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 2400 });
  await page.evaluate((value) => {
    window.location.hash = value;
  }, hash);
  return page;
}

async function shots(page: Page, target: Locator, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.SETTINGS_ROWS_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await target.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("This machine: four settings, one row pattern", async ({}, testInfo) => {
  const page = await open("#/loomwright");
  const machine = page.getByTestId("loomwright-machine");
  await expect(machine.getByTestId("loomwright-lane-watchdog-now")).toBeVisible();
  await expect(machine.getByTestId("loomwright-watch-line")).toBeVisible();
  await shots(page, machine, "machine", testInfo);
});

test("Settings: the project's settings", async ({}, testInfo) => {
  const page = await open("#/loomwright/1/run-settings");
  const panel = page.getByTestId("loomwright-panel-run-settings");
  await expect(panel.getByRole("radiogroup", { name: "Who merges a PR" })).toBeVisible();
  // D172: the two path lists, one set by the owner and one not set.
  await expect(panel.getByTestId("loomwright-settings-risk-source")).toHaveText("Set for this repo: 3 entries.");
  await expect(panel.getByTestId("loomwright-settings-append-source")).toHaveText("Not set: Loomwright's built-in check.");
  await shots(page, panel, "run-settings", testInfo);
});

test("This machine: an edit shows Save, and About opens under its row", async ({}, testInfo) => {
  const page = await open("#/loomwright");
  const machine = page.getByTestId("loomwright-machine");
  await expect(machine.getByTestId("loomwright-run-limit-save")).toBeHidden();
  await machine.getByRole("textbox", { name: "Runs at once" }).fill("3");
  await expect(machine.getByTestId("loomwright-run-limit-save")).toBeVisible();
  await machine.getByTestId("loomwright-watch-about").click();
  await expect(machine.getByTestId("loomwright-watch-help")).toBeVisible();
  await shots(page, machine, "machine-editing", testInfo);
});

test("This machine in a narrow window: each control drops under its row's text, Save beside it", async ({}, testInfo) => {
  const page = await open("#/loomwright");
  await page.setViewportSize({ width: 900, height: 2400 });
  const machine = page.getByTestId("loomwright-machine");
  await expect(machine.getByTestId("loomwright-lane-watchdog-now")).toBeVisible();
  await machine.getByRole("textbox", { name: "Lanes at once" }).fill("40");
  await expect(machine.getByText("A whole number from 1 to 32, or empty.")).toBeVisible();
  await shots(page, machine, "machine-narrow", testInfo);
});
