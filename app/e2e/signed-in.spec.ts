// The signed-in sites and their lock (D247) in the real app: Chromium's real store, a made-up site this file serves, a
// made-up sign-in, and a stand-in for the wallet's helper, so nobody is asked. No real site is visited.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication } from "@playwright/test";
import type { StudioBrowser } from "../electron/browser/browser";
import type { SignedInSites } from "../electron/browser/signed-in";
import { BROWSER_TEST_ENV, BROWSER_TEST_HANDLE, SIGNED_IN_TEST_HANDLE } from "../electron/browser/test-seam";
import type { BrowserTestSetup } from "../electron/browser/test-seam";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

test.skip(process.platform === "win32", "Windows has no wallet helper yet, and starts no script as a program");

const MARKER = "made-up-sign-in-4c1e";
const SITE = "http://shop.test/";
let server: Server;
let sent: string[] = [];
let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;
let profile = "";
let output = "";

test.beforeAll(async () => {
  server = createServer((req, res) => {
    sent.push(req.headers.cookie ?? "");
    const signIn = req.url === "/sign-in" ? { "Set-Cookie": [`lasting=${MARKER}; Max-Age=86400; HttpOnly; SameSite=Strict`, `short=${MARKER}`] } : {};
    // Cookies that keep coming, as many as the page can ask for.
    if (req.url?.startsWith("/more")) return void res.writeHead(200, { "Set-Cookie": `${req.url.slice(6)}=${MARKER}; Max-Age=86400; HttpOnly` }).end();
    if (req.url === "/busy") return void res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><script>let n = 0; const go = () => fetch("/more?n" + (n++ % 50)).then(go, go); for (let i = 0; i < 30; i++) go();</script>`);
    res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "max-age=3600", ...signIn });
    res.end(`<!doctype html><title>Shop</title><h1>${MARKER}</h1><input id="a"><script>localStorage.setItem("kept", "${MARKER}")</script>`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
test.afterAll(() => void server.close());
test.beforeEach(() => {
  sent = [];
  output = "";
  profile = mkdtempSync(join(tmpdir(), "studio-signed-in-e2e-"));
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  kernel = undefined;
  rmSync(profile, { recursive: true, force: true });
});

async function start(idleMs?: number): Promise<void> {
  kernel ??= await startFixtureKernel();
  const setup: BrowserTestSetup = { hosts: { "shop.test": (server.address() as AddressInfo).port }, allow: ["shop.test"], wallet: { program: join(import.meta.dirname, "fixtures", "wallet-stand-in.mjs"), ...(idleMs === undefined ? {} : { idleMs }) } };
  app = await launchApp({ ...kernel.env, [BROWSER_TEST_ENV]: JSON.stringify(setup) }, profile);
  for (const stream of [app.process().stdout, app.process().stderr]) stream?.on("data", (chunk) => (output += String(chunk)));
  await app.firstWindow();
}
const studio = (): ElectronApplication => app as ElectronApplication;
const call = (method: "unlock" | "lock" | "signOutOfEverything" | "locked"): Promise<unknown> =>
  studio().evaluate((_electron, [handle, name]) => (globalThis as unknown as Record<string, Record<string, () => unknown>>)[handle]?.[name]?.() as never, [SIGNED_IN_TEST_HANDLE, method] as const);
const open = (address: string): Promise<unknown> =>
  studio().evaluate((_electron, [handle, to]) => (globalThis as unknown as Record<string, SignedInSites>)[handle]?.browser.open(to), [SIGNED_IN_TEST_HANDLE, address] as const);
const pages = (): Promise<number> => studio().evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => c.getURL().startsWith("http")).length);
/** What Chromium holds for the signed-in sites. */
const held = (): Promise<string[]> => studio().evaluate(async ({ session }) => (await session.fromPartition("studio-signed-in").cookies.get({})).map((c) => c.name).sort());
const files = () => readdirSync(profile, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
/** Every file that has the made-up sign-in in plain sight. */
const plain = (): string[] => files().filter((entry) => readFileSync(join(entry.parentPath, entry.name)).includes(MARKER)).map((entry) => entry.name);
const lockedFile = (): boolean => files().some((entry) => entry.name === "signed-in.locked");

test("a lasting sign-in comes back after locking and after a restart, and nothing of it is on the disk in plain sight", async () => {
  await start();
  expect(await open(SITE)).toMatchObject({ ok: false, reason: "stopped" });
  expect(await call("unlock")).toEqual({ ok: true });
  expect(await open(`${SITE}sign-in`)).toMatchObject({ ok: true });
  expect(await held()).toEqual(["lasting", "short"]);
  // Within seconds, so that a crash loses little.
  await expect.poll(lockedFile, { timeout: 10_000 }).toBe(true);
  expect(plain()).toEqual([]);

  await call("lock");
  expect([await call("locked"), await pages(), await held()]).toEqual([true, 0, []]);
  expect(await open(SITE)).toMatchObject({ ok: false, reason: "stopped" });

  await call("unlock");
  await open(SITE);
  expect(sent.at(-1)).toBe(`lasting=${MARKER}`);
  const back = await studio().evaluate(async ({ session }) => (await session.fromPartition("studio-signed-in").cookies.get({}))[0]);
  expect(back).toMatchObject({ domain: "shop.test", hostOnly: true, httpOnly: true, secure: false, sameSite: "strict", session: false });

  await studio().close();
  expect(plain()).toEqual([]);
  expect(output).not.toContain(MARKER);
  await start();
  await call("unlock");
  await open(SITE);
  expect(sent.at(-1)).toBe(`lasting=${MARKER}`);
});

test("the screen's lock, sleep and another person's account lock it at once", async () => {
  await start();
  for (const away of ["lock-screen", "suspend", "user-did-resign-active"]) {
    await call("unlock");
    await open(`${SITE}sign-in`);
    expect(await pages()).toBe(1);
    await studio().evaluate(({ powerMonitor }, name) => void powerMonitor.emit(name), away);
    expect(await call("locked"), away).toBe(true);
    await expect.poll(async () => [await pages(), await held()], { message: away }).toEqual([0, []]);
  }
});

test("the owner's own keys in a page keep it open, and it locks once they stop", async () => {
  await start(3_000);
  await call("unlock");
  await open(SITE);
  for (let i = 0; i < 8; i += 1) {
    await studio().evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().startsWith("http"))?.sendInputEvent({ type: "keyDown", keyCode: "a" }));
    await new Promise((done) => setTimeout(done, 600));
  }
  expect(await call("locked")).toBe(false);
  await expect.poll(() => call("locked"), { timeout: 10_000 }).toBe(true);
  expect(await pages()).toBe(0);
});

test("Sign out of everything works while locked, and nothing comes back", async () => {
  await start();
  await call("unlock");
  await open(`${SITE}sign-in`);
  await call("lock");
  expect(lockedFile()).toBe(true);
  expect(await call("signOutOfEverything")).toEqual({ ok: true });
  expect([lockedFile(), plain()]).toEqual([false, []]);
  await call("unlock");
  await open(SITE);
  expect(sent.at(-1)).toBe("");
});

test("a page that keeps setting cookies leaves none behind when it is signed out", async () => {
  test.slow();
  await start();
  // All of it runs inside the app, and starts from its own loop. A call from here can cut into Node in the middle of a read, and
  // stopping the browser at that point is an error that Studio itself can't make.
  const left = await studio().evaluate(
    ({ session }, [handle, address]) =>
      new Promise<string[]>((done, fail) => {
        const sites = (globalThis as unknown as Record<string, SignedInSites>)[handle] as SignedInSites;
        const wait = (ms: number): Promise<void> => new Promise((over) => setTimeout(over, ms));
        const rounds = async (): Promise<string[]> => {
          const found: string[] = [];
          for (let i = 0; i < 25; i += 1) {
            await sites.unlock();
            await sites.browser.open(address);
            await wait(60 + i * 3);
            const said = await sites.signOutOfEverything();
            if (!said.ok) found.push(`round ${i}: ${said.why}`);
            await wait(100);
            for (const cookie of await session.fromPartition("studio-signed-in").cookies.get({})) found.push(`round ${i}: ${cookie.name}`);
          }
          return found;
        };
        setImmediate(() => void rounds().then(done, fail));
      }),
    [SIGNED_IN_TEST_HANDLE, `${SITE}busy`] as const,
  );
  expect(left).toEqual([]);
});

test("Chromium losing the store locks it, and the saved sign-in is still good", async () => {
  await start();
  await call("unlock");
  await open(`${SITE}sign-in`);
  await call("lock");
  await call("unlock");
  // More than once: most times, but not every time, the first call after it goes to the process that is gone.
  for (let i = 0; i < 4; i += 1) {
    await studio().evaluate(({ app: electron }) => {
      const network = electron.getAppMetrics().find((metric) => metric.serviceName === "network.mojom.NetworkService");
      process.kill(network?.pid ?? Number.NaN, "SIGKILL");
    });
    await expect.poll(() => call("locked")).toBe(true);
    expect(await call("unlock")).toEqual({ ok: true });
    expect(await held()).toEqual(["lasting"]);
  }
});

test("what the public browser stored is off the disk after signing out and one restart", async () => {
  await start();
  const visit = () => studio().evaluate((_electron, [handle, to]) => (globalThis as unknown as Record<string, StudioBrowser>)[handle]?.open(to), [BROWSER_TEST_HANDLE, SITE] as const);
  expect(await visit()).toMatchObject({ ok: true });
  await studio().evaluate(({ session }) => session.fromPartition("persist:studio-browser").flushStorageData());
  await expect.poll(() => plain().length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(await call("signOutOfEverything")).toEqual({ ok: true });
  await studio().close();
  await start();
  expect(plain()).toEqual([]);
  expect(await visit()).toMatchObject({ ok: true });
});
