// Wright opens a screen (D219, voice part 3), in the real window on made-up data: the one-time card, the window moving to
// a lane when Wright asks, Back, the offer while the owner is typing, a key that was already on its way, and the switch in
// Settings. Light and dark, wide and narrow.
//
// `STUDIO_EVIDENCE=1` also writes the pictures to `docs/design/evidence/wright-opens-screens/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import type { Approval, EventFrame, LaneDetail, LanePageView, LoomwrightWorkspaceResponse, WrightAccessState } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";
import { chatThreadsFixture } from "./fixtures/chat-threads";
import { settingsFixture } from "./fixtures/settings";

const EVIDENCE = fileURLToPath(new URL("../../docs/design/evidence/wright-opens-screens/", import.meta.url));
const CHECKOUT = "/Users/owner/code/studio-sandbox";
const RUN = "automate-2026-12-10-091500";

/** Card 12 as the kernel lists it (`accessDisplay`, `kernel/src/brain/access.ts`). */
const CARD: Approval = {
  id: 12,
  requesting_agent: "wright",
  requesting_session: 104,
  action: "kernel_access_request",
  payload: { source: "rail", tool: "mcp__kernel__kernel_access_request", input: { access: "open_screens", idempotency_key: "open-screens" } },
  display: ["Let Wright open screens", "Wright could: open any screen in this window when you ask.", "Wright still couldn't: press a button, approve, send, delete or spend.", "You can take this back in Settings, under Kernel. It works the same for typing and talking."].join("\n"),
  requested_at: "2026-12-26T09:30:00.000Z",
  status: "pending",
  decision: null,
  decided_by: null,
  decided_at: null,
  playbook: null,
  choices: [
    { label: "Allow", decision: "once" },
    { label: "Not now", decision: "deny" },
  ],
};

let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;

test.describe.configure({ timeout: 120_000 });
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  kernel = undefined;
});

const go = (page: Page, hash: string): Promise<void> => page.evaluate((h) => void (window.location.hash = h), hash);
const hash = (page: Page) => () => page.evaluate(() => window.location.hash);

let eventId = 90_000;
/** Wright's ask, as the kernel's feed sends it. */
function ask(place: unknown): void {
  eventId += 1;
  kernel?.appendEvent({ type: "event", id: eventId, at: new Date().toISOString(), kind: "screen_open_asked", actor: "kernel", task_id: null, session_id: 104, payload: { place, message_id: 4 } } as unknown as EventFrame);
}

async function shots(page: Page, outputDir: string, name: string): Promise<void> {
  const dir = process.env.STUDIO_EVIDENCE === "1" ? EVIDENCE : `${outputDir}/`;
  for (const [width, size] of [[1280, "wide"], [900, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 820 });
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: `${dir}${name}-${size}-${theme}.png` });
    }
  }
  await page.setViewportSize({ width: 1280, height: 820 });
}

const workspace: LoomwrightWorkspaceResponse = {
  workspace_id: 1,
  path: CHECKOUT,
  repo: "vikashruhilgit/studio-sandbox",
  state: "ready",
  loomwright: { plugin_version: "18.13.1" },
  reports: [],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: { plugin_version: "18.13.1", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] },
  actions: [],
  bodies: {},
  stale_bodies: {},
};

const steps = (states: readonly string[]): LaneDetail["steps"] =>
  ["Pick", "Plan", "Build", "Heal", "Drain", "Decide", "Merge"].map((name, i) => ({ id: name.toLowerCase(), name, state: states[i] ?? "pending", started_at: null, ended_at: null }));

function lane(over: Partial<LaneDetail>): LaneDetail {
  return {
    lane: "L1",
    kernel_state: "running",
    state: "running",
    reason: null,
    item: ".supervisor/requirements/wave/a.md",
    branch: "lw/item-a",
    pr: null,
    pr_state: null,
    ci: null,
    ci_slot: null,
    started_at: "2026-12-10T09:15:00Z",
    ended_at: null,
    steps: steps(["done", "active"]),
    wave: { wave: 2, state: "working", pr: null, branch: null },
    counted_tokens: 182_400,
    partial: false,
    holds: null,
    progress: [
      { kind: "text", at: "2026-12-10T10:02:00Z", tool: null, text: "Reading the requirement.", session: "s-1" },
      { kind: "tool", at: "2026-12-10T10:03:00Z", tool: "Bash", text: "Run the app's tests", session: "s-1" },
    ],
    questions: [],
    tell: "working",
    ...over,
  };
}

const done = (n: number, file: string, pr: number, state: LaneDetail["kernel_state"], lw: string, prState: string | null): LaneDetail =>
  lane({
    lane: `L${n}`,
    kernel_state: state,
    state: lw,
    item: `.supervisor/requirements/wave/${file}`,
    branch: `lw/${file.replace(/\.md$/, "")}`,
    pr: prState === null ? null : `https://github.com/vikashruhilgit/studio-sandbox/pull/${pr}`,
    pr_state: prState,
    ended_at: "2026-12-10T08:40:00Z",
    steps: steps(["done", "done", "done", "done", "done", "done", "done"]),
    wave: { wave: 1, state: "merged", pr: "https://github.com/vikashruhilgit/studio-sandbox/pull/120", branch: "lw/automate/w1" },
    tell: "closed",
  });

const run: LanePageView = {
  lane_run: 7,
  parent_run_id: RUN,
  coordinator_session: 412,
  agent: "lw-manager",
  settled: false,
  counts: { total: 6, running: 1, waiting: 1, done: 2, abandoned: 1, stopped: 1 },
  generated_at: "2026-12-10T10:04:00Z",
  run_started_at: "2026-12-10T07:30:00Z",
  lanes: [
    done(1, "lanes-collapse.md", 121, "done", "removed", "MERGED"),
    done(2, "note-wording.md", 122, "done", "removed", "MERGED"),
    done(3, "dark-contrast.md", 0, "abandoned", "abandoned", null),
    lane({
      lane: "L4",
      kernel_state: "awaiting_input",
      state: "awaiting_input",
      item: ".supervisor/requirements/wave/queue-order.md",
      questions: [{ lane: "L4", tool_use_id: "toolu_4", question: "Two plans touch RunQueue.tsx. Go on in parallel?", header: "AUT-OVERLAP", options: ["Continue", "Stop here"], asked_at: null }],
      steps: steps(["done", "waiting"]),
      tell: "waiting_question",
    }),
    lane({ lane: "L5", item: ".supervisor/requirements/wave/lane-tell.md", pr: "https://github.com/vikashruhilgit/studio-sandbox/pull/125", pr_state: "OPEN", ci: "pending", steps: steps(["done", "done", "active"]) }),
    lane({ lane: "L6", kernel_state: "stopped", state: "parked", item: ".supervisor/requirements/wave/settings-copy.md", steps: steps(["done", "done", "held"]), tell: "ready" }),
  ],
  read_error: null,
  lane_states_read: true,
};

const ok = (body: unknown) => ({ status: 200, body });

/** Chat with Wright, two cards in Approvals and one run's Lanes page. */
async function open(posted: unknown[] = []): Promise<Page> {
  const chat = chatThreadsFixture();
  const thread = chat.options.routes?.["GET /threads/:agent"];
  const decide = (req: FixtureRequest) => {
    posted.push(req.params.id);
    return { status: 200, body: { approval: { ...CARD, choices: undefined, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-12-26T09:31:00.000Z" } } };
  };
  kernel = await startFixtureKernel({
    ...chat.options,
    routes: {
      ...chat.options.routes,
      "GET /approvals": ok({ approvals: [CARD] }),
      "GET /approvals/grants": ok({ grants: [] }),
      "GET /threads/:agent": async (req: FixtureRequest) => {
        const answer = typeof thread === "function" ? await thread(req) : undefined;
        if (answer === undefined || req.params.agent !== "wright") return answer ?? { status: 404, body: { error: "not_found" } };
        return { ...answer, body: { ...(answer.body as object), pending_approvals: [CARD] } };
      },
      "POST /approvals/:id/approve": decide,
      "GET /loomwright/overview": ok({ workspaces: [workspace] }),
      "GET /loomwright/workspaces/:id": ok(workspace),
      "GET /loomwright/workspaces/:id/lanes/:run_id": ok({ workspace_id: 1, run }),
      "GET /loomwright/workspaces/:id/lanes": ok({ workspace_id: 1, runs: [] }),
      "GET /automate/paused-runs": ok({ runs: [], unreadable: [] }),
    },
  });
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await go(page, "#/chat");
  await expect(page.locator('[data-approval="12"]')).toBeVisible();
  return page;
}
const LANE = { screen: "loomwright", project: 1, tab: "lanes", run: RUN, item: { kind: "lane", id: "L5" } };
const LANE_HASH = `#/loomwright/1/lanes?run=${RUN}&lane=L5`;

test("the card, then the lane Wright was asked to show, then Back", async ({}, info) => {
  const page = await open();
  const card = page.locator('[data-approval="12"]');
  await expect(card).toContainText("Let Wright open screens");
  await expect(card.getByRole("button", { name: /^Always/ })).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();
  await shots(page, info.outputDir, "card");
  // `/app/failures`: a page this fixture has no answer for is recorded as not read (D240). It is no act of the owner.
  const sent = () => (kernel as FixtureKernel).requests.filter((r) => r.method !== "GET" && r.path !== "/app/failures");
  const before = sent().length;
  ask(LANE);
  await expect.poll(hash(page)).toBe(LANE_HASH);
  await expect(page.getByTestId("nav-back")).toHaveText("Back to Chat");
  await expect(page.getByTestId("wright-opened")).toHaveText("Wright opened Lane L5");
  await expect(page.getByText("lane-tell").first()).toBeVisible();
  // The lane's own name is in view, clear of the pinned tab bar.
  const name = page.locator('[data-testid="lanes-lane"][data-lane="L5"]').getByTestId("lanes-lane-toggle");
  await expect
    .poll(() =>
      name.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return top !== null && (el.contains(top) || top.contains(el)) && r.top > 0;
      }),
    )
    .toBe(true);
  await shots(page, info.outputDir, "lane");
  await page.getByTestId("nav-back").click();
  await expect.poll(hash(page)).toBe("#/chat");
  // Looking sent nothing.
  expect(sent()).toHaveLength(before);
});

test("while the owner is typing the window stays, and a line offers the place", async ({}, info) => {
  const page = await open();
  const box = page.getByRole("textbox", { name: "Message Wright" });
  await box.fill("And the other lane, is it");
  ask(LANE);
  await expect(page.getByTestId("wright-offers")).toContainText("Wright can show you Lane L5.");
  expect(await hash(page)()).toBe("#/chat");
  await expect(box).toHaveValue("And the other lane, is it");
  await shots(page, info.outputDir, "offer");
  await page.getByRole("button", { name: "Show it" }).click();
  await expect.poll(hash(page)).toBe(LANE_HASH);
  await page.getByTestId("nav-back").click();
  await expect(box).toHaveValue("And the other lane, is it");
});

test("a letter already on its way when Approvals opens allows nothing", async () => {
  const posted: unknown[] = [];
  const page = await open(posted);
  ask({ screen: "approvals", item: { kind: "approval", id: "12" } });
  await expect.poll(hash(page), { intervals: [10] }).toBe("#/approvals/12");
  for (const key of ["a", "n", "d", "a", "Enter"]) await page.keyboard.press(key, { delay: 60 });
  await page.waitForTimeout(1_200);
  expect(posted).toEqual([]);
  // The same key does its work once the hands have paused, so the check above was not idle.
  await expect(page.getByTestId("approval-detail")).toBeVisible();
  await page.keyboard.press("a");
  await expect.poll(() => posted).toEqual(["12"]);
});

test("the switch in Settings: one for each, by itself", async ({}, info) => {
  const settings = settingsFixture({});
  const state = (access: string): WrightAccessState => ({ access, given: true, changed_at: "2026-12-26T09:31:00.000Z", waiting_approval: null, refused: false });
  let now = [state("live_work"), state("open_screens")];
  kernel = await startFixtureKernel({
    ...settings.options,
    routes: {
      ...settings.options.routes,
      "GET /wright/access": () => ok({ access: now }),
      "PUT /wright/access": (req: FixtureRequest) => {
        const { access, given } = req.body as { access: string; given: boolean };
        now = now.map((a) => (a.access === access ? { ...a, given, refused: !given } : a));
        return ok({ access: now });
      },
    },
  });
  settings.attach(kernel);
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await go(page, "#/settings/kernel");
  await page.getByTestId("settings-wright-access-open-screens").click();
  await expect(page.getByTestId("settings-wright-access-open-screens")).toHaveAccessibleName("Open screens is off");
  await expect(page.getByTestId("settings-wright-access-live-work")).toHaveAccessibleName("Live work is on");
  await page.getByTestId("settings-wright-access").scrollIntoViewIfNeeded();
  await shots(page, info.outputDir, "settings");
});
