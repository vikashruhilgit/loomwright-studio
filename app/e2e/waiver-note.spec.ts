// D215: "Waive this step" asks for its note in the built app, against the fixture kernel: on Approvals (the plain form,
// the card's advice and "Help me decide"), in crew chat and on the Lanes tab. Nothing is sent before the note has words.
// It writes light and dark screenshots: to the test's output dir, or to `WAIVER_SHOTS=<dir>`. Run `npm run build` first.
// Fake data only (no real kernel).
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { Approval, CardHelp } from "../src/api/contract";
import { KEEP, SUGGESTED, WAIVE, WAIVER_CARD, WAIVE_QUESTION, waiverAdvice, waiverCard, waiverHelp } from "../src/screens/approvals/waiver-fixture";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";

const RUN = "automate-2026-12-17-202218";
const AT = "2026-12-25T09:00:00Z";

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

const crew = (id: string, name: string) => ({ id, display_name: name, avatar: { shape: "whale", hue: "accent" }, status: "active", created_by: null, approval_id: null, model: null, settings_error: null, tokens_today: 0, tokens_per_day: null, last_activity: null });
const question = { lane: "L34", tool_use_id: "toolu_01WaiveL34", question: WAIVE_QUESTION, header: "AUT-WAIVE", options: [WAIVE, KEEP], asked_at: AT };
const steps = ["Pick", "Plan", "Build", "Heal", "Drain", "Decide", "Merge"].map((name, i) => ({ id: name.toLowerCase(), name, state: i < 5 ? "done" : i === 5 ? "active" : "pending", started_at: null, ended_at: null }));
const lanePage = {
  lane_run: 3, parent_run_id: RUN, coordinator_session: 431, agent: "lw-manager", settled: false, generated_at: AT, run_started_at: AT, read_error: null, lane_states_read: true,
  counts: { total: 1, running: 0, waiting: 1, done: 0, abandoned: 0, stopped: 0 },
  lanes: [{
    lane: "L34", kernel_state: "stopped", state: "awaiting_input", reason: null, item: ".supervisor/requirements/wave/l34.md", branch: "lw/l34", pr: null, pr_state: null, ci: null, ci_slot: null, started_at: AT, ended_at: null, steps,
    wave: { wave: 2, state: "working", pr: null, branch: null }, counted_tokens: 1000, partial: false, holds: null, progress: [], questions: [question], tell: "waiting",
  }],
};
const workspace = {
  workspace_id: 1, path: "/Users/owner/code/studio-sandbox", repo: "vikashruhilgit/studio-sandbox", state: "ready", loomwright: { plugin_version: "19.2.0" }, reports: [], signals: [], schedule: null,
  readiness: { running: false, result: null }, catch_up: { plugin_version: "19.2.0", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] }, actions: [], bodies: {}, stale_bodies: {},
};

async function open(card: Approval | null, hash: string, width = 1280, help: CardHelp | null = null): Promise<{ page: Page; posted: unknown[] }> {
  const ok = (body: unknown) => ({ status: 200, body });
  const posted: unknown[] = [];
  const take = (req: FixtureRequest) => {
    posted.push(req.body);
    return ok({ ok: true, line: "answered", approval: { ...card, status: "approved", decision: "once" } });
  };
  const cards = card === null ? [] : [card];
  fixture = await startFixtureKernel({
    routes: {
      "GET /status": ok(cannedStatus()),
      "GET /agents": () => ok({ agents: [crew("wright", "Wright"), crew("lw-manager", "LW Manager")] }),
      "GET /threads/:agent": (req: FixtureRequest) => ok({ items: [], next_before: null, pending_approvals: req.params.agent === "lw-manager" ? cards : [], threads: [] }),
      "GET /approvals": () => ok({ approvals: cards }),
      "GET /approvals/grants": () => ok({ grants: [] }),
      "GET /approvals/:id/standing-answer": () => ({ status: 409, body: { error: "not_offered", message: "No standing answer here." } }),
      "GET /approvals/:id/help": () => ok({ help }),
      "POST /approvals/:id/approve": take,
      "POST /loomwright/workspaces/:id/lanes/answer": take,
      "GET /loomwright/overview": ok({ workspaces: [workspace] }),
      "GET /loomwright/workspaces/:id": ok(workspace),
      "GET /loomwright/workspaces/:id/lanes/:run_id": ok({ workspace_id: 1, run: lanePage }),
      "GET /loomwright/workspaces/:id/lanes": ok({ workspace_id: 1, runs: [] }),
      "GET /automate/paused-runs": ok({ runs: [], unreadable: [] }),
      "GET /sessions": () => ok({ sessions: [] }),
      "GET /playbooks": () => ok({ playbooks: [] }),
      "GET /triggers": () => ok({ triggers: [] }),
      "GET /messages": () => ok({ messages: [] }),
      "GET /notifications": () => ok({ notifications: [] }),
      "GET /workspaces": () => ok({ workspaces: [] }),
    },
  } as never);
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width, height: 1300 });
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  return { page, posted };
}

async function pictures(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.WAIVER_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const path = dir === undefined ? testInfo.outputPath(`${name}-${theme}.png`) : join(dir, `${name}-${theme}.png`);
    await page.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size).toBeGreaterThan(1000);
  }
}

const REASON = "I will run it right after the merge.";
const sent = (note: string) => ({ decision: "once", answers: { [WAIVE_QUESTION]: WAIVE }, notes: { [WAIVE_QUESTION]: note } });

for (const width of [1280, 900]) {
  test(`Approvals at ${width}px: Answer waits for the waiver's note`, async ({}, testInfo) => {
    const { page, posted } = await open(waiverCard(), `#/approvals/${WAIVER_CARD}`, width);
    const answer = page.getByRole("button", { name: /^Answer/ });
    await page.getByRole("radio", { name: WAIVE }).check();
    await expect(page.getByTestId("question-note-why")).toBeVisible();
    await expect(answer).toBeDisabled();
    await pictures(page, `approvals-form-${width}`, testInfo);
    await page.getByTestId("question-note").fill(REASON);
    await answer.click();
    await expect.poll(() => posted).toEqual([sent(REASON)]);
  });

  test(`Approvals at ${width}px: a recommended waiver opens its suggested note to edit`, async ({}, testInfo) => {
    const { page, posted } = await open(waiverCard({ advice: waiverAdvice(), help: "ready" }), `#/approvals/${WAIVER_CARD}`, width, waiverHelp(Date.now()));
    await expect(page.getByTestId("help-facts")).toBeVisible();
    await expect(page.getByTestId("advice-waiver")).toContainText(SUGGESTED);
    await pictures(page, `help-${width}`, testInfo);
    await page.getByTestId("advice-waiver-edit").click();
    await expect(page.getByTestId("question-note")).toHaveValue(SUGGESTED);
    await expect(page.getByTestId("question-note")).toBeFocused();
    await pictures(page, `help-editing-${width}`, testInfo);
    expect(posted).toEqual([]);
  });
}

test("Crew chat: Submit waits for the waiver's note", async ({}, testInfo) => {
  const { page, posted } = await open(waiverCard({ advice: waiverAdvice() }), "#/chat/lw-manager");
  await expect(page.getByTestId("advice-waiver")).toBeVisible();
  await pictures(page, "chat-advice", testInfo);
  await page.getByTestId("card-advice-details").locator("summary").click();
  await page.getByRole("radio", { name: WAIVE }).check();
  await expect(page.getByRole("button", { name: "Submit" })).toBeDisabled();
  await pictures(page, "chat", testInfo);
  expect(posted).toEqual([]);
});

test("Lanes tab: the waiver's button asks for the note, then sends it", async ({}, testInfo) => {
  const { page, posted } = await open(null, `#/loomwright/1/lanes?run=${RUN}`);
  const row = page.getByTestId("loomwright-lane-question").first();
  await row.getByRole("button", { name: WAIVE }).click();
  const send = row.getByRole("button", { name: `Send: ${WAIVE}` });
  await expect(send).toBeDisabled();
  await expect(row.getByTestId("loomwright-lane-note")).toBeFocused();
  await pictures(page, "lanes", testInfo);
  await row.getByTestId("loomwright-lane-note").fill(REASON);
  await send.click();
  await expect.poll(() => posted).toEqual([{ parent_run_id: RUN, lane: "L34", tool_use_id: "toolu_01WaiveL34", label: WAIVE, note: REASON }]);
});
