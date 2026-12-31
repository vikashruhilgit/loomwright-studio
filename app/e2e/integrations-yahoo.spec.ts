// Yahoo Mail on the Integrations page (D320, drawing linked in `docs/DESIGN.md`) in the built app against the fixture kernel:
// the choice of the service, the three steps, a password Yahoo refuses, an account that gets none, both services in one list, a
// password Yahoo stopped accepting, and Disconnect with its second half at Yahoo. The browser never opens and no address of
// Yahoo's is reached. Run `npm run build` first.
//
// Screenshots: with `INTEGRATIONS_YAHOO_EVIDENCE=1` they are written to `docs/evidence/integrations-yahoo/`; otherwise to
// Playwright's per-test output dir. "wide" is 1180px and "narrow" the window's own minimum, 900px, each light and dark.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page, TestInfo } from "@playwright/test";
import type { RosterEntry } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { MAILBOX, YAHOO_ID, YAHOO_PASSWORD, integrationsFixture, leaveFirstPage } from "./fixtures/integrations";
import type { IntegrationsFixture, IntegrationsFixtureOptions } from "./fixtures/integrations";
import { ADA, MASON, WRIGHT } from "./fixtures/team";

const EVIDENCE = process.env.INTEGRATIONS_YAHOO_EVIDENCE === "1";
const EVIDENCE_DIR = fileURLToPath(new URL("../../docs/evidence/integrations-yahoo/", import.meta.url));
const WIDTHS = { wide: 1180, narrow: 900 } as const;

const YAHOO = "sam.yahoo@example.org";
const SECURITY_PAGE = "https://login.yahoo.com/account/security";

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

const ALL = ["email_search", "email_read", "email_draft", "email_send"];
const READ = ALL.slice(0, 2);
const crew = (yahoo: readonly string[] = ALL): RosterEntry[] => [
  { ...WRIGHT, connector_grants: { gmail: ALL, mailboxes: { [MAILBOX]: ALL, [YAHOO]: yahoo } }, open_access: [] },
  { ...MASON, connector_grants: { github: "read" }, open_access: [] },
  { ...ADA, connector_grants: { gmail: READ, mailboxes: { [MAILBOX]: READ } }, open_access: [] },
];
const both = (state: "connected" | "expired" = "connected"): IntegrationsFixtureOptions => ({ mcp: { gmail: "connected" }, yahoo: [{ address: YAHOO, state }], roster: crew() });
const account = (page: Page, address: string): Locator => id(page, "integrations-gmail-account-row").filter({ hasText: address }).first();

test("the first account: the service, three steps, a refused password, then connected with nobody ticked", async ({}, testInfo) => {
  const { fx, page } = await launch();
  await leaveFirstPage(page, "gmail");
  await expect(id(page, "integrations-email-choose")).toContainText("With a password you make at Yahoo, just for Studio");
  await shoot(page, "choose", testInfo);
  await id(page, "integrations-email-choose-yahoo").click();
  const setup = id(page, "integrations-yahoo-setup");
  await expect(setup).toHaveAttribute("data-step", "1");
  await expect(id(page, "integrations-yahoo-address")).toBeFocused();
  await id(page, "integrations-yahoo-address").fill(YAHOO);
  await shoot(page, "step-1", testInfo);
  await id(page, "integrations-yahoo-address-next").click();
  await expect(setup).toHaveAttribute("data-step", "2");
  await shoot(page, "step-2", testInfo);
  await id(page, "integrations-yahoo-open-page").click();
  // The window's own address check lets exactly this page through.
  await expect.poll(opened).toEqual([SECURITY_PAGE]);

  await page.getByRole("button", { name: "There is no “Create app password”" }).click();
  await expect(id(page, "integrations-yahoo-missing")).toContainText("Yahoo isn't offering one");
  await shoot(page, "none-offered", testInfo);
  await id(page, "integrations-yahoo-look-again").click();

  await id(page, "integrations-yahoo-have-it").click();
  await expect(setup).toHaveAttribute("data-step", "3");
  await expect(id(page, "integrations-yahoo-password")).toBeFocused();
  await expect(id(page, "integrations-yahoo-limits")).toContainText("Studio keeps the limits here, not Yahoo");
  await shoot(page, "step-3", testInfo);
  await id(page, "integrations-yahoo-password").fill("not the one");
  await id(page, "integrations-yahoo-connect").click();
  await expect(id(page, "integrations-yahoo-failed")).toContainText("Yahoo didn't accept that password. Nothing was saved.");
  await shoot(page, "password-refused", testInfo);
  await id(page, "integrations-yahoo-password").fill(YAHOO_PASSWORD);
  await id(page, "integrations-yahoo-connect").click();
  await expect(id(page, "integrations-email-said")).toHaveText("Connected. Nobody can use it until you tick them.");
  expect(fx.yahooCalls.map((call) => call.body)).toEqual([{ address: YAHOO, password: "not the one" }, { address: YAHOO, password: YAHOO_PASSWORD }]);
  expect(await page.content()).not.toContain(YAHOO_PASSWORD);
  await expect(page.locator('[data-testid="integrations-mcp-tick"]:checked')).toHaveCount(0);
  await shoot(page, "just-connected", testInfo);
});

test("both services in one list: a tick is saved under its own address, and Details name the servers", async ({}, testInfo) => {
  const { fx, page } = await launch(both());
  await id(page, "integrations-row-gmail").click();
  await expect(id(page, "integrations-row-gmail")).toContainText("Email2 accounts");
  await page.getByRole("button", { name: YAHOO, exact: false }).and(page.locator("[aria-expanded]")).click();
  await expect(account(page, YAHOO)).toHaveAttribute("data-open", "true");
  await account(page, YAHOO).locator("summary", { hasText: "Ada" }).click();
  await page.getByLabel(`Ada: Search and read email in ${YAHOO}`).click();
  await expect(page.getByLabel(`Ada: Search and read email in ${YAHOO}`)).toBeChecked();
  expect(fx.grantSets).toEqual([{ id: "ada", body: { field: "connectors", value: `gmail/${YAHOO}:email_search,email_read` } }]);
  await shoot(page, "both", testInfo);
  await account(page, YAHOO).getByText("Details", { exact: true }).click();
  await expect(account(page, YAHOO)).toContainText("imap.mail.yahoo.com, smtp.mail.yahoo.com");
  await shoot(page, "details", testInfo);
});

test("Yahoo stopped accepting the password: the page opens on it, and a new one keeps the ticks", async ({}, testInfo) => {
  const { fx, page } = await launch(both("expired"));
  await id(page, "integrations-row-gmail").click();
  await expect(id(page, "integrations-row-gmail")).toContainText("2 accounts, 1 needs you");
  await expect(account(page, YAHOO)).toHaveAttribute("data-open", "true");
  await expect(id(page, "integrations-mcp-expired")).toContainText(`Yahoo no longer accepts Studio's password for ${YAHOO}.`);
  await shoot(page, "stopped", testInfo);
  await id(page, "integrations-mcp-reconnect").click();
  await shoot(page, "new-password", testInfo);
  await id(page, "integrations-yahoo-have-it").click();
  await id(page, "integrations-yahoo-password").fill(YAHOO_PASSWORD);
  await id(page, "integrations-yahoo-connect").click();
  await expect(id(page, "integrations-email-said")).toHaveText("Connected again, with the same ticks.");
  expect(fx.yahooCalls.map((call) => call.body)).toEqual([{ connection: YAHOO_ID, password: YAHOO_PASSWORD }]);
  await expect(page.getByLabel(`Wright: Send email in ${YAHOO}`)).toBeChecked();
});

test("Disconnect asks, Gmail stays, and the password at Yahoo is reminded of until it is deleted", async ({}, testInfo) => {
  const { fx, page } = await launch(both());
  await page.evaluate((hash) => void (window.location.hash = hash), `#/integrations/gmail/${YAHOO_ID}`);
  await expect(account(page, YAHOO)).toHaveAttribute("data-open", "true");
  await page.getByRole("button", { name: `Disconnect ${YAHOO}` }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Then delete the password at Yahoo.");
  await expect(dialog).toContainText(`${MAILBOX} stays connected`);
  await shoot(page, "disconnect", testInfo);
  await dialog.getByRole("button", { name: "Disconnect" }).click();
  await expect(id(page, "integrations-yahoo-left")).toContainText(`Yahoo keeps it valid for ${YAHOO} until you delete it`);
  await expect(id(page, "integrations-row-gmail")).toContainText("1 account, 1 password to delete");
  await expect(id(page, "integrations-mcp-account")).toHaveText(MAILBOX);
  await shoot(page, "one-thing-left", testInfo);
  await id(page, "integrations-yahoo-deleted").click();
  await expect(id(page, "integrations-yahoo-left")).toHaveCount(0);
  expect(fx.yahooCalls.map((call) => call.path)).toEqual(["disconnect", "password-deleted"]);
});
