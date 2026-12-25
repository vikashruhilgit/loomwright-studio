// Settings › AI providers in the built app (D201): who pays for each AI, the way to use Grok, and the page's layout at the
// default window and the smallest, light and dark. The words of every state are covered by
// `src/screens/settings/AiProviders.test.tsx`; this is what jsdom can't see. AI_PROVIDERS_EVIDENCE=1 writes the pictures to
// `docs/design/evidence/ai-providers/`, else they go to the test's output dir.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { SignInsResponse } from "../src/api/contract";
import { SETTINGS_TEST_IDS as IDS } from "../src/screens/settings/model";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRoute } from "./fixture-kernel";
import { settingsFixture } from "./fixtures/settings";
import { launchApp } from "./electron-harness";

const EVIDENCE = fileURLToPath(new URL("../../docs/design/evidence/ai-providers/", import.meta.url));

let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;
test.afterEach(async () => {
  await app?.close();
  await kernel?.close();
  app = undefined;
  kernel = undefined;
});

const seat = (id: string, provider: string) => ({ id, kind: "read", provider, model: null, source: null, reason: null, on_unavailable: null, configured: null });
const routing = (grants: readonly string[], seats: readonly unknown[]) => ({
  routing: { state: "available", plugin_version: "19.1.0", writes: { save: true, grants: true, why: null }, status: { repo: null, routing_state: "present", on_unavailable: null, grants, write_grants: {}, requested: [], seats } },
});
const PROJECTS: Readonly<Record<string, unknown>> = {
  "1": routing(["grok"], [seat("worker", "claude"), seat("drain_reviewer", "grok"), seat("refute", "claude")]),
  "2": routing([], [seat("worker", "claude"), seat("drain_reviewer", "claude"), seat("refute", "claude")]),
};
const saved = (id: number, name: string) => ({ id, path: `/Users/owner/work/${name}`, repo: `owner/${name}`, added_at: "2026-12-01T10:00:00.000Z", last_used_at: "2026-12-24T10:00:00.000Z", state: "ready" as const });

async function open(signIns?: SignInsResponse["tools"], broken = false): Promise<Page> {
  const fx = settingsFixture({
    workspaces: [saved(1, "web-shop"), saved(2, "notes-app")],
    ...(signIns === undefined ? {} : { signIns }),
    extra: {
      runs_provider: { in_use: "cli-login", chosen: "cli-login" },
      providers: [
        { id: "subscription-token", account: null, health: { status: "ok" }, in_use: true },
        { id: "cli-login", account: null, health: { status: "ok" }, in_use: false },
        { id: "api-key", account: null, health: { status: "missing" }, in_use: false },
      ],
    },
  });
  const fail: FixtureRoute = () => ({ status: 500, body: { error: "detect_failed" } });
  kernel = await startFixtureKernel({
    ...fx.options,
    routes: {
      ...fx.options.routes,
      "GET /loomwright/workspaces/:id/ai-routing": (req) => ({ status: 200, body: { workspace_id: Number(req.params.id), ...(PROJECTS[req.params.id ?? ""] as object) } }),
      ...(broken ? { "GET /detect/sign-ins": fail } : {}),
    },
  });
  fx.attach(kernel);
  app = await launchApp(kernel.env);
  const page = await (app as ElectronApplication).firstWindow();
  await page.evaluate(() => {
    window.location.hash = "#/settings/ai-providers";
  });
  await expect(page.getByTestId(IDS.aiPayRow)).toHaveCount(2);
  await expect(page.getByTestId(IDS.aiProject)).toHaveCount(2);
  return page;
}

/** Light at the default window and dark at the smallest: nothing wider than its pane, no control cut off. */
async function shots(page: Page, name: string, info: TestInfo): Promise<void> {
  if (process.env.AI_PROVIDERS_EVIDENCE === "1") mkdirSync(EVIDENCE, { recursive: true });
  for (const [theme, width] of [
    ["light", 1180],
    ["dark", 900],
  ] as const) {
    await app?.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]?.setSize(w, 1100), width);
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
      return new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    }, theme);
    const pane = await page.locator(".content").evaluate((el) => ({ need: el.scrollWidth, have: el.clientWidth }));
    expect(pane.need, `${name} fits at ${width}px`).toBeLessThanOrEqual(pane.have);
    const file = `${name}-${theme}-${width}.png`;
    await page.screenshot({ path: process.env.AI_PROVIDERS_EVIDENCE === "1" ? join(EVIDENCE, file) : info.outputPath(file), animations: "disabled" });
  }
}

test("Claude's payment is in Claude's row, and Change opens the choice there", async ({}, info) => {
  const page = await open();
  const claude = page.locator('[data-ai="claude"]');
  await expect(claude.getByRole("region", { name: "How Claude is paid for" })).toContainText("This is only about Claude.");
  await expect(page.locator('[data-ai="grok"]').getByTestId(IDS.aiPaidBy)).toContainText("Your Grok account");
  await expect(page.locator('[data-ai="grok"]').getByTestId(IDS.aiState)).toHaveText("Signed in, in use");
  await shots(page, "in-use", info);
  await claude.getByRole("button", { name: "Change: Studio's own sessions" }).click();
  await expect(page.getByTestId(IDS.choice)).toBeVisible();
  await shots(page, "change-payment", info);
});

test("Use Grok leads from a sign-in to a project's own steps", async ({}, info) => {
  const page = await open();
  await page.getByTestId(IDS.aiUseGrok).click();
  await shots(page, "use-grok", info);
  await page.getByRole("button", { name: "Choose in web-shop" }).click();
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe("#/loomwright/1/ai-routing");
});

test("not signed in: one line to paste, and nothing else to do first", async ({}, info) => {
  const page = await open([
    { id: "grok", name: "Grok", found: true, login: "not_logged_in", via: null, models: null },
    { id: "cursor-agent", name: "Cursor", found: true, login: "logged_in", via: null, models: null },
  ]);
  await page.getByTestId(IDS.aiUseGrok).click();
  await expect(page.getByTestId(IDS.aiCommand)).toHaveText("grok login");
  await shots(page, "signed-out", info);
});

test("a look that fails says so, and Claude's payment stays usable", async ({}, info) => {
  const page = await open(undefined, true);
  await expect(page.getByTestId(IDS.aiFailed)).toBeVisible();
  await expect(page.getByRole("button", { name: "Change: Studio's own sessions" })).toBeEnabled();
  await shots(page, "look-failed", info);
});
