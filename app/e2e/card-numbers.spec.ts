// Every card in Chat that has a number in Approvals shows it in its header, in the built app against the fixture kernel:
// "Card 394 · <what it asks>". The number stays on the line the card leaves once it is answered. Every name is made up.
//
// Pictures: with `CARD_NUMBERS_SHOTS=<dir>` they are written there, otherwise to the test's output dir. They are taken
// before anything is checked, so the same test takes the "before" ones on an older build. Run `npm run build` first.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Approval, ThreadItem } from "../src/api/contract";
import { emailApproval } from "../src/screens/approvals/email-fixture";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const AT = "2026-12-28T13:44:00.000Z";
/** The window's own minimum width, and the usual one. */
const NARROW = { width: 900, height: 900 };
const USUAL = { width: 1180, height: 900 };

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
});

const base = { requesting_agent: "mason", requesting_session: 12, requested_at: AT, status: "pending", decision: null, decided_by: null, decided_at: null, playbook: null } as const;

const ordinary: Approval = {
  ...base,
  id: 394,
  action: "Post a comment on pull request 12",
  display: "Post this comment on example/garden-planner, pull request 12: “The seed list loads twice. Can you check?”",
  payload: { repo: "example/garden-planner", pr: 12 },
};
const email: Approval = { ...emailApproval(395), requesting_agent: "mason" };
const question: Approval = {
  ...base,
  id: 396,
  action: "Question: Colour of the front page",
  payload: {
    kind: "owner_question",
    tool: "AskUserQuestion",
    questions: [{ question: "Which colour should the front page of the garden planner have?", header: "Colour", multiSelect: false, options: [{ label: "Leaf green", description: "Matches the logo." }, { label: "Sky blue", description: "Easier to read in the sun." }] }],
  },
};
const answered = (n: string): ThreadItem => ({ type: "event", id: 393, at: AT, kind: "approval_decided", summary: `${n} 393 allowed once: Post a comment on pull request 11`, ref: { approval_id: 393 } });

async function open(line: string): Promise<Page> {
  const approvals = [ordinary, email, question];
  const agent = (id: string, display_name: string, shape: string, hue: string) => ({ id, display_name, avatar: { shape, hue }, status: "active", created_by: "owner", approval_id: null, model: null, settings_error: null, tokens_today: 0, tokens_per_day: null, sessions_running: 0, sessions_at_once: null });
  fixture = await startFixtureKernel({
    routes: {
      "GET /agents": () => ({ status: 200, body: { agents: [agent("wright", "Wright", "whale", "accent"), agent("mason", "Mason", "turtle", "crew-teal")] } }),
      "GET /threads/:agent": (req) => ({ status: 200, body: { items: req.params.agent === "mason" ? [answered(line)] : [], next_before: null, pending_approvals: req.params.agent === "mason" ? approvals : [], threads: [] } }),
      "GET /approvals": () => ({ status: 200, body: { approvals } }),
      "GET /playbooks": () => ({ status: 200, body: { playbooks: [] } }),
      "GET /triggers": () => ({ status: 200, body: { triggers: [] } }),
      "GET /messages": () => ({ status: 200, body: { messages: [] } }),
      "GET /notifications": () => ({ status: 200, body: { notifications: [] } }),
      "GET /workspaces": () => ({ status: 200, body: { workspaces: [] } }),
    },
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await go(page, "#/chat/mason");
  await expect(page.locator("[data-approval]")).toHaveCount(3);
  return page;
}

const go = (page: Page, hash: string): Promise<void> => page.evaluate((h) => void (window.location.hash = h), hash);

async function shoot(page: Page, name: string, dir: string, selector?: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
    await page.waitForTimeout(200);
    const path = join(dir, `${name}-${theme}.png`);
    if (selector === undefined) await page.screenshot({ path, animations: "disabled" });
    else await page.locator(selector).screenshot({ path, animations: "disabled" });
  }
}

/** Every card's header lies inside its card, whole, and its number is on one line. */
async function headersFit(page: Page): Promise<void> {
  const seen = await page.locator(".eventcard-approval-header").evaluateAll((all) =>
    all.map((head) => {
      const box = head.getBoundingClientRect();
      const number = head.querySelector(".card-header-number");
      return {
        inside: [...head.children].every((c) => c.getBoundingClientRect().right <= box.right + 0.5 && c.getBoundingClientRect().left >= box.left - 0.5),
        whole: head.scrollWidth <= head.clientWidth,
        oneLine: number !== null && number.getClientRects().length === 1,
      };
    }),
  );
  expect(seen).toEqual(Array.from({ length: 3 }, () => ({ inside: true, whole: true, oneLine: true })));
}

test("each card in Chat names its number, as Approvals does", async ({}, info) => {
  test.setTimeout(120_000);
  const before = process.env.CARD_NUMBERS_BEFORE === "1";
  const dir = process.env.CARD_NUMBERS_SHOTS ?? info.outputPath("shots");
  const page = await open(before ? "Approval" : "Card");
  await page.setViewportSize(USUAL);
  const kinds = { ordinary: 394, email: 395, question: 396 } as const;
  for (const [name, id] of Object.entries(kinds)) await shoot(page, name, dir, `[data-approval="${id}"]`);
  await page.locator('[data-approval="394"]').scrollIntoViewIfNeeded();
  await page.getByTestId("chat-pending-approval").first().evaluate((el) => el.closest(".chat-item")?.previousElementSibling?.scrollIntoView({ block: "start" }));
  await shoot(page, "chat", dir);
  await go(page, "#/approvals/394");
  await expect(page.getByTestId("approval-detail")).toBeVisible();
  await shoot(page, "approvals", dir);
  if (before) return;

  await expect(page.getByRole("option", { name: "Card 394 · Post a comment on pull request 12" })).toBeVisible();
  await expect(page.getByTestId("approval-detail").locator(".approvals-meta")).toContainText("Card 394 · requested");
  await go(page, "#/chat/mason");
  await expect(page.getByRole("group", { name: "Card 394 · Approval: Post a comment on pull request 12" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Card 395 · Send this email?" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Card 396 · Question: Colour of the front page" })).toBeVisible();
  await expect(page.locator(".eventcard-approval-header").first()).toContainText("Card 394 · Post a comment on pull request 12");
  await expect(page.getByText("Card 393 allowed once: Post a comment on pull request 11")).toBeVisible();
  await headersFit(page);

  await page.setViewportSize(NARROW);
  await headersFit(page);
  await shoot(page, "narrow", dir);
  // A wide font, as some computers draw the words.
  await page.evaluate(() => {
    const wide = new CSSStyleSheet();
    wide.replaceSync("* { font-family: Verdana, 'DejaVu Sans', sans-serif !important; letter-spacing: 0.03em !important; }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, wide];
  });
  await headersFit(page);
  await shoot(page, "narrow-wide-font", dir);
});
