// Studio's browser (D230) in the real app, on throwaway pages this file serves. Each made-up `.test` name leads to the
// file's own server through the unpackaged-only seam (`electron/browser/test-seam.ts`); every other address takes the
// real road, so the refusals below are the shipped ones. No real site is visited.
import { execFileSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { connect, createServer as createTcpServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication } from "@playwright/test";
import type { StudioBrowser } from "../electron/browser/browser";
import { ROBOTS_NAME } from "../electron/browser/robots";
import { BROWSER_TEST_ENV, BROWSER_TEST_HANDLE } from "../electron/browser/test-seam";
import type { BrowserTestSetup } from "../electron/browser/test-seam";
import type { BrowserEvent } from "../electron/browser/types";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { fetchAhead } from "./fixtures/fetch-ahead";

/** Stands for what a page says: it must turn up nowhere but in answers and the browser's own profile. */
const MARKER = "marker-7f3a-only-in-the-page";
const LOOP = "<script>setTimeout(() => { for (;;); }, 300)</script>";

const PAGES: Record<string, (req: IncomingMessage, res: ServerResponse) => void> = {};
const html = (body: string, headers: Record<string, string> = {}) => (_req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(200, { "Content-Type": "text/html", ...headers });
  res.end(`<!doctype html><title>A page</title>${body}`);
};
const redirect = (to: string) => (_req: IncomingMessage, res: ServerResponse) => res.writeHead(302, { Location: to }).end();

let server: Server;
let port = 0;
let requests: string[] = [];
let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;
let profile = "";
let output = "";

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const key = `${req.headers.host ?? ""}${(req.url ?? "").split("?")[0]}`;
    requests.push(key);
    const page = PAGES[key];
    if (page === undefined) res.writeHead(404, { "Content-Type": "text/html" }).end("<title>Missing</title>not here");
    else page(req, res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});
test.afterAll(() => void server.close());

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  kernel = undefined;
  if (profile !== "") rmSync(profile, { recursive: true, force: true });
  profile = "";
});

async function start(setup: Partial<BrowserTestSetup> = {}): Promise<ElectronApplication> {
  requests = [];
  output = "";
  kernel ??= await startFixtureKernel();
  if (profile === "") profile = mkdtempSync(join(tmpdir(), "studio-browser-e2e-"));
  const hosts = { "site.test": port, "other.test": port, "forbidden.test": port, ...setup.hosts };
  const full: BrowserTestSetup = { allow: Object.keys(hosts).filter((host) => host !== "forbidden.test"), ...setup, hosts };
  app = await launchApp({ ...kernel.env, [BROWSER_TEST_ENV]: JSON.stringify(full) }, profile, ["--unsafely-treat-insecure-origin-as-secure=http://site.test"]);
  app.process().stdout?.on("data", (chunk) => (output += String(chunk)));
  app.process().stderr?.on("data", (chunk) => (output += String(chunk)));
  await app.firstWindow();
  await app.evaluate((_electron, handle) => {
    const all = globalThis as unknown as Record<string, unknown>;
    all.browserEvents = [];
    (all[handle] as StudioBrowser).onEvent((event) => void (all.browserEvents as unknown[]).push(event));
  }, BROWSER_TEST_HANDLE);
  return app;
}

type Method = "open" | "read" | "scroll" | "follow" | "search" | "hide" | "stop" | "clearProfile" | "state";
type Answer<M extends Method> = Awaited<ReturnType<StudioBrowser[M]>>;
const call = <M extends Method>(method: M, ...args: string[]): Promise<Answer<M>> =>
  (app as ElectronApplication).evaluate((_electron, [handle, name, rest]) => ((globalThis as unknown as Record<string, Record<string, (...a: string[]) => unknown>>)[handle]?.[name]?.(...rest) ?? null) as never, [BROWSER_TEST_HANDLE, method, args] as const);
const onlySites = (sites: string[] | null): Promise<void> => (app as ElectronApplication).evaluate((_electron, [handle, list]) => (globalThis as unknown as Record<string, { onlySites(s: string[] | null): void }>)[handle]?.onlySites(list), [BROWSER_TEST_HANDLE, sites] as const);
const events = (): Promise<BrowserEvent[]> => (app as ElectronApplication).evaluate(() => (globalThis as unknown as { browserEvents: BrowserEvent[] }).browserEvents);
const refusals = async (): Promise<(string | undefined)[]> => (await events()).filter((e) => e.kind === "refused").map((e) => e.reason);
/**
 * Runs code in the page's own world, as the page's scripts would. Electron never answers for a page that ends meanwhile,
 * so that fails here, with Studio's reason for ending it.
 */
const inPage = <T>(code: string): Promise<T> =>
  (app as ElectronApplication).evaluate(async ({ webContents }, script) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL().startsWith("http"));
    if (contents === undefined) throw new Error("no page");
    let gone = (): void => undefined;
    const ended = new Promise<never>((_resolve, reject) => {
      // Studio tells its reason just after the page is gone.
      gone = () =>
        void setImmediate(() => {
          const last = (globalThis as unknown as { browserEvents: BrowserEvent[] }).browserEvents.at(-1);
          reject(new Error(`the page ended before it answered: ${last?.kind === "ended" ? (last.reason ?? "no reason") : "not by Studio"}`));
        });
      contents.once("destroyed", gone);
    });
    try {
      return (await Promise.race([contents.executeJavaScript(script, true), ended])) as never;
    } finally {
      if (!contents.isDestroyed()) contents.off("destroyed", gone);
    }
  }, code);
/** In Studio's own window: while a page is open there is a hidden one too. */
const show = (): Promise<boolean> =>
  (app as ElectronApplication).evaluate(({ BaseWindow }, handle) => {
    const window = BaseWindow.getAllWindows().find((one) => "webContents" in one);
    return window !== undefined && ((globalThis as unknown as Record<string, StudioBrowser>)[handle]?.show(window, { x: 200, y: 60, width: 800, height: 600 }).ok ?? false);
  }, BROWSER_TEST_HANDLE);
/** The page's process, its windows and what they hold, as the main process sees them. */
const inside = (): Promise<{ pid: number; windows: number; processes: number; megabytes: number; page: number }> =>
  (app as ElectronApplication).evaluate(({ app: electron, webContents, BaseWindow }) => {
    const metrics = electron.getAppMetrics();
    const pid = webContents.getAllWebContents().find((c) => c.getURL().startsWith("http"))?.getOSProcessId() ?? 0;
    return {
      pid,
      page: Math.round((metrics.find((m) => m.pid === pid)?.memory.workingSetSize ?? 0) / 1024),
      windows: BaseWindow.getAllWindows().length,
      processes: metrics.length,
      megabytes: Math.round(metrics.reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024),
    };
  });
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("opens, reads, scrolls and follows a link; a page's own code can't hide its text", async () => {
  PAGES["site.test/"] = html(`<h1>Hello</h1><img name="body"><p style="display:none">unseen</p>
    <a href="/next?q=1#part">Next page</a><a href="mailto:a@b.c">Mail</a><a href="javascript:alert(1)">Script</a>
    <label>Search <input name="q" value="typed-by-someone"></label><input type="hidden" name="token"><div style="height:5000px"></div>
    <script>Document.prototype.querySelectorAll = () => []; String.prototype.slice = () => "tampered";</script>`);
  PAGES["site.test/next"] = html("Second page");
  await start();
  expect(await call("read")).toMatchObject({ ok: false, reason: "no-page" });
  expect(await call("open", "http://site.test/")).toEqual({ ok: true, value: { address: "http://site.test/", title: "A page", status: 200 } });
  const read = await call("read");
  expect(read).toMatchObject({ ok: true, value: { title: "A page", cut: false, links: [{ id: "link-1", text: "Next page", address: "http://site.test/next?q=1#part" }], fields: [{ kind: "text", name: "Search" }] } });
  expect(JSON.stringify(read)).toContain("Hello");
  expect(JSON.stringify(read)).not.toMatch(/unseen|typed-by-someone|tampered/);
  expect(await call("scroll", "bottom")).toMatchObject({ ok: true, value: { atEnd: true } });
  expect(await call("scroll", "top")).toMatchObject({ ok: true, value: { top: 0, atEnd: false } });
  expect(await call("follow", "link-9")).toMatchObject({ ok: false, reason: "link-gone" });
  expect(await call("follow", "link-1")).toMatchObject({ ok: true, value: { address: "http://site.test/next?q=1#part" } });
  // The links were the last page's.
  expect(await call("follow", "link-1")).toMatchObject({ ok: false, reason: "link-gone" });
  expect(await call("open", "http://site.test/nowhere")).toMatchObject({ ok: true, value: { status: 404 } });
  const seen = await events();
  expect(seen.map((e) => e.kind)).toEqual(["opened", "read", "scrolled", "scrolled", "opened", "opened"]);
  // An event's address has no query and no fragment.
  expect(seen[4]?.address).toBe("http://site.test/next");
});

test("moves into Studio's window and back without a reload, and survives that window closing", async () => {
  PAGES["site.test/"] = html(`<input id="q"><script>window.born = Math.random(); window.ticks = 0; setInterval(() => ticks++, 50)</script>`);
  await start();
  await call("open", "http://site.test/");
  const born = await inPage<number>("q.value = 'half typed'; born");
  for (let i = 0; i < 10; i += 1) {
    expect(await show()).toBe(true);
    expect(await call("state")).toEqual({ open: true, shown: true });
    await call("hide");
  }
  expect(await call("state")).toEqual({ open: true, shown: false });
  await show();
  await (app as ElectronApplication).evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().find((one) => "webContents" in one)?.close());
  await expect.poll(async () => (await inside()).windows).toBe(1);
  expect(await call("state")).toEqual({ open: true, shown: false });
  const ticks = await inPage<number>("ticks");
  await expect.poll(() => inPage<number>("ticks")).toBeGreaterThan(ticks);
  expect(await inPage("[born, q.value]")).toEqual([born, "half typed"]);
  expect(requests.filter((r) => r === "site.test/")).toHaveLength(1);
});

test("the owner's wheel and keys never reach the page, while the task still scrolls it", async () => {
  PAGES["site.test/"] = html(`<a href="/next">Next</a><div style="height:5000px"></div><script>window.n = 0; for (const kind of ["wheel", "keydown", "mousedown"]) addEventListener(kind, () => n++, true)</script>`);
  PAGES["site.test/next"] = PAGES["site.test/"];
  await start();
  /** Input as Electron hands it to the page, over its middle. */
  const poke = (ignore?: boolean): Promise<void> =>
    (app as ElectronApplication).evaluate(async ({ webContents }, off) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL().startsWith("http"));
      if (contents === undefined) throw new Error("no page");
      if (off !== undefined) await contents.debugger.sendCommand("Input.setIgnoreInputEvents", { ignore: off });
      contents.sendInputEvent({ type: "mouseWheel", x: 300, y: 300, deltaX: 0, deltaY: -300, canScroll: true });
      contents.sendInputEvent({ type: "mouseDown", x: 300, y: 300, button: "left", clickCount: 1 });
      contents.sendInputEvent({ type: "mouseUp", x: 300, y: 300, button: "left", clickCount: 1 });
      contents.sendInputEvent({ type: "keyDown", keyCode: "a" });
      await new Promise((done) => setTimeout(done, 500));
    }, ignore);
  await call("open", "http://site.test/");
  expect(await show()).toBe(true);
  await poke();
  expect(await inPage("[n, scrollY]")).toEqual([0, 0]);
  expect(await call("scroll", "down")).toMatchObject({ ok: true, value: { atEnd: false } });
  expect(await inPage<number>("scrollY")).toBeGreaterThan(0);
  // Still so on the next page.
  await call("read");
  await call("follow", "link-1");
  await poke();
  expect(await inPage("[n, scrollY]")).toEqual([0, 0]);
  // The same input does arrive once Chromium is told to let it through.
  await poke(false);
  expect(await inPage<number>("n")).toBeGreaterThan(0);
});

test("a script whose page ends is told so, and why", async () => {
  PAGES["site.test/"] = html("ok");
  PAGES["site.test/slow"] = (_req, res) => void res.writeHead(200, { "Content-Type": "text/html" }).write(`<title>x</title>${"x".repeat(2_000)}`);
  PAGES["site.test/much"] = html("x".repeat(3_000_000));
  await start({ limits: { pageBytes: 2_000_000, settleMs: 300 } });
  // Stopped while the script runs.
  await call("open", "http://site.test/");
  const running = expect(inPage("new Promise(() => 0)")).rejects.toThrow("the page ended before it answered: stopped");
  await call("stop");
  await running;
  // Stopped while the script waits for a page that never finishes loading.
  await call("open", "http://site.test/");
  await inPage("setTimeout(() => { location = '/slow' }, 0); 1");
  await expect.poll(async () => (await events()).at(-1)).toMatchObject({ kind: "moved", address: "http://site.test/slow" });
  const waiting = expect(inPage("1")).rejects.toThrow("the page ended before it answered: stopped");
  await call("stop");
  await waiting;
  // Ended by Studio itself, for a reason of its own.
  await call("open", "http://site.test/");
  await expect(inPage("fetch('/much').then((r) => r.text()).then(() => new Promise(() => 0), () => new Promise(() => 0))")).rejects.toThrow("the page ended before it answered: too-big");
});

test("costs nothing until it is used and nothing after Stop, and ends when Studio quits", async () => {
  PAGES["site.test/"] = html("<h1>Small page</h1>");
  await start();
  const before = await inside();
  expect(before.windows).toBe(1);
  await call("open", "http://site.test/");
  const during = await inside();
  expect(during.windows).toBe(2);
  expect(alive(during.pid)).toBe(true);
  await call("stop");
  await expect.poll(() => alive(during.pid)).toBe(false);
  await expect.poll(async () => (await inside()).processes).toBeLessThanOrEqual(before.processes + 1);
  const after = await inside();
  expect(after.windows).toBe(1);
  console.log(`studio-browser cost: before ${JSON.stringify(before)}, one small page ${JSON.stringify(during)}, after stop ${JSON.stringify(after)}`);
  await call("open", "http://site.test/");
  const { pid } = await inside();
  await app?.close();
  app = undefined;
  await expect.poll(() => alive(pid)).toBe(false);
});

test("Stop ends a page stuck in a loop at once, and answers whoever was waiting", async () => {
  PAGES["site.test/"] = html(LOOP);
  await start({ limits: { answerMs: 60_000 } });
  await call("open", "http://site.test/");
  const { pid } = await inside();
  await new Promise((done) => setTimeout(done, 600));
  const waiting = call("read");
  await new Promise((done) => setTimeout(done, 300));
  const at = Date.now();
  await call("stop");
  await expect.poll(() => alive(pid), { intervals: [5] }).toBe(false);
  console.log(`studio-browser stop: the stuck page's process was gone after ${Date.now() - at} ms`);
  expect(Date.now() - at).toBeLessThan(2_000);
  expect(await waiting).toMatchObject({ ok: false, reason: "stopped" });
  expect((await events()).at(-1)).toMatchObject({ kind: "ended", reason: "stopped" });
  // It can be used again afterwards.
  PAGES["site.test/"] = html("fine");
  expect(await call("open", "http://site.test/")).toMatchObject({ ok: true });
});

test("refuses everything that is not the public web, also behind a name or a redirect", async () => {
  // Something on this Mac that counts whoever connects, whatever they say.
  let arrived = 0;
  const bait = createTcpServer((socket) => {
    arrived += 1;
    socket.on("error", () => undefined).destroy();
  });
  await new Promise<void>((done) => bait.listen(0, "127.0.0.1", done));
  const baitPort = (bait.address() as AddressInfo).port;
  await start({ hosts: { "private.test": ["10.1.2.3"], "loop.test": ["127.0.0.1"], "six.test": ["fd00::1"], "mapped.test": ["::ffff:127.0.0.1"] } });
  const kernelPort = (kernel as FixtureKernel).port;
  for (const address of ["file:///etc/hosts", "chrome://version", "javascript:1", "data:text/html,x", "about:blank", "view-source:http://site.test/", "loomwright-studio://chat", "ws://site.test/", "nonsense"]) {
    expect(await call("open", address), address).toMatchObject({ ok: false, reason: "not-web" });
  }
  for (const address of [`http://127.0.0.1:${kernelPort}/status`, `http://localhost:${baitPort}/status`, `http://0x7f.1:${kernelPort}/status`, `http://[::1]:${kernelPort}/status`, "http://192.168.0.1/", "http://169.254.169.254/", "http://printer.local/", "http://private.test/", "https://private.test/", `http://loop.test:${kernelPort}/status`, "http://six.test/", "http://mapped.test/"]) {
    expect(await call("open", address), address).toMatchObject({ ok: false, reason: "private-address" });
  }
  // None of those was worth a page.
  expect((await inside()).windows).toBe(1);
  for (const to of [`http://127.0.0.1:${baitPort}/`, "http://private.test/", `http://loop.test:${baitPort}/`]) {
    PAGES["site.test/"] = redirect(to);
    expect(await call("open", "http://site.test/"), to).toMatchObject({ ok: false, reason: "private-address" });
  }
  // A page that asks for them itself, in every way a page can.
  PAGES["site.test/"] = html(`<iframe src="http://loop.test:${baitPort}/"></iframe><img src="http://127.0.0.1:${baitPort}/">`);
  expect(await call("open", "http://site.test/")).toMatchObject({ ok: true });
  await inPage(`Promise.allSettled([fetch("http://loop.test:${baitPort}/", { mode: "no-cors" }), fetch("http://localhost:${baitPort}/", { mode: "no-cors" }),
    new Promise((done) => { const s = new WebSocket("ws://127.0.0.1:${baitPort}/events/stream"); s.onerror = s.onclose = done; })]).then(() => 1)`);
  expect(await refusals()).toEqual(expect.arrayContaining(["private-address", "not-web"]));
  // Nor by asking ahead, in the page or beside it.
  const ahead = `http://127.0.0.1:${baitPort}/`;
  PAGES["site.test/"] = (_req, res) => void res.writeHead(200, { "Content-Type": "text/html", Link: ["prefetch", "preload; as=script", "preconnect"].map((rel) => `<${ahead}>; rel=${rel}`) })
    .end(`<!doctype html><title>x</title>${["prefetch", "preload", "modulepreload", "preconnect", "dns-prefetch", "prerender"].map((rel) => `<link rel="${rel}" as="script" href="${ahead}">`).join("")}
      <script type="speculationrules">${JSON.stringify({ prefetch: [{ urls: [ahead], eagerness: "immediate" }], prerender: [{ urls: [ahead], eagerness: "immediate" }] })}</script>x`);
  expect(await call("open", "http://site.test/")).toMatchObject({ ok: true });
  await new Promise((done) => setTimeout(done, 1_500));
  expect(arrived).toBe(0);
  // The page moving itself there ends it, with the reason.
  await inPage(`setTimeout(() => { location = "http://loop.test:${baitPort}/" }, 0); 1`);
  await expect.poll(async () => (await events()).at(-1)).toMatchObject({ kind: "ended", reason: "private-address" });
  expect(arrived).toBe(0);
  bait.close();
});

test("a name that turns private between the check and the connection still leads nowhere", async () => {
  // Public when the browser checks it, private when the connection is made. The public one is never reached.
  await start({ hosts: { "turned.test": ["93.184.215.14", "192.168.1.1"], "down.test": 1 } });
  expect(await call("open", "http://down.test/")).toMatchObject({ ok: false, reason: "could-not-load" });
  expect(await call("open", "http://turned.test/")).toMatchObject({ ok: false, reason: "private-address" });
});

test("asks the site check before every site, redirect and move", async () => {
  await start();
  const message = "Not on the test's list.";
  expect(await call("open", "http://forbidden.test/")).toEqual({ ok: false, reason: "site-not-allowed", message });
  PAGES["site.test/"] = redirect("http://forbidden.test/");
  expect(await call("open", "http://site.test/")).toEqual({ ok: false, reason: "site-not-allowed", message });
  PAGES["site.test/"] = html("<script>setTimeout(() => { location = 'http://forbidden.test/' }, 200)</script>");
  await call("open", "http://site.test/");
  await expect.poll(async () => (await events()).at(-1)).toMatchObject({ kind: "ended", reason: "site-not-allowed" });
  expect(requests.filter((r) => r.startsWith("forbidden"))).toEqual([]);
});

test("opens only the owner's sites, also by a redirect or when a page moves itself", async () => {
  await start();
  await onlySites(["site.test"]);
  const refused = { ok: false, reason: "site-not-listed" };
  expect(await call("open", "http://other.test/")).toMatchObject(refused);
  expect(await call("open", "http://sub.site.test/")).toMatchObject(refused);
  PAGES["site.test/"] = redirect("http://other.test/");
  expect(await call("open", "http://site.test/")).toMatchObject(refused);
  PAGES["site.test/"] = html("<script>setTimeout(() => { location = 'http://other.test/' }, 200)</script>");
  expect(await call("open", "http://site.test/")).toMatchObject({ ok: true });
  await expect.poll(async () => (await events()).at(-1)).toMatchObject({ kind: "ended", reason: "site-not-listed" });
  expect(requests.filter((r) => /^(?:other|sub)/.test(r))).toEqual([]);
  await onlySites(null);
  expect(await call("open", "http://other.test/")).toMatchObject({ ok: true });
});

test("reads a site's rules file before its pages, and goes by the name it reads them for", async () => {
  let named = "";
  PAGES["site.test/robots.txt"] = (_req, res) => void res.writeHead(200, { "Content-Type": "text/plain" }).end(`# ${MARKER}\nUser-agent: *\nDisallow: /private\n`);
  PAGES["other.test/robots.txt"] = (_req, res) => void res.writeHead(503).end(MARKER);
  PAGES["site.test/"] = (req, res) => {
    named = req.headers["user-agent"] ?? "";
    html("<script>setTimeout(() => { location = '/private/2' }, 1000)</script>")(req, res);
  };
  await start({ allow: undefined });
  const refused = await call("open", "http://site.test/private/1");
  expect(refused).toMatchObject({ ok: false, reason: "site-not-allowed", site: { verdict: "forbidden", by: "robots.txt", source: "http://site.test/robots.txt" } });
  expect(await call("open", "http://other.test/")).toMatchObject({ ok: false, reason: "site-not-allowed", site: { verdict: "not-known" } });
  expect(await call("open", "http://site.test/")).toMatchObject({ ok: true });
  expect(named).toContain(ROBOTS_NAME);
  await expect.poll(async () => (await events()).at(-1)).toMatchObject({ kind: "ended", reason: "site-not-allowed" });
  expect((await events()).filter((e) => e.kind === "refused").at(-1)?.site).toMatchObject({ verdict: "forbidden", by: "robots.txt" });
  // One read of each rules file, and no page the rules forbid.
  expect(requests.filter((r) => !r.endsWith("favicon.ico"))).toEqual(["site.test/robots.txt", "other.test/robots.txt", "site.test/"]);
  expect(JSON.stringify([refused, await events()]) + output).not.toContain(MARKER);
  delete PAGES["site.test/robots.txt"];
  delete PAGES["other.test/robots.txt"];
});

test("gives a page no permission, window, download, dialog, outside app, background code, Studio bridge or Node", async () => {
  PAGES["site.test/"] = html(`<iframe src="mailto:someone@example.test"></iframe><p>here</p>`);
  PAGES["site.test/file"] = (_req, res) => res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment; filename=x.bin" }).end("x");
  PAGES["site.test/packed"] = (_req, res) => res.writeHead(200, { "Content-Type": "application/signed-exchange;v=b3", "X-Content-Type-Options": "nosniff" }).end("x");
  PAGES["site.test/paper"] = (_req, res) => res.writeHead(200, { "Content-Type": "application/pdf" }).end("%PDF-1.4");
  await start();
  await call("open", "http://site.test/");
  expect(await inPage("[typeof window.api, typeof require, typeof process, typeof module, typeof electron]")).toEqual(Array(5).fill("undefined"));
  expect(await inPage(`(async () => {
    const no = (p) => Promise.race([Promise.resolve().then(p).then(() => "given", () => "refused"), new Promise((r) => setTimeout(r, 1500, "nothing"))]);
    return [await no(() => new Promise((y, n) => navigator.geolocation.getCurrentPosition(y, n))), await no(() => Notification.requestPermission().then((v) => { if (v !== "granted") throw v })), await no(() => document.documentElement.requestFullscreen())];
  })()`)).not.toContain("given");
  // `print` with no dialog allowed doesn't even begin.
  expect(await inPage("(() => { let began = 0; addEventListener('beforeprint', () => began++); print(); alert('x'); return [began, confirm('x')] })()")).toEqual([0, false]);
  expect(await inPage("window.open('http://site.test/popup') === null")).toBe(true);
  await inPage("location = 'mailto:someone@example.test'; 1");
  await inPage("(() => { const a = document.createElement('a'); a.href = '/file'; a.download = 'x.bin'; document.body.append(a); a.click(); return 1 })()");
  await expect.poll(refusals).toEqual(expect.arrayContaining(["permission", "new-window", "outside-app", "download"]));
  expect(await inPage("navigator.serviceWorker.register('/worker.js').then(() => 'given', () => 'refused')")).toBe("refused");
  expect(await refusals()).toContain("background-worker");
  // Opened by address, a file is a download too; the page before it stays.
  expect(await call("open", "http://site.test/file")).toMatchObject({ ok: false, reason: "download" });
  expect(await call("read")).toMatchObject({ ok: true, value: { address: "http://site.test/", text: "here" } });
  expect(readdirSync(profile, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith("x.bin"))).toEqual([]);
  expect(await call("open", "http://site.test/paper")).toMatchObject({ ok: false, reason: "not-a-page" });
  expect(await call("open", "http://site.test/packed")).toMatchObject({ ok: false, reason: "not-a-page" });
  expect(requests).not.toContain("site.test/popup");
});

/** Where the frames below try to send the whole page: an address the site check allows. */
const AWAY = "http://other.test/moved";
const WAYS = ["script", "click", "link"] as const;
/** A frame's document. It tells the page around it that it has tried, and whether a real click was behind it. */
const frameBody = (way: string): string => {
  const tell = "top.postMessage({ tried: true, clicked: navigator.userActivation.isActive }, '*');";
  const cover = "style='position:absolute;inset:0'";
  if (way === "link") return `<a target="_top" href="${AWAY}" onclick="${tell}" ${cover}>go</a>`;
  return `<script>const go = () => { ${tell} top.location = "${AWAY}"; };</script>${way === "click" ? `<button onclick="go()" ${cover}>go</button>` : "<script>go()</script>"}`;
};
const quoted = (text: string): string => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
const inScript = (text: string): string => JSON.stringify(text).replaceAll("<", "\\u003c");
const FRAMES: Record<string, (way: string) => string> = {
  "same site": (way) => `<iframe src="/frame-${way}"></iframe>`,
  "other site": (way) => `<iframe src="http://other.test/frame-${way}"></iframe>`,
  "allows itself": (way) => `<iframe sandbox="allow-scripts allow-same-origin allow-top-navigation allow-top-navigation-by-user-activation" src="http://other.test/frame-${way}"></iframe>`,
  "made later, same site": (way) => `<script>onload = () => setTimeout(() => { const f = document.createElement("iframe"); f.src = "/frame-${way}"; document.body.append(f); }, 100)</script>`,
  "made later, other site": (way) => `<script>onload = () => setTimeout(() => { const f = document.createElement("iframe"); f.src = "http://other.test/frame-${way}"; document.body.append(f); }, 100)</script>`,
  srcdoc: (way) => `<iframe srcdoc="${quoted(frameBody(way))}"></iframe>`,
  "about:blank": (way) => `<body><script>const f = document.createElement("iframe"); document.body.append(f); f.contentDocument.write(${inScript(frameBody(way))}); f.contentDocument.close()</script>`,
};

/** Every kind of frame tries every way to move the page. Answers the ones that did. */
async function framesThatMovePage(): Promise<string[]> {
  const moved: string[] = [];
  PAGES["other.test/moved"] = html("moved");
  for (const way of WAYS) for (const site of ["site.test", "other.test"]) PAGES[`${site}/frame-${way}`] = html(frameBody(way));
  for (const [kind, frame] of Object.entries(FRAMES)) {
    for (const way of WAYS) {
      const name = `${kind}, ${way}`;
      PAGES["site.test/"] = html(`<style>iframe { position: fixed; left: 0; top: 0; width: 300px; height: 200px; border: 0 }</style><script>addEventListener("message", (e) => { window.word = e.data })</script>${frame(way)}`);
      requests = [];
      // The answer is not looked at: with the lock off, the page can be gone before it has finished opening.
      await call("open", "http://site.test/");
      const look = (click: boolean): Promise<{ address: string; word?: { clicked: boolean } }> =>
        (app as ElectronApplication).evaluate(async ({ webContents }, press) => {
          const contents = webContents.getAllWebContents().find((c) => /^http:..(site|other)\.test/.test(c.getURL()));
          if (contents === undefined) throw new Error("no page");
          // No `userGesture` here: it would count as a click.
          const word = (await contents.executeJavaScript("window.word").catch(() => undefined)) as { clicked: boolean } | undefined;
          if (press && word === undefined) {
            // `sendInputEvent` never reaches another site's frame; this takes a click's own road to whatever is under it.
            if (!contents.debugger.isAttached()) contents.debugger.attach();
            // Wright's page takes no clicks at all; here one must land.
            await contents.debugger.sendCommand("Input.setIgnoreInputEvents", { ignore: false });
            for (const type of ["mousePressed", "mouseReleased"]) await contents.debugger.sendCommand("Input.dispatchMouseEvent", { type, x: 150, y: 100, button: "left", clickCount: 1 }).catch(() => undefined);
          }
          return { address: contents.getURL(), word };
        }, click);
      const gone = (): boolean => requests.includes("other.test/moved");
      await expect.poll(async () => gone() || (await look(way !== "script")).word !== undefined, { message: `${name}: tried`, intervals: [50] }).toBe(true);
      await new Promise((done) => setTimeout(done, 300));
      const { address, word } = await look(false);
      if (gone()) moved.push(name);
      else {
        expect(address, name).toBe("http://site.test/");
        expect(word?.clicked, `${name}: a real click`).toBe(way !== "script");
      }
    }
  }
  return moved;
}

test("what a frame may not hold, no other way of putting a page into a page may hold either", async () => {
  PAGES["site.test/packed"] = (_req, res) => res.writeHead(200, { "Content-Type": "application/signed-exchange;v=b3", "X-Content-Type-Options": "nosniff" }).end("x");
  PAGES["site.test/paper"] = (_req, res) => res.writeHead(200, { "Content-Type": "application/pdf" }).end("%PDF-1.4");
  PAGES["site.test/"] = html("here");
  await start();
  const put = { iframe: "src", object: "data", embed: "src" };
  const said: Record<string, unknown> = {};
  for (const [tag, by] of Object.entries(put)) {
    for (const what of ["packed", "paper"]) {
      await call("open", "http://site.test/");
      const before = (await refusals()).length;
      await inPage(`{ const e = document.createElement("${tag}"); e.${by} = "/${what}"; document.body.append(e); } 1`);
      await expect.poll(() => requests.at(-1)).toBe(`site.test/${what}`);
      await new Promise((done) => setTimeout(done, 700));
      said[`${tag} ${what}`] = (await refusals()).slice(before);
    }
  }
  expect(said).toEqual(Object.fromEntries(Object.keys(said).map((key) => [key, ["not-a-page"]])));
  expect(Object.keys(said)).toHaveLength(6);
});

test("a page is never fetched ahead of its opening", async () => {
  const purposes: (string | undefined)[] = [];
  PAGES["site.test/next"] = (req, res) => {
    purposes.push(req.headers["sec-purpose"] as string | undefined);
    html("Second page")(req, res);
  };
  PAGES["site.test/third"] = PAGES["site.test/next"];
  PAGES["site.test/"] = html("here");
  await start();
  await call("open", "http://site.test/");
  // Chromium fetches ahead only for a page in sight.
  expect(await show()).toBe(true);
  // Nor does the attempt count as leaving the page: what it was refused already isn't told a second time.
  const knock = (): Promise<unknown> => inPage(`fetch("http://127.0.0.1:9/", { mode: "no-cors" }).catch(() => 1)`);
  await knock();
  await expect.poll(refusals).toEqual(["private-address"]);
  expect(await fetchAhead(app as ElectronApplication, "/next", { blocked: true })).toBe("PrefetchFailedNetError");
  await knock();
  expect(await refusals()).toEqual(["private-address"]);
  expect(purposes).toEqual([]);
  await inPage("setTimeout(() => { location = '/next' }, 0); 1");
  await expect.poll(async () => (await events()).at(-1)).toMatchObject({ kind: "moved", address: "http://site.test/next" });
  expect(purposes).toEqual([undefined]);
  // The attempt is a real one: without Studio's block the page is fetched.
  expect(await fetchAhead(app as ElectronApplication, "/third", { blocked: false })).toBe("PrefetchSuccessfulButNotUsed");
  expect(purposes).toEqual([undefined, "prefetch"]);
});

test("no frame inside a page can move the page, by script, by a real click or by a link", async () => {
  test.setTimeout(120_000);
  await start();
  expect(await framesThatMovePage()).toEqual([]);
  expect((await events()).filter((e) => e.kind === "moved")).toEqual([]);
  await app?.close();
  // The same with only the sandbox policy taken off the page: the attempts are real ones, and it is what stops them.
  await start();
  await (app as ElectronApplication).evaluate(({ session }, partition) => {
    const { webRequest } = session.fromPartition(partition, { cache: false });
    const listen = webRequest.onHeadersReceived.bind(webRequest) as (listener: unknown) => void;
    type Reply = { responseHeaders?: Record<string, string[]> };
    webRequest.onHeadersReceived = ((listener: (details: unknown, answer: (reply: Reply) => void) => void) =>
      listen((details: unknown, answer: (reply: Reply) => void) =>
        listener(details, (reply) => {
          delete reply.responseHeaders?.["content-security-policy"];
          answer(reply);
        }),
      )) as typeof webRequest.onHeadersReceived;
  }, "persist:studio-browser");
  // Chromium itself stops only another site's frame that acts with no click.
  const stopped = ["other site, script", "made later, other site, script"];
  const all = Object.keys(FRAMES).flatMap((kind) => WAYS.map((way) => `${kind}, ${way}`));
  expect(await framesThatMovePage()).toEqual(all.filter((name) => !stopped.includes(name)));
});

test("sends no name, password or certificate, and no direct traffic around the proxy", async () => {
  const udp = createSocket("udp4");
  let packets = 0;
  udp.on("message", () => (packets += 1));
  await new Promise<void>((done) => udp.bind(0, "127.0.0.1", done));
  PAGES["site.test/"] = html("here");
  PAGES["site.test/locked"] = (_req, res) => res.writeHead(401, { "WWW-Authenticate": "Basic realm=x", "Content-Type": "text/html" }).end("locked");
  await start();
  await call("open", "http://site.test/");
  await inPage(`(async () => { const c = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${udp.address().port}" }] }); c.createDataChannel("x"); await c.setLocalDescription(); 
    new WebTransport("https://127.0.0.1:${udp.address().port}/").ready.catch(() => 0); await new Promise((r) => setTimeout(r, 1500)); return 1 })()`);
  udp.close();
  expect(packets).toBe(0);
  expect(await call("open", "http://site.test/locked")).toMatchObject({ ok: true, value: { status: 401 } });
  // A real question for a certificate needs one in the Mac's keychain, so Electron's event is stood in for here.
  const sent = await (app as ElectronApplication).evaluate(({ webContents }) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL().startsWith("http"));
    const seen: unknown[] = [];
    const event = { preventDefault: () => void seen.push("prevented") };
    contents?.emit("select-client-certificate", event, "https://x.test", [{ subjectName: "owner" }], (certificate: unknown) => void seen.push(certificate));
    contents?.emit("select-bluetooth-device", event, [{ deviceId: "1" }], (id: unknown) => void seen.push(id));
    return seen;
  });
  expect(sent).toEqual(["prevented", null, "prevented", ""]);
  expect(await refusals()).toEqual(expect.arrayContaining(["site-password", "client-certificate"]));
});

test("an https page goes through sealed, and a site that can't prove itself is not opened", async () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-browser-tls-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=tls.test", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
  const tls = createTlsServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) }, (_req, res) => res.end("x"));
  rmSync(dir, { recursive: true, force: true });
  await new Promise<void>((done) => tls.listen(0, "127.0.0.1", done));
  await start({ hosts: { "tls.test": (tls.address() as AddressInfo).port } });
  // Only a finished exchange through the proxy can tell the browser that the certificate is bad.
  expect(await call("open", "https://tls.test/")).toMatchObject({ ok: false, reason: "bad-certificate" });
  tls.close();
});

test("closes a page that is too slow, too big or holds too much memory, and says which", async () => {
  PAGES["site.test/slow"] = () => undefined;
  PAGES["site.test/stuck"] = html("<script>for (;;);</script>");
  PAGES["site.test/big"] = (_req, res) => void res.writeHead(200, { "Content-Type": "text/html" }).end("x".repeat(3_000_000));
  PAGES["site.test/late"] = html("text first<img src='/slow'>");
  PAGES["site.test/hungry"] = html("<script>window.kept = []; setInterval(() => { if (kept.length < 60) kept.push(new Uint8Array(10_000_000).fill(1)) }, 20)</script>");
  await start({ limits: { loadMs: 3_000, settleMs: 300, pageBytes: 2_000_000, memoryBytes: 400_000_000 } });
  for (const [path, reason] of [["slow", "too-slow"], ["stuck", "too-slow"], ["big", "too-big"]] as const) {
    expect(await call("open", `http://site.test/${path}`), path).toMatchObject({ ok: false, reason });
    expect(await call("state")).toEqual({ open: false, shown: false });
  }
  expect(await call("open", "http://site.test/late")).toMatchObject({ ok: true });
  expect(await call("read")).toMatchObject({ ok: true, value: { text: "text first" } });
  expect(await call("open", "http://site.test/hungry")).toMatchObject({ ok: true });
  await expect.poll(async () => (await events()).at(-1), { timeout: 15_000 }).toMatchObject({ kind: "ended", reason: "too-much-memory" });
});

/** Holds back Electron's word that the page has moved, as a busy Mac does, so everything else gets there first. */
const reportMovesLate = (ms: number): Promise<void> =>
  (app as ElectronApplication).evaluate(({ webContents }, delay) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL().startsWith("http"));
    if (contents === undefined) throw new Error("no page");
    const emit = contents.emit.bind(contents) as (...args: unknown[]) => boolean;
    contents.emit = ((...args: unknown[]) => (args[0] === "did-navigate" ? (setTimeout(() => emit(...args), delay), true) : emit(...args))) as typeof contents.emit;
  }, ms);

test("counts all of a page's data, also what comes before the move is reported, and none of the page before it", async () => {
  const send = (bytes: number) => (_req: IncomingMessage, res: ServerResponse) => void res.writeHead(200, { "Content-Type": "text/html" }).end(`<title>x</title>${"x".repeat(bytes)}`);
  PAGES["site.test/"] = html("small");
  PAGES["site.test/big"] = send(3_000_000);
  PAGES["site.test/most"] = send(1_500_000);
  PAGES["other.test/most"] = send(1_500_000);
  PAGES["site.test/to-big"] = redirect("http://other.test/big");
  PAGES["other.test/big"] = send(3_000_000);
  // Half before the move is reported and half after it: neither half is over the limit.
  PAGES["site.test/halves"] = (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" }).write("x".repeat(1_500_000));
    setTimeout(() => res.end("x".repeat(1_500_000)), 900);
  };
  PAGES["site.test/none"] = (_req, res) => void setTimeout(() => res.writeHead(204).end(), 500);
  const limits = { pageBytes: 2_000_000, settleMs: 300 };
  await start({ limits });
  for (const path of ["halves", "big", "to-big"]) {
    await call("open", "http://site.test/");
    await reportMovesLate(400);
    expect(await call("open", `http://site.test/${path}`), path).toMatchObject({ ok: false, reason: "too-big" });
  }
  // What came early still counts once the page is open.
  await call("open", "http://site.test/");
  await reportMovesLate(400);
  expect(await call("open", "http://site.test/most")).toMatchObject({ ok: true, value: { address: "http://site.test/most" } });
  await inPage("void fetch('/most').then((r) => r.text()).catch(() => 0); 1");
  await expect.poll(async () => (await events()).at(-1)).toMatchObject({ kind: "ended", reason: "too-big" });
  // Three pages of three quarters of the limit each, one opened and one the page's own move: none pays for another.
  for (const address of ["http://site.test/most", "http://other.test/most", "http://site.test/most"]) expect(await call("open", address)).toMatchObject({ ok: true });
  await inPage("setTimeout(() => { location = 'http://other.test/most' }, 0); 1");
  await expect.poll(async () => (await events()).at(-1)).toMatchObject({ kind: "moved", address: "http://other.test/most" });
  // Moves that lead nowhere don't start the count again: it takes all three parts to pass the limit. While a move waits for
  // its answer the page can load nothing, so each part is asked for until it comes, however slow the machine is.
  PAGES["site.test/part"] = send(700_000);
  expect(await call("open", "http://site.test/")).toMatchObject({ ok: true });
  const part = "(async () => { while ((await fetch('/part').then((r) => r.text()).catch(() => '')) === '') await new Promise((r) => setTimeout(r, 20)); return 1; })()";
  for (const turn of [1, 2, 3]) {
    const before = requests.filter((r) => r === "site.test/none").length;
    await inPage("setTimeout(() => { location = '/none' }, 0); 1");
    await expect.poll(() => requests.filter((r) => r === "site.test/none").length).toBe(before + 1);
    await inPage(turn < 3 ? part : `void ${part}; 1`);
  }
  await expect.poll(async () => (await events()).at(-1)).toMatchObject({ kind: "ended", reason: "too-big" });
  // What came during a move that is given up counts at once, not only when the page loads something more.
  PAGES["site.test/begun"] = (_req, res) => void res.writeHead(200).write("x");
  await call("open", "http://site.test/most");
  await inPage(`void (async () => { location = '/begun'; await new Promise((r) => setTimeout(r, 100)); await ${part}; await ${part}; stop(); })(); 1`);
  await expect.poll(async () => (await events()).at(-1)).toMatchObject({ kind: "ended", reason: "too-big" });
  // A move that is given up doesn't leave the page unable to load anything.
  PAGES["site.test/never"] = () => undefined;
  await call("open", "http://site.test/");
  await inPage("location = 'http://site.test/never'; setTimeout(() => stop(), 500); 1");
  await expect.poll(() => requests.includes("site.test/never")).toBe(true);
  await expect.poll(() => inPage("fetch('/').then((r) => r.status, () => 0)")).toBe(200);
});

test("a page that is left while it still loads doesn't fail the one after it, and a page that does fail still counts", async () => {
  /** A page that never comes to its end, with or without its length told: Chromium reports the two differently when cut. */
  const unending = (headers: Record<string, string>, script = "") => (_req: IncomingMessage, res: ServerResponse) =>
    void res.writeHead(200, { "Content-Type": "text/html", ...headers }).write(`<title>x</title>${script}${"x".repeat(50_000)}`);
  const leave = "<script>setTimeout(() => { location = 'http://site.test/late' }, 100)</script>";
  const told = { "Content-Length": "4000000" };
  PAGES["site.test/"] = html("small");
  PAGES["site.test/late"] = (req, res) => void setTimeout(() => html("late")(req, res), 300);
  PAGES["site.test/file"] = (_req, res) => void setTimeout(() => res.writeHead(200, { "Content-Type": "application/zip" }).end("zip"), 300);
  PAGES["site.test/dead"] = (_req, res) => void setTimeout(() => res.destroy(), 300);
  PAGES["other.test/told"] = unending(told);
  PAGES["other.test/untold"] = unending({});
  PAGES["other.test/told-leaves"] = unending(told, leave);
  PAGES["other.test/untold-leaves"] = unending({}, leave);
  PAGES["site.test/breaks"] = (_req, res) => void (unending(told)(_req, res), setTimeout(() => res.destroy(), 300));
  await start({ limits: { settleMs: 5_000 } });
  const last = async (): Promise<BrowserEvent | undefined> => (await events()).at(-1);
  /** Leaves the browser on a page that is still loading. */
  const goTo = async (path: string): Promise<void> => {
    expect(await call("open", "http://site.test/")).toMatchObject({ ok: true });
    await inPage(`setTimeout(() => { location = 'http://other.test/${path}' }, 0); 1`);
    await expect.poll(last).toMatchObject({ kind: "moved", address: `http://other.test/${path}` });
  };
  for (const path of ["told", "untold"]) {
    await goTo(path);
    expect(await call("open", "http://site.test/late"), path).toMatchObject({ ok: true, value: { address: "http://site.test/late" } });
    await goTo(`${path}-leaves`);
    await expect.poll(last, path).toMatchObject({ kind: "moved", address: "http://site.test/late" });
    // The next page's own fate is still told, for what it is.
    await goTo(path);
    expect(await call("open", "http://site.test/file"), path).toMatchObject({ ok: false, reason: "download" });
    await goTo(path);
    expect(await call("open", "http://site.test/dead"), path).toMatchObject({ ok: false, reason: "could-not-load" });
    expect(await call("state")).toMatchObject({ open: false });
  }
  // The page's own move to a site that doesn't answer, and a page that breaks off halfway by itself.
  expect(await call("open", "http://site.test/")).toMatchObject({ ok: true });
  await inPage("setTimeout(() => { location = '/dead' }, 0); 1");
  await expect.poll(last).toMatchObject({ kind: "ended", reason: "could-not-load" });
  expect(await call("open", "http://site.test/")).toMatchObject({ ok: true });
  await inPage("setTimeout(() => { location = '/breaks' }, 0); 1");
  await expect.poll(last).toMatchObject({ kind: "ended", reason: "could-not-load" });
});

test("a page still sending when the next one opens adds nothing to it, and is not taken for it", async () => {
  // About 2 MB a second for as long as anyone listens: three seconds to the limit. Cut off, the page asks again.
  PAGES["site.test/stream"] = (_req, res) => {
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Access-Control-Allow-Origin": "*" });
    const timer = setInterval(() => res.write("x".repeat(40_000)), 20);
    res.on("close", () => clearInterval(timer));
  };
  PAGES["site.test/"] = html("<script>(async () => { for (;;) { await fetch('/stream').then((r) => r.text()).catch(() => 0); await new Promise((r) => setTimeout(r, 50)); } })()</script>first");
  let release = (): void => undefined;
  PAGES["other.test/"] = (_req, res) => void (release = () => res.writeHead(200, { "Content-Type": "text/html" }).end("<title>x</title>second"));
  await start({ limits: { pageBytes: 6_000_000, settleMs: 100 } });
  await call("open", "http://site.test/");
  const next = call("open", "http://other.test/");
  // Long enough for the first page to pass the limit, were it still sending.
  await expect.poll(() => requests.includes("other.test/")).toBe(true);
  await new Promise((done) => setTimeout(done, 3_500));
  release();
  expect(await next).toMatchObject({ ok: true, value: { address: "http://other.test/" } });
  expect(await call("read")).toMatchObject({ ok: true, value: { address: "http://other.test/", text: "second" } });
});

test("a page that changes while it is read is not mixed up with the next one", async () => {
  PAGES["site.test/"] = html("<a href='/old'>Old</a>");
  PAGES["site.test/next"] = html("<a href='/new'>New</a>");
  await start();
  await call("open", "http://site.test/");
  // The answer is held back until the page has moved.
  await (app as ElectronApplication).evaluate(({ webContents }) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL().startsWith("http"));
    if (contents === undefined) throw new Error("no page");
    const run = contents.executeJavaScriptInIsolatedWorld.bind(contents);
    contents.executeJavaScriptInIsolatedWorld = async (...args) => {
      const answer = (await run(...args)) as unknown;
      await new Promise<void>((done) => {
        contents.once("did-navigate", () => setTimeout(done, 50));
        void contents.executeJavaScript("location = '/next'; 1");
      });
      contents.executeJavaScriptInIsolatedWorld = run;
      return answer;
    };
  });
  expect(await call("read")).toMatchObject({ ok: false, reason: "page-changed" });
  expect(await call("follow", "link-1")).toMatchObject({ ok: false, reason: "link-gone" });
  expect(await call("read")).toMatchObject({ ok: true, value: { address: "http://site.test/next", links: [{ text: "New" }] } });
});

test("keeps what sites store in its own profile, apart from Studio's, writes no page anywhere, and can be cleared", async () => {
  PAGES["site.test/"] = html(`<h1>${MARKER}</h1><script>console.log("${MARKER}"); document.title = "${MARKER}"</script>`, { "Set-Cookie": "kept=yes; Max-Age=86400", "Cache-Control": "max-age=3600" });
  await start();
  await call("open", "http://site.test/");
  expect(JSON.stringify(await call("read"))).toContain(MARKER);
  await call("open", `http://127.0.0.1/${MARKER}`);
  await inPage("localStorage.setItem('kept', 'yes')");
  expect(await (app as ElectronApplication).evaluate(({ session }) => session.defaultSession.cookies.get({}))).toEqual([]);
  expect(JSON.stringify(await events())).not.toContain(MARKER);
  await app?.close();
  expect(output).not.toContain(MARKER);
  // Neither inside the browser's profile (it has no disk cache) nor beside it.
  const files = readdirSync(profile, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  expect(files.some((entry) => entry.parentPath.includes(join("Partitions", "studio-browser")))).toBe(true);
  expect(files.filter((entry) => readFileSync(join(entry.parentPath, entry.name)).includes(MARKER)).map((entry) => entry.name)).toEqual([]);

  await start();
  await call("open", "http://site.test/");
  expect(await inPage("[document.cookie, localStorage.kept]")).toEqual(["kept=yes", "yes"]);
  await call("clearProfile");
  PAGES["site.test/"] = html("now without a cookie");
  await call("open", "http://site.test/");
  expect(await inPage("[document.cookie, localStorage.kept ?? null]")).toEqual(["", null]);
});

test("uses a site's own search box by its address: nothing typed, no page code run, and only a form that asks for a page", async () => {
  const caught = "<script>addEventListener('submit', () => { document.title = 'code ran'; }); addEventListener('input', () => { document.title = 'typed'; });</script>";
  const boxes: Record<string, string> = {
    good: `<form action="/found?old=1"><input type="hidden" name="lang" value="en"><input type="checkbox" name="off" value="1"><input name="q"><button name="b" value="1">Go</button></form>${caught}`,
    marked: `<form role="search" action="/found"><input name="odd" aria-label="Search"></form>`,
    post: `<form method="post" action="/found"><input type="search" name="q"></form>`,
    login: `<form action="/found"><input name="q"><input type="password" name="p"></form>`,
    elsewhere: `<form action="http://other.test/found"><input type="search" name="q"></form>`,
    plain: `<form action="/found"><input name="email"></form>`,
    script: `<input type="search" name="q">`,
    hidden: `<form action="/found"><input type="search" name="q" style="display:none"></form>`,
  };
  let asked: string[] = [];
  for (const [name, body] of Object.entries(boxes)) PAGES[`site.test/box-${name}`] = html(body);
  PAGES["site.test/found"] = (req, res) => {
    asked.push(`${req.method ?? ""} ${req.url ?? ""}`);
    html("results")(req, res);
  };
  await start();
  await call("open", "http://site.test/box-good");
  expect(await call("search", 'ice & "snow"')).toMatchObject({ ok: true, value: { status: 200 } });
  expect(asked).toEqual(["GET /found?lang=en&q=ice+%26+%22snow%22"]);
  expect((await events()).filter((e) => e.kind === "opened").at(-1)?.address).toBe("http://site.test/found");
  await call("open", "http://site.test/box-marked");
  expect(await call("search", "x")).toMatchObject({ ok: true });
  asked = [];
  for (const name of ["post", "login", "elsewhere", "plain", "script", "hidden"]) {
    await call("open", `http://site.test/box-${name}`);
    expect(await call("search", "x"), name).toMatchObject({ ok: false, reason: "no-search-box" });
  }
  expect(asked).toEqual([]);
});

test("does what the kernel asks while a browser task is on, and ends at once when it is over", async () => {
  PAGES["site.test/slow"] = () => undefined;
  let on = true;
  const todo: object[] = [{ do: "open", address: "http://site.test/" }, { do: "read" }, { do: "open", address: "http://forbidden.test/" }, { do: "open", address: "http://site.test/slow" }];
  const answers: { ok: boolean; reason?: string; value?: { text?: string } }[] = [];
  PAGES["site.test/"] = html(`<p>${MARKER}</p>`);
  let id = 0;
  let waiting = false;
  kernel = await startFixtureKernel({
    browserTask: () => on,
    routes: {
      "GET /browser/asks": async () => {
        const next = waiting ? undefined : todo.shift();
        if (next === undefined) await new Promise((done) => setTimeout(done, 50));
        else waiting = true;
        return { status: 200, body: { on, ...(next === undefined ? {} : { ask: { id: (id += 1), action: next, sites: null } }) } };
      },
      "POST /browser/asks/:id": ({ body }) => {
        answers.push((body as { result: (typeof answers)[number] }).result);
        waiting = false;
        return { status: 200, body: { ok: true } };
      },
    },
  });
  await start();
  await expect.poll(() => requests.includes("site.test/slow")).toBe(true);
  expect(answers.map((a) => a.reason ?? a.ok)).toEqual([true, true, "site-not-allowed"]);
  expect(answers[1]?.value?.text).toContain(MARKER);
  on = false;
  const from = Date.now();
  await expect.poll(async () => (await call("state")).open).toBe(false);
  expect(Date.now() - from).toBeLessThan(2_000);
  expect(output).not.toContain(MARKER);
});

/** In a turn of its own, as the app ends it: the test's own call can land in the middle of anything the main process does. */
const stop = (): Promise<void> =>
  (app as ElectronApplication).evaluate((_electron, handle) => new Promise<void>((done) => setImmediate(() => {
    (globalThis as unknown as Record<string, StudioBrowser>)[handle]?.stop();
    done();
  })), BROWSER_TEST_HANDLE);
/** The port the page goes through. Keeps its profile as `its`, for when the page is gone. */
const through = (): Promise<number> =>
  (app as ElectronApplication).evaluate(async ({ webContents }) => {
    const its = webContents.getAllWebContents().find((c) => c.getURL().startsWith("http://site.test/"))?.session;
    (globalThis as unknown as Record<string, unknown>).its = its;
    return Number(/127\.0\.0\.1:(\d+)$/.exec((await its?.resolveProxy("http://site.test/")) ?? "")?.[1] ?? 0);
  });

for (const step of ["setProxy", "closeAllConnections"] as const) {
  test(`a profile that never answers once its page is ended keeps the port, and the next page opens: ${step}`, async () => {
    PAGES["site.test/"] = html("Next");
    await start();
    expect(await call("open", "http://site.test/")).toMatchObject({ ok: true });
    const at = await through();
    expect(at).toBeGreaterThan(0);
    await (app as ElectronApplication).evaluate((_electron, what) => {
      (globalThis as unknown as { its: Electron.Session }).its[what] = () => new Promise(() => undefined);
    }, step);
    await stop();
    expect(await call("open", "http://site.test/")).toMatchObject({ ok: true });
    const taken = await new Promise<string>((done) => {
      const other = createTcpServer().once("error", (error: NodeJS.ErrnoException) => done(String(error.code)));
      other.listen(at, "127.0.0.1", () => other.close(() => done("free")));
    });
    const before = requests.length;
    const said = await new Promise<string>((done) => {
      let text = "";
      const socket = connect(at, "127.0.0.1", () => socket.write("GET http://site.test/ HTTP/1.1\r\nHost: site.test\r\n\r\n"));
      socket.on("data", (data) => void (text += String(data))).on("error", () => undefined).on("close", () => done(text));
    });
    expect([taken, said, requests.length]).toEqual(["EADDRINUSE", "", before]);
  });
}

for (const when of ["done", "loading"] as const) {
  test(`once its page is ended, nothing of it is asked for any more, neither at its site nor at the port it went through: ${when}`, async () => {
    const got = (): number => requests.filter((one) => one === "site.test/again").length;
    PAGES["site.test/again"] = (_req, res) => void res.end();
    // Never answered, so the page goes on loading.
    PAGES["site.test/slow"] = () => undefined;
    PAGES["site.test/busy"] = html(`<script>setInterval(() => { for (let i = 0; i < 6; i += 1) fetch("/again", { keepalive: true }).catch(() => undefined); }, 10)</script>${when === "loading" ? '<img src="/slow">' : ""}`);
    PAGES["site.test/"] = html("Next");
    await start();
    const opened = call("open", "http://site.test/busy");
    if (when === "done") {
      expect(await opened).toMatchObject({ ok: true });
      await expect.poll(got).toBeGreaterThan(2);
    }
    let at = 0;
    await expect.poll(async () => (at = await through())).toBeGreaterThan(0);
    let came = 0;
    const other = createTcpServer((socket) => {
      came += 1;
      socket.on("error", () => undefined).destroy();
    });
    await stop();
    await opened;
    // Another program takes the port as soon as it is free.
    await expect(async () => {
      await new Promise<void>((done, no) => other.once("error", no).listen(at, "127.0.0.1", done));
    }).toPass({ intervals: [5], timeout: 10_000 });
    const before = requests.length;
    await new Promise((done) => setTimeout(done, 5_000));
    await new Promise((done) => other.close(done));
    expect(came).toBe(0);
    expect(requests.length).toBe(before);
    expect(await (app as ElectronApplication).evaluate(() => ((globalThis as unknown as Record<string, unknown>).its as Electron.Session).resolveProxy("http://site.test/"))).toBe("PROXY 127.0.0.1:0");
    // The next page works as before.
    expect(await call("open", "http://site.test/")).toMatchObject({ ok: true });
  });
}
