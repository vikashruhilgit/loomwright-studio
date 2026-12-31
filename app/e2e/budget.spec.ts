// The Budget & audit screen (phase 7 item 07, readable log and honest cap from item 17) in the built app against
// the fixture kernel (`./fixtures/budget.ts`): tokens per day, per agent and per playbook against their limits, an
// agent at its limit with the band that says so and the one dollar figure labelled "at API rates", the cap windows,
// the audit log filtered by agent and playbook and paged Older and Newer, the kernel going away while the screen
// holds data, the keyboard walk, a live update that moves nothing already shown, the accessible names and the
// tokens-only stylesheet, and a light and a dark screenshot of every state the mockup shows.
//
// Item 17's checks carry its acceptance-criteria numbers: AC1 the kernel stopped (the shared band over last-known
// data, then restarted), AC2 the count line in the title bar, AC3 the audit rows as sentences with a named actor,
// AC5 the "N of M events" count and the paging, AC6 a cap window whose reset has passed reads stale, AC7 the cap
// account's display name; AC9 is the evidence. The older checks are named for what they check, except the two
// "AC4:" audit-log titles (item 07's numbering), which `phase-7-exit.spec.ts` pins by title prefix.
// Run `npm run build` first.
//
// Screenshots: with `BUDGET_EVIDENCE=1` they are written to the committed evidence dir
// `docs/evidence/phase-7-polish/budget/`; otherwise to Playwright's per-test output dir, so CI never
// dirties tracked files, and the last tests assert nothing under the tracked dir changed during the run and
// that the evidence README names every file. The spec asserts behaviour, never pixels: fonts differ
// between macOS and CI.
//
// The shell does not mount the ⌘K palette yet (the same as phases 6 and 7, probed on 2026-10-30), so the
// screen is opened by its hash and the keyboard walks use Tab, Enter, Space, J, K and Escape. The screen's
// three commands are pinned in `BudgetScreen.test.tsx` (jsdom).
import { mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page, TestInfo } from "@playwright/test";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { budgetFixture } from "./fixtures/budget";
import type { BudgetFixture, BudgetFixtureOptions } from "./fixtures/budget";
import { BUDGET_TEST_IDS as IDS } from "../src/screens/budget/model";

const EVIDENCE_DIR = fileURLToPath(new URL("../../docs/evidence/phase-7-polish/budget/", import.meta.url));
const README = join(EVIDENCE_DIR, "README.md");
const THEMES = ["light", "dark"] as const;
/** The mockup's states (`budget-<state>`), as the file names have them; `populated-stale` is item 17's, with no mockup view of its own. */
const STATES = ["empty", "loading", "populated", "populated-stale", "limits", "waiting", "error", "unreachable", "audit", "audit-filtered"] as const;

/** When this run began, for the guard that the tracked evidence dir is untouched without `BUDGET_EVIDENCE`. */
const RUN_START = Date.now();

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
const pageErrors: string[] = [];

/** Close the window and the fixture kernel (a test that opens a second app does this between them). */
async function shutdown(): Promise<void> {
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
}

test.afterEach(async () => {
  await shutdown();
  // Drained per test, so an error is reported against the test that caused it.
  expect(pageErrors.splice(0), "the window logged no uncaught page errors").toEqual([]);
});

const byId = (page: Page, id: string): Locator => page.getByTestId(id);

/** Launch the built app on a fixture kernel serving `fx`, and open Budget & audit by its hash. */
async function open(fx: BudgetFixture): Promise<Page> {
  fixture = await startFixtureKernel(fx.options);
  fx.attach(fixture);
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => {
    window.location.hash = "#/budget";
  });
  await expect(byId(page, IDS.screen)).toBeVisible();
  return page;
}

/** `open` for a fixture made from `options`, once the populated overview (tables and the latest events) is up. */
async function openPopulated(options: BudgetFixtureOptions = {}): Promise<{ readonly fx: BudgetFixture; readonly page: Page }> {
  const fx = budgetFixture(options);
  const page = await open(fx);
  await expect(byId(page, IDS.dayTable)).toBeVisible();
  await expect(byId(page, IDS.latestCard)).toHaveCount(3);
  return { fx, page };
}

async function setTheme(page: Page, theme: (typeof THEMES)[number] | undefined): Promise<void> {
  await page.evaluate((value) => {
    if (value === undefined) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = value;
  }, theme);
}

/** Resolves after two animation frames, so any pending React commit and layout have landed. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

/** `budget-<state>-light.png` and `-dark.png` of the whole window; the dark tokens must really apply. */
async function screenshots(page: Page, state: (typeof STATES)[number], testInfo: TestInfo): Promise<void> {
  const evidence = process.env.BUDGET_EVIDENCE === "1";
  if (evidence) mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const grounds: string[] = [];
  for (const theme of THEMES) {
    await setTheme(page, theme);
    await settle(page);
    grounds.push(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ground").trim()));
    const file = `budget-${state}-${theme}.png`;
    const path = evidence ? join(EVIDENCE_DIR, file) : testInfo.outputPath(file);
    await page.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
  expect(grounds[0], "the dark tokens applied").not.toBe(grounds[1]);
  await setTheme(page, undefined);
  await page.emulateMedia({ reducedMotion: "no-preference" });
}

/** The text of every element with `id`, in document order. */
async function texts(page: Page, id: string): Promise<string[]> {
  return (await byId(page, id).allTextContents()).map((t) => t.trim());
}

type Box = { x: number; y: number; width: number; height: number } | null;

/** Each element's bounding box with `id`, in document order. */
async function boxes(page: Page, id: string): Promise<Box[]> {
  const all = await byId(page, id).all();
  return Promise.all(all.map((el) => el.boundingBox()));
}

const tokens = (n: number): string => n.toLocaleString("en-US");
const agentRow = (page: Page, agent: string): Locator => page.locator(`[data-testid="${IDS.agentRow}"][data-agent="${agent}"]`);

/** Open the audit log from the toolbar button and wait for its table. */
async function openLog(page: Page): Promise<void> {
  await byId(page, IDS.auditButton).click();
  await expect(byId(page, IDS.table)).toBeVisible();
}

const auditIds = (page: Page): Promise<string[]> => texts(page, IDS.auditId);

// ---- The overview: AC2, AC3 -----------------------------------------------------------------------------------------

test("populated: seven days today first with zero days, the agents and playbooks against their limits, and the cap windows", async ({}, testInfo) => {
  const { page } = await openPopulated();
  // The shell draws the one heading; the screen's own are h2 and below.
  expect(await page.locator("h1").allTextContents()).toEqual(["Budget & audit"]);
  await expect(page.getByRole("button", { name: /^Budget & audit/ })).toHaveAttribute("aria-current", "page");

  const days = byId(page, IDS.dayRow);
  await expect(days).toHaveCount(7);
  expect(await days.evaluateAll((els) => els.map((el) => el.getAttribute("data-today")))).toEqual(["true", null, null, null, null, null, null]);
  await expect(days.first()).toContainText("Today ·");
  // Today: Mason 47,844 + Wright 12,380 + Ada 61,900. A day with no rows (five days back) is 0.
  await expect(days.first().getByRole("cell").nth(1)).toHaveText(/^\s*122,124/);
  await expect(days.nth(5).getByRole("cell").nth(1)).toHaveText(/^\s*0/);
  // The count line is the title bar's subtitle, beside the title; the screen draws none of its own.
  await expect(page.getByTestId("titlebar-subtitle").getByTestId(IDS.summary)).toHaveText("122,124 tokens today");

  await expect(byId(page, IDS.agentName)).toHaveText(["Wright", "Mason", "Ada"]);
  await expect(byId(page, IDS.agentLimit)).toHaveText(["12,380no limit set", "47,844 of 150,000", "61,900 of 100,000"]);
  await expect(byId(page, IDS.agentSessions)).toHaveText(["1 live · no limit set", "1 live of 2", "1 live of 2"]);
  await expect(page.getByRole("img", { name: "32 percent of the daily token limit" })).toBeVisible();
  await expect(byId(page, IDS.playbookRow)).toHaveCount(3);
  await expect(byId(page, IDS.playbookRow).nth(1)).toContainText("Ada · off");
  await expect(byId(page, IDS.playbookLimit).first()).toHaveText("47,844 of 60,000");
  await expect(byId(page, IDS.band)).toHaveCount(0);

  // Each window shows its type, its status badge and 'N% used · resets <time>'.
  await expect(byId(page, IDS.capWindow)).toHaveCount(2);
  expect(await texts(page, IDS.capStatus)).toEqual(["allowed", "warning"]);
  const caps = await texts(page, IDS.capText);
  expect(caps[0]).toMatch(/^41% used · 59% left · resets (today 17:00|[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} 17:00)(, in (\d+d( \d+h)?|\d+h \d{2}m|\d+m))?( · hour [1-5] of 5)?$/);
  expect(caps[1]).toMatch(/^83% used · 17% left · resets [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} 09:00(, in (\d+d( \d+h)?|\d+h \d{2}m|\d+m))? · day [1-7] of 7$/);
  await expect(byId(page, IDS.cap)).toContainText("personal subscription");
  await expect(byId(page, IDS.cap)).toContainText("No window is rejected");
  await expect(byId(page, IDS.capStale)).toHaveCount(0);
  await expect(byId(page, IDS.latestCard)).toHaveCount(3);
  await screenshots(page, "populated", testInfo);
});

test("at limit: an agent at its limit shows 'N of N' with an 'at limit' badge and a full meter, the band names it, and the only dollar figure is the 'at API rates' estimate", async ({}, testInfo) => {
  const { page } = await openPopulated({ state: "waiting" });
  const ada = agentRow(page, "ada");
  await expect(ada.getByTestId(IDS.agentLimit)).toHaveText("100,000 of 100,000at limit");
  await expect(ada.locator(".badge")).toHaveText("at limit");
  await expect(ada.getByRole("img", { name: "100 percent of the daily token limit" })).toHaveAttribute("data-full", "true");
  await expect(ada).toHaveAttribute("data-waiting", "true");
  await expect(page.locator(`[data-testid="${IDS.agentRow}"][data-waiting="true"]`)).toHaveCount(1);

  const band = byId(page, IDS.band);
  await expect(band).toBeVisible();
  await expect(band).toHaveAttribute("role", "status");
  await expect(band).toContainText("1 agent waits on you: Ada used 100,000 of its 100,000 tokens today, so its new sessions wait until midnight. Raise its limit in Team to continue.");

  // The dollar rule: one dollar sign on the screen, inside the estimate that says 'at API rates'.
  const dollars = await byId(page, IDS.screen).evaluate((root) => {
    const found: { text: string; labelled: boolean }[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (!(node.textContent ?? "").includes("$")) continue;
      let labelled = false;
      for (let el = node.parentElement; el !== null && root.contains(el); el = el.parentElement) if ((el.textContent ?? "").includes("at API rates")) labelled = true;
      found.push({ text: node.textContent ?? "", labelled });
    }
    return found;
  });
  expect(dollars).toHaveLength(1);
  expect(dollars[0]?.labelled).toBe(true);
  expect(dollars[0]?.text).toMatch(/^≈\$\d+\.\d\d at API rates\./);
  for (const label of await byId(page, IDS.screen).locator('[role="img"]').evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? ""))) expect(label).not.toContain("$");
  await screenshots(page, "waiting", testInfo);

  // Open Team is a real button, reached by the keyboard.
  await byId(page, IDS.openTeam).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe("#/team");
});

test("the empty state: 'No tokens used yet.' with limits named in tokens and sessions never dollars, and one action, Ask Wright", async ({}, testInfo) => {
  const fx = budgetFixture({ state: "empty" });
  const page = await open(fx);
  const empty = byId(page, IDS.empty);
  await expect(empty).toBeVisible();
  await expect(empty.getByRole("heading", { level: 2 })).toHaveText("No tokens used yet.");
  await expect(empty).toContainText("Limits are in tokens and sessions at once, never dollars.");
  await expect(empty.getByRole("button")).toHaveCount(1);
  await expect(byId(page, IDS.dayTable)).toHaveCount(0);
  await screenshots(page, "empty", testInfo);
  await empty.getByRole("button", { name: "Ask Wright" }).click();
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe("#/chat");
});

test("the loading state: four skeleton rows until the usage answers, then the screen", async ({}, testInfo) => {
  const fx = budgetFixture();
  fx.holdUsage();
  const page = await open(fx);
  const loading = byId(page, IDS.loading);
  await expect(loading).toBeVisible();
  await expect(loading).toHaveAttribute("aria-busy", "true");
  await expect(loading.locator(".budget-skel")).toHaveCount(4);
  await screenshots(page, "loading", testInfo);
  fx.releaseUsage();
  await expect(byId(page, IDS.dayTable)).toBeVisible();
  await expect(loading).toHaveCount(0);
});

test("the error state: a card that says why, apart from the kernel band; Try again recovers", async ({}, testInfo) => {
  const fx = budgetFixture();
  fx.failUsage(true);
  const page = await open(fx);
  const card = byId(page, IDS.error);
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("role", "alert");
  await expect(card.getByRole("heading", { level: 2 })).toHaveText("Couldn't load usage");
  await expect(byId(page, IDS.errorDetail)).toHaveText("Something failed inside the kernel. Nothing on this screen was changed.");
  await expect(page.getByTestId("kernel-unreachable-band")).toHaveCount(0);
  await expect(page.getByTestId("kernel-reconnecting-band")).toHaveCount(0);
  await screenshots(page, "error", testInfo);
  fx.failUsage(false);
  await byId(page, IDS.retry).click();
  await expect(byId(page, IDS.dayTable)).toBeVisible();
  await expect(card).toHaveCount(0);
});

// ---- The audit log: AC2, AC3, AC5 ----------------------------------------------------------------------------------

/** The text of every audit row's Detail, in order. */
const details = (page: Page): Promise<string[]> => texts(page, IDS.auditDetail);

test("AC2: the count line is in the title bar beside the title, the screen draws none under it, and the audit view's subtitle reads 'Audit log'", async () => {
  const { page } = await openPopulated();
  const subtitle = page.getByTestId("titlebar-subtitle");
  await expect(subtitle).toHaveText("122,124 tokens today");
  // Beside the title: the same title bar, the title first, on one line.
  const title = await page.locator("h1").boundingBox();
  const line = await subtitle.boundingBox();
  expect(title).not.toBeNull();
  expect(line).not.toBeNull();
  if (title !== null && line !== null) {
    expect(line.x, "the subtitle follows the title").toBeGreaterThanOrEqual(title.x + title.width - 1);
    expect(Math.abs(line.y + line.height / 2 - (title.y + title.height / 2)), "on the title's line").toBeLessThan(title.height);
  }
  // The screen's own tree holds no count line, and its toolbar keeps only the Audit log button.
  await expect(byId(page, IDS.screen).getByTestId(IDS.summary)).toHaveCount(0);
  await expect(byId(page, IDS.screen).locator(".budget-tbar").getByRole("button")).toHaveText(["Audit log"]);

  await openLog(page);
  await expect(subtitle).toHaveText("Audit log");
  await expect(byId(page, IDS.screen).getByTestId(IDS.summary)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(subtitle).toHaveText("122,124 tokens today");
});

test("AC3: every audit row's Detail is a sentence and its Actor is a name, never JSON or a dash", async () => {
  const { page } = await openPopulated();
  await openLog(page);
  // Page 1, newest first: one sentence per event kind the fixture holds, in the kernel's own payload shapes.
  await expect(byId(page, IDS.auditRow)).toHaveCount(8);
  const first = await details(page);
  expect(first).toEqual([
    "memory/mason/lessons.md was updated.",
    "Draft review recorded for studio-sandbox #3. Recorded, not sent.",
    "Dry run of playbook Weekly changelog draft v1 started.",
    "Trigger 4 fired for Review PRs on studio-sandbox · 1 item found.",
    expect.stringMatching(/^Wake-up #5 is due (today )?\d{2}:\d{2}: PR #3 review may be ready\.$/) as unknown as string,
    "Session 39 went from running to failed (auth).",
    "Task 12 was created: Pick repos for Mason to review · state waiting.",
    "Session 37 went from running to completed (result success).",
  ]);
  // The actor is the route's: the session's agent by its roster name, "you" for an owner action, "kernel" otherwise.
  const firstActors = await texts(page, IDS.auditActor);
  expect(firstActors).toEqual(["Mason", "Mason", "Ada", "kernel", "Mason", "Ada", "Wright", "Mason"]);

  // Page 2 holds the owner's kill switch: its actor reads "you".
  await byId(page, IDS.older).click();
  await expect.poll(() => auditIds(page)).toEqual(["392", "391", "390", "389", "388", "387", "386", "385"]);
  const engaged = byId(page, IDS.auditRow).and(page.locator('[data-kind="kill_switch_engaged"]'));
  await expect(engaged.getByTestId(IDS.auditActor)).toHaveText("you");
  await expect(engaged.getByTestId(IDS.auditDetail)).toHaveText("The kill switch was engaged. No trigger fires while it is on.");
  const seen: string[] = [...first, ...(await details(page))];
  const actors: string[] = [...firstActors, ...(await texts(page, IDS.auditActor))];
  await byId(page, IDS.older).click();
  await expect.poll(() => auditIds(page)).toEqual(["384", "383", "382", "381"]);
  seen.push(...(await details(page)));
  actors.push(...(await texts(page, IDS.auditActor)));

  // Every row on every page: no JSON object, no dash for an actor, no raw `undefined`.
  expect(seen).toHaveLength(20);
  for (const detail of seen) {
    expect(detail, "a sentence, not JSON").not.toMatch(/[{}]/);
    expect(detail).not.toContain("undefined");
    expect(detail.endsWith("."), detail).toBe(true);
  }
  expect(actors).toHaveLength(20);
  expect(actors).not.toContain("—");
  expect(new Set(actors)).toEqual(new Set(["Mason", "Ada", "Wright", "kernel", "you"]));
});

test("AC4: the audit log pages Older and Newer by cursor without overlap, to the last page", async ({}, testInfo) => {
  const { fx, page } = await openPopulated();
  await openLog(page);
  expect(await auditIds(page)).toEqual(["400", "399", "398", "397", "396", "395", "394", "393"]);
  await expect(byId(page, IDS.filtered)).toHaveCount(0);
  await expect(byId(page, IDS.newer)).toBeDisabled();
  await screenshots(page, "audit", testInfo);

  await byId(page, IDS.older).click();
  await expect.poll(() => auditIds(page)).toEqual(["392", "391", "390", "389", "388", "387", "386", "385"]);
  await byId(page, IDS.older).click();
  await expect.poll(() => auditIds(page)).toEqual(["384", "383", "382", "381"]);
  await expect(byId(page, IDS.older)).toBeDisabled();
  // After the last Older, focus did not fall to the page.
  await expect(byId(page, IDS.newer)).toBeFocused();

  await byId(page, IDS.newer).click();
  await expect.poll(() => auditIds(page)).toEqual(["392", "391", "390", "389", "388", "387", "386", "385"]);
  await byId(page, IDS.newer).click();
  await expect.poll(() => auditIds(page)).toEqual(["400", "399", "398", "397", "396", "395", "394", "393"]);
  await expect(byId(page, IDS.newer)).toBeDisabled();
  // Page 1 (the overview's three, then the log's page), then Older with each cursor, then Newer re-reading the cursors it came by.
  const log = fx.auditReads.filter((q) => q.limit === "8");
  expect(log.map((q) => q.before)).toEqual([undefined, "393", "385", "393", undefined]);
  expect(log.every((q) => q.since !== undefined)).toBe(true);
});

test("AC5: the audit log shows the 'N of M events' count and pages Older and Newer", async () => {
  const { page } = await openPopulated();
  await openLog(page);
  await expect(byId(page, IDS.auditCount)).toHaveText("20 of 20 events");
  await expect(byId(page, IDS.footer)).toHaveText("Showing 1–8 of 20 · page 1 of 3 · newest first");
  await byId(page, IDS.older).click();
  await expect(byId(page, IDS.footer)).toHaveText("Showing 9–16 of 20 · page 2 of 3 · newest first");
  await byId(page, IDS.older).click();
  await expect(byId(page, IDS.footer)).toHaveText("Showing 17–20 of 20 · page 3 of 3 · newest first");
  await expect(byId(page, IDS.older)).toBeDisabled();
  await expect(byId(page, IDS.auditCount)).toHaveText("20 of 20 events");
  await byId(page, IDS.newer).click();
  await expect(byId(page, IDS.footer)).toHaveText("Showing 9–16 of 20 · page 2 of 3 · newest first");
  await byId(page, IDS.newer).click();
  await expect(byId(page, IDS.footer)).toHaveText("Showing 1–8 of 20 · page 1 of 3 · newest first");
  await expect(byId(page, IDS.newer)).toBeDisabled();
  await expect(byId(page, IDS.auditCount)).toHaveText("20 of 20 events");
});

test("AC4: choosing Agent and Playbook shows only Mason's review events with the 'filtered' badge and the narrowed count; a filter that matches nothing says so and Clear filters restores the log", async ({}, testInfo) => {
  const { fx, page } = await openPopulated();
  await openLog(page);
  await page.getByLabel("Agent").selectOption({ label: "Mason" });
  await expect(byId(page, IDS.filtered)).toHaveText("filtered");
  await page.getByLabel("Playbook").selectOption({ label: "Review PRs on studio-sandbox" });
  await expect.poll(() => fx.auditReads.at(-1)).toMatchObject({ agent: "mason", playbook: "review-prs", limit: "8" });
  await expect.poll(() => auditIds(page)).toEqual(["400", "399", "397", "393", "391", "385", "382", "381"]);
  expect(await texts(page, IDS.auditActor)).toEqual(["Mason", "Mason", "kernel", "Mason", "Mason", "you", "Wright", "Wright"]);
  for (const row of await byId(page, IDS.auditRow).all()) await expect(row).toContainText("playbook review-prs");
  // `matching` follows the filters and `total` does not; eight match, so there is one page.
  await expect(byId(page, IDS.auditCount)).toHaveText("8 of 20 events");
  await expect(byId(page, IDS.footer)).toHaveText("Showing 1–8 of 8 · page 1 of 1 · newest first");
  await expect(byId(page, IDS.older), "the count says this is the last page, though it is full").toBeDisabled();
  await expect(byId(page, IDS.clear)).toBeEnabled();
  await screenshots(page, "audit-filtered", testInfo);

  // Kind narrows further to nothing, and says so; the total stays.
  await page.getByLabel("Kind").selectOption("admission_refused");
  await expect(byId(page, IDS.auditEmpty)).toContainText("No events match.");
  await expect(byId(page, IDS.auditCount)).toHaveText("0 of 20 events");
  await byId(page, IDS.auditEmpty).getByRole("button", { name: "Clear filters" }).click();
  await expect(byId(page, IDS.filtered)).toHaveCount(0);
  await expect.poll(() => auditIds(page)).toHaveLength(8);
  await expect(byId(page, IDS.auditCount)).toHaveText("20 of 20 events");
  await expect(page.getByLabel("Agent")).toHaveValue("");
});

test("AC5: a filter narrows the count and the pages while the total stays", async () => {
  const { page } = await openPopulated();
  await openLog(page);
  // Agent alone matches more than a page: ten of the twenty, over two pages.
  await page.getByLabel("Agent").selectOption({ label: "Mason" });
  await expect(byId(page, IDS.auditCount)).toHaveText("10 of 20 events");
  await expect(byId(page, IDS.footer)).toHaveText("Showing 1–8 of 10 · page 1 of 2 · newest first");
  await byId(page, IDS.older).click();
  await expect(byId(page, IDS.footer)).toHaveText("Showing 9–10 of 10 · page 2 of 2 · newest first");
  await expect(byId(page, IDS.auditCount)).toHaveText("10 of 20 events");
  await expect(byId(page, IDS.older)).toBeDisabled();
  await byId(page, IDS.newer).click();
  await expect(byId(page, IDS.footer)).toHaveText("Showing 1–8 of 10 · page 1 of 2 · newest first");
  await byId(page, IDS.clear).click();
  await expect(byId(page, IDS.auditCount)).toHaveText("20 of 20 events");
  await expect(byId(page, IDS.footer)).toHaveText("Showing 1–8 of 20 · page 1 of 3 · newest first");
});

// ---- AC1: the kernel unreachable ----------------------------------------------------------------------------------------

test("AC1: when the kernel goes away the shared band shows over the screen's last data, marked last known, with the controls off; when it is back the screen refreshes on its own", async ({}, testInfo) => {
  test.setTimeout(90_000);
  const { fx, page } = await openPopulated();
  const days = await texts(page, IDS.dayRow);
  const agents = await texts(page, IDS.agentLimit);
  expect(days).toHaveLength(7);
  const band = page.locator('[data-testid="kernel-unreachable-band"], [data-testid="kernel-reconnecting-band"]');
  await expect(band).toHaveCount(0);
  const readsBefore = fx.usageReads.length;

  // The listener stops under the open window; the window and the fixture stay.
  await fixture?.stop();
  await expect(band.first()).toBeVisible({ timeout: 20_000 });
  // One band, the shell's: the screen draws none of its own.
  await expect(band).toHaveCount(1);
  await expect(byId(page, IDS.kernelBand)).toHaveCount(0);
  await expect(byId(page, IDS.screen).getByRole("alert")).toHaveCount(0);
  await expect(page.getByTestId("titlebar-subtitle")).toContainText("last known");
  await expect(byId(page, IDS.cap)).toContainText("last known");
  expect(await texts(page, IDS.dayRow), "the days are the last read").toEqual(days);
  expect(await texts(page, IDS.agentLimit), "the limits are the last read").toEqual(agents);
  // Data, not "Status unknown", and no raw request text (method, path, reason).
  await expect(byId(page, IDS.unknown)).toHaveCount(0);
  await expect(byId(page, IDS.empty)).toHaveCount(0);
  await expect(byId(page, IDS.error)).toHaveCount(0);
  await expect(byId(page, IDS.errorDetail)).toHaveCount(0);
  await expect(byId(page, IDS.screen)).not.toContainText("Status unknown");
  await expect(byId(page, IDS.screen)).not.toContainText("GET /");
  await expect(byId(page, IDS.screen)).not.toContainText("/budget/usage");
  // Every control that needs the kernel is off, with the reason as its title.
  for (const id of [IDS.auditButton, IDS.openLog]) {
    await expect(byId(page, id)).toBeDisabled();
    await expect(byId(page, id)).toHaveAttribute("title", "Needs the kernel");
  }
  await screenshots(page, "unreachable", testInfo);

  // While it is down the kernel records more work (a session of Mason's ends); the listener is then back on its port.
  // The band goes and the screen reads again without a click, so the new total appears by itself.
  const before = fx.todayTokens();
  fx.liveUpdate();
  await fixture?.restart();
  await expect(band).toHaveCount(0, { timeout: 30_000 });
  await expect(byId(page, IDS.auditButton)).toBeEnabled({ timeout: 30_000 });
  await expect(byId(page, IDS.openLog)).toBeEnabled();
  await expect(page.getByTestId("titlebar-subtitle")).toHaveText(`${tokens(fx.todayTokens())} tokens today`, { timeout: 30_000 });
  expect(fx.todayTokens()).toBe(before + 4_456);
  await expect(byId(page, IDS.cap)).not.toContainText("last known");
  expect(fx.usageReads.length, "the screen read the usage again by itself").toBeGreaterThan(readsBefore);
});

test("AC1: the audit log opened when the kernel goes away keeps its rows under the band with the filters and the paging off", async () => {
  test.setTimeout(90_000);
  const { page } = await openPopulated();
  await openLog(page);
  await expect(byId(page, IDS.auditCount)).toHaveText("20 of 20 events");
  const rows = await auditIds(page);
  await fixture?.stop();
  await expect(page.getByTestId("kernel-unreachable-band").or(page.getByTestId("kernel-reconnecting-band")).first()).toBeVisible({ timeout: 20_000 });
  expect(await auditIds(page), "the rows are the last read").toEqual(rows);
  await expect(byId(page, IDS.auditCount)).toHaveText("20 of 20 events");
  await expect(byId(page, IDS.footer)).toContainText("last known");
  for (const id of [IDS.filterKind, IDS.filterAgent, IDS.filterPlaybook, IDS.filterRange, IDS.older, IDS.newer, IDS.clear]) await expect(byId(page, id), id).toBeDisabled();
  await expect(byId(page, IDS.screen)).not.toContainText("Status unknown");
  await expect(page.getByTestId("titlebar-subtitle")).toHaveText("Audit log");
  await fixture?.restart();
  await expect(page.getByTestId("kernel-unreachable-band").or(page.getByTestId("kernel-reconnecting-band"))).toHaveCount(0, { timeout: 30_000 });
  await expect(byId(page, IDS.older)).toBeEnabled({ timeout: 30_000 });
  await expect(byId(page, IDS.filterAgent)).toBeEnabled();
});

// ---- AC6, AC7: the cap card -------------------------------------------------------------------------------------------

test("AC6: a cap window whose reset has passed reads stale with its last-read time, never 'resets' a past time, and the note still says nothing is parked", async ({}, testInfo) => {
  const { page } = await openPopulated({ staleCap: true });
  await expect(byId(page, IDS.capWindow)).toHaveCount(2);
  const five = page.locator('[data-testid="budget-cap-window"][data-window="five_hour"]');
  const seven = page.locator('[data-testid="budget-cap-window"][data-window="seven_day"]');
  // The live window is as before.
  await expect(five).not.toHaveAttribute("data-stale", "true");
  await expect(five.getByTestId(IDS.capStale)).toHaveCount(0);
  await expect(five.getByTestId(IDS.capText)).toHaveText(/^41% used · 59% left · resets (today 17:00|[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} 17:00)(, in (\d+d( \d+h)?|\d+h \d{2}m|\d+m))?( · hour [1-5] of 5)?$/);
  // The ended window keeps its last-read word in a neutral tone with an "ended" mark, and says when it was read.
  await expect(seven).toHaveAttribute("data-stale", "true");
  await expect(seven.getByTestId(IDS.capStatus)).toHaveText("warning");
  await expect(seven.getByTestId(IDS.capStale)).toHaveText("ended");
  const text = (await seven.getByTestId(IDS.capText).textContent()) ?? "";
  expect(text).toMatch(/^last read [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} \d{2}:\d{2} · window ended [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} 00:30$/);
  expect(text, "a past reset is never shown as current").not.toContain("resets");
  expect(text).not.toContain("% used");
  await expect(seven.getByRole("img")).toHaveCount(0);
  // Nothing is parked: only an unexpired rejected window parks work.
  await expect(byId(page, IDS.cap)).toContainText("No window is rejected, so nothing is parked on the cap.");
  await screenshots(page, "populated-stale", testInfo);
});

test("AC7: the cap card labels the subscription by the status label when there is one, else 'Subscription token', never the provider id", async () => {
  // No label on GET /status: the provider's display name.
  const bare = await openPopulated({ statusAccount: "" });
  await expect(byId(bare.page, IDS.cap)).toContainText("Subscription token");
  await expect(byId(bare.page, IDS.cap)).not.toContainText("subscription-token");
  await shutdown();

  // The label equal to the provider id is no label either.
  const same = await openPopulated({ statusAccount: "subscription-token" });
  await expect(byId(same.page, IDS.cap)).toContainText("Subscription token");
  await expect(byId(same.page, IDS.cap)).not.toContainText("subscription-token");
  await shutdown();

  // A provider with an account label reads that label.
  const named = await openPopulated({ statusAccount: "Studio sandbox plan" });
  await expect(byId(named.page, IDS.cap)).toContainText("Studio sandbox plan");
  await expect(byId(named.page, IDS.cap)).not.toContainText("subscription-token");
});

// ---- D143: the account in use, its windows in words, the old account folded, the Dock's section anchors ----------------

test("D143: Usage limits shows the account in use with plain window names and pace; the old account folds into one closed line; the Dock's Weekly limit opens the section", async ({}, testInfo) => {
  const { page } = await openPopulated({ inUseCap: true, statusAccount: "" });
  const accounts = byId(page, IDS.capAccount);
  await expect(accounts).toHaveCount(2);
  const live = accounts.first();
  await expect(live).toHaveAttribute("data-provider", "cli-login");
  await expect(live).toContainText("This Mac's Claude login");
  await expect(live.locator('[data-window="seven_day"]').getByTestId(IDS.capText)).toHaveText(/^54% used · 46% left · resets [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} 22:30(, in (\d+d( \d+h)?|\d+h \d{2}m|\d+m))? · day [1-7] of 7$/);
  await expect(live.locator('[data-window="seven_day_overage_included"]')).toContainText("This week, extra usage included");
  await expect(byId(page, IDS.cap)).not.toContainText("seven_day");
  await expect(byId(page, IDS.cap)).not.toContainText("usage not reported");
  const older = byId(page, IDS.capOlder);
  await expect(older.locator("summary")).toHaveText("Older readings (2) · Subscription token, not in use");
  await expect(older).not.toHaveAttribute("open", "");
  await expect(older.getByTestId(IDS.capWindow).first()).toBeHidden();

  // The Dock's weekly tip is the account in use, and its icon opens the section with its heading focused.
  const weekly = page.getByRole("button", { name: "Weekly limit" });
  await expect(weekly).toHaveAttribute("data-tip", /^Weekly limit · 54% · resets (today|[A-Z][a-z]{2})$/);
  await expect(page.getByRole("button", { name: "Spend at API rates" })).toHaveAttribute("data-tip", /^Spend · ≈\$[\d,.]+ today at API rates · ≈\$[\d,.]+ this month at API rates$/);
  await weekly.click();
  await expect(page.locator("#budget-cap-h")).toBeFocused();
  expect(await page.evaluate(() => window.location.hash)).toBe("#/budget/limits");
  await screenshots(page, "limits", testInfo);
});

test("D161: the Dock's Unusual use badge counts the open alert and opens the section, whose row carries its evidence and links to the session", async ({}, testInfo) => {
  const { page } = await openPopulated({ unusual: true });
  const dock = page.getByRole("button", { name: "Unusual use, 1 open" });
  await expect(dock).toHaveAttribute("data-tip", 'Unusual use · "state L7 stalled" woke the coordinator 9 times with nothing changing');
  await expect(dock.locator(".dock-badge")).toHaveAttribute("data-tone", "attention");
  await dock.click();
  await expect(page.locator("#budget-unusual-h")).toBeFocused();
  const row = byId(page, "budget-unusual-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('key "state L7 stalled"');
  await expect(row).toContainText("3.96M tokens · ≈$7.20 at API rates");
  // D164: the section's checks are setting rows the owner edits in place, with the wake limit under Repeating wake.
  await expect(byId(page, "budget-check-repeat_wake")).toBeVisible();
  await expect(byId(page, "budget-wake-stop")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 2200 });
  for (const theme of THEMES) {
    await setTheme(page, theme);
    await settle(page);
    await page.locator("#budget-unusual").screenshot({ path: testInfo.outputPath(`budget-unusual-${theme}.png`), animations: "disabled" });
  }
  await row.getByRole("button", { name: "Open session" }).click();
  expect(await page.evaluate(() => window.location.hash)).toBe("#/sessions/920");
});

test("D327: nothing learned yet draws no token limit section; a suggestion is one card, reached from the Dock; a failed read says why and leaves the rest", async () => {
  const none = await openPopulated();
  await settle(none.page);
  await expect(byId(none.page, "limit-messages")).toHaveCount(0);
  await shutdown();

  const { page } = await openPopulated({ suggestion: true });
  const section = byId(page, "limit-messages");
  await expect(section).toContainText("150,000 is too low for Mason");
  await expect(section).toContainText("Studio looked at 7 days. It usually used about 155,000 a day. The most was 170,000.");
  for (const name of ["Set to 200,000", "Keep 150,000", "Ask Wright"]) await expect(section.getByRole("button", { name })).toBeEnabled();
  await page.evaluate(() => {
    window.location.hash = "#/chat";
  });
  await expect(byId(page, IDS.screen)).toHaveCount(0);
  await page.locator('[data-testid="dock"] button[aria-label*="oken limit"]').click();
  await expect(page.locator("#budget-messages-h")).toBeFocused();
  await shutdown();

  const fx = budgetFixture();
  fx.failLimits(true);
  const failed = await open(fx);
  await expect(byId(failed, "limit-messages").getByRole("alert")).toContainText("Couldn't read the token limits:");
  await expect(byId(failed, IDS.dayTable)).toBeVisible();
});

// ---- The keyboard ------------------------------------------------------------------------------------------------------

test("keyboard: the audit log is walked by Tab, Enter, Space, type-ahead, J, K and Escape, and focus returns to the control that opened it", async () => {
  const { page } = await openPopulated();

  // J and K move between a table's rows.
  const agents = byId(page, IDS.agentRow);
  await agents.first().focus();
  await page.keyboard.press("j");
  await expect(agents.nth(1)).toBeFocused();
  await page.keyboard.press("j");
  await expect(agents.nth(2)).toBeFocused();
  await page.keyboard.press("k");
  await expect(agents.nth(1)).toBeFocused();

  // Open the log from the toolbar button with Enter: focus goes to the crumb, "Budget & audit / Audit log" (item 21).
  await byId(page, IDS.auditButton).focus();
  await page.keyboard.press("Enter");
  await expect(byId(page, IDS.table)).toBeVisible();
  await expect(byId(page, IDS.back)).toBeFocused();
  const crumb = byId(page, IDS.audit).locator(".budget-crumb");
  await expect(crumb).toHaveText("Budget & audit/Audit log");
  expect(await crumb.innerText(), "the crumb no longer draws the word Back").not.toContain("Back");
  await expect(crumb.getByRole("button")).toHaveCount(1);
  await expect(byId(page, IDS.back)).toHaveAccessibleName("Budget & audit");
  await expect(byId(page, IDS.back)).toHaveText("Budget & audit");

  // Tab reaches every filter, a row of the table and Older, in that order (Clear filters and Newer are disabled).
  const reached: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press("Tab");
    reached.push(await page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? ""));
  }
  expect(reached).toEqual([IDS.filterKind, IDS.filterAgent, IDS.filterPlaybook, IDS.filterRange, IDS.auditRow, IDS.older]);

  // Change the Agent filter by typing the agent's name on the focused select (type-ahead; macOS opens the list on the arrow keys), then clear it with Enter.
  await byId(page, IDS.filterAgent).focus();
  await page.keyboard.type("Mason");
  await expect(page.getByLabel("Agent")).toHaveValue("mason");
  await expect(byId(page, IDS.filtered)).toBeVisible();
  await byId(page, IDS.clear).focus();
  await page.keyboard.press("Enter");
  await expect(byId(page, IDS.filtered)).toHaveCount(0);
  await expect(byId(page, IDS.filterKind)).toBeFocused();

  // Older with Enter, Newer with Enter. Wait for the unfiltered first page itself, not for 8 rows: until it lands the
  // filtered page stays on screen and Older is disabled (`moving`), so a focus and Enter then would do nothing.
  await expect.poll(() => auditIds(page)).toHaveLength(8);
  await expect(byId(page, IDS.footer)).toContainText("of 20");
  await expect(byId(page, IDS.older)).toBeEnabled();
  await byId(page, IDS.older).focus();
  await expect(byId(page, IDS.older)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(byId(page, IDS.footer)).toContainText("page 2");
  await byId(page, IDS.newer).focus();
  await page.keyboard.press("Space");
  await expect(byId(page, IDS.footer)).toContainText("page 1");

  // J and K between the audit rows; Escape returns to the overview with focus on the button that opened the log.
  const rows = byId(page, IDS.auditRow);
  await rows.first().focus();
  await page.keyboard.press("j");
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(byId(page, IDS.dayTable)).toBeVisible();
  await expect(byId(page, IDS.audit)).toHaveCount(0);
  await expect(byId(page, IDS.auditButton)).toBeFocused();

  // Activating the crumb returns to the overview with focus on the Audit log button that opened the log.
  await page.keyboard.press("Enter");
  await expect(byId(page, IDS.table)).toBeVisible();
  await expect(byId(page, IDS.back)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(byId(page, IDS.dayTable)).toBeVisible();
  await expect(byId(page, IDS.audit)).toHaveCount(0);
  await expect(byId(page, IDS.auditButton)).toBeFocused();

  // 'Open the full log' opens it too, and the crumb returns focus to it.
  await byId(page, IDS.openLog).focus();
  await page.keyboard.press("Enter");
  await expect(byId(page, IDS.table)).toBeVisible();
  await byId(page, IDS.back).focus();
  await page.keyboard.press("Enter");
  await expect(byId(page, IDS.openLog)).toBeFocused();
});

// ---- Live updates -----------------------------------------------------------------------------------------------------

test("live: a budget_limit_reached event updates the totals, the agent row and the latest events with no reload, no loading state, and no row already shown moving", async () => {
  // Ada has used her whole limit, so the band is already up: what is measured is the rows, not the band's own arrival.
  const { fx, page } = await openPopulated({ state: "waiting" });
  await settle(page);
  // A marker (a reload would drop it) and a watcher for the skeleton (a flash would set it).
  await page.evaluate(
    ({ loading, auditLoading }) => {
      const w = window as unknown as { __marker?: string; __loadingSeen?: boolean };
      w.__marker = "same-window";
      w.__loadingSeen = false;
      new MutationObserver(() => {
        if (document.querySelector(`[data-testid="${loading}"], [data-testid="${auditLoading}"]`) !== null) w.__loadingSeen = true;
      }).observe(document.body, { childList: true, subtree: true });
    },
    { loading: IDS.loading, auditLoading: IDS.auditLoading },
  );
  const shown = async () => ({
    days: await boxes(page, IDS.dayRow),
    agents: await boxes(page, IDS.agentRow),
    playbooks: await boxes(page, IDS.playbookRow),
    latest: await boxes(page, IDS.latestCard),
    windows: await boxes(page, IDS.capWindow),
    band: await byId(page, IDS.band).boundingBox(),
  });
  const before = await shown();
  expect(before.days, "seven day rows have a box").toHaveLength(7);
  expect(before.latest, "three latest events have a box").toHaveLength(3);
  expect(Object.values(before).flat().every((b) => b !== null)).toBe(true);
  const firstCard = await byId(page, IDS.latestCard).first().getAttribute("data-id");
  expect(firstCard).toBe("400");
  const readsBefore = fx.usageReads.length;
  const todayBefore = fx.todayTokens();

  fx.liveUpdate();
  await expect(byId(page, IDS.summary)).toHaveText(`${tokens(fx.todayTokens())} tokens today`, { timeout: 10_000 });
  expect(fx.todayTokens()).toBe(todayBefore + 4_456);
  await expect(byId(page, IDS.latestCard).first()).toHaveAttribute("data-id", "402", { timeout: 10_000 });
  await expect(agentRow(page, "mason").getByTestId(IDS.agentLimit)).toHaveText("52,300 of 150,000");
  await settle(page);

  expect(fx.usageReads.length, "the events made the screen read GET /budget/usage again").toBeGreaterThan(readsBefore);
  const after = await shown();
  expect(after.days, "the day rows did not move or resize").toEqual(before.days);
  expect(after.agents, "the agent rows did not move or resize").toEqual(before.agents);
  expect(after.playbooks, "the playbook rows did not move or resize").toEqual(before.playbooks);
  expect(after.latest, "the latest events did not move or resize (the new ones took the same cards)").toEqual(before.latest);
  expect(after.windows, "the cap windows did not move").toEqual(before.windows);
  expect(after.band, "the band did not move").toEqual(before.band);
  const seen = await page.evaluate(() => ({ marker: (window as unknown as { __marker?: string }).__marker, loading: (window as unknown as { __loadingSeen?: boolean }).__loadingSeen }));
  expect(seen.marker, "the window was not reloaded").toBe("same-window");
  expect(seen.loading, "the screen never flashed a loading state").toBe(false);
});

// ---- Names, and tokens only -----------------------------------------------------------------------------------------------

test("names: every select, button, meter, badge, table and group has an accessible name", async () => {
  const { page } = await openPopulated({ state: "waiting" });
  const root = byId(page, IDS.screen);

  for (const name of ["Tokens counted per day", "Tokens today by agent", "Tokens today by playbook"]) await expect(root.getByRole("table", { name }), name).toBeVisible();
  await expect(root.getByRole("columnheader")).toHaveText(["Day", "Counted tokens", "Cache reads (not counted)", "Agent", "Tokens against its daily limit", "Sessions at once", "Playbook", "Tokens against its daily limit"]);
  await expect(root.getByRole("complementary", { name: "Cap and estimate" })).toBeVisible();
  for (const name of ["Audit log", "Open the full log", "Open Team"]) await expect(root.getByRole("button", { name }), name).toBeVisible();
  for (const button of await root.getByRole("button").all()) await expect(button).toHaveAccessibleName(/\S/);
  for (const badge of await root.locator(".badge").all()) await expect(badge).toHaveText(/\S/);
  // The meters and avatars are `role="img"` elements with a label of their own.
  const meters = await root.locator('[role="img"]').all();
  expect(meters.length, "every meter and avatar is an image with a name").toBeGreaterThan(10);
  for (const meter of meters) await expect(meter).toHaveAccessibleName(/\S/);
  await expect(root.getByRole("img", { name: /percent of the busiest day$/ })).toHaveCount(7);
  // The week's reset is days away, so its pace clause is always there. The 5-hour window's is only while its window has
  // begun: the fixture resets it at 17:00 today (tomorrow from 16:30), so before 12:00 and from 16:30 local time no time
  // is drawn and the clause is left out.
  await expect(root.getByRole("img", { name: /^This week: \d+ percent used, \d+ percent of the window gone, (within|ahead of) an even pace$/ })).toHaveCount(1);
  await expect(root.getByRole("img", { name: /^5-hour session: \d+ percent used(, \d+ percent of the window gone, (within|ahead of) an even pace)?$/ })).toHaveCount(1);
  await expect(root.locator('[data-window="seven_day"]').getByTestId(IDS.capPace)).toHaveText(/^\d+% of the week gone: use is (within|ahead of) an even pace\.$/);
  for (const time of await root.locator("time").all()) await expect(time).toHaveAttribute("datetime", /^\d{4}-\d\d-\d\dT/);

  await openLog(page);
  await expect(root.getByRole("group", { name: "Filter the audit log" })).toBeVisible();
  for (const label of ["Kind", "Agent", "Playbook", "Time range"]) await expect(root.getByRole("combobox", { name: label }), label).toBeVisible();
  await expect(root.getByRole("table", { name: "Audit log, newest first" })).toBeVisible();
  await expect(root.getByRole("columnheader")).toHaveText(["Id", "When", "Kind", "Actor", "Detail"]);
  for (const name of ["Budget & audit", "Clear filters", "Newer", "Older"]) await expect(root.getByRole("button", { name }), name).toBeVisible();
  await expect(root.getByRole("heading", { level: 2, name: "Audit log" })).toBeVisible();
  expect(await page.locator("h1").allTextContents(), "the shell's heading is the only h1").toEqual(["Budget & audit"]);
});

test("tokens: the screen's stylesheet takes every colour from the design tokens", () => {
  const css = readFileSync(fileURLToPath(new URL("../src/screens/budget/budget.css", import.meta.url)), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], "no hex colour").toEqual([]);
  expect(css.match(/\b(?:rgb|rgba|hsl|hsla|oklch|oklab|color-mix)\(/g) ?? [], "no colour function").toEqual([]);
  const named = css.match(/(?:color|background(?:-color)?|border(?:-[a-z]+)?|outline|fill|stroke)\s*:\s*(?:white|black|red|green|blue|gray|grey|yellow|orange|purple|transparent)\b/gi) ?? [];
  // `transparent` on a border is not a colour choice; any other named colour is.
  expect(named.filter((m) => !/transparent/i.test(m)), "no named colour").toEqual([]);
});

// ---- AC9: the evidence ------------------------------------------------------------------------------------------------------------

test("AC9: without BUDGET_EVIDENCE the screenshots went to the output dir and nothing under the tracked evidence dir changed during the run", async () => {
  test.skip(process.env.BUDGET_EVIDENCE === "1", "an evidence run writes the tracked dir on purpose");
  let files: string[] = [];
  try {
    files = readdirSync(EVIDENCE_DIR);
  } catch {
    // No committed evidence dir at all: nothing could have been written to it.
  }
  const touched = files.filter((name) => statSync(join(EVIDENCE_DIR, name)).mtimeMs > RUN_START);
  expect(touched, "no file under docs/evidence/phase-7-polish/budget/ is newer than this run's start").toEqual([]);
});

test("AC9: the evidence README names a light and a dark screenshot of every state, and every one exists", () => {
  const readme = readFileSync(README, "utf8");
  const files = new Set(readdirSync(EVIDENCE_DIR));
  for (const state of STATES) {
    for (const theme of THEMES) {
      const file = `budget-${state}-${theme}.png`;
      expect(readme, `the README links ${file}`).toContain(`(${file})`);
      expect(files.has(file), `${file} is committed`).toBe(true);
    }
  }
  expect([...files].filter((f) => f.endsWith(".png")).length, "no screenshot the README does not know").toBe(STATES.length * THEMES.length);
  expect(readme).toContain("BUDGET_EVIDENCE=1");
  for (const mockup of ["budget-empty", "budget-loading", "budget-populated", "budget-waiting", "budget-error", "budget-unreachable", "budget-audit", "budget-audit-filtered"]) {
    expect(readme, `the README names the mockup view ${mockup}`).toContain(mockup);
  }
});
