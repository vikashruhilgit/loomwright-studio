// Gmail on the Integrations page (D212, D226, `docs/design/mockups/gmail-accounts.html`) in the built app against the fixture
// kernel: the four steps of a first connect, each way it can stop, a setup left unfinished and its removal, the connected pane and Disconnect. The browser never
// opens: `shell.openExternal` records instead. No Google address is reached. Run `npm run build` first.
//
// Screenshots: with `INTEGRATIONS_GMAIL_EVIDENCE=1` they are written to `docs/evidence/integrations-gmail/`; otherwise to
// Playwright's per-test output dir. "wide" is 1180px and "narrow" the window's own minimum, 900px, each light and dark.
//
// Regenerate (macOS): `cd app && npm run build && INTEGRATIONS_GMAIL_EVIDENCE=1 npx playwright test e2e/integrations-gmail.spec.ts --workers=1`
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page, TestInfo } from "@playwright/test";
import type { RosterEntry } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { GMAIL_ID, MAILBOX, MCP_TOOLS, integrationsFixture, leaveFirstPage } from "./fixtures/integrations";
import type { IntegrationsFixture, IntegrationsFixtureOptions } from "./fixtures/integrations";
import { ADA, MASON, WRIGHT } from "./fixtures/team";

const EVIDENCE = process.env.INTEGRATIONS_GMAIL_EVIDENCE === "1";
const EVIDENCE_DIR = fileURLToPath(new URL("../../docs/evidence/integrations-gmail/", import.meta.url));
const WIDTHS = { wide: 1180, narrow: 900 } as const;

/** Invented values, in the shape Google gives. */
const CLIENT_ID = "123456789-fixture.apps.googleusercontent.com";
const CLIENT_SECRET = "GOCSPX-E2ESECRET0123456789";
const OTHER_MAILBOX = "garden.club@example.net";
const KEY_PAGE = "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true";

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

async function launch(options: IntegrationsFixtureOptions = {}): Promise<{ readonly fx: IntegrationsFixture; readonly page: Page }> {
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
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => {
    window.location.hash = "#/integrations";
  });
  await expect(id(page, "screen-integrations")).toBeVisible();
  return { fx, page };
}

const opened = (): Promise<string[]> => (app as ElectronApplication).evaluate(() => (globalThis as unknown as { openedUrls: string[] }).openedUrls);

async function shoot(page: Page, state: string, testInfo: TestInfo): Promise<void> {
  const dir = EVIDENCE ? EVIDENCE_DIR : testInfo.outputPath("shots");
  mkdirSync(dir, { recursive: true });
  await page.mouse.move(0, 0);
  for (const [name, px] of Object.entries(WIDTHS)) {
    await app?.evaluate(({ BaseWindow }, w) => {
      for (const win of BaseWindow.getAllWindows()) win.setContentSize(w, 860);
    }, px);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(px);
    const wide = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".integrations, .integrations-list, .integrations-detail")].filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.className));
    expect(wide, `${state} at ${px}px never scrolls sideways`).toEqual([]);
    // Content cut off on the left does not count as scrolling, so every button is measured against the pane.
    const cut = await page.evaluate(() => {
      const pane = document.querySelector(".integrations-detail")?.getBoundingClientRect();
      if (pane === undefined) return ["no pane"];
      return [...document.querySelectorAll<HTMLElement>(".integrations-detail .btn")].filter((el) => el.getBoundingClientRect().left < pane.left || el.getBoundingClientRect().right > pane.right).map((el) => el.textContent);
    });
    expect(cut, `${state} at ${px}px cuts off no button`).toEqual([]);
    for (const theme of ["light", "dark"]) {
      await page.evaluate(async (value) => {
        document.documentElement.dataset.theme = value;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await Promise.all(document.getAnimations().filter((animation) => animation instanceof CSSTransition).map((animation) => animation.finished.catch(() => undefined)));
      }, theme);
      await page.screenshot({ path: join(dir, `${state}-${name}-${theme}.png`), animations: "disabled", scale: "css" });
    }
  }
  await page.evaluate(() => {
    delete document.documentElement.dataset.theme;
  });
}

const crew = (open: RosterEntry["open_access"]): RosterEntry[] => [
  { ...WRIGHT, connector_grants: { gmail: MCP_TOOLS.gmail }, open_access: [] },
  { ...MASON, connector_grants: { github: "read", gmail: MCP_TOOLS.gmail.slice(0, 2) }, open_access: open ?? [] },
  { ...ADA, connector_grants: {}, open_access: [] },
];

test("the first connect: four steps in order, a refused secret, a permission left out, then connected", async ({}, testInfo) => {
  const { fx, page } = await launch();
  await leaveFirstPage(page, "gmail");
  // D320: which service first.
  await id(page, "integrations-email-choose-gmail").click();
  await expect(id(page, "integrations-mcp")).toHaveAttribute("data-state", "none");
  await shoot(page, "start", testInfo);
  await id(page, "integrations-mcp-connect").click();
  const setup = id(page, "integrations-gmail-setup");
  await expect(setup).toHaveAttribute("data-step", "1");
  await id(page, "integrations-gmail-address").fill(MAILBOX);
  await shoot(page, "step-1", testInfo);
  await id(page, "integrations-gmail-address-next").click();
  await expect(setup).toHaveAttribute("data-step", "2");
  await expect(id(page, "integrations-gmail-for")).toContainText(MAILBOX);
  await shoot(page, "step-2", testInfo);
  await id(page, "integrations-gmail-open-key-page").click();
  await expect.poll(opened).toEqual([KEY_PAGE]);
  await id(page, "integrations-gmail-have-key").click();
  await expect(setup).toHaveAttribute("data-step", "3");
  await id(page, "integrations-gmail-client-id").fill(CLIENT_ID);
  await id(page, "integrations-gmail-client-secret").fill(CLIENT_SECRET);
  await shoot(page, "step-3", testInfo);
  await id(page, "integrations-gmail-continue").click();
  await expect(id(page, "integrations-mcp-wait")).toBeVisible();
  await expect.poll(opened).toEqual([KEY_PAGE, fx.mcpUrls[0]]);
  expect(fx.mcpConnectBodies.at(-1)).toEqual({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, account_address: MAILBOX });
  expect(await page.content()).not.toContain(CLIENT_SECRET);
  await expect(id(page, "integrations-mcp-wait")).toContainText(`Choose ${MAILBOX}`);
  await shoot(page, "waiting", testInfo);

  fx.refuseMcpEvent("gmail", "client_rejected");
  await expect(setup).toHaveAttribute("data-step", "3");
  await expect(id(page, "integrations-mcp-refused")).toContainText("Google didn't accept the client secret");
  await shoot(page, "secret-refused", testInfo);
  await id(page, "integrations-gmail-client-secret").fill(CLIENT_SECRET);
  await id(page, "integrations-gmail-continue").click();
  await expect(id(page, "integrations-mcp-wait")).toBeVisible();

  fx.refuseMcpEvent("gmail", "permission_missing", { missing: ["draft"] });
  await expect(id(page, "integrations-mcp-refused")).toContainText("Writing drafts wasn't allowed");
  await shoot(page, "permission-left-out", testInfo);
  await id(page, "integrations-gmail-continue").click();
  await expect(id(page, "integrations-mcp-wait")).toBeVisible();
  expect(fx.mcpConnectBodies.at(-1) ?? null).toBeNull();

  fx.changeMcp("gmail", "connected");
  await expect(id(page, "integrations-mcp-account")).toHaveText(MAILBOX);
  await expect(setup).toHaveCount(0);
  await expect(page.locator('[data-testid="integrations-mcp-tick"]:checked')).toHaveCount(0);
});

test("a setup left at Google: Google's own error explained, kept and named, another account, then removed", async ({}, testInfo) => {
  const { fx, page } = await launch({ gmailKey: MAILBOX });
  // Nothing else is connected: the screen opens on what waits for the owner.
  const unfinished = id(page, "integrations-gmail-unfinished");
  await expect(unfinished).toContainText(`You said this is for ${MAILBOX}.`);
  await expect(id(page, "integrations-row-gmail")).toContainText("Setup not finished");
  expect(fx.mcpConnects).toEqual([]);
  await shoot(page, "unfinished", testInfo);

  await id(page, "integrations-gmail-continue").click();
  await expect(id(page, "integrations-mcp-wait")).toContainText(`Choose ${MAILBOX}`);
  await id(page, "integrations-gmail-mismatch").locator("summary").click();
  await expect(id(page, "integrations-gmail-new-key")).toBeVisible();
  await shoot(page, "google-error", testInfo);

  fx.signInAsOther(OTHER_MAILBOX);
  await expect(id(page, "integrations-gmail-other-account")).toContainText(`signed in as ${OTHER_MAILBOX}`);
  await shoot(page, "other-account", testInfo);
  await id(page, "integrations-gmail-use-other").click();
  await expect(id(page, "integrations-mcp-wait")).toContainText(`Choose ${OTHER_MAILBOX}`);
  expect(fx.mcpConnectBodies.at(-1)).toEqual({ account_address: OTHER_MAILBOX });
  await id(page, "integrations-mcp-cancel").click();
  await expect(unfinished).toContainText(OTHER_MAILBOX);

  await id(page, "integrations-gmail-remove").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(`Remove the setup for ${OTHER_MAILBOX}?`);
  await shoot(page, "remove", testInfo);
  await dialog.getByRole("button", { name: "Remove this setup" }).click();
  // Nothing is left to finish and nothing is connected: the first-time page again.
  await expect(id(page, "integrations-first")).toBeVisible();
  expect(fx.gmailRemovals).toHaveLength(1);
});

test("a key saved before Studio asked for the account: it asks, then goes on to Google", async ({}, testInfo) => {
  const { fx, page } = await launch({ gmailKey: null });
  await expect(id(page, "integrations-gmail-unfinished")).toContainText("Studio doesn't know which Gmail this key is for.");
  await shoot(page, "key-without-account", testInfo);
  await id(page, "integrations-gmail-address").fill(MAILBOX);
  await id(page, "integrations-gmail-address-next").click();
  await expect(id(page, "integrations-mcp-wait")).toContainText(`Choose ${MAILBOX}`);
  expect(fx.mcpConnectBodies).toEqual([{ account_address: MAILBOX }]);
});

test("connected, ended by Google, a different mailbox, and Disconnect", async ({}, testInfo) => {
  const { fx, page } = await launch({ mcp: { gmail: "connected" }, roster: crew(["web", "commands"]) });
  await id(page, "integrations-row-gmail").click();
  await expect(id(page, "integrations-mcp")).toContainText("Wright and Mason can read everything in this mailbox");
  await expect(id(page, "integrations-gmail-open-access")).toContainText("Mason can read email and can also use the web or run commands without asking you.");
  await shoot(page, "connected", testInfo);

  fx.changeMcp("gmail", "expired");
  await expect(id(page, "integrations-mcp-reconnect").first()).toBeVisible();
  await shoot(page, "ended", testInfo);
  await id(page, "integrations-mcp-reconnect").first().click();
  await expect(id(page, "integrations-mcp-wait")).toBeVisible();
  fx.refuseMcpEvent("gmail", "account_changed");
  await expect(id(page, "integrations-gmail-other-mailbox")).toContainText(MAILBOX);
  await shoot(page, "other-mailbox", testInfo);

  await id(page, "integrations-mcp-disconnect").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Drafts already in your mailbox stay there.");
  await shoot(page, "disconnect", testInfo);
  await dialog.getByRole("button", { name: "Disconnect" }).click();
  await expect.poll(() => fx.mcpDisconnects).toEqual(["gmail"]);
  await expect(id(page, "integrations-mcp-account")).toHaveCount(0);
});

test("Send email: the first tick asks at Google, and is set once Google allows it", async ({}, testInfo) => {
  const { fx, page } = await launch({ mcp: { gmail: "connected" }, roster: crew([]) });
  await id(page, "integrations-row-gmail").click();
  const tick = page.getByLabel("Wright: Send email");
  await expect(id(page, "integrations-mcp-ticks")).toContainText("Google hasn't been asked to allow this yet");
  await shoot(page, "send-not-asked", testInfo);
  await tick.click();
  await expect(id(page, "integrations-gmail-ask-send")).toBeVisible();
  await shoot(page, "send-ask", testInfo);
  await page.getByRole("button", { name: "Continue to Google" }).click();
  await expect(id(page, "integrations-mcp-wait")).toContainText("This time Google also asks to manage drafts and send emails");
  expect(fx.mcpConnectBodies.at(-1)).toEqual({ connection: GMAIL_ID, permissions: ["send"] });
  await shoot(page, "send-waiting", testInfo);
  fx.refuseMcpEvent("gmail", "permission_missing", { missing: ["send"], status: "connected" });
  await expect(id(page, "integrations-mcp-refused")).toContainText("Sending email wasn't allowed");
  await shoot(page, "send-left-out", testInfo);
  await id(page, "integrations-mcp-retry").click();
  await expect(id(page, "integrations-mcp-wait")).toBeVisible();
  fx.changeMcp("gmail", "connected");
  await expect(tick).toBeChecked();
  await expect(page.getByLabel("Mason: Send email")).not.toBeChecked();
  expect(fx.grantSets.map((g) => g.id)).toEqual(["wright"]);
  await shoot(page, "send-allowed", testInfo);
});

test("a sign-in from before sending needed another permission: one more sign-in, the ticks kept (D251)", async ({}, testInfo) => {
  const { fx, page } = await launch({ mcp: { gmail: "connected" }, gmailSignInAgain: true, roster: crew([]).map((a) => (a.id === "wright" ? { ...a, connector_grants: { gmail: [...MCP_TOOLS.gmail, "email_send"] } } : a)) });
  await id(page, "integrations-row-gmail").click();
  const band = id(page, "integrations-gmail-sign-in-again");
  await expect(band).toContainText("Sending needs one more sign-in.");
  await expect(page.getByLabel("Wright: Send email")).toBeChecked();
  await shoot(page, "send-sign-in-again", testInfo);
  await band.getByText("If Google shows a warning").click();
  await expect(band).toContainText("Manually add scopes");
  await shoot(page, "send-google-warning", testInfo);
  await band.getByRole("button", { name: "Continue to Google" }).click();
  await expect(id(page, "integrations-mcp-wait")).toBeVisible();
  expect(fx.mcpConnectBodies.at(-1)).toEqual({ connection: GMAIL_ID, permissions: ["send"] });
  fx.changeMcp("gmail", "connected");
  await expect(band).toHaveCount(0);
  await expect(page.getByLabel("Wright: Send email")).toBeChecked();
  expect(fx.grantSets).toEqual([]);
});

// ---- several accounts (D226, part 5) ----------------------------------------------------------------------------

const SECOND = "studio-second@example.test";
const read = MCP_TOOLS.gmail.slice(0, 2);
/** Wright holds both mailboxes, Ada the first one only. */
const crewOfTwo = (second: readonly string[] = MCP_TOOLS.gmail): RosterEntry[] => [
  { ...WRIGHT, connector_grants: { gmail: MCP_TOOLS.gmail, mailboxes: { [MAILBOX]: MCP_TOOLS.gmail, [SECOND]: second } }, open_access: [] },
  { ...MASON, connector_grants: { github: "read" }, open_access: [] },
  { ...ADA, connector_grants: { gmail: read, mailboxes: { [MAILBOX]: read } }, open_access: [] },
];
const two = (state: "connected" | "expired" = "connected"): IntegrationsFixtureOptions => ({ mcp: { gmail: "connected" }, gmailMore: [{ address: SECOND, state }], roster: crewOfTwo() });
const accounts = (page: Page): Locator => id(page, "integrations-gmail-account-row");
const account = (page: Page, address: string): Locator => accounts(page).filter({ hasText: address }).first();
const openAccount = (page: Page, address: string): Promise<void> => page.getByRole("button", { name: address, exact: false }).and(page.locator("[aria-expanded]")).click();

test("two accounts: one row in the list, each account's own ticks, and Disconnect takes one", async ({}, testInfo) => {
  const { fx, page } = await launch(two());
  await id(page, "integrations-row-gmail").click();
  await expect(id(page, "integrations-row-gmail")).toContainText("2 accounts");
  await expect(accounts(page)).toHaveCount(2);
  await expect(account(page, MAILBOX)).toHaveAttribute("data-open", "true");
  await shoot(page, "two-accounts", testInfo);

  await openAccount(page, SECOND);
  await expect(account(page, SECOND)).toHaveAttribute("data-open", "true");
  // In a narrow pane each member folds.
  await account(page, SECOND).locator("summary", { hasText: "Mason" }).click();
  await page.getByLabel(`Mason: Search and read email in ${SECOND}`).click();
  await expect(page.getByLabel(`Mason: Search and read email in ${SECOND}`)).toBeChecked();
  expect(fx.grantSets).toEqual([{ id: "mason", body: { field: "connectors", value: `gmail/${SECOND}:email_search,email_read` } }]);
  await openAccount(page, MAILBOX);
  await expect(page.getByLabel(`Mason: Search and read email in ${MAILBOX}`)).not.toBeChecked();

  await openAccount(page, SECOND);
  await page.getByRole("button", { name: `Disconnect ${SECOND}` }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(`${MAILBOX} stays connected`);
  await shoot(page, "disconnect-one", testInfo);
  await dialog.getByRole("button", { name: "Disconnect" }).click();
  // One is left: its own page again, with the line to add another.
  await expect(id(page, "integrations-mcp-account")).toHaveText(MAILBOX);
  await expect(id(page, "integrations-gmail-add")).toBeVisible();
  await shoot(page, "one-account", testInfo);
});

test("one of two needs the owner: the row says so, and the page opens on it", async ({}, testInfo) => {
  const { fx, page } = await launch(two("expired"));
  await id(page, "integrations-row-gmail").click();
  await expect(id(page, "integrations-row-gmail")).toContainText("2 accounts, 1 needs you");
  await expect(account(page, SECOND)).toHaveAttribute("data-open", "true");
  await shoot(page, "one-needs-you", testInfo);
  await id(page, "integrations-mcp-reconnect").first().click();
  await expect(id(page, "integrations-mcp-wait")).toContainText(`Choose ${SECOND}`);
  expect(fx.mcpConnectBodies).toEqual([{ connection: GMAIL_ID + 1 }]);
  fx.changeGmail(GMAIL_ID + 1, "connected");
  await expect(id(page, "integrations-row-gmail")).toContainText("2 accounts");
  await expect(account(page, SECOND)).toHaveAttribute("data-open", "true");
});

test("adding another account: its address first, one already connected is refused, and the new one starts with nobody ticked", async ({}, testInfo) => {
  const { fx, page } = await launch({ mcp: { gmail: "connected" }, roster: crewOfTwo([]) });
  await id(page, "integrations-row-gmail").click();
  await id(page, "integrations-gmail-add").click();
  await id(page, "integrations-email-choose-gmail").click();
  await id(page, "integrations-gmail-address").fill(MAILBOX);
  await id(page, "integrations-gmail-address-next").click();
  await expect(id(page, "integrations-mcp")).toContainText(`${MAILBOX} is already connected.`);
  await shoot(page, "add-already-connected", testInfo);
  await id(page, "integrations-gmail-address").fill(SECOND);
  await id(page, "integrations-gmail-address-next").click();
  await id(page, "integrations-gmail-have-key").click();
  await id(page, "integrations-gmail-client-id").fill(CLIENT_ID);
  await id(page, "integrations-gmail-client-secret").fill(CLIENT_SECRET);
  await id(page, "integrations-gmail-continue").click();
  await expect(id(page, "integrations-mcp-wait")).toContainText(`Choose ${SECOND}`);
  expect(fx.mcpConnectBodies).toEqual([{ another: true, client_id: CLIENT_ID, client_secret: CLIENT_SECRET, account_address: SECOND }]);
  await shoot(page, "add-waiting", testInfo);

  await id(page, "integrations-mcp-cancel").click();
  await expect(id(page, "integrations-row-gmail")).toContainText("1 account, 1 setup not finished");
  await expect(account(page, SECOND)).toContainText("Setup not finished");
  await shoot(page, "add-unfinished", testInfo);
  await id(page, "integrations-gmail-continue").click();
  await expect(id(page, "integrations-mcp-wait")).toBeVisible();
  fx.changeGmail(GMAIL_ID + 1, "connected");
  await expect(account(page, SECOND)).toHaveAttribute("data-open", "true");
  await expect(account(page, SECOND)).toContainText("Nobody can use it yet");
  await shoot(page, "second-just-added", testInfo);
});

test("a link opens its account; one that was disconnected says so", async ({}, testInfo) => {
  const { page } = await launch({ ...two(), gmailFormer: [{ id: 99, kind: "gmail", account_address: OTHER_MAILBOX }] });
  const go = (n: number): Promise<void> => page.evaluate((hash) => void (window.location.hash = hash), `#/integrations/gmail/${n}`);
  await go(GMAIL_ID + 1);
  await expect(account(page, SECOND)).toHaveAttribute("data-open", "true");
  await go(99);
  await expect(id(page, "integrations-gmail-gone")).toContainText(`${OTHER_MAILBOX} isn't connected any more.`);
  await expect(page.locator('[data-testid="integrations-gmail-account-row"][data-open="true"]')).toHaveCount(0);
  await shoot(page, "account-gone", testInfo);
});
