// The redesigned Integrations page (D205, `docs/design/mockups/integrations-redesign.html`) in the built app against the
// fixture kernel: the first-time page, ticks saved from the page and kept through a refused save, and the layout (columns
// where everyone fits, the same boxes by person where they do not, never sideways scrolling). Run `npm run build` first.
//
// Screenshots: with `INTEGRATIONS_TICKS_EVIDENCE=1` they are written to `docs/evidence/integrations-redesign/`; otherwise to
// Playwright's per-test output dir. "wide" is 1180px and "narrow" the window's own minimum, 900px, each light and dark.
//
// Regenerate (macOS): `cd app && npm run build && INTEGRATIONS_TICKS_EVIDENCE=1 npx playwright test e2e/integrations-ticks.spec.ts --workers=1`
import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page, TestInfo } from "@playwright/test";
import type { RosterEntry } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { MCP_TOOLS, integrationsFixture, leaveFirstPage } from "./fixtures/integrations";
import type { IntegrationsFixture, IntegrationsFixtureOptions } from "./fixtures/integrations";
import { ADA, MASON, WRIGHT } from "./fixtures/team";

const EVIDENCE = process.env.INTEGRATIONS_TICKS_EVIDENCE === "1";
const EVIDENCE_DIR = fileURLToPath(new URL("../../docs/evidence/integrations-redesign/", import.meta.url));
const WIDTHS = { wide: 1180, narrow: 900 } as const;
const SHOTS = ["first", "not-connected", "waiting", "nobody", "some", "partly", "many", "off", "failed", "kernel", "disconnect"] as const;
const EXPECTED = SHOTS.flatMap((state) => Object.keys(WIDTHS).flatMap((width) => ["light", "dark"].map((theme) => `${state}-${width}-${theme}.png`)));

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

const id = (page: Page, testId: string): Locator => page.getByTestId(testId);

async function launch(options: IntegrationsFixtureOptions = {}): Promise<{ readonly fx: IntegrationsFixture; readonly page: Page }> {
  const fx = integrationsFixture(options);
  fixture = await startFixtureKernel(fx.options);
  fx.attach(fixture);
  app = await launchApp(fixture.env);
  await app.evaluate(({ shell }) => {
    shell.openExternal = () => Promise.resolve();
  });
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => {
    window.location.hash = "#/integrations";
  });
  await expect(id(page, "screen-integrations")).toBeVisible();
  return { fx, page };
}

async function width(page: Page, px: number): Promise<void> {
  await app?.evaluate(({ BrowserWindow }, w) => {
    for (const win of BrowserWindow.getAllWindows()) win.setContentSize(w, 860);
  }, px);
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(px);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

/** Nothing on the page is wider than its box: neither the page, the list, nor the pane scrolls sideways. */
async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".integrations, .integrations-list, .integrations-detail, .integrations-first")].filter((el) => el.scrollWidth > el.clientWidth).map((el) => `${el.className} ${el.scrollWidth} > ${el.clientWidth}`),
  );
  expect(wide).toEqual([]);
}

async function shoot(page: Page, state: (typeof SHOTS)[number], testInfo: TestInfo): Promise<void> {
  const dir = EVIDENCE ? EVIDENCE_DIR : testInfo.outputPath("shots");
  mkdirSync(dir, { recursive: true });
  await page.mouse.move(0, 0);
  for (const [name, px] of Object.entries(WIDTHS)) {
    await width(page, px);
    await expectNoSidewaysScroll(page);
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      // The theme change fades some grounds: every running transition ends first, or a picture catches one half-way.
      await page.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await Promise.all(document.getAnimations().filter((animation) => animation instanceof CSSTransition).map((animation) => animation.finished.catch(() => undefined)));
      });
      await page.screenshot({ path: join(dir, `${state}-${name}-${theme}.png`), animations: "disabled", scale: "css" });
    }
  }
  await page.evaluate(() => {
    delete document.documentElement.dataset.theme;
  });
  await width(page, WIDTHS.wide);
}

const tick = (page: Page, agent: string, capability: string): Locator => page.locator(`[data-testid="integrations-mcp-tick"][data-agent-id="${agent}"][data-capability="${capability}"]`);
const slackPane = async (page: Page) => {
  await id(page, "integrations-row-slack").click();
  await expect(id(page, "integrations-mcp-ticks")).toBeVisible();
};

const [READ_CHANNEL, READ_THREAD, SEARCH, SEND] = MCP_TOOLS.slack as readonly [string, string, string, string];
const crew = (wright: readonly string[], mason: readonly string[]): RosterEntry[] => [
  { ...WRIGHT, connector_grants: { slack: wright } },
  { ...MASON, connector_grants: { github: "read", slack: mason } },
  { ...ADA, connector_grants: {} },
];

test("first time: the page offers all five, and Connect Slack leads through its pane to the wait, connecting nothing by itself", async ({}, testInfo) => {
  const { fx, page } = await launch();
  await expect(id(page, "integrations-first")).toBeVisible();
  await shoot(page, "first", testInfo);
  await leaveFirstPage(page, "slack");
  await expect(id(page, "integrations-mcp")).toHaveAttribute("data-state", "none");
  expect(fx.mcpConnects).toEqual([]);
  await shoot(page, "not-connected", testInfo);
  await id(page, "integrations-mcp-connect").click();
  await expect(id(page, "integrations-mcp-wait")).toContainText("Allow “LW Studio”");
  await shoot(page, "waiting", testInfo);
  await id(page, "integrations-mcp-cancel").click();
});

test("ticks: nothing is ticked at first; a tick for Wright is saved, kept through the refetch, and a refused one goes back with the reason", async ({}, testInfo) => {
  const { fx, page } = await launch({ connector: "connected", mcp: { slack: "connected" }, roster: crew([], []), otherTools: ["slack_made_up_tool"] });
  await slackPane(page);
  await expect(page.locator('[data-testid="integrations-mcp-tick"]:checked')).toHaveCount(0);
  await shoot(page, "nobody", testInfo);

  await tick(page, "wright", "read").check();
  await tick(page, "wright", "search").check();
  await expect.poll(() => fx.grantSets.length).toBe(2);
  expect(fx.grantSets).toEqual([
    { id: "wright", body: { field: "connectors", value: `slack:${READ_CHANNEL},${READ_THREAD}` } },
    { id: "wright", body: { field: "connectors", value: `slack:${READ_CHANNEL},${READ_THREAD},${SEARCH}` } },
  ]);
  await expect(id(page, "integrations-row-slack")).toContainText("Wright can use it");
  await tick(page, "mason", "post").check();
  await expect(id(page, "integrations-mcp-say")).toContainText("Wright and Mason can use it");
  await expect(page.locator(".toast", { hasText: "Mason gets “Post messages” the next time it starts work." })).toBeVisible();
  await expect(page.locator(".toast"), "the time, not a raw timestamp").toContainText(/verified \d\d:\d\d(?!\d|:)/);
  await expect(id(page, "integrations-row-slack")).toContainText("2 of 3 can use it");
  await shoot(page, "some", testInfo);

  fx.refuseNextGrant();
  await tick(page, "mason", "search").click();
  await expect(id(page, "integrations-mcp-tick-failed")).toContainText("The settings file could not be written.");
  await expect(id(page, "integrations-mcp-tick-failed"), "no error code").not.toContainText("settings_write_failed");
  await expect(tick(page, "mason", "search")).not.toBeChecked();
  await expect(tick(page, "mason", "post")).toBeChecked();
  await shoot(page, "failed", testInfo);
  await id(page, "integrations-mcp-tick-retry").click();
  await expect(tick(page, "mason", "search")).toBeChecked();

  await id(page, "integrations-mcp-disconnect").click();
  await expect(page.getByRole("alertdialog")).toContainText("Wright and Mason can't use it any more, and every tick is cleared.");
  await shoot(page, "disconnect", testInfo);
});

test("partly given shows a dash and its count, never a tick", async ({}, testInfo) => {
  const { page } = await launch({ mcp: { slack: "connected" }, roster: crew([READ_CHANNEL, READ_THREAD, SEARCH, SEND], [READ_CHANNEL]) });
  await slackPane(page);
  await expect(tick(page, "mason", "read")).toHaveAttribute("data-state", "partly");
  expect(await tick(page, "mason", "read").evaluate((el) => (el as HTMLInputElement).indeterminate)).toBe(true);
  await shoot(page, "partly", testInfo);
});

test("many people: every one of them is reachable, with no sideways scrolling at any width", async ({}, testInfo) => {
  const names = ["Pim", "Juno", "Otis", "Lena", "Rafi", "Maribel"];
  const roster = [...crew([READ_CHANNEL, READ_THREAD], [SEND]), ...names.map((name, i): RosterEntry => ({ ...MASON, id: name.toLowerCase(), display_name: name, connector_grants: i % 2 === 0 ? { slack: [SEARCH] } : {} }))];
  const { page } = await launch({ mcp: { slack: "connected" }, roster });
  await slackPane(page);
  await shoot(page, "many", testInfo);
  await expect(id(page, "integrations-mcp-ticks")).toHaveAttribute("data-layout", "people");
  await expect(id(page, "integrations-mcp-person")).toHaveCount(9);
  for (const px of [900, 1000, 1180, 1500]) {
    await width(page, px);
    await expectNoSidewaysScroll(page);
  }
});

test("signed out keeps the ticks and locks them; so does a kernel that stops answering", async ({}, testInfo) => {
  const { fx, page } = await launch({ mcp: { slack: "expired" }, roster: crew([READ_CHANNEL, READ_THREAD], []) });
  await slackPane(page);
  await expect(tick(page, "wright", "read")).toBeChecked();
  await expect(tick(page, "wright", "read")).toBeDisabled();
  await expect(id(page, "integrations-count")).toHaveText("1 connected · 1 needs you");
  await shoot(page, "off", testInfo);
  fx.changeMcp("slack", "connected");
  await expect(tick(page, "wright", "read")).toBeEnabled();
  await fixture?.close();
  await expect(id(page, "integrations-mcp-say")).toContainText("Studio can't check Slack right now");
  await expect(tick(page, "wright", "read")).toBeChecked();
  await expect(tick(page, "wright", "read")).toBeDisabled();
  await shoot(page, "kernel", testInfo);
});

test("the evidence README lists every screenshot's state, and the folder holds exactly those files", () => {
  const readme = readFileSync(join(EVIDENCE_DIR, "README.md"), "utf8");
  for (const state of SHOTS) expect(readme).toContain(`\`${state}\``);
  expect(readdirSync(EVIDENCE_DIR).filter((file) => file.endsWith(".png")).sort()).toEqual([...EXPECTED].sort());
});
