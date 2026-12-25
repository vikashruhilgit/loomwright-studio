// D197: the Team page says what a saved effort does. In the built app against the fixture kernel (`./fixtures/team.ts`):
// Wright's effort is reported; a level the member's model takes is shown as it is; one it doesn't take says "not used"
// and why; and the New crew member form turns the field off for such a model. It writes light and dark screenshots at
// two widths to the test's output dir, or to `EFFORT_SHOTS=<dir>`. Run `npm run build` first.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { teamFixture } from "./fixtures/team";

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
});

async function openTeam(): Promise<Page> {
  const team = teamFixture({ detected: true, efforts: true });
  fixture = await startFixtureKernel(team.options);
  team.attach(fixture);
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => {
    window.location.hash = "#/team";
  });
  await expect(page.getByTestId("screen-team")).toBeVisible();
  return page;
}

async function shots(page: Page, name: string, target: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.EFFORT_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, size] of [[1280, "wide"], [820, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
      await page.getByTestId(target).scrollIntoViewIfNeeded();
      const wide = await page.getByTestId(target).evaluate((el) => [el.scrollWidth, el.clientWidth]);
      expect(wide[0], `${name} fits at ${width}px`).toBeLessThanOrEqual(wide[1] as number);
      const file = `${name}-${size}-${theme}.png`;
      await page.screenshot({ path: dir === undefined ? testInfo.outputPath(file) : join(dir, file), animations: "disabled" });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

test("the inspector reports each agent's effort, and says when the model doesn't use it", async ({}, testInfo) => {
  const page = await openTeam();
  const limits = page.getByTestId("team-insp-limits");
  const open = async (name: string): Promise<void> => page.getByRole("group", { name: "Agents" }).getByRole("button", { name, exact: true }).click();
  await open("Wright");
  await expect(limits).toContainText("Efforthigh");
  await expect(page.getByTestId("team-effort-note")).toHaveCount(0);
  await open("Mason");
  await expect(limits).toContainText("Effortmedium");
  await expect(page.getByTestId("team-effort-note")).toHaveCount(0);
  await limits.getByRole("combobox", { name: "Field" }).selectOption("effort");
  await expect(limits.getByRole("combobox", { name: "Value" }).locator("option")).toHaveText(["Pick a level", "Clear: the model's default", "low", "medium", "high", "max"]);
  await shots(page, "effort-used", "team-insp-limits", testInfo);
  await open("Ada");
  await expect(page.getByTestId("team-effort-note")).toHaveText(" · not used: Haiku takes no effort level");
  await shots(page, "effort-not-used", "team-insp-limits", testInfo);
});

test("the New crew member form turns Effort off for a model that takes none", async ({}, testInfo) => {
  const page = await openTeam();
  await page.getByRole("button", { name: "New crew member" }).click();
  const form = page.getByTestId("team-new");
  await form.getByRole("combobox", { name: "Model", exact: true }).selectOption("haiku");
  await expect(form.getByRole("combobox", { name: "Effort", exact: true })).toBeDisabled();
  await expect(form).toContainText("Haiku takes no effort level");
  await shots(page, "new-crew-no-effort", "team-effort", testInfo);
});
