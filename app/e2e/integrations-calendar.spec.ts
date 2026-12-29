// Google Calendar on the Integrations page (D265, `docs/design/mockups/calendar-connection.html`) in the built app against
// the fixture kernel: one press with the key made for Gmail, a box left out at Google, the tick, the sign-in Google ended,
// and Disconnect while Gmail stays. The browser never opens and no Google address is reached. Run `npm run build` first.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import type { RosterEntry } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { MAILBOX, MCP_TOOLS, integrationsFixture, leaveFirstPage } from "./fixtures/integrations";
import type { IntegrationsFixture, IntegrationsFixtureOptions } from "./fixtures/integrations";
import { ADA, MASON, WRIGHT } from "./fixtures/team";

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

const id = (page: Page, testId: string): Locator => page.getByTestId(testId);

async function launch(options: IntegrationsFixtureOptions, hash = "#/integrations"): Promise<{ readonly fx: IntegrationsFixture; readonly page: Page }> {
  const fx = integrationsFixture(options);
  fixture = await startFixtureKernel(fx.options);
  fx.attach(fixture);
  app = await launchApp(fixture.env);
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as unknown as { openedUrls: string[] }).openedUrls = opened;
    shell.openExternal = (url: string) => {
      opened.push(url);
      return Promise.resolve();
    };
  });
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate((to) => {
    window.location.hash = to;
  }, hash);
  await expect(id(page, "screen-integrations")).toBeVisible();
  return { fx, page };
}

const opened = (): Promise<string[]> => (app as ElectronApplication).evaluate(() => (globalThis as unknown as { openedUrls: string[] }).openedUrls);
const crew = (calendar: readonly string[]): RosterEntry[] => {
  const grants = { gmail: MCP_TOOLS.gmail, ...(calendar.length === 0 ? {} : { google_calendar: calendar }) };
  return [
    { ...WRIGHT, connector_grants: grants, open_access: [] },
    { ...MASON, connector_grants: { github: "read" }, open_access: ["web"] },
    { ...ADA, connector_grants: {}, open_access: [] },
  ];
};

test("with Gmail connected: one press, a box left out, then connected with nobody ticked", async () => {
  const { fx, page } = await launch({ mcp: { gmail: "connected" }, roster: crew([]) });
  await id(page, "integrations-row-google-calendar").click();
  await expect(id(page, "integrations-calendar-key")).toContainText(MAILBOX);
  await id(page, "integrations-mcp-connect").click();
  await expect(id(page, "integrations-mcp-wait")).toContainText("Studio reads only your main calendar.");
  expect(fx.mcpConnectBodies).toEqual([{ client_from: "gmail", account_address: MAILBOX }]);
  // The window's own address check lets the calendar's page through, as it does Gmail's.
  await expect.poll(opened).toEqual([fx.mcpUrls[0]]);

  fx.refuseMcpEvent("google_calendar", "permission_missing");
  await expect(id(page, "integrations-mcp-refused")).toContainText("The box for seeing your events was not ticked at Google");
  await id(page, "integrations-mcp-retry").click();
  await expect(id(page, "integrations-mcp-wait")).toBeVisible();
  fx.changeMcp("google_calendar", "connected");
  await expect(id(page, "integrations-mcp")).toContainText("Connected, but nobody can read it yet");

  const tick = page.getByLabel("Mason: Read the calendar");
  // In a narrow pane each member folds.
  if (!(await tick.isVisible())) await page.locator("summary", { hasText: "Mason" }).click();
  await expect(tick).not.toBeChecked();
  await tick.click();
  await expect(tick).toBeChecked();
  expect(fx.grantSets).toEqual([{ id: "mason", body: { field: "connectors", value: "google_calendar:calendar_list,calendar_read" } }]);
  await expect(id(page, "integrations-mcp")).toContainText("Mason can read the calendar and can also use the web without asking you.");
});

test("without Gmail: the same four steps, said for the calendar", async () => {
  const { fx, page } = await launch({});
  await leaveFirstPage(page, "google_calendar");
  await id(page, "integrations-mcp-connect").click();
  await expect(id(page, "integrations-gmail-setup")).toContainText("Set up Google Calendar");
  await expect(id(page, "integrations-gmail-address")).toBeFocused();
  expect(fx.mcpConnects).toEqual([]);
});

test("a sign-in Google ended, opened from its notice's address, and Disconnect while Gmail stays", async () => {
  const { fx, page } = await launch({ mcp: { gmail: "connected", google_calendar: "expired" }, roster: crew(MCP_TOOLS.google_calendar) }, "#/integrations/google-calendar");
  await expect(id(page, "integrations-mcp")).toContainText("Google ended Studio's sign-in.");
  await id(page, "integrations-mcp-reconnect").click();
  await expect(id(page, "integrations-mcp-wait")).toBeVisible();
  fx.changeMcp("google_calendar", "connected");
  await expect(id(page, "integrations-mcp")).toContainText("Connected. Wright can read it");
  await id(page, "integrations-mcp-disconnect").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Gmail stays connected");
  await dialog.getByRole("button", { name: "Disconnect" }).click();
  await expect(id(page, "integrations-mcp-notice")).toContainText("because Gmail uses the same key");
  expect(fx.mcpDisconnects).toEqual(["google_calendar"]);
  await expect(id(page, "integrations-row-gmail")).toContainText("can use it");
});
