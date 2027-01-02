// The frame each computer draws: the Mac's approved one word for word, and Windows' own buttons over Studio's title bar
// in the theme that is on, or in Windows' colours under a contrast theme.
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";

const theme = vi.hoisted(() => ({ dark: false, contrast: false, taskbar: false, window: "#000000ff", on: undefined as unknown as EventEmitter, colours: undefined as unknown as EventEmitter }));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  theme.on = new EventEmitter();
  theme.colours = new EventEmitter();
  return {
    nativeTheme: Object.defineProperties(theme.on, {
      shouldUseDarkColors: { get: () => theme.dark },
      shouldUseDarkColorsForSystemIntegratedUI: { get: () => theme.taskbar },
      shouldUseHighContrastColors: { get: () => theme.contrast },
    }),
    systemPreferences: Object.assign(theme.colours, { getColor: (name: string) => ({ window: theme.window, "window-text": "#ffff00ff" })[name] }),
  };
});

const { FRAME_COLOURS, TITLE_BAR_HEIGHT, followTheme, macFrame, taskbarIsDark, windowsFrame } = await import("./window-frame");
const css = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");

beforeEach(() => Object.assign(theme, { dark: false, contrast: false, taskbar: false, window: "#000000ff" }));

describe("the window's frame", () => {
  it("is the approved one on the Mac", () => {
    // Solid since the look with depth: the sidebar is one surface with the page, so there is nothing to see through.
    expect(macFrame()).toEqual({ titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 18 }, backgroundColor: "#f0f0f6" });
    theme.dark = true;
    expect(macFrame()).toMatchObject({ backgroundColor: "#131318" });
  });

  it("takes its colours and its height from the design's own", () => {
    const values = (name: string): string[] => [...css.matchAll(new RegExp(`--${name}: ([^;]+);`, "g"))].map((m) => m[1]?.toLowerCase() ?? "");
    expect(new Set(values("ground"))).toEqual(new Set([FRAME_COLOURS.light.ground, FRAME_COLOURS.dark.ground]));
    expect(new Set(values("ink"))).toEqual(new Set([FRAME_COLOURS.light.ink, FRAME_COLOURS.dark.ink]));
    expect(values("titlebar-height")).toEqual([`${TITLE_BAR_HEIGHT}px`]);
  });

  it("has Windows' buttons over a solid ground, in the theme that is on", () => {
    expect(windowsFrame()).toEqual({ titleBarStyle: "hidden", titleBarOverlay: { color: "#00000000", symbolColor: "#1a1a22", height: 52 }, backgroundColor: "#f0f0f6", autoHideMenuBar: true });
    theme.dark = true;
    expect(windowsFrame()).toMatchObject({ titleBarOverlay: { symbolColor: "#ececf2" }, backgroundColor: "#131318" });
    theme.contrast = true;
    expect(windowsFrame()).toMatchObject({ titleBarOverlay: { symbolColor: "#ffff00" }, backgroundColor: "#000000" });
  });

  it("knows a dark taskbar from a light one, by the contrast theme's own ground when one is on", () => {
    expect(taskbarIsDark()).toBe(false);
    theme.taskbar = true;
    expect(taskbarIsDark()).toBe(true);
    // Windows' light contrast theme, over a dark one: it still answers "dark".
    Object.assign(theme, { contrast: true, window: "#fffaefff" });
    expect(taskbarIsDark()).toBe(false);
    Object.assign(theme, { taskbar: false, window: "#202020ff" });
    expect(taskbarIsDark()).toBe(true);
  });

  it("follows the theme while the window is open, and lets go of it after", () => {
    const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, setBackgroundColor: vi.fn(), setTitleBarOverlay: vi.fn() });
    followTheme(window as unknown as BrowserWindow, true);
    theme.dark = true;
    theme.on.emit("updated");
    expect(window.setBackgroundColor).toHaveBeenLastCalledWith("#131318");
    expect(window.setTitleBarOverlay).toHaveBeenLastCalledWith({ color: "#00000000", symbolColor: "#ececf2", height: 52 });
    theme.contrast = true;
    theme.colours.emit("color-changed");
    expect(window.setBackgroundColor).toHaveBeenLastCalledWith("#000000");
    window.emit("closed");
    expect([theme.on.listenerCount("updated"), theme.colours.listenerCount("color-changed")]).toEqual([0, 0]);
  });

  it("follows the theme on the Mac too, which has no buttons of ours to colour", () => {
    const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, setBackgroundColor: vi.fn(), setTitleBarOverlay: vi.fn() });
    followTheme(window as unknown as BrowserWindow, false);
    theme.dark = true;
    theme.on.emit("updated");
    expect(window.setBackgroundColor).toHaveBeenLastCalledWith("#131318");
    expect(window.setTitleBarOverlay).not.toHaveBeenCalled();
  });
});
