// The owner's own tabs (D263) with a real mouse and keyboard: a page above Studio's drawing gets them, a dialog over the page keeps
// them, and Studio's keys work from the page. Only on GitHub's machines.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { startOwnPages } from "./fixtures/own-pages";
import type { OwnPages } from "./fixtures/own-pages";
import { hasRealInput, realInput } from "./real-input";
import type { Spot } from "./real-input";

test.skip(!hasRealInput, "It uses the real mouse and keyboard, so only GitHub's machines run it.");

const FILL = "position:fixed;left:0;width:100%;box-sizing:border-box;margin:0;border:0;font-size:30px";
const PAGE = `<input id="q" style="${FILL};top:0;height:40%"><a id="a" href="/next" target="_blank" style="${FILL};top:40%;height:60%;background:#cde">Next</a>`;
/** Keeps every key for itself, and wants a window at each letter. */
const GREEDY = `<div style="height:100vh">Greedy</div><script>addEventListener("keydown", (e) => { e.preventDefault(); if (e.key === "b") open("/next"); }, true)</script>`;
/** One button; what it does is set by the test. `said` holds how each copy ended. */
const COPY = `<button id="go" style="${FILL};top:0;height:100%">Copy</button><script>
  const said = [];
  const says = (copy) => copy.then(() => said.push("yes"), (e) => said.push(e.name));
  const put = (parts) => says(navigator.clipboard.write([new ClipboardItem(Object.fromEntries(parts.map(([type, data]) => [type, new Blob([data], { type: type.replace("web ", "") })])))]));
  let act = () => undefined;
  go.onclick = () => act();
</script>`;
/** Tries from its first moment, as a page the owner didn't press anything in. */
const LANDS = `<script>
  const tried = [];
  const again = () => navigator.clipboard.writeText("the next page's").then(() => tried.push("yes"), (e) => tried.push(e.message));
  again();
  setInterval(again, 100);
</script>`;
const FRAMED = `<iframe src="/copy" allow="clipboard-write" style="${FILL};top:0;height:100%"></iframe>`;
/** A "Sign in with …" button as another site gives it: a frame, whose window tells the frame, and the frame tells the page. */
const SHOP = `<iframe src="http://two.test/button" style="${FILL};top:0;height:100%"></iframe><script>onmessage = (e) => { document.title = "Signed in as " + e.data; }</script>`;
const BUTTON = `<button style="${FILL};top:0;height:100%" onclick="window.open('/sign-in', 'w', 'width=400')">Sign in</button><script>onmessage = (e) => parent.postMessage(e.data, "*");</script>`;
const SIGN_IN = `<button style="${FILL};top:0;height:100%" onclick="window.opener.postMessage('Ada', '*'); window.close()">Yes</button>`;
/** Opens a page with a field that wants the keyboard, a while after the click. */
const LATE = `<button style="${FILL};top:0;height:100%" onclick="setTimeout(() => window.open('/greedy-field'), 1500)">Late</button>`;
const FIELD = `<input id="q" autofocus style="${FILL};top:0;height:100%"><script>setInterval(() => q.focus(), 50)</script>`;
/** Long, and counts what it gets of the mouse and the keys. */
const WATCHED = `<div style="height:5000px;background:linear-gradient(#cde,#fff)">Watched</div><script>window.got = []; for (const kind of ["pointerdown", "mousedown", "click", "contextmenu", "keydown", "focus"]) addEventListener(kind, () => got.push(kind), true);</script>`;
/** Takes the keyboard for its field again and again, and counts what it gets. */
const GRABS = `<input id="q" style="position:fixed;left:0;top:50%;width:60%;height:60px"><div style="height:5000px">lantern</div><script>window.got = []; for (const kind of ["pointerdown", "click", "keydown"]) addEventListener(kind, () => got.push(kind), true); setInterval(() => { window.focus(); q.focus(); }, 50);</script>`;
let app: ElectronApplication;
let kernel: FixtureKernel;
let pages: OwnPages;
let dir = "";

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-own-input-"));
  pages = await startOwnPages({ "/": PAGE, "/next": "Next", "/greedy": GREEDY, "/copy": COPY, "/lands": LANDS, "/framed": FRAMED, "/late": LATE, "/greedy-field": FIELD, "/shop": SHOP, "/button": BUTTON, "/sign-in": SIGN_IN, "/watched": WATCHED, "/grabs": GRABS });
  kernel = await startFixtureKernel();
  app = await launchApp({ ...kernel.env, ...pages.env }, join(dir, "profile"), ["--unsafely-treat-insecure-origin-as-secure=http://one.test"]);
});
test.afterEach(async () => {
  await app.close().catch(() => undefined);
  await kernel.close();
  await pages.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const typed = (): Promise<string> => app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL() === "http://one.test/")?.executeJavaScript("q.value") as Promise<string>);

/** Studio in front, with a tab of the owner's on `address`; and where in its page a spot is, on the screen. */
async function pageAt(page: Page, address: string): Promise<(down: number) => Promise<Spot>> {
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await app.evaluate(({ app: electron, BaseWindow }) => {
    const window = BaseWindow.getAllWindows()[0];
    window?.setBounds({ x: 40, y: 60, width: 1000, height: 640 });
    window?.show();
    window?.moveTop();
    electron.focus({ steal: true });
    window?.focus();
  });
  await expect.poll(() => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.isFocused())).toBe(true);
  await page.evaluate(() => void (window.location.hash = "#/browser"));
  await page.getByRole("list", { name: "Tabs" }).getByRole("button", { name: /^New tab/ }).click();
  const field = page.getByRole("textbox", { name: "Address or search" });
  await expect(field).toHaveValue("");
  await field.fill(address);
  await field.press("Enter");
  const box = page.getByTestId("own-page");
  await expect(box).toHaveAttribute("data-there", "");
  return async (down) => {
    const frame = await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.getContentBounds() ?? { x: 0, y: 0 });
    const at = await box.boundingBox();
    if (at === null) throw new Error("no page");
    return [Math.round(frame.x + at.x + at.width / 2), Math.round(frame.y + at.y + at.height * down)];
  };
}

test("the mouse and the keys reach the page, a dialog over it keeps them, and Studio's keys still work", async () => {
  const input = realInput();
  const page: Page = await app.firstWindow();
  const spot = await pageAt(page, "http://one.test/");

  await input.click(await spot(0.2));
  await input.key("a");
  await expect.poll(typed).toBe("a");

  // A dialog over the page: the click and the key are Studio's, though the page is under the pointer.
  await page.evaluate(() => {
    const dialog = document.createElement("div");
    dialog.id = "over";
    dialog.setAttribute("aria-modal", "true");
    dialog.style.cssText = "position:fixed;inset:0;z-index:9999;background:#0008";
    dialog.addEventListener("mousedown", () => void (dialog.dataset.pressed = "yes"));
    document.body.append(dialog);
  });
  await expect.poll(() => app.evaluate(({ BaseWindow }) => (BaseWindow.getAllWindows()[0]?.contentView.children[0] as Electron.WebContentsView).webContents.getURL())).toBe("http://one.test/");
  await input.click(await spot(0.2));
  await input.key("b");
  await expect(page.locator("#over")).toHaveAttribute("data-pressed", "yes");
  // What holds a click back after a page closed itself does hold a real one back.
  await page.evaluate(() => void delete document.getElementById("over")?.dataset.pressed);
  const hold = (on: boolean): Promise<void> => app.evaluate(({ BaseWindow }, held) => {
    const contents = (BaseWindow.getAllWindows()[0] as unknown as { webContents: Electron.WebContents }).webContents;
    const own = globalThis as unknown as { heldBack: number; holdBack: (event: { preventDefault(): void }, mouse: { type: string }) => void };
    own.heldBack ??= 0;
    own.holdBack ??= (event, mouse) => {
      if (mouse.type !== "mouseDown" && mouse.type !== "mouseUp") return;
      own.heldBack += 1;
      event.preventDefault();
    };
    if (held) contents.on("before-mouse-event", own.holdBack as never);
    else contents.off("before-mouse-event", own.holdBack as never);
  }, on);
  await hold(true);
  await input.click(await spot(0.2));
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { heldBack: number }).heldBack)).toBe(2);
  await expect(page.locator("#over")).not.toHaveAttribute("data-pressed");
  await hold(false);
  await input.click(await spot(0.2));
  await expect(page.locator("#over")).toHaveAttribute("data-pressed", "yes");
  await page.evaluate(() => document.getElementById("over")?.remove());
  await expect.poll(() => app.evaluate(({ BaseWindow }) => (BaseWindow.getAllWindows()[0]?.contentView.children[1] as Electron.WebContentsView | undefined)?.webContents.getURL())).toBe("http://one.test/");
  expect(await typed()).toBe("a");

  // Studio's own keys on Linux are the Mac's, which no Linux keyboard has.
  await input.click(await spot(0.2));
  if (process.platform !== "linux") {
    await input.key("k", "held");
    await expect(page.getByRole("textbox", { name: "Command" })).toBeFocused();
    await input.key("b");
    await expect(page.getByRole("textbox", { name: "Command" })).toHaveValue("b");
    await input.key("Escape");
    await input.key("Escape");
    await expect(page.getByRole("textbox", { name: "Command" })).toHaveCount(0);
    expect(await typed()).toBe("a");
  }

  // The page is back above Studio's drawing a moment after what covered it is gone.
  await expect.poll(() => app.evaluate(({ BaseWindow }) => (BaseWindow.getAllWindows()[0]?.contentView.children[1] as Electron.WebContentsView | undefined)?.webContents.getURL())).toBe("http://one.test/");

  // The owner's own click opens a tab beside this one, and only one.
  await input.click(await spot(0.7));
  await expect(page.getByRole("list", { name: "Tabs" }).getByRole("button", { name: "Page /next", exact: true })).toHaveAttribute("aria-current", "true");
  expect(pages.asked.filter((a) => a === "GET one.test/next")).toHaveLength(1);

  // In an open tab the key that closes the window closes only that tab.
  if (process.platform === "linux") return;
  await input.key("w", "held");
  await expect(page.getByRole("list", { name: "Tabs" }).getByRole("button", { name: "Page /next", exact: true })).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length)).toBe(1);
});

test("a page can't keep the keys for minimising, hiding and quitting, and a window it wants at a letter waits for the owner", async () => {
  const input = realInput();
  const page: Page = await app.firstWindow();
  const spot = await pageAt(page, "http://one.test/greedy");
  const studio = (): Promise<{ readonly small: boolean; readonly front: boolean }> => app.evaluate(({ BaseWindow }) => ({ small: BaseWindow.getAllWindows()[0]?.isMinimized() === true, front: BaseWindow.getAllWindows()[0]?.isFocused() === true }));
  await input.click(await spot(0.5));
  // A click counts for two seconds. A letter doesn't.
  await page.waitForTimeout(2_200);
  await input.key("b");
  const note = page.getByTestId("own-note");
  await expect(note).toContainText("It leads to http://one.test");
  expect(pages.asked).not.toContain("GET one.test/next");
  await page.waitForTimeout(600);
  await note.getByRole("button", { name: "Open it" }).click();
  await expect(page.getByRole("textbox", { name: "Address or search" })).toHaveValue("http://one.test/next");
  await page.getByRole("list", { name: "Tabs" }).getByRole("button", { name: "Page /greedy", exact: true }).click();
  await expect(page.getByTestId("own-page")).toHaveAttribute("data-there", "");

  // Studio's own keys on Linux are the Mac's, which no Linux keyboard has.
  if (process.platform === "linux") return;
  await input.click(await spot(0.5));
  await input.key("m", "held");
  await expect.poll(async () => (await studio()).small).toBe(true);
  if (process.platform !== "darwin") return;
  const back = async (): Promise<void> => {
    await app.evaluate(({ app: electron, BaseWindow }) => {
      electron.show();
      BaseWindow.getAllWindows()[0]?.restore();
      electron.focus({ steal: true });
      BaseWindow.getAllWindows()[0]?.focus();
    });
    await expect.poll(studio).toEqual({ small: false, front: true });
    // The window is still on its way to its place for a moment.
    await page.waitForTimeout(1_500);
    await input.click(await spot(0.5));
  };
  await back();
  await input.key("h", "held");
  await expect.poll(() => app.evaluate(({ app: electron }) => electron.isHidden())).toBe(true);
  await back();
  const gone = app.waitForEvent("close");
  await input.key("q", "held");
  await gone;
});

test("a page can copy text, formatted text and a picture, once for each of the owner's clicks", async () => {
  const input = realInput();
  const page: Page = await app.firstWindow();
  const spot = await pageAt(page, "http://one.test/copy");
  const run = <T>(code: string, path = "/copy"): Promise<T> =>
    app.evaluate(({ webContents }, [script, at]) => webContents.getAllWebContents().flatMap((c) => c.mainFrame.framesInSubtree).find((f) => f.url === `http://one.test${at}`)?.executeJavaScript(script) as Promise<never>, [code, path] as const);
  const said = (path?: string): Promise<string[]> => run("said", path);
  const BEFORE = "what the owner had copied";
  /** The owner clicks in the page, which does `code`. The clipboard starts with something of the owner's. */
  const click = async (code: string, path?: string): Promise<void> => {
    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), BEFORE);
    await run(`said.length = 0; act = () => { ${code} }; 1`, path);
    await input.click(await spot(0.5));
  };
  const text = (): Promise<string> => app.evaluate(({ clipboard }) => clipboard.readText());
  /** Chromium tells the page "yes" when it has handed the copy over, a few milliseconds before it is on the clipboard. */
  const holds = (words: string): Promise<void> => expect.poll(text).toBe(words);

  await click('says(navigator.clipboard.writeText("tide table"))');
  await expect.poll(said).toEqual(["yes"]);
  await holds("tide table");

  await click('put([["text/plain", "high tide"], ["text/html", "<b>high</b> tide"]])');
  await expect.poll(said).toEqual(["yes"]);
  await holds("high tide");
  const html = await app.evaluate(async ({ clipboard }) => await (await clipboard.read())[0]?.getType("text/html").then((blob) => (blob as Blob).text()) ?? "");
  expect(html).toMatch(/<b[^>]*>high<\/b>/);

  // The picture's pixels land, not the page's own file: what stood behind the picture in it is gone.
  await run('const c = document.createElement("canvas"); c.width = 3; c.height = 2; const d = c.getContext("2d"); d.fillStyle = "#ff0000"; d.fillRect(0, 0, 3, 2); c.toBlob((b) => (window.picture = b)); 1');
  await expect.poll(() => run("window.picture !== undefined")).toBe(true);
  await click('put([["image/png", new Blob([picture, "behind the picture"])]])');
  await expect.poll(said).toEqual(["yes"]);
  await holds("");
  const picture = await app.evaluate(async ({ clipboard, nativeImage }) => {
    const item = (await clipboard.read())[0];
    const bytes = Buffer.from(await ((await item?.getType("image/png")) as Blob).arrayBuffer());
    const image = nativeImage.createFromBuffer(bytes);
    return { size: image.getSize(), pixel: [...image.toBitmap().subarray(0, 4)], behind: bytes.includes("behind the picture"), text: await clipboard.readText() };
  });
  expect(picture).toMatchObject({ size: { width: 3, height: 2 }, behind: false, text: "" });
  // Each screen has its own idea of red.
  expect(Math.min(...[picture.pixel[2], picture.pixel[3]].map(Number))).toBeGreaterThan(200);
  expect(picture.pixel[0]).toBeLessThan(80);

  // A second one from the same click, one that comes too late, a format of the page's own, and reading.
  await click('says(navigator.clipboard.writeText("first")).then(() => says(navigator.clipboard.writeText("second")))');
  await expect.poll(said).toEqual(["yes", "NotAllowedError"]);
  await holds("first");
  await click('setTimeout(() => says(navigator.clipboard.writeText("late")), 2500)');
  await expect.poll(said).toEqual(["NotAllowedError"]);
  expect(await text()).toBe(BEFORE);
  await click('put([["web text/own", "own"]]); says(navigator.clipboard.readText())');
  await expect.poll(said).toEqual(["NotAllowedError", "NotAllowedError"]);
  expect(await text()).toBe(BEFORE);

  // Without a click.
  await page.waitForTimeout(6_000);
  await run('said.length = 0; says(navigator.clipboard.writeText("unasked")); 1');
  await expect.poll(said).toEqual(["NotAllowedError"]);
  expect(await text()).toBe(BEFORE);

  // Something of Studio's lies over the page when it asks.
  await click('setTimeout(() => says(navigator.clipboard.writeText("covered")), 1200)');
  await page.evaluate(() => {
    const over = document.createElement("div");
    over.id = "over";
    over.style.cssText = "position:fixed;inset:0;z-index:9999;background:#0008";
    document.body.append(over);
  });
  await expect.poll(said).toEqual(["NotAllowedError"]);
  expect(await text()).toBe(BEFORE);
  await page.evaluate(() => document.getElementById("over")?.remove());

  // The page that a click leads to has no click of its own.
  await click('location.href = "/lands"');
  // The poll may come before the page's own script has run: a call that throws ends a poll, so that counts as none yet.
  await expect.poll(() => run<number>('typeof tried === "undefined" ? 0 : tried.length', "/lands")).toBeGreaterThan(15);
  const tried = await run<string[]>("tried", "/lands");
  expect(tried).not.toContain("yes");
  // Studio was asked: Chromium itself refuses a page without the keyboard in other words.
  expect(tried.join()).toContain("permission denied");
  expect(await text()).toBe(BEFORE);

  // A frame, though its page lets it.
  const field = page.getByRole("textbox", { name: "Address or search" });
  await field.fill("http://one.test/framed");
  await field.press("Enter");
  await expect.poll(() => run("document.readyState")).toBe("complete");
  await expect(field).toHaveValue("http://one.test/framed");
  await click('says(navigator.clipboard.writeText("framed"))');
  await expect.poll(said).toEqual(["NotAllowedError"]);
  expect(await text()).toBe(BEFORE);
});

test("a sign-in button in a frame of another site opens its window at the owner's click, and the page hears of it", async () => {
  const page = await app.firstWindow();
  const input = realInput();
  const at = await pageAt(page, "http://one.test/shop");
  const list = page.getByRole("list", { name: "Tabs" });
  await expect.poll(() => pages.asked.includes("GET two.test/button")).toBe(true);
  await page.waitForTimeout(1_000);
  await input.click(await at(0.5));
  await expect(list.getByRole("button", { name: "Page /sign-in", exact: true })).toBeVisible();
  await expect(page.getByTestId("own-page")).toHaveAttribute("data-there", "");
  const drawn = (): Promise<number> => app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().endsWith("/sign-in"))?.executeJavaScript("performance.getEntriesByType('paint').length") as Promise<number>);
  await expect.poll(drawn).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await input.click(await at(0.5));
  await expect(list.getByRole("button", { name: "Signed in as Ada", exact: true })).toBeVisible();
  await expect(list.getByRole("button", { name: "Page /sign-in", exact: true })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Address or search" })).toHaveValue("http://one.test/shop");
});

test("a window from a page the owner has left takes neither the screen nor the keyboard", async () => {
  const page = await app.firstWindow();
  const input = realInput();
  await pageAt(page, "http://one.test/");
  const at = await pageAt(page, "http://one.test/late");
  const list = page.getByRole("list", { name: "Tabs" });
  await page.waitForTimeout(500);
  await input.click(await at(0.5));
  await list.getByRole("button", { name: "Page /", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Address or search" })).toHaveValue("http://one.test/");
  await expect(page.getByTestId("own-page")).toHaveAttribute("data-there", "");
  await input.click(await at(0.2));
  await expect(list.getByRole("button", { name: "Page /greedy-field", exact: true })).toBeVisible();
  await page.waitForTimeout(700);
  await input.key("b");
  await expect.poll(typed).toBe("b");
  await expect(page.getByRole("textbox", { name: "Address or search" })).toHaveValue("http://one.test/");
  expect(await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().endsWith("/greedy-field"))?.executeJavaScript("q.value") as Promise<string>)).toBe("");
});

test("a page in the corner gets the wheel, no click and no key", async () => {
  const page = await app.firstWindow();
  const input = realInput();
  await pageAt(page, "http://one.test/watched");
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.setBounds({ x: 40, y: 60, width: 1_180, height: 780 }));
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(1_100);
  const inside = <T>(code: string): Promise<T> => app.evaluate(({ webContents }, script) => webContents.getAllWebContents().find((c) => c.getURL().endsWith("/watched"))?.executeJavaScript(script) as never, code);
  await page.getByRole("button", { name: "More for this page" }).click();
  await page.getByRole("button", { name: "Keep in a corner" }).click();
  const corner = page.getByTestId("corner");
  await expect(corner).toBeVisible();
  await inside("void (got.length = 0)");
  const frame = await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.getContentBounds() ?? { x: 0, y: 0 });
  const at = await corner.boundingBox();
  // Not its middle: GitHub's Mac has a screen 1,024 points wide, and that lies just past its edge.
  const spot: Spot = [Math.round(frame.x + (at?.x ?? 0) + 60), Math.round(frame.y + (at?.y ?? 0) + 140)];
  // The wheel first: it shows that the mouse is over the page at all.
  await input.wheel(spot);
  await expect.poll(() => inside<number>("scrollY")).toBeGreaterThan(0);
  await input.click(spot);
  await input.right(spot);
  await input.key("Escape");
  await input.key("a");
  await page.waitForTimeout(500);
  expect(await inside<string[]>("got")).toEqual([]);
  await expect(corner).toBeVisible();
});

test("Find's box keeps its clicks and its letters from the page, which stays in use around it", async () => {
  const page = await app.firstWindow();
  const input = realInput();
  const at = await pageAt(page, "http://one.test/grabs");
  const inside = <T>(code: string): Promise<T> => app.evaluate(({ webContents }, script) => webContents.getAllWebContents().find((c) => c.getURL().endsWith("/grabs"))?.executeJavaScript(script) as never, code);
  await page.evaluate(() => {
    const keys: string[] = ((window as unknown as { gotKeys: string[] }).gotKeys = []);
    window.addEventListener("keydown", ({ key }) => void keys.push(key), true);
  });
  await page.getByRole("button", { name: "More for this page" }).click();
  await page.getByRole("button", { name: /^Find in this page/ }).click();
  const box = () => app.evaluate(({ BaseWindow }) => {
    const [window] = BaseWindow.getAllWindows();
    const [frame, its] = [window?.getContentBounds(), window?.contentView.children.find((view) => (view as Electron.WebContentsView).webContents.getURL().endsWith("find.html"))?.getBounds()];
    return frame === undefined || its === undefined ? null : { x: frame.x + its.x, y: frame.y + its.y };
  });
  await expect.poll(box).not.toBeNull();
  const where = await box();
  // Asked for anew each time: the test can hear of its page after the box is there.
  const words = async (): Promise<string | undefined> => app.windows().find((one) => one.url().endsWith("find.html"))?.getByRole("textbox").inputValue();
  // The box is there a moment before the page in it has its field.
  await expect.poll(() => app.windows().find((one) => one.url().endsWith("find.html"))?.evaluate(() => document.activeElement?.tagName).catch(() => undefined)).toBe("INPUT");
  // Its letters are its own from the first one, though the page asks for the keyboard all the time.
  await input.key("a");
  // All three, so that a lost letter says where it went.
  const letters = async () => ({ box: await words(), page: [await inside("got"), await inside("q.value")], studio: await page.evaluate(() => (window as unknown as { gotKeys: string[] }).gotKeys) });
  await expect.poll(letters).toEqual({ box: "a", page: [[], ""], studio: [] });
  await input.click([Math.round((where?.x ?? 0) + 60), Math.round((where?.y ?? 0) + 16)]);
  await page.waitForTimeout(300);
  await input.key("b");
  await expect.poll(words).toContain("b");
  expect([await inside("got"), await inside("q.value")]).toEqual([[], ""]);
  // The page below it scrolls and takes a click and what is typed then, and the box is still there.
  await input.wheel(await at(0.8));
  await expect.poll(() => inside<number>("scrollY")).toBeGreaterThan(0);
  await input.click(await at(0.8));
  await expect.poll(() => inside<string[]>("got")).toContain("click");
  const before = await words();
  await input.key("c");
  // The key, not the letter in its field: in a page that takes the focus again and again, Chromium at times puts none in, though the field gets the key.
  await expect.poll(async () => ({ box: await words(), page: (await inside<string[]>("got")).includes("keydown"), studio: (await letters()).studio })).toEqual({ box: before, page: true, studio: [] });
  expect(await box()).not.toBeNull();
});
