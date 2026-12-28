import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROVEN_ON, handsOff } from "./hands-off";
import { createBrowserOnScreen, placeIn } from "./on-screen";
import type { BrowserEvent, BrowserResult } from "./types";

const WINDOW = { width: 1000, height: 700 };
const PLACE = { x: 200, y: 40, width: 800, height: 660 };

describe("a place in the window", () => {
  it("follows the window's zoom and never leaves the window", () => {
    expect(placeIn(PLACE, 1, WINDOW)).toEqual(PLACE);
    expect(placeIn({ x: 100.4, y: 20, width: 300, height: 200 }, 1.5, WINDOW)).toEqual({ x: 151, y: 30, width: 450, height: 300 });
    expect(placeIn({ x: -50, y: -10, width: 5_000, height: 5_000 }, 1, WINDOW)).toEqual({ x: 0, y: 0, ...WINDOW });
  });
  it("is nothing when it isn't a rectangle, is empty or is outside", () => {
    for (const bad of [null, undefined, "x", 4, {}, { ...PLACE, x: "1" }, { ...PLACE, width: Number.NaN }, { ...PLACE, height: Infinity }, { ...PLACE, width: 0 }, { ...PLACE, height: -5 }, { ...PLACE, x: 1_000 }]) expect(placeIn(bad, 1, WINDOW)).toBeUndefined();
  });
});

function setUp(can = true) {
  let open = false;
  let shown = false;
  const listeners: ((event: BrowserEvent) => void)[] = [];
  const emit = (kind: BrowserEvent["kind"]): void => listeners.forEach((listener) => listener({ at: "", kind }));
  const done: BrowserResult<undefined> = { ok: true, value: undefined };
  const browser = {
    show: vi.fn((_window: unknown, _bounds: unknown): BrowserResult<undefined> => {
      if (!open) return { ok: false, reason: "no-page", message: "" };
      if (!shown) {
        shown = true;
        emit("shown");
      }
      return done;
    }),
    hide: vi.fn((): BrowserResult<undefined> => {
      if (shown) {
        shown = false;
        emit("hidden");
      }
      return done;
    }),
    state: () => ({ open, shown }),
    onEvent: (listener: (event: BrowserEvent) => void) => (listeners.push(listener), () => undefined),
  };
  const focus = { window: true, studio: true };
  const contents = Object.assign(new EventEmitter(), { getZoomFactor: () => 1, isFocused: () => focus.studio, focus: vi.fn(() => void (focus.studio = true)) });
  const window = { webContents: contents, getContentBounds: () => ({ x: 9, y: 9, ...WINDOW }), isDestroyed: () => false, isFocused: () => focus.window };
  const told: boolean[] = [];
  const onScreen = createBrowserOnScreen({ can, browser, window: () => window as never, tell: (is) => void told.push(is) });
  return {
    browser,
    contents,
    focus,
    onScreen,
    told,
    opens: () => ((open = true), emit("opened")),
    ends: () => ((open = false), (shown = false), emit("ended")),
  };
}

describe("the page in Studio's window", () => {
  it("is put where the window says, moved with it, and taken out again", () => {
    const { browser, onScreen, opens, told } = setUp();
    opens();
    expect(browser.show).not.toHaveBeenCalled();
    expect(onScreen.put(PLACE)).toBe(true);
    expect(onScreen.put({ ...PLACE, width: 500 })).toBe(true);
    expect(browser.show.mock.calls.map(([, bounds]) => bounds)).toEqual([PLACE, { ...PLACE, width: 500 }]);
    expect(onScreen.put(null)).toBe(false);
    expect(told).toEqual([true, false]);
  });
  it("comes back by itself when the task's next page opens, but not once the owner has sent it to the background", () => {
    const { browser, onScreen, opens, ends, told } = setUp();
    // Asked for before there is a page.
    expect(onScreen.put(PLACE)).toBe(false);
    opens();
    ends();
    opens();
    expect(told).toEqual([true, false, true]);
    onScreen.put(null);
    ends();
    browser.show.mockClear();
    opens();
    expect(browser.show).not.toHaveBeenCalled();
  });
  it("goes when the window's own page starts afresh, and stays away", () => {
    const { browser, onScreen, opens } = setUp();
    opens();
    onScreen.put(PLACE);
    onScreen.forget();
    expect(browser.state().shown).toBe(false);
    browser.show.mockClear();
    opens();
    expect(browser.show).not.toHaveBeenCalled();
  });
  it("is never shown on a system where that is unproven", () => {
    const { browser, onScreen, opens } = setUp(false);
    expect(onScreen.can).toBe(false);
    opens();
    expect(onScreen.put(PLACE)).toBe(false);
    opens();
    expect(browser.show).not.toHaveBeenCalled();
    // Taking a system off this list, or putting one on, goes with its window test (e2e/browser-input.spec.ts).
    expect(PROVEN_ON).toEqual(["linux"]);
  });
  it("goes to the background when the place makes no sense", () => {
    const { browser, onScreen, opens } = setUp();
    opens();
    onScreen.put(PLACE);
    expect(onScreen.put({ x: "0" })).toBe(false);
    expect(browser.state().shown).toBe(false);
  });
});

describe("the keyboard, after a click on the page", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const clickOnPage = (s: ReturnType<typeof setUp>): void => {
    s.focus.studio = false;
    s.contents.emit("blur");
  };

  it("goes back to Studio, also when the first try comes too early", () => {
    const s = setUp();
    s.opens();
    s.onScreen.put(PLACE);
    s.contents.focus.mockImplementationOnce(() => undefined);
    clickOnPage(s);
    expect(s.contents.focus).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(s.contents.focus).toHaveBeenCalledTimes(2);
  });
  it("is left alone when another app has it, when the page isn't shown, and after a few tries", () => {
    const s = setUp();
    s.opens();
    s.onScreen.put(PLACE);
    s.focus.window = false;
    clickOnPage(s);
    vi.runAllTimers();
    expect(s.contents.focus).not.toHaveBeenCalled();
    s.focus.window = true;
    s.contents.focus.mockImplementation(() => undefined);
    clickOnPage(s);
    vi.runAllTimers();
    expect(s.contents.focus).toHaveBeenCalledTimes(10);
    s.onScreen.put(null);
    s.contents.focus.mockClear();
    clickOnPage(s);
    vi.runAllTimers();
    expect(s.contents.focus).not.toHaveBeenCalled();
  });
});

describe("hands off", () => {
  const line = (over: object = {}) => Object.assign(new EventEmitter(), { isAttached: () => true, attach: vi.fn(), sendCommand: vi.fn(async () => ({})) }, over);
  it("asks Chromium to ignore all input, and says so when that ends", async () => {
    const it = line();
    const lost = vi.fn();
    expect(await handsOff({ debugger: it as never }, lost)).toBe(true);
    expect(it.sendCommand).toHaveBeenCalledWith("Input.setIgnoreInputEvents", { ignore: true });
    it.emit("detach");
    expect(lost).toHaveBeenCalledOnce();
  });
  it("is false, never true, when it can't", async () => {
    const no = vi.fn();
    expect(await handsOff({ debugger: line({ isAttached: () => false, attach: () => { throw new Error("no"); } }) as never }, no)).toBe(false);
    expect(await handsOff({ debugger: line({ sendCommand: async () => Promise.reject(new Error("no")) }) as never }, no)).toBe(false);
  });
});
