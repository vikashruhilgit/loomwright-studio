// Settings → Workspaces (phase 8 item 18c; the app side of AC1, AC3, AC4, AC5 and AC6) in the built app against the
// fixture kernel (`./fixtures/settings.ts` with `workspaces`). The folder picker runs through the real bridge: the
// renderer calls `window.api.chooseFolder()`, the preload forwards `studio:choose-folder`, and the main process's
// handler calls `dialog.showOpenDialog`, which this spec replaces (in the main process, before any click) with a
// recorder that answers a scripted folder, so no native dialog ever opens. The spec asserts behaviour, never pixels.
// Run `npm run build` first.
//
// The e2e project has no `jsx`, so it can't import `WORKSPACES_TEST_IDS` from `WorkspacesSection.tsx`; the ids it
// uses are repeated below and must match that object.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import type { SavedWorkspace } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { FIXTURE_HOME, settingsFixture } from "./fixtures/settings";
import type { SettingsFixture } from "./fixtures/settings";

/** `WORKSPACES_TEST_IDS` in `src/screens/settings/WorkspacesSection.tsx`. */
const IDS = {
  section: "settings-workspaces",
  table: "settings-workspaces-table",
  row: "settings-workspaces-row",
  repo: "settings-workspaces-repo",
  path: "settings-workspaces-path",
  state: "settings-workspaces-state",
  used: "settings-workspaces-used",
  gone: "settings-workspaces-gone",
  undo: "settings-workspaces-undo",
  add: "settings-workspaces-add",
  notice: "settings-workspaces-notice",
  empty: "settings-workspaces-empty",
} as const;

/** The main process's test seams (`electron/settings.ts`), so no run touches the owner's own prefs or login item. */
const PREFS_DIR_ENV = "STUDIO_APP_PREFS_DIR";
const FAKE_OS_ENV = "STUDIO_APP_FAKE_OS";

// The clock: the Last used column reads "Today, 09:40" only for a time on the window's local day, and row 1 is five
// minutes before `now`, so with the real clock it read yesterday's date from 00:00 to 00:05 and the spec depended on
// when CI ran (`docs/evidence/e2e-time-of-day-audit.md`). Every test pins the fixture, the spec's own times and the
// window's clock (`page.clock.setFixedTime`, before the screen opens) to one instant, `MORNING` unless the test says
// otherwise; timers still run. AC1 runs at 10:00 and at 23:30 local time (UTC on CI).

/** An instant on a fixed day at `hours:minutes` local time, the timezone the Last used column buckets by. */
const localTime = (hours: number, minutes: number): number => new Date(2026, 10, 27, hours, minutes).getTime();
/** The instant every test's fixture and window clock are pinned to unless the test says otherwise. */
const MORNING = localTime(10, 0);
/** Late evening: the latest a "Today, HH:MM" row can be checked without the run itself crossing midnight. */
const LATE_EVENING = localTime(23, 30);

/** `n` minutes before `now`, as the kernel writes a time. */
const minutesAgo = (now: number, n: number): string => new Date(now - n * 60_000).toISOString();
const saved = (id: number, path: string, repo: string | null, state: SavedWorkspace["state"], lastUsed: string): SavedWorkspace => ({ id, path, repo, added_at: lastUsed, last_used_at: lastUsed, state });

/** Two `o/r` checkouts (one since moved) and one `o/s`, most recently used first, as saved at `now`. */
const savedAt = (now: number): readonly SavedWorkspace[] => [
  saved(1, `${FIXTURE_HOME}/code/studio-sandbox`, "o/r", "ready", minutesAgo(now, 5)),
  saved(2, `${FIXTURE_HOME}/src/studio-sandbox-old`, "o/r", "missing", new Date(2026, 9, 2, 10, 0).toISOString()),
  saved(3, `${FIXTURE_HOME}/code/ntfs-tool`, "o/s", "ready", new Date(2026, 10, 6, 10, 0).toISOString()),
];
/** The saved list at `MORNING`, the default pin. */
const SAVED = savedAt(MORNING);

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
let prefsDir: string | undefined;
const pageErrors: string[] = [];

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
  if (prefsDir !== undefined) rmSync(prefsDir, { recursive: true, force: true });
  prefsDir = undefined;
  expect(pageErrors.splice(0), "the window logged no uncaught page errors").toEqual([]);
});

const byId = (scope: Page | Locator, id: string): Locator => scope.getByTestId(id);
const rowOf = (page: Page, id: number): Locator => page.locator(`[data-testid="${IDS.row}"][data-id="${id}"]`);

/** Replace the main process's `dialog.showOpenDialog` with a recorder answering `answer` (a path, or `null` for a cancel). */
async function scriptPicker(electronApp: ElectronApplication, answer: string | null): Promise<void> {
  await electronApp.evaluate(({ dialog }, chosen) => {
    const g = globalThis as unknown as { __picks?: unknown[] };
    g.__picks ??= [];
    dialog.showOpenDialog = (async (...args: unknown[]) => {
      g.__picks?.push(args.at(-1));
      return { canceled: chosen === null, filePaths: chosen === null ? [] : [chosen] };
    }) as typeof dialog.showOpenDialog;
  }, answer);
}

/** The options each picker call was given, in order. */
async function picks(): Promise<unknown[]> {
  if (app === undefined) throw new Error("no app is running");
  return app.evaluate(() => (globalThis as unknown as { __picks?: unknown[] }).__picks ?? []);
}

/**
 * Start the fixture kernel holding `workspaces` with its clock pinned to `now`, launch the built app, freeze the window's
 * clock at the same instant, open Settings and wait for the list.
 */
async function open(workspaces: readonly SavedWorkspace[], notCheckout: readonly string[] = [], now: number = MORNING): Promise<{ readonly fx: SettingsFixture; readonly page: Page }> {
  const fx = settingsFixture({ workspaces, notCheckout, now });
  fixture = await startFixtureKernel(fx.options);
  fx.attach(fixture);
  prefsDir = mkdtempSync(join(tmpdir(), "studio-app-prefs-"));
  app = await launchApp({ ...fixture.env, [PREFS_DIR_ENV]: prefsDir, [FAKE_OS_ENV]: "1" });
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  // The window's "now" is the fixture's, so "Today" is the day the fixture's times imply.
  if (fx.now !== undefined) await page.clock.setFixedTime(fx.now);
  await page.evaluate(() => {
    window.location.hash = "#/settings";
  });
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Workspaces" }).click();
  const section = byId(page, IDS.section);
  await expect(section).toBeVisible();
  await expect(section.getByRole("heading", { level: 2 })).toHaveText("Workspaces");
  await expect(byId(page, IDS.add)).toBeEnabled();
  return { fx, page };
}

/** The AC1 cases: the Last used text row 1 (five minutes before `now`) and the added row (saved at `now`) read at each pinned instant. */
const AC1_CASES = [
  { label: "at 10:00", now: MORNING, row1: "Today, 09:55", added: "Today, 10:00" },
  { label: "at 23:30", now: LATE_EVENING, row1: "Today, 23:25", added: "Today, 23:30" },
] as const;

for (const c of AC1_CASES) {
  test(`AC1: the saved list shows each repo, path and last used; Add folder… saves the folder the picker answers and lists it with its repo (${c.label})`, async () => {
    const { fx, page } = await open(savedAt(c.now), [], c.now);
    await expect(byId(page, IDS.row)).toHaveCount(3);
    await expect(byId(page, IDS.table).getByRole("columnheader")).toHaveText(["Repo", "Path", "Last used", "Remove"]);
    await expect(byId(rowOf(page, 1), IDS.repo)).toHaveText("o/r");
    await expect(byId(rowOf(page, 1), IDS.path)).toHaveText(`${FIXTURE_HOME}/code/studio-sandbox`);
    await expect(byId(rowOf(page, 1), IDS.used)).toHaveText(c.row1);
    await expect(byId(rowOf(page, 2), IDS.used)).toHaveText("2 Oct");

    const chosen = `${FIXTURE_HOME}/code/new-checkout`;
    await scriptPicker(app as ElectronApplication, chosen);
    await byId(page, IDS.add).click();
    await expect(byId(page, IDS.row)).toHaveCount(4);
    const added = byId(page, IDS.row).first();
    await expect(byId(added, IDS.repo)).toHaveText("o/r");
    await expect(byId(added, IDS.path)).toHaveText(chosen);
    await expect(byId(added, IDS.used)).toHaveText(c.added);
    // The main process opened a choose-a-folder dialog with its own options, and the kernel holds the folder.
    expect(await picks()).toEqual([{ properties: ["openDirectory"] }]);
    expect(fx.savedWorkspaces().map((w) => w.path)).toContain(chosen);
    await expect(byId(page, IDS.notice)).toHaveCount(0);
  });
}

test("AC4: a saved folder that has moved reads 'Missing' in words, never as ready", async () => {
  const { page } = await open(SAVED);
  await expect(byId(rowOf(page, 2), IDS.state)).toContainText("Missing");
  await expect(rowOf(page, 2)).toHaveAttribute("data-state", "missing");
  await expect(byId(rowOf(page, 1), IDS.state)).toHaveCount(0);
});

test("AC3: remove forgets the row only and shows it removed in place with Undo; Undo saves the path again", async () => {
  const { fx, page } = await open(SAVED);
  await page.getByRole("button", { name: `Remove ${FIXTURE_HOME}/src/studio-sandbox-old` }).click();
  const gone = byId(page, IDS.gone);
  await expect(gone).toContainText("The folder is still on disk, and no crew member's settings change.");
  await expect(byId(page, IDS.undo)).toBeFocused();
  expect(fx.savedWorkspaces().map((w) => w.id)).toEqual([1, 3]);
  // In place, between the rows it was between.
  await expect(byId(page, IDS.table).locator("tbody tr")).toHaveCount(3);
  await expect(byId(page, IDS.table).locator("tbody tr").nth(1)).toHaveAttribute("data-testid", IDS.gone);

  await byId(page, IDS.undo).press("Enter");
  await expect(gone).toHaveCount(0);
  await expect(byId(page, IDS.row)).toHaveCount(3);
  await expect(page.getByRole("button", { name: `Remove ${FIXTURE_HOME}/src/studio-sandbox-old` })).toBeFocused();
  expect(fx.savedWorkspaces().map((w) => w.path)).toContain(`${FIXTURE_HOME}/src/studio-sandbox-old`);
});

test("AC5: a checkout with no GitHub remote is saved with no repo, and the kernel's note is shown", async () => {
  const { page } = await open([]);
  await expect(byId(page, IDS.empty)).toHaveText("No saved workspaces yet. Add folder… saves one.");
  await scriptPicker(app as ElectronApplication, `${FIXTURE_HOME}/code/no-remote`);
  await byId(page, IDS.add).click();
  await expect(byId(page, IDS.notice)).toHaveText(`${FIXTURE_HOME}/code/no-remote has no GitHub remote, so it won't be matched to a repo; it is saved, but a lookup by repo won't offer it.`);
  await expect(byId(byId(page, IDS.row).first(), IDS.repo)).toHaveText("No GitHub remote");
});

test("AC6: a protected folder and a folder that is not a git checkout are refused in plain words, and nothing is saved", async () => {
  const notCheckout = `${FIXTURE_HOME}/notes`;
  const { fx, page } = await open(SAVED, [notCheckout]);
  const protectedPick = `${FIXTURE_HOME}/Documents/work/studio-sandbox`;
  await scriptPicker(app as ElectronApplication, protectedPick);
  await byId(page, IDS.add).click();
  await expect(byId(page, IDS.notice)).toHaveText(
    `Not saved: ${protectedPick}. ${protectedPick} is inside a macOS-protected folder (~/Documents, ~/Desktop, ~/Downloads, ~/Library/Mobile Documents), so it can't be used: macOS blocks the kernel, which runs in the background, from reading anything there (D31); use a copy of the repo outside those folders.`,
  );
  await expect(byId(page, IDS.row)).toHaveCount(3);

  await scriptPicker(app as ElectronApplication, notCheckout);
  await byId(page, IDS.add).click();
  await expect(byId(page, IDS.notice)).toHaveText(`Not saved: ${notCheckout}. ${notCheckout} can't be saved: it is not a git checkout (no .git).`);
  await expect(byId(page, IDS.row)).toHaveCount(3);
  expect(fx.savedWorkspaces().map((w) => w.id)).toEqual([1, 2, 3]);
});

test("a cancelled picker saves nothing and says nothing", async () => {
  const { fx, page } = await open(SAVED);
  await scriptPicker(app as ElectronApplication, null);
  await byId(page, IDS.add).click();
  await expect.poll(async () => (await picks()).length).toBe(1);
  await expect(byId(page, IDS.add)).not.toHaveAttribute("aria-busy", "true");
  await expect(byId(page, IDS.notice)).toHaveCount(0);
  expect(fixture?.requests.filter((r) => r.method === "POST" && r.path === "/workspaces")).toEqual([]);
  expect(fx.savedWorkspaces()).toHaveLength(3);
});
