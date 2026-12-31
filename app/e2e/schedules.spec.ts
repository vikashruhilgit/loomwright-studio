// The Schedules & triggers tab (phase 7 items 05 and 16, D326) in the built app against the fixture kernel
// (`./fixtures/schedules.ts`): the list and the upcoming timeline in the order the route sends (AC1), the History tab with
// every trigger's fires, one trigger's page and one fire's page, the switches and the confirm for a past `once` trigger, by
// keyboard (AC4, AC6), the kernel stopping and restarting under the screen (AC5, and item 16's AC1), a live update that
// moves nothing already shown (AC7), the accessible names (AC8), and a light and a dark screenshot of every state (AC9).
// The count line is the title bar's (item 16's AC2); the playbook-off note is on trigger 2
// (AC5). Run `npm run build` first.
//
// Screenshots: with `SCHEDULES_EVIDENCE=1` they are written to the committed
// evidence dir `docs/evidence/phase-7-polish/schedules/`; otherwise to
// Playwright's per-test output dir, so CI never dirties tracked files, and the
// last tests assert nothing under the tracked dir changed during the run and that
// the evidence README names every file. The spec asserts behaviour, never pixels:
// fonts differ between macOS and CI.
//
// The shell does not mount the ⌘K palette or bind ⌘8 yet (the same as phase 6,
// probed on 2026-10-30: neither key does anything), so the screen is opened by its
// hash and the keyboard walks use Tab, Enter, Space, J, K and Escape. The screen's
// two commands are pinned in `SchedulesScreen.test.tsx` (jsdom).
//
// The clock: the screen splits the timeline into "Upcoming · Today" and "Later" by the
// local day, and the fixture's times are offsets from its `now`, so with the real clock
// "in 5 hours" lands tomorrow after 19:00 and the split depends on when CI runs. Every
// fixture here is made at a pinned instant (`MORNING` unless a test says otherwise) and
// the window's clock is frozen at that same instant (`page.clock.setFixedTime`) before
// the screen opens; timers still run. AC1 runs at 10:00 and at 23:30 local time (UTC on
// CI), the late case being the one where everything after the poll is tomorrow.
import { mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page, TestInfo } from "@playwright/test";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { PAST_ONCE_ID, PLAYBOOK_OFF_ID, POLL_ID, ROTATE_ID, WRAPUP_ID, schedulesFixture } from "./fixtures/schedules";
import type { SchedulesFixture, SchedulesFixtureOptions } from "./fixtures/schedules";
import { SCHEDULES_TEST_IDS as IDS } from "../src/screens/schedules/model";

const EVIDENCE_DIR = fileURLToPath(new URL("../../docs/evidence/phase-7-polish/schedules/", import.meta.url));
const README = join(EVIDENCE_DIR, "README.md");
const THEMES = ["light", "dark"] as const;
/** The mockup's states (`schedules-<state>`) and the ones this screen adds to them (the confirm, and the skipped fires' chip at the default and the minimum window size), as the file names have them. */
const STATES = ["empty", "loading", "populated", "populated-skipped", "populated-skipped-min", "not-fired", "confirm", "error", "unreachable"] as const;

/** An instant on a fixed day at `hours:minutes` local time, the timezone the screen buckets by. */
const localTime = (hours: number, minutes: number): number => new Date(2026, 10, 27, hours, minutes).getTime();
/** The instant every test's fixture and window clock are pinned to unless the test says otherwise. */
const MORNING = localTime(10, 0);
/** Late evening: the fixture's entries after the poll (in 60, 180 and 300 minutes) fall on the next day. */
const LATE_EVENING = localTime(23, 30);

/** The spec's fixture: `schedulesFixture` pinned to `MORNING` unless `options.now` says otherwise. */
const makeFixture = (options: SchedulesFixtureOptions = {}): SchedulesFixture => schedulesFixture({ now: MORNING, ...options });

/** When this run began, for the guard that the tracked evidence dir is untouched without `SCHEDULES_EVIDENCE`. */
const RUN_START = Date.now();

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
const pageErrors: string[] = [];

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
  // Drained per test, so an error is reported against the test that caused it.
  expect(pageErrors.splice(0), "the window logged no uncaught page errors").toEqual([]);
});

const byId = (page: Page, id: string): Locator => page.getByTestId(id);

/** Launch the built app on a fixture kernel serving `fx`, and open Schedules by its hash. */
async function open(fx: SchedulesFixture): Promise<Page> {
  fixture = await startFixtureKernel(fx.options);
  fx.attach(fixture);
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  // The window's "now" is the fixture's, so the Today/Later split is the one the fixture's times imply.
  if (fx.now !== undefined) await page.clock.setFixedTime(fx.now);
  await page.evaluate(() => {
    window.location.hash = "#/automations/schedules";
  });
  await expect(byId(page, IDS.screen)).toBeVisible();
  return page;
}

/** `open` for a fixture made from `options`, once the populated screen (the list and what is coming up) is up. */
async function openPopulated(options: SchedulesFixtureOptions = {}): Promise<{ readonly fx: SchedulesFixture; readonly page: Page }> {
  const fx = makeFixture(options);
  const page = await open(fx);
  await expect(byId(page, IDS.timeline)).toBeVisible();
  await expect(byId(page, IDS.triggers)).toBeVisible();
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

/** `schedules-<state>-light.png` and `-dark.png` of the whole window; the dark tokens must really apply. */
async function screenshots(page: Page, state: (typeof STATES)[number], testInfo: TestInfo): Promise<void> {
  const evidence = process.env.SCHEDULES_EVIDENCE === "1";
  if (evidence) mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const grounds: string[] = [];
  for (const theme of THEMES) {
    await setTheme(page, theme);
    await settle(page);
    grounds.push(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ground").trim()));
    const file = `schedules-${state}-${theme}.png`;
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

/** Each element's bounding box with `id`, in document order. */
async function boxes(page: Page, id: string): Promise<(({ x: number; y: number; width: number; height: number }) | null)[]> {
  const all = await byId(page, id).all();
  return Promise.all(all.map((el) => el.boundingBox()));
}

const switchNamed = (page: Page, name: string): Locator => page.getByRole("switch", { name });

/**
 * The window's own size, from the main process (`BaseWindow.getSize()`, the outer size `main.ts` sets): on Linux the frame
 * and menu bar take about 27px of it, so the renderer's `innerHeight` is shorter than the window; on macOS they coincide.
 */
async function windowSize(): Promise<number[]> {
  return (await app?.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.getSize())) ?? [];
}

/** Resize the already-launched window (the same path as `settings.spec.ts`), wait until the window is that size and the page is that wide (the layout breakpoints read the width only). */
async function resizeWindow(page: Page, width: number, height: number): Promise<void> {
  await app?.evaluate(({ BaseWindow }, size) => BaseWindow.getAllWindows()[0]?.setSize(size.width, size.height), { width, height });
  await expect.poll(windowSize, { message: `the window is ${width}x${height}` }).toEqual([width, height]);
  await expect.poll(() => page.evaluate(() => window.innerWidth), { message: `the page is ${width}px wide` }).toBe(width);
  await settle(page);
}

/** The History tab, once all 46 of the fixture's fires are read. */
async function openHistory(page: Page): Promise<Locator> {
  return openHistoryOf(page, 46);
}
async function openHistoryOf(page: Page, fires: number): Promise<Locator> {
  await byId(page, "automations-tab-history").click();
  await expect(byId(page, IDS.table)).toBeVisible();
  const rows = byId(page, IDS.fire);
  await expect.poll(() => rows.evaluateAll((els) => els.reduce((sum, el) => sum + Number(el.getAttribute("data-count")), 0))).toBe(fires);
  return rows;
}

/** What is cut off in the shown table, and whether anything scrolls sideways. */
async function tableProblems(page: Page, tableId: string): Promise<string[]> {
  return page.evaluate((id) => {
    const problems: string[] = [];
    const table = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    if (table === null) return ["no table"];
    const heads = [...table.querySelectorAll("thead th")];
    for (const row of table.querySelectorAll("tbody tr")) {
      heads.forEach((th, i) => {
        const cell = row.children[i] as HTMLElement | undefined;
        if (cell === undefined) return void problems.push(`a row has no cell ${i}`);
        const [head, box] = [th.getBoundingClientRect(), cell.getBoundingClientRect()];
        if (Math.abs(head.left - box.left) > 0.5 || Math.abs(head.right - box.right) > 0.5) problems.push(`${th.textContent}: a cell is out of its column`);
        if (cell.scrollWidth > cell.clientWidth + 1) problems.push(`${th.textContent}: "${cell.textContent}" is wider than its cell`);
        for (const badge of cell.querySelectorAll<HTMLElement>(".badge")) if (badge.scrollWidth > badge.clientWidth + 1 || badge.scrollHeight > badge.clientHeight + 1) problems.push(`the chip "${badge.textContent}" is cut off`);
      });
    }
    if (document.documentElement.scrollWidth > window.innerWidth) problems.push("the window scrolls sideways");
    if (table.getBoundingClientRect().right > window.innerWidth) problems.push("the table is wider than the window");
    return problems;
  }, tableId);
}

/** The `Page`'s two themes, one after the other (reset to the app's own afterwards), each `settle`d. */
async function inEachTheme(page: Page, check: (theme: (typeof THEMES)[number]) => Promise<void>): Promise<void> {
  for (const theme of THEMES) {
    await setTheme(page, theme);
    await settle(page);
    await check(theme);
  }
  await setTheme(page, undefined);
}

// ---- AC1: the timeline ---------------------------------------------------------------------------------------

/** The AC1 cases: the Today/Later split and the `once` trigger's spec line the fixture's times imply at each pinned instant. */
const TIMELINE_CASES = [
  {
    label: "at 10:00",
    now: MORNING,
    today: ["Review PRs on studio-sandbox", "Wake-up #5 · task #7", "Rotate the sandbox token", "Friday wrap-up"],
    later: ["Weekly changelog draft"],
    once: "Once, today 13:00",
    screenshot: true,
  },
  {
    // The case that failed between 19:00 and 24:00 UTC: the wake-up (in 60 min), the once (180) and the cron (300) are tomorrow.
    label: "at 23:30",
    now: LATE_EVENING,
    today: ["Review PRs on studio-sandbox"],
    later: ["Wake-up #5 · task #7", "Rotate the sandbox token", "Friday wrap-up", "Weekly changelog draft"],
    once: "Once, 28 Nov 02:30",
    screenshot: false,
  },
] as const;

for (const c of TIMELINE_CASES) {
  test(`AC1: the upcoming timeline shows the once, cron and poll triggers and the pending wake-up in the order the route sends, and a disabled trigger is not on it (${c.label})`, async ({}, testInfo) => {
    const { page } = await openPopulated({ now: c.now });
    expect(await texts(page, IDS.entryName)).toEqual([
      "Review PRs on studio-sandbox",
      "Wake-up #5 · task #7",
      "Rotate the sandbox token",
      "Friday wrap-up",
      "Weekly changelog draft",
    ]);
    expect(await byId(page, IDS.entry).evaluateAll((els) => els.map((el) => el.getAttribute("data-kind")))).toEqual(["trigger", "wakeup", "trigger", "trigger", "trigger"]);
    // A time in another zone than the window's names it.
    await expect.poll(async () => (await texts(page, IDS.entrySpec)).map((t) => t.replace(" (UTC)", ""))).toEqual([
      "When something changes in studio-sandbox",
      "Reason: PR #3 review may be ready",
      c.once,
      "Every Friday at 18:00",
      "Every Friday at 09:00",
    ]);
    for (const off of ["Morning digest", "Archive the old sandbox"]) expect(await texts(page, IDS.entryName), `${off} is off`).not.toContain(off);

    await expect(byId(page, IDS.triggersHeading)).toHaveText("Triggers · 6");
    await expect(byId(page, IDS.summary)).toHaveText("5 upcoming · 4 triggers on");
    // The list is headed "Upcoming · Today"; what is due on the pinned day is under it, the rest under "Later" in the same region.
    await expect(byId(page, IDS.todayHeading)).toHaveText("Upcoming · Today");
    await expect(byId(page, IDS.timeline)).toHaveCount(1);
    await expect(page.getByRole("list", { name: "Upcoming · Today" }).getByTestId(IDS.entryName)).toHaveText([...c.today]);
    await expect(byId(page, IDS.laterHeading)).toHaveText("Later");
    await expect(page.getByRole("list", { name: "Later" }).getByTestId(IDS.entryName)).toHaveText([...c.later]);
    // The shell draws the one heading; the screen's own are h2 and below.
    expect(await page.locator("h1").allTextContents()).toEqual(["Automations"]);
    await expect(page.getByTestId("sidebar").getByRole("button", { name: "Automations", exact: true })).toHaveAttribute("aria-current", "page");
    if (c.screenshot) await screenshots(page, "populated", testInfo);
  });
}

test("AC2 (item 16): the count line sits in the title bar beside the title, and the screen draws none of its own", async () => {
  const { page } = await openPopulated();
  const subtitle = byId(page, "titlebar-subtitle");
  await expect(subtitle).toHaveText("5 upcoming · 4 triggers on");
  await expect(subtitle.getByTestId(IDS.summary)).toHaveCount(1);
  await expect(byId(page, IDS.screen).getByTestId(IDS.summary)).toHaveCount(0);
  // Beside the title: the same bar, right after the one h1.
  expect(await page.locator("h1").evaluate((h1) => h1.nextElementSibling?.getAttribute("data-testid"))).toBe("titlebar-subtitle");
});

test("AC5 (item 16): the playbook-off note is on the row and the upcoming entry of the trigger that is on whose playbook is off, and on no other", async ({}, testInfo) => {
  const { page } = await openPopulated();
  const note = "playbook off: fires are skipped";
  const rowOf = (id: number) => byId(page, IDS.trigger).and(page.locator(`[data-id="${id}"]`));
  const entryOf = (id: number) => byId(page, IDS.entry).and(page.locator(`[data-id="${id}"]`));
  await expect(rowOf(PLAYBOOK_OFF_ID).getByTestId(IDS.playbookOff)).toHaveText(note);
  await expect(entryOf(PLAYBOOK_OFF_ID).getByTestId(IDS.playbookOff)).toHaveText(note);
  // The enabled playbook (the poll) and the triggers with no playbook show none; nor does a trigger that is off.
  await expect(byId(page, IDS.playbookOff)).toHaveCount(2);
  await expect(rowOf(POLL_ID).getByTestId(IDS.playbookOff)).toHaveCount(0);
  await expect(rowOf(WRAPUP_ID).getByTestId(IDS.playbookOff)).toHaveCount(0);
  await expect(entryOf(POLL_ID).getByTestId(IDS.playbookOff)).toHaveCount(0);
  // The skipped fires in the history read the same way, and one opened says why.
  await openHistory(page);
  const skipped = byId(page, IDS.fire).and(page.locator('[data-reason="playbook_not_enabled"]')).first();
  await expect(skipped.getByTestId(IDS.fireBadge)).toHaveText("Playbook off: fires are skipped");
  await skipped.getByRole("link").click();
  await expect(byId(page, "automations-fire")).toContainText("Its playbook was off, so nothing was started.");
  await page.screenshot({ path: testInfo.outputPath("playbook-off.png") });
});

test("AC4 (item 16): an upcoming title wraps to at most two lines, clamped with an ellipsis, and carries its full text as a tooltip", async () => {
  const { page } = await openPopulated();
  for (const id of [IDS.entryName]) {
    const titles = await byId(page, id).all();
    expect(titles.length).toBeGreaterThan(0);
    for (const title of titles) {
      await expect(title).toHaveAttribute("title", /\S/);
      expect((await title.getAttribute("title")) ?? "", "the tooltip is the title's own text").toBe((await title.textContent())?.trim());
      const clamp = await title.evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-line-clamp"));
      expect(clamp, "two lines, then an ellipsis").toBe("2");
    }
  }
});

test("the empty state: 'Nothing is scheduled.' with one action, Ask Wright to schedule something", async ({}, testInfo) => {
  const fx = makeFixture({ state: "empty" });
  const page = await open(fx);
  const empty = byId(page, IDS.empty);
  await expect(empty).toBeVisible();
  await expect(empty.getByRole("heading", { level: 2 })).toHaveText("Nothing is scheduled.");
  await expect(empty.getByRole("button")).toHaveCount(1);
  await expect(byId(page, IDS.timeline)).toHaveCount(0);
  await screenshots(page, "empty", testInfo);
  await empty.getByRole("button", { name: "Ask Wright to schedule something" }).click();
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe("#/chat");
});

test("the loading state: four skeleton rows until the schedule answers, then the screen", async ({}, testInfo) => {
  const fx = makeFixture();
  fx.holdSchedule();
  const page = await open(fx);
  const loading = byId(page, IDS.loading);
  await expect(loading).toBeVisible();
  await expect(loading).toHaveAttribute("aria-busy", "true");
  await expect(loading.locator(".schedules-skel")).toHaveCount(4);
  await screenshots(page, "loading", testInfo);
  fx.releaseSchedule();
  await expect(byId(page, IDS.timeline)).toBeVisible();
  await expect(loading).toHaveCount(0);
});

test("the error state: a route-failure card that names the schedule request and its status, apart from the kernel band; Try again recovers", async ({}, testInfo) => {
  const fx = makeFixture();
  fx.failSchedule(true);
  const page = await open(fx);
  const card = byId(page, IDS.error);
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("role", "alert");
  await expect(card.getByRole("heading", { level: 2 })).toHaveText("Couldn't load the schedule");
  await expect(byId(page, IDS.errorDetail)).toHaveText("Something failed inside the kernel. Nothing on this screen was changed.");
  await expect(page.getByTestId("kernel-unreachable-band")).toHaveCount(0);
  await expect(page.getByTestId("kernel-reconnecting-band")).toHaveCount(0);
  await screenshots(page, "error", testInfo);
  fx.failSchedule(false);
  await byId(page, IDS.retry).click();
  await expect(byId(page, IDS.timeline)).toBeVisible();
  await expect(card).toHaveCount(0);
});

// ---- AC2, AC3: the history, and one of everything opened (D326) -------------------------------------------------------

test("the History tab has every trigger's fires, newest first and each once, folds a repeat only within one trigger, filters and finds", async ({}, testInfo) => {
  const { fx, page } = await openPopulated();
  const rows = await openHistory(page);
  // Unfiltered, one request answers a whole page, and the 46 fit in it.
  expect(fx.historyReads.map((q) => [q.limit, q.before])).toEqual([["50", undefined]]);
  const ids = (await rows.evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-id")))));
  expect(ids).toEqual([...ids].sort((a, b) => b - a));
  expect(new Set(ids).size).toBe(ids.length);
  await expect(rows.first()).toContainText("Review PRs on studio-sandbox");
  await expect(rows.first().getByTestId(IDS.fireBadge)).toHaveText("Done");
  await screenshots(page, "populated-skipped", testInfo);

  await byId(page, "schedules-filter-missed").click();
  await expect(byId(page, "schedules-filter-missed")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => rows.evaluateAll((els) => els.reduce((sum, el) => sum + Number(el.getAttribute("data-count")), 0))).toBe(23);
  expect(new Set(await rows.evaluateAll((els) => els.map((el) => el.getAttribute("data-kind"))))).toEqual(new Set(["trigger_missed"]));
  // A filtered request looks at a limited number of fires (20 in the fixture), so the window went on by itself.
  expect(fx.historyReads.filter((q) => q.state === "missed").map((q) => q.before)).toEqual([undefined, "27", "7"]);
  await screenshots(page, "not-fired", testInfo);

  await byId(page, "schedules-filter-all").click();
  await page.getByRole("searchbox", { name: "Find in the history" }).fill("rotate");
  await expect.poll(() => rows.evaluateAll((els) => els.reduce((sum, el) => sum + Number(el.getAttribute("data-count")), 0))).toBe(6);
  // So did the search.
  await expect.poll(() => fx.historyReads.filter((q) => q.q === "rotate").map((q) => q.before)).toEqual([undefined, "27", "7"]);
});

test("each row opens all its details: a trigger, one of its fires, the session that started, and back up again", async () => {
  const { fx, page } = await openPopulated();
  const poll = page.getByTestId(IDS.trigger).and(page.locator(`[data-id="${POLL_ID}"]`));
  await poll.getByTestId(IDS.select).click();
  await expect(byId(page, IDS.detailName)).toHaveText("Review PRs on studio-sandbox");
  for (const label of ["Waits for", "Starts", "Fires on", "Next fire", "Last time", "Last result", "Owner", "Set up by"]) await expect(byId(page, IDS.detail)).toContainText(label);
  const rows = byId(page, IDS.fire);
  await expect.poll(() => rows.evaluateAll((els) => els.reduce((sum, el) => sum + Number(el.getAttribute("data-count")), 0))).toBe(28);
  expect(fx.historyReads.every((q) => q.trigger === String(POLL_ID))).toBe(true);
  await rows.first().getByRole("link").click();
  const fire = byId(page, "automations-fire");
  await expect(fire.getByRole("link", { name: /^Open session #/ })).toBeVisible();
  await expect(fire.getByRole("link", { name: "Review PRs on studio-sandbox" })).toHaveAttribute("href", "#/automations/playbook/1");
  await page.goBack();
  await expect(byId(page, IDS.detailName)).toHaveText("Review PRs on studio-sandbox");
  await byId(page, IDS.allTriggers).click();
  await expect(byId(page, IDS.detail)).toHaveCount(0);
  await expect(poll.getByTestId(IDS.select)).toBeFocused();
  // One that never fired says so.
  await page.getByTestId(IDS.trigger).and(page.locator('[data-id="2"]')).getByTestId(IDS.select).click();
  await expect(byId(page, IDS.historyEmpty)).toHaveText("Nothing has fired yet.");
});

// ---- AC4, AC6: the switches and the confirm, by keyboard -----------------------------------------------------------

test("AC4/AC6: a switch calls the on/off route; a past once trigger asks first, Escape sends nothing and returns focus, and confirming resends {confirm: true}", async ({}, testInfo) => {
  const { fx, page } = await openPopulated();
  const archive = switchNamed(page, "Archive the old sandbox trigger is off");
  await expect(archive).toHaveAttribute("aria-checked", "false");

  // A plain toggle: Space on the focused switch, and no body.
  const digest = switchNamed(page, "Morning digest trigger is off");
  await digest.focus();
  await page.keyboard.press("Space");
  await expect(switchNamed(page, "Morning digest trigger is on")).toHaveAttribute("aria-checked", "true");
  expect(fx.toggles.map((t) => [t.path, t.id, t.body])).toEqual([["/triggers/5/on", "5", undefined]]);
  await page.keyboard.press("Space");
  await expect(switchNamed(page, "Morning digest trigger is off")).toHaveAttribute("aria-checked", "false");
  expect(fx.toggles.map((t) => t.path)).toEqual(["/triggers/5/on", "/triggers/5/off"]);

  // A past once trigger: the kernel answers 409 and the screen asks.
  await archive.focus();
  await page.keyboard.press("Space");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Archive the old sandbox");
  await expect(dialog).toContainText("would fire it at once");
  await expect(archive).toHaveAttribute("aria-checked", "false");
  expect(fx.toggles.at(-1)).toMatchObject({ path: `/triggers/${PAST_ONCE_ID}/on`, body: undefined });
  await screenshots(page, "confirm", testInfo);

  // Escape: nothing more is sent, the switch is unchanged and has focus again.
  const sent = fx.toggles.length;
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(archive).toBeFocused();
  expect(fx.toggles).toHaveLength(sent);

  // Again, and confirm with the keyboard: Tab from Cancel to the primary button, Enter.
  await page.keyboard.press("Space");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Turn on and fire now" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(switchNamed(page, "Archive the old sandbox trigger is on")).toHaveAttribute("aria-checked", "true");
  expect(fx.toggles.at(-1)).toMatchObject({ path: `/triggers/${PAST_ONCE_ID}/on`, body: { confirm: true } });
  expect(fx.toggles).toHaveLength(sent + 2);
  await expect(switchNamed(page, "Archive the old sandbox trigger is on")).toBeFocused();
});

test("AC6: J and K move between the triggers and between the history's rows, Enter opens one, and the link to Integrations is followed with Enter", async () => {
  const { page } = await openPopulated();
  const selects = byId(page, IDS.select);
  await selects.first().focus();
  await page.keyboard.press("j");
  await expect(selects.nth(1)).toBeFocused();
  await page.keyboard.press("j");
  await expect(selects.nth(2)).toBeFocused();
  await page.keyboard.press("k");
  await expect(selects.nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(byId(page, IDS.detailName)).toHaveText("Weekly changelog draft");

  const rows = await openHistory(page);
  await rows.first().getByRole("link").focus();
  await page.keyboard.press("j");
  await expect(rows.nth(1).getByRole("link")).toBeFocused();
  await page.keyboard.press("k");
  await expect(rows.first().getByRole("link")).toBeFocused();

  await rows.and(page.locator('[data-reason="connector_missing"]')).first().getByRole("link").focus();
  await page.keyboard.press("Enter");
  const link = byId(page, IDS.fireLink);
  await link.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe("#/integrations");
  await expect(page.getByTestId("screen-integrations")).toBeVisible();
});

// ---- AC5, and item 16's AC1: the kernel stopping and restarting ---------------------------------------------------

const bands = (page: Page): Locator => page.locator('[data-testid="kernel-unreachable-band"], [data-testid="kernel-reconnecting-band"]');

test("AC1 (item 16): when the kernel stops the shared band shows and the screen keeps its timeline, trigger list and history as last read, marked last known, with every kernel control disabled; after restart it reads again by itself", async ({}, testInfo) => {
  const { page } = await openPopulated();
  const history = await (await openHistory(page)).allTextContents();
  await byId(page, "automations-tab-schedules").click();
  await expect(byId(page, IDS.entryName)).toHaveCount(5);
  await expect(byId(page, IDS.select)).toHaveCount(6);
  const timeline = await texts(page, IDS.entryName);
  const triggers = await texts(page, IDS.select);
  await fixture?.stop();
  await expect(bands(page).first()).toBeVisible({ timeout: 20_000 });
  await expect(bands(page)).toHaveCount(1);
  await expect(byId(page, "titlebar-subtitle")).toHaveText("5 upcoming · 4 triggers on · last known");
  expect(await texts(page, IDS.entryName), "the timeline is the last read").toEqual(timeline);
  expect(await texts(page, IDS.select), "the trigger list is the last read").toEqual(triggers);
  await expect(byId(page, IDS.empty)).toHaveCount(0);
  await expect(byId(page, IDS.error)).toHaveCount(0);
  await expect(byId(page, IDS.unknown)).toHaveCount(0);
  // Every control that needs the kernel is off and says why.
  for (const sw of await page.getByRole("switch").all()) {
    await expect(sw).toBeDisabled();
    await expect(sw).toHaveAttribute("title", "Needs the kernel");
  }
  await expect(page.getByRole("button", { name: "Refresh" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Refresh" })).toHaveAttribute("title", "Needs the kernel");
  // No raw request text: no method, path or connection state in the screen.
  expect(await byId(page, IDS.screen).innerText()).not.toMatch(/\b(GET|POST)\b|\/schedule|\/triggers|reconnecting|unreachable|ECONN/i);
  // What only changes the view of data held stays usable.
  await byId(page, "schedules-show-events").click();
  await expect(byId(page, IDS.trigger)).toHaveCount(1);
  await byId(page, "schedules-show-all").click();
  await screenshots(page, "unreachable", testInfo);

  // Leaving the screen and coming back while the kernel is stopped still shows the last data: the answers are held per bridge.
  await page.evaluate(() => {
    window.location.hash = "#/chat";
  });
  await expect(byId(page, IDS.screen)).toHaveCount(0);
  await page.evaluate(() => {
    window.location.hash = "#/automations/schedules";
  });
  await expect(byId(page, IDS.screen)).toBeVisible();
  expect(await texts(page, IDS.entryName), "the timeline survives a remount").toEqual(timeline);
  await byId(page, "automations-tab-history").click();
  await expect(byId(page, IDS.table)).toBeVisible();
  expect(await byId(page, IDS.fire).allTextContents(), "the history survives a remount").toEqual(history);
  await byId(page, "automations-tab-schedules").click();
  await expect(byId(page, IDS.triggers)).toBeVisible();
  await expect(byId(page, IDS.unknown)).toHaveCount(0);
  await expect(byId(page, "titlebar-subtitle")).toHaveText("5 upcoming · 4 triggers on · last known");
  await expect(bands(page)).toHaveCount(1);

  // The kernel comes back: the screen reads again by itself (no click, no event) and the mark goes away.
  const reads = () => fixture?.requests.filter((r) => r.method === "GET" && r.path === "/schedule").length ?? 0;
  const before = reads();
  await fixture?.restart();
  await expect(bands(page)).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(reads, { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(byId(page, "titlebar-subtitle")).toHaveText("5 upcoming · 4 triggers on");
  for (const sw of await page.getByRole("switch").all()) await expect(sw).toBeEnabled();
  await expect(page.getByRole("button", { name: "Refresh" })).toBeEnabled();
});

// ---- AC7: live updates ---------------------------------------------------------------------------------------------

test("AC7: a trigger_fired and a wakeup_scheduled event update the timeline and the history with no reload, no loading state, and no row already shown moving", async () => {
  const { fx, page } = await openPopulated();
  await settle(page);
  // A marker (a reload would drop it) and a watcher for either skeleton (a flash would set it).
  await page.evaluate(
    ({ loading, historyLoading }) => {
      const w = window as unknown as { __marker?: string; __loadingSeen?: boolean };
      w.__marker = "same-window";
      w.__loadingSeen = false;
      new MutationObserver(() => {
        if (document.querySelector(`[data-testid="${loading}"], [data-testid="${historyLoading}"]`) !== null) w.__loadingSeen = true;
      }).observe(document.body, { childList: true, subtree: true });
    },
    { loading: IDS.loading, historyLoading: IDS.historyLoading },
  );
  const shown = async () => ({
    entries: await boxes(page, IDS.entry),
    triggers: await boxes(page, IDS.trigger),
  });
  const before = await shown();
  expect(before.entries, "five timeline entries have a box").toHaveLength(5);
  expect([...before.entries, ...before.triggers].every((b) => b !== null)).toBe(true);
  const reads = () => fixture?.requests.filter((r) => r.method === "GET" && r.path === "/schedule").length ?? 0;
  const readsBefore = reads();

  fx.fireOnPoll();
  fx.scheduleWakeup();
  await expect(byId(page, IDS.entry)).toHaveCount(6);
  await expect(byId(page, IDS.summary)).toHaveText("6 upcoming · 4 triggers on");
  expect(await texts(page, IDS.entryName)).toContain("Wake-up #9 · task #12");
  await settle(page);

  expect(reads(), "the events made the screen read GET /schedule again").toBeGreaterThan(readsBefore);
  const after = await shown();
  expect(after.entries.slice(0, 5), "the timeline entries already shown did not move or resize").toEqual(before.entries);
  expect(after.triggers, "the trigger rows did not move or resize").toEqual(before.triggers);
  const seen = await page.evaluate(() => ({ marker: (window as unknown as { __marker?: string }).__marker, loading: (window as unknown as { __loadingSeen?: boolean }).__loadingSeen }));
  expect(seen.marker, "the window was not reloaded").toBe("same-window");
  expect(seen.loading, "the screen never flashed a loading state").toBe(false);

  // A toggle done elsewhere: the switch follows, and the trigger joins the timeline.
  fx.toggleElsewhere(5);
  await expect(switchNamed(page, "Morning digest trigger is on")).toHaveAttribute("aria-checked", "true");
  await expect(byId(page, IDS.entry)).toHaveCount(7);

  // The same in the history: a new fire comes in on top, and the page says nothing of loading.
  const rows = await openHistoryOf(page, 47);
  const top = await rows.first().getAttribute("data-id");
  fx.fireOnPoll();
  await expect(rows.first()).not.toHaveAttribute("data-id", top ?? "");
  await expect(byId(page, IDS.historyLoading)).toHaveCount(0);
});

// ---- Everything in the tables can be read (phase 7 polish, item 25) -----------------------------------------------------

test("item 25: at the default and the minimum window size (900x560) no cell or chip of the two tables is cut off and nothing scrolls sideways, light and dark", async ({}, testInfo) => {
  const { page } = await openPopulated();
  expect(await windowSize(), "the default window size (main.ts)").toEqual([1180, 760]);
  for (const [width, height] of [[1180, 760], [900, 560]] as const) {
    await resizeWindow(page, width, height);
    await inEachTheme(page, async (theme) => expect(await tableProblems(page, IDS.triggers), `${theme} at ${width}px: the triggers`).toEqual([]));
    await openHistory(page);
    await inEachTheme(page, async (theme) => expect(await tableProblems(page, IDS.table), `${theme} at ${width}px: the history`).toEqual([]));
    if (width === 900) await screenshots(page, "populated-skipped-min", testInfo);
    await byId(page, "automations-tab-schedules").click();
    await expect(byId(page, IDS.triggers)).toBeVisible();
  }
});

// ---- AC8: names, and tokens only ---------------------------------------------------------------------------------------

test("AC8: every switch, chip, button, badge, list and table has an accessible name", async () => {
  const { page } = await openPopulated();
  const screenRoot = byId(page, IDS.screen);

  const switches = screenRoot.getByRole("switch");
  await expect(switches).toHaveCount(6);
  for (const name of [
    "Review PRs on studio-sandbox trigger is on",
    "Weekly changelog draft trigger is on",
    "Friday wrap-up trigger is on",
    "Rotate the sandbox token trigger is on",
    "Morning digest trigger is off",
    "Archive the old sandbox trigger is off",
  ]) {
    await expect(screenRoot.getByRole("switch", { name }), name).toHaveCount(1);
  }
  await expect(screenRoot.getByRole("searchbox", { name: "Find a schedule or trigger" })).toBeVisible();
  await expect(screenRoot.getByRole("group", { name: "Show" }).getByRole("button")).toHaveText(["All", "Times", "Events", "Off"]);
  await expect(screenRoot.getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(screenRoot.getByRole("button", { name: "Refresh" })).toBeVisible();
  await expect(screenRoot.getByRole("list", { name: "Later" })).toBeVisible();
  await expect(screenRoot.getByRole("heading", { level: 2, name: "Upcoming · Today" })).toBeVisible();
  await expect(screenRoot.getByRole("table", { name: "Triggers" })).toBeVisible();
  await expect(screenRoot.getByRole("columnheader")).toHaveText(["What it waits for", "Starts", "Last looked", "Next", "On"]);

  for (const button of await screenRoot.getByRole("button").all()) await expect(button).toHaveAccessibleName(/\S/);
  for (const badge of await screenRoot.locator(".badge").all()) await expect(badge).toHaveText(/\S/);
  // Every time on the screen is a <time> with its instant.
  for (const time of await screenRoot.locator("time").all()) await expect(time).toHaveAttribute("datetime", /^\d{4}-\d\d-\d\dT/);
  const history = byId(page, "automations-history");
  await openHistory(page);
  await expect(history.getByRole("table", { name: "History" })).toBeVisible();
  await expect(history.getByRole("columnheader")).toHaveText(["When", "What happened", "Playbook", "Result"]);
  for (const button of await history.getByRole("button").all()) await expect(button).toHaveAccessibleName(/\S/);
  for (const badge of await history.locator(".badge").all()) await expect(badge).toHaveText(/\S/);
});

test("AC8: the screen's stylesheet takes every colour from the design tokens", () => {
  const css = readFileSync(fileURLToPath(new URL("../src/screens/schedules/schedules.css", import.meta.url)), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], "no hex colour").toEqual([]);
  expect(css.match(/\b(?:rgb|rgba|hsl|hsla|oklch|oklab|color-mix)\(/g) ?? [], "no colour function").toEqual([]);
  const named = css.match(/(?:color|background(?:-color)?|border(?:-[a-z]+)?|outline|fill|stroke)\s*:\s*(?:white|black|red|green|blue|gray|grey|yellow|orange|purple|transparent)\b/gi) ?? [];
  // `transparent` on a border is not a colour choice; any other named colour is.
  expect(named.filter((m) => !/transparent/i.test(m)), "no named colour").toEqual([]);
});

// ---- AC9: the evidence -----------------------------------------------------------------------------------------------

test("AC9: without SCHEDULES_EVIDENCE the screenshots went to the output dir and nothing under the tracked evidence dir changed during the run", async () => {
  test.skip(process.env.SCHEDULES_EVIDENCE === "1", "an evidence run writes the tracked dir on purpose");
  let files: string[] = [];
  try {
    files = readdirSync(EVIDENCE_DIR);
  } catch {
    // No committed evidence dir at all: nothing could have been written to it.
  }
  const touched = files.filter((name) => statSync(join(EVIDENCE_DIR, name)).mtimeMs > RUN_START);
  expect(touched, "no file under docs/evidence/phase-7-polish/schedules/ is newer than this run's start").toEqual([]);
});

test("AC9: the evidence README names a light and a dark screenshot of every state, and every one exists", () => {
  const readme = readFileSync(README, "utf8");
  const files = new Set(readdirSync(EVIDENCE_DIR));
  for (const state of STATES) {
    for (const theme of THEMES) {
      const file = `schedules-${state}-${theme}.png`;
      expect(readme, `the README links ${file}`).toContain(`(${file})`);
      expect(files.has(file), `${file} is committed`).toBe(true);
    }
  }
  expect([...files].filter((f) => f.endsWith(".png")).length, "no screenshot the README does not know").toBe(STATES.length * THEMES.length);
  expect(readme).toContain("SCHEDULES_EVIDENCE=1");
  for (const mockup of ["schedules-empty", "schedules-loading", "schedules-populated", "schedules-error", "schedules-unreachable"]) expect(readme, `the README names the mockup view ${mockup}`).toContain(mockup);
});
