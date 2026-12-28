// What came of a browser task, in Chat (D230): the kernel's line, the report closed under it, then Wright's answer. In the
// built app against the fixture kernel; every name is made up and no site is opened.
//
// Pictures: with `CHAT_BROWSER_TASK_SHOTS=<dir>` they are written there, otherwise to the test's output dir. Run
// `npm run build` first.
import { expect, test } from "@playwright/test";
import type { ElectronApplication } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BrainMessage, ThreadItem } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;

test.afterEach(async () => {
  await app?.close();
  await fixture?.close();
  app = fixture = undefined;
});

function message(id: number, minute: number, fields: Partial<BrainMessage>): ThreadItem {
  const at = `2026-12-28T13:${minute}:00.000Z`;
  return { type: "message", id, queue_id: id, agent: "wright", source: "ask", text: "", status: "replied", session_id: 10 + id, reply_text: null, detail: null, created_at: at, updated_at: at, from_agent: null, depth: 0, reply_to: null, workspace: null, ...fields };
}

const REPORT = `Boats run every day until 6 January, then only at weekends until 27 March (tidewater.example/news/winter-sailings).\n\nThere is no boat on 1 January.\n\n<b>Not markup</b> and [no link](https://tidewater.example).`;
const items: ThreadItem[] = [
  message(1, 10, { text: "When do the winter boats to Little Skerry run?", reply_text: "I'll look that up in my own page, signed out." }),
  message(2, 12, { source: "browser:7", text: `Browser task 7 is done, after 3 pages. Its report:\n\n${REPORT}`, reply_text: "Every day until 6 January, then only at weekends until 27 March. There is no boat on 1 January." }),
  message(3, 20, { text: "And the summer prices?", reply_text: "I'll look." }),
  message(4, 21, { source: "browser:8", text: "Browser task 8 is over, after 1 page. The owner stopped it.", reply_text: "You stopped it, so I don't have the prices." }),
];

test("a browser task's report is the kernel's card, closed and as plain text", async ({}, info) => {
  const dir = process.env.CHAT_BROWSER_TASK_SHOTS ?? info.outputPath("shots");
  mkdirSync(dir, { recursive: true });
  fixture = await startFixtureKernel({
    routes: {
      "GET /threads/:agent": () => ({ status: 200, body: { items, next_before: null, pending_approvals: [], threads: [] } }),
    },
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1180, height: 1000 });
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => void (window.location.hash = "#/chat"));
  const cards = page.getByRole("region", { name: "Browser task" });
  await expect(cards).toHaveCount(2);
  const report = cards.first().locator("details p");
  await expect(report).toBeHidden();
  const shoot = async (name: string): Promise<void> => {
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(dir, `${name}-${theme}.png`), animations: "disabled" });
    }
  };
  await shoot("closed");
  await cards.first().locator("summary").click();
  await expect(report).toHaveText(REPORT, { useInnerText: true });
  await expect(cards.first().locator("a, b")).toHaveCount(0);
  await cards.first().scrollIntoViewIfNeeded();
  await shoot("open");
  await expect(cards.nth(1).locator("details")).toHaveCount(0);
  await expect(cards.nth(1)).toContainText("The owner stopped it.");
});
