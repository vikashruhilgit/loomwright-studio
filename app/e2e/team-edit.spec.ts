// D198: Edit on the Team page, in the built app against the fixture kernel (`./fixtures/team.ts`): the states of the
// approved mockup (docs/design/mockups/crew-edit.html), each fitting its window, light and dark at two widths. The
// pictures go to the test's output dir, or to `EDIT_SHOTS=<dir>`. Run `npm run build` first.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { teamFixture } from "./fixtures/team";
import type { TeamFixture, TeamFixtureOptions } from "./fixtures/team";

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
});

async function openEdit(name: string, options: TeamFixtureOptions = {}): Promise<{ page: Page; team: TeamFixture }> {
  const team = teamFixture({ detected: true, efforts: true, ...options });
  fixture = await startFixtureKernel(team.options);
  team.attach(fixture);
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => {
    window.location.hash = "#/team";
  });
  await page.getByRole("group", { name: "Agents" }).getByRole("button", { name, exact: true }).click();
  await page.getByTestId("team-inspector").getByRole("button", { name: "Edit" }).click();
  await expect(page.getByRole("form", { name: `Edit ${name}` })).toBeVisible();
  // The detected models have answered: a picker, not the typed field.
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toBeVisible();
  return { page, team };
}

async function shots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.EDIT_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, size] of [[1280, "wide"], [820, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
      const wide = await page.evaluate(() => [...document.querySelectorAll(".crew-edit-main, .crew-side, .crew-changes, .dialog-panel, .team-insp")].filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.className));
      expect(wide, `${name} fits at ${width}px`).toEqual([]);
      expect(await page.locator(".content").evaluate((el) => el.scrollHeight - el.clientHeight), `${name}: only the form scrolls at ${width}px`).toBeLessThanOrEqual(0);
      const file = `${name}-${size}-${theme}.png`;
      await page.screenshot({ path: dir === undefined ? testInfo.outputPath(file) : join(dir, file), animations: "disabled" });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

test("small changes: listed before saving, saved at once, and the inspector says when they apply", async ({}, testInfo) => {
  const { page, team } = await openEdit("Mason");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await shots(page, "opened", testInfo);
  await page.getByRole("combobox", { name: "Effort", exact: true }).selectOption("high");
  await page.getByRole("textbox", { name: "Tokens per day" }).fill("200000");
  await expect(page.getByTestId("team-change")).toHaveCount(2);
  await shots(page, "small-changes", testInfo);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("team-insp-notice")).toContainText("Saved 2 changes. Used from Mason's next session.");
  await expect(page.getByTestId("team-insp-limits")).toContainText("of 200k tokens today");
  await expect(page.getByTestId("team-insp-limits")).toContainText("Efforthigh");
  expect(team.edits).toEqual([{ id: "mason", body: { version: "v1", changes: { effort: "high", limits: { tokens_per_day: 200_000 } } } }]);
  await shots(page, "saved", testInfo);
});

test("giving more: the confirm lists it in the kernel's words, and nothing is saved before it", async ({}, testInfo) => {
  const { page, team } = await openEdit("Mason", {
    gains: [
      { field: "permission_mode", text: "Edits files in its workspaces without asking" },
      { field: "tools", text: "Can use Edit" },
    ],
  });
  await page.getByRole("combobox", { name: "Permission mode" }).selectOption("acceptEdits");
  await page.getByRole("combobox", { name: "Effort", exact: true }).selectOption("high");
  await page.getByTestId("team-choose-tools").click();
  const tools = page.getByRole("dialog").getByRole("textbox", { name: "Allowed tools" });
  await tools.fill(`${await tools.inputValue()}, Edit`);
  await page.getByRole("button", { name: "Use these" }).click();
  await expect(page.getByTestId("team-changes").getByText("Gives Mason more")).toHaveCount(2);
  await shots(page, "gives-more", testInfo);
  await page.getByRole("button", { name: "Save…" }).click();
  const dialog = page.getByRole("dialog", { name: "Give Mason more than it has today?" });
  await expect(dialog.getByTestId("team-gains").getByRole("listitem")).toHaveCount(2);
  await shots(page, "confirm", testInfo);
  await dialog.getByRole("button", { name: "Give and save" }).click();
  await expect(page.getByTestId("team-insp-notice")).toContainText("Saved 3 changes.");
  expect(team.edits.map((e) => (e.body as { confirm?: string }).confirm)).toEqual([undefined, "yes"]);
});

test("changed elsewhere: nothing is saved, and the changes stay", async ({}, testInfo) => {
  const { page, team } = await openEdit("Mason");
  await page.getByRole("combobox", { name: "Effort", exact: true }).selectOption("high");
  team.changeElsewhere();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("team-edit-stale")).toBeVisible();
  await shots(page, "changed-elsewhere", testInfo);
  await page.getByRole("button", { name: "Load the new settings" }).click();
  await expect(page.getByTestId("team-edit-stale")).toHaveCount(0);
  await expect(page.getByTestId("team-change")).toHaveCount(1);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("team-insp-notice")).toContainText("Saved 1 change.");
});

test("a role.md edited by hand, and a project's Manager: what is held in place says why", async ({}, testInfo) => {
  const { page } = await openEdit("Mason", { edit: { role: { state: "edited", file: "/Users/studio/.loomwright-studio/memory/mason/role.md" }, manages: [{ path: "/srv/repos/site", repo: "studio-sandbox/site" }] } });
  await expect(page.getByTestId("team-edit-role-kept")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Persona" })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /studio-sandbox\/site/ })).toBeDisabled();
  await shots(page, "held-in-place", testInfo);
});

test("Wright: model, effort and limits, with the reason the rest is fixed", async ({}, testInfo) => {
  const { page } = await openEdit("Wright");
  await expect(page.getByTestId("team-edit-fixed")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Name" })).toHaveCount(0);
  await page.getByRole("textbox", { name: "Requests in a row" }).fill("3");
  await shots(page, "wright", testInfo);
});

test("the browser: off, on with suggested limits, only these sites, and asked twice (D230)", async ({}, testInfo) => {
  // Five sets of four pictures.
  test.setTimeout(90_000);
  const { page, team } = await openEdit("Mason", { gains: [{ field: "browser", text: "Read pages on nodejs.org and developer.mozilla.org" }, { field: "browser", text: "Use up to 25 pages and 150,000 tokens for each task" }] });
  const show = (id: string): Promise<void> => page.getByTestId(id).evaluate((el) => el.scrollIntoView({ block: "start" }));
  await show("team-browser");
  await shots(page, "browser-off", testInfo);
  await page.getByRole("radio", { name: "Public pages" }).check();
  await show("team-browser");
  await shots(page, "browser-public", testInfo);
  await page.getByRole("radio", { name: "Only these sites" }).check();
  const site = page.getByRole("textbox", { name: "Add a site" });
  for (const name of ["nodejs.org", "https://developer.mozilla.org/en-US/"]) {
    await site.fill(name);
    await site.press("Enter");
  }
  await page.getByRole("radio", { name: "A model I choose" }).check();
  await show("team-browser");
  await shots(page, "browser-sites", testInfo);
  await page.getByRole("combobox", { name: "Model for web pages" }).selectOption("haiku");
  await show("team-browser-model");
  await shots(page, "browser-haiku", testInfo);
  await page.getByRole("radio", { name: /^Same as Mason/ }).check();
  await page.getByRole("button", { name: "Save…" }).click();
  await expect(page.getByTestId("team-gains").getByRole("listitem")).toHaveCount(2);
  await shots(page, "browser-confirm", testInfo);
  await page.getByRole("button", { name: "Give and save" }).click();
  await expect(page.getByTestId("team-insp-notice")).toContainText("Saved");
  expect(team.edits.at(-1)?.body).toMatchObject({ changes: { browser: { access: "sites", sites: ["nodejs.org", "developer.mozilla.org"], model: "same", limits: { pages: 25, tokens: 150_000, pause_seconds: 5, minutes: 30 } } } });
});

test("the line under the Model menu goes to AI providers, and Back finds the form as it was (D210)", async ({}, testInfo) => {
  const { page } = await openEdit("Mason");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "New crew member" }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Scout");
  const line = page.getByRole("link", { name: "See AI providers" });
  await line.scrollIntoViewIfNeeded();
  await page.setViewportSize({ width: 1180, height: 900 });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  const file = "crew-model-line-light-1180.png";
  await page.screenshot({ path: process.env.AI_PROVIDERS_EVIDENCE === "1" ? fileURLToPath(new URL(`../../docs/design/evidence/ai-providers/${file}`, import.meta.url)) : testInfo.outputPath(file), animations: "disabled" });
  await line.click();
  await expect(page).toHaveURL(/#\/settings\/ai-providers$/);
  await page.goBack();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Scout");
});
