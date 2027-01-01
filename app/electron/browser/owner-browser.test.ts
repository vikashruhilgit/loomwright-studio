// The owner's own tabs over a stand-in Electron: what they ask for, what is refused, and where the page lies. The real one is tried
// in `e2e/own-tabs.spec.ts`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnPageStill } from "../../src/api/contract";
import type { StudioWindow } from "../studio-window";

type Listener = (...args: never[]) => unknown;
/** What became of the stores and their proxies, in order. */
const steps = vi.hoisted(() => [] as string[]);
const electron = vi.hoisted(() => {
  class Emitter {
    readonly listeners = new Map<string, Listener[]>();
    on(event: string, listener: Listener): this {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
      return this;
    }
    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.listeners.get(event) ?? []) listener(...(args as never[]));
    }
  }
  const made: FakeContents[] = [];
  const hooks = { linked: true, store: undefined as unknown as FakeStore, partitions: [] as unknown[], stores: new Map<unknown, FakeStore>() };
  class FakeStore extends Emitter {
    readonly web = new Map<string, Listener>();
    readonly set = new Map<string, unknown>();
    readonly cookies = new Emitter();
    readonly webRequest = Object.fromEntries(["onBeforeRequest", "onBeforeSendHeaders", "onHeadersReceived", "onCompleted", "onErrorOccurred"].map((name) => [name, (listener: Listener) => void this.web.set(name, listener)]));
    setPermissionRequestHandler(handler: unknown): void { this.set.set("request", handler); }
    setPermissionCheckHandler(handler: unknown): void { this.set.set("check", handler); }
    setDevicePermissionHandler(handler: unknown): void { this.set.set("device", handler); }
    setSpellCheckerEnabled(): void {}
    cleared = 0;
    async clearData(): Promise<void> { this.cleared += 1; }
    async setProxy(proxy: unknown): Promise<void> { this.set.set("proxy", proxy); steps.push(`to ${(proxy as { proxyRules: string }).proxyRules}`); }
    async closeAllConnections(): Promise<void> { steps.push("cut"); }
  }
  class FakeContents extends Emitter {
    readonly id = made.length + 100;
    readonly loads: string[] = [];
    readonly did: string[] = [];
    destroyed = false;
    can = { back: false, forward: false };
    openHandler: Listener = () => undefined;
    readonly navigationHistory = { canGoBack: () => this.can.back, canGoForward: () => this.can.forward, goBack: () => void this.did.push("back"), goForward: () => void this.did.push("forward") };
    constructor() { super(); made.push(this); }
    setWebRTCIPHandlingPolicy(policy: string): void { this.did.push(policy); }
    opener: object | null = null;
    readonly mainFrame = { of: this, frames: [] as unknown[], executeJavaScript: (code: string): Promise<void> => this.executeJavaScript(code) };
    /** As Electron does it: the window is made at once, handed over, and only then goes anywhere. */
    setWindowOpenHandler(handler: Listener): void {
      this.openHandler = (asked) => {
        const answer = handler(asked) as { action: string; createWindow?: (options: object) => unknown };
        if (answer.action !== "allow") return answer;
        const contents = new FakeContents();
        contents.opener = hooks.linked ? this.mainFrame : null;
        if (answer.createWindow?.({ webContents: contents, webPreferences: { nodeIntegration: true }, ...Object.fromEntries(new URLSearchParams(String((asked as unknown as { features?: string }).features ?? "").replaceAll(",", "&"))) }) !== contents) throw new Error("Invalid webContents.");
        return answer;
      };
    }
    /** Whom Chromium names to the site for each load: the owner, or an empty page that is no site's. */
    readonly sentBy: ("owner" | "nobody")[] = [];
    blank = false;
    url = "";
    getURL(): string { return this.url; }
    async loadURL(address: string): Promise<void> {
      this.blank = address === "about:blank";
      if (this.blank) return void this.emit("did-navigate", {}, address);
      this.loads.push(address);
      this.sentBy.push("owner");
    }
    async executeJavaScript(code: string): Promise<void> {
      const to = /^window\.location\.replace\((".*")\)$/.exec(code)?.[1];
      if (to === undefined || !this.blank) throw new Error(code);
      this.blank = false;
      const url = JSON.parse(to) as string;
      this.emit("will-navigate", { url, initiator: this.mainFrame, preventDefault: () => undefined });
      this.loads.push(url);
      this.sentBy.push("nobody");
    }
    /** What the page's process answers to Studio's reader. */
    answer: () => Promise<unknown> = async () => undefined;
    readonly read: number[] = [];
    /** Whether it says that it has drawn. */
    drawn: () => Promise<unknown> = async () => true;
    /** What Studio's scripts for a saved login are answered, one after another: at a look, at the press, and at the fill. */
    fillAnswer: (what: "look" | "mark" | "fill", code: string) => Promise<unknown> = async () => null;
    readonly fillAsked: string[] = [];
    executeJavaScriptInIsolatedWorld(world: number, [script]: readonly { readonly code: string }[] = []): Promise<unknown> {
      if (world === 2302) {
        const code = script?.code ?? "";
        const what = code.includes('return "filled"') ? "fill" : code.includes("globalThis.studioFill = {") ? "mark" : "look";
        this.fillAsked.push(what);
        return this.fillAnswer(what, code);
      }
      if (script?.code.startsWith("new Promise") === true) return this.drawn();
      this.read.push(world); return this.answer(); }
    /** A screen of twice the points. */
    picture: () => Promise<unknown> = async () => image(200, 160);
    readonly pictures: number[] = [];
    capturePage(): Promise<unknown> { this.pictures.push(this.read.length); return this.picture(); }
    title = "";
    getTitle(): string { return this.title; }
    isLoading(): boolean { return false; }
    isLoadingMainFrame(): boolean { return false; }
    isDestroyed(): boolean { return this.destroyed; }
    focus(): void { this.did.push("focus"); this.emit("focus"); }
    reload(): void { this.did.push("reload"); }
    stop(): void { this.did.push("stop"); }
    readonly sizes: (string | number)[] = [];
    setZoomMode(mode: string): void { this.sizes.push(mode); }
    setZoomFactor(size: number): void { this.sizes.push(size); }
    asks = 0;
    findInPage(words: string, how: object): number { this.did.push(`find ${words} ${JSON.stringify(how)}`); return (this.asks += 1); }
    stopFindInPage(what: string): void { this.did.push(`find-end ${what}`); }
    readonly rules: string[] = [];
    readonly owners: unknown[] = [];
    _setOwnerWindow(window: unknown): void { this.owners.push(window); }
    async insertCSS(css: string, { cssOrigin }: { cssOrigin: string }): Promise<string> { this.rules.push(`${cssOrigin} ${css}`); return ""; }
    muted = false;
    audible = false;
    setAudioMuted(muted: boolean): void { this.muted = muted; this.did.push(muted ? "mute" : "unmute"); }
    isAudioMuted(): boolean { return this.muted; }
    isCurrentlyAudible(): boolean { return this.audible; }
    /** How it is drawn: undefined as it is. */
    small: { readonly scale: number; readonly viewSize: { readonly width: number; readonly height: number } } | undefined = undefined;
    enableDeviceEmulation(how: { readonly scale: number; readonly viewSize: { readonly width: number; readonly height: number } }): void { this.small = how; this.did.push("small"); }
    crashed = false;
    isCrashed(): boolean { return this.crashed; }
    disableDeviceEmulation(): void { this.small = undefined; this.did.push("whole"); }
    close(): void { this.destroyed = true; }
  }
  const limits = new Map<FakeContents, Record<string, unknown>>();
  class WebContentsView {
    readonly webContents: FakeContents;
    bounds: unknown;
    constructor(readonly options: { webContents?: FakeContents; webPreferences: Record<string, unknown> }) {
      this.webContents = options.webContents ?? new FakeContents();
      limits.set(this.webContents, options.webPreferences);
    }
    setBounds(bounds: unknown): void { this.bounds = bounds; }
    getBounds(): unknown { return this.bounds; }
  }
  return { Emitter, FakeStore, WebContentsView, made, hooks, limits };
});
/** A made-up picture: all white, four bytes a pixel. */
const image = vi.hoisted(() => (width: number, height: number, bytes: Buffer = Buffer.alloc(width * height * 4, 255)): Record<string, unknown> => ({
  isEmpty: () => width === 0,
  getSize: () => ({ width, height }),
  resize: (to: { width: number; height: number }) => image(to.width, to.height),
  toBitmap: () => bytes,
  toDataURL: () => `data:image/png;base64,${bytes.toString("base64")}`,
}));
vi.mock("electron", () => ({
  nativeImage: { createFromBitmap: (bytes: Buffer, { width, height }: { width: number; height: number }) => image(width, height, bytes) },
  WebContentsView: electron.WebContentsView,
  webContents: { fromFrame: (frame: { of: unknown }) => frame.of },
  session: { fromPartition: (...args: unknown[]) => (electron.hooks.partitions.push(args), (electron.hooks.store = new electron.FakeStore()), electron.hooks.stores.set(args[0], electron.hooks.store), electron.hooks.store) },
}));
const proxy = vi.hoisted(() => ({ closed: 0, given: undefined as unknown as { onRefused(host: string, reason: string): void }, all: [] as { onRefused(host: string, reason: string): void }[] }));
vi.mock("./guard-proxy", () => ({
  startGuardProxy: async (given: typeof proxy.given) => {
    proxy.given = given;
    proxy.all.push(given);
    return { port: 4566 + proxy.all.length, username: "u", password: "p", cut: () => undefined, refuse: () => void steps.push("refuse"), close: () => (steps.push("close"), void (proxy.closed += 1)) };
  },
}));
/** The real ones, so that a test can also see what they are told. */
const hinted = vi.hoisted(() => [] as import("./sign-in-hint").SignInHints[]);
vi.mock("./sign-in-hint", async (load) => {
  const real = await load<typeof import("./sign-in-hint")>();
  return { ...real, createSignInHints: (options: import("./sign-in-hint").SignInHintsOptions) => {
    const hints = real.createSignInHints(options);
    hinted.push(hints);
    return hints;
  } };
});
type FindBoxEvents = import("./find-box").FindBoxEvents;
type MakeFindBox = import("./find-box").MakeFindBox;
type FindState = import("../../src/find/bridge").FindState;
const { createOwnerBrowser, MOST_TABS, oneLine, titleIn } = await import("./owner-browser");

type View = InstanceType<typeof electron.WebContentsView>;
function studio() {
  const views: unknown[] = ["studio"];
  const contents = Object.assign(new electron.Emitter(), { zoom: 1, sent: [] as unknown[], focused: 0, getZoomFactor: () => contents.zoom, sendInputEvent: (event: unknown) => void contents.sent.push(event), focus: () => { contents.focused += 1; contents.emit("focus"); } });
  const window = Object.assign(new electron.Emitter(), {
    webContents: contents,
    views,
    front: true,
    isFocused: () => window.front,
    isMinimized: (): boolean => false,
    isDestroyed: () => false,
    getContentBounds: () => ({ x: 0, y: 0, width: 1000, height: 700 }),
    contentView: {
      addChildView: (view: unknown, at?: number) => {
        if (views.includes(view)) views.splice(views.indexOf(view), 1);
        views.splice(at ?? views.length, 0, view);
      },
      removeChildView: (view: unknown) => void views.splice(views.indexOf(view), 1),
    },
  });
  return window;
}

let window: ReturnType<typeof studio>;
let told: unknown[];
let names: Record<string, string>;
let left: string[];
let browser: ReturnType<typeof createOwnerBrowser>;
/** A stand-in for Find's box. In the window it lies as "find". */
const box = {
  events: undefined as unknown as FindBoxEvents,
  at: undefined as unknown,
  layer: undefined as unknown,
  told: [] as FindState[],
  focused: 0,
  ended: 0,
  type: (words: unknown): void => box.events.act({ do: "words", words }),
};
const findBox: MakeFindBox = (_window, events) => {
  Object.assign(box, { events, at: undefined, layer: undefined, told: [], focused: 0 });
  return {
    put: (at, _zoom, layer, again) => {
      if (box.layer !== layer || again) window.contentView.addChildView("find", layer === "top" ? undefined : layer);
      Object.assign(box, { at, layer });
    },
    hide: () => {
      if (window.views.includes("find")) window.contentView.removeChildView("find");
      box.at = box.layer = undefined;
    },
    focus: () => {
      box.focused += 1;
      events.focused();
    },
    tell: (state) => void box.told.push(state),
    end: () => void (box.ended += 1),
  };
};
const outside: string[] = [];
const toOutside = async (address: string): Promise<void> => { outside.push(address); if (address.includes("fails")) throw new Error("no browser"); };
/** Short, for the tests in which a store never answers. */
const LET_GO_MS = 40;
let gaveUp: (() => void) | undefined;
const never = (): Promise<never> => new Promise(() => undefined);
const later = (): Promise<void> => new Promise((done) => setTimeout(done, 3 * LET_GO_MS));
/** Starts a new `told` for one browser. Any other browser keeps writing to its own, also when a timer of its comes late. */
const toldTo = (): ((state: unknown) => void) => {
  const mine: unknown[] = (told = []);
  return (state) => void mine.push(state);
};
beforeEach(() => {
  vi.restoreAllMocks();
  gaveUp = undefined;
  electron.made.length = 0;
  electron.hooks.linked = true;
  electron.hooks.partitions.length = 0;
  electron.hooks.stores.clear();
  proxy.closed = 0;
  steps.length = 0;
  proxy.all.length = 0;
  // Its own, so that a timer of the test before can't reach it.
  const own = (window = studio());
  told = [];
  names = {};
  left = [];
  browser = createOwnerBrowser({ window: () => own as unknown as StudioWindow, tell: toldTo(), menu: () => undefined, search: () => "ecosia", outside: toOutside, findBox, letGoMs: LET_GO_MS, gaveUp: () => gaveUp?.(), leave: (how) => void left.push(how), platform: "darwin", lookup: async (host) => [{ address: names[host] ?? "1.1.1.1", family: 4 }] });
  browser.attend(window as unknown as StudioWindow);
});

const PLACE = { x: 240, y: 40, width: 700, height: 600 };
const tab = (at = 0) => browser.state().tabs[at];
const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0));
/** A tab with a page the owner looks at. */
async function opened(address = "https://tidewater.example/"): Promise<(typeof electron.made)[number]> {
  browser.act({ do: "new" });
  const at = browser.state().tabs.findIndex((t) => t.id === browser.state().open);
  browser.act({ do: "open", tab: browser.state().open, words: address });
  await settled();
  const contents = electron.made.at(-1) as (typeof electron.made)[number];
  contents.emit("did-navigate", {}, address);
  expect(tab(at)?.page).toBe(true);
  return contents;
}
const request = (contentsId: number, url: string, resourceType = "mainFrame"): Promise<{ cancel?: boolean }> =>
  new Promise((answer) => (electron.hooks.store.web.get("onBeforeRequest") as Listener)({ webContentsId: contentsId, url, resourceType } as never, answer as never));
const press = (contents: (typeof electron.made)[number], input: Record<string, unknown>): boolean => {
  let stopped = false;
  contents.emit("before-input-event", { preventDefault: () => (stopped = true) }, { type: "keyDown", meta: false, control: false, alt: false, shift: false, isAutoRepeat: false, ...input });
  return stopped;
};

describe("tabs", () => {
  it("nothing is started until an address is opened", async () => {
    browser.act({ do: "new" });
    await settled();
    expect(electron.hooks.partitions).toEqual([]);
    expect(electron.made).toHaveLength(0);
    expect(browser.state()).toMatchObject({ open: 1, tabs: [{ id: 1, page: false, address: "" }] });
  });

  it("the store is in memory, goes through the guard proxy alone, and gives no permission", async () => {
    await opened();
    expect(electron.hooks.partitions).toEqual([["studio-own-tabs", { cache: false }]]);
    expect(electron.hooks.store.set.get("proxy")).toEqual({ mode: "fixed_servers", proxyRules: "http://127.0.0.1:4567", proxyBypassRules: "<-loopback>" });
    const decide = vi.fn();
    (electron.hooks.store.set.get("request") as Listener)({} as never, "media" as never, decide as never, { isMainFrame: true } as never);
    expect(decide).toHaveBeenCalledWith(false);
    expect((electron.hooks.store.set.get("check") as () => boolean)()).toBe(false);
    expect((electron.hooks.store.set.get("device") as () => boolean)()).toBe(false);
  });

  it("the page has no way into Studio", async () => {
    await opened();
    browser.put(PLACE, "none");
    const view = window.views[1] as View;
    expect(view.options.webPreferences).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, webviewTag: false, plugins: false, devTools: false, disableDialogs: true });
    expect(String(view.options.webPreferences.disableBlinkFeatures).split(",")).toEqual(expect.arrayContaining(["Prerender2", "FileSystemAccess", "FileSystemAccessLocal"]));
    expect(view.options.webPreferences).not.toHaveProperty("preload");
    // It belongs to Studio's window before it is ever shown.
    expect(view.webContents.owners).toEqual([window]);
    // Each document it opens is no place to drag Studio's window by.
    const before = view.webContents.rules.length;
    for (const event of ["did-navigate", "dom-ready"]) view.webContents.emit(event, {}, "https://tidewater.example/");
    expect(view.webContents.rules).toHaveLength(before + 2);
    expect(view.webContents.rules[0]).toMatch(/^user \*\{-webkit-app-region:no-drag!important\}/);
  });

  it("closing picks the next one, then the one before, then Wright's", async () => {
    for (let i = 0; i < 3; i += 1) browser.act({ do: "new" });
    browser.act({ do: "pick", tab: 2 });
    browser.act({ do: "close", tab: 2 });
    expect(browser.state().open).toBe(3);
    browser.act({ do: "close", tab: 3 });
    expect(browser.state().open).toBe(1);
    browser.act({ do: "close", tab: 1 });
    expect(browser.state()).toEqual({ tabs: [], open: null, keyboard: false });
  });

  it("a closed tab's page is ended, and one closed while it starts never gets one", async () => {
    const contents = await opened();
    browser.act({ do: "close", tab: 1 });
    expect(contents.destroyed).toBe(true);
    browser.act({ do: "new" });
    browser.act({ do: "open", tab: 2, words: "weather.example" });
    browser.act({ do: "close", tab: 2 });
    await settled();
    expect(electron.made).toHaveLength(1);
  });

  it("anything else the window sends is ignored", async () => {
    for (const raw of [null, 3, "new", {}, { do: "pick", tab: "1" }, { do: "open", tab: 9, words: "x" }, { do: "constructor" }]) browser.act(raw);
    expect(browser.state().tabs).toEqual([]);
    browser.act({ do: "new" });
    for (const words of [3, null, "", "x".repeat(9_000)]) browser.act({ do: "open", tab: 1, words });
    await settled();
    expect(electron.made).toHaveLength(0);
  });

  it("back, forward, reload and stop reach the page, and only where there is a way", async () => {
    const contents = await opened();
    browser.act({ do: "back", tab: 1 });
    contents.can = { back: true, forward: true };
    for (const what of ["back", "forward", "reload", "stop"]) browser.act({ do: what, tab: 1 });
    expect(contents.did.filter((d) => ["back", "forward", "reload", "stop"].includes(d))).toEqual(["back", "forward", "reload", "stop"]);
    expect(tab()).toMatchObject({ back: true, forward: true });
  });

  it("a page loaded again keeps its name, though Chromium tells of no new title, and a new page doesn't take the last one's", async () => {
    const contents = await opened("https://site.example/one");
    contents.title = "site.example/one";
    contents.emit("did-navigate", {}, "https://site.example/one");
    expect(tab()?.title).toBe("");
    contents.title = "One";
    contents.emit("page-title-updated", {}, "One");
    contents.emit("did-navigate", {}, "https://site.example/one");
    expect(tab()?.title).toBe("One");
    contents.title = "site.example/two";
    contents.emit("did-navigate", {}, "https://site.example/two");
    expect(tab()?.title).toBe("");
  });
  it("an address is no title", () => {
    expect(titleIn("site.example", "https://site.example/")).toBe("");
    expect(titleIn("http://site.example/a b", "http://site.example/a%20b")).toBe("");
    expect(titleIn("site.example", "https://site.example/one")).toBe("site.example");
    expect(titleIn("About: us", "https://site.example/")).toBe("About: us");
  });
  it("a title is one line of plain words", () => {
    expect(oneLine("  Winter\n\u202Esailings\u0000 \u2028now ")).toBe("Winter sailings now");
    expect(oneLine("é".repeat(500))).toHaveLength(200);
  });

  it("a page that closes itself takes its tab along, and nothing asks it for anything again", async () => {
    const contents = await opened();
    browser.put(PLACE, "none");
    contents.focus();
    contents.destroyed = true;
    contents.emit("destroyed");
    expect(browser.state()).toEqual({ tabs: [], open: null, keyboard: false });
    expect(window.views).toEqual(["studio"]);
    window.emit("focus");
    for (const what of ["back", "reload", "stop"]) browser.act({ do: what, tab: 1 });
    expect(contents.did.filter((d) => ["back", "reload", "stop"].includes(d))).toEqual([]);
  });

  it("the tab that comes forward then takes no click for a moment", async () => {
    await opened();
    const second = await opened("https://weather.example/");
    browser.put(PLACE, "none");
    second.destroyed = true;
    second.emit("destroyed");
    expect(window.views.at(-1)).toBe("studio");
    // What lies there now is Studio's own, and it takes none either.
    const clicked = (type: string, button = "left"): boolean => {
      let stopped = false;
      window.webContents.emit("before-mouse-event", { preventDefault: () => (stopped = true) }, { type, button });
      return !stopped;
    };
    // Each button for itself: one that was down before is let go as usual.
    expect([clicked("mouseDown", "right"), clicked("mouseUp"), clicked("mouseUp", "right")]).toEqual([false, true, false]);
    expect([clicked("mouseUp"), clicked("mouseDown"), clicked("mouseUp"), clicked("mouseMove")]).toEqual([true, false, false, true]);
    await new Promise((done) => setTimeout(done, 550));
    expect(clicked("mouseDown")).toBe(true);
    expect(window.views[0]).toBe("studio");
    expect(window.views).toHaveLength(2);
    // Nor can pages that close themselves one after another hold it up for longer.
    const next = await opened("https://harbour.example/");
    expect(window.views).toHaveLength(2);
    next.destroyed = true;
    next.emit("destroyed");
    expect(clicked("mouseDown")).toBe(true);
    // Unless the owner just clicked in it: a second click may be on its way.
    const last = await opened("https://ferry.example/");
    last.emit("input-event", {}, { type: "mouseDown" });
    last.destroyed = true;
    last.emit("destroyed");
    expect(clicked("mouseDown")).toBe(false);
  });

  it("a page out of sight that closes itself holds no click back", async () => {
    await opened();
    const second = await opened("https://weather.example/");
    browser.put(PLACE, "none");
    browser.act({ do: "pick", tab: 1 });
    second.destroyed = true;
    second.emit("destroyed");
    let stopped = false;
    window.webContents.emit("before-mouse-event", { preventDefault: () => (stopped = true) }, { type: "mouseDown" });
    expect(stopped).toBe(false);
    expect(window.views[0]).toBe("studio");
    expect(window.views).toHaveLength(2);
  });

  it("a page's notices are limited to one until the owner does something with it", async () => {
    const contents = await opened();
    const refusedMove = (): string | undefined => {
      browser.act({ do: "dismiss", tab: 1 });
      contents.emit("will-navigate", { preventDefault: () => undefined, url: "http://127.0.0.1/", isMainFrame: true });
      return tab()?.trouble?.reason;
    };
    contents.can = { back: true, forward: true };
    const own: [string, () => void][] = [
      ["reload", () => browser.act({ do: "reload", tab: 1 })],
      ["back", () => browser.act({ do: "back", tab: 1 })],
      ["another address", () => browser.act({ do: "open", tab: 1, words: "weather.example" })],
    ];
    expect(refusedMove()).toBeDefined();
    for (const [name, does] of own) {
      expect(refusedMove(), name).toBeUndefined();
      does();
      expect(refusedMove(), name).toBeDefined();
    }
    await settled();
  });

  it("a flood of titles and addresses reaches the window seldom, and a huge address is cut there and nowhere else", async () => {
    const contents = await opened();
    await new Promise((done) => setTimeout(done, 150));
    const before = told.length;
    const long = `https://tidewater.example/?${"a".repeat(5_000)}`;
    for (let i = 0; i < 1_000; i += 1) {
      contents.emit("page-title-updated", {}, String(i));
      contents.emit("did-navigate-in-page", {}, long, true);
    }
    await new Promise((done) => setTimeout(done, 150));
    expect(told.length - before).toBeLessThanOrEqual(2);
    expect(tab()?.title).toBe("999");
    expect(tab()?.address).toHaveLength(2_048);
    browser.act({ do: "open", tab: 1, words: tab()?.address });
    await settled();
    expect(contents.loads.at(-1)).toBe(long);
  });

  it("a first page that is stopped says so, and one that breaks off halfway stays", async () => {
    browser.act({ do: "new" });
    browser.act({ do: "open", tab: 1, words: "tidewater.example" });
    await settled();
    const contents = electron.made[0] as (typeof electron.made)[number];
    contents.emit("did-stop-loading");
    expect(tab()?.trouble).toEqual({ reason: "could-not-load", instead: true });
    contents.emit("did-navigate", {}, "https://tidewater.example/");
    contents.emit("did-fail-load", {}, -101, "", "https://tidewater.example/", true);
    expect(tab()).toMatchObject({ page: true, trouble: null });
  });

  it("a first page that the owner stops says that it was stopped, not that they may be offline", async () => {
    browser.act({ do: "new" });
    browser.act({ do: "open", tab: 1, words: "tidewater.example" });
    await settled();
    const contents = electron.made[0] as (typeof electron.made)[number];
    contents.emit("did-start-loading");
    browser.act({ do: "stop", tab: 1 });
    contents.emit("did-fail-provisional-load", {}, -3, "", "https://tidewater.example/", true);
    contents.emit("did-stop-loading");
    expect(tab()).toMatchObject({ loading: false, address: "https://tidewater.example/", trouble: { reason: "stopped", instead: true } });
    browser.act({ do: "reload", tab: 1 });
    await settled();
    expect(tab()).toMatchObject({ trouble: null });
    expect(contents.loads).toEqual(["https://tidewater.example/", "https://tidewater.example/"]);
    contents.emit("did-stop-loading");
    expect(tab()?.trouble?.reason).toBe("could-not-load");
  });

  it("Stop holds for the address before the last one too, and on the way from the empty page", async () => {
    browser.act({ do: "new" });
    browser.act({ do: "open", tab: 1, words: "tidewater.example" });
    browser.act({ do: "open", tab: 1, words: "weather.example" });
    browser.act({ do: "stop", tab: 1 });
    await settled();
    expect(electron.made.flatMap((one) => one.loads)).toEqual([]);
    const contents = await opened("https://a.example/");
    const id = tab(1)?.id;
    contents.can = { back: true, forward: false };
    contents.emit("did-navigate", {}, "https://b.example/");
    contents.emit("did-fail-provisional-load", {}, -105, "", "https://b.example/", true);
    let move = (): boolean => false;
    contents.executeJavaScript = (async () => {
      move = () => {
        let stopped = false;
        contents.emit("will-navigate", { url: "https://b.example/", initiator: contents.mainFrame, preventDefault: () => (stopped = true) });
        return stopped;
      };
    }) as never;
    browser.act({ do: "reload", tab: id });
    await settled();
    browser.act({ do: "stop", tab: id });
    expect(move()).toBe(true);
    // Going back is a new way, and ends as one.
    browser.act({ do: "back", tab: id });
    contents.emit("did-start-loading");
    contents.emit("did-navigate", {}, "https://a.example/");
    contents.emit("did-stop-loading");
    expect(tab(1)).toMatchObject({ loading: false, trouble: null, address: "https://a.example/" });
  });

  it("a page that crashed, was loaded again and is stopped says that it was stopped", async () => {
    const contents = await opened("https://a.example/");
    contents.emit("did-navigate", {}, "https://b.example/");
    contents.emit("render-process-gone");
    browser.act({ do: "reload", tab: 1 });
    contents.emit("did-start-loading");
    browser.act({ do: "stop", tab: 1 });
    expect(tab()).toMatchObject({ loading: false, trouble: { reason: "stopped", instead: true } });
    // The next try starts from the empty page, because a link led here. It can be stopped just the same.
    browser.act({ do: "reload", tab: 1 });
    await settled();
    browser.act({ do: "stop", tab: 1 });
    expect(tab()).toMatchObject({ loading: false, address: "https://b.example/", trouble: { reason: "stopped", instead: true } });
  });

  it("an address typed after a crash is the one that is kept when it is stopped or fails", async () => {
    const contents = await opened("https://a.example/");
    contents.emit("render-process-gone");
    browser.act({ do: "open", tab: 1, words: "weather.example" });
    await settled();
    browser.act({ do: "stop", tab: 1 });
    expect(tab()).toMatchObject({ loading: false, address: "https://weather.example/", trouble: { reason: "stopped", instead: true } });
    const before = contents.loads.length;
    browser.act({ do: "reload", tab: 1 });
    await settled();
    expect(contents.loads.slice(before)).toEqual(["https://weather.example/"]);
    contents.emit("did-fail-provisional-load", {}, -105, "", "https://weather.example/", true);
    expect(tab()).toMatchObject({ address: "https://weather.example/", trouble: { instead: true } });
  });

  it("one that is stopped before it could set out never sets out", async () => {
    browser.act({ do: "new" });
    browser.act({ do: "open", tab: 1, words: "tidewater.example" });
    browser.act({ do: "stop", tab: 1 });
    await settled();
    expect(electron.made.flatMap((one) => one.loads)).toEqual([]);
    expect(tab()).toMatchObject({ loading: false, trouble: { reason: "stopped", instead: true } });
  });

  it("pages are silent while Studio has no window", async () => {
    const contents = await opened();
    window.emit("close");
    browser.attend(studio() as unknown as StudioWindow);
    expect(contents.did.filter((d) => d.endsWith("mute"))).toEqual(["mute", "unmute"]);
  });

  it("quitting ends every page and the proxy", async () => {
    const contents = await opened();
    browser.stop();
    expect(contents.destroyed).toBe(true);
    expect(steps).toContain("refuse");
    expect(browser.state()).toEqual({ tabs: [], open: null, keyboard: false });
    await settled();
    expect(proxy.closed).toBe(1);
  });

  it("quitting while the first page starts leaves nothing behind", async () => {
    browser.act({ do: "new" });
    browser.act({ do: "open", tab: 1, words: "tidewater.example" });
    browser.stop();
    await settled();
    expect(proxy.closed).toBe(1);
    expect(electron.made).toHaveLength(0);
  });
});

describe("what a page may reach", () => {
  it("an address on this computer or its network is never asked for, typed or linked, and the page stays", async () => {
    const contents = await opened();
    browser.act({ do: "open", tab: 1, words: "http://127.0.0.1:4317/status" });
    expect(contents.loads).toEqual(["https://tidewater.example/"]);
    expect(tab()).toMatchObject({ address: "https://tidewater.example/", page: true, trouble: { reason: "private-address", instead: false } });
    browser.act({ do: "dismiss", tab: 1 });
    expect(tab()?.trouble).toBeNull();
    const preventDefault = vi.fn();
    contents.emit("will-navigate", { url: "http://[::1]/", preventDefault });
    contents.emit("will-redirect", { url: "http://localhost/", isMainFrame: true, preventDefault });
    expect(tab()?.trouble?.reason).toBe("private-address");
    // A page alone gets one notice; the next needs the owner's press.
    browser.act({ do: "dismiss", tab: 1 });
    contents.emit("will-navigate", { url: "http://localhost/", preventDefault });
    expect(tab()?.trouble).toBeNull();
    contents.emit("input-event", {}, { type: "mouseUp" });
    contents.emit("will-navigate", { url: "mailto:someone@tidewater.example", preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(4);
    expect(tab()?.trouble).toEqual({ reason: "outside-app", instead: false });
  });

  it("a name that leads to a private address is refused, and the owner is told why", async () => {
    const contents = await opened();
    names["inside.example"] = "10.0.0.7";
    expect(await request(contents.id, "https://inside.example/")).toEqual({ cancel: true });
    contents.emit("did-fail-provisional-load", {}, -20, "", "https://inside.example/", true);
    expect(tab()).toMatchObject({ page: false, address: "https://inside.example/", trouble: { reason: "private-address", instead: true } });
    // The next page isn't judged by the last one's refusal.
    expect(await request(contents.id, "https://tidewater.example/")).toEqual({ cancel: false });
    contents.emit("did-fail-provisional-load", {}, -105, "", "https://tidewater.example/", true);
    expect(tab()?.trouble?.reason).toBe("not-found");
  });

  it("the parts of a page are held to the same addresses, WebSockets too", async () => {
    const contents = await opened();
    for (const url of ["http://192.168.1.1/", "ws://127.0.0.1:4317/", "wss://localhost/", "http://2130706433/", "file:///etc/passwd", "chrome://settings"]) expect(await request(contents.id, url, "xhr")).toEqual({ cancel: true });
    for (const url of ["https://cdn.example/a.js", "wss://live.example/", "data:image/png;base64,", "blob:https://tidewater.example/1"]) expect(await request(contents.id, url, "xhr")).toEqual({ cancel: false });
    expect(await request(999, "https://tidewater.example/")).toEqual({ cancel: true });
  });

  it("no background worker, and every page is told it may show no dialog, beside its own rules", async () => {
    await opened();
    const web = electron.hooks.store.web;
    const answer = vi.fn();
    (web.get("onBeforeSendHeaders") as Listener)({ requestHeaders: { "Service-Worker": "script" } } as never, answer as never);
    expect(answer).toHaveBeenCalledWith({ cancel: true });
    // Nor does a page come in ahead of its opening: it would open without the rules below.
    const ahead = vi.fn();
    (web.get("onBeforeSendHeaders") as Listener)({ requestHeaders: { "Sec-Purpose": "prefetch" } } as never, ahead as never);
    expect(ahead).toHaveBeenCalledWith({ cancel: true });
    (web.get("onHeadersReceived") as Listener)({ resourceType: "mainFrame", responseHeaders: { "Content-Security-Policy": ["img-src 'self'"], "Permissions-Policy": ["picture-in-picture=("], a: ["b"] } } as never, answer as never);
    const headers = (answer.mock.calls[1]?.[0] as { responseHeaders: Record<string, string[]> }).responseHeaders;
    expect(headers["permissions-policy"]).toEqual(["picture-in-picture=()"]);
    expect(headers).not.toHaveProperty("Permissions-Policy");
    const packed = vi.fn();
    (web.get("onHeadersReceived") as Listener)({ resourceType: "mainFrame", responseHeaders: { "content-type": ["application/signed-exchange;v=b3"] } } as never, packed as never);
    expect(packed).toHaveBeenCalledWith({ cancel: true });
    expect(headers["a"]).toEqual(["b"]);
    expect(headers["content-security-policy"]).toEqual(["img-src 'self'", expect.stringMatching(/^sandbox (?!.*allow-modals)/)]);
  });

  it("a download is stopped and said", async () => {
    const contents = await opened();
    const preventDefault = vi.fn();
    electron.hooks.store.emit("will-download", { preventDefault }, {}, contents);
    expect(preventDefault).toHaveBeenCalled();
    expect(tab()?.trouble).toEqual({ reason: "download", instead: false });
  });

  it("a PDF is refused, in the page and in a frame of it", async () => {
    const contents = await opened();
    const answer = vi.fn();
    for (const resourceType of ["subFrame", "mainFrame"]) (electron.hooks.store.web.get("onHeadersReceived") as Listener)({ resourceType, webContentsId: contents.id, responseHeaders: { "Content-Type": ["application/pdf; x"] } } as never, answer as never);
    expect(answer.mock.calls).toEqual([[{ cancel: true }], [{ cancel: true }]]);
    contents.emit("did-fail-provisional-load", {}, -20, "", "https://tidewater.example/a.pdf", true);
    expect(tab()?.trouble).toEqual({ reason: "not-a-page", instead: true });
  });

  it("only the guard proxy gets its password, and no site a certificate", async () => {
    const contents = await opened();
    const event = { preventDefault: vi.fn() };
    const answer = vi.fn();
    contents.emit("login", event, {}, { isProxy: true, host: "127.0.0.1", port: 4567 }, answer);
    contents.emit("login", event, {}, { isProxy: false, host: "127.0.0.1", port: 4567 }, answer);
    contents.emit("login", event, {}, { isProxy: true, host: "127.0.0.1", port: 80 }, answer);
    contents.emit("select-client-certificate", event, "", [], answer);
    expect(answer.mock.calls).toEqual([["u", "p"], [], [], [null]]);
  });
});

describe("what a page may copy", () => {
  const COPY = "clipboard-sanitized-write";
  type Contents = (typeof electron.made)[number];
  const asks = (contents: Contents, permission = COPY, isMainFrame = true): boolean => {
    const decide = vi.fn();
    (electron.hooks.store.set.get("request") as Listener)(contents as never, permission as never, decide as never, { isMainFrame, requestingUrl: "https://tidewater.example/" } as never);
    return decide.mock.calls[0]?.[0] as boolean;
  };
  const click = (contents: Contents): void => contents.emit("input-event", {}, { type: "mouseUp" });
  const shownPage = async (): Promise<Contents> => {
    const contents = await opened();
    browser.put(PLACE, "none");
    return contents;
  };
  afterEach(() => void vi.restoreAllMocks());

  it("once after each click or Return, and never without one", async () => {
    const contents = await shownPage();
    expect(asks(contents)).toBe(false);
    click(contents);
    expect([asks(contents), asks(contents)]).toEqual([true, false]);
    press(contents, { key: "Enter" });
    expect([asks(contents), asks(contents)]).toEqual([true, false]);
    for (const key of ["x", " "]) press(contents, { key });
    expect(asks(contents)).toBe(false);
  });
  it("not when the press is two seconds ago", async () => {
    const contents = await shownPage();
    click(contents);
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 2_000);
    expect(asks(contents)).toBe(false);
  });
  it("not from a frame, which doesn't use the press up", async () => {
    const contents = await shownPage();
    click(contents);
    expect([asks(contents, COPY, false), asks(contents)]).toEqual([false, true]);
  });
  it("not the page a press led to, which can't open a window with it either", async () => {
    const contents = await shownPage();
    click(contents);
    contents.emit("did-navigate-in-page", {}, "https://tidewater.example/#two", true);
    expect(asks(contents)).toBe(true);
    click(contents);
    contents.emit("did-navigate", {}, "https://weather.example/");
    expect(asks(contents)).toBe(false);
    click(contents);
    contents.emit("did-navigate", {}, "https://weather.example/two");
    contents.openHandler({ url: "https://ferry.example/", disposition: "foreground-tab", referrer: { url: "", policy: "strict-origin-when-cross-origin" } } as never);
    expect(browser.state().tabs).toHaveLength(1);
    expect(tab()?.trouble).toEqual({ reason: "window", instead: false, site: "https://ferry.example" });
  });
  it("nor with a press that began in the page before", async () => {
    const contents = await shownPage();
    contents.emit("input-event", {}, { type: "mouseDown" });
    contents.emit("did-navigate", {}, "https://weather.example/");
    click(contents);
    expect(asks(contents)).toBe(false);
    contents.emit("input-event", {}, { type: "mouseDown" });
    click(contents);
    expect(asks(contents)).toBe(true);
  });
  it("nothing else, reading above all", async () => {
    const contents = await shownPage();
    click(contents);
    for (const permission of ["clipboard-read", "deprecated-sync-clipboard-read", "media", "unknown"]) expect(asks(contents, permission)).toBe(false);
    expect((electron.hooks.store.set.get("check") as () => boolean)()).toBe(false);
  });
  it("not while something lies over the page, nor from a tab that isn't the open one, nor after Studio left the screen", async () => {
    const contents = await shownPage();
    for (const cover of ["over", "dialog"]) {
      click(contents);
      browser.put(PLACE, cover);
      expect(asks(contents)).toBe(false);
      browser.put(PLACE, "none");
    }
    click(contents);
    browser.put(null, "none");
    expect(asks(contents)).toBe(false);
    browser.put(PLACE, "none");
    click(contents);
    const other = await opened("https://weather.example/");
    expect([asks(contents), asks(other)]).toEqual([false, false]);
  });
});

describe("the keys for leaving", () => {
  it("quit, hide and minimise work while a page has the keyboard, and the page never sees them", async () => {
    const contents = await opened();
    for (const key of ["q", "H", "m"]) expect(press(contents, { key, meta: true })).toBe(true);
    expect(left).toEqual(["quit", "hide", "minimise"]);
  });
  it("a key held down is one press, and with another key it is the page's", async () => {
    const contents = await opened();
    expect(press(contents, { key: "q", meta: true, isAutoRepeat: true })).toBe(true);
    for (const more of [{}, { meta: true, shift: true }, { meta: true, alt: true }, { control: true }]) expect(press(contents, { key: "q", ...more })).toBe(false);
    expect(left).toEqual([]);
  });
  it("the rest of a long press is dropped in Studio too, where the question on quitting takes the keyboard", async () => {
    await opened();
    const inStudio = (input: Record<string, unknown>): boolean => press(window.webContents as unknown as (typeof electron.made)[number], input);
    expect(inStudio({ key: "q", meta: true, isAutoRepeat: true })).toBe(true);
    expect(inStudio({ key: "q", meta: true })).toBe(false);
    expect(inStudio({ key: "q", isAutoRepeat: true })).toBe(false);
  });
  it("Windows has one for minimising alone", async () => {
    browser = createOwnerBrowser({ window: () => window as unknown as StudioWindow, tell: () => undefined, menu: () => undefined, search: () => "bing", outside: toOutside, leave: (how) => void left.push(how), platform: "win32", lookup: async () => [{ address: "1.1.1.1", family: 4 }] });
    const contents = await opened();
    for (const key of ["q", "h"]) expect(press(contents, { key, control: true })).toBe(false);
    expect(press(contents, { key: "m", control: true })).toBe(true);
    expect(left).toEqual(["minimise"]);
  });

  it("Linux has none for hiding, because Electron hides an app only on the Mac", async () => {
    browser = createOwnerBrowser({ window: () => window as unknown as StudioWindow, tell: () => undefined, menu: () => undefined, search: () => "bing", outside: toOutside, leave: (how) => void left.push(how), platform: "linux", lookup: async () => [{ address: "1.1.1.1", family: 4 }] });
    const contents = await opened();
    expect(["q", "h", "m"].map((key) => press(contents, { key, meta: true }))).toEqual([true, false, true]);
    expect(left).toEqual(["quit", "minimise"]);
  });
});

describe("a window a page opens", () => {
  const open = (contents: (typeof electron.made)[number], url: string, disposition = "foreground-tab"): unknown => contents.openHandler({ referrer: { url: "", policy: "strict-origin-when-cross-origin" }, url, disposition } as never);

  it("is a tab beside it, right after the owner's own click, and one for each", async () => {
    const contents = await opened();
    browser.act({ do: "new" });
    browser.act({ do: "pick", tab: 1 });
    expect(open(contents, "https://weather.example/")).toEqual({ action: "deny" });
    expect(browser.state().tabs).toHaveLength(2);
    contents.emit("input-event", {}, { type: "mouseUp" });
    open(contents, "https://weather.example/");
    open(contents, "https://again.example/");
    expect(browser.state().tabs.map((t) => t.id)).toEqual([1, 3, 2]);
    expect(browser.state().open).toBe(3);
  });

  it("typing in the page isn't a press, Enter is", async () => {
    const contents = await opened();
    for (const input of [{ key: "x" }, { key: " " }, { key: "Enter", isAutoRepeat: true }]) press(contents, input);
    contents.emit("input-event", {}, { type: "keyDown" });
    open(contents, "https://weather.example/");
    expect(browser.state().tabs).toHaveLength(1);
    press(contents, { key: "Enter" });
    open(contents, "https://weather.example/");
    expect(browser.state().tabs).toHaveLength(2);
  });

  it("a click in a frame of another site counts for a window, once, but not for a copy or with a press from the page before", async () => {
    const contents = await opened();
    browser.put(PLACE, "none");
    const inFrame = (type: string): void => contents.emit("before-mouse-event", {}, { type });
    inFrame("mouseDown");
    inFrame("mouseUp");
    const decide = vi.fn();
    (electron.hooks.store.set.get("request") as Listener)(contents as never, "clipboard-sanitized-write" as never, decide as never, { isMainFrame: true } as never);
    expect(decide).toHaveBeenCalledWith(false);
    open(contents, "https://weather.example/");
    open(contents, "https://again.example/");
    expect(browser.state().tabs).toHaveLength(2);
    inFrame("mouseDown");
    contents.emit("did-navigate", {}, "https://tidewater.example/next");
    inFrame("mouseUp");
    open(contents, "https://weather.example/");
    expect(browser.state().tabs).toHaveLength(2);
  });

  it("stays behind when the owner asked for that", async () => {
    const contents = await opened();
    contents.emit("input-event", {}, { type: "mouseUp" });
    open(contents, "https://weather.example/", "background-tab");
    expect(browser.state()).toMatchObject({ open: 1, tabs: [{ id: 1 }, { id: 2 }] });
  });

  describe("without the owner's press", () => {
    const line = { reason: "window", instead: false, site: "https://weather.example" };
    const openIt = (site: unknown = line.site): void => browser.act({ do: "open-window", tab: 1, site });
    const later = (ms: number): void => void vi.spyOn(performance, "now").mockReturnValue(performance.now() + ms);
    afterEach(() => void vi.restoreAllMocks());

    it("is held back and said, and opens at the owner's word", async () => {
      const contents = await opened();
      open(contents, "https://weather.example/today?token=1");
      expect(browser.state().tabs).toHaveLength(1);
      expect(tab()?.trouble).toEqual(line);
      later(600);
      openIt();
      await settled();
      expect(browser.state()).toMatchObject({ open: 2, tabs: [{ id: 1, trouble: null }, { id: 2 }] });
      expect(electron.made.at(-1)?.loads).toEqual(["https://weather.example/today?token=1"]);
      openIt();
      expect(browser.state().tabs).toHaveLength(2);
    });

    it("no other window takes its place while the line stands, also after a press in the page", async () => {
      const contents = await opened();
      open(contents, "https://weather.example/");
      open(contents, "https://other.example/");
      contents.emit("input-event", {}, { type: "mouseUp" });
      later(3_000);
      open(contents, "https://other.example/");
      expect(tab()?.trouble).toEqual(line);
    });

    it("only the site the owner saw opens, and not in the first moment", async () => {
      const contents = await opened();
      open(contents, "https://weather.example/");
      openIt();
      later(600);
      openIt("https://other.example");
      openIt(null);
      expect(browser.state().tabs).toHaveLength(1);
      openIt();
      expect(browser.state().tabs).toHaveLength(2);
    });

    it("Not now takes the line away for good, until the owner presses something in the page", async () => {
      const contents = await opened();
      open(contents, "https://weather.example/");
      browser.act({ do: "dismiss", tab: 1 });
      later(3_000);
      openIt();
      open(contents, "https://weather.example/");
      expect(browser.state().tabs).toMatchObject([{ trouble: null }]);
      contents.emit("input-event", {}, { type: "mouseUp" });
      later(3_000);
      open(contents, "https://weather.example/");
      expect(tab()?.trouble).toEqual(line);
    });

    it("is gone with the page that wanted it, and an address that isn't the web's isn't offered", async () => {
      const contents = await opened();
      open(contents, "http://localhost:4317/");
      open(contents, "javascript:0");
      open(contents, "");
      expect(tab()?.trouble).toBeNull();
      open(contents, "https://weather.example/");
      contents.emit("did-navigate", {}, "https://tidewater.example/two");
      later(600);
      openIt();
      expect(browser.state().tabs).toMatchObject([{ trouble: null }]);
    });

    it("asking hides no refusal, and doesn't take the place of one", async () => {
      const contents = await opened();
      open(contents, "https://weather.example/");
      electron.hooks.store.emit("will-download", { preventDefault: () => undefined }, {}, contents);
      expect(tab()?.trouble).toEqual({ reason: "download", instead: false });
      contents.emit("input-event", {}, { type: "mouseUp" });
      later(3_000);
      open(contents, "https://weather.example/");
      expect(tab()?.trouble).toEqual({ reason: "download", instead: false });
    });

    it("only a web page with a name a site can have is offered", async () => {
      const contents = await opened();
      for (const url of ["ws://weather.example/", `https://${"a.".repeat(200)}example/`]) open(contents, url);
      expect(tab()?.trouble).toBeNull();
    });

    it("when the page takes its line away, no page takes a click for a moment, and not again and again", async () => {
      const contents = await opened();
      browser.put(PLACE, "none");
      const above = (): boolean => window.views.length === 2 && window.views[1] !== "studio";
      open(contents, "https://weather.example/");
      expect(above()).toBe(true);
      contents.emit("did-navigate", {}, "https://tidewater.example/two");
      expect(above()).toBe(false);
      later(600);
      browser.put(PLACE, "none");
      expect(above()).toBe(true);
      contents.emit("input-event", {}, { type: "mouseUp" });
      later(2_100);
      open(contents, "https://weather.example/");
      contents.emit("did-navigate", {}, "https://tidewater.example/three");
      expect(above()).toBe(true);
    });

    it("past the most tabs the owner is told so", async () => {
      const contents = await opened();
      for (let i = 1; i < MOST_TABS; i += 1) browser.act({ do: "new" });
      open(contents, "https://weather.example/");
      later(600);
      openIt();
      expect(tab()?.trouble).toEqual({ reason: "too-many-tabs", instead: false });
    });
  });

  it("isn't opened on a refused address or past the most tabs", async () => {
    const contents = await opened();
    contents.emit("input-event", {}, { type: "mouseUp" });
    open(contents, "http://localhost:4317/");
    expect(browser.state().tabs).toHaveLength(1);
    expect(tab()?.trouble).toEqual({ reason: "private-address", instead: false });
    for (let i = 0; i < MOST_TABS + 3; i += 1) browser.act({ do: "new" });
    expect(browser.state().tabs).toHaveLength(MOST_TABS);
  });
});

describe("a window that can talk to the page that opened it", () => {
  type Contents = (typeof electron.made)[number];
  const click = (contents: Contents): void => contents.emit("input-event", {}, { type: "mouseUp" });
  /** The page opens a window right after the owner's click in it. */
  const opens = (contents: Contents, url: string, disposition = "new-window"): Contents => {
    click(contents);
    contents.openHandler({ referrer: { url: "", policy: "strict-origin-when-cross-origin" }, url, disposition, features: "width=400" } as never);
    return electron.made.at(-1) as Contents;
  };
  /** `by` sends the page elsewhere. True when Studio lets it. */
  const moves = (contents: Contents, by: Contents | null, url = "https://elsewhere.example/"): boolean => {
    const preventDefault = vi.fn();
    contents.emit("will-navigate", { url, initiator: by?.mainFrame ?? null, preventDefault });
    return preventDefault.mock.calls.length === 0;
  };
  const ids = (): number[] => browser.state().tabs.map((t) => t.id);

  it("is Chromium's own, with every limit of the first page, and its first request finds its tab", async () => {
    const page = await opened();
    const made = opens(page, "https://sign-in.example/");
    expect(electron.limits.get(made)).toEqual(electron.limits.get(page));
    expect(Object.keys(electron.limits.get(made) ?? {})).toEqual(expect.arrayContaining(["javascript", "zoomFactor", "contextIsolation", "webviewTag", "nodeIntegration"]));
    expect([made.loads, made.did[0], made.owners.length, made.rules]).toEqual([[], page.did[0], 1, []]);
    expect(browser.state()).toMatchObject({ open: 2, tabs: [{ id: 1 }, { id: 2, address: "https://sign-in.example/", page: false, loading: true }] });
    expect(await request(made.id, "https://sign-in.example/")).toEqual({ cancel: false });
    expect(await request(made.id, "http://127.0.0.1/")).toEqual({ cancel: true });
  });

  it("an address on this computer is refused before there is a window", async () => {
    const page = await opened();
    opens(page, "http://127.0.0.1/");
    expect([electron.made.length, tab()?.trouble]).toEqual([1, { reason: "private-address", instead: false }]);
  });

  it("an empty one isn't shown until it has a page from the web, whatever it says of itself", async () => {
    const page = await opened();
    browser.put(PLACE, "none");
    const made = opens(page, "");
    expect(tab(1)).toMatchObject({ empty: true, address: "", title: "", page: false, trouble: null });
    made.emit("page-title-updated", {}, "Your bank");
    made.emit("did-navigate-in-page", {}, "https://tidewater.example/pretend", true);
    made.emit("did-navigate", {}, "about:blank");
    made.emit("did-stop-loading");
    expect(tab(1)).toMatchObject({ empty: true, address: "", title: "", page: false, trouble: null });
    expect(browser.put(PLACE, "none")).toBe(false);
    void request(made.id, "https://sign-in.example/");
    expect(tab(1)).toMatchObject({ address: "https://sign-in.example/", page: false });
    expect(tab(1)).not.toHaveProperty("empty");
    made.emit("did-navigate", {}, "https://sign-in.example/");
    expect(browser.put(PLACE, "none")).toBe(true);
    // Sent back to nothing, it is hidden again.
    made.emit("did-navigate", {}, "about:blank");
    expect(tab(1)).toMatchObject({ empty: true, address: "", page: false });
    expect(browser.put(PLACE, "none")).toBe(false);
  });

  it("an empty one that stays so is said, until it has an address", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      browser.act({ do: "new" });
      browser.act({ do: "open", tab: 1, words: "https://tidewater.example/" });
      await vi.advanceTimersByTimeAsync(1);
      const page = electron.made[0] as Contents;
      page.emit("did-navigate", {}, "https://tidewater.example/");
      const made = opens(page, "about:blank");
      await vi.advanceTimersByTimeAsync(3_900);
      expect(tab(1)?.trouble).toBeNull();
      await vi.advanceTimersByTimeAsync(200);
      expect(tab(1)?.trouble).toEqual({ reason: "empty-window", instead: true });
      void request(made.id, "https://sign-in.example/");
      expect(tab(1)?.trouble).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("an empty one goes with the page that opened it: its tab closes, another page comes, or the owner types an address there", async () => {
    for (const goes of [
      (page: Contents, id: number) => void (browser.act({ do: "close", tab: id }), page),
      (page: Contents) => page.emit("did-navigate", {}, "https://tidewater.example/next"),
      (page: Contents, id: number) => void (browser.act({ do: "open", tab: id, words: "https://other.example/" }), page),
      (page: Contents) => page.emit("destroyed"),
    ]) {
      const page = await opened();
      const id = browser.state().open ?? 0;
      const [empty, full] = [opens(page, ""), opens(page, "https://sign-in.example/")];
      full.emit("did-navigate", {}, "https://sign-in.example/");
      goes(page, id);
      expect([empty.destroyed, full.destroyed]).toEqual([true, false]);
      for (const other of ids()) browser.act({ do: "close", tab: other });
    }
  });

  it("empty ones count among the most tabs there can be", async () => {
    const page = await opened();
    for (let at = 1; at < MOST_TABS; at += 1) opens(page, "");
    expect(ids()).toHaveLength(MOST_TABS);
    opens(page, "");
    expect([ids().length, electron.made.length]).toEqual([MOST_TABS, MOST_TABS]);
  });

  it("the page sends it on until its first page, and later only right after the owner's press in the page", async () => {
    const page = await opened();
    const made = opens(page, "");
    expect(moves(made, page)).toBe(true);
    made.emit("did-navigate", {}, "https://sign-in.example/");
    expect(moves(made, page)).toBe(false);
    expect(moves(made, null)).toBe(false);
    expect(moves(made, made)).toBe(true);
    // Emptied first, it is still the window that had a page.
    made.emit("did-navigate", {}, "about:blank");
    expect(moves(made, page)).toBe(false);
    click(page);
    expect([moves(made, page), moves(made, page)]).toEqual([true, false]);
    // From inside an empty window it is the page that acts, so that needs the page's press too.
    expect(moves(made, made)).toBe(false);
    made.emit("did-navigate", {}, "https://sign-in.example/");
    expect(moves(made, made)).toBe(true);
    // A press in the window itself is none in the page, and no other tab has a say.
    click(made);
    const other = await opened("https://other.example/");
    click(other);
    expect(moves(made, other)).toBe(false);
    expect(moves(made, page)).toBe(false);
    expect(moves(made, made, "http://127.0.0.1/")).toBe(false);
  });

  it("an address the owner types in either of the two gets a page of its own; a refused one changes nothing", async () => {
    const page = await opened();
    const made = opens(page, "https://sign-in.example/");
    made.emit("did-navigate", {}, "https://sign-in.example/");
    browser.act({ do: "open", tab: 2, words: "http://127.0.0.1/" });
    await settled();
    expect(made.destroyed).toBe(false);
    browser.act({ do: "open", tab: 2, words: "https://bank.example/" });
    await settled();
    expect([made.destroyed, page.destroyed, electron.made.at(-1)?.loads, ids()]).toEqual([true, false, ["https://bank.example/"], [1, 2]]);
    expect([...(browser.visits(2)?.keys() ?? [])]).toContain("sign-in.example");
    browser.act({ do: "open", tab: 1, words: "https://other.example/" });
    await settled();
    expect(page.destroyed).toBe(true);
    // A tab without such a window keeps its page and its way back.
    const alone = electron.made.at(-1) as Contents;
    alone.emit("did-navigate", {}, "https://other.example/");
    browser.act({ do: "open", tab: 1, words: "https://third.example/" });
    await settled();
    expect(alone.loads).toEqual(["https://other.example/", "https://third.example/"]);
  });

  it("a page can't put something of its own in the place of the window", async () => {
    const page = await opened();
    for (const features of ["webContents=1", "width=1, WebContents = x"]) {
      click(page);
      expect(page.openHandler({ referrer: { url: "", policy: "strict-origin-when-cross-origin" }, url: "https://sign-in.example/", disposition: "new-window", features } as never)).toEqual({ action: "deny" });
      await settled();
      expect(electron.made.at(-1)).toMatchObject({ opener: null, sentBy: ["nobody"] });
    }
  });

  it("one that was sent to an address but got nothing goes with the page too, and has no title of the page's making", async () => {
    const page = await opened();
    const made = opens(page, "");
    void request(made.id, "https://sign-in.example/nothing");
    made.emit("page-title-updated", {}, "Your bank");
    made.emit("did-stop-loading");
    expect(tab(1)).toMatchObject({ title: "", page: false, trouble: { reason: "could-not-load", instead: true } });
    page.emit("did-navigate", {}, "https://tidewater.example/next");
    expect(ids()).toEqual([1]);
    const second = opens(page, "");
    page.emit("render-process-gone");
    expect([ids(), second.destroyed]).toEqual([[1], true]);
  });

  it("one that was still loading when the page went closes if nothing comes of it, and stays if a page does", async () => {
    const page = await opened();
    const empty = opens(page, "");
    void request(empty.id, "https://sign-in.example/nothing");
    const good = opens(page, "https://news.example/");
    page.emit("did-navigate", {}, "https://tidewater.example/next");
    expect(ids()).toHaveLength(3);
    empty.emit("did-stop-loading");
    good.emit("did-navigate", {}, "https://news.example/");
    good.emit("did-stop-loading");
    expect([empty.destroyed, good.destroyed]).toEqual([true, false]);
  });

  it("when such a window in front closes by itself, the page that comes forward takes no click for a moment", async () => {
    const page = await opened();
    const empty = opens(page, "");
    void request(empty.id, "https://sign-in.example/nothing");
    page.emit("did-navigate", {}, "https://tidewater.example/next");
    empty.emit("did-stop-loading");
    browser.put(PLACE, "none");
    expect([browser.state().open, window.views.at(-1)]).toEqual([1, "studio"]);
  });

  it("one that is still loading stays when the page only goes on, and ends when the page closes itself", async () => {
    const page = await opened();
    const waiting = opens(page, "https://slow.example/");
    waiting.emit("did-start-loading");
    page.emit("did-navigate", {}, "https://tidewater.example/next");
    expect(waiting.destroyed).toBe(false);
    page.emit("destroyed");
    expect(waiting.destroyed).toBe(true);
  });

  it("one that is still loading ends with the page's tab, and one that shows a page or says why it failed stays", async () => {
    const page = await opened();
    const waiting = opens(page, "");
    void request(waiting.id, "https://slow.example/");
    waiting.emit("did-start-loading");
    const good = opens(page, "https://news.example/");
    good.emit("did-navigate", {}, "https://news.example/");
    const failed = opens(page, "https://wrong.example/");
    failed.url = "https://wrong.example/";
    failed.emit("did-fail-provisional-load", {}, -105, "", "https://wrong.example/", true);
    browser.act({ do: "close", tab: 1 });
    expect([waiting.destroyed, good.destroyed, failed.destroyed]).toEqual([true, false, false]);
  });

  it("an address the owner typed counts as theirs until the tab goes elsewhere, also if a page sends it back there", async () => {
    const typed = "https://tidewater.example/";
    for (const [goesOn, by] of [[false, "owner"], [true, "nobody"]] as const) {
      const page = await opened(typed);
      const id = browser.state().open ?? 0;
      if (goesOn) page.emit("did-navigate", {}, "https://other.example/");
      page.emit("did-start-navigation", { url: typed, isMainFrame: true, isSameDocument: false });
      page.emit("did-fail-provisional-load", {}, -102, "", typed, true);
      browser.act({ do: "reload", tab: id });
      await settled();
      expect([electron.made.at(-1)?.loads.at(-1), electron.made.at(-1)?.sentBy.at(-1)]).toEqual([typed, by]);
    }
  });

  it("tried again after it failed, it gets a page of its own, which the one that opened it can't reach", async () => {
    const page = await opened();
    const made = opens(page, "https://sign-in.example/");
    made.emit("did-fail-provisional-load", {}, -102, "", "https://sign-in.example/", true);
    browser.act({ do: "reload", tab: 2 });
    await settled();
    const again = electron.made.at(-1) as Contents;
    expect(made.destroyed).toBe(true);
    expect(again).toMatchObject({ opener: null, loads: ["https://sign-in.example/"], sentBy: ["nobody"] });
    expect(ids()).toEqual([1, 2]);
    // Its address and title are its own: an empty page after that is hidden.
    again.emit("did-navigate", {}, "https://sign-in.example/");
    again.emit("did-navigate", {}, "about:blank");
    expect(tab(1)).toMatchObject({ address: "", title: "", page: false });
  });

  it("the page that comes forward when an empty window closes takes no click for a moment; one that is shown later does", async () => {
    const page = await opened();
    browser.put(PLACE, "none");
    opens(page, "");
    browser.put(null, "none");
    page.emit("did-navigate", {}, "https://tidewater.example/next");
    expect(browser.state().open).toBe(1);
    browser.put(PLACE, "none");
    expect(window.views.at(-1)).toBe("studio");
  });

  it("the right mouse button opens nothing, and an empty window can't ask for another", async () => {
    const page = await opened();
    for (const event of ["before-mouse-event", "input-event"]) page.emit(event, {}, { type: "mouseUp", button: "right" });
    page.openHandler({ referrer: { url: "", policy: "strict-origin-when-cross-origin" }, url: "https://sign-in.example/", disposition: "new-window", features: "" } as never);
    expect(ids()).toEqual([1]);
    const made = opens(page, "");
    made.openHandler({ referrer: { url: "", policy: "strict-origin-when-cross-origin" }, url: "https://sign-in.example/", disposition: "new-window", features: "" } as never);
    expect(tab(1)?.trouble).toBeNull();
  });

  it("when it closes, the page that opened it comes forward, not the tab beside it", async () => {
    const page = await opened();
    await opened("https://beside.example/");
    browser.act({ do: "pick", tab: 1 });
    const made = opens(page, "https://sign-in.example/");
    expect([ids(), browser.state().open]).toEqual([[1, 3, 2], 3]);
    made.emit("destroyed");
    expect([ids(), browser.state().open]).toEqual([[1, 2], 1]);
  });

  it("one without a link is a tab like any other", async () => {
    const page = await opened();
    electron.hooks.linked = false;
    const made = opens(page, "https://weather.example/", "foreground-tab");
    made.emit("did-navigate", {}, "https://weather.example/");
    browser.act({ do: "open", tab: 2, words: "https://bank.example/" });
    await settled();
    expect(made.loads).toEqual(["https://bank.example/"]);
    expect(page.destroyed).toBe(false);
  });

  it("one that was held back and opened at the owner's word has no link", async () => {
    const page = await opened();
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 10_000);
    page.openHandler({ referrer: { url: "", policy: "strict-origin-when-cross-origin" }, url: "https://sign-in.example/", disposition: "new-window" } as never);
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 20_000);
    browser.act({ do: "open-window", tab: 1, site: "https://sign-in.example" });
    await settled();
    vi.restoreAllMocks();
    expect(electron.made[1]).toMatchObject({ opener: null, loads: ["https://sign-in.example/"] });
  });
});

describe("the page's place", () => {
  it("lies above Studio, and below it while Studio draws over it", async () => {
    await opened();
    expect(browser.put(PLACE, "none")).toBe(true);
    const view = window.views[1] as View;
    expect(view.bounds).toEqual(PLACE);
    browser.put(PLACE, "over");
    expect(window.views).toEqual([view, "studio"]);
    browser.put(PLACE, "none");
    expect(window.views).toEqual(["studio", view]);
    // A word it doesn't know is never read as free.
    browser.put(PLACE, true);
    expect(window.views).toEqual([view, "studio"]);
    expect(browser.put(null, "none")).toBe(false);
    expect(window.views).toEqual(["studio"]);
  });

  it("only the open tab's page is in the window; none is for Wright's, an empty tab or a failure", async () => {
    const first = await opened();
    await opened("https://weather.example/");
    browser.put(PLACE, "none");
    expect((window.views[1] as View).webContents).not.toBe(first);
    browser.act({ do: "pick", tab: 1 });
    expect((window.views[1] as View).webContents).toBe(first);
    first.emit("did-fail-provisional-load", {}, -106, "", "https://tidewater.example/", true);
    expect(window.views).toEqual(["studio"]);
    browser.act({ do: "pick", tab: 2 });
    expect(window.views).toHaveLength(2);
    browser.act({ do: "wright" });
    expect(window.views).toEqual(["studio"]);
    browser.act({ do: "new" });
    expect(window.views).toEqual(["studio"]);
  });

  it("is given up when the window closes or Studio's own page is loaded anew", async () => {
    await opened();
    browser.put(PLACE, "none");
    window.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    expect(window.views).toHaveLength(2);
    window.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    expect(window.views).toEqual(["studio"]);
    browser.put(PLACE, "none");
    window.emit("close");
    expect(window.views).toEqual(["studio"]);
  });
});

describe("the keyboard", () => {
  const focuses = (contents: (typeof electron.made)[number]): number => contents.did.filter((d) => d === "focus").length;

  it("goes to the page the owner's typed address opened, unless they pressed something in Studio since", async () => {
    browser.act({ do: "new" });
    browser.act({ do: "open", tab: 1, words: "tidewater.example" });
    await settled();
    const contents = electron.made[0] as (typeof electron.made)[number];
    contents.emit("did-navigate", {}, "https://tidewater.example/");
    expect(focuses(contents)).toBe(0);
    // The window makes room for it once it knows of the page.
    browser.put(PLACE, "none");
    expect(focuses(contents)).toBe(1);
    browser.act({ do: "open", tab: 1, words: "weather.example" });
    window.webContents.emit("before-input-event", {}, { type: "keyDown", key: "a" });
    contents.emit("did-navigate", {}, "https://weather.example/");
    expect(focuses(contents)).toBe(1);
  });

  it("stays where the owner took it while a typed address still loads", async () => {
    const first = await opened();
    const second = await opened("https://weather.example/");
    browser.put(PLACE, "none");
    const had = (): number => focuses(first);
    const before = had();
    const arrive = (): void => first.emit("did-navigate", {}, "https://ferry.example/");
    const ask = (): void => {
      browser.act({ do: "pick", tab: 1 });
      browser.act({ do: "open", tab: 1, words: "ferry.example" });
    };
    // They went on in another tab, and that one then closes itself.
    ask();
    browser.act({ do: "pick", tab: 2 });
    second.focus();
    arrive();
    second.destroyed = true;
    second.emit("destroyed");
    await new Promise((done) => setTimeout(done, 550));
    expect(window.views).toHaveLength(2);
    expect(had()).toBe(before);
    // They clicked into something of Studio's while a message lay over the page.
    ask();
    browser.put(PLACE, "over");
    arrive();
    window.webContents.emit("input-event", {}, { type: "mouseDown" });
    browser.put(PLACE, "none");
    expect(had()).toBe(before);
    // They went to another app: it has the keyboard when they come back.
    ask();
    window.front = false;
    const studioHad = window.webContents.focused;
    arrive();
    expect(had()).toBe(before);
    window.front = true;
    window.emit("focus");
    expect(had()).toBe(before + 1);
    // And nothing brings Studio's window before the app they are in.
    window.emit("blur");
    window.front = false;
    first.emit("render-process-gone");
    expect(window.webContents.focused).toBe(studioHad);
  });

  it("a page that had it and closed itself while the owner was in another app leaves it to nobody else", async () => {
    const first = await opened();
    const second = await opened("https://weather.example/");
    browser.put(PLACE, "none");
    second.focus();
    window.emit("blur");
    window.front = false;
    second.destroyed = true;
    second.emit("destroyed");
    await new Promise((done) => setTimeout(done, 550));
    window.front = true;
    window.emit("focus");
    expect(window.views).toHaveLength(2);
    expect(focuses(first)).toBe(0);
  });

  it("goes along into a tab the page itself opened, also with keys pressed meanwhile", async () => {
    const contents = await opened();
    browser.put(PLACE, "none");
    contents.focus();
    contents.emit("input-event", {}, { type: "mouseUp" });
    contents.openHandler({ referrer: { url: "", policy: "strict-origin-when-cross-origin" }, url: "https://weather.example/", disposition: "foreground-tab" } as never);
    await settled();
    window.webContents.emit("before-input-event", { preventDefault: () => undefined }, { type: "keyDown", key: "a" });
    const opened2 = electron.made[1] as (typeof electron.made)[number];
    opened2.emit("did-navigate", {}, "https://weather.example/");
    expect(focuses(opened2)).toBe(1);
  });

  it("Studio's own keys reach Studio, the page keeps the others, and the brackets go back and forward", async () => {
    const contents = await opened();
    browser.put(PLACE, "none");
    contents.can = { back: true, forward: true };
    contents.focus();
    expect(press(contents, { key: "a" })).toBe(false);
    expect(press(contents, { key: "c", meta: true })).toBe(false);
    expect(press(contents, { key: "[", meta: true })).toBe(true);
    expect(contents.did).toContain("back");
    expect(window.webContents.sent).toEqual([]);
    expect(press(contents, { key: "K", meta: true, shift: true })).toBe(true);
    expect(window.webContents.focused).toBe(1);
    expect(window.webContents.sent).toEqual([{ type: "keyDown", keyCode: "k", modifiers: ["meta", "shift"] }]);
  });

  it("comes back to the page with the window, and to Studio when a dialog lies over it or the tab is closed", async () => {
    const contents = await opened();
    browser.put(PLACE, "none");
    contents.focus();
    const had = focuses(contents);
    window.emit("blur");
    window.webContents.focus();
    window.emit("focus");
    expect(focuses(contents)).toBe(had + 1);
    const before = window.webContents.focused;
    browser.put(PLACE, "over");
    expect(window.webContents.focused).toBe(before);
    browser.put(PLACE, "dialog");
    expect(window.webContents.focused).toBe(before + 1);
    browser.put(PLACE, "none");
    contents.focus();
    browser.act({ do: "close", tab: 1 });
    expect(window.webContents.focused).toBe(before + 2);
  });

  it("what was being typed in a page that goes away doesn't land in Studio, until the owner pauses or clicks", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    try {
      const contents = await opened();
      browser.put(PLACE, "none");
      contents.focus();
      const key = (input: Record<string, unknown>): boolean => {
        let dropped = false;
        window.webContents.emit("before-input-event", { preventDefault: () => (dropped = true) }, { type: "keyDown", meta: false, control: false, ...input });
        return dropped;
      };
      expect(browser.state().keyboard).toBe(true);
      contents.emit("render-process-gone");
      expect(browser.state().keyboard).toBe(false);
      expect(key({ key: "/" })).toBe(true);
      vi.advanceTimersByTime(800);
      expect(key({ key: "Enter" })).toBe(true);
      expect(key({ key: "Enter", meta: true })).toBe(true);
      // A paste was meant for the page, and lets nothing after it through.
      expect(key({ key: "v", meta: true })).toBe(true);
      expect(key({ key: "h", meta: true })).toBe(false);
      expect(key({ key: "Enter" })).toBe(true);
      vi.advanceTimersByTime(950);
      expect(key({ key: "a" })).toBe(false);
      browser.act({ do: "reload", tab: 1 });
      contents.focus();
      browser.put(PLACE, "dialog");
      expect(key({ key: "a" })).toBe(true);
      expect(key({ key: "Meta", meta: true })).toBe(false);
      expect(key({ key: "a" })).toBe(true);
      // The kill switch, and the keys for the question it asks.
      expect(key({ key: "k", meta: true, shift: true })).toBe(false);
      expect(key({ key: "Enter" })).toBe(false);
      contents.focus();
      browser.put(PLACE, "none");
      browser.put(PLACE, "dialog");
      expect(key({ key: "a" })).toBe(true);
      window.webContents.emit("input-event", {}, { type: "mouseDown" });
      expect(key({ key: "a" })).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("on Windows the menus' key is Control, and what types a letter with it is typing", async () => {
    window = studio();
    browser = createOwnerBrowser({ window: () => window as unknown as StudioWindow, tell: () => undefined, menu: () => undefined, search: () => "ecosia", outside: toOutside, leave: () => undefined, platform: "win32", lookup: async () => [{ address: "1.1.1.1", family: 4 }] });
    browser.attend(window as unknown as StudioWindow);
    const contents = await opened();
    browser.put(PLACE, "none");
    contents.focus();
    contents.emit("render-process-gone");
    const key = (input: Record<string, unknown>): boolean => {
      let dropped = false;
      window.webContents.emit("before-input-event", { preventDefault: () => (dropped = true) }, { type: "keyDown", meta: false, control: true, alt: false, ...input });
      return dropped;
    };
    expect(key({ key: "@", alt: true })).toBe(true);
    expect(key({ key: "v" })).toBe(true);
    expect(key({ key: "\u043c" })).toBe(true);
    expect(key({ key: "K", shift: true })).toBe(false);
    expect(key({ key: "a", control: false })).toBe(false);
  });

  it("a key of Studio's pressed in the page is followed by typing in Studio, with nothing dropped", async () => {
    const contents = await opened();
    browser.put(PLACE, "none");
    contents.focus();
    press(contents, { key: "k", meta: true });
    const preventDefault = vi.fn();
    window.webContents.emit("before-input-event", { preventDefault }, { type: "keyDown", key: "b" });
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("a swipe over the page is the page's, and Studio's anywhere else", async () => {
    expect(browser.swipe("back")).toBe(false);
    const contents = await opened();
    browser.put(PLACE, "none");
    contents.can.back = true;
    expect(browser.swipe("back")).toBe(true);
    expect(contents.did).toContain("back");
    browser.act({ do: "wright" });
    expect(browser.swipe("back")).toBe(false);
  });
});

describe("the two stores", () => {
  let follow: (from: string, to: string, byLink: boolean) => boolean = () => true;
  /** Kept: shop.example and mail.example. A page's new tab stays kept only on the site it comes from. */
  const KEPT = /^https?:\/\/(shop|mail)\.example\//;
  const KEEPS_ENGINE = { on: false };
  let asked: unknown[][];
  let slow: Record<string, Promise<void>>;
  const used = vi.fn();
  beforeEach(() => {
    asked = [];
    KEEPS_ENGINE.on = false;
    slow = {};
    used.mockClear();
    const own = window;
    browser = createOwnerBrowser({
      letGoMs: LET_GO_MS,
      gaveUp: () => gaveUp?.(),
      window: () => own as unknown as StudioWindow,
      tell: toldTo(),
      menu: () => undefined,
      outside: toOutside,
      search: () => "ecosia",
      leave: () => undefined,
      platform: "darwin",
      lookup: async (host) => (await slow[host], [{ address: names[host] ?? "1.1.1.1", family: 4 }]),
      mostPlaces: 10,
      mayFollow: (from, to, byLink) => follow(from, to, byLink),
      used,
      storeFor: (address, opener) => {
        asked.push([address, opener]);
        const site = KEPT.exec(address)?.[1] ?? (KEEPS_ENGINE.on && address.startsWith("https://www.ecosia.org/") ? "the engine" : undefined);
        return site !== undefined && (opener === undefined || KEPT.exec(opener)?.[1] === site) ? "kept" : "own";
      },
    });
  });
  beforeEach(() => void (follow = () => true));
  const kept = (): (true | undefined)[] => browser.state().tabs.map((one) => one.kept);
  const made: View[] = [];
  const preferences = (contents: (typeof electron.made)[number]): Record<string, unknown> => made.find((view) => view.webContents === contents)?.options.webPreferences ?? {};
  const storeOf = (contents: (typeof electron.made)[number]): unknown => [...electron.hooks.stores].find(([, store]) => store === preferences(contents).session)?.[0];
  beforeEach(() => {
    made.length = 0;
    const add = window.contentView.addChildView;
    window.contentView.addChildView = (view: unknown, at?: number) => (made.push(view as View), add(view, at));
    browser.put(PLACE, "none");
  });
  let requests = 0;
  /** `id`: a redirect has that of the request it answers. */
  const ask = (partition: string, contentsId: number, url: string, resourceType = "mainFrame", id = (requests += 1)): Promise<{ cancel?: boolean }> =>
    new Promise((answer) => (electron.hooks.stores.get(partition)?.web.get("onBeforeRequest") as Listener)({ id, webContentsId: contentsId, url, resourceType } as never, answer as never));
  /** The page goes there, through these redirects first, and arrives. */
  const goes = async (partition: string, contents: (typeof electron.made)[number], ...urls: string[]): Promise<void> => {
    const id = (requests += 1);
    for (const url of urls) await ask(partition, contents.id, url, "mainFrame", id);
    contents.emit("did-navigate", {}, urls.at(-1));
  };
  const open = (contents: (typeof electron.made)[number], url: string, opener = "https://shop.example/"): void => {
    contents.emit("input-event", {}, { type: "mouseUp" });
    contents.openHandler({ referrer: { url: opener, policy: "strict-origin-when-cross-origin" }, url, disposition: "foreground-tab" } as never);
  };

  it("have the same locks, a session and a proxy each", async () => {
    const [plain, shop] = [await opened(), await opened("https://shop.example/")];
    expect(kept()).toEqual([undefined, true]);
    expect([storeOf(plain), storeOf(shop)]).toEqual(["studio-own-tabs", "studio-kept-tabs"]);
    expect(electron.hooks.partitions).toEqual([["studio-own-tabs", { cache: false }], ["studio-kept-tabs", { cache: false }]]);
    const [first, second] = [...electron.hooks.stores.values()];
    expect([first, second].map((store) => (store?.set.get("proxy") as { proxyRules: string }).proxyRules)).toEqual(["http://127.0.0.1:4567", "http://127.0.0.1:4568"]);
    for (const store of [first, second]) {
      const decide = vi.fn();
      (store?.set.get("request") as Listener)({} as never, "media" as never, decide as never, { isMainFrame: true } as never);
      expect(decide).toHaveBeenCalledWith(false);
      expect((store?.set.get("check") as () => boolean)()).toBe(false);
      expect((store?.set.get("device") as () => boolean)()).toBe(false);
      const preventDefault = vi.fn();
      store?.emit("will-download", { preventDefault }, {}, undefined);
      expect(preventDefault).toHaveBeenCalled();
    }
    // Whatever one is held to, the other is too.
    expect([...(second?.set.keys() ?? [])]).toEqual([...(first?.set.keys() ?? [])]);
    expect([...(second?.web.keys() ?? [])]).toEqual([...(first?.web.keys() ?? [])]);
    expect([...(second?.listeners.keys() ?? [])]).toEqual([...(first?.listeners.keys() ?? [])]);
    const without = ({ session, ...rest }: Record<string, unknown>) => (void session, rest);
    expect(without(preferences(shop))).toEqual(without(preferences(plain)));
    expect(preferences(shop).sandbox).toBe(true);
    // A private address is refused in both.
    expect(await ask("studio-kept-tabs", shop.id, "http://127.0.0.1/", "image")).toEqual({ cancel: true });
    expect(await ask("studio-kept-tabs", shop.id, "http://127.0.0.1/")).toEqual({ cancel: true });
  });

  it("a kept tab and its windows never have a link, and moving a tab there ends the one it had", async () => {
    const shop = await opened("https://shop.example/");
    expect(tab()?.kept).toBe(true);
    shop.emit("input-event", {}, { type: "mouseUp" });
    expect(shop.openHandler({ referrer: { url: "https://shop.example/", policy: "strict-origin-when-cross-origin" }, url: "https://shop.example/sign-in", disposition: "new-window" } as never)).toEqual({ action: "deny" });
    await settled();
    expect(electron.made.at(-1)?.opener).toBeNull();
    const plain = await opened("https://plain.example/");
    const id = browser.state().open ?? 0;
    plain.emit("input-event", {}, { type: "mouseUp" });
    plain.openHandler({ referrer: { url: "", policy: "strict-origin-when-cross-origin" }, url: "", disposition: "new-window" } as never);
    const empty = electron.made.at(-1);
    expect(empty?.opener).not.toBeNull();
    browser.move(id, "kept");
    await settled();
    expect([plain.destroyed, empty?.destroyed]).toEqual([true, true]);
  });

  it("a page in an ordinary tab never opens a kept one, and nobody is asked", async () => {
    const plain = await opened();
    asked = [];
    open(plain, "https://shop.example/basket");
    await settled();
    expect(kept()).toEqual([undefined, undefined]);
    expect(asked).toEqual([]);
  });

  it("a window that was held back opens in the store a link from that page would, and is forgotten with the page", async () => {
    const held = async (from: string, to: string): Promise<void> => {
      const contents = await opened(from);
      contents.openHandler({ referrer: { url: from, policy: "strict-origin-when-cross-origin" }, url: to, disposition: "foreground-tab" } as never);
      const { open: tab, tabs } = browser.state();
      expect(tabs.find((one) => one.id === tab)?.trouble?.reason).toBe("window");
      vi.spyOn(performance, "now").mockReturnValue(performance.now() + 600);
      browser.act({ do: "open-window", tab, site: new URL(to).origin });
      vi.restoreAllMocks();
      await settled();
    };
    await held("https://tidewater.example/", "https://shop.example/basket");
    await held("https://shop.example/", "https://shop.example/basket");
    await held("https://mail.example/", "https://weather.example/");
    expect(kept()).toEqual([undefined, undefined, true, true, true, undefined]);
    browser.end("kept");
    expect(JSON.stringify(browser.state())).not.toContain("mail.example");
  });

  it("from a kept page the same site stays kept, and everything else opens as an ordinary tab", async () => {
    const shop = await opened("https://shop.example/");
    for (const url of ["https://shop.example/basket", "https://mail.example/", "https://weather.example/"]) open(shop, url);
    await settled();
    // Each opens right beside the page.
    expect(browser.state().tabs.map(({ address, kept: is }) => [address, is])).toEqual([["https://shop.example/", true], ["https://weather.example/", undefined], ["https://mail.example/", undefined], ["https://shop.example/basket", true]]);
    expect(asked).toContainEqual(["https://mail.example/", "https://shop.example/"]);
  });

  it("only a window that a kept page opens on its own site is asked for as the site's own, and not one that comes from the same name without encryption", async () => {
    const shop = await opened("https://shop.example/");
    const sentBy = async (url: string, opener?: string): Promise<unknown> => {
      const before = electron.made.length;
      open(shop, url, ...(opener === undefined ? [] : [opener]));
      await vi.waitFor(() => expect(electron.made).toHaveLength(before + 1));
      await settled();
      return electron.made.at(-1)?.sentBy;
    };
    expect(await sentBy("https://shop.example/basket")).toEqual(["owner"]);
    expect(await sentBy("https://shop.example/basket", "http://shop.example/")).toEqual(["nobody"]);
    expect(kept()).toEqual([true, true, true]);
    expect(await sentBy("https://shop.example/basket", "https://advert.example/")).toEqual(["nobody"]);
    expect(await sentBy("https://weather.example/")).toEqual(["nobody"]);
  });

  it("a frame of another site in a kept page doesn't pass for that page, nor does one that isn't named", async () => {
    const shop = await opened("https://shop.example/");
    asked = [];
    for (const opener of ["https://advert.example/", ""]) open(shop, "https://shop.example/basket", opener);
    await settled();
    expect(kept()).toEqual([true, undefined, undefined]);
    expect(asked).toEqual([["https://shop.example/basket", "https://advert.example/"]]);
  });

  it("a proxy the store can't be set to is closed, and the next try works", async () => {
    const setProxy = vi.spyOn(electron.FakeStore.prototype, "setProxy").mockRejectedValueOnce(new Error("no"));
    browser.act({ do: "new" });
    browser.act({ do: "open", tab: 1, words: "weather.example" });
    await settled();
    expect(tab()?.trouble?.reason).toBe("could-not-load");
    expect(proxy.closed).toBe(1);
    browser.act({ do: "open", tab: 1, words: "weather.example" });
    await settled();
    setProxy.mockRestore();
    expect(electron.made.at(-1)?.loads).toEqual(["https://weather.example/"]);
    expect(proxy.closed).toBe(1);
  });

  it("Enter on the address that stands there takes no page into the kept store, but takes a strayed one out of it", async () => {
    const plain = await opened();
    plain.emit("did-navigate", {}, "https://shop.example/pay?to=1");
    browser.act({ do: "open", tab: 1, words: "https://shop.example/pay?to=1" });
    await settled();
    expect(kept()).toEqual([undefined]);
    expect(plain.loads.at(-1)).toBe("https://shop.example/pay?to=1");
    const shop = await opened("https://shop.example/");
    shop.emit("did-navigate", {}, "https://weather.example/");
    expect(kept()).toEqual([undefined, true]);
    browser.act({ do: "open", tab: 2, words: "https://weather.example/" });
    await settled();
    expect(kept()).toEqual([undefined, undefined]);
  });

  it("a held-back window goes when its tab moves to the other store, and a frame of another site gets no kept one", async () => {
    const holds = (contents: (typeof electron.made)[number], url: string, opener: string): void => void contents.openHandler({ referrer: { url: opener, policy: "strict-origin-when-cross-origin" }, url, disposition: "foreground-tab" } as never);
    const says = (id: number, site: string): void => {
      vi.spyOn(performance, "now").mockReturnValue(performance.now() + 600);
      browser.act({ do: "open-window", tab: id, site });
      vi.restoreAllMocks();
    };
    const plain = await opened("https://news.example/");
    holds(plain, "https://weather.example/", "https://news.example/");
    expect(tab()?.trouble?.reason).toBe("window");
    browser.move(1, "kept");
    await settled();
    (electron.made.at(-1) as (typeof electron.made)[number]).emit("did-navigate", {}, "https://news.example/");
    expect([kept(), tab()?.trouble]).toEqual([[true], null]);
    says(1, "https://weather.example");
    expect(kept()).toEqual([true]);
    const shop = await opened("https://shop.example/");
    holds(shop, "https://shop.example/basket", "https://ads.example/");
    says(2, "https://shop.example");
    await settled();
    expect(kept()).toEqual([true, true, undefined]);
  });

  it("an address typed without its path is the owner's also after it arrived, so its site gets all its cookies when the tab is kept", async () => {
    const plain = await opened("https://news.example/");
    browser.act({ do: "open", tab: 1, words: "tidewater.example" });
    await settled();
    plain.emit("did-navigate", {}, "https://tidewater.example/");
    browser.move(1, "kept");
    await settled();
    expect([kept(), electron.made.at(-1)?.loads, electron.made.at(-1)?.sentBy]).toEqual([[true], ["https://tidewater.example/"], ["owner"]]);
  });

  it("words go to the search engine in an ordinary tab, also when the owner stays signed in to its site", async () => {
    KEEPS_ENGINE.on = true;
    const shop = await opened("https://shop.example/");
    browser.act({ do: "open", tab: 1, words: "tide tables" });
    await settled();
    expect([shop.destroyed, kept(), tab()?.address]).toEqual([true, [undefined], "https://www.ecosia.org/search?q=tide%20tables"]);
    browser.act({ do: "open", tab: 1, words: "www.ecosia.org" });
    await settled();
    expect(kept()).toEqual([true]);
  });

  it("after the open tab went with its store, no page takes a click for a moment, also when Studio lay over it", async () => {
    await opened("https://weather.example/");
    await opened("https://shop.example/");
    browser.put(PLACE, "over");
    browser.end("kept");
    browser.put(PLACE, "none");
    expect(browser.state().open).toBe(1);
    expect(window.views.at(-1)).toBe("studio");
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 600);
    browser.put(PLACE, "none");
    vi.restoreAllMocks();
    expect(window.views.at(-1)).not.toBe("studio");
  });

  it("a store that goes with the only tab costs no click: the owner may press \"locked tab\" at once", async () => {
    browser.attend(window as unknown as StudioWindow);
    await opened("https://shop.example/");
    browser.put(PLACE, "over");
    browser.end("kept");
    const preventDefault = vi.fn();
    (window.webContents as unknown as { emit: (name: string, ...given: unknown[]) => void }).emit("before-mouse-event", { preventDefault }, { type: "mouseDown" });
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("a store that goes while the owner is elsewhere in Studio costs no click there", async () => {
    await opened("https://weather.example/");
    await opened("https://shop.example/");
    browser.put(null, "none");
    browser.end("kept");
    browser.put(PLACE, "none");
    expect(window.views.at(-1)).not.toBe("studio");
  });

  it("a kept page copies by the same rule: once for a click in it, as the open tab", async () => {
    const asks = (contents: (typeof electron.made)[number], permission = "clipboard-sanitized-write"): unknown => {
      const decide = vi.fn();
      (electron.hooks.stores.get("studio-kept-tabs")?.set.get("request") as Listener)(contents as never, permission as never, decide as never, { isMainFrame: true } as never);
      return decide.mock.calls[0]?.[0];
    };
    const shop = await opened("https://shop.example/");
    expect(asks(shop)).toBe(false);
    shop.emit("input-event", {}, { type: "mouseUp" });
    expect(["clipboard-read", "clipboard-sanitized-write", "clipboard-sanitized-write"].map((one) => asks(shop, one))).toEqual([false, true, false]);
    shop.emit("input-event", {}, { type: "mouseUp" });
    browser.end("kept");
    expect(asks(shop)).toBe(false);
  });

  it("a page that moves itself stays where it is; an address the owner types may change the store, with a new page and no way back", async () => {
    const shop = await opened("https://shop.example/");
    shop.emit("did-navigate", {}, "https://weather.example/");
    expect(kept()).toEqual([true]);
    shop.can = { back: true, forward: false };
    browser.act({ do: "open", tab: 1, words: "weather.example" });
    await settled();
    const next = electron.made.at(-1) as (typeof electron.made)[number];
    expect(shop.destroyed).toBe(true);
    next.emit("did-navigate", {}, "https://weather.example/");
    expect(tab()).toMatchObject({ id: 1, back: false, page: true });
    expect(kept()).toEqual([undefined]);
    // The old page has no say any more.
    shop.emit("destroyed");
    expect(browser.state().tabs).toHaveLength(1);
    // And into the kept store, from a page that is there.
    browser.act({ do: "open", tab: 1, words: "shop.example" });
    await settled();
    expect(next.destroyed).toBe(true);
    const again = electron.made.at(-1) as (typeof electron.made)[number];
    again.emit("did-navigate", {}, "https://shop.example/");
    expect(kept()).toEqual([true]);
    // Where the tab was in the other store isn't where it was in this one.
    expect([...(browser.visits(1)?.keys() ?? [])]).toEqual(["shop.example"]);
    // A refused address leaves the page and its store alone.
    browser.act({ do: "open", tab: 1, words: "http://localhost/" });
    expect(again.destroyed).toBe(false);
    expect(kept()).toEqual([true]);
  });

  it("the owner's last word counts when two addresses for different stores follow each other", async () => {
    browser.act({ do: "new" });
    browser.act({ do: "open", tab: 1, words: "shop.example" });
    browser.act({ do: "open", tab: 1, words: "weather.example" });
    await settled();
    expect(electron.made.map((contents) => contents.loads)).toEqual([["https://weather.example/"]]);
    expect(kept()).toEqual([undefined]);
    // One site is never judged by two spellings.
    expect(asked).toEqual([["https://shop.example/", undefined], ["https://weather.example/", undefined]]);
  });

  it("a refusal of one store's proxy is said only in that store's tabs", async () => {
    const [plain, shop] = [await opened("https://same.example/"), await opened("https://shop.example/")];
    await ask("studio-own-tabs", plain.id, "https://inside.example/");
    await ask("studio-kept-tabs", shop.id, "https://inside.example/");
    proxy.all[1]?.onRefused("inside.example", "private-address");
    for (const contents of [plain, shop]) contents.emit("did-fail-provisional-load", {}, -111, "", "https://inside.example/", true);
    expect(browser.state().tabs.map((one) => one.trouble?.reason)).toEqual(["could-not-load", "private-address"]);
  });

  it("ending the kept store closes its tabs and proxy at once, and no other", async () => {
    const plain = await opened();
    const shops = [await opened("https://shop.example/"), await opened("https://shop.example/two")];
    browser.act({ do: "pick", tab: 2 });
    shops[0]?.focus();
    const shown = made.length;
    browser.end("kept");
    expect(shops.map((contents) => contents.destroyed)).toEqual([true, true]);
    expect(plain.destroyed).toBe(false);
    expect(browser.state()).toMatchObject({ open: 1, tabs: [{ id: 1 }], keyboard: false });
    // The other kept page didn't come forward meanwhile.
    expect(made.slice(shown).map((view) => view.webContents)).toEqual([plain]);
    expect(steps.filter((step) => step === "refuse")).toHaveLength(1);
    await settled();
    expect(proxy.closed).toBe(1);
    // It starts again with a proxy of its own, and hears everything once.
    await opened("https://shop.example/");
    expect(proxy.all).toHaveLength(3);
    expect(electron.hooks.stores.get("studio-kept-tabs")?.listeners.get("will-download")).toHaveLength(1);
    expect(electron.hooks.partitions).toHaveLength(2);
  });

  describe.each([["ordinary", "https://weather.example/", "own"], ["kept", "https://shop.example/", "kept"]] as const)("the port of the %s tabs", (_which, address, name) => {
    it("is refused at once, and let go of only when the store is led nowhere and has no connection left", async () => {
      await opened(address);
      steps.length = 0;
      browser.end(name);
      expect(steps.slice(0, 2)).toEqual(["refuse", "to http://127.0.0.1:0"]);
      await settled();
      expect(steps).toEqual(["refuse", "to http://127.0.0.1:0", "cut", "close"]);
    });

    it.each(["setProxy", "closeAllConnections"] as const)("stays taken when %s fails, and the tabs work again", async (what) => {
      await opened(address);
      const fails = vi.spyOn(electron.FakeStore.prototype, what).mockRejectedValueOnce(new Error("no"));
      browser.end(name);
      await settled();
      fails.mockRestore();
      expect([steps.includes("refuse"), proxy.closed]).toEqual([true, 0]);
      expect((await opened(address)).loads).toEqual([address]);
    });

    it.each(["setProxy", "closeAllConnections"] as const)("stays taken for good when %s never answers, and a tab that waits opens in a new store", async (what) => {
      await opened(address);
      const old = electron.hooks.store;
      const stuck = vi.spyOn(old, what).mockImplementation(never);
      browser.end(name);
      browser.act({ do: "new" });
      browser.act({ do: "open", tab: browser.state().open, words: address });
      await settled();
      expect([steps.at(-1) === "close", proxy.all.length]).toEqual([false, 1]);
      await later();
      expect(electron.made.at(-1)?.loads).toEqual([address]);
      expect([electron.hooks.store === old, old.cleared, (browser.session(name) as unknown) === electron.hooks.store]).toEqual([false, 1, true]);
      // Nothing gets through the old port, and it is never anyone else's.
      expect([steps.filter((step) => step === "refuse").length, proxy.closed, stuck.mock.calls.length]).toEqual([1, 0, 1]);
    });

    it("an answer that comes too late changes nothing more", async () => {
      await opened(address);
      let go = (): void => undefined;
      const old = electron.hooks.store;
      vi.spyOn(old, "setProxy").mockImplementationOnce(() => new Promise((done) => (go = done)));
      browser.end(name);
      await later();
      const next = await opened(address);
      steps.length = 0;
      go();
      await later();
      expect([steps, proxy.closed, next.destroyed]).toEqual([[], 0, false]);
    });

    it("a store that never takes its proxy says so, and the next try works in a new one", async () => {
      const stuck = vi.spyOn(electron.FakeStore.prototype, "setProxy").mockImplementation(never);
      browser.act({ do: "new" });
      browser.act({ do: "open", tab: 1, words: address });
      await later();
      expect(tab()?.trouble?.reason).toBe("could-not-load");
      await later();
      stuck.mockRestore();
      browser.act({ do: "open", tab: 1, words: address });
      await settled();
      expect([electron.made.at(-1)?.loads, proxy.closed]).toEqual([[address], 0]);
    });

    it("holds up no store that takes the place of this one", async () => {
      await opened(address);
      const never = vi.spyOn(electron.FakeStore.prototype, "closeAllConnections").mockImplementationOnce(() => new Promise(() => undefined));
      browser.renew(name);
      const next = await opened(address);
      never.mockRestore();
      expect([next.loads, proxy.closed]).toEqual([[address], 0]);
    });

    it("is gone before the next run begins, which would lose its connections otherwise", async () => {
      await opened(address);
      let go = (): void => undefined;
      const cut = vi.spyOn(electron.FakeStore.prototype, "closeAllConnections").mockImplementationOnce(() => new Promise((done) => (go = done)));
      browser.end(name);
      browser.act({ do: "new" });
      browser.act({ do: "open", tab: browser.state().open, words: address });
      await settled();
      expect(proxy.all).toHaveLength(1);
      go();
      await settled();
      cut.mockRestore();
      expect(proxy.all).toHaveLength(2);
      expect(electron.made.at(-1)?.loads).toEqual([address]);
    });
  });

  it("whoever fills the kept store renews it when it never answers, and the ordinary one is renewed without them", async () => {
    for (const [name, address] of [["own", "https://weather.example/"], ["kept", "https://shop.example/"]] as const) {
      gaveUp = vi.fn(() => browser.renew("kept"));
      await opened(address);
      vi.spyOn(electron.hooks.store, "setProxy").mockImplementation(never);
      browser.end(name);
      await later();
      expect([name, vi.mocked(gaveUp).mock.calls.length]).toEqual([name, name === "kept" ? 1 : 0]);
      expect((await opened(address)).loads).toEqual([address]);
      expect(electron.hooks.partitions.at(-1)).toEqual([`studio-${name}-tabs-1`, { cache: false }]);
    }
  });

  it("ending it while its first page starts leaves nothing behind", async () => {
    browser.act({ do: "new" });
    browser.act({ do: "open", tab: 1, words: "shop.example" });
    browser.end("kept");
    await settled();
    expect(electron.made).toHaveLength(0);
    expect(browser.state().tabs).toEqual([]);
    expect(proxy.closed).toBe(1);
  });

  it("a load from before the end doesn't come back to life in the store's next run", async () => {
    let go = (): void => undefined;
    const first = new Promise<void>((done) => (go = done));
    const setProxy = vi.spyOn(electron.FakeStore.prototype, "setProxy").mockImplementationOnce(() => first);
    browser.act({ do: "new" });
    browser.act({ do: "open", tab: 1, words: "shop.example/old" });
    await settled();
    browser.act({ do: "open", tab: 1, words: "weather.example" });
    browser.end("kept");
    browser.act({ do: "open", tab: 1, words: "shop.example/new" });
    go();
    await settled();
    setProxy.mockRestore();
    expect(electron.made.at(-1)?.loads).toEqual(["https://shop.example/new"]);
    expect(electron.made.flatMap((contents) => contents.loads)).not.toContain("https://shop.example/old");
    expect(tab()?.trouble).toBeNull();
  });

  it("no click lands in the page that comes forward when the kept one in sight is ended", async () => {
    await opened();
    await opened("https://shop.example/");
    expect(window.views.at(-1)).not.toBe("studio");
    browser.end("kept");
    expect(window.views.at(-1)).toBe("studio");
    await new Promise((done) => setTimeout(done, 550));
    expect(window.views[0]).toBe("studio");
  });

  it("knows where pages and frames came from and where a tab has been, tells the window neither, and forgets the first only once the store is empty", async () => {
    const shop = await opened("https://shop.example/");
    names["inside.example"] = "10.0.0.1";
    await goes("studio-kept-tabs", shop, "https://login.example/a?code=1", "https://shop.example/in");
    await ask("studio-kept-tabs", shop.id, "https://inside.example/");
    await ask("studio-kept-tabs", shop.id, "https://frame.example/x", "subFrame");
    await ask("studio-kept-tabs", shop.id, "https://object.example/x", "object");
    await ask("studio-kept-tabs", shop.id, "https://picture.example/x.png", "image");
    expect(browser.origins("kept")).toEqual(["https://login.example", "https://shop.example", "https://frame.example", "https://object.example"]);
    expect(browser.origins("own")).toEqual([]);
    expect([...(browser.visits(1) ?? [])]).toEqual([["shop.example", { first: 1, last: 3 }], ["login.example", { first: 2, last: 2 }]]);
    await new Promise((done) => setTimeout(done, 120));
    expect(JSON.stringify([told, browser.state()])).not.toMatch(/login|frame\.example/);
    // Going back can ask for nothing.
    shop.emit("did-navigate", {}, "https://login.example/a");
    expect(browser.visits(1)?.get("login.example")?.last).toBeGreaterThan(browser.visits(1)?.get("shop.example")?.last ?? 99);
    browser.emptied("kept");
    expect(browser.origins("kept")).toHaveLength(4);
    browser.end("kept");
    expect(browser.origins("kept")).toHaveLength(4);
    browser.emptied("kept");
    expect(browser.origins("kept")).toEqual([]);
  });

  it("a page that only sets out for other sites has not been there", async () => {
    const news = await opened("https://news.example/");
    for (const url of ["https://shop.example/", "https://login.example/", "https://news.example/2"]) await ask("studio-own-tabs", news.id, url);
    // One that answers with nothing is no visit either, whatever is gone back to after it.
    await ask("studio-own-tabs", news.id, "https://login.example/nothing");
    news.emit("did-navigate", {}, "https://news.example/");
    expect([...(browser.visits(1)?.keys() ?? [])]).toEqual(["news.example"]);
    await goes("studio-own-tabs", news, "https://login.example/", "https://shop.example/");
    expect([...(browser.visits(1)?.keys() ?? [])]).toEqual(["news.example", "login.example", "shop.example"]);
  });

  it("says that it doesn't know when a page came from too many places", async () => {
    const shop = await opened("https://shop.example/");
    for (let i = 0; i < 15; i += 1) await ask("studio-kept-tabs", shop.id, `https://${i}.example/`, "subFrame");
    expect(browser.origins("kept")).toBeUndefined();
    expect(browser.visits(1)?.size).toBe(1);
    for (let i = 0; i < 15; i += 1) await goes("studio-kept-tabs", shop, `https://${i}.example/`);
    expect(browser.visits(1)).toBeUndefined();
  });

  it("moves a tab to the other store as a new page of the same address, with no way back", async () => {
    const plain = await opened("https://news.example/a?b=1");
    browser.move(1, "kept");
    await settled();
    const moved = electron.made.at(-1) as (typeof electron.made)[number];
    moved.emit("did-navigate", {}, "https://news.example/a?b=1");
    expect([plain.destroyed, moved.loads, storeOf(moved), kept()]).toEqual([true, ["https://news.example/a?b=1"], "studio-kept-tabs", [true]]);
    expect([...(browser.visits(1) ?? [])].map(([host]) => host)).toEqual(["news.example"]);
    // Nothing to move.
    browser.move(1, "kept");
    browser.move(9, "own");
    await settled();
    expect(electron.made.at(-1)).toBe(moved);
  });

  it("a tab that waits asks for nothing until the owner picks it, not even when it is the only one left", async () => {
    await opened();
    const before = [electron.made.length, proxy.all.length];
    expect([browser.wait("https://shop.example/"), browser.wait("https://news.example/"), browser.wait("http://127.0.0.1/"), browser.wait("file:///a")]).toEqual([2, 3, undefined, undefined]);
    await settled();
    expect(browser.state()).toMatchObject({ open: 1, tabs: [{ page: true }, { page: false, loading: false, kept: true }, { page: false }] });
    browser.act({ do: "close", tab: 1 });
    await settled();
    expect([browser.state().open, electron.made.length, proxy.all.length]).toEqual([null, ...before]);
    browser.act({ do: "pick", tab: 2 });
    await settled();
    expect([electron.made.at(-1)?.loads, browser.state().open]).toEqual([["https://shop.example/"], 2]);
    // Picked again, it isn't loaded again.
    browser.act({ do: "pick", tab: 2 });
    await settled();
    expect(electron.made.at(-1)?.loads).toHaveLength(1);
  });

  it("tells which tab another site led to where it is, until the owner or that site itself leads it on", async () => {
    const brought = (): boolean => browser.tabs("kept")[0]?.brought === true;
    const contents = await opened("https://shop.example/");
    const seen = [brought()];
    const at = (address: string, by?: string): void => {
      contents.emit("did-start-navigation", { url: address, isMainFrame: true, isSameDocument: false });
      if (by !== undefined) contents.emit("will-navigate", { url: address, initiator: { of: contents, origin: by }, preventDefault: () => undefined });
      contents.emit("did-navigate", {}, address);
      seen.push(brought());
    };
    at("https://shop.example/list", "https://shop.example");
    at("https://pay.example/", "https://shop.example");
    at("https://shop.example/thanks", "https://pay.example");
    // Loaded again, or in vain and then once more, it is still that site's doing.
    at("https://shop.example/thanks");
    contents.emit("did-fail-provisional-load", {}, -105, "", "https://shop.example/thanks", true);
    at("https://shop.example/thanks");
    expect(seen).toEqual([false, false, true, true, true, true]);
    at("https://www.shop.example/list", "https://shop.example");
    expect(brought()).toBe(false);
    // The owner's own way to another kept site, whose link back finds nothing.
    browser.act({ do: "open", tab: 1, words: "https://mail.example/" });
    await settled();
    at("https://mail.example/");
    expect(brought()).toBe(false);
    contents.emit("did-fail-provisional-load", {}, -105, "", "https://shop.example/", true);
    expect(brought()).toBe(true);
    // The owner's own Enter on it, and an address of theirs that the site sends on within itself.
    browser.act({ do: "open", tab: 1, words: "https://shop.example/" });
    await settled();
    at("https://shop.example/");
    expect(brought()).toBe(false);
    at("https://pay.example/");
    browser.act({ do: "open", tab: 1, words: "https://shop.example/" });
    await settled();
    at("https://shop.example/home");
    expect(brought()).toBe(false);
  });

  it("goes by who sent the tab on, not by the page that stood there", async () => {
    const contents = await opened("https://shop.example/");
    /** `by`: the origin of the page or frame that did it. Null: it is gone. Undefined: nobody in a page. */
    const way = (address: string, by: string | null | undefined): boolean => {
      contents.emit("did-start-navigation", { url: address, isMainFrame: true, isSameDocument: false });
      if (by !== undefined) contents.emit("will-navigate", { url: address, initiator: by === null ? null : { of: contents, origin: by }, preventDefault: () => undefined });
      contents.emit("did-navigate", {}, address);
      return browser.tabs("kept")[0]?.brought === true;
    };
    expect(way("https://shop.example/1", "https://shop.example")).toBe(false);
    // Two steps on another site: the second is that site's own, and it would have had its cookies for it before the lock, too.
    expect([way("https://pay.example/1", "https://shop.example"), way("https://pay.example/2", "https://pay.example")]).toEqual([true, false]);
    expect([way("https://shop.example/2", "https://pay.example"), way("https://www.shop.example/3", "https://shop.example")]).toEqual([true, false]);
    // A frame of another site in the page, one that is nobody's, one that is gone, and the same site without its lock.
    for (const [n, by] of ["https://advert.example", "null", null, "http://shop.example"].entries()) {
      expect(way(`https://shop.example/by/${n}`, by), String(by)).toBe(true);
      expect(way(`https://shop.example/own/${n}`, "https://shop.example")).toBe(false);
    }
    // The way back is nobody's in a page, so the page before counts. What a page had begun, and nothing came of, doesn't.
    contents.emit("will-navigate", { url: "https://shop.example/file", initiator: { of: contents, origin: "https://advert.example" }, preventDefault: () => undefined });
    expect(way("https://shop.example/1", undefined)).toBe(false);
  });

  it("a tab that another site had led there comes back from a lock as nobody's choice, any other as the owner's", async () => {
    browser.wait("https://shop.example/a");
    browser.wait("https://shop.example/b", { brought: true });
    const loads = [];
    for (const id of [1, 2]) {
      browser.act({ do: "pick", tab: id });
      await settled();
      loads.push([electron.made.at(-1)?.loads, electron.made.at(-1)?.sentBy]);
    }
    expect(loads).toEqual([[["https://shop.example/a"], ["owner"]], [["https://shop.example/b"], ["nobody"]]]);
    // Locked again before it was picked, or while it loads: still so.
    expect(browser.tabs("kept").map((one) => one.brought)).toEqual([undefined, true]);
  });

  describe("what a tab still knows of who chose its address", () => {
    type Contents = (typeof electron.made)[number];
    const last = (): Contents => electron.made.at(-1) as Contents;
    /** `by`: the origin of the page that did it. Undefined: nobody in a page. */
    const way = (contents: Contents, address: string, by?: string, from = address): void => {
      contents.emit("did-start-navigation", { url: from, isMainFrame: true, isSameDocument: false });
      if (by !== undefined) contents.emit("will-navigate", { url: from, initiator: { of: contents, origin: by }, preventDefault: () => undefined });
      contents.emit("did-navigate", {}, address);
    };
    const led = (store: "own" | "kept" = "kept"): unknown => browser.tabs(store).at(-1)?.brought === true;
    const asks = (contents: Contents, url: string, by: string): void => {
      contents.emit("input-event", {}, { type: "mouseUp" });
      contents.openHandler({ url, disposition: "foreground-tab", referrer: { url: by } } as never);
    };
    const SHOP = "https://shop.example";
    const PAY = "https://pay.example";

    it("a window that another site opened, before and after it arrives, and in the kept store", async () => {
      const pay = await opened(`${PAY}/`);
      asks(pay, `${SHOP}/chosen`, `${PAY}/`);
      expect(browser.tabs("own").at(-1)).toMatchObject({ brought: true, byLink: true });
      way(last(), `${SHOP}/chosen`, PAY);
      expect(led("own")).toBe(true);
      browser.move(2, "kept");
      await settled();
      way(last(), `${SHOP}/chosen`);
      expect([led(), last().sentBy]).toEqual([true, ["nobody"]]);
    });
    it("a window that was opened empty, and one of its own site", async () => {
      const pay = await opened(`${PAY}/`);
      asks(pay, "about:blank", `${PAY}/`);
      const window = last();
      window.emit("did-start-navigation", { url: `${SHOP}/chosen`, isMainFrame: true, isSameDocument: false });
      window.emit("will-navigate", { url: `${SHOP}/chosen`, initiator: { of: pay, origin: PAY }, preventDefault: () => undefined });
      await request(window.id, `${SHOP}/chosen`);
      expect(browser.tabs("own").at(-1)).toMatchObject({ brought: true, byLink: true });
      window.emit("did-navigate", {}, `${SHOP}/chosen`);
      expect(led("own")).toBe(true);
      browser.act({ do: "pick", tab: 1 });
      asks(pay, `${PAY}/own`, `${PAY}/`);
      expect(browser.tabs("own").map(({ address, brought }) => [address, brought])).toContainEqual([`${PAY}/own`, undefined]);
    });
    it("a kept site's page without encryption that opens one with it", async () => {
      const shop = await opened(`${SHOP}/`);
      asks(shop, `${SHOP}/x`, "http://shop.example/");
      await settled();
      way(last(), `${SHOP}/x`);
      expect([led(), last().sentBy]).toEqual([true, ["nobody"]]);
    });
    it("where the site sends it on: after a lock, and when the owner loads it again", async () => {
      browser.wait(`${SHOP}/go`, { brought: true });
      browser.act({ do: "pick", tab: 1 });
      await settled();
      way(last(), `${SHOP}/landed`, undefined, `${SHOP}/go`);
      expect(led()).toBe(true);
      way(last(), `${SHOP}/landed/again`, undefined, `${SHOP}/landed`);
      expect(led()).toBe(true);
      way(last(), `${SHOP}/own`, SHOP);
      expect(led()).toBe(false);
    });
    it.each([undefined, SHOP])("back to what another site chose (by %s)", async (by) => {
      const shop = await opened(`${SHOP}/`);
      way(shop, `${PAY}/`, SHOP);
      way(shop, `${SHOP}/chosen`, PAY);
      shop.emit("did-navigate-in-page", {}, `${SHOP}/chosen/2`, true);
      way(shop, `${SHOP}/next`, SHOP);
      expect(led()).toBe(false);
      way(shop, `${SHOP}/chosen/2`, by);
      expect(led()).toBe(true);
      way(shop, `${SHOP}/next/2`, SHOP);
      way(shop, `${SHOP}/chosen`, by);
      expect(led()).toBe(true);
    });
    it.each([`${SHOP}/`, "https://other.example/"])("an address the owner typed that leads to another site, typed over %s", async (before) => {
      await opened(before);
      browser.act({ do: "open", tab: 1, words: "https://mail.example/r" });
      await settled();
      way(last(), `${SHOP}/chosen`, undefined, "https://mail.example/r");
      expect(led()).toBe(true);
    });
    it("an address the owner typed and stopped doesn't make the next one theirs", async () => {
      const contents = await opened(`${SHOP}/`);
      way(contents, `${PAY}/`, SHOP);
      way(contents, `${SHOP}/go`, PAY);
      browser.act({ do: "open", tab: 1, words: `${SHOP}/mine` });
      await settled();
      contents.emit("did-stop-loading");
      way(contents, `${SHOP}/landed`, undefined, `${SHOP}/go`);
      expect(led()).toBe(true);
      // Nor does one that Studio refuses.
      way(contents, `${SHOP}/go`, PAY);
      browser.act({ do: "open", tab: 1, words: "http://127.0.0.1/" });
      way(contents, `${SHOP}/landed`, undefined, `${SHOP}/go`);
      expect(led()).toBe(true);
    });
    it("the way back to the owner's own address is theirs, and to a stranger's it isn't, wherever that now leads", async () => {
      const contents = await opened(`${SHOP}/typed`);
      way(contents, `${PAY}/`, SHOP);
      way(contents, `${SHOP}/typed`);
      expect(led()).toBe(false);
      way(contents, "about:blank");
      way(contents, `${SHOP}/typed`);
      expect(led()).toBe(false);
      way(contents, `${PAY}/`, SHOP);
      way(contents, `${SHOP}/chosen`, PAY);
      way(contents, `${SHOP}/typed`);
      way(contents, `${SHOP}/elsewhere`, undefined, `${SHOP}/chosen`);
      expect(led()).toBe(true);
    });
    it("what the owner types is theirs however it is written, also where another site had led before", async () => {
      const contents = await opened(`${PAY}/`);
      way(contents, `${SHOP}/`, PAY);
      browser.act({ do: "open", tab: 1, words: "shop.example" });
      await settled();
      way(last(), `${SHOP}/home`, undefined, `${SHOP}/`);
      expect(led()).toBe(false);
      way(last(), `${SHOP}/`);
      expect(led()).toBe(false);
    });
    it("a page that changes its own address leads on only once the owner uses it", async () => {
      const contents = await opened(`${SHOP}/`);
      const press = (): void => void contents.emit("before-mouse-event", { preventDefault: () => undefined }, { type: "mouseDown", button: "left" });
      const within = (path: string): boolean => (contents.emit("did-navigate-in-page", {}, SHOP + path, true), led() as boolean);
      way(contents, `${SHOP}/chosen`, PAY);
      // The second half of a double click is no use of it.
      press();
      expect(within("/chosen/tidy")).toBe(true);
      await new Promise((done) => setTimeout(done, 550));
      press();
      // The lock keeps no "?" either, so what differs only there is still the address the other site chose.
      expect([within("/chosen/tidy#a"), within("/chosen/tidy?a"), within("/mine"), within("/chosen?b")]).toEqual([true, true, false, true]);
    });
    it("a site's own link that names no sender is the site's own once it arrives, and a window that nobody names stays another's", async () => {
      const shop = await opened(`${SHOP}/`);
      browser.move(1, "own");
      await settled();
      way(last(), `${SHOP}/`);
      expect(shop.destroyed).toBe(true);
      const first = last();
      asks(first, `${SHOP}/own`, "");
      expect(led("own")).toBe(true);
      way(last(), `${SHOP}/own`, SHOP);
      expect(led("own")).toBe(false);
      way(last(), `${SHOP}/own`);
      expect(led("own")).toBe(false);
      browser.act({ do: "pick", tab: 1 });
      asks(first, `${SHOP}/nobody`, "");
      const window = last();
      way(window, `${SHOP}/nobody`);
      expect(browser.tabs("own").find((one) => one.address === `${SHOP}/nobody`)?.brought).toBe(true);
    });
    it("knows which of two ways arrived, and trusts neither when it can't tell", async () => {
      const contents = await opened(`${SHOP}/typed`);
      const start = (address: string, by?: string): void => {
        contents.emit("did-start-navigation", { url: address, isMainFrame: true, isSameDocument: false });
        if (by !== undefined) contents.emit("will-navigate", { url: address, initiator: { of: contents, origin: by }, preventDefault: () => undefined });
      };
      const arrives = (address: string): boolean => (contents.emit("did-navigate", {}, address), led() as boolean);
      way(contents, `${PAY}/`, SHOP);
      // The owner goes back while what the other site chose is just arriving.
      start(`${SHOP}/chosen`, PAY);
      start(`${SHOP}/typed`);
      expect([arrives(`${SHOP}/chosen`), arrives(`${SHOP}/typed`)]).toEqual([true, false]);
      way(contents, `${PAY}/`, SHOP);
      start(`${SHOP}/go`, PAY);
      start(`${SHOP}/typed`);
      expect(arrives(`${SHOP}/landed`)).toBe(true);
      // However often the owner presses before it arrives.
      way(contents, `${PAY}/`, SHOP);
      start(`${SHOP}/chosen/2`, PAY);
      for (const own of ["typed", "next", "other"]) start(`${SHOP}/${own}`);
      expect(arrives(`${SHOP}/chosen/2`)).toBe(true);
    });
    it("a page that emptied itself and goes back is no link's", async () => {
      const contents = await opened(`${SHOP}/typed`);
      way(contents, `${SHOP}/next`, SHOP);
      way(contents, "about:blank");
      const store = electron.hooks.stores.get("studio-kept-tabs") as NonNullable<typeof electron.hooks.store>;
      contents.emit("did-start-navigation", { url: `${SHOP}/next`, isMainFrame: true, isSameDocument: false });
      await new Promise((done) => (store.web.get("onBeforeRequest") as Listener)({ webContentsId: contents.id, url: `${SHOP}/next`, resourceType: "mainFrame" } as never, done as never));
      contents.emit("did-navigate", {}, `${SHOP}/next`);
      expect(browser.tabs("kept")).toEqual([{ id: 1, address: `${SHOP}/next` }]);
      // Back to what another site chose, it is that before it arrives.
      way(contents, `${PAY}/`, SHOP);
      way(contents, `${SHOP}/chosen`, PAY);
      way(contents, `${SHOP}/next/2`, SHOP);
      way(contents, "about:blank");
      await new Promise((done) => (store.web.get("onBeforeRequest") as Listener)({ webContentsId: contents.id, url: `${SHOP}/chosen`, resourceType: "mainFrame" } as never, done as never));
      expect(led()).toBe(true);
    });
    it("a link's tab may go no further after a lock, or in the other store, than before", async () => {
      const asked: unknown[] = [];
      browser.stop();
      browser = createOwnerBrowser({ window: () => window as unknown as StudioWindow, tell: () => undefined, menu: () => undefined, search: () => "ecosia", outside: toOutside, leave: () => undefined, platform: "darwin", lookup: async () => [{ address: "1.1.1.1", family: 4 }], storeFor: () => "kept", mayFollow: (_from, _to, byLink) => (asked.push(byLink), true) });
      const onward = async (): Promise<void> => {
        await settled();
        last().emit("will-redirect", { isMainFrame: true, url: `${PAY}/`, preventDefault: () => undefined });
      };
      const shop = await opened(`${SHOP}/`);
      asks(shop, `${SHOP}/out`, `${SHOP}/`);
      await onward();
      const [, tabNow] = browser.tabs("kept");
      expect(tabNow).toMatchObject({ byLink: true });
      for (const how of [{}, { byLink: true as const }, { byLink: true as const, brought: true as const }, { brought: true as const }]) {
        browser.act({ do: "pick", tab: browser.wait(`${SHOP}/out`, how) });
        await onward();
      }
      // One that another site only led on asks its own sign-in again, as any tab in use does.
      expect(asked).toEqual([true, false, true, true, false]);
      // Into the other store.
      browser.act({ do: "pick", tab: 1 });
      asks(shop, `${SHOP}/other`, `${SHOP}/`);
      await settled();
      browser.move(browser.state().open ?? 0, "own");
      await settled();
      const [moved] = browser.tabs("own");
      expect([moved?.byLink, moved?.brought]).toEqual([true, undefined]);
      // Also while an address of the owner's is on its way in it.
      browser.act({ do: "pick", tab: 1 });
      asks(shop, `${SHOP}/third`, `${SHOP}/`);
      await settled();
      way(last(), `${SHOP}/third`);
      const id = browser.state().open;
      const third = (): unknown => browser.tabs("kept").find((one) => one.id === id)?.byLink;
      browser.act({ do: "open", tab: id, words: `${SHOP}/typed` });
      expect(third()).toBe(true);
      await settled();
      way(last(), `${SHOP}/typed`);
      expect(third()).toBeUndefined();
    });
    it("the owner's own address is theirs before it arrives, also where another site had led before", async () => {
      browser.wait(`${SHOP}/chosen`, { brought: true });
      expect(led()).toBe(true);
      browser.act({ do: "open", tab: 1, words: `${SHOP}/mine` });
      expect(led()).toBe(false);
      await settled();
    });
    it("doesn't take an address for the owner's once there were too many to remember", async () => {
      const shop = await opened(`${SHOP}/`);
      way(shop, `${PAY}/`, SHOP);
      for (let i = 0; i <= 10; i += 1) way(shop, `${SHOP}/chosen/${i}`, PAY);
      way(shop, `${SHOP}/next`, SHOP);
      expect(led()).toBe(true);
      browser.act({ do: "open", tab: 1, words: `${SHOP}/typed` });
      await settled();
      way(last(), `${SHOP}/typed`);
      expect(led()).toBe(false);
    });
    it("a kept tab whose page emptied itself is still told of", async () => {
      const shop = await opened(`${SHOP}/`);
      way(shop, "about:blank");
      expect(browser.tabs("kept")).toMatchObject([{ id: 1, address: "" }]);
      expect(browser.visits(1)?.has("shop.example")).toBe(true);
    });
  });

  it("tabs that wait count among the most there can be", () => {
    for (let i = 0; i < MOST_TABS; i += 1) expect(browser.wait("https://shop.example/")).toEqual(expect.any(Number));
    expect(browser.wait("https://shop.example/")).toBe("no-room");
    // Not the room is missing here.
    expect(browser.wait("https://localhost:8443/")).toBeUndefined();
  });

  it("closes several at once, and none of them comes forward", async () => {
    const pages = [await opened(), await opened("https://shop.example/"), await opened("https://shop.example/two")];
    browser.act({ do: "pick", tab: 2 });
    const shown = made.length;
    browser.close([2, 3]);
    expect(pages.map((contents) => contents.destroyed)).toEqual([false, true, true]);
    expect([browser.state().open, made.slice(shown).map((view) => view.webContents)]).toEqual([1, [pages[0]]]);
    // The store goes on: another tab may still use it.
    expect(proxy.closed).toBe(0);
  });

  it("tells of the owner's hand in a kept page only", async () => {
    const [plain, shop] = [await opened(), await opened("https://shop.example/")];
    plain.emit("input-event", {}, { type: "mouseMove" });
    shop.emit("did-navigate", {}, "https://shop.example/by-itself");
    expect(used).not.toHaveBeenCalled();
    shop.emit("input-event", {}, { type: "mouseMove" });
    expect(used).toHaveBeenCalledTimes(1);
    // Also a key that Studio takes, and the mouse in a frame of another site: neither comes as an `input-event`.
    press(plain, { key: "m", meta: true });
    press(shop, { key: "m", meta: true });
    expect(used).toHaveBeenCalledTimes(2);
    shop.emit("before-mouse-event", { preventDefault: () => undefined }, { type: "mouseDown" });
    expect(used).toHaveBeenCalledTimes(3);
  });

  const seenFor = (): Promise<void> => new Promise((done) => setTimeout(done, 550));
  describe("a kept tab that is sent on before the owner has done anything in it", () => {
    const redirect = (contents: (typeof electron.made)[number], url: string, event = "will-redirect"): boolean => {
      let stopped = false;
      contents.emit(event, { isMainFrame: true, url, get defaultPrevented() { return stopped; }, preventDefault: () => (stopped = true) });
      return stopped;
    };
    beforeEach(() => void (follow = (from, to, byLink) => KEPT.exec(to)?.[0] === KEPT.exec(from)?.[0] || (!byLink && to.startsWith("https://login.example/"))));

    it.each(["will-redirect", "will-navigate"])("goes on as an ordinary tab where it may not stay kept (%s)", async (event) => {
      const shop = await opened("https://shop.example/");
      open(shop, "https://shop.example/out");
      await settled();
      const page = electron.made.at(-1) as (typeof electron.made)[number];
      expect([kept(), page.loads]).toEqual([[true, true], ["https://shop.example/out"]]);
      if (event === "will-navigate") page.emit("did-navigate", {}, "https://shop.example/out");
      expect(redirect(page, "https://shop.example/further", event)).toBe(false);
      expect(redirect(page, "https://elsewhere.example/a?b=1", event)).toBe(true);
      await settled();
      await settled();
      const next = electron.made.at(-1) as (typeof electron.made)[number];
      // Before it arrives, too.
      expect(browser.tabs("own").map((one) => one.brought)).toEqual([true]);
      next.emit("did-navigate", {}, "https://elsewhere.example/a?b=1");
      expect(browser.tabs("own").map((one) => [one.address, one.brought])).toContainEqual(["https://elsewhere.example/a?b=1", true]);
      expect([page.destroyed, shop.destroyed, storeOf(next), next.loads, kept()]).toEqual([true, false, "studio-own-tabs", ["https://elsewhere.example/a?b=1"], [true, undefined]]);
    });
    it("tells a link from an address the owner typed", async () => {
      const typed = await opened("https://shop.example/");
      expect(redirect(typed, "https://login.example/")).toBe(false);
      open(typed, "https://shop.example/out");
      await settled();
      expect(redirect(electron.made.at(-1) as (typeof electron.made)[number], "https://login.example/")).toBe(true);
      await settled();
      await settled();
    });
    it("isn't let go by a press in the page that was there before", async () => {
      const shop = await opened("https://shop.example/");
      browser.act({ do: "open", tab: 1, words: "https://shop.example/two" });
      await settled();
      // In the page that is still there.
      shop.emit("input-event", {}, { type: "mouseUp" });
      expect(redirect(shop, "https://elsewhere.example/")).toBe(true);
      await settled();
      await settled();
    });
    it("no longer holds once the owner has pressed something in that page", async () => {
      const shop = await opened("https://shop.example/");
      const down = (button = "left"): void => void shop.emit("before-mouse-event", { preventDefault: () => undefined }, { type: "mouseDown", button });
      // The second half of the double click that opened it, the other button, and keys that say nothing to the page.
      down();
      await seenFor();
      down("right");
      for (const key of [{ key: "Shift" }, { key: "l", meta: true }, { key: "a", isAutoRepeat: true }]) press(shop, key);
      expect(redirect(shop, "https://elsewhere.example/", "will-navigate")).toBe(true);
      await settled();
      await settled();
      for (const does of [down, () => press(electron.made.at(-1) as (typeof electron.made)[number], { key: " " })]) {
        const one = await opened("https://shop.example/");
        await seenFor();
        if (does === down) one.emit("before-mouse-event", { preventDefault: () => undefined }, { type: "mouseDown", button: "left" });
        else does();
        expect(redirect(one, "https://elsewhere.example/", "will-navigate")).toBe(false);
      }
    });
    it("holds again for the page that stayed when nothing came of an address", async () => {
      const shop = await opened("https://shop.example/");
      await seenFor();
      press(shop, { key: "a" });
      browser.act({ do: "open", tab: 1, words: "https://shop.example/two" });
      await settled();
      expect(browser.tabs("kept")).toEqual([{ id: 1, address: "https://shop.example/", headed: ["shop.example"] }]);
      // The page from before stops loading something of its own while the new one is under way.
      const loadingMain = vi.spyOn(shop, "isLoadingMainFrame").mockReturnValue(true);
      shop.emit("did-stop-loading");
      expect(redirect(shop, "https://login.example/")).toBe(false);
      loadingMain.mockReturnValue(false);
      shop.emit("did-stop-loading");
      expect(redirect(shop, "https://elsewhere.example/", "will-navigate")).toBe(false);
      expect(browser.tabs("kept")).toEqual([{ id: 1, address: "https://shop.example/" }]);
    });
    it("also in a tab that has a page already, where Chromium tells of the stop first", async () => {
      const shop = await opened("https://shop.example/");
      browser.act({ do: "open", tab: 1, words: "https://shop.example/out" });
      await settled();
      expect(redirect(shop, "https://elsewhere.example/")).toBe(true);
      shop.emit("did-stop-loading");
      await settled();
      await settled();
      expect([kept(), shop.destroyed, electron.made.at(-1)?.loads]).toEqual([[undefined], true, ["https://elsewhere.example/"]]);
    });
    it("isn't said to be on its way once nothing came of it", async () => {
      const shop = await opened("https://shop.example/");
      shop.emit("did-start-loading");
      await ask("studio-kept-tabs", shop.id, "https://mail.example/nothing");
      expect(browser.tabs("kept")).toEqual([{ id: 1, address: "https://shop.example/", headed: ["mail.example"] }]);
      shop.emit("did-stop-loading");
      shop.emit("did-start-loading");
      expect(browser.tabs("kept")).toEqual([{ id: 1, address: "https://shop.example/" }]);
    });
    it("gives way to an address the owner types in the same moment", async () => {
      const shop = await opened("https://shop.example/");
      expect(redirect(shop, "https://elsewhere.example/")).toBe(true);
      browser.act({ do: "open", tab: 1, words: "https://shop.example/mine" });
      await settled();
      await settled();
      expect([kept(), shop.destroyed, shop.loads.at(-1)]).toEqual([[true], false, "https://shop.example/mine"]);
    });
    it("leaves ordinary tabs alone, and one that was closed meanwhile", async () => {
      const news = await opened("https://news.example/");
      expect(redirect(news, "https://elsewhere.example/")).toBe(false);
      const shop = await opened("https://shop.example/");
      redirect(shop, "https://elsewhere.example/");
      browser.act({ do: "close", tab: 2 });
      await settled();
      expect([browser.state().tabs.length, electron.made.length]).toEqual([1, 2]);
    });
  });

  it("drops what a site still has to answer, and nothing else", async () => {
    await opened("https://shop.example/");
    const web = electron.hooks.stores.get("studio-kept-tabs")?.web;
    const send = (id: number, url: string): void => void (web?.get("onBeforeSendHeaders") as Listener)({ id, url, requestHeaders: {} } as never, (() => undefined) as never);
    const answered = (id: number): Promise<{ cancel?: boolean }> => new Promise((said) => (web?.get("onHeadersReceived") as Listener)({ id, resourceType: "ping", responseHeaders: {} } as never, said as never));
    send(1, "https://shop.example/slow");
    send(2, "https://mail.example/slow");
    send(3, "https://shop.example/done");
    (web?.get("onCompleted") as Listener)({ id: 3 } as never);
    browser.dropAnswers("own", () => true);
    expect(await answered(1)).toEqual({});
    browser.dropAnswers("kept", (host) => host === "shop.example");
    send(4, "https://shop.example/new");
    expect(await Promise.all([1, 2, 3, 4].map(answered))).toEqual([{ cancel: true }, {}, {}, {}]);
    // One that was under way to another site is stopped when that sends it on to this one.
    const sentOn = (id: number, url: string): Promise<{ cancel?: boolean }> => new Promise((said) => (web?.get("onBeforeSendHeaders") as Listener)({ id, url, requestHeaders: {} } as never, said as never));
    browser.dropAnswers("kept", (host) => host === "news.example");
    expect(await Promise.all([sentOn(2, "https://shop.example/"), sentOn(2, "https://news.example/"), sentOn(2, "https://mail.example/"), sentOn(5, "https://shop.example/")])).toEqual([{ cancel: true }, { cancel: true }, { cancel: false }, { cancel: false }]);
    (web?.get("onErrorOccurred") as Listener)({ id: 1 } as never);
    expect(await answered(1)).toEqual({});
  });

  it("hears a kept page only while it is in sight, sounds, and Studio is in front", async () => {
    const [plain, shop] = [await opened(), await opened("https://shop.example/")];
    plain.audible = true;
    expect(browser.heard()).toBe(false);
    shop.audible = true;
    expect(browser.heard()).toBe(true);
    // A kept tab that has gone to another site.
    shop.emit("did-navigate", {}, "https://elsewhere.example/");
    expect(browser.heard()).toBe(false);
    shop.emit("did-navigate", {}, "https://shop.example/");
    expect(browser.heard()).toBe(true);
    window.front = false;
    expect(browser.heard()).toBe(false);
    window.front = true;
    shop.muted = true;
    expect(browser.heard()).toBe(false);
    shop.muted = false;
    browser.act({ do: "pick", tab: 1 });
    expect(browser.heard()).toBe(false);
  });

  it("where a tab was before the owner typed another address isn't part of the new way", async () => {
    const shop = await opened("https://shop.example/");
    await ask("studio-kept-tabs", shop.id, "https://shop.example/");
    browser.act({ do: "open", tab: 1, words: "https://mail.example/" });
    await settled();
    expect(browser.visits(1)?.get("shop.example")).toMatchObject({ before: true });
    await goes("studio-kept-tabs", shop, "https://login.example/", "https://shop.example/");
    const [login, back] = ["login.example", "shop.example"].map((host) => browser.visits(1)?.get(host));
    expect(back?.before).toBeUndefined();
    expect(back?.first).toBeGreaterThan(login?.first ?? 99);
  });

  it("begins again with an empty store of its own, held to the same, and leaves the ordinary one alone", async () => {
    const [plain, shop] = [await opened(), await opened("https://shop.example/")];
    const old = electron.hooks.stores.get("studio-kept-tabs");
    await ask("studio-kept-tabs", shop.id, "https://shop.example/");
    browser.renew("kept");
    expect([shop.destroyed, plain.destroyed, old?.cleared, browser.origins("kept")]).toEqual([true, false, 1, []]);
    const next = await opened("https://shop.example/");
    expect(storeOf(next)).toBe("studio-kept-tabs-1");
    const made = electron.hooks.stores.get("studio-kept-tabs-1");
    expect([[...(made?.set.keys() ?? [])], [...(made?.web.keys() ?? [])]]).toEqual([[...(old?.set.keys() ?? [])], [...(old?.web.keys() ?? [])]]);
  });

  it("names whole addresses to the main process alone, and hands out each store with its locks", async () => {
    await opened("https://news.example/a?code=1");
    await opened("https://shop.example/b?code=2");
    browser.act({ do: "new" });
    expect([browser.tabs("own"), browser.tabs("kept")]).toEqual([[{ id: 1, address: "https://news.example/a?code=1" }], [{ id: 2, address: "https://shop.example/b?code=2" }]]);
    expect(browser.session("kept")).toBe(electron.hooks.stores.get("studio-kept-tabs"));
    expect(electron.hooks.partitions).toHaveLength(2);
  });
});

describe("who sends for a page", () => {
  type Contents = (typeof electron.made)[number];
  const asks = (contents: Contents, url: string): unknown => contents.openHandler({ referrer: { url: "", policy: "strict-origin-when-cross-origin" }, url, disposition: "foreground-tab", features: "" } as never);

  it("only an address the owner typed goes out as the owner's; what a page chose doesn't, from a line or tried again", async () => {
    const page = await opened();
    expect(page.sentBy).toEqual(["owner"]);
    asks(page, "https://bank.example/pay");
    const shown = performance.now();
    vi.spyOn(performance, "now").mockReturnValue(shown + 1_000);
    browser.act({ do: "open-window", tab: 1, site: "https://bank.example" });
    vi.restoreAllMocks();
    // It says where it goes, not that it is empty.
    expect(tab(1)).toMatchObject({ address: "https://bank.example/pay", loading: true });
    await settled();
    const made = electron.made.at(-1) as Contents;
    expect([made.loads, made.sentBy]).toEqual([["https://bank.example/pay"], ["nobody"]]);
    expect(tab(1)).toMatchObject({ address: "https://bank.example/pay", trouble: null });
    made.emit("did-fail-provisional-load", {}, -102, "", "https://bank.example/pay", true);
    browser.act({ do: "reload", tab: 2 });
    await settled();
    expect(made.sentBy).toEqual(["nobody", "nobody"]);
    // The owner's own Enter on it.
    browser.act({ do: "open", tab: 2, words: "https://bank.example/pay" });
    await settled();
    expect(made.sentBy.at(-1)).toBe("owner");
  });

  it("a page that crashed before it was there is asked for again", async () => {
    const page = await opened();
    page.emit("input-event", {}, { type: "mouseUp" });
    page.openHandler({ referrer: { url: "", policy: "strict-origin-when-cross-origin" }, url: "https://bank.example/", disposition: "foreground-tab", features: "webContents=1" } as never);
    await settled();
    const made = electron.made.at(-1) as Contents;
    made.emit("render-process-gone");
    browser.act({ do: "reload", tab: 2 });
    await settled();
    expect(made.did).not.toContain("reload");
    expect(made.loads).toEqual(["https://bank.example/", "https://bank.example/"]);
  });

  it("what the owner types meanwhile wins over what a page chose", async () => {
    const page = await opened();
    asks(page, "https://bank.example/pay");
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 1_000);
    browser.act({ do: "open-window", tab: 1, site: "https://bank.example" });
    vi.restoreAllMocks();
    browser.act({ do: "open", tab: 2, words: "https://weather.example/" });
    await settled();
    expect([electron.made.at(-1)?.loads, electron.made.at(-1)?.sentBy]).toEqual([["https://weather.example/"], ["owner"]]);
  });
});

describe("a page the owner left", () => {
  it("opens its window behind the tab the owner went to, and gets no keyboard", async () => {
    const first = await opened();
    await opened("https://second.example/");
    browser.put(PLACE, "none");
    for (const linked of [true, false]) {
      browser.act({ do: "pick", tab: 1 });
      first.emit("input-event", {}, { type: "mouseUp" });
      browser.act({ do: "pick", tab: 2 });
      const second = electron.made[1] as (typeof electron.made)[number];
      second.emit("focus");
      first.openHandler({ referrer: { url: "", policy: "strict-origin-when-cross-origin" }, url: "https://late.example/", disposition: "foreground-tab", features: linked ? "" : "webContents=1" } as never);
      await settled();
      const late = electron.made.at(-1) as (typeof electron.made)[number];
      late.emit("did-navigate", {}, "https://late.example/");
      expect(browser.state()).toMatchObject({ open: 2, keyboard: true });
      expect(late.did).not.toContain("focus");
    }
    expect(browser.state().tabs).toHaveLength(4);
  });
});

describe("the text of the open page, for the owner to send (D299)", () => {
  const AT = "https://tidewater.example/";
  const page = (more: object = {}) => async (): Promise<unknown> => ({ address: AT, text: "High tide at 9", cut: false, password: false, ...more });
  const on = async (address = AT): Promise<(typeof electron.made)[number]> => {
    const contents = await opened(address);
    contents.url = address;
    contents.answer = page();
    return contents;
  };

  it("is read once, in a world of its own, and only of the tab that is open", async () => {
    const contents = await on();
    expect(await browser.read(tab()?.id, AT)).toEqual({ ok: true, site: "tidewater.example", text: "High tide at 9", words: 4, cut: false });
    expect(contents.read).toHaveLength(1);
    expect(contents.read[0]).not.toBe(0);
    for (const id of [99, "1", undefined, null]) expect(await browser.read(id, AT)).toEqual({ ok: false, why: "unread" });
    const id = tab()?.id;
    browser.act({ do: "wright" });
    expect(await browser.read(id, AT)).toEqual({ ok: false, why: "unread" });
    expect(contents.read).toHaveLength(1);
  });

  it("asks nothing of a page whose site forbids it", async () => {
    const contents = await on("https://www.linkedin.com/feed/");
    expect(await browser.read(tab()?.id, "https://www.linkedin.com/feed/")).toEqual({ ok: false, why: "forbidden" });
    expect(contents.read).toEqual([]);
  });

  it("counts for nothing when the page went elsewhere, broke, or answers nothing meanwhile", async () => {
    const contents = await on();
    contents.answer = async () => ((contents.url = "https://other.example/"), page()());
    expect(await browser.read(tab()?.id, AT)).toEqual({ ok: false, why: "unread" });
    contents.url = AT;
    contents.answer = async () => ((contents.url = "https://www.linkedin.com/"), page()());
    expect(await browser.read(tab()?.id, AT)).toEqual({ ok: false, why: "forbidden" });
    contents.url = AT;
    contents.answer = () => Promise.reject(new Error("High tide"));
    expect(await browser.read(tab()?.id, AT)).toEqual({ ok: false, why: "unread" });
    vi.useFakeTimers();
    contents.answer = () => new Promise(() => undefined);
    const stuck = browser.read(tab()?.id, AT);
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();
    expect(await stuck).toEqual({ ok: false, why: "unread" });
  });

  it("isn't read when the tab shows another page than the owner was shown, also of the same site", async () => {
    const contents = await on("https://mail.example/inbox?token=1");
    for (const shown of [AT, "https://mail.example/", "https://mail.example/inbox?token=1", undefined, 7]) expect(await browser.read(tab()?.id, shown)).toEqual({ ok: false, why: "unread" });
    expect(contents.read).toEqual([]);
    contents.answer = async () => ((contents.url = "https://mail.example/other"), page({ address: "https://mail.example/inbox" })());
    expect(await browser.read(tab()?.id, "https://mail.example/inbox")).toEqual({ ok: false, why: "unread" });
    expect(contents.read).toHaveLength(1);
  });

  it("is never read of a kept tab", async () => {
    const contents = await on();
    const id = tab()?.id as number;
    browser.move(id, "kept");
    await settled();
    for (const made of electron.made) made.answer = page();
    expect(await browser.read(id, AT)).toEqual({ ok: false, why: "unread" });
    expect(electron.made.flatMap((made) => made.read)).toEqual([]);
    expect(contents.read).toEqual([]);
  });
});

describe("the open page held still, for the owner to pick parts of (D302)", () => {
  const AT = "https://tidewater.example/";
  const laid = (more: object = {}): object => ({ address: AT, password: false, width: 100, height: 80, scale: 1, frames: 1, covers: [[10, 10, 30, 20]], parts: [{ kind: "button", text: "Tide\ntable", at: [40, 40, 60, 50], width: 20, height: 10, ink: "#ffffff", ground: "#24536b", letters: 15 }], ...more });
  const on = async (...answers: unknown[]): Promise<(typeof electron.made)[number]> => {
    const contents = await opened(AT);
    contents.url = AT;
    browser.put({ x: 0, y: 0, width: 100, height: 80 }, "over");
    await settled();
    contents.answer = async () => (answers.length > 1 ? answers.shift() : answers[0]);
    return contents;
  };
  const pixel = (still: OwnPageStill, x: number, y: number): number[] => (still.ok ? [...Buffer.from(still.picture.split(",")[1] ?? "", "base64").subarray((y * still.width + x) * 4, (y * still.width + x) * 4 + 4)] : []);

  it("is one picture in points with the fields covered, and the parts in it", async () => {
    const contents = await on(laid());
    const still = await browser.still(tab()?.id, AT);
    expect(still).toMatchObject({ ok: true, width: 100, height: 80, scale: 1, parts: [{ kind: "button", text: "Tide table", width: 20, height: 10, ink: "#ffffff", ground: "#24536b", letters: 15, at: { x: 40, y: 40, width: 20, height: 10 } }] });
    for (const [x, y] of [[10, 10], [29, 19], [9, 9], [30, 20]] as const) expect(pixel(still, x, y)).toEqual([0x9a, 0x92, 0x8b, 0xff]);
    for (const [x, y] of [[8, 10], [31, 10], [20, 8], [20, 21], [0, 0]] as const) expect(pixel(still, x, y)).toEqual([255, 255, 255, 255]);
    // Asked before the picture and after it.
    expect([contents.read.length, contents.pictures]).toEqual([2, [1]]);
  });

  it("has none of Find's marks: they go, and the box with them, before the page is first looked at", async () => {
    const contents = await on(laid());
    browser.act({ do: "find", tab: tab()?.id });
    box.type("tide");
    const ends = (): number => contents.did.filter((did) => did === "find-end clearSelection").length;
    let first: number | undefined;
    const { drawn } = contents;
    contents.drawn = () => {
      first ??= ends();
      // Nor does a search begin meanwhile.
      browser.act({ do: "find", tab: tab()?.id });
      box.type("table");
      return drawn();
    };
    expect(await browser.still(tab()?.id, AT)).toMatchObject({ ok: true });
    expect([first, ends(), contents.asks, box.at]).toEqual([1, 1, 1, undefined]);
    browser.act({ do: "find", tab: tab()?.id });
    expect(box.at).toBeDefined();
  });

  it("is in the points of Studio's window when the owner made that larger", async () => {
    await on(laid());
    window.webContents.zoom = 1.25;
    browser.put({ x: 0, y: 0, width: 100, height: 80 }, "over");
    expect(await browser.still(tab()?.id, AT)).toMatchObject({ ok: true, width: 100, height: 80, scale: 1 });
  });

  it("isn't made while the page has a frame that couldn't be found", async () => {
    const contents = await on(laid());
    contents.mainFrame.frames = [{}];
    expect(await browser.still(tab()?.id, AT)).toMatchObject({ ok: true });
    contents.mainFrame.frames = [{}, {}];
    expect(await browser.still(tab()?.id, AT)).toEqual({ ok: false, why: "unread" });
  });

  it("is taken only once the page has drawn what it says", async () => {
    const contents = await on(laid());
    const order: string[] = [];
    contents.drawn = async () => (order.push("drawn"), true);
    contents.answer = async () => (order.push("asked"), laid());
    contents.picture = async () => (order.push("picture"), image(200, 160));
    await browser.still(tab()?.id, AT);
    expect(order).toEqual(["drawn", "asked", "drawn", "picture", "asked"]);
    contents.drawn = async () => undefined;
    contents.pictures.length = 0;
    expect(await browser.still(tab()?.id, AT)).toEqual({ ok: false, why: "unread" });
    expect(contents.pictures).toEqual([]);
  });

  it("is taken again when a field moved meanwhile, and given up when the page doesn't come to rest", async () => {
    const moved = (n: number): object => laid({ covers: [[10, 10 + n, 30, 20 + n]] });
    const contents = await on(moved(0), moved(5), moved(5));
    const still = await browser.still(tab()?.id, AT);
    expect(contents.pictures).toEqual([1, 2]);
    expect([pixel(still, 20, 10)[0], pixel(still, 20, 24)[0]]).toEqual([255, 0x9a]);
    let n = 0;
    contents.answer = async () => moved(n++);
    contents.pictures.length = 0;
    expect(await browser.still(tab()?.id, AT)).toEqual({ ok: false, why: "unread" });
    expect(contents.pictures).toHaveLength(4);
    // A field that only then came.
    contents.answer = async () => laid({ covers: Array.from({ length: n++ }, () => [1, 1, 5, 5]) });
    expect(await browser.still(tab()?.id, AT)).toEqual({ ok: false, why: "unread" });
  });

  it("is not made of a page with a password, a forbidden one, a kept tab, another page or another tab", async () => {
    const contents = await on(laid({ password: true }));
    expect(await browser.still(tab()?.id, AT)).toEqual({ ok: false, why: "password" });
    expect(contents.pictures).toEqual([]);
    contents.answer = async () => laid();
    for (const [id, address] of [[99, AT], [tab()?.id, "https://tidewater.example/other"], [tab()?.id, undefined]] as const) expect(await browser.still(id, address)).toEqual({ ok: false, why: "unread" });
    contents.picture = async () => ((contents.url = "https://www.linkedin.com/"), image(200, 160));
    expect(await browser.still(tab()?.id, AT)).toEqual({ ok: false, why: "forbidden" });
    contents.url = AT;
    for (const picture of [async () => image(0, 0), () => Promise.reject(new Error("High tide"))]) {
      contents.picture = picture;
      expect(await browser.still(tab()?.id, AT)).toEqual({ ok: false, why: "unread" });
    }
    contents.pictures.length = 0;
    const id = tab()?.id as number;
    browser.move(id, "kept");
    await settled();
    for (const made of electron.made) made.answer = async () => laid();
    expect(await browser.still(id, AT)).toEqual({ ok: false, why: "unread" });
    expect(electron.made.flatMap((made) => made.pictures)).toEqual([]);
  });
});

describe("the page in a corner (D307)", () => {
  const CORNER = { x: 560, y: 300, width: 360, height: 226 };
  /** Two tabs, the second in front and then in the corner of another screen. */
  async function cornered(): Promise<readonly (typeof electron.made)[number][]> {
    const [first, second] = [await opened(), await opened("https://weather.example/")];
    browser.put(PLACE, "none");
    browser.act({ do: "corner", tab: 2 });
    browser.put(null, "none");
    expect(browser.put(CORNER, "none", true)).toBe(true);
    return [first, second] as never;
  }
  const mouse = (contents: (typeof electron.made)[number], type: string): boolean => {
    let stopped = false;
    contents.emit("before-mouse-event", { preventDefault: () => (stopped = true) }, { type, button: "left" });
    return stopped;
  };

  it("is drawn as wide as it was, only smaller, and lies over Studio until the owner closes it", async () => {
    const [, page] = await cornered();
    const view = window.views.at(-1) as View;
    expect([view.webContents, view.bounds]).toEqual([page, CORNER]);
    expect(page?.small).toMatchObject({ viewSize: { width: 700, height: Math.round((226 * 700) / 360) }, scale: 360 / 700 });
    expect(browser.state().corner).toEqual({ tab: 2, muted: false });
    // Something must stay in sight there.
    expect(browser.put(null, "none", true)).toBe(false);
    expect(window.views).toEqual(["studio"]);
    browser.put(CORNER, "none", true);
    browser.act({ do: "corner-end", tab: 2 });
    expect(window.views).toEqual(["studio"]);
    expect(page?.small).toBeUndefined();
    expect(browser.state()).not.toHaveProperty("corner");
    expect(browser.put(CORNER, "none", true)).toBe(false);
  });

  it("is whole on the Browser screen, also before the window says that the corner is over", async () => {
    const [, page] = await cornered();
    browser.put(PLACE, "none");
    expect((window.views.at(-1) as View).bounds).toEqual(PLACE);
    expect(page?.small).toBeUndefined();
    expect(browser.state()).not.toHaveProperty("corner");
  });

  it("is made whole also if it went on to another page while it was out of sight", async () => {
    const [, page] = await cornered();
    browser.put(null, "none", true);
    page?.emit("did-navigate", {}, "https://weather.example/two");
    browser.put(PLACE, "none");
    expect(page?.did.filter((did) => did === "whole")).toHaveLength(1);
  });

  it("asks nothing of a page that crashed", async () => {
    const [, page] = await cornered();
    if (page === undefined) return;
    page.crashed = true;
    page.emit("render-process-gone");
    expect(browser.state()).not.toHaveProperty("corner");
    expect(page.did).not.toContain("whole");
  });

  it("a press just after it went by itself isn't Studio's, only where it was, and one after the owner closed it is", async () => {
    const click = (x: number, y: number): boolean => {
      let stopped = false;
      window.webContents.emit("before-mouse-event", { preventDefault: () => (stopped = true) }, { type: "mouseDown", x, y });
      return stopped;
    };
    await cornered();
    browser.put(null, "none", true);
    // The bar above it, 32 high, goes too.
    expect([click(600, 400), click(100, 400), click(600, 269), click(600, 267)]).toEqual([true, false, true, false]);
    // Back again: its bar takes presses at once.
    browser.put(CORNER, "none", true);
    expect(click(600, 280)).toBe(false);
    browser.act({ do: "corner-end", tab: 2 });
    expect(click(600, 400)).toBe(false);
    browser.put(PLACE, "none");
    browser.act({ do: "corner", tab: 2 });
    browser.put(null, "none");
    browser.put(CORNER, "none", true);
    browser.put(PLACE, "none");
    expect(click(600, 400)).toBe(false);
  });

  it("a press from before is no longer good for a copy or a window", async () => {
    const page = await opened();
    browser.put(PLACE, "none");
    mouse(page, "mouseDown");
    mouse(page, "mouseUp");
    page.emit("input-event", {}, { type: "mouseDown" });
    page.emit("input-event", {}, { type: "mouseUp" });
    browser.act({ do: "corner", tab: 1 });
    browser.put(null, "none");
    browser.put(CORNER, "none", true);
    expect(page.openHandler({ url: "https://weather.example/", disposition: "foreground-tab", referrer: { url: "", policy: "strict-origin-when-cross-origin" }, features: "" } as never)).toEqual({ action: "deny" });
    expect(browser.state().tabs).toHaveLength(1);
  });

  it("is drawn small again after it went on to another page", async () => {
    const [, page] = await cornered();
    const times = (): number => page?.did.filter((did) => did === "small").length ?? 0;
    expect(times()).toBe(1);
    page?.emit("did-navigate", {}, "https://weather.example/two");
    expect(times()).toBe(2);
  });

  it("gets the wheel, no click and no key, and never the keyboard", async () => {
    const [, page] = await cornered();
    if (page === undefined) return;
    expect(["mouseWheel", "mouseMove", "mouseDown", "mouseUp", "contextMenu"].map((type) => mouse(page, type))).toEqual([false, false, true, true, true]);
    expect(press(page, { key: "a" })).toBe(true);
    page.emit("focus");
    expect(browser.state().keyboard).toBe(false);
    expect(window.webContents.focused).toBeGreaterThan(0);
    expect(browser.swipe("back")).toBe(false);
    browser.act({ do: "corner-end", tab: 2 });
    browser.put(PLACE, "none");
    expect(mouse(page, "mouseDown")).toBe(false);
  });

  it("its sound can be turned off, and comes back with the page", async () => {
    const [, page] = await cornered();
    browser.act({ do: "corner-mute", tab: 2 });
    expect([page?.muted, browser.state().corner?.muted]).toEqual([true, true]);
    browser.act({ do: "corner-mute", tab: 1 });
    expect(page?.muted).toBe(true);
    browser.act({ do: "corner-end", tab: 2 });
    expect(page?.muted).toBe(false);
  });

  it("only the open tab goes there, never one that stays signed in or has no page, and one at a time", async () => {
    browser.act({ do: "new" });
    browser.act({ do: "corner", tab: 1 });
    expect(browser.state()).not.toHaveProperty("corner");
    browser.act({ do: "close", tab: 1 });
    await opened();
    await opened("https://weather.example/");
    browser.put(PLACE, "none");
    browser.act({ do: "corner", tab: 2 });
    expect(browser.state()).not.toHaveProperty("corner");
    browser.act({ do: "corner", tab: 3 });
    browser.act({ do: "pick", tab: 2 });
    browser.act({ do: "corner", tab: 2 });
    expect(browser.state().corner?.tab).toBe(2);
  });

  it("ends with its page, its tab or the window", async () => {
    for (const end of [(page: (typeof electron.made)[number]) => page.emit("render-process-gone"), () => browser.act({ do: "close", tab: browser.state().corner?.tab }), () => window.emit("close")]) {
      const page = await opened();
      browser.put(PLACE, "none");
      browser.act({ do: "corner", tab: browser.state().open });
      browser.put(null, "none");
      browser.put(CORNER, "none", true);
      expect(browser.state().corner).toBeDefined();
      end(page);
      expect(browser.state()).not.toHaveProperty("corner");
      expect(window.views).toEqual(["studio"]);
    }
  });
});

describe("Zoom, Find and Open in my own browser (D314, D315)", () => {
  type Contents = (typeof electron.made)[number];
  const answer = (contents: Contents, requestId: number, at: number, of: number, finalUpdate = true): void => contents.emit("found-in-page", {}, { requestId, activeMatchOrdinal: at, matches: of, finalUpdate, selectionArea: { x: 0, y: 0, width: 0, height: 0 } });
  const chord = (contents: Contents, key: string): boolean => {
    let taken = false;
    contents.emit("before-input-event", { preventDefault: () => (taken = true) }, { type: "keyDown", key, meta: true, control: false, alt: false, shift: false, isAutoRepeat: false });
    return taken;
  };
  const only = (id: number): ReturnType<typeof browser.state>["tabs"][number] | undefined => browser.state().tabs.find((one) => one.id === id);

  it("a page's size is its tab's own, goes in steps, and is still there on the tab's next page", async () => {
    const contents = await opened("https://a.example/");
    expect(contents.sizes).toEqual(["isolated"]);
    expect(only(1)).not.toHaveProperty("zoom");
    browser.act({ do: "zoom", tab: 1, way: "in" });
    expect([chord(contents, "="), chord(contents, "+"), chord(contents, "-")]).toEqual([true, true, true]);
    expect(contents.sizes.slice(1)).toEqual([1.1, 1.25, 1.5, 1.25]);
    expect(only(1)?.zoom).toBe(125);
    await opened("https://a.example/other");
    expect(only(2)).not.toHaveProperty("zoom");
    browser.act({ do: "zoom", tab: 1, way: "sideways" });
    for (let n = 0; n < 20; n++) browser.act({ do: "zoom", tab: 1, way: "out" });
    expect(only(1)?.zoom).toBe(50);
    expect(chord(contents, "0")).toBe(true);
    expect(only(1)).not.toHaveProperty("zoom");
  });

  /** Find's box open over a page the owner looks at. */
  async function searched(address = "https://a.example/"): Promise<Contents> {
    const contents = await opened(address);
    browser.put(PLACE, "none");
    browser.act({ do: "find", tab: browser.state().open });
    return contents;
  }

  it("Find's box lies over the live page, below what Studio draws there, and goes on under a message that lies elsewhere", async () => {
    const contents = await opened("https://a.example/");
    browser.act({ do: "find", tab: 1 });
    expect(window.views).toEqual(["studio"]);
    browser.put(PLACE, "none");
    const view = window.views[1];
    browser.act({ do: "find", tab: 1 });
    expect(window.views).toEqual(["studio", view, "find"]);
    expect([box.at, box.focused, browser.state().keyboard]).toEqual([{ x: 732, y: 44, width: 260, height: 32 }, 1, false]);
    window.webContents.zoom = 2;
    browser.put({ x: 120, y: 20, width: 380, height: 300 }, "none");
    expect(box.at).toEqual({ x: 464, y: 48, width: 520, height: 64 });
    expect(browser.state().find).toEqual({ x: 232, y: 24, width: 260, height: 32 });
    window.webContents.zoom = 1;
    browser.put(PLACE, "over");
    expect(window.views).toEqual([view, "find", "studio"]);
    browser.put(PLACE, "over", undefined, true);
    expect(window.views).toEqual([view, "studio", "find"]);
    browser.put(PLACE, "dialog", undefined, true);
    expect(window.views).toEqual([view, "find", "studio"]);
    // What was being typed doesn't answer the dialog.
    let stopped = 0;
    window.webContents.emit("before-input-event", { preventDefault: () => (stopped += 1) }, { type: "keyDown", key: "a", meta: false, control: false });
    expect([window.webContents.focused, stopped]).toEqual([1, 1]);
    browser.put(PLACE, "none");
    expect(window.views).toEqual(["studio", view, "find"]);
    expect(contents.asks).toBe(0);
  });

  it("Find empties its box when it ends, not when it opens, and takes no words of the last search", async () => {
    const contents = await searched();
    const first = box.told.at(-1)?.search ?? -1;
    box.type("table");
    browser.act({ do: "find", tab: 1 });
    expect(box.told.at(-1)).toMatchObject({ over: "table", search: first });
    box.events.act({ do: "end" });
    expect(box.told.at(-1)).toEqual({ asked: expect.any(Number), over: "", search: first + 1 });
    browser.act({ do: "find", tab: 1 });
    browser.act({ do: "find", tab: 1 });
    expect(box.told.at(-1)).toMatchObject({ over: "", search: first + 1 });
    contents.did.length = 0;
    box.events.act({ do: "words", words: "tablea", search: first });
    expect(contents.did).toEqual([]);
    box.events.act({ do: "words", words: "a", search: first + 1 });
    expect(contents.did.at(-1)).toContain("find a ");
  });

  it("Find goes on from one to the next, and tells only the last answer to the last question", async () => {
    const contents = await searched();
    box.type("ta");
    box.type("table");
    answer(contents, 1, 1, 9);
    answer(contents, 2, 1, 1, false);
    expect(box.told.at(-1)).not.toHaveProperty("found");
    answer(contents, 2, 1, 3);
    expect(box.told.at(-1)).toEqual({ asked: expect.any(Number), over: "", search: expect.any(Number), found: { at: 1, of: 3 } });
    // The page finished loading: it stays at the one it shows.
    contents.emit("did-stop-loading");
    expect(contents.asks).toBe(2);
    box.events.act({ do: "next" });
    box.events.act({ do: "back" });
    for (const raw of [null, 3, "next", { do: "words", words: 3 }, { do: "words", words: "x".repeat(201) }, { do: "words", words: "table" }, { do: "zoom" }]) box.events.act(raw);
    expect(contents.did.filter((did) => did.startsWith("find"))).toEqual([
      'find ta {"forward":true,"findNext":true}',
      // The last ones first, or the page wouldn't scroll back up to a match.
      "find-end clearSelection",
      'find table {"forward":true,"findNext":true}',
      'find table {"forward":true,"findNext":false}',
      'find table {"forward":false,"findNext":false}',
    ]);
    // None of the words are in what the window hears.
    expect(JSON.stringify([told, browser.state()])).not.toContain("table");
    box.type("");
    expect(contents.did.at(-1)).toBe("find-end clearSelection");
    box.type("x");
    box.events.act({ do: "end" });
    expect(contents.did.slice(-2)).toEqual(["find-end clearSelection", "focus"]);
    expect([window.views.includes("find"), browser.state().keyboard, browser.state().find]).toEqual([false, true, undefined]);
    box.type("late");
    expect(contents.did.at(-1)).toBe("focus");
  });

  it("Find's box moves aside where it would lie over what was found, and back", async () => {
    const contents = await searched();
    box.type("table");
    const at = (x: number, y: number, request = 1): unknown => {
      contents.emit("found-in-page", {}, { requestId: request, activeMatchOrdinal: 1, matches: 2, finalUpdate: true, selectionArea: { x, y, width: 40, height: 20 } });
      return box.at;
    };
    const usual = { x: 732, y: 44, width: 260, height: 32 };
    expect(at(20, 300)).toEqual(usual);
    // Beside it, or under it where there is no room.
    expect(at(600, 20)).toEqual({ ...usual, x: 572 });
    expect(at(600, 20, 9)).toEqual({ ...usual, x: 572 });
    window.views.length = 0;
    window.views.push("studio");
    browser.put({ ...PLACE, x: 600, width: 340 }, "none");
    expect(at(180, 20)).toEqual({ ...usual, y: 88 });
    expect(at(20, 300)).toEqual(usual);
  });

  it("Find's box lies under a menu that lies beside a narrow page, and opens behind no dialog", async () => {
    await searched();
    const view = window.views[1];
    browser.put(PLACE, "none", undefined, false);
    expect(window.views).toEqual(["find", "studio", view]);
    expect(window.webContents.focused).toBe(1);
    browser.put(PLACE, "none", undefined, true);
    expect(window.views).toEqual(["studio", view, "find"]);
    box.events.act({ do: "end" });
    browser.put(PLACE, "dialog");
    const { focused } = box;
    browser.act({ do: "find", tab: 1 });
    expect([box.focused, browser.state().find]).toEqual([focused, undefined]);
  });

  it("Find's box doesn't go from under the mouse, and a press right where it was is not the page's", async () => {
    const contents = await searched();
    box.type("table");
    const found = (x: number, y: number, more: object = {}): void => void contents.emit("found-in-page", {}, { requestId: contents.asks, activeMatchOrdinal: 1, matches: 2, finalUpdate: true, selectionArea: { x, y, width: 40, height: 20 }, ...more });
    const frame = window.getContentBounds();
    const press = (at = [frame.x + 740, frame.y + 50]): boolean => {
      let taken = false;
      contents.emit("before-mouse-event", { preventDefault: () => (taken = true) }, { type: "mouseDown", button: "left", x: (at[0] ?? 0) - frame.x - 240, y: (at[1] ?? 0) - frame.y - 40, globalX: at[0], globalY: at[1] });
      contents.emit("input-event", {}, { type: "mouseUp", button: "left" });
      return !taken;
    };
    const usual = box.at;
    let now = performance.now();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    expect(press()).toBe(true);
    // A press on its arrow leads to a match below it: it goes only when the mouse has been still.
    box.events.pressed();
    found(600, 20);
    expect([box.at, press()]).toEqual([usual, true]);
    now += 600;
    await vi.waitFor(() => expect(box.at).not.toEqual(usual), 1_500);
    // Only there, and the box keeps the keyboard.
    const { focused } = box;
    expect([press(), press([frame.x + 300, frame.y + 300]), press([])]).toEqual([false, true, false]);
    expect(box.focused).toBe(focused + 2);
    now += 600;
    expect(press()).toBe(true);
    // None so far is no answer yet.
    const aside = box.at;
    found(0, 0, { matches: 0, finalUpdate: false, selectionArea: { x: 0, y: 0, width: 0, height: 0 } });
    expect(box.at).toEqual(aside);
    // Two moves right after each other: both places are held.
    found(20, 300);
    found(600, 20);
    expect([press([frame.x + 900, frame.y + 50]), press([frame.x + 600, frame.y + 50]), press([frame.x + 300, frame.y + 50])]).toEqual([false, false, true]);
    now += 600;
    // A screen with a scale: one of the two ways to say where is enough.
    found(20, 300);
    let taken = false;
    contents.emit("before-mouse-event", { preventDefault: () => (taken = true) }, { type: "mouseDown", button: "left", x: 340, y: 10, globalX: 5_000, globalY: 5_000 });
    expect(taken).toBe(true);
    found(600, 20);
    now += 600;
    box.events.pressed();
    box.events.act({ do: "end" });
    expect([press([frame.x + 900, frame.y + 50]), press([frame.x + 600, frame.y + 50])]).toEqual([true, false]);
    now += 600;
    expect(press()).toBe(true);
    vi.restoreAllMocks();
  });

  it("Find ends with its tab, with the page and where the page is kept elsewhere, and what was being typed goes to nobody", async () => {
    const contents = await searched();
    let stopped = 0;
    const typed = (): number => {
      window.webContents.emit("before-input-event", { preventDefault: () => (stopped += 1) }, { type: "keyDown", key: "a", meta: false, control: false });
      return stopped;
    };
    box.type("table");
    contents.crashed = true;
    contents.emit("render-process-gone");
    expect([window.views, typed(), box.at]).toEqual([["studio"], 1, undefined]);
    browser.act({ do: "find", tab: 1 });
    expect(box.at).toBeUndefined();
    contents.crashed = false;
    contents.emit("did-navigate", {}, "https://a.example/");
    for (const ends of [() => browser.act({ do: "new" }), () => browser.act({ do: "corner", tab: 1 }) ?? browser.put(null, "none"), () => browser.put(null, "none")]) {
      browser.act({ do: "pick", tab: 1 });
      browser.put(PLACE, "none");
      browser.act({ do: "find", tab: 1 });
      expect(window.views.at(-1)).toBe("find");
      ends();
      expect(window.views).not.toContain("find");
      browser.act({ do: "corner-end", tab: 1 });
    }
  });

  it("the window comes back with the keyboard in Find's box, a page never has it, and its keys are the page's own", async () => {
    const contents = await searched();
    window.emit("blur");
    window.webContents.focus();
    window.emit("focus");
    expect(box.focused).toBe(2);
    const pressed = (key: string, more: object = {}): boolean => {
      let taken = false;
      box.events.key({ preventDefault: () => (taken = true) }, { type: "keyDown", key, meta: true, control: false, alt: false, shift: false, isAutoRepeat: false, ...more } as never);
      return taken;
    };
    expect([pressed("a", { meta: false }), pressed("v"), pressed("="), pressed("f"), pressed("f", { shift: true })]).toEqual([false, false, true, true, false]);
    expect([only(1)?.zoom, box.focused, box.told.at(-1)?.asked]).toEqual([110, 3, (box.told[0]?.asked ?? 0) + 1]);
    // Enter there is no press in the page, which could open a window with it.
    pressed("Enter", { meta: false });
    contents.openHandler({ url: "https://b.example/", disposition: "foreground-tab", referrer: { url: "" }, features: "" } as never);
    await settled();
    expect(browser.state().tabs).toHaveLength(1);
    expect(pressed("t")).toBe(true);
    expect(window.webContents.sent).toHaveLength(1);
    // Its process ended: the next time there is another.
    box.events.gone();
    expect(browser.state().find).toBeUndefined();
  });

  it("Find begins anew where the page put other content under a new address, but not where the search itself moved the page", async () => {
    const contents = await searched("https://a.example/one");
    const goes = (address: string): void => contents.emit("did-navigate-in-page", {}, address, true);
    box.type("table");
    answer(contents, 1, 1, 3);
    goes("https://a.example/one?place=2");
    expect(contents.asks).toBe(1);
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 1_100);
    goes("https://a.example/one?place=2#part");
    expect(contents.asks).toBe(1);
    goes("https://a.example/two");
    expect(contents.did.slice(-2)).toEqual(["find-end clearSelection", 'find table {"forward":true,"findNext":true}']);
    expect(box.told.at(-1)).not.toHaveProperty("found");
    vi.restoreAllMocks();
  });

  it("the next page is searched for the same words", async () => {
    const contents = await searched();
    box.type("table");
    answer(contents, 1, 1, 3);
    contents.emit("did-navigate", {}, "https://a.example/next");
    contents.emit("did-stop-loading");
    expect(contents.asks).toBe(2);
    expect(window.views.at(-1)).toBe("find");
  });

  it("Find's key is Studio's, and with Shift it stays the page's", async () => {
    const contents = await opened("https://a.example/");
    browser.put(PLACE, "none");
    const pressed = (shift: boolean): boolean => {
      let taken = false;
      contents.emit("before-input-event", { preventDefault: () => (taken = true) }, { type: "keyDown", key: shift ? "F" : "f", meta: true, control: false, alt: false, shift, isAutoRepeat: false });
      return taken;
    };
    expect([pressed(true), box.focused, pressed(false), box.focused, window.webContents.sent.length]).toEqual([false, 0, true, 1, 0]);
  });

  it("only the address that the owner sees goes to their own browser, and only of the page in front of them", async () => {
    outside.length = 0;
    const later = (ms: number): void => void vi.spyOn(performance, "now").mockReturnValue(performance.now() + ms);
    /** As the owner does it: they have seen the address for a while. */
    const seen = async (): Promise<void> => {
      await new Promise((done) => setTimeout(done, 150));
      later(600);
    };
    const press = (address?: unknown, id = 1): void => browser.act({ do: "outside", tab: id, address });
    const contents = await opened("https://a.example/?q=1#part");
    // Not in the first moment: a page may have gone there just before the press. The owner is told.
    press("https://a.example/?q=1#part");
    expect(only(1)?.trouble).toEqual({ reason: "no-other-browser", instead: false });
    await seen();
    press("https://a.example/");
    press();
    expect(outside).toEqual([]);
    press("https://a.example/?q=1#part");
    expect(outside).toEqual(["https://a.example/?q=1#part"]);
    vi.restoreAllMocks();

    // Of a very long one the window has only the beginning, so it isn't opened, however long it stood there.
    const long = `https://a.example/${"x".repeat(3_000)}`;
    contents.emit("did-navigate", {}, long);
    await seen();
    press(long.slice(0, 2_048));
    press(long);
    expect(outside).toHaveLength(1);
    vi.restoreAllMocks();

    contents.emit("did-navigate", {}, "https://fails.example/");
    await seen();
    press("https://fails.example/");
    await settled();
    expect(outside).toHaveLength(2);
    expect(only(1)?.trouble).toEqual({ reason: "no-other-browser", instead: false });
    vi.restoreAllMocks();
    await opened("https://b.example/");
    await seen();
    press("https://fails.example/");
    expect(outside).toHaveLength(2);
    vi.restoreAllMocks();
  });
});

describe("pages of this computer (D329)", () => {
  const DEV = "http://localhost:5173/";
  let own: ReadonlySet<number> | undefined;
  beforeEach(() => {
    own = new Set([4317]);
    browser = createOwnerBrowser({ letGoMs: LET_GO_MS, window: () => window as unknown as StudioWindow, tell: toldTo(), menu: () => undefined, search: () => "ecosia", outside: toOutside, findBox, leave: () => undefined, lookup: async (host) => [{ address: names[host] ?? "93.184.216.34", family: 4 }], studiosPorts: async () => own });
    browser.attend(window as unknown as StudioWindow);
  });
  const type = async (words: string, id = browser.state().open): Promise<void> => {
    browser.act({ do: "open", tab: id, words });
    await settled();
  };
  const last = () => electron.made.at(-1) as (typeof electron.made)[number];
  /** What a page is refused, and that it was. */
  const goes = (contents: (typeof electron.made)[number], event: string, url: string) => {
    const preventDefault = vi.fn();
    contents.emit(event, { url, isMainFrame: true, preventDefault });
    return preventDefault.mock.calls.length > 0;
  };

  it("typing one opens it, in a store and a proxy of its own that nothing saves", async () => {
    await opened();
    browser.act({ do: "new" });
    await type("localhost:5173");
    last().emit("did-navigate", {}, DEV);
    expect(last().loads).toEqual([DEV]);
    expect(tab(1)).toMatchObject({ address: DEV, page: true, local: true, trouble: null });
    expect(tab(0)).not.toHaveProperty("local");
    expect(electron.hooks.partitions).toEqual([["studio-own-tabs", { cache: false }], ["studio-local-1", { cache: false }]]);
    expect(String(electron.hooks.partitions[1])).not.toContain("persist:");
    expect(proxy.all).toHaveLength(2);
    expect(await request(last().id, DEV)).toEqual({ cancel: false });
  });

  it("each scheme, host and port is another, and the same one again shares its store", async () => {
    const all = ["localhost:5173", "127.0.0.1:5173", "[::1]:5173", "https://localhost:5173", "localhost:5174", "http://localhost:5173/other"];
    for (const words of all) {
      browser.act({ do: "new" });
      await type(words);
    }
    expect(electron.hooks.partitions).toHaveLength(5);
    expect(browser.state().tabs.every((one) => one.local === true)).toBe(true);
  });

  it("no page leads there: not by a link, a redirect, a window or a part of it, also once the owner allowed it", async () => {
    browser.act({ do: "new" });
    await type(DEV);
    const page = await opened();
    const store = electron.hooks.stores.get("studio-own-tabs");
    const asks = (url: string, resourceType: string) => new Promise((answer) => (store?.web.get("onBeforeRequest") as Listener)({ webContentsId: page.id, url, resourceType } as never, answer as never));
    expect(goes(page, "will-navigate", DEV)).toBe(true);
    expect(tab(1)?.trouble).toEqual({ reason: "local-link", instead: false, site: "localhost:5173" });
    expect(goes(page, "will-redirect", DEV)).toBe(true);
    for (const kind of ["mainFrame", "subFrame", "xhr", "image", "webSocket"]) expect(await asks(kind === "webSocket" ? "ws://localhost:5173/" : DEV, kind)).toEqual({ cancel: true });
    page.emit("input-event", {}, { type: "mouseUp" });
    expect(page.openHandler({ url: DEV, disposition: "foreground-tab", referrer: { url: "" }, features: "" } as never)).toEqual({ action: "deny" });
    // Nor does the line about it open anything.
    browser.act({ do: "open-window", tab: browser.state().open, site: "localhost:5173" });
    await settled();
    expect(browser.state().tabs).toHaveLength(2);
    expect(page.loads).toEqual(["https://tidewater.example/"]);
  });

  it("an address that failed on the way there doesn't stand in the field, so Enter alone allows nothing", async () => {
    const page = await opened();
    page.emit("did-fail-provisional-load", {}, -20, "", DEV, true);
    expect(tab()?.address).toBe("");
    browser.act({ do: "reload", tab: 1 });
    await settled();
    expect(electron.hooks.partitions).toHaveLength(1);
  });

  it("the web address of a kept site in its field doesn't get into the kept store by Enter alone", async () => {
    const make = (): void => void (browser = createOwnerBrowser({ window: () => window as unknown as StudioWindow, tell: () => undefined, menu: () => undefined, search: () => "ecosia", outside: toOutside, findBox, leave: () => undefined, lookup: async () => [{ address: "93.184.216.34", family: 4 }], studiosPorts: async () => own, storeFor: (address) => (address.startsWith("https://kept.example/") ? "kept" : "own") }));
    for (const [from, words] of [[DEV, "https://kept.example/in"], ["https://tidewater.example/", "https://kept.example/in"]] as const) {
      make();
      browser.act({ do: "new" });
      await type(from);
      last().emit("did-navigate", {}, from);
      last().emit("did-fail-provisional-load", {}, -20, "", words, true);
      expect(tab()?.address).toBe(words);
      await type(words);
      expect([last().loads, tab()?.kept, tab()?.local]).toEqual([[...(from === DEV ? [] : [from]), words], undefined, undefined]);
      // Typed, it does.
      await type(`${words}/2`);
      expect(tab()?.kept).toBe(true);
    }
  });

  it("Studio's own are refused, however they are typed, and so are all while Studio can't tell which those are", async () => {
    for (const words of ["localhost:4317", "[::1]:4317", "http://127.1:4317/status"]) {
      browser.act({ do: "new" });
      await type(words);
      expect(await request(last().id, last().loads[0] as string)).toEqual({ cancel: true });
      last().emit("did-fail-provisional-load", {}, -20, "", last().loads[0], true);
      expect(browser.state().tabs.at(-1)?.trouble).toEqual({ reason: "studio-address", instead: true });
    }
    own = undefined;
    browser.act({ do: "new" });
    await type(DEV);
    expect(await request(last().id, DEV)).toEqual({ cancel: true });
    last().emit("did-fail-provisional-load", {}, -20, "", DEV, true);
    expect(browser.state().tabs.at(-1)?.trouble?.reason).toBe("studio-unsure");
    // Asked anew each time.
    own = new Set([5173]);
    expect(await request(last().id, DEV)).toEqual({ cancel: true });
    own = new Set();
    expect(await request(last().id, DEV)).toEqual({ cancel: false });
  });

  it("other devices, and other names for this computer, stay refused", async () => {
    for (const words of ["192.168.1.4:3000", "http://10.0.0.7/", "app.localhost:3000", "http://0.0.0.0:3000", "http://127.0.0.2:3000"]) {
      browser.act({ do: "new" });
      await type(words);
      expect(browser.state().tabs.at(-1)?.trouble).toEqual({ reason: "not-local", instead: true });
    }
    expect(electron.made).toHaveLength(0);
  });

  it("the page may load from its own address and the web, but no frame of another site", async () => {
    browser.act({ do: "new" });
    await type(DEV);
    const page = last();
    page.emit("did-navigate", {}, DEV);
    for (const [url, kind] of [["http://localhost:5173/a.js", "script"], ["ws://localhost:5173/hmr", "webSocket"], ["https://cdn.example/a.js", "script"], ["http://localhost:5173/in", "subFrame"], ["blob:http://localhost:5173/1", "subFrame"]] as const) expect(await request(page.id, url, kind), url).toEqual({ cancel: false });
    for (const [url, kind] of [["https://ads.example/", "subFrame"], ["https://ads.example/", "object"], ["http://localhost:5174/", "xhr"], ["http://127.0.0.1:5173/", "xhr"], ["http://127.0.0.1:4317/status", "xhr"], ["http://192.168.1.1/", "image"], ["https://tidewater.example/", "mainFrame"]] as const) expect(await request(page.id, url, kind), url).toEqual({ cancel: true });
  });

  it("a link from it to the web opens an ordinary tab, and without the owner's press they are asked", async () => {
    browser.act({ do: "new" });
    await type(DEV);
    const page = last();
    page.emit("did-navigate", {}, DEV);
    expect(goes(page, "will-navigate", "https://tidewater.example/")).toBe(true);
    expect(browser.state().tabs).toHaveLength(1);
    expect(tab()?.trouble).toMatchObject({ reason: "window", site: "https://tidewater.example" });
    page.emit("input-event", {}, { type: "mouseUp" });
    expect(goes(page, "will-navigate", "https://tidewater.example/")).toBe(true);
    await settled();
    expect(browser.state().tabs).toHaveLength(2);
    expect(tab(1)).not.toHaveProperty("local");
    expect(last().loads).toEqual(["https://tidewater.example/"]);
    expect(electron.hooks.partitions.at(-1)).toEqual(["studio-own-tabs", { cache: false }]);
    expect(tab(0)).toMatchObject({ address: DEV, local: true });
  });

  it("sent on to the web before it has a page, the tab goes on as an ordinary one; to another address here, it is refused", async () => {
    browser.act({ do: "new" });
    await type(DEV);
    expect(goes(last(), "will-redirect", "http://localhost:4000/")).toBe(true);
    expect(tab()?.trouble).toMatchObject({ reason: "local-link", site: "localhost:4000" });
    await type(DEV);
    expect(goes(last(), "will-redirect", "https://tidewater.example/")).toBe(true);
    await new Promise((done) => setTimeout(done, 5));
    expect(tab()).not.toHaveProperty("local");
    expect(last().loads).toEqual(["https://tidewater.example/"]);
  });

  it("Enter on an address here that stands in the field allows it only in the tab it was typed in", async () => {
    const page = await opened();
    // Nothing is known to bring it there. If something did, it still wouldn't be the owner's word.
    page.emit("did-navigate", {}, DEV);
    expect(tab()?.address).toBe(DEV);
    await type(DEV);
    expect(electron.hooks.partitions).toHaveLength(1);
    browser.act({ do: "new" });
    await type(DEV);
    const local = last();
    local.emit("did-fail-provisional-load", {}, -20, "", "http://localhost:9999/", true);
    expect(tab(1)?.address).toBe("");
    local.emit("did-navigate", {}, "http://localhost:9999/");
    await type("http://localhost:9999/");
    expect(electron.hooks.partitions).toHaveLength(2);
    // Its own address is allowed already.
    local.emit("did-navigate", {}, DEV);
    await type(DEV);
    expect(electron.hooks.partitions).toHaveLength(2);
    expect(tab(1)).toMatchObject({ address: DEV, local: true });
  });

  it("its own window is a tab of the same store that can't talk to it, one for each press, and one to the web an ordinary tab", async () => {
    browser.act({ do: "new" });
    await type(DEV);
    const page = last();
    page.emit("did-navigate", {}, DEV);
    const opens = (url: string) => page.openHandler({ url, disposition: "foreground-tab", referrer: { url: DEV }, features: "" } as never);
    page.emit("input-event", {}, { type: "mouseUp" });
    expect(opens(`${DEV}two`)).toEqual({ action: "deny" });
    await settled();
    expect(tab(1)).toMatchObject({ local: true });
    expect([last().opener, electron.hooks.partitions.length]).toEqual([null, 1]);
    expect(opens(`${DEV}three`)).toEqual({ action: "deny" });
    expect(browser.state().tabs).toHaveLength(2);
    page.emit("input-event", {}, { type: "mouseUp" });
    expect(opens("https://tidewater.example/")).toEqual({ action: "deny" });
    await settled();
    expect(browser.state().tabs).toHaveLength(3);
    expect(browser.state().tabs.filter((one) => one.local === true)).toHaveLength(2);
    expect(last().opener).toBeNull();
  });

  it("one press opens one tab, and a move that was stopped already opens none", async () => {
    browser.act({ do: "new" });
    await type(DEV);
    const page = last();
    page.emit("did-navigate", {}, DEV);
    page.emit("input-event", {}, { type: "mouseUp" });
    page.emit("will-navigate", { url: "https://one.example/", defaultPrevented: true, preventDefault: () => undefined });
    expect(browser.state().tabs).toHaveLength(1);
    for (const site of ["one", "two", "three"]) goes(page, "will-navigate", `https://${site}.example/`);
    await settled();
    expect(browser.state().tabs).toHaveLength(2);
    expect(last().loads).toEqual(["https://one.example/"]);
  });

  it("its text can be read for the owner's question, a kept tab's never, and a kept tab doesn't lead there", async () => {
    browser = createOwnerBrowser({ letGoMs: LET_GO_MS, window: () => window as unknown as StudioWindow, tell: () => undefined, menu: () => undefined, search: () => "ecosia", outside: toOutside, findBox, leave: () => undefined, lookup: async () => [{ address: "93.184.216.34", family: 4 }], studiosPorts: async () => own, storeFor: (address) => (address.startsWith("https://bank.example") ? "kept" : "own") });
    browser.attend(window as unknown as StudioWindow);
    const answers = (contents: (typeof electron.made)[number], address: string): void => {
      contents.url = address;
      contents.answer = async () => ({ address, text: "High tide at 9", cut: false, password: false });
    };
    browser.act({ do: "new" });
    await type(DEV);
    last().emit("did-navigate", {}, DEV);
    answers(last(), DEV);
    expect(await browser.read(browser.state().open, DEV)).toMatchObject({ ok: true, site: "localhost" });
    const bank = await opened("https://bank.example/");
    answers(bank, "https://bank.example/");
    expect(tab(1)?.kept).toBe(true);
    expect(await browser.read(browser.state().open, "https://bank.example/")).toEqual({ ok: false, why: "unread" });
    expect(goes(bank, "will-navigate", DEV)).toBe(true);
    expect(tab(1)?.trouble).toMatchObject({ reason: "local-link", site: "localhost:5173" });
    bank.emit("input-event", {}, { type: "mouseUp" });
    bank.openHandler({ url: DEV, disposition: "foreground-tab", referrer: { url: "https://bank.example/" }, features: "" } as never);
    expect(browser.state().tabs).toHaveLength(2);
  });

  it("nothing that answers is said as that", async () => {
    browser.act({ do: "new" });
    await type(DEV);
    last().emit("did-fail-provisional-load", {}, -102, "", DEV, true);
    expect(tab()).toMatchObject({ address: DEV, trouble: { reason: "no-answer", instead: true } });
  });

  it("it doesn't go in the corner, and isn't told to those who ask for the ordinary tabs", async () => {
    browser.act({ do: "new" });
    await type(DEV);
    last().emit("did-navigate", {}, DEV);
    browser.put(PLACE, "none");
    browser.act({ do: "corner", tab: 1 });
    expect(browser.state()).not.toHaveProperty("corner");
    // As it stands, an ordinary one does.
    await opened();
    browser.put(PLACE, "none");
    browser.act({ do: "corner", tab: 2 });
    expect(browser.state()).toHaveProperty("corner");
    browser.act({ do: "close", tab: 2 });
    expect([browser.tabs("own"), browser.tabs("kept")]).toEqual([[], []]);
  });

  it("its port is let go of only when its store is led nowhere and has no connection left", async () => {
    browser.act({ do: "new" });
    await type(DEV);
    steps.length = 0;
    const failed = vi.spyOn(electron.FakeStore.prototype, "closeAllConnections").mockRejectedValueOnce(new Error("no"));
    browser.end("own");
    await settled();
    failed.mockRestore();
    expect(steps).toEqual(["refuse", "to http://127.0.0.1:0"]);
    browser.act({ do: "new" });
    await type(DEV);
    const stuck = vi.spyOn(electron.hooks.store, "setProxy").mockImplementation(never);
    browser.end("own");
    browser.act({ do: "new" });
    await type(DEV);
    expect([last().loads, stuck.mock.calls.length, proxy.closed]).toEqual([[DEV], 1, 0]);
    steps.length = 0;
    browser.end("own");
    await settled();
    expect(steps).toEqual(["refuse", "to http://127.0.0.1:0", "cut", "close"]);
  });

  it.each(["stop", "end"] as const)("%s ends its pages, empties what they stored and forgets that it was allowed", async (how) => {
    browser.act({ do: "new" });
    await type(DEV);
    const [page, store] = [last(), electron.hooks.stores.get("studio-local-1")];
    if (how === "stop") browser.stop();
    else browser.end("own");
    expect([page.destroyed, store?.cleared, steps.includes("refuse"), browser.state().tabs]).toEqual([true, 1, true, []]);
    await settled();
    expect(proxy.closed).toBe(1);
    browser.act({ do: "new" });
    await type(DEV);
    expect(electron.hooks.partitions.at(-1)).toEqual(["studio-local-2", { cache: false }]);
  });
});

describe("noticing a sign-in", () => {
  const SHOP = "https://shop.example/sign-in";
  let may: ReturnType<typeof vi.fn<(address: string) => Promise<boolean>>>;
  const make = (asks: boolean, reads = false, local = false): void => {
    const own = window;
    browser = createOwnerBrowser({ window: () => own as unknown as StudioWindow, tell: toldTo(), menu: () => undefined, search: () => "ecosia", outside: toOutside, leave: () => undefined, platform: "darwin", lookup: async () => [{ address: "1.1.1.1", family: 4 }], storeFor: (address) => (address.startsWith("https://kept.example/") ? "kept" : "own"), ...(asks ? { mayAsk: may } : {}), ...(reads ? { mayRead: async () => true } : {}), ...(local ? { studiosPorts: async () => new Set<number>() } : {}) });
  };
  beforeEach(() => {
    may = vi.fn(async () => true);
    make(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  });
  afterEach(() => void vi.useRealTimers());
  const wait = (ms = 700): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  const cookie = (store: string, more: object = {}, removed = false): void => electron.hooks.stores.get(store)?.cookies.emit("changed", {}, { name: "n", value: "v", domain: ".shop.example", session: false, httpOnly: true, ...more }, "explicit", removed);
  type Contents = (typeof electron.made)[number];
  async function at(address: string): Promise<Contents> {
    browser.act({ do: "new" });
    browser.act({ do: "open", tab: browser.state().open, words: address });
    await wait(10);
    const page = electron.made.at(-1) as Contents;
    arrives(page, address);
    await wait(10);
    return page;
  }
  const arrives = (page: Contents, address: string): void => {
    page.url = address;
    page.emit("did-navigate", {}, address);
  };
  /** The page says that the keyboard is in a password field, and afterwards that none is left. */
  async function signsIn(page: Contents, store = "studio-own-tabs", more: object = {}, removed = false): Promise<void> {
    page.answer = async () => true;
    page.emit("before-input-event", { preventDefault: () => undefined }, { type: "keyDown", key: "a" });
    await wait(10);
    page.answer = async () => false;
    cookie(store, more, removed);
    arrives(page, "https://shop.example/account");
    await wait();
  }
  const offers = () => browser.state().tabs.map((one) => one.offer);

  it("nothing that was typed outlives the page's crash", async () => {
    for (const crashes of [false, true]) {
      make(true, true);
      const page = await at("https://shop.example/in");
      page.answer = async () => true;
      page.emit("before-input-event", { preventDefault: () => undefined }, { type: "keyDown", key: "a" });
      await wait(10);
      page.answer = async () => ["https://shop.example", "ada", [111, 110, 101]];
      page.emit("before-mouse-event", {}, { type: "mouseDown", button: "left" });
      await wait(10);
      if (crashes) page.emit("render-process-gone");
      page.answer = async () => false;
      cookie("studio-own-tabs");
      arrives(page, "https://shop.example/account");
      await wait();
      expect(browser.takeLogin(browser.state().open as number, "shop.example")?.password.toString()).toBe(crashes ? undefined : "one");
    }
  });

  // Each place that asks whose tab it is, one by one: behind it nothing else would notice.
  it.each([["https://localhost:8443/in", "studio-local-1", true], ["https://kept.example/in", "studio-kept-tabs", true], [SHOP, "studio-own-tabs", false]])("of %s nothing is noticed, read or said unless it is an ordinary tab", async (address, store, none) => {
    make(true, true, true);
    const hints = hinted.at(-1) as (typeof hinted)[number];
    const told = { typed: vi.spyOn(hints, "typed"), pressed: vi.spyOn(hints, "pressed"), cookie: vi.spyOn(hints, "cookie"), moved: vi.spyOn(hints, "moved") };
    const page = await at(address);
    const host = new URL(address).hostname;
    page.emit("before-input-event", { preventDefault: () => undefined }, { type: "keyDown", key: "a" });
    page.emit("before-mouse-event", {}, { type: "mouseDown", button: "left" });
    cookie(store, { domain: host });
    vi.spyOn(hints, "offered").mockReturnValue(host);
    vi.spyOn(hints, "login").mockReturnValue({ site: new URL(address).origin, username: "ada" });
    expect({ typed: told.typed.mock.calls.length, pressed: told.pressed.mock.calls.length, cookie: told.cookie.mock.calls.length, address: told.moved.mock.lastCall?.[1].address(), offer: offers().at(-1), login: tab()?.login }).toEqual(
      none ? { typed: 0, pressed: 0, cookie: 0, address: undefined, offer: undefined, login: undefined } : { typed: 1, pressed: 1, cookie: 1, address, offer: host, login: { site: new URL(address).origin, username: "ada" } },
    );
  });
  it("what was read goes at once when its tab goes to a page of this computer, also one that never comes", async () => {
    make(true, true, true);
    const page = await at("https://shop.example/in");
    const alloc = vi.spyOn(Buffer, "alloc");
    page.answer = async () => true;
    page.emit("before-input-event", { preventDefault: () => undefined }, { type: "keyDown", key: "a" });
    await wait(10);
    page.answer = async () => ["https://shop.example", "ada", [111, 110, 101]];
    page.emit("before-mouse-event", {}, { type: "mouseDown", button: "left" });
    await wait(10);
    const passwords = (): string[] => alloc.mock.results.map(({ value }) => (value as Buffer).toString()).filter((text) => text.length === 3);
    expect(passwords()).toEqual(["one"]);
    browser.act({ do: "open", tab: browser.state().open, words: "localhost:5173" });
    expect(passwords()).toEqual(["\0\0\0"]);
    alloc.mockRestore();
  });

  it("is told as the host, until the owner says not now", async () => {
    await signsIn(await at(SHOP));
    expect([offers(), may.mock.calls]).toEqual([["shop.example"], [["https://shop.example/account"]]]);
    browser.act({ do: "not-now", tab: browser.state().open });
    expect(offers()).toEqual([undefined]);
  });
  it("a cookie that went, one that ends with Studio, and another site's say nothing", async () => {
    for (const [more, removed] of [[{}, true], [{ session: true }, false], [{ domain: "counter.example" }, false]] as const) await signsIn(await at(SHOP), "studio-own-tabs", more, removed);
    expect(offers()).toEqual([undefined, undefined, undefined]);
  });
  it("nothing is asked of a kept tab's page, nor of any where this is off", async () => {
    const kept = await at("https://kept.example/");
    await signsIn(kept, "studio-kept-tabs");
    expect(kept.read).toEqual([]);
    make(false);
    const page = await at(SHOP);
    await signsIn(page);
    expect([page.read, offers().at(-1)]).toEqual([[], undefined]);
  });
  it("tells of the tab in front that its sign-in may have gone through another site", async () => {
    const page = await at(SHOP);
    expect(tab()?.through).toBeUndefined();
    arrives(page, "https://login.example/");
    expect(tab()?.through).toBeUndefined();
    arrives(page, "https://shop.example/account");
    expect(tab()?.through).toBe(true);
    // Also after an address the owner typed, and from another tab: the sign-in is the same.
    browser.act({ do: "open", tab: browser.state().open, words: "https://shop.example/basket" });
    arrives(page, "https://shop.example/basket");
    expect(tab()?.through).toBe(true);
    await at("https://shop.example/");
    expect([tab(0)?.through, tab(1)?.through]).toEqual([undefined, true]);
    await at("https://bank.example/");
    expect(tab(2)?.through).toBeUndefined();
  });
  it("and that a window it opened and can reach went to another site", async () => {
    const page = await at(SHOP);
    page.emit("input-event", {}, { type: "mouseUp" });
    page.openHandler({ referrer: { url: SHOP, policy: "strict-origin-when-cross-origin" }, url: "https://login.example/", disposition: "background-tab" } as never);
    const popup = electron.made.at(-1) as Contents;
    expect(popup).not.toBe(page);
    arrives(popup, "https://login.example/");
    await wait(10);
    expect(tab()?.through).toBe(true);
  });
});

describe("filling in a saved login (D333)", () => {
  const SHOP = "https://shop.example/sign-in";
  const SITE = "https://shop.example";
  type Contents = (typeof electron.made)[number];
  let has: (address: string) => boolean;
  let page: Contents;
  let id: number;
  const wait = (ms = 1_500): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  const arrives = (at: Contents, address: string): void => {
    at.url = address;
    at.emit("did-navigate", {}, address);
  };
  const make = (more: object = {}): void => {
    const own = window;
    browser = createOwnerBrowser({ window: () => own as unknown as StudioWindow, tell: toldTo(), menu: () => undefined, search: () => "ecosia", outside: toOutside, leave: () => undefined, platform: "darwin", lookup: async () => [{ address: "1.1.1.1", family: 4 }], storeFor: (address) => (address.startsWith("https://kept.example/") ? "kept" : "own"), studiosPorts: async () => new Set<number>(), hasLogin: (address) => has(address), ...more });
  };
  async function at(address: string): Promise<void> {
    const before = electron.made.length;
    browser.act({ do: "new" });
    id = browser.state().open as number;
    browser.act({ do: "open", tab: id, words: address });
    // The guard's proxy is a real one, and starts by the real clock.
    for (let turn = 0; turn < 500 && electron.made.length === before; turn += 1) {
      await new Promise((done) => setImmediate(done));
      await wait(1);
    }
    page = electron.made.at(-1) as Contents;
    page.fillAnswer = async (what) => (what === "fill" ? "filled" : [`${SITE}/in`]);
    arrives(page, address);
    browser.put({ x: 0, y: 0, width: 400, height: 300 }, "none");
    await wait();
  }
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    has = (address) => address.startsWith(`${SITE}/`) || address.startsWith("https://kept.example/") || address.startsWith("https://localhost");
    make();
    await at(SHOP);
  });
  afterEach(() => void vi.useRealTimers());
  const fills = () => browser.state().tabs.map((tab) => tab.fills);
  const word = (): Buffer => Buffer.from("made-up");

  it("says that the page in front asks for a saved login, and takes it back", async () => {
    expect([fills(), (told.at(-1) as ReturnType<typeof browser.state> | undefined)?.tabs[0]?.fills]).toEqual([[SITE], SITE]);
    page.fillAnswer = async () => null;
    await wait();
    expect([fills(), (told.at(-1) as ReturnType<typeof browser.state> | undefined)?.tabs[0]?.fills]).toEqual([[undefined], undefined]);
    page.fillAnswer = async () => [`${SITE}/in`];
    await wait();
    has = () => false;
    expect(fills()).toEqual([undefined]);
  });
  it("looks at a page alike whether or not a login is saved for it, and says nothing of one that has none", async () => {
    const looks = async (saved: boolean): Promise<number> => {
      has = () => saved;
      await at(SHOP);
      const before = page.fillAsked.length;
      await wait(7_000);
      expect(fills().at(-1)).toBe(saved ? SITE : undefined);
      return page.fillAsked.length - before;
    };
    expect([await looks(true), await looks(false)]).toEqual([10, 10]);
  });
  it("asks no page of this computer, out of sight, or where it isn't offered", async () => {
    const asked = (): Promise<number> => wait(5_000).then(() => page.fillAsked.length);
    await at("https://localhost:8443/");
    expect([await asked(), await browser.fillIn(id, "https://localhost:8443")]).toEqual([0, undefined]);
    await at(SHOP);
    browser.put(null, "none");
    const before = page.fillAsked.length;
    expect(await asked()).toBe(before);
    make({ hasLogin: undefined });
    await at(SHOP);
    expect([await asked(), await browser.fillIn(id, SITE)]).toEqual([0, undefined]);
  });
  it("fills once, with everything looked at in between, and also in a kept tab", async () => {
    for (const address of [SHOP, "https://kept.example/in"]) {
      await at(address);
      page.fillAnswer = async (what) => (what === "fill" ? "filled" : []);
      const into = await browser.fillIn(id, new URL(address).origin);
      expect([await into?.fill("ada", word()), await into?.fill("ada", word())]).toEqual(["filled", "nothing"]);
      expect(page.fillAsked.filter((what) => what !== "look")).toEqual(["mark", "fill"]);
      into?.end();
    }
  });
  it("begins nothing for another site, a tab that isn't in front, a page that loads, or one that asks for no password", async () => {
    expect([await browser.fillIn(id, "https://www.shop.example"), await browser.fillIn(id + 1, SITE)]).toEqual([undefined, undefined]);
    const loading = vi.spyOn(page, "isLoadingMainFrame").mockReturnValue(true);
    expect(await browser.fillIn(id, SITE)).toBeUndefined();
    loading.mockRestore();
    for (const answer of [null, ["https://other.example/"]]) {
      page.fillAnswer = async () => answer;
      expect(await browser.fillIn(id, SITE)).toBeUndefined();
    }
    page.fillAnswer = async () => [];
    const old = id;
    browser.act({ do: "new" });
    expect(await browser.fillIn(old, SITE)).toBeUndefined();
    browser.act({ do: "pick", tab: old });
    const into = await browser.fillIn(old, SITE);
    expect([into !== undefined, await browser.fillIn(old, SITE)]).toEqual([true, undefined]);
  });

  const MOVES: readonly (readonly [string, () => void])[] = [
    ["a page that sets out", () => page.emit("did-start-navigation", { url: "https://shop.example/", isMainFrame: true, isSameDocument: false })],
    ["another page", () => arrives(page, SHOP)],
    ["another address in the page", () => page.emit("did-navigate-in-page", {}, `${SHOP}#b`, true)],
    ["another tab", () => browser.act({ do: "new" })],
    ["another screen", () => void browser.put(null, "none")],
    ["a closed tab", () => browser.act({ do: "close", tab: id })],
    ["a crash", () => page.emit("render-process-gone")],
    ["a lock of its store", () => browser.end("own")],
    ["Studio's end", () => browser.stop()],
  ];
  it.each(MOVES)("%s ends it at once, and nothing is filled", async (_name, moves) => {
    const into = await browser.fillIn(id, SITE);
    expect(into?.over.aborted).toBe(false);
    moves();
    expect([into?.over.aborted, await into?.fill("ada", word()), page.fillAsked.includes("fill")]).toEqual([true, "nothing", false]);
  });
  it.each([["at the press", "mark"], ["by its own word alone", "url"], ["by loading", "loads"], ["by losing its login", "login"]])("a page that changed %s gets nothing", async (_name, how) => {
    if (how === "mark") {
      page.fillAnswer = async () => (page.emit("did-start-navigation", { url: SHOP, isMainFrame: true, isSameDocument: false }), []);
      return expect(await browser.fillIn(id, SITE)).toBeUndefined();
    }
    const into = await browser.fillIn(id, SITE);
    if (how === "url") page.url = `${SITE}/other`;
    if (how === "loads") vi.spyOn(page, "isLoadingMainFrame").mockReturnValue(true);
    if (how === "login") has = () => false;
    expect([await into?.fill("ada", word()), page.fillAsked.includes("fill")]).toEqual(["nothing", false]);
  });
  it("a page that is stuck gets a script that runs out, and no error is told", async () => {
    let code = "";
    page.fillAnswer = async (what, text) => (what === "fill" ? ((code = text), await new Promise(() => undefined)) : []);
    const into = await browser.fillIn(id, SITE);
    const done = into?.fill("ada", word());
    await wait(6_000);
    expect(await done).toBe("unsure");
    expect(await browser.read(id, SHOP)).toEqual({ ok: false, why: "password" });
    const until = Number(/Date\.now\(\) > (\d+)/.exec(code)?.[1]);
    expect(until - Date.now()).toBeLessThanOrEqual(5_000);
    into?.end();
    page.fillAnswer = async (what) => (what === "fill" ? Promise.reject(new Error("made-up")) : []);
    expect(await (await browser.fillIn(id, SITE))?.fill("ada", word())).toBe("unsure");
  });
  it("nobody reads the page for Wright once it has a password, until it goes", async () => {
    const TEXT = { address: SHOP, text: "Hello there", cut: false, password: false };
    page.answer = async () => TEXT;
    const read = (address = SHOP) => browser.read(id, address);
    expect((await read()).ok).toBe(true);
    // One that says it filled nothing has none.
    page.fillAnswer = async (what) => (what === "fill" ? null : []);
    const none = await browser.fillIn(id, SITE);
    await none?.fill("ada", word());
    none?.end();
    expect((await read()).ok).toBe(true);
    page.fillAnswer = async (what) => (what === "fill" ? "filled" : []);
    const into = await browser.fillIn(id, SITE);
    // Read while it is filled in: what comes doesn't count either.
    page.answer = async () => (await into?.fill("ada", word()), TEXT);
    expect([await read(), await read(), await browser.still(id, SHOP)]).toEqual(Array(3).fill({ ok: false, why: "password" }));
    arrives(page, `${SITE}/account`);
    page.answer = async () => ({ ...TEXT, address: `${SITE}/account` });
    expect((await read(`${SITE}/account`)).ok).toBe(true);
  });
  it("a second try that fills nothing doesn't forget the first", async () => {
    for (const answer of ["filled", null]) {
      page.fillAnswer = async (what) => (what === "fill" ? answer : []);
      const into = await browser.fillIn(id, SITE);
      expect(await into?.fill("ada", word())).toBe(answer === null ? "nothing" : "filled");
      into?.end();
    }
    expect(await browser.read(id, SHOP)).toEqual({ ok: false, why: "password" });
  });
  it.each([false, true])("nor does anyone read the window it opened, also once the page itself is gone: %s", async (gone) => {
    page.emit("input-event", {}, { type: "mouseUp" });
    page.openHandler({ referrer: { url: SHOP, policy: "strict-origin-when-cross-origin" }, url: `${SITE}/help`, disposition: "foreground-tab" } as never);
    const popup = electron.made.at(-1) as Contents;
    arrives(popup, `${SITE}/help`);
    await wait(10);
    const child = browser.state().tabs.find((tab) => tab.address === `${SITE}/help`)?.id as number;
    popup.answer = async () => ({ address: popup.url, text: "Hello there", cut: false, password: false });
    const read = () => (browser.act({ do: "pick", tab: child }), browser.read(child, popup.url));
    expect((await read()).ok).toBe(true);
    browser.act({ do: "pick", tab: id });
    browser.put({ x: 0, y: 0, width: 400, height: 300 }, "none");
    const into = await browser.fillIn(id, SITE);
    expect(await into?.fill("ada", word())).toBe("filled");
    into?.end();
    if (gone) arrives(page, `${SITE}/account`);
    expect(await read()).toEqual({ ok: false, why: "password" });
    if (!gone) return;
    arrives(popup, `${SITE}/more`);
    expect((await read()).ok).toBe(true);
  });
  it("nor another tab of that site, for as long as the page stands", async () => {
    const first = id;
    const away = page;
    await at("https://help.shop.example/");
    const [second, other] = [id, page];
    other.answer = async () => ({ address: other.url, text: "Hello there", cut: false, password: false });
    const read = () => browser.read(second, other.url);
    expect((await read()).ok).toBe(true);
    browser.act({ do: "pick", tab: first });
    browser.put({ x: 0, y: 0, width: 400, height: 300 }, "none");
    const into = await browser.fillIn(first, SITE);
    expect(await into?.fill("ada", word())).toBe("filled");
    into?.end();
    browser.act({ do: "pick", tab: second });
    expect(await read()).toEqual({ ok: false, why: "password" });
    arrives(away, `${SITE}/account`);
    expect((await read()).ok).toBe(true);
  });
  it("gives each page that asks its own number, also at the same address", async () => {
    const on = () => browser.state().tabs[0]?.fillsOn;
    const first = on();
    page.emit("did-navigate-in-page", {}, `${SHOP}#b`, true);
    expect(on()).toBe(first);
    arrives(page, SHOP);
    await wait();
    expect([typeof first, typeof on(), on() === first]).toEqual(["number", "number", false]);
  });
  it("looks less often after a slow look, and never while Studio is minimised", async () => {
    const looks = async (ms: number): Promise<number> => {
      const before = page.fillAsked.length;
      await wait(ms);
      return page.fillAsked.length - before;
    };
    page.fillAnswer = () => new Promise((done) => setTimeout(done, 60, []));
    await wait(5_000);
    expect(await looks(9_180)).toBeLessThanOrEqual(4);
    page.fillAnswer = async () => [];
    await wait(5_000);
    expect(await looks(7_000)).toBe(10);
    vi.spyOn(window, "isMinimized").mockReturnValue(true);
    expect(await looks(7_000)).toBe(0);
  });
});
