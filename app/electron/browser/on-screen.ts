// Where the page of a browser task sits in Studio's window (D230). The window says which part of itself is the page's; this
// file puts the page there and keeps it there: also when a task's page ends and its next one opens.
//
// - The window can only name a place. It never gets the page, its address or its content from here.
// - The page takes no input (`hands-off.ts`), but a click on it still takes the keyboard from Studio, so it is given back.
import type { BrowserWindow, Rectangle } from "electron";
import type { StudioBrowser } from "./browser";

const KEYBOARD_WAIT_MS = 50;
const KEYBOARD_TRIES = 10;

export interface BrowserOnScreen {
  /** Whether the page may be shown on this system at all. */
  readonly can: boolean;
  /** `place` is the window's own word, in its own pixels: a rectangle, or null for the background. Answers whether the page is shown. */
  readonly put: (place: unknown) => boolean;
  /** The window that asked is gone or starts afresh, so nobody wants the page shown. */
  readonly forget: () => void;
}

/** The place in the window's own points, cut to the window. Undefined when it is no place at all. */
export function placeIn(place: unknown, zoom: number, size: { readonly width: number; readonly height: number }): Rectangle | undefined {
  if (typeof place !== "object" || place === null) return undefined;
  const given = place as Record<string, unknown>;
  const sides = [given.x, given.y, given.width, given.height].map((side) => (typeof side === "number" && Number.isFinite(side) ? Math.round(side * zoom) : undefined));
  const [x, y, width, height] = sides;
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined;
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const cut = { x: left, y: top, width: Math.min(x + width, size.width) - left, height: Math.min(y + height, size.height) - top };
  return cut.width > 0 && cut.height > 0 ? cut : undefined;
}

export function createBrowserOnScreen({ can, browser, window, tell }: { readonly can: boolean; readonly browser: Pick<StudioBrowser, "show" | "hide" | "state" | "onEvent">; readonly window: () => BrowserWindow | undefined; readonly tell: (shown: boolean) => void }): BrowserOnScreen {
  let wanted: unknown = null;
  const watched = new WeakSet<BrowserWindow>();

  /** Giving it back during the click itself does nothing, so this looks again until Studio has it. */
  const giveBackKeyboard = (from: BrowserWindow): void => {
    let tries = 0;
    const look = (): void => {
      // Another app in front, or Studio already has it: nothing to give back.
      if (from.isDestroyed() || !browser.state().shown || !from.isFocused() || from.webContents.isFocused() || tries === KEYBOARD_TRIES) return;
      tries += 1;
      from.webContents.focus();
      setTimeout(look, KEYBOARD_WAIT_MS);
    };
    setTimeout(look, KEYBOARD_WAIT_MS);
  };

  const apply = (): boolean => {
    const target = window();
    const place = target === undefined || target.isDestroyed() ? undefined : placeIn(wanted, target.webContents.getZoomFactor(), target.getContentBounds());
    if (!can || target === undefined || place === undefined) {
      browser.hide();
      return false;
    }
    if (!watched.has(target)) {
      watched.add(target);
      target.webContents.on("blur", () => giveBackKeyboard(target));
    }
    return browser.show(target, place).ok;
  };

  browser.onEvent(({ kind }) => {
    if (kind === "opened" && wanted !== null && !browser.state().shown) apply();
    if (kind === "shown" || kind === "hidden" || kind === "ended") tell(kind === "shown");
  });
  return {
    can,
    put: (place) => {
      wanted = place;
      return apply();
    },
    forget: () => {
      wanted = null;
      browser.hide();
    },
  };
}
