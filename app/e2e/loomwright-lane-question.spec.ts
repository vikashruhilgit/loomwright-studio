// A Loomwright lane question answered where the lane is shown (2026-12-12, wave 3 of automate-2026-12-09-005520), in the
// built app against the fixture kernel. The Lanes tab's Running now row and the Queue tab's run card used to say
// "A question waits" and send the owner elsewhere; each now draws the kernel-held lane card with the Approvals screen's
// form, and Answer sends the Approvals screen's own request once. Answered in one place, the card leaves the others (the
// shared approvals read). The first-click case: one real mouse click on Answer, after a pick, a note and a wheel
// scroll, sends exactly one answer. It writes light and dark screenshots: to the test's output dir, or to
// `LANEQ_SHOTS=<dir>`. Run `npm run build` first.
//
// Fake data only (no real kernel). The e2e project has no `jsx`, so the test ids are repeated from the components.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page, TestInfo } from "@playwright/test";
import type { Approval, LaneDetail, LanePageView, LoomwrightAutomateRunsResponse, LoomwrightWorkspaceResponse } from "../src/api/contract";
import { CARD_INSET, expectInset } from "./card-inset";
import { cardHelp, helpResult } from "../src/screens/approvals/help-fixture";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/studio-sandbox";
const RUN = "automate-2026-12-09-005520";
const AT = "2026-12-11T19:37:04.325Z";
const THEMES = ["light", "dark"] as const;
const Q8 = "Launch Pad brief for 'host limits in commands[], from one entry-point pin rule' (lane L8): Plan Review passed on attempt 3/3 with one deferred MEDIUM note. Save the brief?";
const Q9 = "The plan for 'plain-language rule + glossary' is ready (lane L9). Plan Review passed with no open issues. Save the brief?";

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

const workspace: LoomwrightWorkspaceResponse = {
  workspace_id: 1,
  path: CHECKOUT,
  repo: "vikashruhilgit/loomwright",
  state: "ready",
  loomwright: { plugin_version: "18.16.1" },
  reports: [],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: { plugin_version: "18.16.1", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] },
  actions: [],
  bodies: {},
  stale_bodies: {},
};

function card(id: number, lane: string, question: string): Approval {
  return {
    id,
    requesting_agent: "lw-manager",
    requesting_session: null,
    action: `Lane ${lane} asks: LP-SAVE-NOTE`,
    payload: {
      kind: "owner_question",
      tool: "AskUserQuestion",
      source: "lane-question",
      lane,
      lane_run: 2,
      parent_run_id: RUN,
      tool_use_id: `toolu_${id}`,
      questions: [{ header: "LP-SAVE-NOTE", multiSelect: false, question, options: [{ label: "Save and exit", description: "" }, { label: "Discard", description: "" }] }],
    },
    requested_at: AT,
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: null,
  };
}

function lane(name: string, waiting: string | null): LaneDetail {
  return {
    lane: name,
    kernel_state: waiting === null ? "running" : "awaiting_input",
    state: waiting === null ? "running" : "awaiting_input",
    reason: null,
    item: `.supervisor/requirements/wave-3/${name.toLowerCase()}.md`,
    branch: null,
    pr: null,
    pr_state: null,
    ci: null,
    ci_slot: null,
    started_at: "2026-12-11T19:20:00Z",
    ended_at: null,
    steps: ["Pick", "Plan", "Build"].map((s, i) => ({ id: s.toLowerCase(), name: s, state: i === 0 ? "done" : i === 1 ? (waiting === null ? "active" : "waiting") : "pending", started_at: null, ended_at: null })),
    wave: { wave: 3, state: "working", pr: null, branch: null },
    counted_tokens: 120_000,
    partial: false,
    holds: null,
    progress: [{ kind: "text", at: "2026-12-11T19:36:00Z", tool: null, text: waiting === null ? "Planning the change." : "Asked the owner to save the brief.", session: "s-1" }],
    questions: waiting === null ? [] : [{ lane: name, tool_use_id: `toolu_${name}`, question: waiting, header: "LP-SAVE-NOTE", options: ["Save and exit", "Discard"], asked_at: AT }],
    tell: waiting === null ? "working" : "waiting_question",
  };
}

/** L8 with its question answered by the Manager and the answer kept (the kernel shows such a lane as resuming). */
function heldLane(): LaneDetail {
  const l = lane("L8", Q8);
  return { ...l, kernel_state: "resuming", tell: "working", questions: l.questions.map((q) => ({ ...q, held_answer: { label: "Save and exit", held_at: AT, answered_by: { role: "manager", agent: "lw-manager", mode: "auto" } } })) };
}

interface State {
  approvals: Approval[];
  posted: { id: string; body: unknown }[];
  /** D190: L8's answer is the Manager's, kept by Loomwright. */
  held?: boolean;
}

const ok = (body: unknown) => ({ status: 200, body });
/** D206: what `GET /approvals/:id/help` answers. */
let help: () => unknown = () => ({ help: null });

function routes(s: State) {
  const lanePage: LanePageView = {
    lane_run: 2,
    parent_run_id: RUN,
    coordinator_session: 487,
    agent: "lw-manager",
    settled: false,
    counts: { total: 3, running: 1, waiting: 2, done: 0, abandoned: 0, stopped: 0 },
    generated_at: AT,
    run_started_at: "2026-12-09T00:55:20Z",
    lanes: [lane("L7", null), s.held === true ? heldLane() : lane("L8", Q8), lane("L9", Q9)],
    read_error: null,
    lane_states_read: true,
  };
  const laneRow = (name: string, waiting: boolean) => ({ lane: name, item: `wave-3/${name.toLowerCase()}`, state: waiting ? "awaiting_input" : "running", reason: null, pr: null, questions: waiting ? 1 : 0, counted_tokens: 0, partial: false });
  const lanes = { workspace_id: 1, runs: [{ lane_run: 2, parent_run_id: RUN, coordinator_session: 487, agent: "lw-manager", settled: false, coordinator_tokens: 0, lane_tokens: 0, lanes: [laneRow("L7", false), laneRow("L8", true), laneRow("L9", true)], questions: [], read_error: null, not_cli_login: [], last_stop: null }] };
  const item = (p: string) => ({ path: `.supervisor/requirements/wave-3/${p}.md`, check: "open", reason: null, current: false, current_status: null, branch: null, prs: [], brief: null });
  const runs: LoomwrightAutomateRunsResponse = {
    workspace_id: 1,
    total: 1,
    offset: 0,
    limit: 50,
    meta: null,
    plans: [],
    runs: [{ kind: "run", origin: "checkout", run_id: RUN, title: "all open backlog items (parallel 3)", status: "running", pause_reason: null, source: { kind: "backlog", value: ".supervisor/requirements/_BACKLOG-all-open-items.md" }, parallel: 3, items: [item("l7"), item("l8"), item("l9")], checked: 0, first_at: null, last_at: null, waves: { current: 3, built: [], closed_out: 6 } }],
  } as never;
  return {
    "GET /status": ok(cannedStatus()),
    "GET /agents": ok({ agents: [{ id: "wright", display_name: "Wright", avatar: { shape: "whale", hue: "accent" }, status: "active" }, { id: "lw-manager", display_name: "LW Manager", avatar: { shape: "octopus", hue: "crew-teal" }, status: "active" }] }),
    "GET /loomwright/overview": ok({ workspaces: [workspace] }),
    "GET /loomwright/workspaces/:id": ok(workspace),
    "GET /loomwright/workspaces/:id/lanes": ok(lanes),
    "GET /loomwright/workspaces/:id/lanes/:run_id": ok({ workspace_id: 1, run: lanePage }),
    "GET /loomwright/workspaces/:id/automate-runs": ok(runs),
    "GET /loomwright/workspaces/:id/manager": ok({ workspace_id: 1, manager: "lw-manager", set_at: AT, status: { state: "assigned", manager: "lw-manager", set_at: AT } }),
    "GET /loomwright/workspaces/:id/manager/answers": ok({ workspace_id: 1, answers: [], suggestions: [] }),
    "GET /automate/run-queue": ok({
      limit: { state: "unset", runs_at_once: null, effective: 1 },
      running: [{ session_id: 487, agent: "lw-manager", checkout: CHECKOUT }],
      queued: [],
      checkouts: [{ checkout: CHECKOUT, running: { session_id: 487, agent: "lw-manager" }, queued: [], busy: null, blocked_by: [] }],
    }),
    "GET /automate/paused-runs": ok({ runs: [], unreadable: [] }),
    "GET /approvals": () => ok({ approvals: s.approvals }),
    "GET /approvals/:id/help": () => ok(help()),
    "GET /loomwright/workspaces/:id/manager/questions": ok({ workspace_id: 1, allowed_kinds: [], set_at: AT, auto_mode: true, answers_nothing: false, help_hold_minutes: 15, selectable: [], catalog: { version: "19.1.0", codes: [] } }),
    "POST /approvals/:id/approve": (req: FixtureRequest) => {
      s.posted.push({ id: req.params.id as string, body: req.body });
      const answered = s.approvals.find((a) => String(a.id) === String(req.params.id));
      s.approvals = s.approvals.map((a) => (String(a.id) === String(req.params.id) ? { ...a, status: "approved", decision: "once", decided_by: "owner", decided_at: AT } : a));
      return ok({ approval: { ...answered, status: "approved", decision: "once", decided_by: "owner", decided_at: AT } });
    },
  };
}

async function open(s: State, hash: string, height = 1600): Promise<Page> {
  fixture = await startFixtureKernel({ routes: routes(s) as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height });
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.LANEQ_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `lane-question-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.screenshot({ path, fullPage: true, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

/** One real mouse press on `button` at its centre, scrolled into view first: no retry, no second press. */
async function oneClick(page: Page, button: Locator): Promise<void> {
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  if (box === null) throw new Error("the button has no box");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

test("Lanes tab: each waiting lane's Running now row answers its card in place; answered, it leaves every surface", async ({}, testInfo) => {
  const s: State = { approvals: [card(130, "L8", Q8), card(132, "L9", Q9)], posted: [] };
  const page = await open(s, "#/loomwright/1/lanes");
  const rows = page.getByTestId("lanes-now-lane");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).getByTestId("lane-question-answer")).toHaveCount(0);
  const l8 = rows.nth(1).getByTestId("lane-question-answer");
  await expect(l8).toHaveAttribute("data-approval", "130");
  await expect(l8.getByTestId("question-text")).toHaveText(Q8);
  await expect(rows.nth(2).getByTestId("lane-question-answer")).toHaveAttribute("data-approval", "132");
  await l8.getByRole("radio", { name: /Save and exit/ }).check();
  await l8.getByTestId("question-note").fill("The MEDIUM note is the worker's to fix.");
  await screenshots(page, "lanes-tab", testInfo);
  await expectInset(l8.getByTestId("question-card"), CARD_INSET, 7);

  await oneClick(page, l8.getByTestId("lane-question-answer-send"));
  await expect.poll(() => s.posted).toEqual([{ id: "130", body: { decision: "once", answers: { [Q8]: "Save and exit" }, notes: { [Q8]: "The MEDIUM note is the worker's to fix." } } }]);
  await expect(rows.nth(1).getByTestId("lane-question-answer")).toHaveCount(0);
  await expect(rows.nth(2).getByTestId("lane-question-answer")).toHaveCount(1);

  // The same card is gone from Approvals too: one source of truth.
  await page.evaluate(() => {
    window.location.hash = "#/approvals";
  });
  await expect(page.getByTestId("approval-action")).toHaveText("Lane L9 asks: LP-SAVE-NOTE");
  await expect(page.getByText("Lane L8 asks: LP-SAVE-NOTE")).toHaveCount(0);
});

test("Queue tab: the run card lists its lanes' waiting questions and answers one with a single click", async ({}, testInfo) => {
  const s: State = { approvals: [card(130, "L8", Q8), card(132, "L9", Q9)], posted: [] };
  const page = await open(s, "#/loomwright/1/queue");
  const runCard = page.locator(`[data-testid="loomwright-queue-run-card"][data-run="${RUN}"]`);
  const waiting = runCard.getByTestId("loomwright-queue-run-questions");
  await expect(waiting.getByRole("heading", { level: 4 })).toHaveText("Waiting on you (2)");
  const forms = waiting.getByTestId("lane-question-answer");
  await expect(forms).toHaveCount(2);
  await forms.nth(1).getByRole("radio", { name: /Save and exit/ }).check();
  await screenshots(page, "queue-card", testInfo);
  await expectInset(forms.nth(1).getByTestId("question-card"), CARD_INSET, 7);

  await oneClick(page, forms.nth(1).getByTestId("lane-question-answer-send"));
  await expect.poll(() => s.posted).toEqual([{ id: "132", body: { decision: "once", answers: { [Q9]: "Save and exit" } } }]);
  await expect(waiting.getByRole("heading", { level: 4 })).toHaveText("Waiting on you (1)");
  await expect(forms).toHaveCount(1);
  await expect(forms.first()).toHaveAttribute("data-approval", "130");
});

test("first click: on Approvals, a pick, a wheel scroll and one real click on Answer send card #130's answer once", async () => {
  const s: State = { approvals: [card(130, "L8", Q8.repeat(4))], posted: [] };
  const page = await open(s, "#/approvals/130", 720);
  await page.getByRole("radio", { name: /Save and exit/ }).click();
  // The owner's wheel scroll down to Answer, over the detail pane (as on 2026-12-11).
  const gate = await page.getByTestId("question-gate").boundingBox();
  if (gate === null) throw new Error("no gate line");
  await page.mouse.move(gate.x + 20, Math.min(gate.y + 5, 700));
  for (let i = 0; i < 15; i++) await page.mouse.wheel(0, 100);
  await oneClick(page, page.getByRole("button", { name: /^Answer/ }));
  await expect.poll(() => s.posted.length).toBe(1);
  await expect(page.getByTestId("approval-outcome")).toBeVisible();
  expect(s.posted[0]?.id).toBe("130");
});

test("Lanes tab: a question whose answer Loomwright keeps asks nothing and says who answered", async ({}, testInfo) => {
  const s: State = { approvals: [], posted: [], held: true };
  const page = await open(s, "#/loomwright/1/lanes");
  const l8 = page.getByTestId("lanes-now-lane").nth(1);
  await expect(l8.getByTestId("loomwright-lane-held-answer")).toHaveText("Your Manager answered: Save and exit. It reaches lane L8 when Loomwright can start the lane again, usually once the Mac is less busy.");
  await expect(l8.getByText("A question waits")).toHaveCount(0);
  await expect(page.getByTestId("lanes-now-lane").nth(2).getByText("A question waits")).toHaveCount(1);
  await screenshots(page, "lanes-tab-held", testInfo);
});

test("D206: the Lanes and Queue tabs show the help on the waiting lane's card", async ({}, testInfo) => {
  const s: State = { approvals: [{ ...card(130, "L8", Q8), help: "ready" }], posted: [] };
  const options = [{ label: "Save and exit", says: "The plan is kept and the lane starts building." }, { label: "Discard", says: "The plan is thrown away and the lane stops." }];
  const result = helpResult({ asks: "Lane L8 has a plan and asks whether to keep it.", questions: [{ question: Q8, options, recommended: { label: "Save and exit" } }], rulings: [], why: "The plan covers what the item asks and its review found nothing open." });
  help = () => ({ help: cardHelp(Date.now(), { result, compare: null }, { card: 130, lane: "L8" }) });
  const page = await open(s, "#/loomwright/1/lanes");
  for (const tab of ["lanes", "queue"]) {
    await page.evaluate((h) => {
      window.location.hash = h;
    }, `#/loomwright/1/${tab}`);
    const answer = page.getByTestId("lane-question-answer").first();
    await expect(answer.getByTestId("help-use")).toHaveText("Use recommended: Save and exit");
    await expect(answer.getByTestId("help-hold")).toContainText("Lane L8 has waited 4 min.");
    await screenshots(page, `help-${tab}`, testInfo);
  }
  await page.evaluate(() => {
    window.location.hash = "#/loomwright/1/manager";
  });
  const wait = page.getByTestId("loomwright-settings-help-hold");
  await expect(wait.getByRole("combobox")).toHaveValue("15");
  await wait.scrollIntoViewIfNeeded();
  await screenshots(page, "help-setting", testInfo);
});
