// Where the page of a browser task sits in Studio's window (D230). The window says which part of itself is the page's; this
// file puts the page there and keeps it there: also when a task's page ends and its next one opens.
//
// - The window can only name a place. It never gets the page or its content from here, only the address of the page that is shown:
//   a page can move itself, and what stands above it must not go on naming the site before.
// - Studio lies above the page (`../studio-window.ts`), so the owner's clicks and keys are Studio's. The page takes no input either
//   (`hands-off.ts`): one lock doesn't lean on the other.
import type { StudioWindow } from "../studio-window";
import type { StudioBrowser } from "./browser";
import { placeIn } from "./place-in";

export interface BrowserOnScreen {
  /** Whether the page may be shown on this system at all. */
  readonly can: boolean;
  /** `place` is the window's own word, in its own pixels: a rectangle, or null for the background. Answers whether the page is shown. */
  readonly put: (place: unknown) => boolean;
  /** The window that asked is gone or starts afresh, so nobody wants the page shown. */
  readonly forget: () => void;
}

export function createBrowserOnScreen({ can, browser, window, tell }: { readonly can: boolean; readonly browser: Pick<StudioBrowser, "show" | "hide" | "state" | "onEvent">; readonly window: () => StudioWindow | undefined; readonly tell: (address: string | null) => void }): BrowserOnScreen {
  let wanted: unknown = null;
  let address = "";

  const apply = (): boolean => {
    const target = window();
    const place = target === undefined || target.isDestroyed() ? undefined : placeIn(wanted, target.webContents.getZoomFactor(), target.getContentBounds());
    if (!can || target === undefined || place === undefined) {
      browser.hide();
      return false;
    }
    return browser.show(target, place).ok;
  };

  browser.onEvent(({ kind, address: at }) => {
    if ((kind === "opened" || kind === "moved") && at !== undefined) {
      address = at;
      if (browser.state().shown) tell(address);
    }
    if (kind === "opened" && wanted !== null && !browser.state().shown) apply();
    if (kind === "shown" || kind === "hidden" || kind === "ended") tell(kind === "shown" ? address : null);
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
