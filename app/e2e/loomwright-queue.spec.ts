// lq5: the Loomwright page's Queue and Settings tabs in the built app against the fixture kernel. It asserts what
// the owner's clicks send (a Start is exactly `--backlog <a listed plan doc>`, a reorder is the owner's move route, a
// question-settings save is the owner's PUT) and what the page says (the blocking parked run first, why a run waits,
// "answers nothing" while unset, the merge setting, D119). The run limit (D55) is one machine setting: its one control is
// the overview's, beside "Watch this machine", and the Queue tab links to it read-only (2026-12-13). It also writes each tab's light and dark screenshot: to the
// test's output dir, or to `LQ5_SHOTS=<dir>` for the owner's layout look (D54). Run `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from `RunQueue.tsx` and `ProjectSettings.tsx`.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type {
  LoomwrightAutomateRunsResponse,
  LoomwrightCatalogueEntry,
  LoomwrightWorkspaceResponse,
  ManagerAnswersResponse,
  PausedRunsResponse,
  ProjectManagerResponse,
  ProjectQuestionSettingsResponse,
  QueuedRunView,
  RunQueueResponse,
} from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/studio-sandbox";
const AT = "2026-12-06T10:00:00.000Z";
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

const automateEntry: LoomwrightCatalogueEntry = {
  name: "automate",
  kind: "command",
  description: "Drive a backlog to reviewed PRs.",
  effect: "outward",
  exclusive: true,
  needs_input: [],
  secret_input: false,
  refuses: null,
  report: null,
  source: "pinned",
  mode: "auto",
  forced_manual: null,
  handled_by: null,
  changes: "It may push branches and open or update pull requests.",
  last_run: null,
  unavailable: null,
};

const workspace: LoomwrightWorkspaceResponse = {
  workspace_id: 1,
  path: CHECKOUT,
  repo: "vikashruhilgit/studio-sandbox",
  state: "ready",
  loomwright: { plugin_version: "18.10.0" },
  reports: [],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: { plugin_version: "18.10.0", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "parked", run_ids: ["20261206-125135"] }, sessions: [] },
  actions: [automateEntry],
  bodies: {},
  stale_bodies: {},
};

const queued = (queue_id: number, position: number, backlog: string, waiting: string | null, checkout = CHECKOUT): QueuedRunView => ({
  queue_id,
  position,
  sort: position,
  agent: "lw-manager",
  kind: "backlog",
  checkout,
  repo: null,
  backlog: `${checkout}/.supervisor/requirements/${backlog}`,
  run_id: null,
  source: "manual",
  enqueued_at: AT,
  not_before: null,
  waiting,
});

interface State {
  queue: RunQueueResponse;
  questions: ProjectQuestionSettingsResponse;
  starts: unknown[];
  moves: unknown[];
  saves: unknown[];
  limits: unknown[];
}

function state(): State {
  return {
    queue: {
      limit: { state: "unset", runs_at_once: null, effective: 1 },
      running: [],
      queued: [queued(501, 1, "lw-queue/_BACKLOG-queue.md", "run_queued: run 20261206-125135 is parked holding the run lock"), queued(502, 2, "docs/_BACKLOG-docs.md", null), queued(600, 3, "x/_BACKLOG-x.md", null, "/Users/owner/code/other")],
      checkouts: [{ checkout: CHECKOUT, running: null, queued: [501, 502], busy: "run 20261206-125135 is parked holding the run lock", blocked_by: [{ run_id: "20261206-125135", reason: "awaiting_owner", stranded: false }] }],
    },
    questions: {
      workspace_id: 1,
      allowed_kinds: [],
      set_at: null,
      answers_nothing: true,
      selectable: ["run_stop_question", "AUT-SUMMARY", "AUT-PICK"],
      catalog: {
        version: "18.10.0",
        codes: [
          { code: "AUT-SUMMARY", policy: "auto", labels: ["Keep summary", "Drop summary"] },
          { code: "AUT-PICK", policy: "allowed", labels: ["Next item", "Stop here"] },
          { code: "LP-CLARIFY", policy: "human-only", labels: ["Answer", "Skip"] },
          { code: "LP-SAVE-NOTE", policy: "auto", labels: ["Save"] },
        ],
      },
    },
    starts: [],
    moves: [],
    saves: [],
    limits: [],
  };
}

const ok = (body: unknown) => ({ status: 200, body });

function routes(s: State) {
  const runsPage: LoomwrightAutomateRunsResponse = {
    workspace_id: 1,
    total: 0,
    offset: 0,
    limit: 50,
    runs: [],
    meta: null,
    plans: [
      { kind: "plan", path: ".supervisor/requirements/lw-queue/_BACKLOG-queue.md", origin: "checkout", title: "The run queue", status: null, index: false, items: [{ path: "lw-queue/a", checked: false }], runs: [] },
      { kind: "plan", path: ".supervisor/requirements/docs/_BACKLOG-docs.md", origin: "checkout", title: "Docs pass", status: null, index: false, items: [{ path: "docs/a", checked: false }], runs: [] },
      // Hidden until Show all: a folder backlog (Start takes a plan doc only) and a plan with nothing left to do.
      { kind: "folder", path: ".supervisor/requirements/archive-approved", origin: "checkout", title: "archive-approved", status: null, index: false, items: [{ path: "archive-approved/01-a", checked: false }], runs: [] },
      { kind: "plan", path: ".supervisor/requirements/shipped/_BACKLOG-shipped.md", origin: "checkout", title: "Shipped work", status: null, index: false, items: [{ path: "shipped/a", checked: true }], runs: [] },
    ],
  };
  const manager: ProjectManagerResponse = { workspace_id: 1, manager: "lw-manager", set_at: AT, status: { state: "assigned", manager: "lw-manager", set_at: AT } };
  const parked: PausedRunsResponse = {
    runs: [{ agent: "lw-manager", checkout: CHECKOUT, repo: "vikashruhilgit/studio-sandbox", run_id: "20261206-125135", title: "The run queue", pause_reason: "awaiting_owner", item: "lw-queue/a", pr: null, stranded: false, blocked: null, resume_at: null, last_session: { id: 318, status: "completed", message: "Two plans touch the same file. Which should go first?" } }],
    unreadable: [],
  };
  const answers: ManagerAnswersResponse = {
    workspace_id: 1,
    answers: [{ id: 9, at: AT, by: "lw-manager", kind: "AUT-SUMMARY", workspace_id: 1, run_id: "20261206-125135", session: 318, question: "Keep the run summary?", answer: "Keep summary", citations: [{ file: ".supervisor/jobs/lq-brief.md", quote: "keep the run summary for the owner" }] }],
    suggestions: [{ id: 10, at: AT, by: "lw-manager", workspace_id: 1, queue_id: 502, reason: "Docs pass is small and touches no shared file." }],
  };
  return {
    "GET /status": ok(cannedStatus()),
    "GET /agents": ok({ agents: [{ id: "wright", display_name: "Wright", avatar: { shape: "whale", hue: "accent" }, status: "active" }, { id: "lw-manager", display_name: "LW Manager", avatar: { shape: "octopus", hue: "crew-teal" }, status: "active" }] }),
    "GET /loomwright/overview": ok({ workspaces: [workspace] }),
    "GET /loomwright/workspaces/:id": ok(workspace),
    "GET /loomwright/workspaces/:id/automate-runs": ok(runsPage),
    "GET /loomwright/workspaces/:id/manager": ok(manager),
    "GET /loomwright/workspaces/:id/manager/questions": () => ok(s.questions),
    "PUT /loomwright/workspaces/:id/manager/questions": (req: FixtureRequest) => {
      s.saves.push(req.body);
      const body = req.body as { allowed_kinds: string[] };
      s.questions = { ...s.questions, allowed_kinds: body.allowed_kinds.map((kind) => ({ kind, state: "selectable" as const })), answers_nothing: body.allowed_kinds.length === 0 };
      return ok(s.questions);
    },
    "GET /loomwright/workspaces/:id/manager/answers": ok(answers),
    "GET /automate/run-queue": () => ok(s.queue),
    "PUT /automate/run-queue/limit": (req: FixtureRequest) => {
      s.limits.push(req.body);
      const runs = (req.body as { runs_at_once: number | null }).runs_at_once;
      s.queue = { ...s.queue, limit: runs === null ? { state: "unset", runs_at_once: null, effective: 1 } : { state: "set", runs_at_once: runs, effective: runs } };
      return ok({ limit: s.queue.limit });
    },
    "GET /loomwright/plugin-update": ok({ plugin: "loomwright@atelier", marketplace_name: "atelier", installed: { version: "18.10.0", reason: null }, marketplace: { version: "18.10.0", reason: null }, installed_pinned: true, binary: "/usr/local/bin/claude", commands: [], blockers: [], waiting: [], configured_dir: null, run: null, unattended: { enabled: false, set_at: null }, hold: { hold: null, sessions: [], last: null } }),
    "GET /loomwright/machine-watch": ok({ enabled: false, watcher: null, set_at: null, state: "off", granted: false, tool: "mcp__kernel__kernel_health_propose", pending_approval: null, holders: [], rule: null, crossing: null }),
    "GET /automate/paused-runs": ok(parked),
    "POST /automate/run-queue/:queue_id/move": (req: FixtureRequest) => {
      s.moves.push([req.params.queue_id, req.body]);
      return ok({ queued: s.queue.queued });
    },
    "POST /loomwright/workspaces/:id/actions/:action/start": (req: FixtureRequest) => {
      s.starts.push([req.params.action, req.body]);
      return ok({ mode: "auto", run: { id: 77, workspace_id: 1, action: "automate", args: null, started_by: "owner", mode_at_start: "auto", approval_id: null, session_id: null, status: "done", outcome: "queued: run queue 502, lw-manager's run", started_at: AT, finished_at: AT }, step: null, deduped: false });
    },
  };
}

async function open(s: State, tab: string | null): Promise<Page> {
  fixture = await startFixtureKernel({ routes: routes(s) as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1700 });
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, tab === null ? "#/loomwright" : `#/loomwright/1/${tab}`);
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.LQ5_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `lq5-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.screenshot({ path, fullPage: true, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("Queue: the blocking parked run first, this project's runs in order with why they wait, no Start, and Run next sends the owner's route", async ({}, testInfo) => {
  const s = state();
  const page = await open(s, "queue");
  await expect(page.getByTestId("loomwright-queue-blocked")).toContainText("holds this checkout");
  await expect(page.getByTestId("loomwright-queue-parked-run").first()).toHaveAttribute("data-blocking", "true");
  const rows = page.getByTestId("loomwright-queue-run");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).getByTestId("loomwright-queue-waiting")).toHaveText("Waiting: run 20261206-125135 is parked holding the run lock");
  await expect(rows.nth(1).getByTestId("loomwright-queue-suggestion")).toContainText("Docs pass is small");
  await expect(page.getByTestId("loomwright-queue-others")).toContainText("1 more run is queued in other projects");
  await screenshots(page, "queue", testInfo);

  // Start is on Runs; the Queue lists no plans.
  await expect(page.getByTestId("loomwright-queue-start")).toHaveCount(0);
  await expect(page.getByTestId("loomwright-plan")).toHaveCount(0);

  await rows.nth(1).getByTestId("loomwright-queue-next").click();
  await expect.poll(() => s.moves).toEqual([["502", { position: 1 }]]);
});

test("Runs: Plans lists the plans with something to start; the control counts and reveals the folder and settled plan, without Start; Start sends --backlog", async ({}, testInfo) => {
  const s = state();
  const page = await open(s, "runs");
  const start = page.getByTestId("loomwright-backlogs");
  const plans = start.getByTestId("loomwright-plan");
  await expect(plans).toHaveCount(2);
  await expect(start.getByRole("heading", { level: 3 })).toHaveText("Plans 2");
  const all = start.getByTestId("loomwright-backlogs-all");
  await expect(all).toHaveText("Show 2 with nothing to start: 1 settled, 1 folder");
  await screenshots(page, "runs-start", testInfo);
  await all.click();
  await expect(plans).toHaveCount(4);
  await expect(all).toHaveText("Hide 2 with nothing to start: 1 settled, 1 folder");
  await expect(start.getByTestId("loomwright-plan-start-button")).toHaveCount(2);
  const docs = start.locator(`[data-testid="loomwright-plan"][data-plan=".supervisor/requirements/docs/_BACKLOG-docs.md"]`);
  await docs.getByTestId("loomwright-plan-start-button").click();
  await expect(docs.getByTestId("loomwright-plan-start-outcome")).toHaveText("Queued at position 2.");
  expect(s.starts).toEqual([["automate", { args: ["--backlog", ".supervisor/requirements/docs/_BACKLOG-docs.md"] }]]);
});

test("Settings, Manager and questions: unset answers nothing, human-only codes can't be picked, no answer cap (D100), a save sends the owner's PUT", async ({}, testInfo) => {
  const s = state();
  const page = await open(s, "manager");
  await expect(page.getByTestId("loomwright-settings-kinds-count")).toHaveText("Nothing ticked, so every question comes to you");
  // The run limit is the overview's, not a project's (2026-12-13).
  await expect(page.getByTestId("loomwright-manager-questions")).toBeVisible();
  await expect(page.getByTestId("loomwright-run-limit")).toHaveCount(0);
  await expect(page.getByLabel("Runs at once")).toHaveCount(0);
  // D203: the answers the Manager gave are in Insights.
  await expect(page.getByTestId("loomwright-answer")).toHaveCount(0);
  const kind = (code: string) => page.locator(`[data-testid="loomwright-settings-kind"][data-kind="${code}"] input`);
  await expect(kind("LP-CLARIFY")).toHaveCount(0);
  await expect(kind("LP-SAVE-NOTE")).toHaveCount(0);
  const locked = page.getByTestId("loomwright-settings-kinds-locked");
  await locked.locator("summary").click();
  await expect(locked).toContainText("LP-CLARIFY");
  await expect(locked).toContainText("LP-SAVE-NOTE");
  await screenshots(page, "settings-manager", testInfo);

  // D100 (owner, 2026-12-15: "we need to get rid of this cap"): no cap field, and the tab says there is no limit.
  await expect(page.getByTestId("loomwright-settings-cap")).toHaveCount(0);
  await expect(page.getByLabel("Most answers per run")).toHaveCount(0);
  await expect(page.getByTestId("loomwright-settings-questions")).not.toContainText("cap");
  await kind("AUT-SUMMARY").check();
  await page.getByTestId("loomwright-settings-questions-save").click();
  await expect(page.getByTestId("loomwright-settings-questions")).toHaveAttribute("data-allowed", "1");
  expect(s.saves).toEqual([{ allowed_kinds: ["AUT-SUMMARY"] }]);
  await page.evaluate(() => {
    window.location.hash = "#/loomwright/1/insights";
  });
  await expect(page.getByTestId("loomwright-answer")).toContainText("keep the run summary for the owner");
});

test("Runs at once: one control on the overview beside Watch this machine; the Queue tab shows it read-only and links there", async ({}, testInfo) => {
  const s = state();
  const page = await open(s, "queue");
  const line = page.getByTestId("loomwright-queue-limit");
  await expect(line).toHaveText("Not set: one run at a time, across every project. Change it on the Loomwright page");
  await line.getByTestId("loomwright-queue-limit-link").click();
  await expect(page.getByTestId("screen-loomwright")).toHaveAttribute("data-route", "overview");
  const section = page.getByTestId("loomwright-run-limit");
  await expect(section).toBeVisible();
  await expect(section.getByTestId("loomwright-run-limit-help")).toContainText("It applies to every project; no project has its own.");
  await expect(page.getByTestId("loomwright-watch")).toBeVisible();
  // D139: the box shows the limit; the status says only what it doesn't, and Save shows once the box differs.
  await expect(section.getByTestId("loomwright-run-limit-now")).toHaveText("Not set, so one at a time. None running now, 3 waiting to start.");
  await expect(section.getByTestId("loomwright-run-limit-save")).toBeHidden();
  await section.getByLabel("Runs at once").fill("2");
  await section.getByTestId("loomwright-run-limit-save").click();
  await expect(section).toHaveAttribute("data-state", "set");
  await expect(section.getByLabel("Runs at once")).toHaveValue("2");
  await expect(section.getByTestId("loomwright-run-limit-now")).toHaveText("None running now, 3 waiting to start.");
  expect(s.limits).toEqual([{ runs_at_once: 2 }]);
  await screenshots(page, "run-limit-overview", testInfo);
});

test("Runs: every plan ready to start has Start, and the badges are explained", async ({}, testInfo) => {
  const s = state();
  const page = await open(s, "runs");
  const plans = page.getByTestId("loomwright-plan");
  await expect(plans).toHaveCount(2);
  await expect(plans.nth(0).getByTestId("loomwright-plan-start-button")).toBeEnabled();
  await expect(page.getByTestId("loomwright-backlogs-legend")).toContainText("Settled: every item is done or closed");
  await screenshots(page, "runs", testInfo);
});
