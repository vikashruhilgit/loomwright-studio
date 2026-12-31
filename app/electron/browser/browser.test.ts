// How Studio's browser parts from its proxy when a page ends, over a stand-in Electron that can get stuck. The real one, and all
// else the browser does, is tried in `e2e/studio-browser.spec.ts`.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (...args: never[]) => unknown;
/** What became of the profiles and their proxies, in order. */
const steps = vi.hoisted(() => [] as string[]);
const electron = vi.hoisted(() => {
  class Emitter {
    readonly listeners = new Map<string, Listener[]>();
    on(event: string, listener: Listener): this {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
      return this;
    }
    off(event: string, listener: Listener): this {
      this.listeners.set(event, (this.listeners.get(event) ?? []).filter((one) => one !== listener));
      return this;
    }
    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.listeners.get(event) ?? []) listener(...(args as never[]));
    }
  }
  const stores = new Map<string, FakeStore>();
  class FakeStore extends Emitter {
    readonly web = new Map<string, Listener | null>();
    readonly webRequest = Object.fromEntries(["onBeforeRequest", "onBeforeSendHeaders", "onHeadersReceived", "onCompleted", "onErrorOccurred"].map((name) => [name, (listener: Listener | null) => void this.web.set(name, listener)]));
    readonly cookies = { get: async () => [] };
    cleared = 0;
    setPermissionRequestHandler(): void {}
    setPermissionCheckHandler(): void {}
    setDevicePermissionHandler(): void {}
    setSpellCheckerEnabled(): void {}
    async setProxy(to: { proxyRules: string }): Promise<void> { steps.push(`to ${to.proxyRules}`); }
    async closeAllConnections(): Promise<void> { steps.push("cut"); }
    async clearAuthCache(): Promise<void> {}
    async clearData(): Promise<void> { this.cleared += 1; }
    /** What the page asks for, as far as Electron lets it: true when it may go out. */
    asks(name: string, details: object): Promise<boolean> {
      return new Promise((done) => void this.web.get(name)?.(details as never, ((answer: { cancel?: boolean }) => done(answer.cancel !== true)) as never));
    }
  }
  class FakeContents extends Emitter {
    url = "";
    gone = false;
    constructor(readonly store: FakeStore) { super(); }
    setAudioMuted(): void {}
    setBackgroundThrottling(): void {}
    setWebRTCIPHandlingPolicy(): void {}
    setWindowOpenHandler(): void {}
    getURL(): string { return this.url; }
    getTitle(): string { return "A page"; }
    isLoading(): boolean { return false; }
    isDestroyed(): boolean { return this.gone; }
    forcefullyCrashRenderer(): void {}
    close(): void { this.gone = true; }
    async insertCSS(): Promise<string> { return ""; }
    async loadURL(url: string): Promise<void> {
      const details = { id: 1, url, resourceType: "mainFrame", requestHeaders: {} };
      if (!(await this.store.asks("onBeforeRequest", details)) || !(await this.store.asks("onBeforeSendHeaders", details))) throw new Error("refused");
      this.url = url;
      this.emit("did-navigate", {}, url, 200);
    }
  }
  class WebContentsView {
    readonly webContents: FakeContents;
    constructor({ webPreferences }: { webPreferences: { session: FakeStore } }) { this.webContents = new FakeContents(webPreferences.session); }
    setBounds(): void {}
  }
  class BaseWindow {
    readonly contentView = { addChildView: (): void => undefined };
    isDestroyed(): boolean { return false; }
    destroy(): void {}
  }
  return { stores, FakeStore, WebContentsView, BaseWindow };
});
vi.mock("electron", () => ({
  app: { getAppMetrics: () => [] },
  BaseWindow: electron.BaseWindow,
  WebContentsView: electron.WebContentsView,
  session: {
    fromPartition: (name: string) => {
      const store = electron.stores.get(name) ?? new electron.FakeStore();
      electron.stores.set(name, store);
      return store;
    },
  },
}));
let ports = 0;
vi.mock("./guard-proxy", () => ({
  startGuardProxy: async () => {
    const port = (ports += 1);
    return { port, username: "", password: "", cut: () => undefined, refuse: () => void steps.push(`refuse ${port}`), close: () => void steps.push(`free ${port}`) };
  },
}));

import { createStudioBrowser } from "./browser";
import type { StudioBrowser } from "./browser";

const ADDRESS = "http://site.example/";
const SAVED = "persist:studio-browser";
const LET_GO_MS = 40;
const never = (): Promise<never> => new Promise(() => undefined);
const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0));
const later = (): Promise<void> => new Promise((done) => setTimeout(done, 3 * LET_GO_MS));
const store = (name = SAVED) => electron.stores.get(name) as InstanceType<typeof electron.FakeStore>;
const freed = (): string[] => steps.filter((step) => step.startsWith("free"));

let browser: StudioBrowser;
beforeEach(async () => {
  electron.stores.clear();
  ports = 0;
  browser = createStudioBrowser({ siteCheck: async () => ({ allowed: true }), lookup: async () => [{ address: "93.184.216.34", family: 4 }], used: true, letGoMs: LET_GO_MS });
  expect(await browser.open(ADDRESS)).toMatchObject({ ok: true });
  steps.length = 0;
});

describe("the port of a page that has ended", () => {
  it("is refused at once, and let go of only when the profile is led nowhere and has no connection left", async () => {
    browser.stop();
    expect(steps).toEqual(["refuse 1", "to http://127.0.0.1:0"]);
    await settled();
    expect(steps).toEqual(["refuse 1", "to http://127.0.0.1:0", "cut", "free 1"]);
  });

  it("is gone before the next page begins, which keeps what sites stored", async () => {
    let go = (): void => undefined;
    vi.spyOn(store(), "closeAllConnections").mockImplementationOnce(() => new Promise((done) => (go = done)));
    browser.stop();
    const next = browser.open(ADDRESS);
    await settled();
    expect([ports, freed()]).toEqual([1, []]);
    go();
    expect(await next).toMatchObject({ ok: true });
    expect([freed(), steps.indexOf("free 1") < steps.indexOf("to http://127.0.0.1:2"), [...electron.stores.keys()]]).toEqual([["free 1"], true, [SAVED]]);
  });

  describe.each(["setProxy", "closeAllConnections"] as const)("when %s", (step) => {
    it.each([["fails", () => Promise.reject(new Error("no"))], ["never answers", never]] as const)("%s: stays taken for good, and the next page opens in an empty profile", async (_how, how) => {
      const old = store();
      vi.spyOn(old, step).mockImplementation(how);
      browser.stop();
      expect(await browser.open(ADDRESS)).toMatchObject({ ok: true });
      expect([freed(), [...electron.stores.keys()]]).toEqual([[], [SAVED, "studio-browser-1"]]);
      // What sites stored is still there for the next start, and the old profile asks for nothing more.
      expect([old.cleared, await old.asks("onBeforeRequest", { id: 7, url: ADDRESS, resourceType: "xhr" }), await old.asks("onBeforeSendHeaders", { id: 7, requestHeaders: {} })]).toEqual([0, false, false]);
      // The new one is parted from its proxy like any other.
      browser.stop();
      await settled();
      expect(freed()).toEqual(["free 2"]);
      expect(await browser.open(ADDRESS)).toMatchObject({ ok: true });
      expect(electron.stores.size).toBe(2);
    });
  });

  it("an answer that comes too late changes nothing more", async () => {
    let go = (): void => undefined;
    vi.spyOn(store(), "setProxy").mockImplementationOnce(() => new Promise((done) => (go = done)));
    browser.stop();
    await later();
    await browser.open(ADDRESS);
    steps.length = 0;
    go();
    await later();
    expect([steps, browser.state().open]).toEqual([[], true]);
  });
});

it.each(["setProxy", "clearAuthCache"] as const)("a profile that doesn't take its proxy says so, and the next try works in another: %s", async (step) => {
  browser.stop();
  await settled();
  steps.length = 0;
  const stuck = vi.spyOn(store(), step).mockImplementation(never);
  expect(await browser.open(ADDRESS)).toMatchObject({ ok: false, reason: "could-not-load" });
  if (step === "clearAuthCache") {
    // It did let go, so it is kept.
    await settled();
    expect(freed()).toEqual(["free 2"]);
    stuck.mockRestore();
  }
  expect(await browser.open(ADDRESS)).toMatchObject({ ok: true });
  expect([freed().length, electron.stores.size]).toEqual(step === "setProxy" ? [0, 2] : [1, 1]);
});

it("a page that is stopped before it exists parts from its proxy in the same way", async () => {
  browser.stop();
  await settled();
  steps.length = 0;
  vi.spyOn(store(), "clearAuthCache").mockImplementationOnce(async () => browser.stop());
  expect(await browser.open(ADDRESS)).toMatchObject({ ok: false, reason: "stopped" });
  await settled();
  expect(steps).toEqual(["to http://127.0.0.1:2", "refuse 2", "to http://127.0.0.1:0", "cut", "free 2"]);
});

it("clearing takes what sites stored before as well, when that profile was given up", async () => {
  const old = store();
  const stuck = vi.spyOn(old, "setProxy").mockImplementation(never);
  browser.stop();
  await browser.open(ADDRESS);
  stuck.mockRestore();
  await browser.clearProfile();
  expect([old.cleared, store("studio-browser-1").cleared]).toEqual([1, 1]);
});
