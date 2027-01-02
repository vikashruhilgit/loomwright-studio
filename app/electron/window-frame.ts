// The window's frame, which each computer draws its own way. The Mac's is the approved one: a 52px title bar with inset
// traffic lights; the page and the sidebar cover it whole, in `--ground`. On Windows its own minimise, maximise and close buttons sit over Studio's
// title bar (`titleBarOverlay`), and nothing is see-through: the window's ground is Studio's own, or Windows' own colours
// while the owner uses a contrast theme.
import { nativeTheme, systemPreferences } from "electron";
import type { BaseWindow, BrowserWindowConstructorOptions, TitleBarOverlayOptions } from "electron";

/** The title bar's height: `--titlebar-height` in `src/styles/tokens.css`. */
export const TITLE_BAR_HEIGHT = 52;

/** `--ground` and `--ink` of each theme in `src/styles/tokens.css`; `window-frame.test.ts` pins them to it. */
export const FRAME_COLOURS = Object.freeze({
  light: { ground: "#f0f0f6", ink: "#1a1a22" },
  dark: { ground: "#131318", ink: "#ececf2" },
});

export const MAC_FRAME: BrowserWindowConstructorOptions = Object.freeze({ titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 18 } });

const macGround = (): string => FRAME_COLOURS[nativeTheme.shouldUseDarkColors ? "dark" : "light"].ground;

/** The Mac's frame over Studio's own ground: nothing in the window is see-through any more (D343), so macOS blurs nothing under it. */
export function macFrame(): BrowserWindowConstructorOptions {
  return { ...MAC_FRAME, backgroundColor: macGround() };
}

interface WindowsLook {
  readonly ground: string;
  readonly overlay: TitleBarOverlayOptions;
}

/** Windows' own colour as `#RRGGBB`. It comes with its alpha at the end, where a window reads the first pair as alpha. */
const systemColour = (name: "window" | "window-text"): string => systemPreferences.getColor(name).slice(0, 7);

function windowsLook(): WindowsLook {
  const { ground, ink } = nativeTheme.shouldUseHighContrastColors
    ? { ground: systemColour("window"), ink: systemColour("window-text") }
    : FRAME_COLOURS[nativeTheme.shouldUseDarkColors ? "dark" : "light"];
  // The buttons have no ground of their own, so they take the title bar's, also under a dialog's shade.
  return { ground, overlay: { color: "#00000000", symbolColor: ink, height: TITLE_BAR_HEIGHT } };
}

/** Whether Windows' taskbar is dark. Under a contrast theme Windows goes on answering for the theme before it, so its own ground decides. */
export function taskbarIsDark(): boolean {
  if (!nativeTheme.shouldUseHighContrastColors) return nativeTheme.shouldUseDarkColorsForSystemIntegratedUI;
  const [red = 0, green = 0, blue = 0] = (systemColour("window").match(/[0-9a-f]{2}/gi) ?? []).map((part) => Number.parseInt(part, 16));
  return 0.299 * red + 0.587 * green + 0.114 * blue < 128;
}

export function windowsFrame(): BrowserWindowConstructorOptions {
  const { ground, overlay } = windowsLook();
  // The menu stays for its keys; without this, Alt would show it over the title bar.
  return { titleBarStyle: "hidden", titleBarOverlay: overlay, backgroundColor: ground, autoHideMenuBar: true };
}

/** Calls `changed` whenever Windows' theme or its colours change. Answers what ends that. */
export function onThemeChange(changed: () => void): () => void {
  nativeTheme.on("updated", changed);
  // From one contrast theme to another only the colours change.
  systemPreferences.on("color-changed", changed);
  return () => {
    nativeTheme.off("updated", changed);
    systemPreferences.off("color-changed", changed);
  };
}

/** Keeps the frame in the theme that is on now. Ends with the window. */
export function followTheme(window: BaseWindow, windows: boolean): void {
  const paint = (): void => {
    if (window.isDestroyed()) return;
    if (!windows) {
      window.setBackgroundColor(macGround());
      return;
    }
    const { ground, overlay } = windowsLook();
    window.setBackgroundColor(ground);
    window.setTitleBarOverlay(overlay);
  };
  window.once("closed", onThemeChange(paint));
}
