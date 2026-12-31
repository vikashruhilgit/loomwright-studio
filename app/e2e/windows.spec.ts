// Studio on Windows (D238), in the built app: Windows' own buttons over the title bar, the tray that outlives the
// window, links handed to the one Studio that runs, the keys, and the Talk page. These run on Windows only, on GitHub's
// machine (`.github/workflows/windows.yml`). The contrast test runs everywhere: Playwright gives any computer's page a
// contrast theme. Run `npm run build` first.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import type { HealthReading } from "../src/api/contract";
import { TRAY_SEAM_ENV, TRAY_SEAM_GLOBAL } from "../src/screens/menubar/state";
import { contrastRows } from "./contrast";
import { APP_DIR, launchApp, processEnv } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { menubarKernel, menubarRoutes } from "./fixtures/menubar";
import { phase7ExitFixture } from "./fixtures/phase-7-exit";

const LINK = "loomwright-studio://notifications/7";

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;

test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  await fixture?.close();
  fixture = undefined;
});

const profile = (): string => mkdtempSync(join(tmpdir(), "studio-e2e-windows-"));

/** The menu bar's kernel, whose notification 7 is about a waiting approval, with the tray's seam on. */
async function launch(options: { readonly profile?: string; readonly args?: readonly string[] } = {}): Promise<{ launched: ElectronApplication; page: Page; env: Readonly<Record<string, string>> }> {
  fixture = await startFixtureKernel({ routes: menubarRoutes(menubarKernel()) });
  const env = { ...fixture.env, STUDIO_APP_PREFS_DIR: profile(), STUDIO_APP_FAKE_OS: "1", [TRAY_SEAM_ENV]: "1" };
  const launched = await launchApp(env, options.profile, [], options.args);
  app = launched;
  const page = await launched.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  return { launched, page, env };
}

/** Starts Studio again on the same profile, as Windows does for a link, and answers how that second one ended. */
function startAgain(env: Readonly<Record<string, string>>, userData: string, args: readonly string[]): Promise<number | null> {
  const electron = createRequire(import.meta.url)("electron") as unknown as string;
  const second = spawn(electron, [`--user-data-dir=${userData}`, APP_DIR, ...args], { env: { ...processEnv(), ...env }, stdio: "ignore" });
  return new Promise((resolve, reject) => {
    second.once("error", reject);
    second.once("exit", resolve);
  });
}

const windowCount = (launched: ElectronApplication): Promise<number> => launched.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length);

async function trayClick(launched: ElectronApplication, id: string): Promise<void> {
  await launched.evaluate(
    (_electron, [key, item]) => (globalThis as unknown as Record<string, { click(id: string): Promise<void> }>)[key as string]?.click(item as string),
    [TRAY_SEAM_GLOBAL, id] as const,
  );
}

test.describe("on Windows", () => {
  test.skip(process.platform !== "win32", "Windows' own window, tray and links");

  test("Windows' buttons sit over the title bar, clear of Studio's own, and nothing is see-through", async () => {
    const { launched, page } = await launch();
    for (const [theme, ground] of [["light", "rgb(245, 245, 248)"], ["dark", "rgb(22, 22, 28)"]] as const) {
      await launched.evaluate(({ nativeTheme }, source) => void (nativeTheme.themeSource = source), theme);
      // Playwright holds a page in light until told otherwise.
      await page.emulateMedia({ colorScheme: null });
      await expect.poll(() => page.getByTestId("sidebar").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(ground);
    }
    const bar = await page.evaluate(() => {
      const overlay = (navigator as unknown as { windowControlsOverlay: { visible: boolean; getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay;
      const area = overlay.getTitlebarAreaRect();
      const parts = [...document.querySelectorAll(".titlebar button, .titlebar a, .titlebar input")].map((el) => el.getBoundingClientRect().right);
      return { visible: overlay.visible, end: area.right, height: area.height, width: window.innerWidth, parts, title: document.querySelector(".titlebar")?.getBoundingClientRect().height };
    });
    expect(bar.visible).toBe(true);
    expect(bar.width - bar.end).toBeGreaterThan(100);
    expect(bar.height).toBeGreaterThanOrEqual((bar.title ?? 0) - 1);
    expect(Math.max(0, ...bar.parts)).toBeLessThanOrEqual(bar.end);
    expect(await launched.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.isMenuBarVisible())).toBe(false);

    const devtools = await page.context().newCDPSession(page);
    await devtools.send("DOM.enable");
    await devtools.send("CSS.enable");
    const { root } = await devtools.send("DOM.getDocument");
    const { nodeId } = await devtools.send("DOM.querySelector", { nodeId: root.nodeId, selector: ".nav-item" });
    const { fonts } = await devtools.send("CSS.getPlatformFontsForNode", { nodeId });
    expect(fonts.map((font) => font.familyName).join()).toMatch(/^Segoe UI/);
  });

  test("a second start hands its link to the first, which opens the page, and ends", async () => {
    const userData = profile();
    const { launched, page, env } = await launch({ profile: userData });
    await launched.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.minimize());
    expect(await startAgain(env, userData, [LINK])).toBe(0);
    await expect(page.getByTestId("screen-approvals")).toBeVisible();
    expect(await windowCount(launched)).toBe(1);
    await expect.poll(() => launched.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.isMinimized())).toBe(false);
  });

  test("the first start opens its own link", async () => {
    const { launched, page } = await launch({ args: [LINK] });
    await expect(page.getByTestId("screen-approvals")).toBeVisible();
    expect(await windowCount(launched)).toBe(1);
  });

  test("closing the window keeps the tray, which opens it again and quits the app", async () => {
    const { launched, page } = await launch();
    await page.close();
    await expect.poll(() => windowCount(launched)).toBe(0);
    const next = launched.waitForEvent("window");
    await trayClick(launched, "open");
    await expect((await next).getByTestId("sidebar")).toBeVisible();
    expect(await windowCount(launched)).toBe(1);

    await (await next).close();
    await expect.poll(() => windowCount(launched)).toBe(0);
    const ended = new Promise((resolve) => launched.process().once("exit", resolve));
    // The app may end before it answers the press.
    await trayClick(launched, "quit").catch(() => undefined);
    await ended;
    app = undefined;
  });

  test("Ctrl opens the screens and the palette, and stays with the text in a field", async () => {
    const { page } = await launch();
    for (const [key, id] of [["2", "team"], ["3", "approvals"], ["6", "tasks"], [",", "settings"], ["1", "chat"]] as const) {
      await page.keyboard.press(`Control+${key}`);
      await expect(page.getByTestId(`screen-${id}`)).toBeVisible();
    }
    await page.keyboard.press("Control+k");
    const input = page.getByRole("textbox", { name: "Command" });
    await expect(input).toBeFocused();
    await page.keyboard.type("team");
    await page.keyboard.press("Control+a");
    await page.keyboard.type("x");
    await expect(input).toHaveValue("x");
  });

  test("System health shows the PC and Studio's Linux apart, wide and narrow, and reads in a contrast theme", async ({}, info) => {
    const at = "2026-12-28T10:00:00.000Z";
    const health: HealthReading = {
      schema_version: 1,
      at,
      source: "kernel",
      fallback_reason: null,
      loomwright: { status: "ok", version: "19.3.0", machine_health: false, hold: false, message: null },
      load: { one: 2.4, five: 2, fifteen: 1 },
      cpus: 8,
      memory: { total_mb: 8192, use: null, free_mb: 1200, available_mb: 5120, pressure: null, swap_used_mb: 0, swap_total_mb: 2048 },
      disks: [{ mount: "/", holds: ["home", "root", "tmp"], free_mb: 977_028, total_mb: 1_031_018, used_mb: 12_288 }],
      processes: [],
      processes_note: null,
      admission: null,
      warnings: [],
      computer: { at, cpu_percent: 23, memory_total_mb: 16_384, memory_free_mb: 5_000, memory_low: false, disks: [{ name: "C:", free_mb: 92_000, total_mb: 486_000 }] },
    };
    fixture = await startFixtureKernel({ routes: { ...menubarRoutes(menubarKernel()), "GET /health": { status: 200, body: { health } } } as never });
    app = await launchApp({ ...fixture.env, STUDIO_APP_PREFS_DIR: profile(), STUDIO_APP_FAKE_OS: "1" });
    const page = await app.firstWindow();
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await page.evaluate(() => void (window.location.hash = "#/health"));
    const pc = page.getByRole("region", { name: "This PC" });
    const linux = page.getByRole("region", { name: "Studio's Linux", exact: true });
    await expect(pc.getByRole("meter", { name: "This PC's memory" })).toHaveAttribute("aria-valuetext", "11.1 GB of 16 GB used. Windows says: fine");
    await expect(pc).toContainText("89.8 GB free");
    await expect(linux.getByRole("meter", { name: "Memory" })).toHaveAttribute("aria-valuetext", "3.0 GB of 8 GB used. 5 GB free to use");
    await expect(linux).toContainText("Disk used");
    await expect(page.getByTestId("health-screen")).not.toContainText(/\bMac\b|macOS/);
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const [name, width, forcedColors] of [["wide", 1280, "none"], ["narrow", 800, "none"], ["contrast", 1280, "active"]] as const) {
      await page.setViewportSize({ width, height: 1400 });
      await page.emulateMedia({ forcedColors, reducedMotion: "reduce" });
      expect(await page.evaluate(() => [...document.querySelectorAll(".health, .health-stat, .health-dial-words")].filter((e) => e.scrollWidth > e.clientWidth + 1).length), `nothing is cut off, ${name}`).toBe(0);
      await page.screenshot({ path: info.outputPath(`health-${name}.png`) });
    }
  });

  test("Settings says talking isn't there yet, and no screen offers it", async () => {
    const { page } = await launch();
    await expect(page.getByRole("button", { name: /talk/i })).toHaveCount(0);
    await page.evaluate(() => void (window.location.hash = "#/settings/talk"));
    const section = page.getByTestId("settings-talk-not-yet");
    await expect(section).toContainText("Studio can't talk on Windows yet.");
    await expect(section.getByRole("button")).toHaveCount(0);
    await expect(page.getByTestId("screen-settings")).not.toContainText(/Mac|macOS|System Settings/);
  });
});

const SCREENS = ["chat", "team", "approvals", "sessions", "integrations", "tasks", "loomwright", "automations", "automations/playbooks", "automations/schedules", "automations/history", "memory", "budget", "settings"] as const;

/** The two tabs of Automations (D326) keep the test ids they had as screens. */
const PART_IDS: Readonly<Record<string, string>> = { "automations/playbooks": "playbooks", "automations/schedules": "schedules" };

/** Every focus stop's ring on the shown screen, against what is behind it, for at most `stops` presses of Tab. */
async function rings(page: Page, stops: number): Promise<{ readonly name: string; readonly width: number; readonly style: string }[]> {
  const found: { name: string; width: number; style: string }[] = [];
  for (let i = 0; i < stops; i += 1) {
    await page.keyboard.press("Tab");
    found.push(
      await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const style = getComputedStyle(el);
        return { name: `${el.tagName}.${el.className} ${(el.getAttribute("aria-label") ?? el.textContent ?? "").slice(0, 30)}`, width: Number.parseFloat(style.outlineWidth), style: style.outlineStyle };
      }),
    );
  }
  return found.filter((one) => !one.name.startsWith("BODY"));
}

for (const scheme of ["light", "dark"] as const) {
  test(`with a ${scheme} contrast theme every screen's words and focus ring can be seen`, async ({}, info) => {
    test.setTimeout(180_000);
    const exit = phase7ExitFixture();
    fixture = await startFixtureKernel({ routes: exit.routes });
    exit.attach(fixture);
    app = await launchApp({ ...fixture.env, STUDIO_APP_PREFS_DIR: profile(), STUDIO_APP_FAKE_OS: "1" });
    const page = await app.firstWindow();
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await page.emulateMedia({ forcedColors: "active", colorScheme: scheme, reducedMotion: "reduce" });
    for (const id of SCREENS) {
      await page.evaluate((hash) => void (window.location.hash = hash), `#/${id}`);
      await expect(page.getByTestId(id === "automations/history" ? "automations-history" : `screen-${PART_IDS[id] ?? id}`)).toBeVisible();
      await page.waitForTimeout(300);
      await page.screenshot({ path: info.outputPath(`${id.replace("/", "-")}.png`) });
      // Every element with words of its own that is on screen and in use.
      await page.evaluate(() => {
        for (const el of document.querySelectorAll("[data-words]")) el.removeAttribute("data-words");
        for (const el of document.querySelectorAll<HTMLElement>("body *")) {
          const own = [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "");
          if (own && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.closest(":disabled, [aria-disabled='true'], svg") === null) el.setAttribute("data-words", "");
        }
      });
      const rows = await contrastRows(page, "[data-words]");
      expect(rows.length).toBeGreaterThan(12);
      expect.soft(rows.filter((row) => row.ratio < 4.5), `words on ${id}`).toEqual([]);
      const seen = await rings(page, 30);
      expect.soft(seen.filter((one) => one.width < 2 || one.style !== "solid"), `focus on ${id}`).toEqual([]);
    }
  });
}
