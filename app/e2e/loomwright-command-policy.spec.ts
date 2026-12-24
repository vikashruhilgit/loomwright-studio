// 2026-12-11 (owner): Studio reads what Loomwright declares about each command. In the built app against the fixture
// kernel: setup's card offers its modules as a picker, each with its own effect (base-branch only changes the
// checkout, never "Pushes or opens PRs"), and a Run sends [module, value]; an install Studio has not checked says so
// on the Requirements tab instead of "does not declare". It writes each view's light and dark screenshot: to the test's
// output dir, or to `COMMAND_POLICY_SHOTS=<dir>`. Run `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from `ActionCard.tsx` and `RequirementsTab.tsx`.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page, TestInfo } from "@playwright/test";
import type { LoomwrightCatalogueEntry, LoomwrightWorkspaceResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/studio-work/loomwright";
const THEMES = ["light", "dark"] as const;
const LOCAL = "It may change files in loomwright on this Mac; it pushes nothing.";

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
const pageErrors: string[] = [];
const startBodies: unknown[] = [];

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
  expect(pageErrors.splice(0), "the window logged no uncaught page errors").toEqual([]);
});

const setupEntry: LoomwrightCatalogueEntry = {
  name: "setup",
  kind: "command",
  description: "Umbrella setup command: status dashboard plus guided configuration for every optional plugin capability.",
  effect: "outward",
  exclusive: false,
  needs_input: [],
  secret_input: false,
  refuses: null,
  report: null,
  source: "contract",
  mode: "ask",
  forced_manual: null,
  handled_by: null,
  changes: "It may push branches and open or update pull requests for loomwright on GitHub; it never merges.",
  last_run: null,
  unavailable: null,
  // 18.16.0's own `subcommands` and `effect_by` for setup (help words left out).
  modules: [
    { name: "base-branch", effect: "local-write", changes: LOCAL },
    { name: "beads", effect: "read", changes: "It only reads loomwright; it changes nothing." },
    { name: "memory", effect: "outward", changes: "It may push branches and open or update pull requests for loomwright on GitHub; it never merges." },
    { name: "providers", effect: "local-write", changes: LOCAL },
    { name: "rules", effect: "local-write", changes: LOCAL },
    { name: "statusline", effect: "local-write", changes: LOCAL },
  ],
};

const workspace: LoomwrightWorkspaceResponse = {
  workspace_id: 1,
  path: CHECKOUT,
  repo: "vikashruhilgit/loomwright",
  state: "ready",
  loomwright: { plugin_version: "18.16.0", cockpit_status: "unchecked" },
  reports: [],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: { plugin_version: "18.16.0", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "idle", run_ids: [] }, sessions: [] },
  actions: [setupEntry],
  bodies: {},
  stale_bodies: {},
};

const ok = (body: unknown) => ({ status: 200, body });

async function open(hash: string): Promise<Page> {
  startBodies.splice(0);
  fixture = await startFixtureKernel({
    routes: {
      "GET /status": ok(cannedStatus()),
      "GET /agents": ok({ agents: [] }),
      "GET /loomwright/overview": ok({ workspaces: [workspace] }),
      "GET /loomwright/workspaces/:id": ok(workspace),
      "GET /loomwright/workspaces/:id/manager": ok({ workspace_id: 1, manager: null, set_at: null, status: { state: "none", last_offer: null } }),
      "POST /loomwright/workspaces/:id/actions/:action/start": (req: { body: unknown }) => {
        startBodies.push(req.body);
        return ok({
        mode: "ask",
        run: { id: 3, workspace_id: 1, action: "setup", args: "{}", started_by: "owner", mode_at_start: "ask", status: "awaiting_approval", approval_id: 8, session_id: null, outcome: null, started_at: "2026-12-11T09:00:00.000Z", finished_at: null },
        step: null,
        inputs: [],
        forced_manual: null,
        });
      },
    } as never,
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  return page;
}

async function screenshots(page: Page, target: Locator, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.COMMAND_POLICY_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `command-policy-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await target.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("setup's card: a module picker with each module's own effect, and Run sends [module, value]", async ({}, testInfo) => {
  const page = await open("#/loomwright/1/actions");
  const card = page.locator('[data-testid="loomwright-card"][data-action="setup"]');
  await expect(card).toBeVisible();
  await expect(card.getByTestId("loomwright-effect")).toHaveText("Pushes or opens PRs");
  await card.getByTestId("loomwright-module").selectOption("base-branch");
  await expect(card.getByTestId("loomwright-effect")).toHaveText("Changes this checkout");
  await card.getByTestId("loomwright-args").fill("main");
  await expect(card.getByTestId("loomwright-changes")).toHaveText(`${LOCAL} With args: base-branch main.`);
  await screenshots(page, card, "setup-picker", testInfo);
  await card.getByTestId("loomwright-run").click();
  await expect.poll(() => startBodies).toEqual([{ args: ["base-branch", "main"] }]);
});

test("an install Studio has not checked says so on the Requirements tab", async ({}, testInfo) => {
  const page = await open("#/loomwright/1/requirements");
  const note = page.getByTestId("lw-req-board-absent");
  await expect(note).toHaveText("Studio hasn't checked Loomwright 18.16.0 yet, so it doesn't read its backlog report. So this tab shows no states, runs, PRs or lanes.");
  await screenshots(page, page.getByTestId("lw-req-board-absent"), "unchecked", testInfo);
});
