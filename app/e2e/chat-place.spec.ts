// Wright knows your screen (D216, voice part 1), in the real window on made-up data: from a card to Chat, "explain this
// card" goes with the card's id and nothing else from the page; the owner sees it first, can remove it, and the sent
// message says what went along. Light and dark, wide and narrow.
//
// `STUDIO_EVIDENCE=1` also writes the pictures to `docs/design/evidence/wright-knows-your-screen/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { card } from "./back-navigation-fixture";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { chatThreadsFixture } from "./fixtures/chat-threads";

const EVIDENCE = fileURLToPath(new URL("../../docs/design/evidence/wright-knows-your-screen/", import.meta.url));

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

test("explain this card: what was open goes along, in sight, and can be removed", async ({}, info) => {
  const chat = chatThreadsFixture();
  const cards = [card(130, "L31", "Save the plan for lane L31 and go on?"), card(131, "L33", "Allow one more file in lane L33?"), card(132, "L34", "Start the next item?")];
  kernel = await startFixtureKernel({ ...chat.options, routes: { ...chat.options.routes, "GET /approvals": () => ({ status: 200, body: { approvals: cards } }) } });
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(page.getByTestId("sidebar")).toBeVisible();
  const place = page.getByTestId("chat-place");
  const field = page.getByRole("textbox", { name: "Message Wright" });
  await expect(field).toBeVisible();
  await expect(place, "nothing was open before Chat").toHaveCount(0);

  const dir = process.env.STUDIO_EVIDENCE === "1" ? EVIDENCE : `${info.outputDir}/`;
  for (const id of [130, 131, 132]) {
    await go(page, `#/approvals/${id}`);
    await expect(page.getByTestId("approval-action")).toBeVisible();
    await go(page, "#/chat");
    await expect(place).toHaveText(`You had open: Approval #${id}`);
    await field.fill("explain this card");
    if (id === 132) await shots(page, dir, "before-sending");
    await field.press("Enter");
    await expect(page.getByTestId("chat-sent-place").last()).toHaveText(`Wright was told you had open: Approval #${id}`);
  }
  expect(chat.asks).toEqual([130, 131, 132].map((id) => ({ text: "explain this card", agent: "wright", place: { screen: "approvals", item: { kind: "approval", id: String(id) } } })));
  await shots(page, dir, "sent");

  // Removed: gone from sight, not sent, and the owner goes on typing.
  await page.getByRole("button", { name: "Don't tell Wright about Approval #132" }).click();
  await expect(place).toHaveCount(0);
  await expect(field).toBeFocused();
  await field.fill("good morning");
  await field.press("Enter");
  await expect.poll(() => chat.asks.at(-1)).toEqual({ text: "good morning", agent: "wright" });
  await expect(page.getByTestId("chat-sent-place")).toHaveCount(3);

  // A lane is named by the Loomwright page's own address.
  await go(page, "#/loomwright/1/lanes?run=automate-1&lane=L34");
  await go(page, "#/chat");
  await expect(place).toHaveText("You had open: Lane L34");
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
