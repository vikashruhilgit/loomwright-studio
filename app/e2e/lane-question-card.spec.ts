// The question card's inset and its kept-answer words (D190, live card 356 on 2026-12-24), in the built app against the
// fixture kernel.
//
// Inset: in "The run is waiting for your answer" the label, the question, the options and the note sat flush against the
// card's border while the title and the gate box were inset, and so did the "Your Manager answers … already" line below.
// Each card is MEASURED here: every block's leftmost ink against the frame, on every surface that draws one.
//
// It writes light and dark screenshots: to the test's output dir, or to `LANECARD_SHOTS=<dir>`. Run `npm run build`
// first. Fake data only (no real kernel).
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { Approval } from "../src/api/contract";
import { CARD_INSET as INSET, expectInset } from "./card-inset";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";

const AT = "2026-12-24T12:22:15.000Z";
const RUN = "automate-2026-12-17-202218";
const THEMES = ["light", "dark"] as const;
const PUSH = "Push and open PR";
const PUBLISH = `Lane L31's work is ready to publish: 7 files changed, the checks passed and the review found nothing open. ${"Pushing the branch opens a pull request that the wave collects. ".repeat(3)}Push it?`;
const DISMISS = 'The reviewer dismissed two findings. Which should be fixed here? 1. "Dismissed finding: the retry has no limit" — draft a.md; 2. "Dismissed finding: the log line names a path" — draft b.md';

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

interface Q {
  readonly header: string;
  readonly question: string;
  readonly multiSelect: boolean;
  readonly options: readonly { readonly label: string; readonly description: string }[];
}
const option = (label: string, description = "") => ({ label, description });
const publish: Q = { header: "SUP-PUBLISH", question: PUBLISH, multiSelect: false, options: [option(PUSH), option("Keep local")] };
const dismiss: Q = { header: "AUT-DISMISS", question: DISMISS, multiSelect: false, options: [option("Fix selected on this PR", "Only the drafts you tick"), option("Follow up all", "Each becomes its own item")] };
const several: Q = { header: "SCOPE", question: "Which parts should this run cover?", multiSelect: true, options: [option("Kernel", "The daemon and its store"), option("App", "The screens")] };

/** A lane question's own card (no session), or with `session` a run's question, which also takes a typed answer. */
function card(id: number, questions: readonly Q[], over: Partial<Approval> = {}, session: number | null = null): Approval {
  const lane = session === null ? { source: "lane-question", lane: "L31", lane_run: 2, parent_run_id: RUN, tool_use_id: `toolu_${id}` } : {};
  return {
    id,
    requesting_agent: "lw-manager",
    requesting_session: session,
    action: session === null ? `Lane L31 asks: ${questions[0]?.header}` : `Question: ${questions[0]?.header}`,
    payload: { kind: "owner_question", tool: "AskUserQuestion", questions, ...lane },
    requested_at: AT,
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: null,
    ...over,
  };
}
const MANAGER = { role: "manager", agent: "lw-manager", mode: "auto" } as const;
const answered = (by: string): Partial<Approval> => ({ status: "approved", decision: "once", decided_by: by, decided_at: AT, answers: { [PUBLISH]: PUSH } });

async function open(approvals: readonly Approval[], hash: string, width = 1280, height = 1700): Promise<Page> {
  const standing = (req: FixtureRequest) => {
    const a = approvals.find((x) => String(x.id) === String(req.params.id));
    const questions = (a?.payload as { questions: readonly Q[] }).questions;
    return {
      status: 200,
      body: { approval_id: a?.id, workspace_id: 1, playbook: 4, questions: questions.map((q) => ({ kind: q.header, live: null, options: q.options.map((o, i) => (i === 0 ? { label: o.label, allowed: true } : { label: o.label, allowed: false, error: "owner_only", message: "You choose this one on each card." })) })) },
    };
  };
  const pending = approvals.filter((a) => a.status === "pending");
  fixture = await startFixtureKernel({
    routes: {
      "GET /agents": () => ({ status: 200, body: { agents: [{ id: "wright", display_name: "Wright", avatar: { shape: "whale", hue: "accent" }, status: "on", created_by: null, approval_id: null, model: null, settings_error: null, tokens_today: 0, tokens_per_day: null, sessions_running: 0, sessions_at_once: null }, { id: "lw-manager", display_name: "LW Manager", avatar: { shape: "turtle", hue: "crew-teal" }, status: "active", created_by: "owner", approval_id: null, model: null, settings_error: null, tokens_today: 0, tokens_per_day: null, sessions_running: 0, sessions_at_once: null }] } }),
      "GET /threads/:agent": (req: FixtureRequest) => ({ status: 200, body: { items: [], next_before: null, pending_approvals: req.params.agent === "lw-manager" ? pending : [], threads: [] } }),
      "GET /approvals": (req: FixtureRequest) => ({ status: 200, body: { approvals: req.query.all === "1" ? approvals : pending } }),
      "GET /approvals/grants": () => ({ status: 200, body: { grants: [] } }),
      "GET /approvals/:id/standing-answer": standing,
      "GET /loomwright/workspaces/:id/manager/questions": () => ({ status: 200, body: { workspace_id: 1, allowed_kinds: [], set_at: AT, auto_mode: true, answers_nothing: false, selectable: [], catalog: { version: "19.1.0", codes: [] } } }),
      "GET /sessions": () => ({ status: 200, body: { sessions: [] } }),
      "GET /playbooks": () => ({ status: 200, body: { playbooks: [] } }),
      "GET /triggers": () => ({ status: 200, body: { triggers: [] } }),
      "GET /messages": () => ({ status: 200, body: { messages: [] } }),
      "GET /notifications": () => ({ status: 200, body: { notifications: [] } }),
      "GET /workspaces": () => ({ status: 200, body: { workspaces: [] } }),
    },
  } as never);
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width, height });
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.LANECARD_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `lane-card-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

// 900 is the window's own minimum (`electron/main.ts`): the detail pane is at its narrowest.
for (const width of [1280, 900]) {
  test(`Approvals at ${width}px: a pending lane question and its Manager line share the title's inset`, async ({}, testInfo) => {
    const page = await open([card(356, [publish])], "#/approvals/356", width);
    await expect(page.getByTestId("standing-manager-auto")).toHaveText("Your Manager answers SUP-PUBLISH already: auto mode is on for this project.");
    await screenshots(page, `pending-${width}`, testInfo);
    // The title, label, question, two options, the note and the gate box.
    await expectInset(page.getByTestId("question-card"), INSET, 7);
    await expectInset(page.getByTestId("standing-panel"), INSET, 2);
    await page.getByTestId("standing-open").click();
    await expect(page.getByTestId("standing-form")).toBeVisible();
    // Its form is nested in the row: one inset, not two.
    await expectInset(page.getByTestId("standing-panel"), INSET, 5);
  });
}

test("Approvals: several questions, a typed answer and the drafts to fix share the inset", async ({}, testInfo) => {
  const page = await open([card(401, [dismiss, several], {}, 487)], "#/approvals/401");
  const form = page.getByTestId("question-card");
  await form.getByRole("radio", { name: /Fix selected/ }).check();
  await expect(form.getByTestId("question-finding")).toHaveCount(2);
  await form.getByTestId("question").nth(1).getByTestId("question-other").getByRole("checkbox").check();
  await expect(form.getByTestId("question-other-text")).toBeVisible();
  await screenshots(page, "drafts-and-other", testInfo);
  await expectInset(form, INSET, 15);
});

test("Approvals: answered and declined cards share the inset", async ({}, testInfo) => {
  const done = [
    card(350, [publish], { ...answered("owner"), notes: { [PUBLISH]: "Ship it." }, answered_by: { role: "owner", agent: null, mode: null } }),
    card(351, [publish], { status: "denied", decision: "deny", decided_by: "owner", decided_at: AT }),
  ];
  const page = await open(done, "#/approvals");
  await page.getByRole("button", { name: "Show decided" }).click();
  for (const [id, name] of [[350, "answered"], [351, "declined"]] as const) {
    await page.evaluate((h) => {
      window.location.hash = h;
    }, `#/approvals/${id}`);
    await expect(page.getByTestId("question-answer")).toHaveText(id === 350 ? `Answered: ${PUSH}` : "Not answered.");
    await screenshots(page, name, testInfo);
    await expectInset(page.getByTestId("question-card"), INSET, 5);
  }
});

test("Chat: the card drops its own frame, and its form lines up with the gate box with no second inset", async ({}, testInfo) => {
  const page = await open([card(356, [publish])], "#/chat/lw-manager", 1280, 1100);
  const form = page.locator('[data-approval="356"]').getByTestId("question-card");
  await expect(form).toBeVisible();
  await screenshots(page, "chat", testInfo);
  await expectInset(form, 0, 6);
});

/** Card 356 as it stood live: the Manager answered, and Loomwright keeps the answer until it can start L31 again. */
const waiting = { state: "waiting", label: PUSH, answered_by: MANAGER, held_at: AT } as const;
const WAITING = `Your Manager answered: ${PUSH}. It reaches lane L31 when Loomwright can start the lane again, usually once the Mac is less busy.`;

test("a kept answer: the notification's link shows who answered and that it waits; nothing is left to answer", async ({}, testInfo) => {
  const page = await open([card(356, [publish], { ...answered("lw-manager"), answered_by: MANAGER, lane_delivery: waiting })], "#/approvals/356");
  await expect(page.getByTestId("approval-outcome")).toContainText(WAITING);
  await expect(page.getByTestId("question-gate")).toHaveText(WAITING);
  await expect(page.getByTestId("approvals-count")).toHaveText("inbox");
  await expect(page.getByRole("button", { name: /^(Answer|Decline)/ })).toHaveCount(0);
  await screenshots(page, "held-by-manager", testInfo);
  await expectInset(page.getByTestId("question-card"), INSET, 4);
});

test("a kept answer that was lost: the question is a new card for the owner, and says why it is asked again", async ({}, testInfo) => {
  const lost = card(356, [publish], { ...answered("lw-manager"), answered_by: MANAGER, lane_delivery: { ...waiting, state: "lost", returned_as: 361 } });
  const page = await open([lost, card(361, [publish], { owner_hold: { held_at: AT }, asks_again: { card: 356, label: PUSH } })], "#/approvals/361");
  await expect(page.getByTestId("question-gate")).toContainText(`Asked again: the answer on card #356, "${PUSH}", never reached lane L31.`);
  await expect(page.getByTestId("approvals-count")).toHaveText("1 pending");
  await screenshots(page, "lost-asked-again", testInfo);
  await expectInset(page.getByTestId("question-card"), INSET, 6);
});

test("a card the owner kept for themselves still asks, and says which answer waits", async () => {
  const page = await open([card(356, [publish], { owner_hold: { held_at: AT }, lane_delivery: waiting })], "#/approvals/356");
  await expect(page.getByTestId("question-gate")).toHaveText(`${WAITING} You kept this card for yourself, so it stays open: Answer replaces that answer with yours. Decline leaves it as it is.`);
  await page.getByRole("radio", { name: PUSH }).check();
  await expect(page.getByRole("button", { name: /^Answer/ })).toBeEnabled();
});
