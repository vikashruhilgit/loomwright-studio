// When the floating window is there, what it may do, and what it is told (D323). Real windows are in `e2e/floating.spec.ts`.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FloatingShown } from "../src/api/contract";
import type { FloatingNative } from "./floating-native";

type Listener = (...args: unknown[]) => void;
const electron = vi.hoisted(() => {
  const emitter = () => {
    const all = new Map<string, Set<Listener>>();
    const on = (name: string, l: Listener) => void all.set(name, (all.get(name) ?? new Set()).add(l));
    return { on, once: on, off: (name: string, l: Listener) => void all.get(name)?.delete(l), removeAllListeners: (name: string) => void all.delete(name), emit: (name: string, ...args: unknown[]) => [...(all.get(name) ?? [])].forEach((l) => l(...args)), count: (name: string) => all.get(name)?.size ?? 0 };
  };
  const made: FakeWindow[] = [];
  class FakeWindow {
    options: Record<string, unknown>;
    events = emitter();
    on = this.events.on;
    removeAllListeners = this.events.removeAllListeners;
    log: string[] = [];
    visible = false;
    destroyed = false;
    focusable = false;
    bounds = { x: 0, y: 0, width: 0, height: 0 };
    page = "";
    spaces: unknown;
    handlers = new Map<string, (event: unknown, value: unknown) => unknown>();
    sent: unknown[] = [];
    opens: (() => unknown) | undefined;
    webContents = Object.assign(emitter(), {
      ipc: { handle: (channel: string, h: (event: unknown, value: unknown) => unknown) => void this.handlers.set(channel, h) },
      send: (_channel: string, view: unknown) => void this.sent.push(view),
      setWindowOpenHandler: (h: () => unknown) => void (this.opens = h),
      focus: () => undefined,
    });
    constructor(options: Record<string, unknown>) {
      this.options = options;
      // As Electron's own class does.
      for (const event of ["show", "hide"]) this.on(event, () => { if (this.destroyed) throw new TypeError("Object has been destroyed"); });
      made.push(this);
    }
    setVisibleOnAllWorkspaces(on: boolean, how: unknown) { this.spaces = [on, how]; }
    setBounds(b: typeof this.bounds) { this.bounds = b; }
    getBounds() { return this.bounds; }
    setPosition(x: number, y: number) { this.bounds = { ...this.bounds, x, y }; }
    async loadFile(page: string) { this.page = page; }
    showInactive() { this.visible = true; this.log.push("show"); }
    hide() { this.visible = false; this.log.push("hide"); }
    isVisible() { return this.visible; }
    isDestroyed() { return this.destroyed; }
    getNativeWindowHandle() { return Buffer.alloc(8); }
    destroy() { this.destroyed = true; this.visible = false; }
    setFocusable(on: boolean) { this.focusable = on; }
    focus() { this.log.push("focus"); }
    invalidateShadow() { return undefined; }
  }
  const main = { id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } };
  return { emitter, made, FakeWindow, app: Object.assign(emitter(), { active: false, isActive: () => electron.app.active, focus: () => undefined as unknown }), handlers: new Map<string, (event: unknown, value?: unknown) => unknown>(), cursor: { x: 0, y: 0 }, displays: [main], main, screen: emitter() };
}) as never as {
  emitter: () => { on: (n: string, l: Listener) => void; emit: (n: string, ...a: unknown[]) => void; count: (n: string) => number };
  made: any[];
  FakeWindow: new (o: Record<string, unknown>) => unknown;
  app: any;
  handlers: Map<string, (event: unknown, value?: unknown) => Promise<unknown>>;
  cursor: { x: number; y: number };
  displays: { id: number; workArea: { x: number; y: number; width: number; height: number } }[];
  main: { id: number; workArea: { x: number; y: number; width: number; height: number } };
  screen: any;
};
vi.mock("electron", () => ({
  BrowserWindow: electron.FakeWindow,
  app: electron.app,
  ipcMain: { handle: (channel: string, h: (event: unknown, value?: unknown) => Promise<unknown>) => void electron.handlers.set(channel, h) },
  screen: Object.assign(electron.screen, { getPrimaryDisplay: () => electron.main, getAllDisplays: () => electron.displays, getCursorScreenPoint: () => electron.cursor }),
}));

/** Hidden first, while macOS still knows that the keyboard was borrowed. Otherwise Studio's own window gets it. */
const MAC = process.platform === "darwin";
const { createFloating, floatingOptions, parseShown } = await import("./floating");
const SHOWN: FloatingShown = { state: "listening", mic: "mute", title: "Listening", words: "Go ahead", level: 0, needs: 0 };
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((done) => setImmediate(done));
};

/** Studio's own window. In front is what `inFront` asks of it, on a Mac and elsewhere. */
function studioWindow() {
  const window = Object.assign(electron.emitter(), {
    front: true,
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isFocused: () => window.front,
    webContents: Object.assign(electron.emitter(), { isDestroyed: () => false, sent: [] as [string, unknown][], send: (channel: string, value: unknown) => void window.webContents.sent.push([channel, value]) }),
  });
  return window;
}

async function setup(on = true, native: FloatingNative | undefined = { quiet: () => true, keys: (_handle, has) => (electron.made.at(-1).log.push(has ? "focus" : "no keys"), true) }) {
  const dir = mkdtempSync(join(tmpdir(), "floating-"));
  const studio = studioWindow();
  const showStudio = vi.fn();
  const floating = createFloating({ dir: () => dir, page: "/app/floating.html", preload: "/app/floating-preload.cjs", shows: true, studio: () => studio as never, showStudio, native: () => native });
  floating.attend(studio as never);
  const own = { sender: studio.webContents };
  const call = async (name: string, value?: unknown) => electron.handlers.get(`studio:floating:${name}`)?.(own, value);
  const front = (is: boolean) => {
    studio.front = electron.app.active = is;
    studio.emit(is ? "focus" : "blur");
    electron.app.emit(is ? "did-become-active" : "did-resign-active");
  };
  front(true);
  if (on) await call("set", { on: true });
  const tell = async (shown: FloatingShown | null) => {
    await call("tell", shown);
    const last = electron.made.at(-1);
    if (last !== undefined && !last.destroyed && last.sent.length === 0) last.webContents.emit("did-finish-load");
  };
  const wants = () => studio.webContents.sent.filter(([c]) => c === "studio:floating:wants").map(([, w]) => w);
  const press = (button: string) => electron.made.at(-1).handlers.get("studio:floating-window:press")({}, button);
  const drag = (step: string, x: number, y: number) => {
    Object.assign(electron.cursor, { x, y });
    return electron.made.at(-1).handlers.get("studio:floating-window:drag")({}, step);
  };
  return { dir, studio, showStudio, floating, call, front, tell, wants, press, drag, window: () => electron.made.at(-1), there: () => electron.made.filter((w) => !w.destroyed).length };
}

beforeEach(() => {
  electron.made.length = 0;
  electron.handlers.clear();
  electron.displays.splice(0, 9, electron.main);
});
afterEach(() => vi.restoreAllMocks());

describe("when it is there", () => {
  it("off at first: a talk makes no window, and Studio's window is asked for nothing", async () => {
    const t = await setup(false);
    t.front(false);
    await t.tell(SHOWN);
    expect(electron.made).toHaveLength(0);
    expect(await t.call("wants:get")).toBe("off");
    expect(t.floating.menu()).toEqual([]);
  });

  it("off, it asks nothing of Electron or macOS, whatever Studio's window does", async () => {
    const native = { quiet: vi.fn(() => true), keys: vi.fn(() => true) };
    const t = await setup(false, native);
    await t.call("get");
    const menuChanged = vi.fn();
    t.floating.onMenu(menuChanged);
    // Whatever could take the keyboard, or even ask who has it.
    const asked = [vi.spyOn(electron.app, "focus"), vi.spyOn(electron.app, "isActive"), vi.spyOn(t.studio, "isFocused"), vi.spyOn(t.studio, "isVisible"), vi.spyOn(t.studio, "isMinimized"), native.quiet, native.keys, menuChanged, t.showStudio];
    for (const event of ["minimize", "hide", "blur", "restore", "show", "focus"]) t.studio.emit(event);
    for (const event of ["did-resign-active", "did-become-active"]) electron.app.emit(event);
    expect(asked.map((call) => call.mock.calls.length)).toEqual(asked.map(() => 0));
    expect(electron.made).toHaveLength(0);
    expect(t.studio.webContents.sent).toEqual([]);
  });

  it("no window without a talk, and none after it", async () => {
    const t = await setup();
    t.front(false);
    expect(electron.made).toHaveLength(0);
    await t.tell(SHOWN);
    expect(t.there()).toBe(1);
    expect(t.window().visible).toBe(true);
    await t.tell(null);
    expect(t.there()).toBe(0);
    expect(electron.screen.count("display-added")).toBe(0);
  });

  it("only while Studio isn't in front", async () => {
    const t = await setup();
    await t.tell(SHOWN);
    expect(t.window().visible).toBe(false);
    t.front(false);
    expect(t.window().visible).toBe(true);
    t.front(true);
    expect(t.window().visible).toBe(false);
    expect(t.wants()).toEqual(["front", "seen", "front"]);
  });

  it("goes when the setting is turned off, and when Studio's window goes, reloads or crashes", async () => {
    const t = await setup();
    t.front(false);
    await t.tell(SHOWN);
    await t.call("set", { on: false });
    expect(t.there()).toBe(0);
    await t.call("set", { on: true });
    for (const end of [() => t.studio.emit("closed"), () => t.studio.webContents.emit("render-process-gone"), () => t.studio.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false })]) {
      await t.tell(SHOWN);
      expect(t.there()).toBe(1);
      end();
      expect(t.there()).toBe(0);
    }
  });

  it("hidden by the owner it stays away for this talk, comes back by the menu, and with the next talk", async () => {
    const t = await setup();
    const changed = vi.fn();
    t.floating.onMenu(changed);
    t.front(false);
    await t.tell(SHOWN);
    expect(t.floating.menu().map((i) => i.label)).toEqual(["Hide floating Wright", "Use floating Wright with the keyboard"]);
    t.press("hide");
    expect(t.there()).toBe(0);
    await t.tell({ ...SHOWN, state: "needs", needs: 1 });
    t.front(true);
    t.front(false);
    expect(t.there()).toBe(0);
    expect(t.floating.menu().map((i) => i.label)).toEqual(["Show floating Wright"]);
    t.floating.press("floating");
    expect(t.there()).toBe(1);
    t.floating.press("floating");
    expect(t.there()).toBe(0);
    await t.tell(null);
    await t.tell(SHOWN);
    expect(t.there()).toBe(1);
    expect(changed).toHaveBeenCalled();
  });

  it("goes at once when Studio quits, and no other one opens", async () => {
    const t = await setup();
    t.front(false);
    await t.tell(SHOWN);
    t.floating.end();
    expect(t.there()).toBe(0);
    await t.tell({ ...SHOWN, needs: 1 });
    t.front(true);
    t.front(false);
    expect(electron.made).toHaveLength(1);
  });

  it("a late word from macOS that it is hidden, once it is gone, throws nothing", async () => {
    const t = await setup();
    t.front(false);
    await t.tell(SHOWN);
    t.front(true);
    await t.tell(null);
    expect(() => t.window().events.emit("hide")).not.toThrow();
  });

  it("goes if its own page crashes, and the talk isn't touched", async () => {
    const t = await setup();
    t.front(false);
    await t.tell(SHOWN);
    t.window().webContents.emit("render-process-gone");
    expect(t.there()).toBe(0);
    expect(t.studio.webContents.sent.filter(([c]) => c === "studio:floating:press")).toEqual([]);
    expect(t.floating.menu().map((i) => i.id)).toEqual(["floating"]);
  });
});

describe("its form", () => {
  const small = (t: Awaited<ReturnType<typeof setup>>) => t.window().sent.at(-1).small;

  it("starts as the owner chose, and opens by itself once for each thing that needs them", async () => {
    const t = await setup();
    await t.call("set", { small: true });
    t.front(false);
    await t.tell(SHOWN);
    expect(small(t)).toBe(true);
    expect(t.window().bounds.width).toBe(62);
    await t.tell({ ...SHOWN, state: "needs", needs: 1 });
    expect(small(t)).toBe(false);
    t.press("small");
    await t.tell({ ...SHOWN, needs: 1 });
    await t.tell({ ...SHOWN, state: "needs", needs: 1 });
    expect(small(t)).toBe(true);
    await t.tell({ ...SHOWN, state: "needs", needs: 2 });
    expect(small(t)).toBe(false);
    t.press("small");
    t.press("big");
    expect(small(t)).toBe(false);
  });

  it("is dragged with the pointer, and stands there again in the next talk", async () => {
    const t = await setup();
    t.front(false);
    await t.tell(SHOWN);
    const { x, y } = t.window().bounds;
    t.drag("move", 0, 0);
    expect(t.window().bounds).toMatchObject({ x, y });
    t.drag("start", 1000, 800);
    t.drag("move", 700, 500);
    expect(t.window().bounds).toMatchObject({ x: x - 300, y: y - 300 });
    t.drag("end", 700, 500);
    await t.tell(null);
    await t.tell(SHOWN);
    expect(t.window().bounds).toMatchObject({ x: x - 300, y: y - 300 });
    expect(JSON.parse(readFileSync(join(t.dir, "floating-place.json"), "utf8"))).toMatchObject({ screen: 1 });
  });

  it("comes onto the main screen when its own goes away, and goes back with it", async () => {
    const second = { id: 2, workArea: { x: 1440, y: 0, width: 1000, height: 900 } };
    electron.displays.push(second);
    const t = await setup();
    t.front(false);
    await t.tell(SHOWN);
    t.drag("start", 1200, 850);
    t.drag("end", 2100, 700);
    const { x } = t.window().bounds;
    expect(x).toBeGreaterThan(1440);
    electron.displays.pop();
    electron.screen.emit("display-removed");
    expect(t.window().bounds.x + 366).toBeLessThanOrEqual(1448);
    electron.displays.push(second);
    electron.screen.emit("display-added");
    expect(t.window().bounds.x).toBe(x);
  });
});

describe("the keyboard", () => {
  it("is never taken, unless the owner asks in the menu, and Esc gives it back", async () => {
    const t = await setup();
    t.front(false);
    await t.tell(SHOWN);
    expect(floatingOptions("p").focusable).toBe(false);
    t.press("mute");
    expect([t.window().focusable, t.window().log]).toEqual([false, ["show"]]);
    t.floating.press("floating-keys");
    expect([t.window().focusable, t.window().log.at(-1), t.window().sent.at(-1).keys]).toEqual([true, "focus", true]);
    t.press("keys-off");
    expect([t.window().focusable, t.window().log.slice(2), t.window().sent.at(-1).keys]).toEqual([false, MAC ? ["hide", "no keys", "show"] : ["hide", "show"], false]);
    t.floating.press("floating-keys");
    t.window().webContents.emit("blur");
    expect([t.window().focusable, t.window().visible, t.window().sent.at(-1).keys]).toEqual([false, true, false]);
  });
});

describe.runIf(MAC)("a Mac that can't keep it from taking the keyboard", () => {
  it("has no such window, and Settings is told", async () => {
    for (const quiet of [undefined, () => false]) {
      const t = await setup(true, quiet === undefined ? (null as never) : { quiet, keys: () => false });
      t.front(false);
      await t.tell(SHOWN);
      expect(t.there()).toBe(0);
      expect(t.floating.menu()).toEqual([]);
      expect(await t.call("get")).toBeNull();
    }
  });
});

describe("what comes in and goes out", () => {
  it("passes on only presses about the talk; Open Studio only opens Studio", async () => {
    const t = await setup();
    t.front(false);
    await t.tell(SHOWN);
    for (const b of ["mute", "unmute", "carry-on", "end", "approve", { b: 1 }, "open"]) t.press(b as string);
    expect(t.studio.webContents.sent.filter(([c]) => c === "studio:floating:press").map(([, p]) => p)).toEqual(["mute", "unmute", "carry-on", "end"]);
    expect(t.showStudio).toHaveBeenCalledTimes(1);
  });

  it("hears only Studio's own window, and only what is one of its states", async () => {
    const t = await setup();
    t.front(false);
    for (const name of ["get", "set", "wants:get", "tell"]) await expect(electron.handlers.get(`studio:floating:${name}`)?.({ sender: {} }, SHOWN)).rejects.toThrow("refused");
    for (const bad of [undefined, 1, {}, { ...SHOWN, state: "card" }, { ...SHOWN, mic: "open" }, { ...SHOWN, level: 9 }, { ...SHOWN, needs: -1 }, { ...SHOWN, words: 1 }]) {
      expect(parseShown(bad)).toBeUndefined();
      await t.tell(bad as never);
    }
    expect(electron.made).toHaveLength(0);
    expect(parseShown({ ...SHOWN, words: "x".repeat(900), more: "secret" })).toEqual({ ...SHOWN, words: "x".repeat(200) });
  });

  it("has the main window's protections, a page of the app alone, and no way out of it", async () => {
    const t = await setup();
    t.front(false);
    await t.tell(SHOWN);
    const { options, page, opens, webContents, spaces } = t.window();
    expect(options.webPreferences).toMatchObject({ preload: "/app/floating-preload.cjs", contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true });
    expect(page).toBe("/app/floating.html");
    expect(opens()).toEqual({ action: "deny" });
    const preventDefault = vi.fn();
    webContents.emit("will-navigate", { preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(spaces).toEqual([true, { visibleOnFullScreen: false, skipTransformProcessType: true }]);
    await settle();
  });
});
