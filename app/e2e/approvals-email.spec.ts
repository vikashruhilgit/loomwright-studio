// The card that asks the owner to send an email (D220, `docs/design/mockups/email-connections.html`), in the built app
// against the fixture kernel: every stage of it, its answers, and the page it opens in Gmail (recorded, never opened).
// Nothing here reaches Google. Run `npm run build` first.
//
// Screenshots: with `APPROVALS_EMAIL_EVIDENCE=1` they are written to `docs/evidence/approvals-email/`; otherwise to
// Playwright's per-test output dir. "wide" is 1180px and "narrow" the window's own minimum, 900px, each light and dark.
//
// Regenerate (macOS): `cd app && npm run build && APPROVALS_EMAIL_EVIDENCE=1 npx playwright test e2e/approvals-email.spec.ts --workers=1`
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { Approval } from "../src/api/contract";
import { EMAIL, decidedEmail, emailApproval, gmailAsks } from "../src/screens/approvals/email-fixture";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { approvalEvent, approvalsKernel, approvalsRoutes, requestApproval } from "./fixtures/approvals";
import type { ApprovalsKernel } from "./fixtures/approvals";

const EVIDENCE = process.env.APPROVALS_EMAIL_EVIDENCE === "1";
const EVIDENCE_DIR = fileURLToPath(new URL("../../docs/evidence/approvals-email/", import.meta.url));
const WIDTHS = { wide: 1180, narrow: 900 } as const;

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
});

async function launch(first: Approval): Promise<{ kernel: ApprovalsKernel; page: Page; show: (next: Approval) => Promise<void> }> {
  const kernel = approvalsKernel({ approvals: [first, requestApproval(3)] });
  const started = await startFixtureKernel({ routes: approvalsRoutes(kernel) });
  fixture = started;
  let events = 0;
  kernel.onChange = (kind) => started.appendEvent(approvalEvent(++events, kind));
  app = await launchApp(started.env);
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as unknown as { openedUrls: string[] }).openedUrls = opened;
    shell.openExternal = (url: string) => {
      opened.push(url);
      return Promise.resolve();
    };
  });
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  const show = async (next: Approval): Promise<void> => {
    kernel.approvals = [next, requestApproval(3)];
    kernel.onChange("approval_requested");
    await page.evaluate((id) => {
      window.location.hash = `#/approvals/${id}`;
    }, next.id);
    await expect(page.getByTestId("approval-detail")).toHaveAttribute("data-approval-id", String(next.id));
  };
  await show(first);
  return { kernel, page, show };
}

async function shoot(page: Page, state: string, testInfo: TestInfo): Promise<void> {
  const dir = EVIDENCE ? EVIDENCE_DIR : testInfo.outputPath("shots");
  mkdirSync(dir, { recursive: true });
  await page.mouse.move(0, 0);
  for (const [name, px] of Object.entries(WIDTHS)) {
    await app?.evaluate(({ BaseWindow }, w) => {
      for (const win of BaseWindow.getAllWindows()) win.setContentSize(w, 860);
    }, px);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(px);
    const off = await page.evaluate(() => {
      const pane = document.querySelector<HTMLElement>(".approvals-detail-pane");
      if (pane === null) return ["no pane"];
      const box = pane.getBoundingClientRect();
      const cut = [...pane.querySelectorAll<HTMLElement>(".btn")].filter((el) => el.getBoundingClientRect().right > box.right || el.getBoundingClientRect().left < box.left).map((el) => el.textContent);
      return pane.scrollWidth > pane.clientWidth ? ["scrolls sideways", ...cut] : cut;
    });
    expect(off, `${state} at ${px}px fits its pane`).toEqual([]);
    for (const theme of ["light", "dark"]) {
      await page.evaluate(async (value) => {
        document.documentElement.dataset.theme = value;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, theme);
      await page.screenshot({ path: join(dir, `${state}-${name}-${theme}.png`), animations: "disabled", scale: "css" });
    }
  }
  await page.evaluate(() => {
    delete document.documentElement.dataset.theme;
  });
}

const button = (page: Page, name: string) => page.getByTestId("approval-detail").getByRole("button", { name, exact: false });

test("send, changed, Gmail's own question, unknown, and how each ends", async ({}, testInfo) => {
  const { kernel, page, show } = await launch(emailApproval(412, {}, { email_account: 5 }));
  await expect(page.getByTestId("email-account")).toHaveAttribute("href", "#/integrations/gmail/5");
  await expect(page.getByTestId("approval-action")).toHaveText("Send this email?");
  await expect(page.getByTestId("email-text")).toHaveText(EMAIL.body);
  await expect(page.getByRole("button", { name: "Always for this playbook" })).toHaveCount(0);
  await shoot(page, "send", testInfo);
  await button(page, "Open the draft in Gmail").click();
  await expect.poll(() => (app as ElectronApplication).evaluate(() => (globalThis as unknown as { openedUrls: string[] }).openedUrls)).toEqual(["https://mail.google.com/mail/?authuser=owner%40example.test#drafts/r-812"]);

  await show(emailApproval(413, { note: "changed", email: { ...EMAIL, bcc: ["archive@example.org"], html: "<b>x</b>" } }));
  await shoot(page, "changed", testInfo);

  await show(gmailAsks(414));
  await expect(page.getByTestId("email-question")).toContainText("to use send_message for this recipient?");
  await shoot(page, "gmail-asks", testInfo);

  // D257: the same with Gmail's lasting answer, when it offered it.
  await show(gmailAsks(417, true));
  await expect(button(page, "Always allow for this recipient")).toBeVisible();
  await expect(page.getByTestId("email-always")).toBeInViewport();
  await shoot(page, "gmail-asks-always", testInfo);

  await show(emailApproval(415, { stage: "unknown", unknown_why: "dropped" }));
  await expect(button(page, "Open Sent in Gmail")).toBeVisible();
  await shoot(page, "unknown", testInfo);

  // D240: the sentence alone, then the actual error behind its icon, opened by keyboard.
  await show(emailApproval(416, { stage: "unknown", unknown_why: "error", gmail_said: "Request had insufficient authentication scopes.", reason: { case: "draft_there", http_status: 200, fields: ["resultType", "content", "isError"] } }));
  await expect(page.getByTestId("failure-details")).toHaveCount(0);
  await shoot(page, "error-closed", testInfo);
  await page.getByRole("button", { name: "Show the actual error" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("failure-details")).toContainText("Gmail said“Request had insufficient authentication scopes.”");
  await shoot(page, "error-open", testInfo);
  expect(kernel.posts).toEqual([]);

  await show(emailApproval(412));
  await button(page, "Send").first().click();
  await expect(page.getByTestId("approval-action")).toHaveText("Sending the email");
  expect(kernel.posts.map((p) => [p.path, p.body])).toEqual([["/approvals/412/approve", { decision: "once" }]]);
  await shoot(page, "sending", testInfo);
  kernel.approvals = [decidedEmail("sent", "Gmail confirmed it. It is in your Sent folder.", { decided_at: new Date().toISOString() }), requestApproval(3)];
  kernel.onChange("email_send_settled");
  await expect(page.getByTestId("approval-action")).toHaveText("Email sent from owner@example.test");
  await shoot(page, "sent", testInfo);
});

test("Don't send", async ({}, testInfo) => {
  const { kernel, page } = await launch(emailApproval());
  await button(page, "Don't send").click();
  kernel.approvals = [decidedEmail("denied", "You said no. The draft is still in your Drafts folder."), requestApproval(3)];
  kernel.onChange("email_send_settled");
  await expect(page.getByTestId("approval-action")).toHaveText("Not sent from owner@example.test");
  expect(kernel.posts.map((p) => p.path)).toEqual(["/approvals/412/deny"]);
  await shoot(page, "not-sent", testInfo);
});

test("a Yahoo mailbox's card names its service, and offers no page of Gmail's (D320)", async ({}, testInfo) => {
  const account = { kind: "yahoo", slot: "0123abcd" };
  const { kernel, page } = await launch(emailApproval(418, { account }));
  await expect(page.getByTestId("email-from")).toHaveText("Goes from owner@example.test Yahoo");
  await expect(button(page, "Open the draft in Gmail")).toHaveCount(0);
  await shoot(page, "yahoo-send", testInfo);
  const sent = decidedEmail("sent", "Yahoo Mail accepted it.", { decided_at: new Date().toISOString() });
  kernel.approvals = [{ ...sent, id: 418, payload: { ...(sent.payload as Record<string, unknown>), account } }, requestApproval(3)];
  kernel.onChange("email_send_settled");
  await expect(page.getByTestId("approval-detail")).toContainText("Studio looks for the copy in the Sent folder of owner@example.test");
  await expect(page.getByTestId("approval-detail")).not.toContainText("Gmail");
  await shoot(page, "yahoo-sent", testInfo);
});
