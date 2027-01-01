// Copy and paste in the built app against the fixture kernel:
//  - the selection guard: on every main screen, no visible body text is unselectable outside a real control or a
//    decorative gutter (the body once carried `user-select: none`, so almost nothing could be copied);
//  - the native right-click menu (`electron/context-menu.ts`): select a storage folder's path in System health,
//    right-click → Copy, then right-click the palette's field → Paste, and the field holds the full path; and
//    right-click a web link → Copy Link Address puts its address on the clipboard through the real main process;
//  - the app menu's Edit menu carries the copy and paste roles (⌘C, ⌘V, ⌘X, ⌘A, ⌘Z).
// The menus are built by the real main process; only `Menu.prototype.popup` is replaced, so the spec reads the menu
// it would show and clicks its items instead of opening a native menu over a hidden window. The owner's clipboard is
// saved first and put back after. Writes light and dark screenshots of System health's storage table to the test's
// output dir, or to `SELECTION_SHOTS=<dir>`. Run `npm run build` first.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { HealthProcess, HealthReading, HealthStorageResponse, HealthSummaryResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const CHECKOUT = "/Users/owner/code/studio";
/** A path longer than its cell, so what shows is cut and what is copied must not be. */
const FOLDER = `${CHECKOUT}/.claude/worktrees/a-worktree-with-a-long-name-that-does-not-fit-the-cell/node_modules/.cache/vitest/results`;

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
let savedClipboard: string | undefined;
const pageErrors: string[] = [];

test.afterEach(async () => {
  if (app !== undefined && savedClipboard !== undefined) {
    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), savedClipboard);
  }
  savedClipboard = undefined;
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
  expect(pageErrors.splice(0), "the window logged no uncaught page errors").toEqual([]);
});

const proc = (over: Partial<HealthProcess>): HealthProcess => ({
  pid: 10550,
  ppid: 1,
  started_at: "2026-12-09T17:00:00.000Z",
  age_s: 75_600,
  cpu_pct: 98.4,
  rss_mb: 512,
  command: "node server.js",
  cmd_hash: "0123456789abcdef",
  cwd: `${CHECKOUT}/.claude/worktrees/lane-inbox-e26c25`,
  owner: { kind: "checkout", checkout: CHECKOUT, worktree: `${CHECKOUT}/.claude/worktrees/lane-inbox-e26c25` },
  session_on_chain: false,
  kill: { offered: false, why: "Report only." },
  ...over,
});

const READING: HealthReading = {
  schema_version: 1,
  at: "2026-12-10T13:53:00.000Z",
  source: "kernel",
  fallback_reason: null,
  loomwright: { status: "ok", version: "18.13.1", machine_health: false, hold: false, message: null },
  load: { one: 4.1, five: 3.6, fifteen: 2.2 },
  cpus: 12,
  memory: { total_mb: 24576, free_mb: 4230, pressure: "normal", swap_used_mb: 0, swap_total_mb: 4096 },
  disks: [{ mount: "/System/Volumes/Data", holds: ["home", "tmp"], free_mb: 41984, total_mb: 471482 }],
  processes: [proc({}), proc({ pid: 61144, cpu_pct: 12.2, command: "/Applications/Xcode.app/Contents/MacOS/Xcode", cwd: "/", owner: { kind: "other" } })],
  processes_note: null,
  admission: { state: "ok", reason: null },
  warnings: [],
};

const SUMMARY: HealthSummaryResponse = { summary: { at: READING.at, load1: 4.1, cpus: 12, swap_used_mb: 0, pressure: "normal", warnings: [] } };
const STORAGE: HealthStorageResponse = {
  storage: { at: READING.at, total_mb: 18_470, rows: [
    { id: "worktrees", what: "Claude Code worktrees of studio", path: FOLDER, size_mb: 18_432, action: "report", why: "Claude Code's, not Studio's.", workspace_id: 1 },
    { id: "plugin", what: "Loomwright 18.13.1 in Claude Code's plugin cache", path: "/Users/owner/.claude/plugins/cache/loomwright", size_mb: 38, action: "report", why: "The active install: never removable.", workspace_id: null },
  ] },
};
const ok = (body: unknown) => ({ status: 200, body });

async function open(): Promise<Page> {
  fixture = await startFixtureKernel({
    routes: {
      "GET /status": ok(cannedStatus()),
      "GET /health": ok({ health: READING }),
      "GET /health/summary": ok(SUMMARY),
      "GET /health/storage": ok(STORAGE),
    } as never,
  });
  app = await launchApp(fixture.env);
  savedClipboard = await app.evaluate(async ({ clipboard }) => clipboard.readText());
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  return page;
}

/** Visible text that a real window will not select, outside the allowed controls and gutters: `text  <path>` lines. */
async function unselectableText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const ALLOWED = [
      "button",
      "select",
      "summary",
      "input",
      "textarea",
      '[role="button"]',
      '[role="tab"]',
      '[role="switch"]',
      '[role="menuitem"]',
      '[role="menuitemradio"]',
      '[role="slider"]',
      '[role="separator"]',
      ".sidebar-titlebar",
      ".diffview-gutter",
      ".diffview-sign",
      ".streaming-log__time",
      '[aria-hidden="true"]',
    ].join(", ");
    const path = (el: Element): string => {
      const parts: string[] = [];
      for (let e: Element | null = el; e !== null && parts.length < 4; e = e.parentElement) parts.unshift(`${e.tagName.toLowerCase()}${e.classList.length > 0 ? `.${[...e.classList].join(".")}` : ""}`);
      return parts.join(" > ");
    };
    const out: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node.textContent?.trim() ?? "";
      const el = node.parentElement;
      if (text === "" || el === null || el.closest(ALLOWED) !== null) continue;
      const style = getComputedStyle(el);
      if (el.getClientRects().length === 0 || style.visibility === "hidden" || style.display === "none") continue;
      if (style.userSelect === "none" || style.webkitUserSelect === "none") out.push(`${text.slice(0, 40)}  <${path(el)}>`);
    }
    return out;
  });
}

const SCREENS = ["Chat", "Team", "Approvals", "Sessions", "Integrations", "Tasks", "Loomwright", "Frame", "Automations", "Playbooks", "Schedules & triggers", "History", "Memory", "Budget & audit", "Settings"];

test("no visible body text on the main screens is unselectable outside a control or a gutter", async () => {
  const page = await open();
  // The guard is not vacuous: text under a `user-select: none` parent is caught, here and in a real window.
  const caught = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.id = "selection-probe";
    probe.style.userSelect = "none";
    probe.innerHTML = "<p><span>probe text</span></p>";
    document.querySelector("main, .content, #root")?.appendChild(probe);
    return true;
  });
  expect(caught).toBe(true);
  expect((await unselectableText(page)).some((line) => line.startsWith("probe text"))).toBe(true);
  await page.evaluate(() => document.getElementById("selection-probe")?.remove());

  const sidebar = page.getByTestId("sidebar");
  const found: string[] = [];
  for (const screen of SCREENS) {
    // The tabs of Automations (D326) are on its page, not in the sidebar.
    const tab = screen === "Playbooks" || screen === "Schedules & triggers" || screen === "History";
    if (tab) await page.getByTestId("automations-tabs").getByRole("link", { name: new RegExp(`^${screen}`) }).click();
    else await sidebar.getByRole("button", { name: new RegExp(`^${screen}`) }).click();
    await page.waitForTimeout(400);
    found.push(...(await unselectableText(page)).map((line) => `${screen}: ${line}`));
  }
  await page.getByRole("button", { name: "System health" }).click();
  await expect(page.getByTestId("health-screen")).toBeVisible();
  found.push(...(await unselectableText(page)).map((line) => `System health: ${line}`));
  expect(found).toEqual([]);
});

/** Replaces `Menu.prototype.popup` in the main process: each menu the app would show is kept, not opened. */
async function captureMenus(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { shownMenus: unknown[] };
    g.shownMenus = [];
    Menu.prototype.popup = function popup(this: unknown) {
      g.shownMenus.push(this);
    };
  });
}

/** The last captured menu's items as `id:on|off`, separators as `-`. */
async function lastMenu(electronApp: ElectronApplication, count: number): Promise<string[]> {
  await expect.poll(() => electronApp.evaluate(() => (globalThis as unknown as { shownMenus: unknown[] }).shownMenus.length)).toBe(count);
  return electronApp.evaluate(() => {
    const menus = (globalThis as unknown as { shownMenus: Electron.Menu[] }).shownMenus;
    const menu = menus[menus.length - 1] as Electron.Menu;
    return menu.items.map((i) => (i.type === "separator" ? "-" : `${i.id}:${i.enabled ? "on" : "off"}`));
  });
}

/**
 * Clicks the last captured menu's item `id` on the app's window. An item with a role (Copy, Paste) is performed by
 * macOS itself when the native menu is clicked (the `copy:` selector), so `MenuItem.click` does nothing for it there;
 * the spec performs the item's own role through the window's web contents, as that selector does.
 */
async function clickItem(electronApp: ElectronApplication, id: string): Promise<void> {
  await electronApp.evaluate(({ BaseWindow }, itemId) => {
    const menus = (globalThis as unknown as { shownMenus: Electron.Menu[] }).shownMenus;
    const item = (menus[menus.length - 1] as Electron.Menu).getMenuItemById(itemId);
    if (item === null) throw new Error(`no ${itemId}`);
    if (!item.enabled) throw new Error(`${itemId} is off`);
    const win = BaseWindow.getAllWindows()[0] as Electron.BrowserWindow;
    const role = item.role?.toLowerCase();
    const contents = win.webContents as unknown as Record<string, () => void>;
    const method = { copy: "copy", cut: "cut", paste: "paste", selectall: "selectAll", undo: "undo", redo: "redo" }[role ?? ""];
    if (method === undefined) item.click(undefined, win, win.webContents);
    else (contents[method] as () => void).call(win.webContents);
  }, id);
}

async function screenshots(page: Page, testInfo: TestInfo): Promise<void> {
  const dir = process.env.SELECTION_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `selection-health-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("right-click → Copy on a folder's full path copies it; right-click → Paste puts it in a field; the Copy control copies the full value", async ({}, testInfo) => {
  const page = await open();
  await captureMenus(app as ElectronApplication);
  const electronApp = app as ElectronApplication;

  // The app menu: Edit carries the copy and paste roles.
  const editRoles = await electronApp.evaluate(({ Menu }) => {
    const edit = Menu.getApplicationMenu()?.items.find((i) => i.label === "Edit");
    return edit?.submenu?.items.map((i) => i.role).filter((r) => r !== undefined && r !== null) ?? [];
  });
  expect(editRoles).toEqual(expect.arrayContaining(["undo", "redo", "cut", "copy", "paste", "selectall"]));

  await page.getByRole("button", { name: "System health" }).click();
  await page.getByTestId("health-measure").click();
  const row = page.getByTestId("health-storage-row").first();
  const folder = row.getByTitle(FOLDER);
  await expect(folder).toBeVisible();
  expect(await folder.evaluate((e) => e.scrollWidth > e.clientWidth), "the path is cut on screen").toBe(true);

  // Select the whole path as the owner would (a triple-click), then right-click it.
  await folder.click({ clickCount: 3 });
  expect((await page.evaluate(() => window.getSelection()?.toString() ?? "")).trim()).toBe(FOLDER);
  await folder.click({ button: "right" });
  expect(await lastMenu(electronApp, 1)).toEqual(["copy:on", "-", "selectAll:on"]);
  await electronApp.evaluate(({ clipboard }) => clipboard.writeText(""));
  await clickItem(electronApp, "copy");
  await expect.poll(() => electronApp.evaluate(async ({ clipboard }) => (await clipboard.readText()).trim())).toBe(FOLDER);

  // Right-click → Paste into a field: the command palette's.
  await page.keyboard.press("Meta+k");
  const field = page.getByTestId("command-palette").locator("input");
  await expect(field).toBeVisible();
  await field.click({ button: "right" });
  // An empty field: only Paste is on (the clipboard holds the path; there is nothing to cut, copy or select).
  expect(await lastMenu(electronApp, 2)).toEqual(["undo:off", "redo:off", "-", "cut:off", "copy:off", "paste:on", "-", "selectAll:off"]);
  await clickItem(electronApp, "paste");
  await expect(field).toHaveValue(FOLDER);
  // The first Esc clears the palette's query, the second closes it.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("command-palette")).toHaveCount(0);

  // The Copy control beside the path copies the full path, not its visible part.
  await electronApp.evaluate(({ clipboard }) => clipboard.writeText(""));
  await row.hover();
  const copy = row.getByRole("button", { name: "Copy path" });
  await expect(copy).toBeVisible();
  await copy.click();
  await expect(row.getByRole("button", { name: "Copied" })).toBeVisible();
  await expect.poll(() => electronApp.evaluate(async ({ clipboard }) => clipboard.readText())).toBe(FOLDER);

  // Right-click a web link → Copy Link Address: the item runs main.ts's own `copyLink`, which awaits the clipboard.
  const LINK = "https://github.com/vikashruhilgit/loomwright-studio/pull/1";
  await page.evaluate((href) => {
    const link = document.createElement("a");
    link.id = "selection-link";
    link.href = href;
    link.textContent = "PR #1";
    document.querySelector("main")?.appendChild(link);
  }, LINK);
  await page.locator("#selection-link").click({ button: "right" });
  expect((await lastMenu(electronApp, 3)).slice(0, 2)).toEqual(["copy-link:on", "-"]);
  await electronApp.evaluate(async ({ clipboard }) => clipboard.writeText(""));
  await clickItem(electronApp, "copy-link");
  await expect.poll(() => electronApp.evaluate(async ({ clipboard }) => clipboard.readText())).toBe(LINK);
  await page.evaluate(() => document.getElementById("selection-link")?.remove());

  await row.hover();
  await screenshots(page, testInfo);
});
