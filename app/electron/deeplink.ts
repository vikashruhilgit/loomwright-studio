// `loomwright-studio://` deep links (item 17): the kernel's notifications
// carry these links, and a click opens the app on that approval or thread,
// launching the window if it was closed.
//
// The scheme itself is registered by the packaged app's Info.plist
// (`CFBundleURLTypes`, from `build.protocols` in app/package.json), so
// LaunchServices routes it to `Loomwright Studio.app`. On Windows Studio
// registers it for its user, and the link comes as an argument. A deep link is
// untrusted input (invariant 3): it is mapped to an app route through a closed
// list (`parseDeepLink`) and never passed anywhere else. Only
// `notification/<id>` or `invalid-link` reaches the renderer; the raw URL never
// does, and a link is navigation only, never an action.
//
// Delivery order:
// - A link that arrives before `start()` is held. `main.ts` calls that once its
//   window exists. Any earlier, `navigate` would create a window and `main.ts`
//   a second one (it did until 2026-12-28, when ready was the moment and the
//   preferences were still being read).
// - `navigate` sends straight after showing the window, so a window that is
//   still loading, or that `navigate` itself just created, may drop it. This
//   module waits for that window's `did-finish-load` and delivers then. Only
//   the no-window case can deliver a route twice (once on create, once after
//   load); the renderer drops the repeat.
import { BrowserWindow, app } from "electron";
import type { WebContents } from "electron";
import { navigateRouteFor, parseDeepLink } from "../src/screens/menubar/state";

/** The URL scheme the app registers. */
export const DEEP_LINK_SCHEME = "loomwright-studio";

export interface DeepLinkDeps {
  /** Open the main window on an app route (sent to the renderer's `api.onNavigate`). */
  readonly navigate: (route: string) => void;
}

/** A window that has loaded its page (one whose `loadFile` has not started yet has no URL, so it counts as loading). */
function isLoaded(contents: WebContents): boolean {
  return !contents.isLoading() && contents.getURL() !== "";
}

function liveWindow(): BrowserWindow | undefined {
  return BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
}

/**
 * The link Studio was started with on Windows, which puts it among the arguments, or `undefined`. Chromium may add
 * arguments and change their order, so it is known by its scheme alone; the closed grammar still judges it.
 */
export function linkIn(argv: readonly string[]): string | undefined {
  return argv.findLast((arg) => arg.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}:`));
}

export interface DeepLinks {
  /** Takes a link that arrived another way (Windows gives it as an argument). Nothing happens for `undefined`. */
  readonly open: (url: string | undefined) => void;
  /** Shows the window and sends it `route`, once it has loaded. */
  readonly deliver: (route: string) => void;
  /** `main.ts`'s own window exists: delivers the link that waited, and every later one at once. */
  readonly start: () => void;
}

/** Listens for deep links. Call before `app.whenReady()`: macOS sends the launch link before ready. */
export function registerDeepLinks(deps: DeepLinkDeps): DeepLinks {
  let started = false;
  /** The latest link from before the start: the one the user clicked last. */
  let held: string | undefined;

  const deliver = (route: string): void => {
    const window = liveWindow();
    if (window === undefined) {
      // `navigate` creates the window; its own send may be dropped, so send again once it has loaded.
      deps.navigate(route);
      const created = liveWindow();
      if (created !== undefined && !isLoaded(created.webContents)) created.webContents.once("did-finish-load", () => deps.navigate(route));
      return;
    }
    if (isLoaded(window.webContents)) {
      deps.navigate(route);
      return;
    }
    window.webContents.once("did-finish-load", () => deps.navigate(route));
  };

  const open = (url: string | undefined): void => {
    if (url === undefined) return;
    const route = navigateRouteFor(parseDeepLink(url));
    if (!started) {
      held = route;
      return;
    }
    deliver(route);
  };
  app.on("open-url", (event, url) => {
    event.preventDefault();
    open(url);
  });

  const start = (): void => {
    started = true;
    const route = held;
    held = undefined;
    if (route !== undefined) deliver(route);
  };
  return { open, deliver, start };
}
