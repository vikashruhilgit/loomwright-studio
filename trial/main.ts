// A trial (D230): can Studio's own layer lie above the page of a browser task, see-through where the page is?
//
// It runs twice, with the real window of Studio and a made-up page of one loud colour: as it is built now ("today": the page lies
// above the window) and as proposed ("top": Studio lies above the page). The mouse, wheel and keys are real ones, and what lies
// above what is read from pictures of the real screen.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { BaseWindow, BrowserWindow, View, WebContentsView, app, ipcMain, nativeImage, screen, webContents } from "electron";
import type { NativeImage, WebContents } from "electron";
import { createStudioBrowser } from "../app/electron/browser/browser";
import { placeIn } from "../app/electron/browser/on-screen";
import { MAC_FRAME } from "../app/electron/window-frame";

const MAC = process.platform === "darwin";
const LAYOUT = process.env.TRIAL_LAYOUT ?? "today";
const TOP = LAYOUT !== "today";
const OUT = resolve(process.env.TRIAL_OUT ?? "trial-out");
const TOOL = process.env.TRIAL_INPUT ?? "";
if (process.env.GITHUB_ACTIONS !== "true") {
  console.error("only on GitHub's machines: it opens a window and moves the pointer");
  process.exit(1);
}

/** An answer, or "no answer" after a while: a hidden page may never give one. */
const soon = <V,>(asked: Promise<V> | undefined, ms = 5_000): Promise<V | "no answer"> => Promise.race([asked ?? Promise.resolve("no answer" as const), wait(ms).then(() => "no answer" as const)]);
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
// The page tries to be above everything, never stops drawing, and counts whatever input it notices.
const PAGE = `<!doctype html><title>The page</title><style>::-webkit-scrollbar{display:none}html{background:#ff00ff}body{margin:0;height:9000px}
#top{position:fixed;inset:0;z-index:2147483647;background:#ff00ff}#run{position:fixed;left:0;top:0;height:4px;background:#d000d0;z-index:2147483647}</style>
<div id=top></div><div id=run></div><script>window.n={};window.frames_=0;
for(const k of ["wheel","scroll","mousemove","mousedown","mouseup","click","contextmenu","keydown","input","focus","pointermove"])addEventListener(k,()=>n[k]=(n[k]||0)+1,true);
(function go(){frames_++;run.style.width=(frames_%300)+"px";requestAnimationFrame(go)})()</script>`;

interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
type Point = readonly [x: number, y: number];
interface Measured { readonly typing: { median: number; most: number; count: number }; readonly memoryMb: number; readonly processes: number; readonly cpu: number }

const bad: string[] = [];
const say = (what: string, value: unknown): void => console.log(`RESULT ${what}: ${JSON.stringify(value)}`);
const must = (what: string, ok: boolean, value?: unknown): void => {
  console.log(`${ok ? "PASS" : "FAIL"} ${what}${value === undefined ? "" : ` ${JSON.stringify(value)}`}`);
  if (!ok) bad.push(what);
};
/** What is a goal of the new layout. Today's is only measured with the same steps, to compare. */
const goal = (what: string, ok: boolean, value?: unknown): void => (TOP ? must(what, ok, value) : say(`${what} (today)`, { ok, value }));

const run = (...args: (string | number)[]): void => void execFileSync(MAC ? TOOL : "xdotool", args.map(String), { stdio: ["ignore", "ignore", "inherit"], timeout: 10_000 });
const input = {
  move: ([x, y]: Point): void => (MAC ? run("move", x, y) : run("mousemove", x, y)),
  click: ([x, y]: Point): void => (MAC ? run("click", x, y) : run("mousemove", x, y, "click", 1)),
  right: ([x, y]: Point): void => (MAC ? run("right", x, y) : run("mousemove", x, y, "click", 3)),
  wheel: ([x, y]: Point): void => (MAC ? run("wheel", x, y) : run("mousemove", x, y, "click", "--repeat", 5, "--delay", 40, 5)),
  key: (key: "a" | "Escape"): void => (MAC ? run("key", key === "a" ? 0 : 53) : run("key", key)),
  drag: async ([x, y]: Point, [toX, toY]: Point): Promise<void> => {
    // Not `run`: macOS moves the window from this very process, which must not stand still meanwhile.
    if (MAC) return new Promise((done) => execFile(TOOL, ["drag", x, y, toX, toY].map(String), { timeout: 10_000 }, () => done()));
    run("mousemove", x, y, "mousedown", 1);
    for (let part = 1; part <= 10; part += 1) {
      await wait(30);
      run("mousemove", Math.round(x + ((toX - x) * part) / 10), Math.round(y + ((toY - y) * part) / 10));
    }
    await wait(100);
    run("mouseup", 1);
  },
};

async function trial(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const server = createServer((_q, r) => void r.setHeader("content-type", "text/html").end(PAGE)).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  const { port } = server.address() as AddressInfo;
  const browser = createStudioBrowser({ siteCheck: async () => ({ allowed: true }), testPort: (host) => (host.endsWith(".test") ? port : undefined), partition: "trial", handsOff: true });

  // ---- the window, in one of its two layouts ----
  const webPreferences = { preload: join(__dirname, "stub.cjs"), contextIsolation: false, nodeIntegration: false, sandbox: false, spellcheck: false, additionalArguments: TOP ? ["--studio-on-top"] : [] };
  const frame = { x: 80, y: 60, width: 1000, height: 640, minWidth: 900, minHeight: 560, show: false, ...(MAC ? MAC_FRAME : { frame: false, backgroundColor: "#f5f5f8" }) };
  let win: BaseWindow;
  let layer: View | undefined;
  let studio: WebContents;
  if (TOP) {
    if (LAYOUT === "kept") {
      // Studio's window stays a BrowserWindow. Its own view moves into a plain one, where the page can lie below it.
      const kept = new BrowserWindow({ ...frame, webPreferences });
      win = kept;
      layer = kept.contentView;
      kept.contentView = new View();
      studio = kept.webContents;
    } else {
      win = new BaseWindow(frame);
      const made = new WebContentsView({ webPreferences });
      layer = made;
      studio = made.webContents;
    }
    (layer as WebContentsView).setBackgroundColor("#00000000");
    win.contentView.addChildView(layer);
    const fit = (): void => {
      const { width, height } = win.getContentBounds();
      layer?.setBounds({ x: 0, y: 0, width, height });
    };
    fit();
    win.on("resize", fit);
  } else {
    const plain = new BrowserWindow({ ...frame, webPreferences });
    win = plain;
    studio = plain.webContents;
  }
  studio.on("console-message", (event) => event.level === "error" && say("the window's console", event.message));
  ipcMain.handle("trial:place", (_event, place: unknown) => {
    const at = placeIn(place, studio.getZoomFactor(), win.getContentBounds());
    if (at === undefined) return void browser.hide(), false;
    const shown = browser.show(win as BrowserWindow, at).ok;
    // The page was just put above everything in the window, so Studio's layer goes above it again.
    if (layer !== undefined) win.contentView.addChildView(layer);
    return shown;
  });
  await studio.loadFile(resolve("app/dist/index.html"), { hash: "/browser" });
  // Where the page is, Studio draws nothing, so the page can be seen through it.
  if (TOP) await studio.insertCSS(":is(html, body, #root, .window, .main, .main *):has(.browser-live[data-there]), .browser-live[data-there] { background: transparent !important; }");
  win.show();
  win.moveTop();
  app.focus({ steal: true });
  win.focus();
  studio.focus();

  // ---- ways to look and to press ----
  const inStudio = <V,>(code: string): Promise<V> => studio.executeJavaScript(code) as Promise<V>;
  const pageOf = (): WebContents | undefined => webContents.getAllWebContents().find((c) => c.getURL().includes(".test"));
  const inPage = <V,>(code: string): Promise<V> => pageOf()?.executeJavaScript(code, true) as Promise<V>;
  const rectOf = (selector: string): Promise<Rect | null> => inStudio(`(()=>{const r=document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();return r?{x:r.x,y:r.y,width:r.width,height:r.height}:null})()`);
  const at = (x: number, y: number): Point => {
    const { x: left, y: top } = win.getContentBounds();
    return [Math.round(left + x), Math.round(top + y)];
  };
  const middle = async (selector: string): Promise<Point> => {
    const r = await rectOf(selector);
    if (r === null) throw new Error(`not on screen: ${selector}`);
    return at(r.x + r.width / 2, r.y + r.height / 2);
  };
  const button = (name: string): Promise<string> => inStudio(`(()=>{const b=[...document.querySelectorAll("button")].find(b=>(b.getAttribute("aria-label")??b.textContent).trim()===${JSON.stringify(name)});if(!b)throw new Error("no button");b.dataset.trial=${JSON.stringify(name)};return '[data-trial="${name}"]'})()`);
  const until = async (test: () => Promise<boolean> | boolean, ms = 4_000): Promise<boolean> => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await test()) return true;
    return false;
  };

  /** The real screen, as a person sees it. */
  const picture = (name: string): NativeImage => {
    const file = join(OUT, `${LAYOUT}-${name}.png`);
    if (MAC) execFileSync("screencapture", ["-x", file], { timeout: 20_000 });
    else execFileSync("import", ["-window", "root", file], { timeout: 20_000 });
    return nativeImage.createFromBuffer(readFileSync(file));
  };
  /** How much of a part of the window shows the page's colour, also when a dialog's shade darkens it. */
  const share = (from: NativeImage, part: Rect): number => {
    const { width, height } = from.getSize();
    const scale = width / screen.getPrimaryDisplay().bounds.width;
    const [left, top] = at(part.x, part.y);
    const pixels = from.toBitmap();
    let [seen, page] = [0, 0];
    for (let y = Math.ceil(top * scale); y < Math.min(height, (top + part.height) * scale); y += 2)
      for (let x = Math.ceil(left * scale); x < Math.min(width, (left + part.width) * scale); x += 2) {
        const i = (y * width + x) * 4;
        const [b = 0, g = 0, r = 0] = [pixels[i], pixels[i + 1], pixels[i + 2]];
        seen += 1;
        if (r > 50 && b > 50 && g < 0.4 * Math.min(r, b)) page += 1;
      }
    return seen === 0 ? 0 : Math.round((page / seen) * 1000) / 1000;
  };
  const inner = (r: Rect, by: number): Rect => ({ x: r.x + by, y: r.y + by, width: r.width - 2 * by, height: r.height - 2 * by });

  // ---- the page is there, and Studio's own parts are not covered ----
  must("the window has the keyboard", await until(() => win.isFocused()));
  must("the page opens", (await browser.open("http://a.test/one")).ok);
  must("Studio's row is there", await until(async () => (await rectOf('[data-testid="browser-row"]')) !== null));
  await wait(1_000);
  input.click(await middle(await button("Show it")));
  must("a real press on Show it shows the page", await until(() => browser.state().shown));
  await wait(1_000);
  const box = (await rectOf(".browser-live")) as Rect;
  let seen = picture("page");
  must("the page can be seen in all of its place", share(seen, inner(box, 3)) > 0.98, share(seen, inner(box, 3)));
  for (const part of [".sidebar", '[data-testid="browser-row"]', ".dock"]) {
    const r = (await rectOf(part)) as Rect;
    must(`the page doesn't show through ${part}`, share(seen, r) < 0.01, share(seen, r));
  }
  const drawn = await inPage<number>("frames_");
  await wait(1_000);
  must("the page goes on drawing and doesn't think it is hidden", (await inPage<number>("frames_")) > drawn + 5 && (await inPage("document.visibilityState")) === "visible", { frames: (await inPage<number>("frames_")) - drawn });

  // ---- what costs what, before anything else is pressed ----
  app.getAppMetrics();
  await wait(5_000);
  const metrics = app.getAppMetrics();
  await inStudio(`(()=>{const i=document.createElement("input");i.id="typing";i.style.cssText="position:fixed;left:8px;bottom:40px;width:180px;z-index:30";document.body.append(i);window.late=[];
    i.addEventListener("keydown",e=>requestAnimationFrame(()=>{const c=new MessageChannel();c.port1.onmessage=()=>late.push(performance.now()-e.timeStamp);c.port2.postMessage(0)}))})();0`);
  input.click(await middle("#typing"));
  await wait(300);
  for (let i = 0; i < 60; i += 1) {
    input.key("a");
    await wait(70);
  }
  await wait(500);
  const late = (await inStudio<number[]>("late")).sort((a, b) => a - b);
  const round = (n: number | undefined): number => Math.round((n ?? 0) * 10) / 10;
  const measured: Measured = {
    typing: { median: round(late[Math.floor(late.length / 2)]), most: round(late[Math.floor(late.length * 0.95)]), count: late.length },
    memoryMb: Math.round(metrics.reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024),
    processes: metrics.length,
    cpu: round(metrics.reduce((sum, m) => sum + m.cpu.percentCPUUsage, 0)),
  };
  must("every key typed beside the page arrives", (await inStudio<string>("typing.value")).length === 60, late.length);
  await inStudio("typing.remove();0");
  say("measured", measured);
  writeFileSync(join(OUT, `${TOP ? "top" : "today"}.json`), JSON.stringify(measured));

  // ---- the owner's hands ----
  const centre = at(box.x + box.width / 2, box.y + box.height / 2);
  const poke = async (): Promise<{ noticed: Record<string, number>; top: number; keys: number }> => {
    await inPage("scrollTo(0,0);0");
    await wait(300);
    await inPage("n={};0");
    await inStudio("window.keys=0;if(!window.counts){window.counts=1;addEventListener('keydown',()=>keys++,true)};0");
    input.wheel(centre);
    await wait(500);
    const top = await inPage<number>("scrollY");
    input.click(centre);
    await wait(50);
    input.key("a");
    input.right(centre);
    await wait(500);
    return { noticed: await inPage("n"), top, keys: await inStudio("keys") };
  };
  const quiet = (p: Awaited<ReturnType<typeof poke>>): boolean => p.top === 0 && Object.keys(p.noticed).length === 0;
  let poked = await poke();
  must("nothing the owner does over the page reaches it", quiet(poked), poked);
  goal("a click over the page leaves the keyboard with Studio at once", poked.keys > 0, poked.keys);
  // Without Chromium's switch: today the input arrives, which shows that these are real presses. Studio on top must stop it alone.
  await pageOf()?.debugger.sendCommand("Input.setIgnoreInputEvents", { ignore: false });
  poked = await poke();
  if (TOP) must("even without Chromium's switch nothing reaches the page", quiet(poked), poked);
  else must("control: without Chromium's switch it does reach the page", poked.top > 0 && (poked.noticed.click ?? 0) > 0, poked);
  await pageOf()?.debugger.sendCommand("Input.setIgnoreInputEvents", { ignore: true });
  const down = await browser.scroll("down");
  must("the task's own scrolling works", down.ok && (await inPage<number>("scrollY")) > 0);
  studio.focus();

  // ---- what Studio draws lies above, and the page stays in sight around it ----
  const covers = async (name: string, selector: string): Promise<void> => {
    const there = await until(async () => (await rectOf(selector)) !== null);
    await wait(700);
    const r = await rectOf(selector);
    if (!there || r === null) return must(`${name} opens`, false);
    seen = picture(name);
    goal(`${name}: nothing of the page lies over it`, share(seen, inner(r, 4)) < 0.01, share(seen, inner(r, 4)));
    // A strip of the page beside or below the thing itself.
    const strip = { x: box.x + 200, y: box.y + box.height - 24, width: 160, height: 14 };
    goal(`${name}: the page can still be seen around it`, browser.state().shown && share(seen, strip) > 0.95, share(seen, strip));
  };
  await inStudio("trial.dialog();0");
  await covers("dialog", '[data-testid="quit-card"]');
  // Today the page is hidden now, and a hidden page gives no picture.
  if (browser.state().shown) {
    const own = await soon(pageOf()?.capturePage());
    if (own === "no answer") throw new Error("no picture of the page");
    const { width, height } = own.getSize();
    const pixels = own.toBitmap();
    let other = 0;
    for (let i = 0; i < pixels.length; i += 4) if (!((pixels[i] ?? 0) > 180 && (pixels[i + 1] ?? 255) < 60 && (pixels[i + 2] ?? 0) > 180)) other += 1;
    must("nothing Studio draws is in the page's own picture", width > 0 && other / (width * height) < 0.01, { width, height, other });
  }
  // The page does what it can to come above.
  say("the page asks for the whole screen", await soon(inPage("document.documentElement.requestFullscreen().then(()=>'given',()=>'refused')")));
  must("it doesn't get the whole screen", !win.isFullScreen() && (await soon(inPage("innerWidth"))) === Math.round(box.width), await soon(inPage("innerWidth")));
  await soon(inPage("window.focus();0"));
  pageOf()?.focus();
  await wait(500);
  const card = (await rectOf('[data-testid="quit-card"]')) as Rect;
  goal("the page can't come above a dialog", share(picture("dialog-page-tries"), inner(card, 4)) < 0.01);
  studio.focus();
  input.click(await middle(await button("Cancel")));
  must("a real press on the dialog's button works", await until(async () => (await rectOf('[data-testid="quit-card"]')) === null));

  const search = await button("Command palette");
  input.click(await middle(search));
  await covers("palette", ".cp-shell");
  input.key("a");
  must("real keys go to the palette", await until(() => inStudio<boolean>(`document.querySelector('[data-testid="command-palette"] input')?.value === "a"`)));
  // The first clears what was typed, the second closes it.
  input.key("Escape");
  await wait(300);
  input.key("Escape");
  must("Escape closes the palette", await until(async () => (await rectOf('[data-testid="command-palette"]')) === null));

  await inStudio("trial.message();0");
  await covers("message", ".toast");
  input.click(await middle(".toast-dismiss"));
  must("a real press puts the message away", await until(async () => (await rectOf(".toast")) === null));

  // A tooltip is drawn by the style sheet above its button, so it has no box to ask for: the picture says whether it is there.
  await wait(800);
  const last = await inStudio<Rect>(`(()=>{const r=[...document.querySelectorAll(".dock-end .dock-btn")].at(0).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()`);
  const above = { x: last.x - 10, y: box.y + box.height - 26, width: last.width + 20, height: 24 };
  input.move(centre);
  await wait(500);
  const before = share(picture("no-tooltip"), above);
  input.move(at(last.x + last.width / 2, last.y + last.height / 2));
  await wait(1_000);
  const after = share(picture("tooltip"), above);
  goal("a tooltip lies above the page", before > 0.98 && after < 0.75, { before, after });

  // ---- Studio's own window still works everywhere ----
  const toggle = await button("What it did");
  input.click(await middle(toggle));
  must("a real press on What it did hides the page", await until(() => !browser.state().shown));
  must("and nothing of it is left", share(picture("list"), box) < 0.01);
  input.click(await middle(toggle));
  must("a second press brings it back", await until(() => browser.state().shown));
  await wait(500);
  win.setContentSize(900, 560);
  await wait(1_000);
  const small = (await rectOf(".browser-live")) as Rect;
  seen = picture("small");
  must("after the window gets smaller, Studio and the page fit it", (await inStudio<number>("innerWidth")) === win.getContentBounds().width && share(seen, inner(small, 3)) > 0.98 && share(seen, (await rectOf(".dock")) as Rect) < 0.01, { share: share(seen, inner(small, 3)) });
  // The sidebar's own scrolling, made long enough to scroll.
  await inStudio(`(()=>{const d=document.createElement("div");d.style.cssText="flex:none;height:900px";document.querySelector(".sidebar").append(d)})();0`);
  input.wheel(at(100, 400));
  must("the wheel scrolls the sidebar beside the page", await until(() => inStudio<boolean>("document.querySelector('.sidebar').scrollTop>0")));
  await inStudio("document.querySelector('.sidebar').scrollTop=0;0");

  for (const [what, x, y] of [["the sidebar's top", 150, 26], ["the row above the page", 560, 20]] as const) {
    const from = win.getBounds();
    const [px, py] = at(x, y);
    await input.drag([px, py], [px + 60, py + 40]);
    await wait(600);
    const to = win.getBounds();
    // The same on both: whether this machine moves a window this way at all is what today's run says.
    say(`dragging ${what} moves the window`, { x: to.x - from.x, y: to.y - from.y });
  }

  await inStudio(`(()=>{const b=[...document.querySelectorAll(".nav-item")].find(b=>b.textContent.includes("Team"));b.dataset.trial="team"})();0`);
  input.click(await middle('[data-trial="team"]'));
  must("a real press in the sidebar opens another screen, and the page goes", await until(async () => (await inStudio<string>("location.hash")) === "#/team" && !browser.state().shown));
  await inStudio(`(()=>{const d=document.createElement("div");d.id="long";d.style.cssText="position:absolute;inset:0;overflow:auto;background:#fff;z-index:20";const e=document.createElement("div");e.style.cssText="height:4000px";d.append(e);document.querySelector(".content").append(d)})();0`);
  input.wheel(at(560, 300));
  must("the wheel works where the page was", await until(() => inStudio<boolean>("document.getElementById('long').scrollTop>0")));
  must("nothing of the page is left on another screen", share(picture("team"), { x: 240, y: 60, width: 640, height: 400 }) < 0.01);

  // ---- for the tests and the main process ----
  studio.debugger.attach("1.3");
  const info = (await studio.debugger.sendCommand("Target.getTargetInfo")) as { targetInfo?: { type?: string } };
  say("what the window's content is, for the test tools", { type: info.targetInfo?.type, browserWindows: BrowserWindow.getAllWindows().length, fromContents: BrowserWindow.fromWebContents(studio) !== null });

  // ---- the two layouts side by side ----
  const earlier = join(OUT, "today.json");
  if (TOP && existsSync(earlier)) {
    const today = JSON.parse(readFileSync(earlier, "utf8")) as Measured;
    say("today against on top", { today, top: measured });
    must("typing isn't noticeably slower (one frame at most)", measured.typing.median <= today.typing.median + 17, [today.typing.median, measured.typing.median]);
    must("memory grows by less than 50 MB", measured.memoryMb <= today.memoryMb + 50, [today.memoryMb, measured.memoryMb]);
  } else if (TOP) must("today's numbers are there to compare", false);

  // ---- Studio's own contents live and end with the window ----
  studio.reload();
  must("Studio is there again after a reload", await until(async () => !studio.isLoading() && (await rectOf(".sidebar").catch(() => null)) !== null));
  win.destroy();
  must("closing the window ends Studio's contents", await until(() => studio.isDestroyed()));
}

app.on("window-all-closed", () => undefined);
// A stuck step must not hold the job.
setTimeout(() => {
  console.log("FAIL took too long");
  app.exit(1);
}, 240_000);
void app
  .whenReady()
  .then(trial)
  .catch((err: unknown) => {
    console.log("FAIL threw", err instanceof Error ? err.stack : err);
    bad.push("threw");
  })
  .finally(() => {
    console.log(bad.length === 0 ? "ALL PASS" : `FAILED: ${bad.join("; ")}`);
    app.exit(bad.length === 0 ? 0 : 1);
  });
