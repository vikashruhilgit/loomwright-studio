// Pages that a program on this computer serves (D329), in the built app: the owner types the address and it opens, and nothing else in
// Studio's browser reaches it. Every page and server is this test's own.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { connect, createServer as createNet } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import type { OwnerBrowser } from "../electron/browser/owner-browser";
import { OWN_TABS_TEST_HANDLE } from "../electron/browser/test-seam";
import { browserScene } from "./fixtures/browser-page";
import { startOwnPages } from "./fixtures/own-pages";
import type { OwnPages } from "./fixtures/own-pages";

let app: ElectronApplication;
let kernel: FixtureKernel;
let pages: OwnPages;
let page: Page;
let site: Server;
let port = 0;
/** What the program on this computer was asked, WebSockets as `WS path`. */
let asked: string[] = [];
let dir = "";

/** A page that asks for something all the time, and once more when it goes. */
const LEAVES = `<script>
  addEventListener("pagehide", () => { for (const to of ["/after", "http://one.test/after"]) { fetch(to, { keepalive: true, mode: "no-cors" }); navigator.sendBeacon(to, "x"); } });
  setInterval(() => fetch("/again", { keepalive: true }).catch(() => undefined), 20);</script>`;

const listen = async (server: Server, at = 0): Promise<number> => {
  await new Promise<void>((done) => server.listen(at, "127.0.0.1", done));
  return (server.address() as AddressInfo).port;
};
const program = (): Server =>
  createServer((req, res) => {
    asked.push(String(req.url));
    if (req.url === "/on") return void res.writeHead(302, { Location: "http://one.test/next" }).end();
    // Ways a page leads on, each to a site that is there and to one that isn't.
    const [, way, to] = /^\/(answer|form|header|script|tag)\/(one|none)$/.exec(String(req.url)) ?? [];
    const on = `http://${to}.test/next`;
    if (way === "answer" || (way === "form" && req.method === "POST")) return void res.writeHead(way === "form" ? 307 : 302, { Location: on }).end();
    if (way !== undefined) return void res.writeHead(200, { "Content-Type": "text/html", ...(way === "header" ? { Refresh: `0; url=${on}` } : {}) }).end(`<!doctype html><title>Way ${way}</title>${{ form: `<form method="post"></form><script>document.forms[0].submit()</script>`, script: `<script>location.replace(${JSON.stringify(on)})</script>`, tag: `<meta http-equiv="refresh" content="0; url=${on}">` }[way] ?? ""}`);
    if (req.url === "/leaves") return void res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><title>Leaves</title>${LEAVES}`);
    res.writeHead(200, { "Content-Type": "text/html", "Access-Control-Allow-Origin": "*" }).end(`<!doctype html><title>Program ${req.url}</title><h1>Mine</h1>
      <a id="web" href="http://one.test/next" style="display:block;height:36px">web</a>`);
  }).on("upgrade", (req, socket) => {
    asked.push(`WS ${req.url}`);
    socket.destroy();
  });

test.beforeEach(async () => {
  asked = [];
  dir = mkdtempSync(join(tmpdir(), "studio-own-local-"));
  site = program();
  port = await listen(site);
  pages = await startOwnPages({ "/start": `<a id="here" href="http://localhost:${port}/link" style="display:block;height:36px">here</a><a id="window" target="_blank" href="http://localhost:${port}/window" style="display:block;height:36px">window</a>`, "/next": "<h1>Next</h1>", "/frame": "<h1>Frame</h1>", "/leaves": LEAVES });
  const scene = browserScene("idle");
  kernel = await startFixtureKernel({
    routes: {
      "GET /browser/tasks": () => ({ status: 200, body: scene.tasks }),
      "GET /agents": () => ({ status: 200, body: scene.agents }),
      "GET /agents/:id/edit": ({ params }) => ({ status: 200, body: scene.edit(params.id ?? "") }),
    },
  });
  app = await launchApp({ ...kernel.env, ...pages.env }, join(dir, "profile"));
  page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate(() => void (window.location.hash = "#/browser"));
});
test.afterEach(async () => {
  await app.close().catch(() => undefined);
  await kernel.close();
  await pages.close();
  site.closeAllConnections();
  await new Promise((done) => site.close(done));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const list = () => page.getByRole("list", { name: "Tabs" });
const tab = (name: string) => list().getByRole("button", { name, exact: true });
const field = () => page.getByRole("textbox", { name: "Address or search" });
async function type(words: string): Promise<void> {
  await list().getByRole("button", { name: /^New tab/ }).click();
  // Until the new tab is in front, the field is still the last one's.
  await expect(page.getByTestId("own-new")).toBeVisible();
  await expect(field()).toHaveValue("");
  await field().fill(words);
  await field().press("Enter");
}
const inside = <T>(end: string, code: string): Promise<T> =>
  app.evaluate(({ webContents }, [where, script]) => webContents.getAllWebContents().find((c) => c.getURL().endsWith(where))?.executeJavaScript(script) as never, [end, code] as const);
async function press(end: string, id: string): Promise<void> {
  const [x, y] = await inside<[number, number]>(end, `(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return [Math.round(r.x + 5), Math.round(r.y + 15)]; })()`);
  await app.evaluate(({ webContents }, [where, left, top]) => {
    const found = webContents.getAllWebContents().find((c) => c.getURL().endsWith(where));
    for (const kind of ["mouseDown", "mouseUp"] as const) found?.sendInputEvent({ type: kind, x: left, y: top, button: "left", clickCount: 1 });
  }, [end, x, y] as const);
}
/** What a page gets when it asks for an address: "answered" or "refused". */
const fetches = (end: string, address: string): Promise<string> => inside(end, `fetch(${JSON.stringify(address)}, { mode: "no-cors" }).then(() => "answered", () => "refused")`);
/** Whether a frame of that address asked for anything, and was drawn from it. */
const frames = (end: string, address: string): Promise<string> =>
  inside(end, `new Promise((done) => { const f = document.createElement("iframe"); f.onload = () => { let own = ""; try { own = f.contentDocument?.title ?? ""; } catch {} done(own); }; f.src = ${JSON.stringify(address)}; document.body.append(f); setTimeout(() => done("nothing"), 3000); })`);

test("typed, it opens without a question, and its own parts and its WebSocket work", async () => {
  await type(`localhost:${port}`);
  await expect(tab("Program /")).toBeVisible();
  await expect(page.getByTestId("own-page")).toHaveAttribute("data-there", "");
  expect(await fetches("/", `http://localhost:${port}/data`)).toBe("answered");
  expect(await frames("/", `http://localhost:${port}/part`)).toBe("Program /part");
  await inside("/", `void new WebSocket("ws://localhost:${port}/hmr")`);
  await expect.poll(() => asked.includes("WS /hmr")).toBe(true);
  await page.getByRole("button", { name: "Your page", exact: true }).click();
  await expect(page.getByTestId("eye-popup")).toContainText("This page comes from a program on your");
});

test("it reaches the web, but no other address here, and takes no frame of another site", async () => {
  await type(`localhost:${port}`);
  await expect(tab("Program /")).toBeVisible();
  expect(await fetches("/", "http://one.test/next")).toBe("answered");
  for (const address of [`http://127.0.0.1:${port}/other`, `http://localhost:${kernel.port}/from-a-page`, `http://127.0.0.1:${kernel.port}/from-a-page`]) expect(await fetches("/", address)).toBe("refused");
  await frames("/", "http://one.test/frame");
  expect(pages.asked.filter((one) => one.endsWith("/frame"))).toEqual([]);
  expect(asked).not.toContain("/other");
  expect(kernel.requests.filter((one) => one.path === "/from-a-page")).toEqual([]);
});

test("no other page reaches it, also while it is open", async () => {
  await type(`localhost:${port}`);
  await expect(tab("Program /")).toBeVisible();
  await type("http://one.test/start");
  await expect(tab("Page /start")).toBeVisible();
  const before = [...asked];
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) expect(await fetches("/start", `http://${host}:${port}/taken`)).toBe("refused");
  await frames("/start", `http://localhost:${port}/framed`);
  await inside("/start", `void new WebSocket("ws://localhost:${port}/taken")`);
  await press("/start", "here");
  await expect(page.getByTestId("own-note")).toContainText(`This page tried to open localhost:${port} on your`);
  await page.getByTestId("own-note").getByRole("button", { name: "OK" }).click();
  await press("/start", "window");
  await expect(page.getByTestId("own-note")).toContainText(`This page tried to open localhost:${port}`);
  await expect(tab("Page /start")).toBeVisible();
  expect(asked.filter((one) => one !== "/favicon.ico")).toEqual(before.filter((one) => one !== "/favicon.ico"));
});

test("a link from it to the web opens an ordinary tab, and so does being sent on", async () => {
  await type(`localhost:${port}`);
  await expect(tab("Program /")).toBeVisible();
  await press("/", "web");
  await expect(tab("Page /next")).toBeVisible();
  await expect(tab("Program /")).toBeVisible();
  await tab("Page /next").click();
  // Only a page of this computer has the box here.
  await expect(field()).toHaveValue("http://one.test/next");
  expect(await fetches("/next", `http://localhost:${port}/taken`)).toBe("refused");
  await type(`localhost:${port}/on`);
  await expect(field()).toHaveValue("http://one.test/next");
  await expect(tab("Page /next")).toHaveCount(2);
  expect(asked).not.toContain("/taken");
});

test("Studio's own address is refused, and one where nothing answers says so and can be tried again", async () => {
  await type(`127.0.0.1:${kernel.port}/status`);
  await expect(page.getByTestId("own-trouble")).toContainText("This address belongs to Studio");
  site.closeAllConnections();
  await new Promise((done) => site.close(done));
  await type(`127.0.0.1:${port}`);
  await expect(page.getByTestId("own-trouble")).toContainText("Nothing answers at this address");
  site = program();
  await listen(site, port);
  await page.getByTestId("own-trouble").getByRole("button", { name: "Try again" }).click();
  await expect(tab("Program /")).toBeVisible();
});

/** What the main process saw of every page: its own events in their order, and each address that stood in a tab of this computer. */
async function watch(): Promise<() => Promise<{ readonly failed: string[]; readonly stood: string[]; readonly order: string[] }>> {
  await app.evaluate(({ app: electron }, handle) => {
    const own = (globalThis as unknown as Record<string, OwnerBrowser>)[handle] as OwnerBrowser;
    const seen = { failed: [] as string[], stood: [] as string[], order: [] as string[] };
    (globalThis as unknown as Record<string, unknown>).seen = seen;
    const web = (url: string): boolean => /^https?:/.test(url) && new URL(url).hostname !== "localhost";
    electron.on("web-contents-created", (_event, contents) => {
      const look = (): void => {
        for (const { local, address } of own.state().tabs) if (local === true) seen.stood.push(address);
      };
      const local = (): boolean => contents.session !== own.session("own");
      for (const name of ["will-navigate", "will-redirect", "did-start-navigation"] as const) {
        contents.on(name as "will-navigate", (event) => {
          if (local() && web(event.url)) seen.order.push(`${name} ${event.url}`);
          setImmediate(look);
        });
      }
      for (const name of ["did-fail-provisional-load", "did-fail-load"] as const) {
        contents.on(name as "did-fail-load", (_failed, _code, _text, url, main) => {
          if (local() && main && web(url)) seen.failed.push(`${name} ${url}`);
          setImmediate(look);
        });
      }
      contents.on("did-navigate", () => void setImmediate(look));
    });
  }, OWN_TABS_TEST_HANDLE);
  return () => app.evaluate(() => (globalThis as unknown as Record<string, unknown>).seen as never);
}

test("however a page of it leads on to the web, its own tab never stands at that address", async () => {
  const seen = await watch();
  for (const way of ["answer", "form", "header", "script", "tag"]) {
    for (const to of ["one", "none"]) {
      await type(`localhost:${port}/${way}/${to}`);
      // A page gets a moment to be used first, and Studio may ask before it leads on by itself. Either way its tab stays its own.
      await page.waitForTimeout(1_200);
      const { tabs } = await app.evaluate((_electron, handle) => (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.state() as never, OWN_TABS_TEST_HANDLE) as ReturnType<OwnerBrowser["state"]>;
      for (const { local, address } of tabs) if (address.includes("one.test") || address.includes("none.test")) expect([way, to, local]).toEqual([way, to, undefined]);
    }
  }
  const { failed, stood, order } = await seen();
  // It was led on, and stopped there before anything was asked for or could fail.
  expect(order.length).toBeGreaterThan(0);
  expect(stood.length).toBeGreaterThan(0);
  expect([failed, stood.filter((address) => address !== "" && !address.startsWith(`http://localhost:${port}/`))]).toEqual([[], []]);
});

/** In a turn of its own, as a click in Studio's window comes: the test's own call can land in the middle of anything the main process does. */
const ends = (store: "own" | "kept"): Promise<void> =>
  app.evaluate((_electron, [handle, name]) => new Promise<void>((done) => setImmediate(() => {
    (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.end(name);
    done();
  })), [OWN_TABS_TEST_HANDLE, store] as const);

for (const step of ["setProxy", "closeAllConnections"] as const) {
  test(`a store that never answers once it is ended keeps its port, and the next tab opens: ${step}`, async () => {
    await type("http://one.test/next");
    await expect(tab("Page /next")).toBeVisible();
    const through = await app.evaluate(async (_electron, [handle, what]) => {
      const its = (globalThis as unknown as Record<string, OwnerBrowser>)[handle]?.session("own") as Electron.Session;
      const way = await its.resolveProxy("http://one.test/");
      its[what] = () => new Promise(() => undefined);
      return Number(way.split(":").at(-1));
    }, [OWN_TABS_TEST_HANDLE, step] as const);
    expect(through).toBeGreaterThan(0);
    await ends("own");
    await type("http://one.test/start");
    await expect(tab("Page /start")).toBeVisible({ timeout: 10_000 });
    const taken = await new Promise<string>((done) => {
      const other = createNet().once("error", (error: NodeJS.ErrnoException) => done(String(error.code)));
      other.listen(through, "127.0.0.1", () => other.close(() => done("free")));
    });
    const said = await new Promise<string>((done) => {
      let text = "";
      const socket = connect(through, "127.0.0.1", () => socket.write("GET http://one.test/next HTTP/1.1\r\nHost: one.test\r\n\r\n"));
      socket.on("data", (data) => void (text += String(data))).on("error", () => undefined).on("close", () => done(text));
    });
    expect([taken, said]).toEqual(["EADDRINUSE", ""]);
  });
}

for (const kind of ["local", "ordinary", "kept"] as const) {
  test(`once its tabs are ended, nothing of a page is asked for any more, neither at its site nor at the port they went through: ${kind}`, async () => {
    const got = (path: string): string[] => (kind === "local" ? asked : pages.asked).filter((one) => one.endsWith(path));
    /** Of the page's own store: whether it is that of the kept tabs, and what it is led through. */
    const store = () => app.evaluate(async ({ webContents }, handle) => {
      const own = (globalThis as unknown as Record<string, OwnerBrowser>)[handle];
      const its = webContents.getAllWebContents().find((c) => c.getURL().endsWith("/leaves"))?.session;
      (globalThis as unknown as Record<string, unknown>).its = its;
      return { kept: its !== undefined && its === own?.session("kept"), way: (await its?.resolveProxy("http://one.test/")) ?? "" };
    }, OWN_TABS_TEST_HANDLE);
    /** `young`: doesn't wait until the page is well under way. */
    const leaves = async (young = false): Promise<number> => {
      await type(kind === "local" ? `localhost:${port}/leaves` : "http://one.test/leaves");
      let its = await store();
      await expect.poll(async () => /:\d+$/.test(its.way) || (its = await store()).way).toBe(true);
      if (kind === "kept") {
        await app.evaluate((_electron, handle) => {
          const own = (globalThis as unknown as Record<string, OwnerBrowser>)[handle];
          own?.move(own.state().open ?? 0, "kept");
        }, OWN_TABS_TEST_HANDLE);
        await expect.poll(async () => (its = await store()).kept).toBe(true);
      }
      const before = got("/again").length;
      if (!young) await expect.poll(() => got("/again").length).toBeGreaterThan(before + 2);
      return Number(/127\.0\.0\.1:(\d+)$/.exec(its.way)?.[1]);
    };
    // What it sends on leaving does arrive while its tab is there. Without that, the rest would show nothing.
    await leaves();
    const already = got("/after").length;
    await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().endsWith("/leaves"))?.reload());
    await expect.poll(() => got("/after").length).toBeGreaterThan(already);

    const through = await leaves(true);
    expect(through).toBeGreaterThan(0);
    let came = 0;
    const other = createNet((socket) => {
      came += 1;
      socket.on("error", () => undefined).destroy();
    });
    await ends(kind === "kept" ? "kept" : "own");
    // Another program takes the port as soon as it is free.
    await expect(async () => {
      await new Promise<void>((done, no) => other.once("error", no).listen(through, "127.0.0.1", done));
    }).toPass({ intervals: [5], timeout: 10_000 });
    const before = [asked.length, pages.asked.length];
    await page.waitForTimeout(6_000);
    await new Promise((done) => other.close(done));
    expect([asked.length, pages.asked.length, came]).toEqual([...before, 0]);
    expect(await app.evaluate(() => ((globalThis as unknown as Record<string, unknown>).its as Electron.Session).resolveProxy("http://one.test/"))).toBe("PROXY 127.0.0.1:0");
    // The next page works as before.
    await leaves();
  });
}
