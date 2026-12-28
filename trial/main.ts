// A trial: does Chromium's own switch keep the owner's mouse, wheel and keys from the page a task works in, while Studio's row,
// Stop and the task's own scrolling still work? The mouse and keys are real ones, sent by xdotool to a virtual screen.
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { BrowserWindow, app, webContents } from "electron";
import type { WebContents } from "electron";
import { createStudioBrowser } from "../app/electron/browser/browser";

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const PAGE = `<!doctype html><title>t</title><body style="margin:0;height:9000px"><a href="/two">two</a> <a href="http://b.test/three">three</a>
<input id=i style="position:fixed;top:80px;left:20px;width:300px"><script>window.n={};
for(const k of ["wheel","scroll","mousemove","mousedown","click","contextmenu","keydown","input","focusin"])addEventListener(k,()=>n[k]=(n[k]||0)+1,true);
if(location.pathname==="/loop")setTimeout(()=>{for(;;);},300)</script>`;
const ROW = `<!doctype html><title>studio</title><body style="margin:0;overflow:hidden"><div style="height:40px;background:#ddd">
<button id=stop style="position:absolute;left:700px;top:5px;width:90px;height:30px" onclick="console.log('STOP')">Stop</button>
<button id=other style="position:absolute;left:560px;top:5px;width:90px;height:30px" onclick="s.other++">Other</button>
<input id=t style="position:absolute;left:300px;top:5px;width:200px;height:26px"></div>
<div id=list style="width:200px;height:560px;overflow:auto"><div style="height:5000px">list</div></div>
<script>window.s={other:0,keys:0};addEventListener("keydown",()=>s.keys++,true)</script>`;
const HOLE = { x: 200, y: 40, width: 600, height: 560 };

const bad: string[] = [];
const say = (what: string, value: unknown): void => console.log(`RESULT ${what}: ${JSON.stringify(value)}`);
const must = (what: string, ok: boolean, value?: unknown): void => {
  console.log(`${ok ? "PASS" : "FAIL"} ${what}${value === undefined ? "" : ` ${JSON.stringify(value)}`}`);
  if (!ok) bad.push(what);
};

async function run(): Promise<void> {
  const server = createServer((_q, r) => {
    r.setHeader("content-type", "text/html");
    r.end(PAGE);
  }).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  const { port } = server.address() as AddressInfo;
  const browser = createStudioBrowser({ siteCheck: async () => ({ allowed: true }), testPort: (host) => (host.endsWith(".test") ? port : undefined), partition: "trial" });

  const win = new BrowserWindow({ x: 100, y: 100, width: 800, height: 600, frame: false, webPreferences: { sandbox: true } });
  await win.loadURL(`data:text/html,${encodeURIComponent(ROW)}`);
  await wait(500);
  const at = win.getContentBounds();
  say("window", at);
  const x = (...args: (string | number)[]): void => void execFileSync("xdotool", args.map(String));
  const moveTo = (px: number, py: number): void => x("mousemove", at.x + px, at.y + py);
  const studio = <T>(code: string): Promise<T> => win.webContents.executeJavaScript(code) as Promise<T>;
  const pageOf = (): WebContents => webContents.getAllWebContents().find((c) => c.getURL().includes(".test/")) as WebContents;
  const inPage = <T>(code: string): Promise<T> => pageOf().executeJavaScript(code) as Promise<T>;

  /** Wheel, move, click, drag, right-click and typing over the middle of the page. */
  const poke = async (): Promise<{ y: number; n: Record<string, number>; typed: string }> => {
    await inPage("scrollTo(0,0);document.getElementById('i').value='';0");
    await wait(200);
    await inPage("n={};0");
    moveTo(500, 300);
    for (let i = 0; i < 5; i += 1) { x("click", 5); await wait(60); }
    moveTo(505, 310);
    await wait(400);
    const y = await inPage<number>("scrollY");
    x("mousedown", 1); moveTo(560, 350); x("mouseup", 1);
    moveTo(HOLE.x + 100, HOLE.y + 90);
    x("click", 1); await wait(150);
    x("type", "abc"); x("key", "Next");
    x("click", 3); await wait(150);
    x("key", "Escape"); await wait(400);
    return { y, n: await inPage("n"), typed: await inPage("document.getElementById('i').value") };
  };
  const quiet = (seen: Awaited<ReturnType<typeof poke>>): boolean => seen.y === 0 && seen.typed === "" && Object.keys(seen.n).length === 0;
  const detached: string[] = [];
  const ignore = async (on: boolean): Promise<void> => {
    const { debugger: line } = pageOf();
    if (!line.isAttached()) {
      line.attach("1.3");
      line.on("detach", (_e, why) => detached.push(why));
    }
    await line.sendCommand("Input.setIgnoreInputEvents", { ignore: on });
  };
  /** Studio's own row and list, with real presses. */
  const row = async (label: string): Promise<void> => {
    await studio("s={other:0,keys:0};document.getElementById('t').value='';document.getElementById('list').scrollTop=0;0");
    moveTo(605, 20); x("click", 1); await wait(150);
    moveTo(400, 18); x("click", 1); await wait(150); x("type", "hello"); await wait(200);
    moveTo(100, 300); for (let i = 0; i < 3; i += 1) x("click", 5);
    await wait(500);
    const seen = await studio<{ other: number; typed: string; list: number }>("({other:s.other,typed:document.getElementById('t').value,list:document.getElementById('list').scrollTop})");
    must(`${label}: Studio's button, field and list work`, seen.other === 1 && seen.typed === "hello" && seen.list > 0, seen);
  };

  must("opens", (await browser.open("http://a.test/one")).ok);
  must("shows", browser.show(win, HOLE).ok);
  await wait(500);
  // Studio's list, before anything touched the page and with the switch not on yet: is a wheel over it ever lost?
  const list = async (label: string, before: number): Promise<number> => {
    await studio("document.getElementById('list').scrollTop=0;0");
    await wait(before);
    moveTo(100, 300);
    await wait(50);
    const tops: number[] = [];
    for (let i = 0; i < 6; i += 1) { x("click", 5); await wait(150); tops.push(await studio("document.getElementById('list').scrollTop")); }
    say(`list, ${label}`, tops);
    return tops.at(-1) ?? 0;
  };
  await list("no switch, page never touched", 0);
  const early = await poke();
  say("first input after the page is shown", early);
  await wait(1500);
  const plain = await poke();
  must("control: without the switch the wheel, clicks and keys do reach the page", plain.y > 0 && (plain.n.click ?? 0) > 0 && plain.typed === "abc" && (plain.n.contextmenu ?? 0) > 0, plain);

  await list("no switch, at once after the page had the wheel", 0);
  await list("no switch, two seconds later", 2000);
  await ignore(true);
  let seen = await poke();
  must("switch on: nothing reaches the page", quiet(seen), seen);
  say("focus after a click on the page", { studio: win.webContents.isFocused(), page: pageOf().isFocused(), keysInStudio: await studio("s.keys") });
  await list("switch on, at once after the wheel over the page", 0);
  await list("switch on, two seconds later", 2000);
  await row("switch on");
  for (let i = 0; i < 4; i += 1) {
    await poke();
    must(`switch on, round ${i + 1}: the list scrolls after the wheel was over the page`, (await list(`round ${i + 1}`, 0)) > 0);
  }

  // A click on the page takes the keyboard with it. Given back at once, Studio's own keys go on working.
  const focusNow = (): unknown => ({ window: win.isFocused(), studio: win.webContents.isFocused(), page: pageOf().isFocused() });
  const typed = async (label: string): Promise<boolean> => {
    await studio("s.keys=0;document.getElementById('t').value='';0");
    x("type", "back"); await wait(300);
    const got = await studio<string>("document.getElementById('t').value");
    say(label, { got, ...(focusNow() as object) });
    return got === "back";
  };
  const field = async (): Promise<void> => { moveTo(400, 18); x("click", 1); await wait(300); };
  const events: string[] = [];
  win.on("focus", () => events.push("window focus")); win.on("blur", () => events.push("window blur"));
  await field();
  // Does the call alone, with nothing on the page pressed, upset the window here?
  win.webContents.focus(); await wait(1000);
  await typed("keyboard: the call alone");
  await field(); moveTo(500, 300); x("click", 1); await wait(300);
  say("keyboard: after a click on the page", focusNow());
  win.webContents.focus(); await wait(1000);
  const plainCall = await typed("keyboard: given back by the call");
  await field(); moveTo(500, 300); x("click", 1); await wait(300);
  win.webContents.focus(); await wait(100); win.focus(); await wait(1000);
  await typed("keyboard: the call, then the window");
  await field(); moveTo(500, 300); x("click", 1); await wait(300);
  browser.hide(); await wait(300); browser.show(win, HOLE); await wait(300);
  await typed("keyboard: the page taken out and put back");
  say("keyboard: window events", events);
  await field();
  must("a click on Studio's field brings the keyboard back", await typed("keyboard: a click on the field"));
  say("keyboard: plain call works", plainCall);

  const down = await browser.scroll("down");
  must("the task's own scrolling works", down.ok && down.value.top > 0, down);
  const end = await browser.scroll("bottom");
  must("the task scrolls to the end", end.ok && end.value.atEnd, end);
  must("the task scrolls back", (await browser.scroll("top")).ok && (await inPage<number>("scrollY")) === 0);

  for (const link of ["two", "three"]) {
    const read = await browser.read();
    const id = read.ok ? read.value.links.find((l) => l.address.endsWith(link))?.id : undefined;
    must(`the task follows the link to ${link}`, id !== undefined && (await browser.follow(id)).ok, pageOf()?.getURL());
    await wait(300);
    seen = await poke();
    must(`on page ${link}: nothing reaches it`, quiet(seen), seen);
  }
  browser.hide();
  await wait(200);
  browser.show(win, HOLE);
  await wait(300);
  seen = await poke();
  must("after a move to the background and back: nothing reaches it", quiet(seen), seen);
  must("the switch stayed on by itself", detached.length === 0, detached);
  say("the page can tell", await inPage("({webdriver:navigator.webdriver})"));

  await ignore(false);
  seen = await poke();
  must("control: switched off, input reaches the page again", seen.y > 0, seen);
  await ignore(true);

  // Stop, by a real press on the row, with the page stuck in a loop.
  must("opens the page that gets stuck", (await browser.open("http://a.test/loop")).ok);
  await wait(800);
  moveTo(500, 300); for (let i = 0; i < 5; i += 1) x("click", 5);
  let stoppedAt = 0;
  win.webContents.on("console-message", (event) => {
    if (event.message !== "STOP") return;
    const from = Date.now();
    browser.stop();
    stoppedAt = Date.now() - from;
  });
  const stuck = pageOf();
  const pid = stuck.getOSProcessId();
  moveTo(745, 20); x("click", 1);
  for (let i = 0; i < 40 && browser.state().open; i += 1) await wait(50);
  await wait(500);
  const alive = app.getAppMetrics().some((m) => m.pid === pid);
  must("Stop on the row ends a stuck page and its process", !browser.state().open && stuck.isDestroyed() && !alive, { stoppedAt, alive });
  await row("after Stop");

  must("a new page opens after Stop", (await browser.open("http://a.test/one")).ok && browser.show(win, HOLE).ok);
  await wait(400);
  await ignore(true);
  seen = await poke();
  must("the switch works on the new page", quiet(seen), seen);
  browser.stop();
}

app.on("window-all-closed", () => undefined);
void app.whenReady().then(run).catch((err: unknown) => {
  console.log("FAIL threw", err instanceof Error ? err.stack : err);
  bad.push("threw");
}).finally(() => {
  console.log(bad.length === 0 ? "ALL PASS" : `FAILED: ${bad.join("; ")}`);
  app.exit(bad.length === 0 ? 0 : 1);
});
