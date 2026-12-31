// The owner's own tabs (D263) in the built app: open, type, go back, forward and reload, close; what is refused; and where the page
// lies. Every page is this test's own. The real mouse and keys are in `own-tabs-input.spec.ts`.
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { browserScene } from "./fixtures/browser-page";
import { startOwnPages } from "./fixtures/own-pages";
import type { OwnPages } from "./fixtures/own-pages";
import { SEEN, TEXT_PAGE } from "./fixtures/page-text";
import { fetchAhead } from "./fixtures/fetch-ahead";

const FORM = `<form method="post" action="/sent"><input name="q" value="1"></form>`;
/** What is typed stands on a colour of its own, so that it can be looked for in a picture; so does a part that is no field. */
const PARTS_PAGE = `<body style="margin:0;background:#fff;font:15px sans-serif" onpointerdown="window.pressed = 1" onpointermove="window.moved = 1"><section style="padding:20px;background:#eee"><button style="display:block;width:160px;height:40px;border:0;background:#00c800;color:#fff">Order it</button><textarea style="display:block;margin-top:20px;width:200px;height:40px;background:#ff00ff;color:#ff00ff">TYPED 77ab</textarea></section><h2 style="margin:50px 20px 0;height:30px">Below</h2>`;
/** A word in the very corner where Find's box lies, and one far down. */
const ASIDE_PAGE = `<body style="margin:0;font:15px sans-serif"><b style="position:absolute;top:20px;right:40px">lantern</b><p style="margin:3000px 0 1000px">far below</p>`;
/** Studio's own keys go by the Mac's, but for Windows. */
const FIND_KEYS = process.platform === "win32" ? "Control+f" : "Meta+f";
let app: ElectronApplication;
let kernel: FixtureKernel;
let pages: OwnPages;
let page: Page;
let dir = "";
let output = "";
/** What was sent to Wright. */
let asked: unknown[] = [];

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-own-tabs-"));
  output = "";
  asked = [];
  pages = await startOwnPages({ "/": "<h1>One</h1>", "/two": "<h1>Two</h1>", "/many": "<h1>Winter table</h1><p>See the table</p><p>Tables</p>", "/aside": ASIDE_PAGE, "/form": FORM, "/text": TEXT_PAGE, "/parts": PARTS_PAGE, "/sign-in": "<p>Welcome</p><form><input type=password></form>", "/sent": "Thank you" }, { "inside.test": ["10.0.0.7"] });
  const scene = browserScene("idle");
  kernel = await startFixtureKernel({
    routes: {
      "GET /browser/tasks": () => ({ status: 200, body: scene.tasks }),
      "GET /agents": () => ({ status: 200, body: scene.agents }),
      "GET /agents/:id/edit": ({ params }) => ({ status: 200, body: scene.edit(params.id ?? "") }),
      "POST /browser/read-page": ({ body }) => (asked.push(body), { status: 202, body: { task: 1, message: 1 } }),
      "POST /browser/read-parts": ({ body }) => (asked.push(body), { status: 202, body: { task: 1, message: 1 } }),
      "POST /browser/ask-wright": ({ body }) => (asked.push(body), { status: 202, body: { task: 1, message: 1 } }),
    },
  });
  app = await launchApp({ ...kernel.env, ...pages.env }, join(dir, "profile"), ["--unsafely-treat-insecure-origin-as-secure=http://one.test"]);
  app.process().stdout?.on("data", (chunk) => (output += String(chunk)));
  app.process().stderr?.on("data", (chunk) => (output += String(chunk)));
  page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/browser"));
});
test.afterEach(async () => {
  await app.close().catch(() => undefined);
  await kernel.close();
  await pages.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const list = () => page.getByRole("list", { name: "Tabs" });
const field = () => page.getByRole("textbox", { name: "Address or search" });
const box = () => page.getByTestId("own-page");
async function go(address: string): Promise<void> {
  await field().click();
  await field().fill(address);
  await field().press("Enter");
}
/** Runs a script in the owner's page. */
const inside = <T>(code: string): Promise<T> => app.evaluate(({ webContents }, script) => webContents.getAllWebContents().find((c) => c.getURL().startsWith("http"))?.executeJavaScript(script) as never, code);
/** Makes Studio itself larger or smaller, as its View menu does. */
async function zoom(factor: number): Promise<void> {
  const was = await page.evaluate(() => devicePixelRatio);
  const before = await app.evaluate(({ BaseWindow }, to) => {
    const { webContents } = BaseWindow.getAllWindows()[0] as Electron.BrowserWindow;
    const now = webContents.getZoomFactor();
    webContents.setZoomFactor(to);
    return now;
  }, factor);
  await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBeCloseTo((was * factor) / before, 2);
}
/** The views in Studio's window from the lowest: "page" for the owner's, "find" for the box of Find, with its rectangle. */
const views = (): Promise<{ readonly what: string; readonly at: { x: number; y: number; width: number; height: number } }[]> =>
  app.evaluate(({ BaseWindow }) =>
    (BaseWindow.getAllWindows()[0]?.contentView.children ?? []).map((view) => ({ what: /^http|find.html$/.exec((view as Electron.WebContentsView).webContents.getURL())?.[0].replace("http", "page").replace(".html", "") ?? "studio", at: view.getBounds() })),
  );
const order = async (): Promise<string[]> => (await views()).map((v) => v.what);

test("a tab: open it, type an address, go on, back, forward and reload, and close it", async () => {
  await page.getByTestId("browser-yourself").getByRole("button", { name: "New tab" }).click();
  await expect(field()).toBeFocused();
  await go("http://one.test/");
  await expect(list().getByRole("button", { name: "Page /", exact: true })).toBeVisible();
  await expect(box()).toHaveAttribute("data-there", "");
  await expect.poll(order).toEqual(["studio", "page"]);
  const place = await box().boundingBox();
  const at = (await views())[1]?.at;
  for (const side of ["x", "y", "width", "height"] as const) expect(Math.abs((at?.[side] ?? 0) - (place?.[side] ?? 0))).toBeLessThanOrEqual(1);

  await go("http://one.test/two");
  await expect(field()).toHaveValue("http://one.test/two");
  // After each step the tab says the page's name, and goes on saying it.
  const named = async (name: string): Promise<void> => {
    await expect(list().getByRole("button", { name, exact: true })).toBeVisible();
    await page.waitForTimeout(500);
    await expect(list().getByRole("button", { name, exact: true })).toBeVisible();
  };
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(field()).toHaveValue("http://one.test/");
  await named("Page /");
  await page.getByRole("button", { name: "Forward", exact: true }).click();
  await expect(field()).toHaveValue("http://one.test/two");
  await named("Page /two");
  const before = pages.asked.filter((a) => a === "GET one.test/two").length;
  await page.getByRole("button", { name: "Load again" }).click();
  await expect.poll(() => pages.asked.filter((a) => a === "GET one.test/two").length).toBe(before + 1);
  await named("Page /two");
  await go("http://one.test/no-title");
  await expect(field()).toHaveValue("http://one.test/no-title");
  await named("one.test");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await named("Page /two");

  await page.getByRole("button", { name: "Close Page /two" }).click();
  await expect(page.getByTestId("browser-row")).toBeVisible();
  await expect.poll(order).toEqual(["studio"]);
  await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => !c.getURL().endsWith("find.html")).length)).toBe(1);
});

test("a page keeps its place under a dialog of Studio's, and leaves with the screen", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/");
  await expect.poll(order).toEqual(["studio", "page"]);
  await page.getByRole("button", { name: "Command palette", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Command" })).toBeVisible();
  await expect.poll(order).toEqual(["page", "studio"]);
  await page.keyboard.press("Escape");
  // The keyboard is back on the button, whose tip lies over the page until the owner goes on.
  await box().click();
  await expect.poll(order).toEqual(["studio", "page"]);
  await page.evaluate(() => void (window.location.hash = "#/team"));
  await expect.poll(order).toEqual(["studio"]);
  await page.evaluate(() => void (window.location.hash = "#/browser"));
  await expect.poll(order).toEqual(["studio", "page"]);
  expect(pages.asked.filter((a) => a === "GET one.test/")).toHaveLength(1);
});

test("Stop ends a page that never comes and one that never ends, says so where there is none, and loads nothing again", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/never");
  const stop = page.getByRole("button", { name: "Stop loading" });
  const times = (path: string): number => pages.asked.filter((one) => one.endsWith(path)).length;
  await expect.poll(() => times("/never")).toBe(1);
  // Twice, as an owner in a hurry does: "Load again" comes to the same place.
  await stop.dblclick();
  await expect(page.getByTestId("own-trouble")).toContainText("You stopped this page");
  await page.waitForTimeout(700);
  expect(times("/never")).toBe(1);

  await go("http://one.test/endless");
  // Not asked of the page itself: Electron runs no script in one that is still loading.
  await expect(list()).toContainText("Endless");
  await stop.click();
  await expect(page.getByRole("button", { name: "Load again" })).toBeVisible();
  // What had come of it stays.
  await expect(box()).toHaveAttribute("data-there", "");
  expect(await inside<string>("document.querySelector('h1')?.textContent ?? ''")).toBe("Begins");
  await go("http://one.test/two");
  await expect.poll(() => inside<string>("document.querySelector('h1')?.textContent ?? ''")).toBe("Two");
});

test("the network, and other names for this computer, can't be opened, and no page leads here", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  for (const address of [`192.168.1.1:${pages.port}`, `http://app.localhost:${pages.port}/`, `http://0.0.0.0:${pages.port}/`, `127.0.0.2:${pages.port}`, "http://inside.test/", "http://one.test/to-this-computer"]) {
    await go(address);
    await expect(page.getByTestId("own-trouble")).toContainText(address.endsWith("/to-this-computer") ? "This page tried to open 127.0.0.1:9 on your" : "or your own network");
    // The line can still be the last address's. One that was looked up first stays in the field, and typing before it is there adds to it.
    if (address.includes(".test/")) await expect(field()).toHaveValue(address);
  }
  await go("http://one.test/");
  await expect(box()).toHaveAttribute("data-there", "");
  // From the page itself: a link, a request in the background and a frame.
  const here = `http://127.0.0.1:${pages.port}/secret`;
  expect(await inside(`fetch(${JSON.stringify(here)}, { mode: "no-cors" }).then(() => "reached", () => "refused")`)).toBe("refused");
  await inside(`{ const f = document.createElement("iframe"); f.src = ${JSON.stringify(here)}; document.body.append(f); } 1`);
  // Nor by fetching ahead.
  await inside(`{
    const s = document.createElement("script"); s.type = "speculationrules";
    const urls = [${JSON.stringify(here)}, "http://one.test/ahead"];
    s.textContent = JSON.stringify({ prefetch: [{ source: "list", urls, eagerness: "immediate" }], prerender: [{ source: "list", urls, eagerness: "immediate" }] });
    document.head.append(s);
    for (const rel of ["prefetch", "preload", "prerender", "preconnect", "dns-prefetch"]) { const l = document.createElement("link"); l.rel = rel; l.as = "fetch"; l.href = ${JSON.stringify(here)}; document.head.append(l); }
  } 1`);
  expect(await fetchAhead(app, "/ahead-again", { blocked: true })).toBe("PrefetchFailedNetError");
  await page.waitForTimeout(1_500);
  expect(pages.asked.filter((a) => a.includes("127.0.0.1") || a.includes("secret") || a.includes("ahead"))).toEqual([]);
  await inside(`setTimeout(() => { location.href = ${JSON.stringify(here)} }, 0); 1`);
  await expect(page.getByTestId("own-note")).toContainText(`This page tried to open 127.0.0.1:${pages.port} on your`);
  await expect(field()).toHaveValue("http://one.test/");
  expect(pages.asked.filter((a) => a.includes("127.0.0.1") || a.includes("secret") || a.includes("localhost"))).toEqual([]);
  // The attempt is a real one: without Studio's block the page is fetched.
  expect(await fetchAhead(app, "/two", { blocked: false })).toBe("PrefetchSuccessfulButNotUsed");
  expect(pages.asked.filter((a) => a.includes("/two"))).toEqual(["GET one.test/two"]);
});

test("a page gets no permission, no window, no dialog, no download and no background worker; a form is not sent twice", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/form");
  await expect(box()).toHaveAttribute("data-there", "");
  expect(await inside("Notification.requestPermission()")).toBe("denied");
  expect(await inside("[typeof require, typeof window.api, window.open('http://two.test/') === null, (alert('x'), confirm('x'))]")).toEqual(["undefined", "undefined", true, false]);
  expect(await inside("[typeof showOpenFilePicker, typeof showSaveFilePicker, typeof showDirectoryPicker]")).toEqual(["undefined", "undefined", "undefined"]);
  expect(await inside("[document.pictureInPictureEnabled, typeof documentPictureInPicture]")).toEqual([false, "undefined"]);
  expect(await inside("navigator.serviceWorker.register('/worker.js').then(() => 'there', () => 'refused')")).toBe("refused");
  await expect(list().getByRole("listitem")).toHaveCount(3);
  // The window it wanted without a press waits for the owner's word. One line for each page until the owner does something in it.
  await expect(page.getByTestId("own-note")).toContainText("It leads to http://two.test");
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByTestId("own-note")).toHaveCount(0);
  await page.getByRole("button", { name: "Load again" }).click();
  await inside("setTimeout(() => { location.href = '/file' }, 0); 1");
  await expect(page.getByTestId("own-note")).toContainText("can't download files");
  await inside("setTimeout(() => document.forms[0].submit(), 0); 1");
  await expect(field()).toHaveValue("http://one.test/sent");
  await page.getByRole("button", { name: "Load again" }).click();
  await page.waitForTimeout(1_000);
  expect(pages.asked.filter((a) => a === "POST one.test/sent")).toHaveLength(1);
});

test("a window that was held back opens at the owner's word, in a tab beside the page", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/");
  await expect(box()).toHaveAttribute("data-there", "");
  await inside("window.open('/two') === null");
  await expect(page.getByTestId("own-note")).toContainText("This page wants to open a window. It leads to http://one.test");
  expect(pages.asked.filter((a) => a.includes("/two"))).toEqual([]);
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: "Open it" }).click();
  await expect(field()).toHaveValue("http://one.test/two");
  await expect(list().getByRole("button", { name: "Page /two", exact: true })).toHaveAttribute("aria-current", "true");
  expect(pages.asked.filter((a) => a.includes("/two"))).toEqual(["GET one.test/two"]);
});

test("a page that closes itself takes its tab along, a PDF is refused, and the next tab works", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/");
  await expect(box()).toHaveAttribute("data-there", "");
  await inside("setTimeout(() => window.close(), 0); 1");
  await expect(page.getByTestId("browser-row")).toBeVisible();
  await expect.poll(order).toEqual(["studio"]);
  // For half a second Studio takes no click: it could be the second one of two meant for the page.
  await page.waitForTimeout(700);
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/pdf");
  await expect(page.getByTestId("own-trouble")).toContainText("can't show PDF files");
  await go("http://one.test/packed");
  await expect(page.getByTestId("own-trouble")).toContainText("one.test/packed");
  await go("http://one.test/two");
  await expect(box()).toHaveAttribute("data-there", "");
});

test("Ask Wright sends the question and the address the owner was shown, by the press and not before", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/two?token=secret-77ab#part");
  await expect.poll(order).toEqual(["studio", "page"]);
  await page.getByRole("button", { name: "Ask Wright" }).click();
  // The page lies beneath while the pop-up is open, so no click for the one reaches the other.
  await expect.poll(order).toEqual(["page", "studio"]);
  await expect(page.getByTestId("ask-address")).toHaveText("http://one.test/two");
  await page.getByLabel("Your question about this page").fill("What is on it?");
  // The page moves on by itself meanwhile.
  await inside("history.pushState(0, '', '/moved-77ab'); 1");
  await expect(field()).toHaveValue("http://one.test/moved-77ab");
  const posts = (): string[] => kernel.requests.filter((request) => request.method !== "GET").map((request) => request.path);
  const before = posts();
  expect(before).not.toContain("/browser/ask-wright");
  await page.getByRole("button", { name: "Send the address" }).click();
  await expect(page.getByText("The answer comes in Chat.")).toBeVisible();
  expect(asked).toEqual([{ question: "What is on it?", address: "http://one.test/two", cut: true }]);
  expect(posts().slice(before.length)).toEqual(["/browser/ask-wright"]);
  await page.getByTestId("ask-popup").getByRole("button", { name: "Close" }).click();
  await expect.poll(order).toEqual(["studio", "page"]);
});

test("Let Wright read this page: the owner sees the text, and it goes by the press, without what is typed or hidden", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/text?token=secret-77ab");
  await expect.poll(order).toEqual(["studio", "page"]);
  await inside("document.querySelector('textarea').value = 'TYPED now'; 1");
  await page.getByRole("button", { name: "Ask Wright" }).click();
  const pick = page.getByRole("radio", { name: "Let Wright read this page" });
  await expect(pick).toBeEnabled();
  await expect(pick).not.toBeChecked();
  await page.getByRole("button", { name: "See the text" }).click();
  const shown = (await page.getByTestId("ask-text").textContent()) ?? "";
  expect(SEEN.length).toBeGreaterThan(15);
  expect(SEEN.filter((words) => !shown.includes(words))).toEqual([]);
  expect(shown.match(/(?:TYPED|HIDDEN|FRAME|CLOSED)[^\n]*/g)).toBeNull();
  // What the page says from now on doesn't count.
  await inside("document.body.prepend('LATER 77ab'); 1");
  await page.getByLabel("Your question about this page").fill("What is on it?");
  await pick.check();
  expect(asked).toEqual([]);
  expect(JSON.stringify(kernel.requests)).not.toContain("SEEN");
  await page.getByRole("button", { name: "Send the text" }).click();
  await expect(page.getByText("Wright reads the text now. The answer comes in Chat.")).toBeVisible();
  expect(asked).toEqual([{ question: "What is on it?", site: "one.test", text: shown, cut: false }]);
  expect(JSON.stringify(asked)).not.toContain("77ab");
  await page.getByTestId("ask-popup").getByRole("button", { name: "Close" }).click();
  await go("http://one.test/sign-in");
  // Until the new page is there, the one before it is asked about.
  await expect(async () => {
    await page.getByRole("button", { name: "Ask Wright" }).click();
    try {
      await expect(page.getByText("Not on this page: it has a password field.")).toBeVisible({ timeout: 1_000 });
    } catch (error) {
      await page.getByTestId("ask-popup").getByRole("button", { name: "Close" }).click();
      throw error;
    }
  }).toPass({ timeout: 10_000 });
  await expect(pick).toBeDisabled();
  await page.getByTestId("ask-popup").getByRole("button", { name: "Close" }).click();
});

/** How many points of a picture are green, have the colour of what was typed, that of the owner's blue, or those of Find's marks. */
const colours = (source: string): Promise<{ readonly width: number; readonly green: number; readonly typed: number; readonly drawn: number; readonly marked: number }> =>
  page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
    const pen = canvas.getContext("2d") as CanvasRenderingContext2D;
    pen.drawImage(image, 0, 0);
    const { data } = pen.getImageData(0, 0, canvas.width, canvas.height);
    const found = { width: image.width, green: 0, typed: 0, drawn: 0, marked: 0 };
    // A screen's own colours can shift them a little.
    for (let i = 0; i < data.length; i += 4) {
      const [r = 0, g = 0, b = 0] = data.subarray(i, i + 3);
      if (g > 150 && r < 130 && b < 90) found.green += 1;
      if (r > 170 && b > 170 && g < 110) found.typed += 1;
      if (r < 90 && g < 120 && b > 170) found.drawn += 1;
      if (r > 240 && g > 140 && b < 60) found.marked += 1;
    }
    return found;
  }, source);

test("Select and Measure: the page is held still with its field covered, learns nothing, and only what was added goes", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/parts?token=secret-77ab");
  await expect.poll(order).toEqual(["studio", "page"]);
  await expect.poll(() => inside<string>("document.querySelector('h2')?.textContent ?? ''")).toBe("Below");
  await page.getByRole("button", { name: "Select a part of the page" }).click();
  const picture = page.getByTestId("held-picture");
  await expect(picture).toBeVisible();
  await expect.poll(order).toEqual(["page", "studio"]);
  const whole = await colours((await picture.locator("img").getAttribute("src")) ?? "");
  expect(whole.green).toBeGreaterThan(4_000);
  expect(whole.typed).toBe(0);
  // One point of the picture for each of the window's, so that things lie where they lay.
  const [still, place] = [await picture.boundingBox(), await box().boundingBox()];
  expect(Math.abs(whole.width - (place?.width ?? 0))).toBeLessThanOrEqual(1);
  expect(Math.abs((still?.y ?? 0) - (place?.y ?? 0))).toBeLessThanOrEqual(1);

  // The section, beside its button; then the button.
  await picture.click({ position: { x: 300, y: 30 } });
  const card = page.getByTestId("held-card");
  await expect(card).toContainText("Section “Order it”");
  await card.getByRole("button", { name: "Add", exact: true }).click();
  await picture.click({ position: { x: 60, y: 40 } });
  await expect(card).toContainText("160 × 40 points");
  await page.getByLabel("Your note on this part").fill("Make it larger");
  await card.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("button", { name: "Measure" }).click();
  await picture.dragTo(picture, { sourcePosition: { x: 60, y: 40 }, targetPosition: { x: 60, y: 205 } });
  const gap = Number(/^\d+/.exec((await page.getByTestId("held-line").textContent()) ?? "")?.[0]);
  expect(gap).toBe(await inside<number>("Math.round(document.querySelector('h2').getBoundingClientRect().top - document.querySelector('button').getBoundingClientRect().bottom)"));
  await page.getByTestId("held-bar").getByRole("button", { name: "Add" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect.poll(order).toEqual(["studio", "page"]);
  expect(await inside("[window.pressed, window.moved].filter(Boolean).length")).toBe(0);
  expect(asked).toEqual([]);

  await page.getByRole("button", { name: "Ask Wright, 3 added" }).click();
  await page.getByLabel("Your question about this page").fill("Is it large enough?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Wright looks at it now. The answer comes in Chat.")).toBeVisible();
  const [sent] = asked as { readonly address: string; readonly parts: readonly { readonly kind: string; readonly text: string; readonly note: string; readonly picture: { readonly type: string; readonly data: string } }[]; readonly gaps: unknown }[];
  expect(asked).toHaveLength(1);
  expect(sent).toMatchObject({ address: "http://one.test/parts", parts: [{ kind: "section", text: "Order it", note: "" }, { kind: "button", text: "Order it", note: "Make it larger" }], gaps: [{ points: gap, way: "down" }] });
  for (const { picture: part } of sent?.parts ?? []) {
    const seen = await colours(`data:${part.type};base64,${part.data}`);
    expect(seen.green).toBeGreaterThan(4_000);
    expect(seen.typed).toBe(0);
  }
  expect(JSON.stringify(kernel.requests)).not.toMatch(/77ab|TYPED/);
  await page.getByTestId("ask-popup").getByRole("button", { name: "Close" }).click();
});

test("Select works in a Studio made larger, and makes no picture of a page with a frame it can't find", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/parts");
  await expect.poll(() => inside<string>("document.querySelector('h2')?.textContent ?? ''")).toBe("Below");
  const select = page.getByRole("button", { name: "Select a part of the page" });
  const picture = page.getByTestId("held-picture");
  await zoom(1.25);
  await select.click();
  await expect(picture).toBeVisible();
  await page.waitForTimeout(500);
  await expect(picture).toBeVisible();
  const whole = await colours((await picture.locator("img").getAttribute("src")) ?? "");
  expect(Math.abs(whole.width - ((await box().boundingBox())?.width ?? 0))).toBeLessThanOrEqual(1);
  expect(whole.green).toBeGreaterThan(2_000);
  expect(whole.typed).toBe(0);
  // In Studio's points: the button of 160 x 40 is smaller by as much as Studio is larger.
  await picture.click({ position: { x: 48, y: 32 } });
  await expect(page.getByTestId("held-card")).toContainText("Button “Order it”");
  await page.getByRole("button", { name: "Done" }).click();
  await zoom(1);

  await inside("{ const at = document.createElement('div'); document.body.append(at); at.attachShadow({ mode: 'closed' }).append(document.createElement('iframe')); } 1");
  await select.click();
  await expect(page.getByTestId("held-bar")).toContainText("Not now: Studio couldn't read this page.");
  await expect(picture).toHaveCount(0);
  await page.getByRole("button", { name: "Done" }).click();
  await expect.poll(order).toEqual(["studio", "page"]);
});

test("Draw: the picture that goes is the page with its field covered and the owner's marks on it", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/parts");
  await expect.poll(() => inside<string>("document.querySelector('h2')?.textContent ?? ''")).toBe("Below");
  await page.getByRole("button", { name: "Draw on a picture of the page" }).click();
  const sheet = page.getByTestId("draw-sheet");
  await expect(sheet).toBeVisible();
  await expect.poll(order).toEqual(["page", "studio"]);
  await page.getByRole("button", { name: "Blue" }).click();
  await page.getByRole("button", { name: "Box", exact: true }).click();
  await sheet.dragTo(sheet, { sourcePosition: { x: 300, y: 60 }, targetPosition: { x: 500, y: 160 } });
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await sheet.click({ position: { x: 320, y: 300 } });
  await page.keyboard.type("Move this up here");
  await page.keyboard.press("Enter");
  await expect(sheet).toHaveAttribute("aria-label", "The page, with 2 things drawn on it");
  // Asked about before it is lost.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alert")).toHaveText("Throw your drawing away?");
  await page.getByRole("button", { name: "Keep drawing" }).click();
  await page.getByRole("button", { name: "Add picture" }).click();
  await expect.poll(order).toEqual(["studio", "page"]);
  expect(await inside("[window.pressed, window.moved].filter(Boolean).length")).toBe(0);
  expect(asked).toEqual([]);

  await page.getByRole("button", { name: "Ask Wright, 1 added" }).click();
  await page.getByLabel("Your question about this page").fill("Is it better there?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Wright looks at it now. The answer comes in Chat.")).toBeVisible();
  const [sent] = asked as { readonly drawing: { readonly words: unknown; readonly picture: { readonly type: string; readonly data: string } } }[];
  expect(sent).toMatchObject({ parts: [], gaps: [], drawing: { words: ["Move this up here"] } });
  const seen = await colours(`data:${sent?.drawing.picture.type};base64,${sent?.drawing.picture.data}`);
  expect(seen.green).toBeGreaterThan(4_000);
  expect(seen.typed).toBe(0);
  expect(seen.drawn).toBeGreaterThan(1_000);
  await page.getByTestId("ask-popup").getByRole("button", { name: "Close" }).click();
});

test("a page at a phone's width is as narrow as it says, also in a Studio made larger, and still a computer's", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/parts");
  await expect.poll(() => inside<string>("document.querySelector('h2')?.textContent ?? ''")).toBe("Below");
  const site = () => inside<readonly [number, boolean]>("[window.innerWidth, navigator.maxTouchPoints > 0 || /Mobile/.test(navigator.userAgent)]");
  await expect.poll(async () => (await site())[0]).toBeGreaterThan(600);
  const [full] = await site();
  const menu = page.getByRole("button", { name: "More for this page" });
  const choose = async (name: string): Promise<void> => {
    await menu.click();
    await page.getByTestId("page-menu").getByText(name, { exact: true }).click();
    await page.keyboard.press("Escape");
  };
  await choose("Phone");
  await expect(page.getByTestId("width-chip")).toHaveText("Phone, 390 wide");
  await expect.poll(site).toEqual([390, false]);
  await expect.poll(order).toEqual(["studio", "page"]);

  // The picture of it is as narrow, and lies where the page lies.
  await page.getByRole("button", { name: "Select a part of the page" }).click();
  const picture = page.getByTestId("held-picture");
  await expect(picture).toBeVisible();
  const [still, place] = [await picture.boundingBox(), await box().boundingBox()];
  expect(Math.abs((still?.x ?? 0) - (place?.x ?? 9))).toBeLessThanOrEqual(1);
  expect(Math.abs((still?.width ?? 0) - 390)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "Done" }).click();

  await zoom(1.25);
  await expect(page.getByTestId("width-chip")).toHaveText("Phone, 390 wide");
  await expect.poll(async () => Math.abs((await site())[0] - 390)).toBeLessThanOrEqual(1);
  await zoom(1);
  // Studio is laid out again a moment later.
  await expect.poll(async () => Math.round((await box().boundingBox())?.width ?? 0)).toBe(390);

  // The computer's own mouse rests somewhere, without a button down. Where it lies over the window, Windows tells of it as soon as
  // something moves there, and the drag ends. So the window goes from under it.
  const away = await app.evaluate(({ BaseWindow, screen }) => {
    const [window, mouse] = [BaseWindow.getAllWindows()[0] as Electron.BaseWindow, screen.getCursorScreenPoint()];
    window.setPosition(mouse.x + 40, mouse.y + 40);
    const [x = 0, y = 0] = window.getPosition();
    return x > mouse.x || y > mouse.y;
  });
  // Elsewhere the window may not let itself be moved, but no such move comes there.
  expect(away || process.platform !== "win32").toBe(true);

  // Dragged over the page itself, which must not take the mouse.
  const edge = await page.getByTestId("own-edge").boundingBox();
  const [x, y] = [(edge?.x ?? 0) + 7, (edge?.y ?? 0) + 200];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(page.getByTestId("own-dragging")).toBeAttached();
  await page.mouse.move(x - 15, y, { steps: 3 });
  await expect.poll(order).toEqual(["page", "studio"]);
  await page.mouse.move(x - 25, y, { steps: 3 });
  await page.mouse.up();
  await expect(page.getByTestId("width-chip")).toHaveText("Free, 340 wide");
  await expect.poll(site).toEqual([340, false]);
  await page.getByRole("button", { name: "Back to full width" }).click();
  await expect.poll(site).toEqual([full, false]);
});

test("Zoom changes one tab alone, also on its next page, in the corner and in a picture of it", async () => {
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.setContentSize(1_240, 800));
  const sizes = (): Promise<number[]> => app.evaluate(async ({ webContents }) => Promise.all(webContents.getAllWebContents().filter((c) => c.getURL().startsWith("http")).sort((a, b) => a.id - b.id).map((c) => c.executeJavaScript("Math.round(devicePixelRatio * 100)") as Promise<number>)));
  /** In the first of the two tabs, whichever is in front. */
  const there = <T>(code: string): Promise<T> => app.evaluate(({ webContents }, script) => webContents.getAllWebContents().filter((c) => c.getURL().startsWith("http")).sort((a, b) => a.id - b.id)[0]?.executeJavaScript(script) as never, code);
  const wide = (): Promise<number> => there<number>("window.innerWidth");
  for (const address of ["http://one.test/parts", "http://one.test/two"]) {
    await list().getByRole("button", { name: /^New tab/ }).click();
    // The new tab's own field, not the last one's.
    await expect(field()).toHaveValue("");
    await go(address);
    await expect(list().getByRole("button", { name: `Page ${new URL(address).pathname}`, exact: true })).toBeVisible();
  }
  await expect.poll(async () => new Set(await sizes()).size).toBe(1);
  await expect.poll(async () => (await sizes()).length).toBe(2);
  const [full = 0, other = 0] = await sizes();
  await list().getByRole("button", { name: "Page /parts", exact: true }).click();
  await expect(field()).toHaveValue(/parts$/);
  await expect(box()).toHaveAttribute("data-there", "");
  const before = await wide();
  const menu = page.getByRole("button", { name: "More for this page" });
  await menu.click();
  for (let n = 0; n < 3; n++) await page.getByRole("button", { name: "Larger" }).click();
  await expect(page.getByTestId("page-menu")).toContainText("150%");
  await expect.poll(sizes).toEqual([full * 1.5, other]);
  await expect.poll(async () => Math.abs((await wide()) - before / 1.5)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");

  // Things are where they are seen, and the field is covered.
  await page.getByRole("button", { name: "Select a part of the page" }).click();
  const picture = page.getByTestId("held-picture");
  await expect(picture).toBeVisible();
  const whole = await colours((await picture.locator("img").getAttribute("src")) ?? "");
  expect(whole.green).toBeGreaterThan(4_000);
  expect(whole.typed).toBe(0);
  await picture.click({ position: { x: 200, y: 80 } });
  await expect(page.getByTestId("held-card")).toContainText("160 × 40 points");
  await page.getByRole("button", { name: "Done" }).click();

  await menu.click();
  await page.getByRole("button", { name: "Keep in a corner" }).click();
  await expect(page.getByTestId("corner")).toBeVisible();
  await expect.poll(async () => Math.abs((await wide()) - before / 1.5)).toBeLessThanOrEqual(2);
  await page.getByRole("button", { name: "Back to the page" }).click();
  await expect(box()).toHaveAttribute("data-there", "");

  // Also on another site, and back on the first.
  await go("http://two.test/two");
  await expect.poll(() => there<string>("location.host")).toBe("two.test");
  await expect.poll(sizes).toEqual([full * 1.5, other]);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect.poll(() => there<string>("location.host")).toBe("one.test");
  await expect.poll(sizes).toEqual([full * 1.5, other]);
  await there("void location.assign('/two')");
  await expect.poll(() => there<string>("document.body.innerText.trim()")).toBe("Two");
  await expect.poll(sizes).toEqual([full * 1.5, other]);
  await menu.click();
  await page.getByRole("button", { name: "150%, back to 100%" }).click();
  await expect.poll(sizes).toEqual([full, other]);
});

/** Find's box, a page of Studio's own in a view of its own; and where it lies in the window, or null. */
const finder = async (): Promise<Page> => {
  const its = (): Page | undefined => app.windows().find((one) => one.url().endsWith("find.html"));
  await expect.poll(() => its() !== undefined).toBe(true);
  return its() as Page;
};
type At = { x: number; y: number; width: number; height: number };
const boxAt = async (): Promise<At | undefined> => (await views()).find(({ what }) => what === "find")?.at;

test("Find's box lies over the live page, marks the words and counts them, and tells nobody", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/many");
  await expect.poll(() => inside<string>("document.querySelector('h1')?.textContent ?? ''")).toBe("Winter table");
  const place = await box().boundingBox();
  const seen = async (): Promise<number> => (await colours(await app.evaluate(async ({ webContents }) => (await webContents.getAllWebContents().find((c) => c.getURL().startsWith("http"))?.capturePage())?.toDataURL() ?? ""))).marked;
  // Windows draws letters with coloured edges, and some of them look like a mark.
  const plain = await seen();
  const find = await finder();
  const words = find.getByRole("textbox");
  const count = find.getByRole("status");
  await page.getByRole("button", { name: "More for this page" }).click();
  await page.getByRole("button", { name: /^Find in this page/ }).click();
  // The page lies above Studio's drawing, where it gets the mouse, and the box above both.
  await expect.poll(order).toEqual(["studio", "page", "find"]);
  await expect.poll(() => app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL().endsWith("find.html") === true)).toBe(true);
  expect(await box().boundingBox()).toEqual(place);
  await words.fill("table");
  await expect(count).toHaveText("1 of 3");
  await words.press("Enter");
  await expect(count).toHaveText("2 of 3");
  await find.getByRole("button", { name: "The one before" }).click();
  await expect(count).toHaveText("1 of 3");
  // Asked for again, it is there to be typed over, wherever the keyboard is.
  const selected = (): Promise<string> => words.evaluate((at: HTMLInputElement) => (document.activeElement === at ? at.value.slice(at.selectionStart ?? 0, at.selectionEnd ?? 0) : ""));
  await words.press("ArrowRight");
  await expect.poll(selected).toBe("");
  await page.keyboard.press(FIND_KEYS);
  await expect.poll(selected).toBe("table");

  // The menu lies over it, and gives it back.
  await page.getByRole("button", { name: "More for this page" }).click();
  await expect.poll(order).toEqual(["page", "find", "studio"]);
  await page.keyboard.press("Escape");
  await expect.poll(order).toEqual(["studio", "page", "find"]);

  // The marks are in the page, and in no picture that is taken of it.
  await expect.poll(seen).toBeGreaterThan(plain + 300);
  for (const tool of ["Select a part of the page", "Draw on a picture of the page"]) {
    if ((await boxAt()) === undefined) {
      await page.keyboard.press(FIND_KEYS);
      await expect.poll(boxAt).toBeDefined();
      await expect(words).toHaveValue("");
      await words.fill("table");
    }
    await expect(count).toHaveText("1 of 3");
    await expect.poll(seen).toBeGreaterThan(plain + 300);
    await page.getByRole("button", { name: tool }).click();
    // Whichever tool it is, it lies on the picture that was taken.
    const picture = page.getByTestId("held-picture").or(page.getByTestId("draw-sheet")).locator("xpath=(. | ..)//img").first();
    await expect(picture).toBeVisible();
    expect(await boxAt()).toBeUndefined();
    expect((await colours((await picture.getAttribute("src")) ?? "")).marked).toBeLessThanOrEqual(plain);
    await page.getByRole("button", { name: tool }).click();
    await expect(picture).toHaveCount(0);
  }
  await page.keyboard.press(FIND_KEYS);
  await expect.poll(boxAt).toBeDefined();
  await words.fill("harbour 77ab");
  await expect(count).toHaveText("Not found");
  await words.fill("two");
  await expect(count).toHaveText("Not found");
  await inside("void location.assign('/two')");
  await expect(count).toHaveText("1 of 1");
  await words.press("Escape");
  await expect.poll(boxAt).toBeUndefined();
  await expect.poll(() => app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL() ?? "")).toBe("http://one.test/two");
  expect(JSON.stringify([kernel.requests, pages.asked])).not.toContain("77ab");
  expect(output).not.toContain("77ab");
});

test("Find's box moves aside for what it would lie over, also in a page made larger and at a phone's width", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/aside");
  await expect(box()).toHaveAttribute("data-there", "");
  await page.keyboard.press(FIND_KEYS);
  const find = await finder();
  const words = find.getByRole("textbox");
  await expect.poll(boxAt).toBeDefined();
  const usual = await boxAt();
  /** The word, in the window's points: as the page says it, times how large it is drawn. */
  const word = async (): Promise<At> => {
    const [x, y, width, height, scale] = await inside<number[]>("(() => { const r = document.querySelector('b').getBoundingClientRect(); return [r.x, r.y, r.width, r.height, devicePixelRatio]; })()");
    const [at, ratio] = [(await views()).find(({ what }) => what === "page")?.at, await page.evaluate(() => devicePixelRatio)];
    const by = (scale ?? 1) / ratio;
    return { x: (at?.x ?? 0) + (x ?? 0) * by, y: (at?.y ?? 0) + (y ?? 0) * by, width: (width ?? 0) * by, height: (height ?? 0) * by };
  };
  const clear = async (): Promise<string> => {
    const [a, b] = [await word(), await boxAt()];
    if (b === undefined) return "no box";
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height ? `the word at ${JSON.stringify(a)} is under the box at ${JSON.stringify(b)}` : "clear";
  };
  expect(await clear()).toContain("under the box");
  await words.fill("lantern");
  await expect.poll(clear).toBe("clear");
  expect(await boxAt()).not.toEqual(usual);
  await words.fill("far below");
  await expect.poll(() => inside<number>("scrollY")).toBeGreaterThan(0);
  await expect.poll(boxAt).toEqual(usual);
  await words.fill("lantern");
  await expect.poll(() => inside<number>("scrollY")).toBeLessThan(100);
  await expect.poll(clear).toBe("clear");
  await page.getByRole("button", { name: "More for this page" }).click();
  await page.getByRole("button", { name: "Larger" }).click();
  await page.getByRole("button", { name: "Larger" }).click();
  await page.keyboard.press("Escape");
  await words.fill("");
  await words.fill("lantern");
  await expect.poll(clear).toBe("clear");
  await page.getByRole("button", { name: "More for this page" }).click();
  await page.getByRole("radio", { name: "Phone" }).check({ force: true });
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await views()).find(({ what }) => what === "page")?.at.width).toBe(390);
  await words.fill("");
  await words.fill("lantern");
  await expect.poll(clear).toBe("clear");
});

test("Open in my own browser gives it the address and nothing else, by the owner's press", async () => {
  await app.evaluate(({ shell }) => {
    const opened: unknown[][] = ((globalThis as { opened?: unknown[][] }).opened = []);
    shell.openExternal = (...given: unknown[]): Promise<void> => (opened.push(given), Promise.resolve());
  });
  const opened = (): Promise<unknown[][] | undefined> => app.evaluate(() => (globalThis as { opened?: unknown[][] }).opened);
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/two?q=1");
  await expect.poll(() => inside<string>("document.body.innerText.trim()")).toBe("Two");
  expect(await opened()).toEqual([]);
  // The address has to have stood there for a moment.
  await page.waitForTimeout(700);
  await page.getByRole("button", { name: "More for this page" }).click();
  await page.getByRole("button", { name: "Open in my own browser" }).click();
  await expect.poll(opened).toEqual([["http://one.test/two?q=1"]]);
  await expect(page.getByTestId("page-menu")).toHaveCount(0);
});

test("a page in the corner is the same page drawn small, gives way to a dialog, and is whole again on the Browser screen", async () => {
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.setContentSize(1_240, 800));
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(1_100);
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/parts");
  await expect.poll(() => inside<string>("document.querySelector('h2')?.textContent ?? ''")).toBe("Below");
  const wide = (): Promise<number> => inside<number>("window.innerWidth");
  await expect.poll(wide).toBeGreaterThan(600);
  const full = await wide();
  await inside("void (window.resized = 0, addEventListener('resize', () => window.resized++))");
  await page.getByRole("button", { name: "More for this page" }).click();
  await page.getByRole("button", { name: "Keep in a corner" }).click();

  const corner = page.getByTestId("corner");
  await expect(corner).toBeVisible();
  await expect.poll(order).toEqual(["studio", "page"]);
  const small = async (): Promise<readonly number[]> => {
    const at = (await views()).at(-1)?.at;
    const frame = await corner.boundingBox();
    return [at?.width ?? 0, at?.height ?? 0, (at?.x ?? 0) - (frame?.x ?? 0), (at?.y ?? 0) - (frame?.y ?? 0)].map(Math.round);
  };
  expect(await small()).toEqual([360, 226, 0, 32]);
  expect(Math.abs((await wide()) - full)).toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: "Command palette", exact: true }).click();
  await expect.poll(order).toEqual(["studio"]);
  await expect(corner).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect.poll(order).toEqual(["studio", "page"]);

  // It is drawn small again after it went on by itself.
  await inside("void location.assign('/two')");
  await expect.poll(() => inside<string>("document.body.innerText.trim()")).toBe("Two");
  await expect.poll(async () => Math.abs((await wide()) - full)).toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: "Back to the page" }).click();
  await expect(corner).toHaveCount(0);
  await expect(box()).toHaveAttribute("data-there", "");
  await expect.poll(async () => Math.round((await views()).at(-1)?.at.width ?? 0)).toBe(Math.round((await box().boundingBox())?.width ?? 1));
  await expect.poll(wide).toBe(full);
});

test("a page that crashes in the corner takes nothing of Studio along, and is whole when it is loaded again", async () => {
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.setContentSize(1_240, 800));
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://one.test/");
  const wide = (): Promise<number> => inside<number>("window.innerWidth");
  await expect.poll(wide).toBeGreaterThan(600);
  const full = await wide();
  await page.getByRole("button", { name: "More for this page" }).click();
  await page.getByRole("button", { name: "Keep in a corner" }).click();
  await expect(page.getByTestId("corner")).toBeVisible();
  await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().startsWith("http"))?.forcefullyCrashRenderer());
  await expect(page.getByTestId("corner")).toHaveCount(0);
  await expect.poll(order).toEqual(["studio"]);
  await page.evaluate(() => void (window.location.hash = "#/browser"));
  await go("http://one.test/");
  await expect(box()).toHaveAttribute("data-there", "");
  await expect.poll(wide).toBe(full);
});

test("nothing of a tab goes to the kernel, into the output or onto the disk", async () => {
  await list().getByRole("button", { name: /^New tab/ }).click();
  await go("http://two.test/private-marker-5d1c");
  await expect(box()).toHaveAttribute("data-there", "");
  await inside("document.cookie = 'marker-5d1c=1; max-age=9999'; localStorage.setItem('marker-5d1c', '1'); 1");
  // A page and a frame that fail are what Electron itself writes about.
  await inside("{ const f = document.createElement('iframe'); f.src = 'http://127.0.0.1:9/frame-5d1c'; document.body.append(f); } 1");
  await go("http://inside.test/failed-5d1c");
  await expect(page.getByTestId("own-trouble")).toBeVisible();
  await page.waitForTimeout(500);
  expect(JSON.stringify(kernel.requests)).not.toContain("5d1c");
  await app.close();
  expect(output).not.toContain("5d1c");
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((file) => statSync(join(dir, file), { throwIfNoEntry: false })?.isFile());
  expect(files.filter((file) => readFileSync(join(dir, file)).includes("5d1c"))).toEqual([]);
});
