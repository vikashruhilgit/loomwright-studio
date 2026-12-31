// D326 in the built app: the Automations page, its old addresses, and an idea switched on by keyboard, which makes a
// draft and asks Wright for its test and its enable. `src/screens/automations/*.test.tsx` covers the rest.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { playbooksFixture } from "./fixtures/playbooks";

let fixture: FixtureKernel | undefined;
let app: ElectronApplication | undefined;

test.afterEach(async () => {
  await app?.close();
  await fixture?.close();
  app = undefined;
  fixture = undefined;
});

async function open(hash: string): Promise<Page> {
  const fx = playbooksFixture({});
  const draft = { ...fx.kernel.playbooks[0], id: 90, name: "Morning summary", slug: "morning-summary-idea", status: "draft" };
  fixture = await startFixtureKernel({
    ...fx.options,
    routes: {
      ...fx.options.routes,
      "GET /agents": () => ({ status: 200, body: { agents: [{ id: "wright", display_name: "Wright", avatar: { shape: "whale", hue: "crew-teal" }, status: "on", created_by: null, approval_id: null, model: "claude-sonnet-5-6", settings_error: null, tokens_today: 0, tokens_per_day: null, sessions_running: 0, sessions_at_once: null }] } }),
      "POST /automations/drafts": () => ({ status: 201, body: { playbook: draft, created: true } }),
      "POST /ask": () => ({ status: 202, body: { message_id: 1, queue_id: 1 } }),
    },
  } as unknown as Parameters<typeof startFixtureKernel>[0]);
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate((h) => void (window.location.hash = h), hash);
  return page;
}

test("the old addresses open their tabs, and a row of the Overview opens that playbook", async () => {
  const page = await open("#/playbooks");
  await expect(page.getByTestId("screen-playbooks")).toBeVisible();
  await expect(page.locator("h1")).toHaveText("Automations");
  await expect(page.getByTestId("automations-tab-playbooks")).toHaveAttribute("aria-current", "page");
  await page.getByTestId("automations-tab-home").click();
  await expect(page.getByTestId("automations-row").first()).toBeVisible();
  await page.getByTestId("automations-row").first().getByRole("button").click();
  await expect(page.getByTestId("playbook-detail")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/schedules"));
  await expect(page.getByTestId("screen-schedules")).toBeVisible();
});

test("an idea is switched on by keyboard: a draft, then the ask for its test and its enable, and nothing else", async () => {
  const page = await open("#/automations");
  const idea = page.getByRole("switch", { name: "The idea Morning summary is off" });
  await idea.focus();
  await page.keyboard.press("Enter");
  const card = page.getByRole("dialog", { name: "Switch on “Morning summary”?" });
  await expect(card).toBeVisible();
  const writes = (): string[] => (fixture?.requests ?? []).filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);
  expect(writes()).toEqual([]);
  await card.getByRole("button", { name: "Switch on" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("automations-notice")).toContainText("Then you get one card to approve");
  expect(writes()).toEqual(["POST /automations/drafts", "POST /ask"]);
});
