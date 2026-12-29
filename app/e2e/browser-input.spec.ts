// The page of a browser task in Studio's window (D230), with a real mouse and keyboard: nothing the owner does reaches the page,
// while Studio's own buttons, the keyboard, the task's scrolling and what Studio lays over the page work. A system may show the page only once this passes there
// (`PROVEN_ON` in electron/browser/hands-off.ts).
//
// It moves the pointer and brings the window to the front, so it runs only on GitHub's machines, in a step of its own.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import type { StudioBrowser } from "../electron/browser/browser";
import { BROWSER_TEST_ENV, BROWSER_TEST_HANDLE } from "../electron/browser/test-seam";
import type { BrowserTestSetup } from "../electron/browser/test-seam";
import { REAL_INPUT_ENV } from "../electron/hidden-window";
import { APP_DIR, launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { browserScene } from "./fixtures/browser-page";
import type { BrowserScene } from "./fixtures/browser-page";

const MAC = process.platform === "darwin";
test.skip(process.env[REAL_INPUT_ENV] !== "1" || process.env.GITHUB_ACTIONS !== "true", "It uses the real mouse and keyboard, so only GitHub's machines run it.");

const PAGE = `<!doctype html><title>A page</title><body style="margin:0;height:6000px"><a href="/next">Next</a>
<input id="q" style="position:fixed;left:0;top:0;width:100%;height:100%;opacity:0.1"><script>window.n = {};
for (const kind of ["wheel", "scroll", "mousemove", "mousedown", "click", "contextmenu", "keydown", "input"]) addEventListener(kind, () => (n[kind] = (n[kind] || 0) + 1), true)</script>`;

let server: Server;
let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;
let dir = "";
let scene: BrowserScene = "working";
const stopped: string[] = [];

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-real-input-"));
  if (MAC) execFileSync("swiftc", [join(APP_DIR, "e2e", "mac-input.swift"), "-o", join(dir, "input")]);
  server = createServer((_req, res) => res.writeHead(200, { "Content-Type": "text/html" }).end(PAGE));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
test.afterAll(async () => {
  await app?.close();
  await kernel?.close();
  server?.close();
  if (dir !== "") rmSync(dir, { recursive: true, force: true });
});

type Spot = readonly [x: number, y: number];
const run = (...args: (string | number)[]): void => void execFileSync(MAC ? join(dir, "input") : "xdotool", args.map(String), { stdio: ["ignore", "ignore", "inherit"] });
const input = {
  click: ([x, y]: Spot): void => (MAC ? run("click", x, y) : run("mousemove", x, y, "click", 1)),
  right: ([x, y]: Spot): void => (MAC ? run("right", x, y) : run("mousemove", x, y, "click", 3)),
  wheel: ([x, y]: Spot): void => (MAC ? run("wheel", x, y) : run("mousemove", x, y, "click", "--repeat", 5, "--delay", 40, 5)),
  letterA: (): void => (MAC ? run("key", 0) : run("key", "a")),
};

test("the owner's hands never reach the page, and Studio keeps the keyboard", async () => {
  test.setTimeout(120_000);
  const { port } = server.address() as AddressInfo;
  kernel = await startFixtureKernel({
    routes: {
      "GET /browser/tasks": () => ({ status: 200, body: browserScene(scene).tasks }),
      "GET /browser/tasks/:id": () => ({ status: 200, body: browserScene(scene).task }),
      "GET /agents": () => ({ status: 200, body: browserScene(scene).agents }),
      "GET /agents/:id/edit": ({ params }) => ({ status: 200, body: browserScene(scene).edit(params.id ?? "") }),
      "POST /browser/tasks/:id/stop": ({ params }) => {
        stopped.push(params.id ?? "");
        scene = "stopped";
        return { status: 200, body: { stopped: true } };
      },
    },
  });
  const setup: BrowserTestSetup = { hosts: { "site.test": port }, allow: ["site.test"], showAnywhere: true };
  app = await launchApp({ ...kernel.env, [BROWSER_TEST_ENV]: JSON.stringify(setup) }, join(dir, "profile"));
  const launched = app;
  const studio: Page = await launched.firstWindow();
  await expect(studio.getByTestId("sidebar")).toBeVisible();
  await studio.evaluate(() => void (window.location.hash = "#/browser"));
  await expect(studio.getByTestId("browser-row")).toBeVisible();
  await launched.evaluate(async ({ app: electron, BaseWindow }) => {
    const window = BaseWindow.getAllWindows()[0];
    window?.setBounds({ x: 60, y: 60, width: 1000, height: 700 });
    window?.show();
    window?.moveTop();
    electron.focus({ steal: true });
    window?.focus();
  });
  await expect.poll(() => launched.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.isFocused())).toBe(true);

  type Method = "open" | "read" | "scroll" | "follow" | "state";
  const browser = <T,>(method: Method, ...args: string[]): Promise<T> =>
    launched.evaluate((_electron, [handle, name, rest]) => (globalThis as unknown as Record<string, Record<string, (...a: string[]) => unknown>>)[handle]?.[name]?.(...rest) as never, [BROWSER_TEST_HANDLE, method, args] as const);
  const inPage = <T,>(code: string): Promise<T> =>
    launched.evaluate(({ webContents }, script) => webContents.getAllWebContents().find((c) => c.getURL().includes("site.test"))?.executeJavaScript(script) as never, code);
  const shown = async (): Promise<boolean> => (await browser<ReturnType<StudioBrowser["state"]>>("state")).shown;
  const spotOf = async (what: Locator): Promise<Spot> => {
    const box = await what.boundingBox();
    if (box === null) throw new Error("not on screen");
    const at = await launched.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.getContentBounds());
    return [Math.round((at?.x ?? 0) + box.x + box.width / 2), Math.round((at?.y ?? 0) + box.y + box.height / 2)];
  };
  const row = studio.getByTestId("browser-row");
  const place = studio.getByTestId("browser-live");
  const ignore = (on: boolean): Promise<void> =>
    launched.evaluate(async ({ webContents }, flag) => void (await webContents.getAllWebContents().find((c) => c.getURL().includes("site.test"))?.debugger.sendCommand("Input.setIgnoreInputEvents", { ignore: flag })), on);
  /** Wheel, click, a key and a right-click over the page. Answers what the page noticed. */
  const poke = async (): Promise<{ noticed: Record<string, number>; top: number }> => {
    await inPage("scrollTo(0, 0); 0");
    await studio.waitForTimeout(300);
    await inPage("n = {}; 0");
    const spot = await spotOf(place);
    input.wheel(spot);
    await studio.waitForTimeout(500);
    const top = await inPage<number>("scrollY");
    input.click(spot);
    await studio.waitForTimeout(300);
    input.letterA();
    input.right(spot);
    await studio.waitForTimeout(500);
    return { noticed: await inPage("n"), top };
  };

  expect(await browser("open", "http://site.test/")).toMatchObject({ ok: true });
  expect(await shown()).toBe(false);
  input.click(await spotOf(row.getByRole("button", { name: "Show it" })));
  await expect.poll(shown).toBe(true);

  // Nothing arrives, on this page and on the next one.
  expect(await poke()).toEqual({ noticed: {}, top: 0 });
  await browser("read");
  expect(await browser("follow", "link-1")).toMatchObject({ ok: true });
  expect(await poke()).toEqual({ noticed: {}, top: 0 });
  // The task's own scrolling does.
  expect(await browser("scroll", "down")).toMatchObject({ ok: true });
  expect(await inPage<number>("scrollY")).toBeGreaterThan(0);

  // They are Studio's, the keyboard too, at once and every time: Studio lies above the page.
  const inStudio = (): Promise<Record<string, number>> => studio.evaluate(() => (window as unknown as { got: Record<string, number> }).got);
  await studio.evaluate(() => {
    const got: Record<string, number> = ((window as unknown as { got: object }).got = {});
    for (const kind of ["wheel", "mousedown", "keydown"]) window.addEventListener(kind, () => (got[kind] = (got[kind] ?? 0) + 1), true);
  });
  for (let tries = 1; tries <= 5; tries += 1) {
    input.click(await spotOf(place));
    input.letterA();
    await expect.poll(async () => (await inStudio()).keydown).toBe(tries);
  }

  // Also with Chromium's own switch off, so neither lock leans on the other.
  await ignore(false);
  expect(await poke()).toEqual({ noticed: {}, top: 0 });
  await ignore(true);
  expect(await inStudio()).toMatchObject({ wheel: expect.any(Number), mousedown: expect.any(Number) });

  // What Studio lays over the page takes real clicks, and the page stays where it is below it.
  await studio.keyboard.press("ControlOrMeta+k");
  const palette = studio.getByRole("dialog");
  await expect(palette).toBeVisible();
  expect(await shown()).toBe(true);
  input.click(await spotOf(palette.getByRole("option", { name: /^Team/ })));
  await expect(studio.getByTestId("screen-team")).toBeVisible();
  await expect.poll(shown).toBe(false);
  await studio.evaluate(() => void (window.location.hash = "#/browser"));
  await expect.poll(shown).toBe(true);

  // Studio's row takes real clicks while the page is there.
  input.click(await spotOf(row.getByRole("button", { name: "What it did" })));
  await expect.poll(shown).toBe(false);
  await expect(studio.getByRole("region", { name: "What it did" })).toBeVisible();
  input.click(await spotOf(row.getByRole("button", { name: "What it did" })));
  await expect.poll(shown).toBe(true);
  input.click(await spotOf(row.getByRole("button", { name: "Move to background" })));
  await expect.poll(shown).toBe(false);
  input.click(await spotOf(row.getByRole("button", { name: "Show it" })));
  await expect.poll(shown).toBe(true);
  input.click(await spotOf(row.getByRole("button", { name: "Stop" })));
  await expect.poll(() => stopped).toEqual(["7"]);
  await expect.poll(shown).toBe(false);
});
