// The Loomwright pages' design pass (D130) in the built app against the fixture kernel: the overview with its
// machine settings, a project page's head and its Settings, Queue and Lanes tabs. Each page's light and dark
// screenshot goes to the test's output dir, or to `DESIGN_PASS_SHOTS=<dir>` (the PR's before/after evidence). Run
// `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from the components.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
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
const laneLimit: LaneLimitResponse = { limit: { state: "set", lanes_at_once: 5 }, max: 32, seen: { at: AT, in_flight: 3, held: [], unread: [] } };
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

async function open(hash: string, over: Record<string, unknown> = {}): Promise<Page> {
  fixture = await startFixtureKernel({ routes: { ...routes(), ...over } as never });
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

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.DESIGN_PASS_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.getByTestId("screen-loomwright").screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("Overview: the machine settings and each workspace", async ({}, testInfo) => {
  const page = await open("#/loomwright");
  await expect(page.getByTestId("loomwright-row")).toHaveCount(2);
  // The catch-up re-runs reports on the installed version: it reads that way, and it is no primary button.
  const catchUp = page.getByTestId("loomwright-row").first().getByTestId("loomwright-catch-up");
  await expect(catchUp).toHaveText(`Refresh reports on ${VERSION}`);
  await expect(catchUp).toHaveAttribute("data-variant", "secondary");
  await expect(catchUp).toHaveAccessibleDescription(/It installs nothing\./);
  await expect(page.getByTestId("loomwright-row").nth(1).getByTestId("loomwright-catch-up")).toHaveCount(0);
  // The machine settings: one section, each row's state in view and its explanation folded behind About.
  const machine = page.getByTestId("loomwright-machine");
  await expect(machine.getByRole("heading", { name: "This machine", exact: true })).toBeVisible();
  for (const id of ["loomwright-run-limit-now", "loomwright-lane-limit-now", "loomwright-watch-line", "loomwright-lane-watchdog-now"]) await expect(machine.getByTestId(id)).toBeVisible();
  for (const id of ["loomwright-run-limit-help", "loomwright-lane-limit-help", "loomwright-watch-help", "loomwright-lane-watchdog-runs"]) await expect(machine.getByTestId(id)).toBeHidden();
  await expect(machine.getByRole("textbox", { name: "Runs at once" })).toHaveValue("2");
  await expect(machine.getByRole("textbox", { name: "Lanes at once" })).toHaveValue("5");
  // About opens on a click and shows the explanation, unchanged (D139: its button sits beside the row's title).
  await machine.getByTestId("loomwright-run-limit-about").click();
  await expect(machine.getByTestId("loomwright-run-limit-help")).toBeVisible();
  await machine.getByTestId("loomwright-run-limit-about").click();
  await expect(machine.getByTestId("loomwright-run-limit-help")).toBeHidden();
  await screenshots(page, "overview", testInfo);
});

test("Project page: the head and the Settings tab", async ({}, testInfo) => {
  const page = await open("#/loomwright/1/run-settings");
  await expect(page.getByTestId("loomwright-page-head")).toBeVisible();
  await expect(page.getByTestId("loomwright-panel-run-settings")).toBeVisible();
  await screenshots(page, "project-run-settings", testInfo);
});

test("Project page: the Queue tab", async ({}, testInfo) => {
  const page = await open("#/loomwright/1/queue");
  await expect(page.getByTestId("loomwright-panel-queue")).toBeVisible();
  await screenshots(page, "project-queue", testInfo);
});

test("Run page: a parallel run's lanes", async ({}, testInfo) => {
  const page = await open(`#/loomwright/1/lanes?run=${RUN}`);
  await expect(page.getByTestId("loomwright-panel-lanes")).toBeVisible();
  await expect(page.getByText("Two plans touch RunQueue.tsx. Go on in parallel?").first()).toBeVisible();
  // A lane that can't be told now folds its box to one line with the reason; the box opens for a draft on a click.
  // Addressed by name: Working first puts L3's question above the running L1.
  const l1 = page.locator('[data-testid="lanes-lane"][data-lane="L1"]');
  await expect(l1.getByTestId("lanes-tell-status")).toHaveText("You can write to it once it pauses. This Loomwright can't pass a note to a working lane, so its PR may merge first.");
  await expect(l1.getByTestId("lanes-tell-text")).toBeHidden();
  await l1.getByTestId("lanes-tell").locator("summary").click();
  await expect(l1.getByTestId("lanes-tell-text")).toBeVisible();
  await expect(l1.getByTestId("lanes-tell-send")).toBeDisabled();
  await l1.getByTestId("lanes-tell").locator("summary").click();
  await screenshots(page, "run-lanes", testInfo);
});

/** Cleanup's list as Loomwright 18.34.0 made it: two sets one click clears, single rows, old versions, and rows only reported. */
const leftover = (id: string, action: string, what: string, reason: string, over: object = {}) => ({ id, group: "g", what, action, reason, state: "removable", evidence: "", ...over });
const janitorGroups = [
  {
    group: "processes",
    title: "Processes",
    notes: [],
    rows: [
      leftover("fin-1", "reap", "3 finished registry entries", "their processes are gone; reap prunes the entry files and sends no signal", { state: "finished" }),
      leftover("reg-1", "reap", "worker process pid 4242 (registry entry w-1)", "orphaned; reap re-checks its lstart and command-line hash, sends TERM, then KILL after its grace only if it still matches", { state: "orphaned", evidence: "age 90000s" }),
      leftover("reg-2", "none", "lane process pid 4300 (registry entry l-2)", "running within its cap — the run that started it owns it", { state: "running" }),
    ],
  },
  {
    group: "lanes",
    title: "Lanes",
    notes: [],
    rows: [
      leftover("wave-1", "wave-prune", "wave folder automate-20261208-101500", "its lanes are removed and its run is done", { size_mb: 23 }),
      leftover("lane-1", "none", "lane L22 of automate-20261222-090000", "running — its run removes it after the merge", { state: "running" }),
    ],
  },
  {
    group: "worktrees",
    title: "Worktrees and branches",
    notes: ["sweep: summary — 6 would-remove, 12 kept"],
    rows: [
      ...["queue-rows", "lane-stop", "help-hold", "answer-days", "run-metrics", "scope-hold"].map((b, i) => leftover(`br-${i}`, "sweep-apply", `branch feat/${b}`, "its PR is merged at the tip", { evidence: `PR #${580 + i} merged` })),
      ...["a", "b", "c"].map((w) => leftover(`wtp-${w}`, "worktree-prune", `worktree record /Users/owner/code/wt-${w}`, "only git's record is left", { state: "prunable" })),
    ],
  },
  { group: "storage", title: "Storage", notes: [], rows: ["18.31.0", "18.32.0", "18.33.0"].map((v) => leftover(`plugv-${v}`, "plugin-version-remove", `loomwright ${v} in the plugin cache`, "an older version nothing uses", { state: "not in use", size_mb: 31 })) },
];

/** D202: the project as Settings' side list reads it: three setup checks to fix, one nobody ran, fifteen leftovers to clear. */
const settled: LoomwrightWorkspaceResponse = {
  ...workspace,
  catch_up: second.catch_up,
  reports: [...workspace.reports.filter((r) => r.report !== "janitor"), { ...(workspace.reports.find((r) => r.report === "janitor") as LoomwrightWorkspaceResponse["reports"][number]), plugin_version: "18.34.0", status: "ok", reason: null, stale: false, running: false, declared: true, has_result: true, finished_at: AT }],
  actions: [
    ...workspace.actions.filter((a) => a.name !== "janitor-act"),
    { name: "janitor-act", kind: "action", description: null, effect: "local-write", exclusive: false, needs_input: [], secret_input: false, refuses: "acts only on the picked row ids", report: "janitor", source: "declared", mode: "manual", forced_manual: null, handled_by: null, changes: "It may change files on this Mac; it pushes nothing.", last_run: null, unavailable: null } as unknown as LoomwrightWorkspaceResponse["actions"][number],
  ],
  readiness: {
    running: false,
    result: {
      ...({ finished_at: AT, checked_at: AT } as object),
      checks: [
        { id: "install", state: "ok", evidence: "Loomwright 19.2.0 at /Users/owner/.claude/plugins/loomwright", fix: null },
        { id: "not_protected", state: "ok", evidence: "the folder is outside the ones macOS protects", fix: null },
        { id: "github_remote", state: "ok", evidence: "gh can read the remote", fix: null },
        { id: "base_branch", state: "missing", evidence: ".supervisor/config.json pins no base_branch", fix: { kind: "action", action: "setup", args: ["base-branch"], step: "Run Loomwright's setup for base-branch in this project." } },
        { id: "required_checks", state: "unknown", evidence: "Studio has not detected the repo's policy", fix: { kind: "studio", place: "repo_policy", step: "Detect the repo's policy on Integrations, so Studio reads the default branch's protection." } },
        { id: "setup:statusline", state: "partial", evidence: "Statusline readiness: foreign", fix: { kind: "manual", step: "Another status line is set, and Loomwright leaves it alone. To replace it, run its status line setup yourself." } },
        { id: "setup:providers", state: "unknown", evidence: "not run: it starts each AI's own tool", fix: null },
      ],
    },
  } as unknown as LoomwrightWorkspaceResponse["readiness"],
  bodies: { janitor: { schema_version: 1, generated_at: AT, summary: { rows: 17, actionable: 15 }, groups: janitorGroups } },
};

const SECTIONS = [
  ["run-settings", "Merging and lanes"],
  ["manager", "Manager and questions"],
  ["ai-routing", "AI for each step"],
  ["setup", "Setup checks"],
  ["cleanup", "Cleanup"],
] as const;

for (const [id, label] of SECTIONS) {
  test(`Settings (D202): ${label} at its own address, from the list, wide and narrow`, async ({}, testInfo) => {
    const start = id === "run-settings" ? "manager" : "run-settings";
    const page = await open(`#/loomwright/1/${start}`, { "GET /loomwright/workspaces/:id": ok(settled) });
    const entry = page.getByRole("navigation", { name: "Project" }).getByRole("link", { name: "Settings 3 to fix in Setup checks" });
    await expect(entry).toHaveAttribute("aria-current", "true");
    const list = page.getByRole("navigation", { name: "Settings" });
    await expect(list.getByRole("link", { name: "Cleanup 15" })).toBeVisible();
    await list.getByRole("link", { name: label }).click();
    await expect(page).toHaveURL(new RegExp(`#/loomwright/1/${id}$`));
    await expect(page.getByRole("heading", { level: 2, name: label })).toBeVisible();
    await expect(page.locator('[data-testid^="loomwright-panel-"]')).toHaveCount(1);
    await expect(entry).toHaveAttribute("aria-current", "true");
    for (const width of [1280, 760]) {
      await page.setViewportSize({ width, height: 2400 });
      expect(await page.getByTestId("loomwright-settings-area").evaluate((el) => el.scrollWidth <= el.clientWidth), `${id} fits at ${width}`).toBe(true);
      // A setting's words keep a readable measure: never squeezed beside, or under, their control.
      for (const text of await page.locator(".loomwright-setting-text").all()) expect((await text.boundingBox())?.width ?? 0, `${id} text at ${width}`).toBeGreaterThan(240);
      await screenshots(page, `settings-${id}-${width}`, testInfo);
    }
  });
}

test("Setup checks: nothing left to fix opens what is ready", async ({}, testInfo) => {
  const checks = (settled.readiness.result?.checks ?? []).filter((c) => c.state === "ok" || c.id === "setup:providers");
  const page = await open("#/loomwright/1/setup", { "GET /loomwright/workspaces/:id": ok({ ...settled, readiness: { running: false, result: { ...settled.readiness.result, checks } } }) });
  await expect(page.getByTestId("loomwright-setup-progress")).toHaveText("Nothing to fix. 3 ready, 1 not checked.");
  await expect(page.getByText("GitHub can be reached")).toBeVisible();
  await screenshots(page, "setup-ready", testInfo);
});

test("Cleanup: folds open to every row behind them; a set is one button", async ({}, testInfo) => {
  const page = await open("#/loomwright/1/cleanup", { "GET /loomwright/workspaces/:id": ok(settled) });
  await expect(page.getByTestId("loomwright-cleanup-read")).toContainText("by Loomwright 18.34.0");
  await expect(page.getByRole("button", { name: "Clear all 6: 6 merged branches" })).toBeVisible();
  await page.getByTestId("loomwright-cleanup-together-sweep-apply").getByText("Which ones").click();
  await expect(page.getByText(/branch feat\/scope-hold/)).toBeVisible();
  await page.getByTestId("loomwright-cleanup-versions").locator("summary").first().click();
  await expect(page.getByRole("button", { name: "Clear Loomwright 18.33.0" })).toBeVisible();
  await page.getByTestId("loomwright-cleanup-kept").locator("summary").first().click();
  await expect(page.getByText("running — its run removes it after the merge")).toBeVisible();
  await screenshots(page, "cleanup-open", testInfo);
});

test("Cleanup: nothing to clear", async ({}, testInfo) => {
  const kept = janitorGroups.map((g) => ({ ...g, rows: g.rows.filter((r) => r.action === "none") }));
  const page = await open("#/loomwright/1/cleanup", { "GET /loomwright/workspaces/:id": ok({ ...settled, bodies: { janitor: { generated_at: AT, summary: { rows: 2, actionable: 0 }, groups: kept } } }) });
  await expect(page.getByTestId("loomwright-cleanup-empty")).toBeVisible();
  await screenshots(page, "cleanup-empty", testInfo);
});

test("Cleanup: an old list says so", async ({}, testInfo) => {
  const reports = settled.reports.map((r) => (r.report === "janitor" ? { ...r, status: "timeout" as const, reason: "no answer in 120 s", stale: true, plugin_version: "19.2.0" } : r));
  const page = await open("#/loomwright/1/cleanup", { "GET /loomwright/workspaces/:id": ok({ ...settled, reports }) });
  await expect(page.getByTestId("loomwright-cleanup-old")).toHaveText("The last read failed. This list may be out of date. (no answer in 120 s)");
  await expect(page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Cleanup Not current" })).toBeVisible();
  await screenshots(page, "cleanup-old", testInfo);
});

test("Settings (D202): a count that isn't known says so", async ({}, testInfo) => {
  const page = await open("#/loomwright/1/setup", { "GET /loomwright/workspaces/:id": ok({ ...workspace, reports: [] }) });
  await expect(page.getByRole("navigation", { name: "Project" }).getByRole("link", { name: "Settings Setup not checked" })).toBeVisible();
  const list = page.getByRole("navigation", { name: "Settings" });
  await expect(list.getByRole("link", { name: "Setup checks Not checked" })).toBeVisible();
  await expect(list.getByRole("link", { name: "Cleanup Not reported" })).toBeVisible();
  await screenshots(page, "settings-not-known", testInfo);
});

// ---- D203: the two choices in full view, and the Manager's answers in Insights -------------------------------------

const questions = (over: object) =>
  ok({
    workspace_id: 1,
    allowed_kinds: [{ kind: "AUT-SUMMARY", state: "selectable" }],
    set_at: AT,
    answers_nothing: false,
    auto_mode: false,
    selectable: ["run_stop_question", "AUT-SUMMARY", "AUT-DISMISS"],
    catalog: {
      version: VERSION,
      codes: [
        { code: "AUT-SUMMARY", policy: "auto", labels: ["Keep summary", "Drop summary"], purpose: "Keep or drop the summary draft of a finished run" },
        { code: "AUT-DISMISS", policy: "allowed", labels: ["Dismiss", "File it"], purpose: "What to do with a review finding that was set aside" },
        { code: "LP-CLARIFY", policy: "human-only", labels: ["Answer", "Skip"], purpose: "A plan needs one more fact from you" },
        { code: "LP-NO-GO", policy: "human-only", labels: ["Rewrite", "Stop"], purpose: "A plan did not pass its review" },
      ],
    },
    ...over,
  });
const answers = {
  workspace_id: 1,
  total: 169,
  first_at: "2026-12-11T10:00:00.000Z",
  handed: 54,
  answers: [
    { id: 169, at: "2026-12-17T08:00:00.000Z", by: "lw-manager", kind: "AUT-WAIVE", workspace_id: 1, run_id: RUN, session: 412, question: "One check needs the deployed app. Waive this step?", answer: "Waive this step", citations: [{ file: ".supervisor/automate/run.md", quote: "the check needs the deployed app" }], mode: "auto", reason: "The app is only there after the merge.", post_merge_validation: "Run the app's browser tests on main", follow_up_task: 91 },
    { id: 168, at: "2026-12-17T07:10:00.000Z", by: "lw-manager", kind: "AUT-SUMMARY", workspace_id: 1, run_id: RUN, session: 412, question: "Keep the summary draft of this run?", answer: "Keep summary", citations: [{ file: ".supervisor/jobs/brief.md", quote: "keep the run summary" }], mode: "auto" },
  ],
};
const lanePrs = { workspace_id: 1, wave: { state: "available", value: "off", source: "profile", repo: REPO, advisory: null, plugin_version: VERSION } };
const failed = () => ({ status: 500, body: { error: "read_failed", message: "Loomwright did not answer in time" } });

/** Each state at both widths: it fits, and its picture is taken. */
async function states(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  for (const width of [1280, 760]) {
    await page.setViewportSize({ width, height: 3000 });
    const area = page.locator('[data-testid^="loomwright-panel-"]');
    expect(await area.evaluate((el) => el.scrollWidth <= el.clientWidth), `${name} fits at ${width}`).toBe(true);
    await screenshots(page, `settings-${name}-${width}`, testInfo);
  }
}

test("Settings (D203): a pick of automatic merging says what merges by itself and what waits, before Save", async ({}, testInfo) => {
  const page = await open("#/loomwright/1/run-settings", {
    "GET /loomwright/workspaces/:id": ok(settled),
    "GET /loomwright/workspaces/:id/wave-mode": ok(lanePrs),
    "GET /loomwright/workspaces/:id/lane-default": ok({ workspace_id: 1, parallel: { state: "available", value: 4, source: "profile", repo: REPO, advisory: null, plugin_version: VERSION }, wave: lanePrs.wave }),
  });
  await page.getByRole("radio", { name: "Loomwright merges when everything is green" }).check();
  await expect(page.getByTestId("loomwright-settings-merge-itself")).toContainText("Each lane's own PR");
  await expect(page.getByTestId("loomwright-settings-merge-waits")).toContainText("one of your 3 paths below");
  await page.getByRole("button", { name: "What counts as a small clash" }).click();
  await page.getByRole("button", { name: "Edit 3 entries" }).click();
  await states(page, "merge-auto", testInfo);
  expect(fixture?.requests.some((r) => r.method === "PUT")).toBe(false);
});

test("Settings (D203): auto mode on says what still comes to the owner, and how many it answered", async ({}, testInfo) => {
  const page = await open("#/loomwright/1/manager", { "GET /loomwright/workspaces/:id": ok(settled), "GET /loomwright/workspaces/:id/manager/questions": questions({ auto_mode: true }), "GET /loomwright/workspaces/:id/manager/answers": ok(answers) });
  await expect(page.getByRole("radio", { name: "The Manager answers them all" })).toBeChecked();
  await expect(page.getByTestId("loomwright-settings-so-far")).toContainText("The Manager answered 169 questions since 11 December, and handed 54 to you.");
  await states(page, "auto-on", testInfo);
  await page.getByRole("link", { name: "See the answers in Insights" }).click();
  await expect(page.getByTestId("loomwright-answers-count")).toHaveText("169 since 11 December, newest first");
  await page.getByText("Why, and the evidence it quoted").first().click();
  await expect(page.getByTestId("loomwright-answer-reason")).toBeVisible();
  await states(page, "answers", testInfo);
});

test("Settings (D203): the kinds the Manager may answer, in Loomwright's words, the locked ones in one fold", async ({}, testInfo) => {
  const page = await open("#/loomwright/1/manager", { "GET /loomwright/workspaces/:id": ok(settled), "GET /loomwright/workspaces/:id/manager/questions": questions({}) });
  await expect(page.getByTestId("loomwright-settings-kinds-count")).toHaveText("1 of 3 kinds ticked");
  await page.getByRole("checkbox", { name: /What to do with a review finding/ }).check();
  await page.getByTestId("loomwright-settings-kinds-locked").locator("summary").click();
  await expect(page.getByTestId("loomwright-settings-kinds-locked")).toContainText("A plan did not pass its review");
  await states(page, "kinds", testInfo);
});

test("Settings (D203): settings that can't be read say so, each in its own words", async ({}, testInfo) => {
  const at = "GET /loomwright/workspaces/:id";
  const over = Object.fromEntries(["merge-mode", "wave-mode", "risk-paths", "append-files", "cleanup-mode", "lane-default", "merge-overlap/policy", "item-refresh", "manager", "manager/questions"].map((path) => [`${at}/${path}`, failed]));
  const page = await open("#/loomwright/1/run-settings", { [at]: ok(settled), ...over, "GET /standing-answers": failed });
  await expect(page.getByTestId("loomwright-settings-merge-state")).toContainText("so don't assume they wait for you.");
  await expect(page.getByRole("radio")).toHaveCount(0);
  await states(page, "unread", testInfo);
  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Manager and questions" }).click();
  await expect(page.getByTestId("loomwright-settings-questions-state")).toContainText("auto mode may be on or off.");
  await states(page, "manager-unread", testInfo);
});
