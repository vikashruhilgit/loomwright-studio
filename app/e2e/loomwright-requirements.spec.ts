// D135: the Loomwright page's Requirements tab in the built app against the fixture kernel. The list shows the
// project's requirements with the board's word, a draft not yet published, proposed items and the conversations;
// New requirement starts a conversation through its one route; a conversation shows the owner's messages, the
// product-owner's reply as rendered markdown, its question as an answerable card and its held publish step as an
// approval card, and the file it wrote as a Draft with a preview. It writes each view's light and dark screenshot:
// to the test's output dir, or to `REQUIREMENTS_SHOTS=<dir>`. Run `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from `RequirementsTab.tsx` and `RequirementThread.tsx`.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import { classifyToolCall } from "../../kernel/src/sessions/policy.js";
import type { Approval, LoomwrightWorkspaceResponse, RequirementFile, RequirementThreadResponse, RequirementsResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/notes-app";
const AT = "2026-12-18T09:00:00.000Z";
const THEMES = ["light", "dark"] as const;
const R = ".supervisor/requirements";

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

const file = (path: string, title: string, over: Partial<RequirementFile> = {}): RequirementFile => ({ path, title, place: "meta", local: "same", size: 900, board: null, ...over });

const LIST: RequirementsResponse = {
  workspace_id: 1,
  meta: { branch: "loomwright-meta", commit: "9f1c2ab", freshness: { source: "mirror", fetched_at: AT, last_failure: null }, error: null },
  requirements: [
    file(`${R}/01-sign-in.md`, "Sign in by email link"),
    file(`${R}/02-offline-notes.md`, "Write notes offline"),
    file(`${R}/03-share-link.md`, "Share a note by link", { local: "changed_here" }),
  ],
  plans: [file(`${R}/_BACKLOG.md`, "Backlog plan")],
  proposed: [file(`${R}/proposed/04-dark-mode.md`, "Dark mode")],
  drafts: [file(`${R}/05-tags.md`, "Tag notes", { place: "checkout", local: "only_here" })],
  checkout_error: null,
  truncated: false,
  board_read: true,
  threads: [
    { id: 3, title: "Let people tag notes and filter by tag", refines: null, brainstorm: true, status: "open", created_at: AT, updated_at: AT, turns: 2, last_turn: "done", session_ids: [71, 72] },
    { id: 2, title: "Refine sharing", refines: `${R}/03-share-link.md`, brainstorm: false, status: "closed", created_at: AT, updated_at: AT, turns: 1, last_turn: "done", session_ids: [60] },
  ],
} as RequirementsResponse;

/** The `/backlog` board's rows for the files above. */
const BOARD = {
  schema_version: 1,
  item_count: 3,
  state_filter: null,
  totals: { done: 1, in_flight: 1, open: 1, follow_up: 0, unknown: 0 },
  items: [
    { item: "01-sign-in", path: `${R}/01-sign-in.md`, state: "done", evidence: "## Status: done", run: ".supervisor/automate/20261217-090000.md", lane: null, pr: 41, pr_state: "MERGED" },
    { item: "02-offline-notes", path: `${R}/02-offline-notes.md`, state: "in_flight", evidence: "lane L1 building", run: ".supervisor/automate/20261218-080000.md", lane: "L1", pr: 44, pr_state: "OPEN" },
    { item: "03-share-link", path: `${R}/03-share-link.md`, state: "open", evidence: "## Status: pending", run: null, lane: null, pr: null, pr_state: null },
  ],
  stale_runs: [],
};

const DRAFT = `# Tag notes

## Problem
People keep dozens of notes and can't find the ones that belong together.

## User stories
- As a writer, I want to add tags to a note, so that I can group related notes.
- As a writer, I want to filter my notes by a tag, so that I see one group at a time.

## Acceptance criteria
- [ ] A note can carry up to 10 tags.
- [ ] Filtering by a tag shows only notes with that tag.
- [ ] Removing a tag from the last note removes the tag from the filter list.

| Size | Risk |
|---|---|
| M | low |
`;

const THREAD: RequirementThreadResponse = {
  thread: {
    ...LIST.threads[0],
    workspace_id: 1,
    turns_list: [
      { id: 5, thread_id: 3, text: "Let people tag notes and filter by tag", session_id: 71, status: "done", outcome: null, reply: "I brainstormed this through five lenses. The strongest shape is **free-form tags with a filter bar**; nested folders scored lower on effort.\n\nI asked one scoping question below.", started_at: AT, ended_at: AT },
      { id: 6, thread_id: 3, text: "Writers only for now. Keep it small, then publish it.", session_id: 72, status: "done", outcome: null, reply: `I wrote the draft to \`${R}/05-tags.md\`:\n\n- three acceptance criteria\n- sized **M**, low risk\n\nI've asked to publish it to loomwright-meta; approve the card to publish.`, started_at: AT, ended_at: AT },
    ],
    files: [{ path: `${R}/05-tags.md`, change: "created", published: false }],
    live_session: null,
  },
} as RequirementThreadResponse;

const QUESTION: Approval = {
  id: 91,
  requesting_agent: "wright",
  requesting_session: 72,
  action: "AskUserQuestion",
  payload: {
    kind: "owner_question",
    tool: "AskUserQuestion",
    tool_use_id: "toolu_tags_1",
    questions: [{ header: "Limit", multiSelect: false, question: "Should a note's tags have a limit?", options: [{ label: "Up to 10", description: "Keeps the filter bar short" }, { label: "No limit", description: "" }] }],
  },
  requested_at: AT,
  status: "pending",
  decision: null,
  decided_by: null,
  decided_at: null,
  playbook: null,
};

/** The kernel's own action and payload for the publish step, so this card can't drift from a real one. */
function heldPublish(): Pick<Approval, "action" | "payload"> {
  const script = "/Users/owner/.claude/plugins/cache/atelier/loomwright/18.28.0/scripts/automate-helpers.sh";
  const held = classifyToolCall(
    "Bash",
    { command: `bash ${script} meta-publish --paths-from /tmp/tmp.Ab12 --root ${CHECKOUT}` },
    { dataDir: "/Users/owner/.studio-data", homeDir: "/Users/owner", cwd: CHECKOUT, admittedScriptPaths: [script], heldLoomwrightSteps: [{ script: "automate-helpers.sh", except: [], why: "it sends data off this Mac; it writes to the project's memory branch" }] },
  );
  if (held.kind !== "outward") throw new Error(`the kernel does not hold the publish step: ${held.kind}`);
  return { action: held.action, payload: held.payload };
}

const PUBLISH: Approval = {
  id: 92,
  requesting_agent: "wright",
  requesting_session: 72,
  // As the kernel's own rail records a held publish: no display.
  ...heldPublish(),
  requested_at: AT,
  status: "pending",
  decision: null,
  decided_by: null,
  decided_at: null,
  playbook: null,
};

function workspace(): LoomwrightWorkspaceResponse {
  return {
    workspace_id: 1,
    path: CHECKOUT,
    repo: "owner/notes-app",
    state: "ready",
    loomwright: { plugin_version: "18.28.0" },
    reports: [{ report: "backlog", source: "pinned", plugin_version: "18.28.0", status: "ok", reason: null, started_at: AT, finished_at: AT, age_seconds: 60, has_result: true, stale: false, running: false, host_mode_unsafe: false, declared: true, scope: null }],
    signals: [],
    schedule: null,
    readiness: { running: false, result: null },
    catch_up: { plugin_version: "18.28.0", from_version: null, pending: [], withheld: [], effects: "pinned" },
    running: { loomwright: { state: "none", run_ids: [] }, sessions: [] },
    actions: [],
    bodies: { backlog: BOARD },
    stale_bodies: {},
  } as unknown as LoomwrightWorkspaceResponse;
}

const ok = (body: unknown) => ({ status: 200, body });

async function open(hash: string, over: Record<string, unknown> = {}): Promise<{ page: Page; started: unknown[] }> {
  const started: unknown[] = [];
  const data = workspace();
  fixture = await startFixtureKernel({
    routes: {
      "GET /status": ok(cannedStatus()),
      "GET /loomwright/overview": ok({ workspaces: [data] }),
      "GET /loomwright/workspaces/:id": ok(data),
      "GET /loomwright/workspaces/:id/requirements": ok(LIST),
      "GET /loomwright/workspaces/:id/requirements/file": ({ query }: { query: Record<string, string> }) => ok({ workspace_id: 1, path: query.path, place: query.place, text: DRAFT }),
      "POST /loomwright/workspaces/:id/requirements/threads": ({ body }: { body: unknown }) => {
        started.push(body);
        return ok({ thread: 3, turn: 5, session: 71 });
      },
      "GET /loomwright/requirement-threads/:id": ok(THREAD),
      "GET /approvals": ok({ approvals: [QUESTION, PUBLISH] }),
      ...over,
    } as never,
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1500 });
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  return { page, started };
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.REQUIREMENTS_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const out = `requirements-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(out) : join(dir, out);
    await page.screenshot({ path, fullPage: true, animations: "disabled" });
    expect(statSync(path).size, `${out} was written`).toBeGreaterThan(1000);
  }
}

test("Requirements: To do opens first, a draft not published waits with its reason, and the conversations are listed", async ({}, testInfo) => {
  const { page } = await open("#/loomwright/1/requirements");
  await page.setViewportSize({ width: 1280, height: 2000 });
  await expect(page.getByTestId("lw-req-filter-todo")).toHaveAttribute("aria-pressed", "true");
  const waiting = page.getByTestId("lw-req-blocked").locator(`[data-path="${R}/05-tags.md"]`);
  await expect(waiting).toContainText("Not published yet, so a run can't take it.");
  await expect(page.locator(`[data-testid="lw-req-file"][data-path="${R}/03-share-link.md"]`)).toContainText("Changed here, not published");
  await expect(page.getByTestId("lw-req-thread").first()).toHaveAttribute("data-state", "Waiting on you");
  // Open one preview, so the screenshot shows rendered markdown.
  await waiting.getByRole("button", { name: "Preview" }).click();
  await expect(waiting.getByTestId("lw-req-preview").getByRole("heading", { name: "Tag notes" })).toBeVisible();
  await screenshots(page, "list", testInfo);
});

test("Requirements: New requirement starts a conversation through its one route and opens it", async ({}, testInfo) => {
  const { page, started } = await open("#/loomwright/1/requirements");
  await page.getByTestId("lw-req-new-open").click();
  await page.getByTestId("lw-req-new-text").fill("Let people tag notes and filter by tag");
  await screenshots(page, "new", testInfo);
  await page.getByTestId("lw-req-start").click();
  await expect(page.getByTestId("lw-req-thread-view")).toHaveAttribute("data-thread", "3");
  expect(started).toEqual([{ text: "Let people tag notes and filter by tag", brainstorm: true }]);
});

test("Requirements: a conversation shows the replies, its question and its publish card, and the draft", async ({}, testInfo) => {
  const { page } = await open("#/loomwright/1/requirements?thread=3");
  await page.setViewportSize({ width: 1280, height: 2600 });
  await expect(page.getByTestId("lw-req-thread-title")).toHaveText("Let people tag notes and filter by tag");
  await expect(page.getByTestId("lw-req-turn")).toHaveCount(2);
  await expect(page.getByTestId("lw-req-reply").first().locator("strong")).toHaveText("free-form tags with a filter bar");
  const cards = page.getByTestId("lw-req-cards");
  await expect(cards).toContainText("Should a note's tags have a limit?");
  await expect(cards).toContainText("Publish requirement files to the shared requirements branch");
  await expect(cards).toContainText(`Project folder: ${CHECKOUT}`);
  await expect(cards).toContainText("it sends data off this Mac");
  await expect(cards.getByRole("button", { name: /^Always/ })).toHaveCount(0);
  const draft = page.getByTestId("lw-req-thread-file");
  await expect(draft).toHaveAttribute("data-published", "false");
  await draft.getByRole("button", { name: "Preview" }).click();
  await expect(draft.getByRole("heading", { name: "Acceptance criteria" })).toBeVisible();
  // One line at rest; Send comes with the cursor.
  await expect(page.getByTestId("lw-req-send")).toHaveCount(0);
  await page.getByTestId("lw-req-reply-text").click();
  await expect(page.getByTestId("lw-req-send")).toBeVisible();
  // The box and the owner's words end where the tabs do, at the usual window and at a wide one; an answer keeps a reading measure.
  for (const width of [1180, 1600]) {
    await page.setViewportSize({ width, height: 2600 });
    const right = (selector: string): Promise<number> => page.locator(selector).first().evaluate((el) => Math.round(el.getBoundingClientRect().right));
    const tabs = await right(".loomwright-tabs");
    expect([await right(".lw-req-replybox .composer"), await right(".lw-req-turns .chat-bubble--right .chat-bubble__bubble")], `at ${width}`).toEqual([tabs, tabs]);
    expect(await page.locator(".lw-req-reply-body").first().evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(1100);
    // Nothing narrower than the window's own edge holds the conversation back.
    expect(await page.locator(".loomwright-pad").evaluate((el) => el.clientWidth === el.parentElement?.clientWidth)).toBe(true);
  }
  // The row with Close chat stays right under the tabs while the chat scrolls, also where the tabs wrap.
  for (const width of [1180, 700]) {
    await page.setViewportSize({ width, height: 600 });
    await page.getByTestId("lw-req-reply-text").scrollIntoViewIfNeeded();
    const edge = (selector: string, side: "top" | "bottom"): Promise<number> => page.locator(selector).evaluate((el, s) => el.getBoundingClientRect()[s], side);
    await expect.poll(async () => Math.abs((await edge(".lw-req-bar", "top")) - (await edge(".loomwright-tabs", "bottom"))), { message: `at ${width}` }).toBeLessThanOrEqual(1);
    await expect(page.getByTestId("lw-req-close")).toBeInViewport();
  }
  await page.setViewportSize({ width: 1280, height: 2600 });
  await screenshots(page, "thread", testInfo);
});

test("Requirements: a conversation about drafts closes the ones a published requirement names (D195)", async ({}, testInfo) => {
  const NEW = `${R}/2026-12-18-tags-guard.md`;
  const sent: unknown[] = [];
  const draft = (n: number, title: string, state: string, became: string | null, problem: string | null = null) => ({ path: `${R}/proposed/tags--dismissed-${n}.md`, title: `Dismissed finding: ${title}`, state, became, problem });
  const at = (step: "covered" | "partly") => ({
    thread: {
      ...THREAD.thread,
      title: "Turn these 4 drafts into requirements. Check first whether each problem still exists.",
      brainstorm: false,
      last_turn: "done",
      turns_list: [
        { ...THREAD.thread.turns_list[0], text: "Turn these 4 drafts into requirements. Check first whether each problem still exists.", reply: "Three of the four still matter.\n\n- **One requirement** covers the lost tag, the missing limit and the slow filter: they share one cause.\n- **Dismiss** the color contrast draft: it was fixed two weeks ago.\n\nShall I write it?" },
        { ...THREAD.thread.turns_list[1], text: "Yes, write it and publish it.", reply: "Published. It names the three drafts it covers." },
      ],
      files: [{ path: NEW, change: "created", published: true }],
      drafts:
        step === "covered"
          ? [draft(1, "a tag is lost when two people edit", "open", NEW), draft(2, "no limit on tags per note", "open", NEW), draft(3, "the tag filter reads every note", "open", NEW), draft(4, "low contrast on the tag chip", "open", null)]
          : [draft(1, "a tag is lost when two people edit", "closed", NEW), draft(2, "no limit on tags per note", "closed", NEW), draft(3, "the tag filter reads every note", "unpublished", NEW, "closed here, but not published: the push was rejected"), draft(4, "low contrast on the tag chip", "open", null)],
      closing_drafts: false,
    },
  });
  const { page } = await open("#/loomwright/1/requirements?thread=3", {
    "GET /approvals": ok({ approvals: [] }),
    "GET /loomwright/requirement-threads/:id": () => ok(at(sent.length === 0 ? "covered" : "partly")),
    "POST /loomwright/requirement-threads/:id/close-drafts": ({ body }: { body: unknown }) => {
      sent.push(body);
      return { status: 202, body: { thread: 3, drafts: [] } };
    },
  });
  await page.setViewportSize({ width: 1280, height: 1500 });
  const section = page.getByTestId("lw-req-thread-drafts");
  await expect(section.getByTestId("lw-req-thread-draft")).toHaveCount(4);
  await expect(section).toContainText("The other one stays a draft.");
  await screenshots(page, "drafts-covered", testInfo);
  await page.getByTestId("lw-req-close-drafts").click();
  await expect(section).toContainText("Closed here, but not published: the push was rejected");
  await expect(page.getByTestId("lw-req-close-drafts")).toHaveText("Publish again");
  expect(sent).toEqual([{ drafts: [1, 2, 3].map((n) => ({ path: `${R}/proposed/tags--dismissed-${n}.md`, became: NEW })) }]);
  await screenshots(page, "drafts-partly", testInfo);
});
