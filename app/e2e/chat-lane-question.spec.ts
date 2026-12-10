// Chat with LW Manager in the built app against the fixture kernel (items 11 and 12, live 2026-12-10). A lane question
// card ("Lane L6 asks: SUP-OVERLAP", approval 117) shows its own options, a note and Submit, never Allow once or Always;
// Submit posts the same answer the Approvals card does. Lane questions answered outside Studio with Loomwright's
// `lane-answer` read "answered outside Studio: Save and exit", not "denied" (the kernel's thread summary). It writes the
// thread's light and dark screenshots: to the test's output dir, or to `CHAT_SHOTS=<dir>`. Run `npm run build` first.
//
// Fake data only (no real kernel).
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { Approval, ThreadItem } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";

const AT = "2026-12-10T13:44:00.000Z";
const RUN = "automate-2026-12-09-005520";
const TEXT = "Pre-flight found open PRs #1111 and #1112 (2026-12-05, same title) touching files this lane plans to change. How should L6 proceed?";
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

const card117: Approval = {
  id: 117,
  requesting_agent: "lw-manager",
  requesting_session: null,
  action: "Lane L6 asks: SUP-OVERLAP",
  payload: {
    kind: "owner_question",
    tool: "AskUserQuestion",
    questions: [{ question: TEXT, header: "SUP-OVERLAP", multiSelect: false, options: ["proceed-anyway", "revise-scope", "abort"].map((label) => ({ label, description: "" })) }],
    source: "lane-question",
    lane_run: 7,
    parent_run_id: RUN,
    lane: "L6",
    tool_use_id: "toolu_01SUPOVERLAP",
  },
  requested_at: AT,
  status: "pending",
  decision: null,
  decided_by: null,
  decided_at: null,
  playbook: null,
};

const event = (id: number, summary: string): ThreadItem => ({ type: "event", id, at: AT, kind: "approval_decided", summary, ref: { approval_id: id } });

/** The kernel's own thread lines for cards 114-116 (`console/threads.ts`), then card 117's request. */
const items: ThreadItem[] = [
  event(114, "Approval 114 answered outside Studio: Save and exit (Lane L5 asks: LP-SAVE-NOTE)"),
  event(115, "Approval 115 answered outside Studio: Save and exit (Lane L6 asks: LP-SAVE-NOTE)"),
  event(116, "Approval 116 answered outside Studio: Save and exit (Lane L4 asks: LP-SAVE-NOTE)"),
  { type: "event", id: 117, at: AT, kind: "approval_requested", summary: "Approval 117 requested: Lane L6 asks: SUP-OVERLAP", ref: { approval_id: 117 } },
];

async function open(posted: unknown[]): Promise<Page> {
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
        req.params.agent === "lw-manager" ? { status: 200, body: { items, next_before: null, pending_approvals: [card117], threads: [] } } : { status: 200, body: { items: [], next_before: null, pending_approvals: [], threads: [] } },
      "GET /approvals": () => ({ status: 200, body: { approvals: [card117] } }),
      "POST /approvals/:id/approve": (req: FixtureRequest) => {
        posted.push({ id: req.params.id, body: req.body });
        return { status: 200, body: { approval: { ...card117, status: "approved", decision: "once", decided_by: "owner", decided_at: AT } } };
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
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.evaluate(() => {
    window.location.hash = "#/chat/lw-manager";
  });
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.CHAT_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `chat-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("Chat: a lane question shows its options and Submit; answers given outside Studio read as answered, not denied", async ({}, testInfo) => {
  const posted: unknown[] = [];
  const page = await open(posted);
  const card = page.locator('[data-approval="117"]');
  await expect(card).toBeVisible();
  await expect(card.getByTestId("question-text")).toHaveText(TEXT);
  await expect(card.getByRole("radio")).toHaveCount(3);
  await expect(card.getByRole("button", { name: "Submit" })).toBeVisible();
  await expect(card.getByRole("button", { name: /^Allow once/ })).toHaveCount(0);
  await expect(card.getByRole("button", { name: /^Always/ })).toHaveCount(0);
  await expect(page.getByText("Approval 114 answered outside Studio: Save and exit (Lane L5 asks: LP-SAVE-NOTE)")).toBeVisible();
  await expect(page.getByText(/Approval 11[4-6] denied/)).toHaveCount(0);

  await card.getByRole("radio", { name: "proceed-anyway" }).check();
  await card.getByTestId("question-note").fill("Stale 2026-12-05 experiment pair; nothing to reconcile.");
  await card.getByRole("button", { name: "Submit" }).scrollIntoViewIfNeeded();
  await screenshots(page, "lane-question", testInfo);

  await card.getByRole("button", { name: "Submit" }).click();
  await expect
    .poll(() => posted)
    .toEqual([{ id: "117", body: { decision: "once", answers: { [TEXT]: "proceed-anyway" }, notes: { [TEXT]: "Stale 2026-12-05 experiment pair; nothing to reconcile." } } }]);
});
