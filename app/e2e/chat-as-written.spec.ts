// Answers as they're written (D216), in the real window on made-up data: Wright's words appear under the owner's message
// as they come, the end stays in view unless the owner scrolls up, and the finished reply takes the same bubble's place.
//
// `STUDIO_EVIDENCE=1` also writes the pictures to `docs/design/evidence/answers-as-written/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";
import { chatFixture } from "./fixtures/chat";

const EVIDENCE = fileURLToPath(new URL("../../docs/design/evidence/answers-as-written/", import.meta.url));
const LOOKING = "Let me look at the lanes.";
const ANSWER = [
  "Three lanes are open.",
  "**L31** is waiting for you: its plan needs a yes before it goes on.",
  "**L33** wants to change one file outside its list, `kernel/src/api/feed.ts`. It says the feed's test needs it.",
  "**L34** is running its tests. Nothing needs you there.",
  "I'd answer L31 first, because the other two don't wait on it.",
].join("\n\n");

let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;
let profile = "";

test.describe.configure({ timeout: 120_000 });
test.beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), "studio-as-written-"));
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  kernel = undefined;
  rmSync(profile, { recursive: true, force: true });
});

test("Wright's answer appears as it is written, and becomes the reply", async ({}, info) => {
  const chat = chatFixture("populated");
  const thread = chat.options.routes?.["GET /threads/:agent"] as (req: FixtureRequest) => { status: number; body: { items: { type: string; status?: string }[] } };
  // The kernel's order: the message's session is running while the words come. No card waits below it.
  const running = (req: FixtureRequest) => {
    const answer = thread(req);
    return { ...answer, body: { ...answer.body, pending_approvals: [], items: answer.body.items.map((i) => (i.status === "queued" ? { ...i, status: "running" } : i)) } };
  };
  kernel = await startFixtureKernel({ ...chat.options, routes: { ...chat.options.routes, "GET /threads/:agent": running } });
  app = await launchApp(kernel.env, profile);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/chat"));
  const field = page.getByRole("textbox", { name: "Message Wright" });
  await field.fill("What are the lanes doing?");
  await field.press("Enter");
  let id = 9_000;
  const event = (): void => kernel?.appendEvent({ type: "event", id: ++id, at: new Date().toISOString(), kind: "event_done", session_id: null, task_id: null, payload: {} });
  event();
  const row = page.locator('.chat-message[data-status="running"]').last();
  await expect(row).toBeVisible();
  const message_id = Number(await row.getAttribute("data-message"));
  const bubble = page.getByRole("article", { name: "Wright, streaming" });
  await expect(bubble, "nothing before the first words").toHaveCount(0);

  const write = async (text: string, step: number): Promise<void> => {
    for (let from = 0; from < text.length; from += step) {
      kernel?.sendReplyText({ type: "reply_text", message_id, agent: "wright", from, text: text.slice(from, from + step), whole: false });
      await page.waitForTimeout(20);
    }
  };
  const scroll = page.locator(".chat-scroll");
  const below = () => scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);

  await write(LOOKING, 9);
  await expect(bubble).toContainText(LOOKING);
  const half = ANSWER.indexOf("It says");
  await write(ANSWER.slice(0, half), 12);
  // What Wright said before it looked gives way to the answer.
  await expect(bubble).toContainText("outside its list");
  await expect(bubble).not.toContainText(LOOKING);
  await expect(page.getByText("Wright is working on it")).toBeVisible();
  expect(await below(), "the end stays in view").toBeLessThan(8);
  const dir = process.env.STUDIO_EVIDENCE === "1" ? EVIDENCE : `${info.outputDir}/`;
  mkdirSync(dir, { recursive: true });
  await shots(page, dir, "being-written");

  // The owner scrolls up to read: the words that come after don't pull the view down.
  await scroll.evaluate((el) => void (el.scrollTop = 0));
  await page.waitForTimeout(100);
  for (let from = half; from < ANSWER.length; from += 12) kernel.sendReplyText({ type: "reply_text", message_id, agent: "wright", from, text: ANSWER.slice(from, from + 12), whole: false });
  await expect(bubble).toContainText("don't wait on it.");
  expect(await scroll.evaluate((el) => el.scrollTop)).toBe(0);
  await scroll.evaluate((el) => void (el.scrollTop = el.scrollHeight));

  chat.replyAll(ANSWER);
  event();
  await expect(bubble).toHaveCount(0);
  await expect(page.locator(`.chat-message[data-message="${message_id}"] .chat-bubble[data-from="wright"]`)).toHaveCount(1);
  await expect(page.getByText("Wright is working on it")).toHaveCount(0);
  await shots(page, dir, "finished");
});

async function shots(page: Page, dir: string, name: string): Promise<void> {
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
  await page.evaluate(() => void (document.documentElement.dataset.theme = "light"));
}
