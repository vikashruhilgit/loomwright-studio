// The AI for each step section (D147) in the built app against the fixture kernel: a project that sends its PR review to Grok
// (allowed to read the repo, not to edit code), so the review step runs on Grok and the fix step falls back to Claude
// with why; Cursor asked for and not allowed; Codex, Gemini and Copilot not on this Mac. On an install without the
// routing writes it is read only; with them (step 3) the owner changes a step and a stage, sees what Save's provider
// check sends before pressing it, and an Allow waits on its approval card. Also the tab on an install that doesn't
// report routing (18.28.0), and Merging and lanes' one-line row. Each element's light and dark
// screenshot goes to the test's output dir, or to `AI_ROUTING_SHOTS=<dir>` (the PR's evidence). Run `npm run build`
// first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from the components.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page, TestInfo } from "@playwright/test";
import type { AiRoutingView, DetectResponse, LoomwrightWorkspaceResponse, RoutingSeat, RoutingStatus, RoutingWrites } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/studio-sandbox";
const REPO = "vikashruhilgit/studio-sandbox";
const AT = "2026-12-18T08:00:00.000Z";
const VERSION = "18.29.0";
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
  repo: REPO,
  state: "ready",
  loomwright: { plugin_version: VERSION },
  reports: [],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: { plugin_version: VERSION, from_version: null, pending: [], withheld: [], effects: "declared" },
  running: { loomwright: { state: "idle", run_ids: [] }, sessions: [] },
  actions: [],
  bodies: {},
  stale_bodies: {},
};

const READ = ["plan_reviewer", "orchestrator", "rubric_grader", "heal_voter", "refute", "drain_reviewer", "fallback_reviewer", "evaluate_reviewer", "postmortem_classifier", "dreaming_analysis", "capability_check", "red_team", "code_reviewer", "product_owner"];
const WRITE = ["worker", "heal_fix", "drain_fix"];
const seat = (id: string, over: Partial<RoutingSeat> = {}): RoutingSeat => ({ id, kind: WRITE.includes(id) ? "write" : "read", provider: "claude", model: null, source: "default", reason: null, on_unavailable: "fallback_to_default", configured: null, ...over });

const over: Record<string, Partial<RoutingSeat>> = {
  drain_reviewer: { provider: "grok", model: "grok-4", source: "config", configured: "grok:grok-4" },
  evaluate_reviewer: { provider: "grok", model: "grok-4", source: "config", configured: "grok:grok-4" },
  drain_fix: { provider: "claude", source: "config", reason: "write_not_granted", configured: "grok:grok-4" },
  red_team: { provider: "claude", source: "config", reason: "provider_not_granted", configured: "cursor" },
};
const status: RoutingStatus = {
  repo: REPO,
  routing_state: "present",
  on_unavailable: null,
  grants: ["grok"],
  write_grants: {},
  requested: ["grok", "cursor"],
  seats: [...READ, ...WRITE].map((id) => seat(id, over[id])),
};

const detect = {
  checked_at: AT,
  shell_ok: true,
  ai: [
    { id: "claude", name: "Claude", kind: "anthropic", found: true, dir: "/opt/homebrew/bin", version: "2.1.284", login: "logged_in" },
    { id: "grok", name: "Grok", kind: "routed", found: true, dir: "/opt/homebrew/bin", version: "0.9.12", login: null },
    { id: "codex", name: "Codex", kind: "routed", found: false, dir: null, version: null, login: null },
    { id: "gemini", name: "Gemini", kind: "routed", found: false, dir: null, version: null, login: null },
    { id: "cursor-agent", name: "Cursor agent", kind: "routed", found: true, dir: "/Users/owner/.local/bin", version: "2026.12.01", login: null },
    { id: "copilot", name: "Copilot", kind: "routed", found: false, dir: null, version: null, login: null },
  ],
  tools: [],
  env: [],
  files: [],
  mcp_servers: [],
  apps: [],
  models: {},
} as unknown as DetectResponse;

const ok = (body: unknown) => () => ({ status: 200, body });

const READ_ONLY: RoutingWrites = { save: false, grants: false, why: `This Loomwright (${VERSION}) can't change its AI routing from Studio yet. Loomwright's AI routing writes come in a release after 18.28.0; update Loomwright to change it here.` };
const WRITABLE: RoutingWrites = { save: true, grants: true, why: null };

const heldRun = { id: 41, workspace_id: 1, action: "routing.grant", args: null, started_by: "owner", mode_at_start: "ask", approval_id: 77, session_id: null, status: "awaiting_approval", outcome: null, started_at: AT, finished_at: null };

function routes(routing: AiRoutingView) {
  return {
    "POST /loomwright/workspaces/:id/ai-routing/grants": () => ({ status: 202, body: { ok: false, awaiting_approval: true, run: heldRun, runs: [], routing } }),
    "GET /loomwright/action-runs/:id": ok({ run: heldRun }),
    "GET /status": ok(cannedStatus()),
    "GET /loomwright/overview": ok({ workspaces: [workspace] }),
    "GET /loomwright/workspaces/:id": ok(workspace),
    "GET /loomwright/workspaces/:id/ai-routing": ok({ workspace_id: 1, routing }),
    "GET /detect": ok(detect),
    "GET /loomwright/workspaces/:id/manager": ok({ workspace_id: 1, manager: "lw-manager", set_at: AT, status: { state: "assigned", manager: "LW Manager" } }),
    "GET /loomwright/workspaces/:id/manager/questions": ok({ workspace_id: 1, allowed_kinds: [], set_at: null, answers_nothing: true, selectable: [], catalog: { version: VERSION, codes: [] } }),
    "GET /loomwright/workspaces/:id/manager/answers": ok({ workspace_id: 1, answers: [] }),
    "GET /standing-answers": ok({ workspace_id: 1, standing_answers: [] }),
    "GET /agents": ok({ agents: [{ id: "lw-manager", display_name: "LW Manager", avatar: { shape: "fish", hue: "crew-teal" }, status: "active", created_by: null, approval_id: null, model: null, settings_error: null, tokens_today: 0, tokens_per_day: null }] }),
    "GET /loomwright/workspaces/:id/wave-mode": ok({ workspace_id: 1, wave: { state: "available", value: "on", source: "default", repo: REPO, advisory: null, plugin_version: VERSION } }),
    "GET /loomwright/workspaces/:id/merge-mode": ok({ workspace_id: 1, merge: { state: "available", value: "ask", source: "default", repo: REPO, advisory: null, plugin_version: VERSION } }),
    "GET /loomwright/workspaces/:id/merge-overlap/policy": ok({ workspace_id: 1, repo: REPO, supported: true, why: null, policy: { mode: "warn", source: "default", note: null, simple: { max_files: 2, max_hunks: 3, max_hunk_lines: 20 } } }),
  };
}

async function open(routing: AiRoutingView, hash: string): Promise<Page> {
  fixture = await startFixtureKernel({ routes: routes(routing) as never });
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

/** Every stage is one closed line at first: open them all, or the named ones. */
async function openStages(tab: Locator, ids: readonly string[] = ["plan", "build", "self-heal", "pr", "one-off"]): Promise<void> {
  for (const id of ids) await tab.getByTestId(`loomwright-routing-stage-${id}`).locator("summary").click();
}

async function shots(page: Page, target: Locator, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.AI_ROUTING_SHOTS;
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

test("AI routing: every step by stage, what it runs on and why; read only on an install without the writes", async ({}, testInfo) => {
  const page = await open({ state: "available", status, plugin_version: VERSION, writes: READ_ONLY }, "#/loomwright/1/ai-routing");
  const tab = page.getByTestId("loomwright-ai-routing");
  // A closed stage still says a step isn't where the project asked.
  await expect(tab.getByTestId("loomwright-routing-step-drain_fix")).toBeHidden();
  await expect(tab.getByTestId("loomwright-routing-stage-pr").locator("summary")).toContainText("1 not on the AI you chose");
  await openStages(tab);
  await expect(tab.getByTestId("loomwright-routing-step-drain_fix")).toBeVisible();
  await expect(tab.getByTestId("loomwright-routing-step-drain_fix")).toContainText("Uses Claude: Grok isn't allowed to edit code here");
  await expect(tab.getByTestId("loomwright-routing-step-drain_reviewer")).toContainText("Grok · grok-4");
  await expect(tab.getByTestId("loomwright-routing-provider-grok")).toContainText("Installed · 0.9.12");
  await expect(tab.getByTestId("loomwright-routing-provider-cursor")).toContainText("Asked for, not allowed");
  await expect(tab.getByTestId("loomwright-routing-providers-absent")).toHaveText("Not on this Mac: Codex, Gemini, Copilot.");
  await expect(tab.locator("select, input")).toHaveCount(0);
  await expect(tab.getByTestId("loomwright-routing-readonly")).toContainText("can't change its AI routing from Studio yet");
  await shots(page, tab, "ai-routing", testInfo);
});

test("AI routing: change a step and a stage; Save says what Loomwright's check sends before it is pressed", async ({}, testInfo) => {
  const page = await open({ state: "available", status, plugin_version: VERSION, writes: WRITABLE }, "#/loomwright/1/ai-routing");
  const tab = page.getByTestId("loomwright-ai-routing");
  await openStages(tab, ["self-heal"]);
  await tab.getByTestId("loomwright-routing-stage-pick-self-heal").selectOption("grok");
  await tab.getByTestId("loomwright-routing-pick-heal_fix").selectOption("");
  await expect(tab.getByTestId("loomwright-routing-stage-pick-self-heal")).toHaveValue("mixed");
  await expect(tab.getByTestId("loomwright-routing-step-unsaved-refute")).toHaveText("Not saved yet. Now: Claude");
  await expect(tab.getByTestId("loomwright-routing-foot-state")).toHaveText("3 changes not saved yet.");
  // Closed again, the stage still says it holds changes that aren't saved.
  await openStages(tab, ["self-heal"]);
  await expect(tab.getByTestId("loomwright-routing-stage-self-heal").locator("summary")).toContainText("3 not saved");
  await openStages(tab, ["self-heal"]);
  await expect(tab.getByTestId("loomwright-routing-check-note")).toContainText("about 14,523 tokens");
  await expect(tab.getByTestId("loomwright-routing-allow-cursor")).toBeVisible();
  await expect(tab.getByTestId("loomwright-routing-save")).toBeEnabled();
  await shots(page, tab, "ai-routing-editing", testInfo);
});

test("AI routing: Allow… waits on its approval card; nothing is sent until the owner decides it", async ({}, testInfo) => {
  const page = await open({ state: "available", status, plugin_version: VERSION, writes: WRITABLE }, "#/loomwright/1/ai-routing");
  const tab = page.getByTestId("loomwright-ai-routing");
  await tab.getByTestId("loomwright-routing-allow-cursor").click();
  await expect(tab.getByTestId("loomwright-routing-held")).toContainText("Allow Cursor: waiting for your OK in Approvals. Nothing is sent until you decide it there.");
  await expect(tab.getByTestId("loomwright-routing-held-open")).toHaveAttribute("href", "#/approvals/77");
  await expect(tab.getByTestId("loomwright-routing-allow-cursor")).toBeDisabled();
  await shots(page, tab, "ai-routing-allow-held", testInfo);
});

test("AI routing on an install that doesn't report it says why, and nothing else", async ({}, testInfo) => {
  const why = "This Loomwright (18.28.0) doesn't report its AI routing. Loomwright's AI routing report comes in a release after 18.28.0; update Loomwright to see it here.";
  const page = await open({ state: "absent", why, plugin_version: "18.28.0" }, "#/loomwright/1/ai-routing");
  const tab = page.getByTestId("loomwright-ai-routing");
  await expect(tab.getByTestId("loomwright-routing-why")).toHaveText(why);
  await expect(tab.getByTestId("loomwright-routing-providers")).toHaveCount(0);
  await shots(page, tab, "ai-routing-absent", testInfo);
});

test("Settings lists AI for each step; it opens at its own address with the routing in one line", async ({}, testInfo) => {
  const page = await open({ state: "available", status, plugin_version: VERSION, writes: WRITABLE }, "#/loomwright/1/run-settings");
  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "AI for each step" }).click();
  await expect(page).toHaveURL(/#\/loomwright\/1\/ai-routing$/);
  const tab = page.getByTestId("loomwright-ai-routing");
  await expect(tab.getByTestId("loomwright-routing-summary")).toHaveText("15 of 17 steps on Claude · 2 on Grok.");
  for (const width of [1280, 760]) {
    await page.setViewportSize({ width, height: 1400 });
    await shots(page, page.getByTestId("loomwright-project"), `settings-ai-routing-${width}`, testInfo);
  }
});
