// The window's frame, which each computer draws its own way. The Mac's is the approved one: a 52px title bar with inset
// traffic lights over a see-through sidebar. On Windows its own minimise, maximise and close buttons sit over Studio's
// title bar (`titleBarOverlay`), and nothing is see-through: the window's ground is Studio's own, or Windows' own colours
// while the owner uses a contrast theme.
import { nativeTheme, systemPreferences } from "electron";
import type { BrowserWindow, BrowserWindowConstructorOptions, TitleBarOverlayOptions } from "electron";

/** The title bar's height: `--titlebar-height` in `src/styles/tokens.css`. */
export const TITLE_BAR_HEIGHT = 52;

/** `--ground` and `--ink` of each theme in `src/styles/tokens.css`; `window-frame.test.ts` pins them to it. */
export const FRAME_COLOURS = Object.freeze({
  light: { ground: "#f5f5f8", ink: "#1a1a22" },
  dark: { ground: "#16161c", ink: "#ececf2" },
});

export const MAC_FRAME: BrowserWindowConstructorOptions = Object.freeze({
  titleBarStyle: "hiddenInset",
  trafficLightPosition: { x: 18, y: 18 },
  vibrancy: "sidebar",
  visualEffectState: "followWindow",
  backgroundColor: "#00000000",
});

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

export function windowsFrame(): BrowserWindowConstructorOptions {
  const { ground, overlay } = windowsLook();
  // The menu stays for its keys; without this, Alt would show it over the title bar.
  return { titleBarStyle: "hidden", titleBarOverlay: overlay, backgroundColor: ground, autoHideMenuBar: true };
}

/** Keeps a Windows frame in the theme that is on now. Ends with the window. */
export function followTheme(window: BrowserWindow): void {
  const paint = (): void => {
    if (window.isDestroyed()) return;
    const { ground, overlay } = windowsLook();
    window.setBackgroundColor(ground);
    window.setTitleBarOverlay(overlay);
  };
  nativeTheme.on("updated", paint);
  // From one contrast theme to another only the colours change.
  systemPreferences.on("color-changed", paint);
  window.once("closed", () => {
    nativeTheme.off("updated", paint);
    systemPreferences.off("color-changed", paint);
  });
}
