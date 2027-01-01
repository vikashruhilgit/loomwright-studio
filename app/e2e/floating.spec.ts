// Wright above other apps (D323) as each computer's own window system treats it: over another app that keeps the keyboard, away
// while Studio is in front and over an app that fills the screen, dragged, made small, used with the keyboard, and at rest, where
// it may take next to nothing. A real mouse and keyboard, so only on GitHub's machines. The microphone is a stand-in.
//
// `FLOATING_REST_SECONDS`: how long the rest is measured, 60 unless said. `FLOATING_PICTURES`: a folder for pictures of it.
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import type { StudioBridge } from "../src/api/contract";
import { TRAY_SEAM_ENV, TRAY_SEAM_GLOBAL } from "../src/screens/menubar/state";
import type { TraySeam } from "../src/screens/menubar/state";
import { APP_DIR, launchApp, openPlainWindow } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { menubarKernel, menubarRoutes } from "./fixtures/menubar";
import { hasRealInput, realInput } from "./real-input";
import type { RealInput, Spot } from "./real-input";

test.skip(!hasRealInput || process.platform === "win32", "It uses the real mouse and keyboard, so only GitHub's machines run it. Studio can't talk on Windows.");

const MAC = process.platform === "darwin";
const REST_MS = Number(process.env.FLOATING_REST_SECONDS ?? 60) * 1_000;
const PICTURES = process.env.FLOATING_PICTURES;

interface Said {
  readonly text: string;
  readonly active: boolean;
  readonly key: boolean;
  readonly full: boolean;
  /** The middle of its text field. */
  readonly at: Spot;
  readonly seen?: readonly number[];
  readonly fonts?: boolean;
}
/** The app the owner works in: on a Mac an app of its own, elsewhere a plain window. */
interface OtherApp {
  readonly front: () => Promise<void>;
  /** Whether the keyboard is still its own. */
  readonly hasKeys: () => Promise<boolean>;
  readonly said: () => Said;
  readonly tell: (line: string) => void;
  readonly end: () => void;
}

let app: ElectronApplication;
let kernel: FixtureKernel;
let input: RealInput;
let other: OtherApp;
let studio: Page;
/** Studio's own window. By its number: the other app's may be as wide, and Electron lists windows in no fixed order. */
let studioId = 0;
let dir = "";

function macApp(): OtherApp {
  const tool = join(dir, "other-app");
  execFileSync("swiftc", [join(APP_DIR, "e2e", "mac-other-app.swift"), "-o", tool], { timeout: 180_000 });
  const started: ChildProcess = spawn(tool, { stdio: ["pipe", "pipe", "inherit"] });
  let said: Said = { text: "", active: false, key: false, full: false, at: [0, 0] };
  createInterface({ input: started.stdout! }).on("line", (line) => void (said = JSON.parse(line) as Said));
  const tell = (line: string): void => void started.stdin?.write(`${line}\n`);
  return {
    front: async () => {
      await expect.poll(() => (tell("front"), said.active && said.key), { intervals: [500] }).toBe(true);
    },
    hasKeys: async () => said.active && said.key,
    said: () => said,
    tell,
    end: () => void started.kill("SIGKILL"),
  };
}

async function plainApp(): Promise<OtherApp> {
  const id = await openPlainWindow(app);
  const hasKeys = () => app.evaluate(({ BaseWindow }, which) => BaseWindow.fromId(which)?.isFocused() ?? false, id);
  return {
    front: async () => {
      await app.evaluate(({ BaseWindow }, which) => {
        const window = BaseWindow.fromId(which);
        window?.setBounds({ x: 60, y: 80, width: 900, height: 600 });
        window?.focus();
      }, id);
      await expect.poll(hasKeys).toBe(true);
    },
    hasKeys,
    said: () => ({ text: "", active: true, key: true, full: false, at: [0, 0] }),
    tell: () => undefined,
    end: () => undefined,
  };
}

/** The floating window's id. It is the only one that is called Wright. */
const floatId = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith("/floating.html"))?.id);
const shows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith("/floating.html"))?.isVisible() ?? false);
const bounds = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith("/floating.html"))?.getBounds() ?? { x: 0, y: 0, width: 0, height: 0 });
const float = async (): Promise<Page> => {
  await expect.poll(() => app.windows().some((p) => p.url().endsWith("/floating.html"))).toBe(true);
  return app.windows().find((p) => p.url().endsWith("/floating.html"))!;
};
const spot = async (page: Page, name: string): Promise<Spot> => {
  const box = await page.getByRole("button", { name, exact: true }).boundingBox();
  const at = await bounds();
  if (box === null) throw new Error(`no ${name}`);
  return [Math.round(at.x + box.x + box.width / 2), Math.round(at.y + box.y + box.height / 2)];
};
const hears = (...lines: object[]): void => appendFileSync(join(dir, "talk-fake.jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
const tray = (id: string) => app.evaluate((_e, [key, which]) => (globalThis as unknown as Record<string, TraySeam>)[key as string]?.click(which as string), [TRAY_SEAM_GLOBAL, id]);
const lines = () => app.evaluate((_e, key) => (globalThis as unknown as Record<string, TraySeam>)[key]?.model().items.filter((i) => i.id.startsWith("floating")).map((i) => i.label), TRAY_SEAM_GLOBAL);
/** Asked again until it is: macOS doesn't always let an app come to the front at once. */
const studioInFront = (): Promise<void> =>
  expect.poll(() => app.evaluate(({ app: electron, BaseWindow }, id) => {
    const window = BaseWindow.fromId(id);
    if (process.platform === "darwin" ? electron.isActive() : window?.isFocused()) return true;
    window?.show();
    electron.focus({ steal: true });
    window?.focus();
    return false;
  }, studioId), { intervals: [300], timeout: 10_000 }).toBe(true);
const set = (patch: object) => studio.evaluate((p) => (window as unknown as { api: StudioBridge }).api.floating?.set(p), patch);

test.describe.configure({ timeout: 180_000 + 2 * REST_MS });
test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-floating-"));
  writeFileSync(join(dir, "microphone-fake.json"), JSON.stringify({ status: "granted" }));
  input = realInput();
  kernel = await startFixtureKernel({ routes: menubarRoutes(menubarKernel()) });
  app = await launchApp({ ...kernel.env, STUDIO_APP_PREFS_DIR: dir, STUDIO_APP_FAKE_OS: "1", [TRAY_SEAM_ENV]: "1" }, join(dir, "profile"));
  studio = await app.firstWindow();
  await expect(studio.getByTestId("sidebar")).toBeVisible();
  studioId = await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.id ?? 0);
  other = MAC ? macApp() : await plainApp();
  await studioInFront();
});
test.afterEach(async () => {
  other.end();
  await app.close().catch(() => undefined);
  await kernel.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function talks(): Promise<void> {
  await studio.getByRole("button", { name: "Start talk", exact: true }).click();
  await expect(studio.getByTestId("talk-strip")).toContainText("Listening");
}
/** A talk is on, the setting too, and the owner is in the other app. */
async function floats(): Promise<Page> {
  await set({ on: true });
  await talks();
  await expect.poll(shows).toBe(false);
  await other.front();
  await expect.poll(shows).toBe(true);
  const page = await float();
  await expect(page.getByRole("status")).toHaveText("Listening");
  return page;
}
async function picture(name: string, page: Page): Promise<void> {
  if (PICTURES === undefined) return;
  mkdirSync(PICTURES, { recursive: true });
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(PICTURES, `${name}-page.png`), omitBackground: true });
  const { x, y, width, height } = await bounds();
  const around = [x - 60, y - 60, width + 120, height + 120].map(Math.round);
  // What is really on the screen, with the system's shadow. Not every machine lets a program take one.
  try {
    if (MAC) execFileSync("screencapture", ["-x", "-R", around.join(","), join(PICTURES, `${name}-screen.png`)], { timeout: 20_000 });
  } catch {
    console.log("no picture of the screen");
  }
}

test("it is there only during a talk, with the setting on, while another app is in front", async () => {
  await talks();
  await other.front();
  await studio.waitForTimeout(1_000);
  expect(await floatId()).toBeUndefined();
  expect(await lines()).toEqual([]);
  await studioInFront();
  await set({ on: true });
  await other.front();
  await expect.poll(shows).toBe(true);
  expect(await other.hasKeys()).toBe(true);
  await studioInFront();
  await expect.poll(shows).toBe(false);
  await other.front();
  await expect.poll(shows).toBe(true);

  // Hidden, it stays away for this talk, and the talk goes on.
  await tray("floating");
  await expect.poll(floatId).toBeUndefined();
  expect(await lines()).toEqual(["Show floating Wright"]);
  await expect(studio.getByTestId("talk-strip")).toContainText("Listening");
  await tray("floating");
  await expect.poll(shows).toBe(true);
  const page = await float();
  await input.click(await spot(page, "End talk"));
  await expect.poll(floatId).toBeUndefined();
  await expect(studio.getByTestId("talk-strip")).toHaveCount(0);
  expect(await other.hasKeys()).toBe(true);
});

test("a click works at once and leaves the keyboard where it was; Go back to Studio brings Studio", async () => {
  const page = await floats();
  hears({ t: "level", n: 4 }, { t: "live", text: "What finished since lunch?" });
  await expect(page.locator("p")).toContainText("What finished since lunch?");
  await picture("hears", page);
  await input.click(await spot(page, "Mute"));
  await expect(page.getByRole("button", { name: "Unmute" })).toBeVisible();
  await expect(studio.getByRole("button", { name: "Unmute" })).toBeAttached();
  expect(await other.hasKeys()).toBe(true);
  if (MAC) {
    await input.key("a");
    await expect.poll(() => other.said().text).toBe("a");
  }
  // The pointer is over it now, although another app is in front.
  await expect.poll(() => page.locator(".floating-tools").evaluate((e) => getComputedStyle(e).opacity)).toBe("1");
  await picture("muted-pointed-at", page);

  await input.click(await spot(page, "Make it small"));
  await expect(page.getByRole("button", { name: "Open Wright: muted" })).toBeVisible();
  await expect.poll(async () => (await bounds()).width).toBe(62);
  await picture("small", page);
  await input.click(await spot(page, "Open Wright: muted"));
  await expect(page.getByRole("button", { name: "Unmute" })).toBeVisible();
  expect(await other.hasKeys()).toBe(true);
  await input.click(await spot(page, "Go back to Studio"));
  await expect.poll(shows).toBe(false);
  await expect.poll(other.hasKeys).toBe(false);
  await expect(studio.getByRole("button", { name: "Unmute" })).toBeVisible();
});

test("it is dragged and stays there, and the app in front keeps the keyboard", async () => {
  const page = await floats();
  const from = await bounds();
  const [x, y] = [from.x + 80, from.y + 44];
  await input.drag([x, y], [x - 180, y - 120]);
  await expect.poll(async () => {
    const at = await bounds();
    return [at.x - from.x, at.y - from.y];
  }).toEqual([-180, -120]);
  expect(await other.hasKeys()).toBe(true);
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("");
});

test("with the keyboard, from the menu, and back with Esc", async () => {
  test.skip(!MAC, "Studio talks only on a Mac, and the window manager here gives such a window no keys.");
  const page = await floats();
  await tray("floating-keys");
  await expect(page.getByRole("button", { name: "Mute" })).toBeFocused();
  // The app in front stays the one in front, so nothing of Studio comes up.
  expect(await shows()).toBe(true);
  await input.key("Space");
  await expect(page.getByRole("button", { name: "Unmute" })).toBeVisible();
  await input.key("Tab");
  await expect(page.getByRole("button", { name: "End talk" })).toBeFocused();
  await input.key("Escape");
  await expect.poll(other.hasKeys).toBe(true);
  expect(await shows()).toBe(true);
  await input.key("b");
  await expect.poll(() => other.said().text).toBe("b");

  // Or by a click into the other app.
  await tray("floating-keys");
  await expect.poll(other.hasKeys).toBe(false);
  await input.click(other.said().at);
  await expect.poll(other.hasKeys).toBe(true);
  await input.key("b");
  await expect.poll(() => other.said().text).toHaveLength(2);
  expect(await shows()).toBe(true);
  await expect(page.locator("main")).not.toHaveAttribute("data-keys");
});

test("it stays away from an app that fills the screen", async () => {
  test.skip(!MAC, "Only macOS gives such an app a desktop of its own.");
  await floats();
  const pid = await app.evaluate(() => process.pid);
  const seen = async (): Promise<boolean> => {
    other.tell(`seen ${pid}`);
    await studio.waitForTimeout(300);
    return other.said().seen?.includes(366) ?? false;
  };
  await expect.poll(seen).toBe(true);
  other.tell("full");
  await expect.poll(() => other.said().full, { timeout: 15_000 }).toBe(true);
  await studio.waitForTimeout(2_000);
  expect(await seen()).toBe(false);
  other.tell("window");
  await expect.poll(() => other.said().full, { timeout: 15_000 }).toBe(false);
  await expect.poll(seen, { timeout: 10_000 }).toBe(true);
});

interface TraceEvent {
  readonly name: string;
  readonly ph: string;
  readonly pid: number;
  readonly ts: number;
  readonly args?: { readonly elementCount?: number; readonly data?: { readonly reason?: string } };
}
/**
 * What a page drew by itself, and how often it laid its words anew because the computer's fonts changed. A Mac tells every app of
 * that at any moment (a font it fetched, or one that was installed), and each page then draws once, whoever wrote it. Only such a
 * frame is set apart: Chromium names the fonts as its reason, no element got another look, and each step came once.
 */
function drawn(events: readonly TraceEvent[], pid: number): { readonly own: string[]; readonly forFonts: number } {
  const frames: TraceEvent[][] = [[]];
  for (const event of events.filter((e) => e.pid === pid).sort((a, b) => a.ts - b.ts)) {
    if (event.name === "AnimationFrame" && event.ph === "b") frames.push([]);
    frames.at(-1)?.push(event);
  }
  const own: string[] = [];
  let forFonts = 0;
  for (const frame of frames) {
    const steps = frame.filter((e) => ["Paint", "Commit", "Layerize", "UpdateLayoutTree"].includes(e.name));
    const names = steps.map((e) => e.name);
    const fonts = frame.some((e) => e.name === "LayoutInvalidationTracking" && e.args?.data?.reason === "Fonts changed");
    const looks = steps.filter((e) => e.name === "UpdateLayoutTree" && e.args?.elementCount !== 0);
    if (fonts && looks.length === 0 && new Set(names).size === names.length) forFonts += 1;
    else own.push(...names);
  }
  return { own, forFonts };
}

test("at rest it draws nothing and takes next to nothing", async () => {
  // Or the quiet talk goes on hold while it is measured.
  await studio.evaluate(() => (window as unknown as { api: StudioBridge }).api.talk?.setLimits({ quiet: null }));
  await talks();
  await other.front();
  await studio.waitForTimeout(8_000);
  /** Each of the app's processes: its CPU seconds so far, and its memory in MB. */
  const now = async () => {
    const own = await app.evaluate(({ app: electron, BrowserWindow }) => ({
      all: electron.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, cpu: m.cpu.cumulativeCPUUsage ?? 0 })),
      float: BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith("/floating.html"))?.webContents.getOSProcessId(),
    }));
    const mb = (pid: number): number => {
      if (MAC) {
        // What Activity Monitor calls the memory of a process.
        const text = execFileSync("footprint", ["-p", String(pid), "-f", "bytes"], { encoding: "utf8", timeout: 30_000 });
        return Number(/Footprint: (\d+) B/i.exec(text)?.[1] ?? Number.NaN) / 1_048_576;
      }
      const text = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
      return Number(/^Pss:\s+(\d+) kB/m.exec(text)?.[1]) / 1_024;
    };
    return { float: own.float, all: own.all.map((m) => ({ ...m, mb: mb(m.pid) })) };
  };
  type Now = Awaited<ReturnType<typeof now>>;
  const total = (n: Now, what: "cpu" | "mb") => n.all.reduce((sum, m) => sum + m[what], 0);

  const without = await now();
  await studio.waitForTimeout(REST_MS / 2);
  const stillWithout = await now();
  await set({ on: true });
  await expect.poll(shows).toBe(true);
  const page = await float();
  await expect(page.getByRole("status")).toHaveText("Listening");
  await studio.waitForTimeout(8_000);

  const start = await now();
  await studio.waitForTimeout(REST_MS);
  const end = await now();
  const own = (n: Now) => n.all.find((m) => m.pid === n.float);
  const cpu = (((own(end)?.cpu ?? Number.NaN) - (own(start)?.cpu ?? 0)) / (REST_MS / 1_000)) * 100;
  const wholeCpu = ((total(end, "cpu") - total(start, "cpu")) / (REST_MS / 1_000)) * 100;
  const wholeBefore = ((total(stillWithout, "cpu") - total(without, "cpu")) / (REST_MS / 2_000)) * 100;
  const memory = total(end, "mb") - total(stillWithout, "mb");

  // How often it draws, on its own: the recording itself takes some CPU. Meanwhile the Mac gets a font, which shows that the one
  // drawing it asks for is known from the window's own.
  const recorded = app.evaluate(async ({ contentTracing }, ms) => {
    await contentTracing.startRecording({ included_categories: ["devtools.timeline", "disabled-by-default-devtools.timeline.invalidationTracking"], excluded_categories: ["*"] });
    await new Promise((done) => setTimeout(done, ms));
    return contentTracing.stopRecording();
  }, 10_000);
  if (MAC) {
    await studio.waitForTimeout(4_000);
    copyFileSync("/System/Library/Fonts/Supplemental/Andale Mono.ttf", join(dir, "added.ttf"));
    other.tell(`fonts ${join(dir, "added.ttf")}`);
    await expect.poll(() => other.said().fonts).toBe(true);
  }
  const trace = await recorded;
  const { traceEvents: events } = JSON.parse(readFileSync(trace, "utf8")) as { traceEvents: TraceEvent[] };
  const { own: paints, forFonts } = drawn(events, end.float ?? 0);
  rmSync(trace, { force: true });

  const figures = { seconds: REST_MS / 1_000, ownCpuPercent: cpu, wholeAppCpuPercent: wholeCpu, wholeAppCpuPercentWithout: wholeBefore, moreMemoryMb: memory, ownMemoryMb: own(end)?.mb, paintsIn10Seconds: paints, drawnForFonts: forFonts, eventsInTheRecording: events.length, processes: end.all };
  console.log(`floating at rest: ${JSON.stringify(figures)}`);
  if (PICTURES !== undefined) {
    mkdirSync(PICTURES, { recursive: true });
    writeFileSync(join(PICTURES, "rest.json"), `${JSON.stringify(figures, null, 2)}\n`);
  }
  expect(paints).toEqual([]);
  if (MAC) expect(forFonts).toBeGreaterThan(0);
  // 0.05 to 0.10 on GitHub's Mac, by how busy it is: 30 to 60 ms in a minute.
  expect(cpu).toBeLessThan(0.2);
  expect(memory).toBeLessThan(60);
});
