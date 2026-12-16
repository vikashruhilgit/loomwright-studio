// D107, live 2026-12-16: the run-login card (approval 202) said "sign in to Claude again in Terminal, then Retry",
// while Chat and Approvals drew Allow once, Always (disabled) and Deny. The kernel now names a held card's two answers
// on the approval (`choices`), and both surfaces draw them: Retry and Leave it, no Always. Built app against the
// fixture kernel; it writes light and dark screenshots to the test's output dir, or to `D107_SHOTS=<dir>`. Run
// `npm run build` first.
//
// Fake data only (no real kernel).
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { Approval } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";

const AT = "2026-12-16T03:04:48.173Z";
const RUN = "automate-2026-12-09-005520";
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

/** Card 202 as the kernel lists it after D107 (`GET /approvals`, `pending_approvals`). */
const card202: Approval = {
  id: 202,
  requesting_agent: "lw-manager",
  requesting_session: null,
  action: "Loomwright runs' sign-in on this Mac has expired: sign in to Claude again in Terminal, then Retry",
  payload: { source: "run-login", provider: "cli-login", session: 651, run_id: RUN, checkout: "/Users/owner/studio-work/loomwright", lane_run: 2, error: "Failed to authenticate: OAuth session expired and could not be refreshed" },
  display: `Run ${RUN}'s session 651 couldn't sign in with this Mac's Claude login. Open Terminal, run claude and sign in again if it asks, then press Retry.`,
  requested_at: AT,
  status: "pending",
  decision: null,
  decided_by: null,
  decided_at: null,
  playbook: null,
  choices: [
    { label: "Retry", decision: "once" },
    { label: "Leave it", decision: "deny" },
  ],
};

interface Posted {
  readonly path: string;
  readonly id: string | undefined;
  readonly body: unknown;
}

async function open(posted: Posted[], hash: string): Promise<Page> {
  const decided = (decision: "once" | "deny") => ({ approval: { ...card202, choices: undefined, status: decision === "once" ? "approved" : "denied", decision, decided_by: "owner", decided_at: AT } });
  fixture = await startFixtureKernel({
    routes: {
      "GET /agents": () => ({
        status: 200,
        body: {
          agents: [
            { id: "wright", display_name: "Wright", avatar: { shape: "whale", hue: "accent" }, status: "on", created_by: null, approval_id: null, model: null, settings_error: null, tokens_today: 0, tokens_per_day: null, sessions_running: 0, sessions_at_once: null },
            { id: "lw-manager", display_name: "LW Manager", avatar: { shape: "turtle", hue: "crew-teal" }, status: "active", created_by: "owner", approval_id: null, model: null, settings_error: null, tokens_today: 0, tokens_per_day: null, sessions_running: 0, sessions_at_once: null },
          ],
        },
      }),
      "GET /threads/:agent": (req: FixtureRequest) =>
        req.params.agent === "lw-manager"
          ? { status: 200, body: { items: [{ type: "event", id: 202, at: AT, kind: "approval_requested", summary: `Approval 202 requested: ${card202.action}`, ref: { approval_id: 202 } }], next_before: null, pending_approvals: [card202], threads: [] } }
          : { status: 200, body: { items: [], next_before: null, pending_approvals: [], threads: [] } },
      "GET /approvals": () => ({ status: 200, body: { approvals: [card202] } }),
      "GET /approvals/grants": () => ({ status: 200, body: { grants: [] } }),
      "GET /sessions": () => ({ status: 200, body: { sessions: [] } }),
      "POST /approvals/:id/approve": (req: FixtureRequest) => {
        posted.push({ path: req.path, id: req.params.id, body: req.body });
        return { status: 200, body: decided("once") };
      },
      "POST /approvals/:id/deny": (req: FixtureRequest) => {
        posted.push({ path: req.path, id: req.params.id, body: req.body });
        return { status: 200, body: decided("deny") };
      },
      "GET /playbooks": () => ({ status: 200, body: { playbooks: [] } }),
      "GET /triggers": () => ({ status: 200, body: { triggers: [] } }),
      "GET /messages": () => ({ status: 200, body: { messages: [] } }),
      "GET /notifications": () => ({ status: 200, body: { notifications: [] } }),
      "GET /workspaces": () => ({ status: 200, body: { workspaces: [] } }),
    },
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.evaluate((value) => {
    window.location.hash = value;
  }, hash);
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.D107_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("Chat: the run-login card offers Retry and Leave it, no Allow once or Always; Retry approves once", async ({}, testInfo) => {
  const posted: Posted[] = [];
  const page = await open(posted, "#/chat/lw-manager");
  const card = page.locator('[data-approval="202"]');
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: /^Retry/ })).toBeVisible();
  await expect(card.getByRole("button", { name: /^Leave it/ })).toBeVisible();
  await expect(card.getByRole("button", { name: /^Allow once/ })).toHaveCount(0);
  await expect(card.getByRole("button", { name: /^Always/ })).toHaveCount(0);
  await expect(card.getByRole("button", { name: /^Deny/ })).toHaveCount(0);
  await screenshots(page, "chat-run-login-card", testInfo);
  await card.getByRole("button", { name: /^Retry/ }).click();
  await expect.poll(() => posted).toEqual([{ path: "/approvals/202/approve", id: "202", body: { decision: "once" } }]);
});

test("Approvals: the run-login card offers Retry and Leave it, no Always; Leave it denies", async ({}, testInfo) => {
  const posted: Posted[] = [];
  const page = await open(posted, "#/approvals");
  const detail = page.getByTestId("approval-detail");
  await expect(detail).toBeVisible();
  await expect(detail.getByRole("button", { name: /^Retry/ })).toBeVisible();
  await expect(detail.getByRole("button", { name: /^Leave it/ })).toBeVisible();
  await expect(detail.getByRole("button", { name: /Allow once|Always/ })).toHaveCount(0);
  await screenshots(page, "approvals-run-login-card", testInfo);
  await detail.getByRole("button", { name: /^Leave it/ }).click();
  await expect.poll(() => posted).toEqual([{ path: "/approvals/202/deny", id: "202", body: undefined }]);
});
