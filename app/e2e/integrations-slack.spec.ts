// The Integrations screen's Slack connector (D75 as amended by D76) in the built app against the fixture kernel
// (`./fixtures/integrations.ts`): one click (Connect, then Slack's consent page), the wait, the connected pane, the
// expired band, and a build that carries no Slack app. Run `npm run build` first.
//
// `shell.openExternal` is replaced in the main process before any click, so no run can open a real browser. This spec is
// the end-to-end check of the main process's allowlist for Slack: the consent page opens only because the main process
// remembered the slack connect's `authorize_url`. The jsdom tests use a fake bridge and cannot see that.
//
// Screenshots: with `PHASE9_SLACK_EVIDENCE=1` they are written to the committed evidence dir
// `docs/evidence/phase-9-slack/integrations/` (after deleting any PNG there this spec no longer names); otherwise to
// Playwright's per-test output dir. The spec asserts behaviour, never pixels.
//
// Regenerate (macOS): `cd app && npm run build && PHASE9_SLACK_EVIDENCE=1 npx playwright test e2e/integrations-slack.spec.ts --workers=1`
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page, TestInfo } from "@playwright/test";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { MCP_GROUPS, MCP_SERVER, integrationsFixture, leaveFirstPage } from "./fixtures/integrations";
import type { IntegrationsFixture, IntegrationsFixtureOptions } from "./fixtures/integrations";

const EVIDENCE = process.env.PHASE9_SLACK_EVIDENCE === "1";
const EVIDENCE_DIR = fileURLToPath(new URL("../../docs/evidence/phase-9-slack/integrations/", import.meta.url));
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const SHOT_SIZE = { width: 1180, height: 1000 } as const;
const SHOT_STATES = ["slack-none", "slack-connecting", "slack-connected", "slack-expired", "slack-unavailable"] as const;
type ShotState = (typeof SHOT_STATES)[number];
const shotName = (state: string, theme: Theme): string => `integrations-${state}-${theme}.png`;
const EXPECTED = SHOT_STATES.flatMap((state) => THEMES.map((theme) => shotName(state, theme)));

/** The screen's test ids, copied from `INTEGRATIONS_TEST_IDS` (see the phase 8 spec for why); the last test checks them. */
const IDS = {
  screen: "screen-integrations",
  rowSlack: "integrations-row-slack",
  mcp: "integrations-mcp",
  mcpConnect: "integrations-mcp-connect",
  mcpWait: "integrations-mcp-wait",
  mcpCancel: "integrations-mcp-cancel",
  mcpExpired: "integrations-mcp-expired",
  mcpReconnect: "integrations-mcp-reconnect",
  mcpWorkspace: "integrations-mcp-workspace",
  mcpTick: "integrations-mcp-tick",
  mcpRefused: "integrations-mcp-refused",
  mcpRetry: "integrations-mcp-retry",
} as const;
const MODEL_SOURCE = fileURLToPath(new URL("../src/screens/integrations/model.ts", import.meta.url));
const RUN_START = Date.now();

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
const pageErrors: string[] = [];

test.beforeAll(() => {
  if (!EVIDENCE) return;
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  for (const file of readdirSync(EVIDENCE_DIR)) if (file.endsWith(".png") && !EXPECTED.includes(file)) rmSync(join(EVIDENCE_DIR, file));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
  expect(pageErrors.splice(0), "the window logged no uncaught page errors").toEqual([]);
});

async function launchWith(options: IntegrationsFixtureOptions = {}): Promise<{ readonly fx: IntegrationsFixture; readonly page: Page }> {
  const fx = integrationsFixture(options);
  fixture = await startFixtureKernel(fx.options);
  fx.attach(fixture);
  app = await launchApp(fixture.env);
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened?: string[] };
    g.__opened = [];
    shell.openExternal = (url: string): Promise<void> => {
      g.__opened?.push(url);
      return Promise.resolve();
    };
  });
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await app.evaluate(({ BrowserWindow }, size) => {
    for (const win of BrowserWindow.getAllWindows()) win.setContentSize(size.width, size.height);
  }, SHOT_SIZE);
  await page.evaluate(() => {
    window.location.hash = "#/integrations";
  });
  await expect(page.getByTestId(IDS.screen)).toBeVisible();
  if (fx.startsEmpty) await leaveFirstPage(page);
  const running = fixture;
  await expect.poll(() => running.requests.some((request) => request.path === "/events/stream")).toBe(true);
  return { fx, page };
}

async function openedUrls(): Promise<string[]> {
  if (app === undefined) throw new Error("no app is running");
  return app.evaluate(() => (globalThis as unknown as { __opened?: string[] }).__opened ?? []);
}

const byId = (page: Page, id: string): Locator => page.getByTestId(id);

async function shoot(page: Page, state: ShotState, testInfo: TestInfo): Promise<void> {
  const dir = EVIDENCE ? EVIDENCE_DIR : testInfo.outputPath("shots");
  mkdirSync(dir, { recursive: true });
  await page.mouse.move(0, 0);
  const grounds: string[] = [];
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    grounds.push(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ground").trim()));
    const path = join(dir, shotName(state, theme));
    await page.screenshot({ path, animations: "disabled", scale: "css" });
    expect(statSync(path).size, `${shotName(state, theme)} was written`).toBeGreaterThan(1000);
  }
  expect(grounds[0], "the dark tokens applied").not.toBe(grounds[1]);
  await page.evaluate(() => {
    delete document.documentElement.dataset.theme;
  });
}

test("D76: Slack connects in one click: Connect sends no body and opens exactly Slack's consent page, and the connected pane lists Slack's tools", async ({}, testInfo) => {
  const { fx, page } = await launchWith();
  const home = page.url();
  const pane = byId(page, IDS.mcp);

  await byId(page, IDS.rowSlack).click();
  await expect(pane).toHaveAttribute("data-kind", "slack");
  await expect(pane).toHaveAttribute("data-state", "none");
  await expect(byId(page, IDS.mcpConnect)).toHaveText("Connect Slack");
  await expect(byId(page, IDS.mcpConnect)).toBeEnabled();
  await expect(pane.locator("input"), "nothing to fill in").toHaveCount(0);
  await shoot(page, "slack-none", testInfo);

  // A consent page the kernel never answered is refused by the main process.
  const asked = await page.evaluate((url) => (window as unknown as { api: { openExternal(url: string): Promise<boolean> } }).api.openExternal(url), "https://slack.com/oauth/v2_user/authorize?state=not-answered");
  expect(asked, "an unanswered address is not openable").toBe(false);
  expect(await openedUrls()).toEqual([]);

  await byId(page, IDS.mcpConnect).click();
  await expect(byId(page, IDS.mcpWait)).toHaveAttribute("data-phase", "waiting");
  expect(fx.mcpConnects).toEqual(["slack"]);
  expect(fx.mcpConnectBodies, "one click: no client ID, no secret").toEqual([undefined]);
  const [url] = fx.mcpUrls;
  await expect.poll(openedUrls, { message: "the main process opened exactly Slack's authorize_url" }).toEqual([url]);
  await expect(pane).toHaveAttribute("data-state", "connecting");
  await shoot(page, "slack-connecting", testInfo);

  fx.changeMcp("slack", "connected");
  await expect(pane).toHaveAttribute("data-state", "connected");
  await expect(byId(page, IDS.mcpWorkspace)).toHaveText(MCP_SERVER.slack);
  await expect(byId(page, IDS.rowSlack)).toContainText("Nobody can use it yet");
  // One box per group and agent, none ticked.
  await expect(byId(page, IDS.mcpTick)).toHaveCount(MCP_GROUPS.slack.length * 3);
  await expect(pane.locator("input:checked")).toHaveCount(0);
  expect(fx.mcpCancels).toEqual([]);
  await shoot(page, "slack-connected", testInfo);
  expect(page.url()).toBe(home);
});

test("D76: a build without the Slack app answers client_unavailable, the pane says so, and nothing opens", async ({}, testInfo) => {
  const { fx, page } = await launchWith();
  fx.refuseMcpConnect({ status: 409, error: "client_unavailable", message: "this build of Studio carries no app for this service, so it cannot connect" });
  await byId(page, IDS.rowSlack).click();
  await byId(page, IDS.mcpConnect).click();
  await expect(byId(page, IDS.mcpRefused)).toHaveAttribute("data-refusal", "client_unavailable");
  await expect(byId(page, IDS.mcpRefused)).toContainText("Slack isn't available in this build");
  await expect(byId(page, IDS.mcpRetry), "no retry for a build without the app").toHaveCount(0);
  expect(await openedUrls()).toEqual([]);
  await shoot(page, "slack-unavailable", testInfo);
});

test("D76: an expired Slack shows its band, and Reconnect is the same one click", async ({}, testInfo) => {
  const { fx, page } = await launchWith({ mcp: { slack: "connected" } });
  const pane = byId(page, IDS.mcp);
  await byId(page, IDS.rowSlack).click();
  await expect(pane).toHaveAttribute("data-state", "connected");
  fx.changeMcp("slack", "expired");
  await expect(pane).toHaveAttribute("data-state", "expired");
  await expect(byId(page, IDS.mcpExpired)).toHaveAttribute("role", "alert");
  await expect(byId(page, IDS.mcpReconnect)).toBeVisible();
  await shoot(page, "slack-expired", testInfo);

  await byId(page, IDS.mcpReconnect).click();
  await expect(byId(page, IDS.mcpWait)).toHaveAttribute("data-phase", "waiting");
  expect(fx.mcpConnects).toEqual(["slack"]);
  expect(fx.mcpConnectBodies).toEqual([undefined]);
  await expect.poll(openedUrls).toEqual([fx.mcpUrls[0]]);
  await byId(page, IDS.mcpCancel).click();
  await expect.poll(() => fx.mcpCancels).toEqual(["slack"]);
});

test("without PHASE9_SLACK_EVIDENCE nothing under the tracked evidence dir changed during the run", () => {
  test.skip(EVIDENCE, "an evidence run writes the tracked dir on purpose");
  let files: string[] = [];
  try {
    files = readdirSync(EVIDENCE_DIR);
  } catch {
    // No committed evidence dir: nothing could have been written to it.
  }
  expect(files.filter((file) => statSync(join(EVIDENCE_DIR, file)).mtimeMs > RUN_START)).toEqual([]);
});

test("the evidence README lists every screenshot, and nothing else, and the folder holds those files", () => {
  const readme = readFileSync(join(EVIDENCE_DIR, "README.md"), "utf8");
  const listed = new Set(readme.match(/integrations-[a-z-]+-(?:light|dark)\.png/g) ?? []);
  expect([...listed].sort()).toEqual([...EXPECTED].sort());
  const onDisk = readdirSync(EVIDENCE_DIR).filter((file) => file.endsWith(".png"));
  expect(onDisk.sort()).toEqual([...EXPECTED].sort());
});

test("the test ids this spec targets are the ones INTEGRATIONS_TEST_IDS in model.ts defines", () => {
  const source = readFileSync(MODEL_SOURCE, "utf8");
  const defined = new Set([...source.matchAll(/^\s+\w+: "([^"]+)",?$/gm)].map((match) => match[1]));
  expect(Object.values(IDS).filter((id) => !defined.has(id))).toEqual([]);
});
