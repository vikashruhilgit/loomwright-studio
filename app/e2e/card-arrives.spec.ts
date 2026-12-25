// A question card arriving while its page is open, then LW Manager's advice on it, in the built app against the fixture
// kernel (live 2026-12-25, card 374: Chat had the advice, Approvals did not for an hour; and in a long thread a new card
// could land below the view). Set `CARD_OPENINGS=<n>` to repeat the Chat opening (the miss was a race of about one in
// eight). It writes light and dark screenshots: to the test's output dir, or to `CARD_SHOTS=<dir>`. Run `npm run build`
// first. Fake data only (no real kernel).
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { Approval, EventFrame, ThreadItem } from "../src/api/contract";
import { KEEP, SUGGESTED, WAIVER_CARD, waiverAdvice, waiverCard } from "../src/screens/approvals/waiver-fixture";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";

const AT = "2026-12-25T17:09:21.000Z";
const OPENINGS = Number(process.env.CARD_OPENINGS ?? 3);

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
const items: ThreadItem[] = Array.from({ length: 60 }, (_, i) => ({ type: "event", id: i + 1, at: AT, kind: "approval_decided", summary: `Earlier line ${i + 1}`, ref: { approval_id: i + 1 } }));

async function open(hash: string): Promise<{ page: Page; send: (kind: string, card: Approval) => void }> {
  const ok = (body: unknown) => ({ status: 200, body });
  let cards: Approval[] = [];
  let id = 0;
  const frame = (kind: string): EventFrame => ({ type: "event", id: (id += 1), at: AT, kind, session_id: null, task_id: null, payload: {} });
  const kernel = await startFixtureKernel({
    events: [frame("notify")],
    routes: {
      "GET /status": ok(cannedStatus()),
      "GET /agents": () => ok({ agents: [crew("wright", "Wright"), crew("lw-manager", "LW Manager")] }),
      // The line under the workspace picker: it lands after the thread and makes the thread's box shorter.
      "GET /agents/:id": () => ok({ agent: crew("lw-manager", "LW Manager"), workspaces: ["/w/studio-sandbox"], serves: [{ path: "/w/studio-sandbox", repo: "vikashruhilgit/studio-sandbox", listed: true }] }),
      "GET /threads/:agent": (req: FixtureRequest) => ok(req.params.agent === "lw-manager" ? { items, next_before: null, pending_approvals: cards, threads: [] } : { items: [], next_before: null, pending_approvals: [], threads: [] }),
      "GET /approvals": () => ok({ approvals: cards }),
      "GET /approvals/grants": () => ok({ grants: [] }),
      "GET /approvals/:id/standing-answer": () => ({ status: 409, body: { error: "not_offered", message: "No standing answer here." } }),
      "GET /approvals/:id/help": () => ok({ help: null }),
      "GET /automate/paused-runs": ok({ runs: [], unreadable: [] }),
      "GET /sessions": () => ok({ sessions: [] }),
      "GET /playbooks": () => ok({ playbooks: [] }),
      "GET /triggers": () => ok({ triggers: [] }),
      "GET /messages": () => ok({ messages: [] }),
      "GET /notifications": () => ok({ notifications: [] }),
      "GET /workspaces": () => ok({ workspaces: [] }),
    },
  } as never);
  fixture = kernel;
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  return {
    page,
    send: (kind, card) => {
      cards = [card];
      kernel.appendEvent(frame(kind));
    },
  };
}

async function pictures(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.CARD_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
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

const below = (page: Page): Promise<number> => page.locator(".chat-scroll").evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));

for (let n = 1; n <= OPENINGS; n += 1) {
  test(`Chat, opening ${n}: a new card is in view, and its end stays in view`, async ({}, testInfo) => {
    const { page, send } = await open("#/chat/lw-manager");
    await expect(page.getByText("Earlier line 60")).toBeVisible();
    await expect(page.getByTestId("chat-serves")).toBeVisible();
    expect(await below(page), "the thread sits at its end under the workspace line").toBeLessThan(2);
    send("approval_requested", waiverCard());
    const card = page.locator(`[data-approval="${WAIVER_CARD}"]`);
    await expect(card.getByRole("button", { name: "Submit" })).toBeInViewport();
    expect(await below(page)).toBeLessThan(2);
    if (n > 1) return;
    await pictures(page, "chat-new-card", testInfo);
  });
}

test("Chat: an owner who scrolled up to read is not pulled down by a new card", async () => {
  const { page, send } = await open("#/chat/lw-manager");
  await expect(page.getByTestId("chat-serves")).toBeVisible();
  const box = page.locator(".chat-scroll");
  await box.hover();
  await page.mouse.wheel(0, -400);
  await expect.poll(() => below(page)).toBeGreaterThan(300);
  const top = await box.evaluate((el) => el.scrollTop);
  send("approval_requested", waiverCard());
  await expect(page.locator(`[data-approval="${WAIVER_CARD}"]`)).toBeAttached();
  expect(await box.evaluate((el) => el.scrollTop)).toBe(top);
});

test("Approvals: advice shows at once, and never moves an answer already begun", async ({}, testInfo) => {
  const { page, send } = await open("#/approvals");
  send("approval_requested", waiverCard());
  await expect(page.getByTestId("question-card")).toBeVisible();
  await page.getByRole("radio", { name: KEEP }).check();
  const note = page.getByTestId("question-note");
  await note.click();
  await page.keyboard.type("Half a sen");
  // Width is left out: advice makes the pane longer, and a classic scrollbar (Linux) then takes some of it.
  const place = async () => {
    const box = await note.boundingBox();
    return box === null ? null : { x: box.x, y: box.y, height: box.height };
  };
  const before = await place();
  expect(before).not.toBeNull();
  send("card_advice_recorded", waiverCard({ advice: waiverAdvice() }));
  await expect(page.getByTestId("advice-waiver")).toContainText(SUGGESTED);
  // "d" and "a" are the screen's Decline and Answer keys: they must still reach the note.
  await page.keyboard.type("tence, and add");
  await expect(note).toHaveValue("Half a sentence, and add");
  await expect(page.getByRole("radio", { name: KEEP })).toBeChecked();
  expect(await place()).toEqual(before);
  await pictures(page, "approvals-begun", testInfo);
});

test("Approvals: advice on a card nobody has begun leads the card", async ({}, testInfo) => {
  const { page, send } = await open("#/approvals");
  send("approval_requested", waiverCard());
  await expect(page.getByTestId("question-card")).toBeVisible();
  send("card_advice_recorded", waiverCard({ advice: waiverAdvice() }));
  await expect(page.getByTestId("advice-waiver-edit")).toBeVisible();
  await expect(page.getByTestId("question-card")).toBeHidden();
  await pictures(page, "approvals-advice", testInfo);
});
