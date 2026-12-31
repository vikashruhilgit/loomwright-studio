// Failures that used to be silent, or said something untrue (D240), in the real window: a kill switch that went on without
// stopping everything, an app setting and a voice that could not be written to disk, words Wright's kernel refused in a
// talk, a connect whose answer never came, and pages that could not be read. `STUDIO_EVIDENCE=1` also writes the pictures to
// `docs/evidence/honest-errors/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { chatThreadsFixture } from "./fixtures/chat-threads";
import { menubarKernel, menubarRoutes } from "./fixtures/menubar";
import { liveScene, runsRoutes } from "./fixtures/runs";
import { settingsFixture } from "./fixtures/settings";

const EVIDENCE = fileURLToPath(new URL("../../docs/evidence/honest-errors/", import.meta.url));
let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;

test.describe.configure({ timeout: 120_000 });
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  kernel = undefined;
});

async function shots(page: Page, name: string, outputDir: string): Promise<void> {
  const evidence = process.env.STUDIO_EVIDENCE === "1";
  if (evidence) mkdirSync(EVIDENCE, { recursive: true });
  // No tooltip over the words.
  await page.mouse.move(0, 0);
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(evidence ? EVIDENCE : outputDir, `${name}-${theme}.png`), animations: "disabled" });
  }
}

/** How far the icon is from the last word, at the line's own width and squeezed to many others: beside it, on the same row. */
async function iconAfterLastWord(line: Locator): Promise<string[]> {
  return line.evaluate((el) => {
    const icon = el.querySelector<HTMLElement>(":scope > .failure-info");
    const words = el.firstElementChild;
    if (icon === null || words === null) return ["no icon"];
    const texts = document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
    let last: Node | null = null;
    while (texts.nextNode() !== null) if ((texts.currentNode.textContent ?? "").trim() !== "") last = texts.currentNode;
    if (last === null) return ["no words"];
    const range = document.createRange();
    range.setStart(last, (last.textContent ?? "").trimEnd().length - 1);
    range.setEnd(last, (last.textContent ?? "").trimEnd().length);
    const box = el as HTMLElement;
    const wrong: string[] = [];
    for (const width of ["", ...Array.from({ length: 60 }, (_, i) => `${120 + i * 5}px`)]) {
      box.style.width = width;
      const word = range.getBoundingClientRect();
      const at = icon.getBoundingClientRect();
      const gap = at.left - word.right;
      const off = Math.abs((at.top + at.bottom) / 2 - (word.top + word.bottom) / 2);
      const hit = document.elementFromPoint((at.left + at.right) / 2, (at.top + at.bottom) / 2);
      if (gap < 0 || gap > 8 || off > 4 || at.width < 20 || at.height < 20 || (hit !== null && !icon.contains(hit))) wrong.push(`${width === "" ? "its own width" : width}: gap ${gap}, off ${off}, ${at.width}x${at.height}, on top ${hit?.className ?? "nothing"}`);
    }
    box.style.width = "";
    return wrong;
  });
}

test("a kill switch that is on but could not stop a lane says which, and why a press away", async ({}, testInfo) => {
  const state = menubarKernel();
  const routes = menubarRoutes(state);
  const engage = routes["POST /stop-all"] as (req: never) => unknown;
  const kept: unknown[] = [];
  const lanes = [{ parent_run_id: "automate-2026-12-28-091500", lanes: [{ lane: "L1", outcome: "removed", detail: "removed" }, { lane: "L2", outcome: "term_sent", detail: "its _lane-run wrapper was sent TERM and still runs" }] }];
  kernel = await startFixtureKernel({
    routes: {
      ...routes,
      // Chat opens first: its thread is read, so the only failure is the switch's.
      "GET /threads/:agent": () => ({ status: 200, body: { items: [], next_before: null, pending_approvals: [] } }),
      "POST /stop-all": (req: never) => (engage(req), { status: 200, body: { engaged: true, sessions: [{ id: 41, status: "stopped" }], lanes } }),
      "POST /app/failures": (req: { body: unknown }) => (kept.push(req.body), { status: 200, body: { recorded: true } }),
    },
  } as unknown as Parameters<typeof startFixtureKernel>[0]);
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/menubar"));
  const panel = page.getByTestId("screen-menubar");
  await page.getByRole("button", { name: "Kill switch…" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Engage kill switch" }).click();
  await expect(panel).toHaveAttribute("data-state", "killed");
  const line = panel.getByTestId("menubar-failure");
  await expect(line).toHaveText("The kill switch is on, but something may still be running. Studio couldn't confirm that lane L2 of run automate-2026-12-28-091500 stopped. Look at Sessions and Lanes.");
  await panel.getByRole("button", { name: "Show the actual error" }).click();
  await expect(panel.getByTestId("failure-details")).toContainText("still runs");
  await expect.poll(() => kept).toEqual([expect.objectContaining({ action: "The kill switch", code: "not_all_stopped", happened: "unknown" })]);
  await shots(page, "kill-switch-left-a-lane", testInfo.outputDir);
  await panel.getByRole("button", { name: "Resume" }).click();
  await expect(line).toHaveCount(0);
});

test("a theme that can't be written to disk says so under its row, and is saved once it can be", async ({}, testInfo) => {
  const fx = settingsFixture();
  kernel = await startFixtureKernel(fx.options);
  fx.attach(kernel);
  // A file where the folder should be: every write to it fails, as on a full or read-only disk.
  mkdirSync(testInfo.outputDir, { recursive: true });
  const prefsDir = join(testInfo.outputDir, "prefs");
  writeFileSync(prefsDir, "");
  app = await launchApp({ ...kernel.env, STUDIO_APP_PREFS_DIR: prefsDir, STUDIO_APP_FAKE_OS: "1" });
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/settings/mac"));
  await page.getByTestId("settings-theme-dark").click();
  const line = page.getByTestId("settings-not-saved");
  await expect(line).toHaveText("The theme changed, but Studio couldn't save it. It may go back when Studio starts again.");
  await expect(page.getByTestId("settings-theme-dark")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Show the actual error" }).click();
  await expect(page.getByTestId("failure-details")).toContainText("not_saved");
  await expect(page.getByTestId("failure-details")).not.toContainText(prefsDir);
  await shots(page, "setting-not-saved", testInfo.outputDir);

  rmSync(prefsDir);
  await page.getByTestId("settings-theme-dark").click();
  await expect(line).toHaveCount(0);
});

test("a voice that can't be saved goes back to the one that is kept, and says so", async ({}, testInfo) => {
  const fx = settingsFixture();
  kernel = await startFixtureKernel(fx.options);
  fx.attach(kernel);
  const prefsDir = join(testInfo.outputDir, "prefs");
  mkdirSync(prefsDir, { recursive: true });
  app = await launchApp({ ...kernel.env, STUDIO_APP_PREFS_DIR: prefsDir, STUDIO_APP_FAKE_OS: "1" });
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/settings"));
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Talk" }).click();
  const picker = page.getByRole("combobox", { name: "Voice" });
  await expect(picker).toHaveValue("Rishi");
  // A folder where the file should be: the choice can't be written.
  mkdirSync(join(prefsDir, "voice.json", "taken"), { recursive: true });
  await picker.selectOption({ label: "Aman" });
  const line = page.getByTestId("settings-talk-note");
  await expect(line).toHaveText("That change wasn't saved. Try again.");
  await expect(picker).toHaveValue("Rishi");
  await page.getByRole("button", { name: "Show the actual error" }).click();
  await expect(page.getByTestId("failure-details")).toContainText("not_saved");
  await expect(page.getByTestId("failure-details")).not.toContainText(prefsDir);
  await shots(page, "voice-not-saved", testInfo.outputDir);

  rmSync(join(prefsDir, "voice.json"), { recursive: true });
  await picker.selectOption({ label: "Aman" });
  await expect(line).toHaveCount(0);
  await expect(picker).toHaveValue("Aman (English (India))");
});

test("words the kernel refuses in a talk are said as refused, once", async ({}, testInfo) => {
  let asked = 0;
  const chat = chatThreadsFixture();
  kernel = await startFixtureKernel({
    ...chat.options,
    routes: { ...chat.options.routes, "POST /ask": () => ((asked += 1), { status: 409, body: { error: "settings_invalid" } }) },
  } as unknown as Parameters<typeof startFixtureKernel>[0]);
  const prefsDir = join(testInfo.outputDir, "prefs");
  mkdirSync(prefsDir, { recursive: true });
  writeFileSync(join(prefsDir, "microphone-fake.json"), JSON.stringify({ status: "granted" }));
  app = await launchApp({ ...kernel.env, STUDIO_APP_PREFS_DIR: prefsDir, STUDIO_APP_FAKE_OS: "1" });
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.getByRole("button", { name: "Start talk", exact: true }).click();
  // The strip is there while the microphone still opens, and nothing written before it is open is heard.
  await expect(page.getByTestId("talk-strip")).toContainText("Listening");
  appendFileSync(join(prefsDir, "talk-fake.jsonl"), `${JSON.stringify({ t: "turn", text: "What is running?" })}\n`);
  const panel = page.getByTestId("talk-problem");
  await expect(panel).toContainText("The kernel refused, so nothing was sent. Your words wait in the message box.");
  expect(asked).toBe(1);
  await panel.getByRole("button", { name: "Show the actual error" }).click();
  await expect(panel.getByTestId("failure-details")).toContainText("settings_invalid");
  await shots(page, "talk-refused", testInfo.outputDir);
});

test("a connect whose answer never comes says the kernel took too long, not that it was out of reach", async ({}, testInfo) => {
  const fx = settingsFixture();
  kernel = await startFixtureKernel({
    ...fx.options,
    routes: {
      ...fx.options.routes,
      "GET /connectors": { status: 200, body: { connectors: [], mcp_connections: [] } },
      "POST /connectors/mcp/:kind/connect": () => new Promise(() => undefined),
      "POST /connectors/mcp/:kind/connect/cancel": { status: 200, body: { cancelled: true } },
      "POST /connectors/github/app/setup": { status: 500, body: { error: "internal" } },
    },
  } as unknown as Parameters<typeof startFixtureKernel>[0]);
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/integrations"));
  await page.getByRole("button", { name: "Connect ClickUp" }).click();
  await page.getByTestId("integrations-mcp-connect").click();
  const refused = page.getByTestId("integrations-mcp-refused");
  await expect(refused).toContainText("The kernel took too long to answer, so Studio can't tell if that worked. ClickUp's page never opened, so nothing is connected yet.", { timeout: 20_000 });
  await refused.getByRole("button", { name: "Show the actual error" }).click();
  await expect(refused.getByTestId("failure-details")).toContainText("timeout");
  await shots(page, "connect-no-answer", testInfo.outputDir);

  // GitHub's own setup: the kernel failed before GitHub was asked, so GitHub isn't blamed.
  await page.reload();
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  await page.getByTestId("integrations-connect").click();
  await page.getByTestId("integrations-choice-app").click();
  const outcome = page.getByTestId("integrations-app-outcome");
  await expect(outcome).toContainText("Something failed inside the kernel, so Studio can't tell if that worked. GitHub's page never opened, so nothing was connected.");
  await expect(outcome).not.toContainText("GitHub didn't finish");
  await shots(page, "github-setup-not-started", testInfo.outputDir);
});

test("Loomwright pages that can't be read say why in plain words, with the actual error a press away and kept once", async ({}, testInfo) => {
  const at = "GET /loomwright/workspaces/:id";
  const broken = { status: 500, body: { error: "read_failed", message: "The report timed out." } };
  const refused = { status: 409, body: { error: "run_state_unreadable", message: "Loomwright's run files can't be read." } };
  const kept: { action: string }[] = [];
  const scene = runsRoutes(liveScene());
  const unread = ["merge-mode", "wave-mode", "risk-paths", "append-files", "cleanup-mode", "lane-default", "merge-overlap/policy", "item-refresh"].map((path) => [`${at}/${path}`, broken] as const);
  kernel = await startFixtureKernel({
    routes: {
      ...scene,
      ...Object.fromEntries(unread),
      [`${at}/automate-runs`]: refused,
      "GET /automate/run-queue": broken,
      "GET /automate/lane-limit": broken,
      "GET /automate/lane-watchdog": broken,
      "GET /loomwright/machine-watch": broken,
      "POST /app/failures": (req: { body: { action: string } }) => (kept.push(req.body), { status: 200, body: { ok: true } }),
    },
  } as unknown as Parameters<typeof startFixtureKernel>[0]);
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1000 });
  const go = (hash: string): Promise<void> => page.evaluate((h) => void (window.location.hash = h), hash);

  await go("#/loomwright/1/runs");
  const runs = page.getByTestId("loomwright-automate-runs-state");
  await expect(runs).toContainText("This project's runs can't be read right now. Loomwright's run files can't be read.");
  await runs.getByRole("button", { name: "Show the actual error" }).click();
  await expect(runs.getByTestId("failure-details")).toContainText("run_state_unreadable (status 409)");
  await expect(runs.getByTestId("failure-details")).toContainText("Nothing was read");
  // Read again: what was opened stays open, and it is the same failure.
  await page.getByTestId("loomwright-runs-retry").click();
  await page.waitForTimeout(500);
  await expect(runs.getByTestId("failure-details")).toBeVisible();
  await shots(page, "runs-not-read", testInfo.outputDir);
  expect(kept.filter((k) => k.action === "Read the project's runs")).toHaveLength(1);

  await go("#/loomwright/1/run-settings");
  const merge = page.getByTestId("loomwright-settings-merge-state");
  await expect(merge).toContainText("so don't assume they wait for you. Something failed inside the kernel.");
  await expect(page.getByTestId("screen-loomwright")).not.toContainText(/GET |status 500|read_failed/);
  await page.locator(".failure-line", { has: merge }).getByRole("button", { name: "Show the actual error" }).click();
  await expect(page.getByTestId("failure-details")).toContainText("The report timed out.");
  await shots(page, "project-settings-not-read", testInfo.outputDir);

  await go("#/loomwright");
  await expect(page.getByTestId("loomwright-lane-limit-state")).toHaveText("The lane limit can't be read: something failed inside the kernel.");
  await page.getByTestId("loomwright-lane-limit-state").scrollIntoViewIfNeeded();
  await shots(page, "machine-settings-not-read", testInfo.outputDir);
});

test("every screen that can't be read says why in plain words, with the actual error a press away", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const inside = { status: 500, body: { error: "store_unreadable", message: "the kernel could not read its store" } };
  const refused = { status: 409, body: { error: "health_busy", message: "Another check is still running." } };
  const kept: { request?: string }[] = [];
  // Each page, the read it stands on, the part that says so, and its picture.
  const screens = [
    ["#/tasks", "GET /tasks", "tasks-error", "tasks-not-read"],
    ["#/sessions", "GET /sessions", "sessions-error", undefined],
    ["#/approvals", "GET /approvals", "approvals-error", undefined],
    ["#/team", "GET /agents", "team-error", "team-not-read"],
    ["#/automations/playbooks", "GET /playbooks", "playbooks-error", undefined],
    ["#/automations/schedules", "GET /schedule", "schedules-error", undefined],
    ["#/budget", "GET /budget/usage", "budget-error", undefined],
    ["#/memory", "GET /memory", "memory-error", undefined],
    ["#/settings", "GET /settings", "settings-error", undefined],
    ["#/integrations", "GET /connectors", "integrations-read-error", "integrations-not-read"],
    ["#/health", "GET /health", "health-problem", "health-not-read"],
    ["#/chat", "GET /threads/:agent", "chat-error", "thread-not-read"],
    // Last: without the kernel's state the window's band speaks for the other screens.
    ["#/menubar", "GET /status", "screen-menubar", "menubar-not-read"],
  ] as const;
  let stateFails = false;
  const status = menubarRoutes(menubarKernel())["GET /status"];
  kernel = await startFixtureKernel({
    routes: {
      ...Object.fromEntries(screens.map(([, route]) => [route, route === "GET /health" ? refused : inside])),
      ...(status === undefined ? {} : { "GET /status": (req: never) => (stateFails ? inside : typeof status === "function" ? (status as (r: never) => unknown)(req) : status) }),
      "POST /app/failures": (req: { body: { request?: string } }) => (kept.push(req.body), { status: 200, body: { ok: true } }),
    },
  } as unknown as Parameters<typeof startFixtureKernel>[0]);
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1000 });

  for (const [hash, route, testId, picture] of screens) {
    await page.evaluate((h) => void (window.location.hash = h), hash);
    if (route === "GET /status") {
      stateFails = true;
      await page.reload();
    }
    const part = page.getByTestId(testId).first();
    await expect(part, hash).toContainText(route === "GET /health" ? "Another check is still running." : /something failed inside the kernel\./i);
    await expect(part, hash).not.toContainText(/GET \/|\b(500|409)\b|store_unreadable|health_busy/);
    const line = page.locator(".failure-line").filter({ hasText: route === "GET /health" ? "Another check" : "omething failed inside the kernel" }).first();
    // The icon follows the last word (System health's stands beside its red box), also in a narrow window, and works by keyboard.
    if (route !== "GET /health") {
      expect(await iconAfterLastWord(line), hash).toEqual([]);
      await page.setViewportSize({ width: 900, height: 560 });
      expect(await iconAfterLastWord(line), `${hash}, narrow`).toEqual([]);
      if (hash === "#/tasks") await shots(page, "tasks-not-read-narrow", testInfo.outputDir);
      await page.setViewportSize({ width: 1280, height: 1000 });
    }
    const icon = line.getByRole("button", { name: "Show the actual error" }).first();
    await icon.focus();
    await page.keyboard.press("Enter");
    // So its tooltip doesn't cover the details in the picture.
    await icon.or(line.getByRole("button", { name: "Hide the actual error" })).first().blur();
    await expect(line.getByTestId("failure-details"), hash).toContainText(route);
    await expect(line.getByTestId("failure-details"), hash).toContainText("Nothing was read");
    if (picture !== undefined) await shots(page, picture, testInfo.outputDir);
  }
  for (const [, route] of screens) expect(kept.filter((k) => k.request === route), route).toHaveLength(1);
});

test("a kernel that answers its check with an error: the band says so with the actual error, not that it was out of reach", async ({}, testInfo) => {
  const kept: { request?: string }[] = [];
  let fails = true;
  const status = menubarRoutes(menubarKernel())["GET /status"];
  kernel = await startFixtureKernel({
    routes: {
      "GET /status": (req: never) => (fails ? { status: 500, body: { error: "store_unreadable", message: "the kernel could not read its store" } } : typeof status === "function" ? (status as (r: never) => unknown)(req) : status),
      "POST /app/failures": (req: { body: { request?: string } }) => (kept.push(req.body), { status: 200, body: { recorded: true } }),
    },
  } as unknown as Parameters<typeof startFixtureKernel>[0]);
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await page.evaluate(() => void (window.location.hash = "#/settings/shortcuts"));
  const band = page.getByTestId("kernel-unreachable-band");
  await expect(band).toContainText("Something failed inside the kernel. This window tries again on its own.");
  await expect(band).not.toContainText("reach");
  await expect(page.getByRole("status", { name: "Kernel: kernel error" })).toBeVisible();
  for (const [width, height] of [[900, 560], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    expect(await iconAfterLastWord(band.locator(".failure-line"))).toEqual([]);
  }
  await band.getByRole("button", { name: "Show the actual error" }).focus();
  await page.keyboard.press("Enter");
  await band.getByRole("button", { name: "Hide the actual error" }).blur();
  await expect(band.getByTestId("failure-details")).toContainText("store_unreadable (status 500)");
  await shots(page, "band-kernel-error", testInfo.outputDir);
  // Asked again and again, it is one failure.
  await page.waitForTimeout(4_000);
  await expect(band.getByTestId("failure-details")).toBeVisible();
  expect(kept.filter((k) => k.request === "GET /status")).toHaveLength(1);
  fails = false;
  await expect(band).toHaveCount(0, { timeout: 30_000 });
});

test("one read's connection breaks off while the kernel is there: its actual error opens and is kept; with the kernel gone the band alone speaks", async ({}, testInfo) => {
  const kept: { request?: string; code?: string }[] = [];
  kernel = await startFixtureKernel({
    routes: {
      "GET /tasks": { status: 0, body: null },
      "POST /app/failures": (req: { body: { request?: string } }) => (kept.push(req.body), { status: 200, body: { recorded: true } }),
    },
  } as unknown as Parameters<typeof startFixtureKernel>[0]);
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/tasks"));
  const part = page.getByTestId("tasks-error");
  await expect(part).toContainText(/the connection to the kernel broke off/i);
  await expect(page.getByTestId("kernel-unreachable-band")).toHaveCount(0);
  await part.getByRole("button", { name: "Show the actual error" }).click();
  await page.mouse.move(0, 0);
  await expect(part.getByTestId("failure-details")).toContainText("connection_dropped");
  await shots(page, "one-connection-dropped", testInfo.outputDir);
  await expect.poll(() => kept.filter((k) => k.request === "GET /tasks")).toEqual([expect.objectContaining({ code: "connection_dropped" })]);

  await kernel.stop();
  await expect(page.getByTestId("kernel-unreachable-band")).toContainText("Couldn't reach the kernel.");
  await expect(page.getByTestId("kernel-unreachable-band").getByTestId("failure-info")).toHaveCount(0);
  await expect(part.getByTestId("failure-info")).toHaveCount(0);
});
