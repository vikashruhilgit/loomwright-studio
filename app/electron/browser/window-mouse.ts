// Keeps Studio's mouse with Studio. A page may mark parts of itself as places to drag the window by. Electron takes them for the
// whole window and doesn't cut them to the page (44.9.2: `WebContentsView::NonClientHitTest`), so a click there would never reach
// Studio, whichever lies on top. No page of a browser is a title bar. Shown by `e2e/window-mouse.spec.ts` with a real mouse.
import type { BaseWindow, WebContents } from "electron";

/**
 * For a page of Studio's browser, once it is made. `used`: the owner types and clicks in it while it is shown. The answer is to be
 * called before and after each move of the page into a window; false when it must not be shown.
 */
export function keepMouse(contents: WebContents, framed: BaseWindow, used: boolean): () => boolean {
  if (!used) return () => staysWith(contents, framed);
  noDragging(contents);
  return () => true;
}

/**
 * For a page the owner only watches. Electron leaves out such places of a page whose window has a frame of its own, so the page
 * goes on belonging to `framed`, its hidden window, while another window shows it. Each move into a window
 * gives the page to that window. False when this Electron can't do it.
 *
 * Not for a page the owner uses: its keyboard and its file dialogs would belong to the hidden window too.
 */
const staysWith = (contents: WebContents, framed: BaseWindow): boolean => giveTo(contents, framed);

/**
 * The page belongs to this window from now on, whether it is in it or not. A page in no window yet belongs to none, and what it marks
 * then is kept: a window with a frame (Studio's on Linux) later ignores the correction too. So a page is given to its window at once.
 */
export function giveTo(contents: WebContents, window: BaseWindow): boolean {
  const { _setOwnerWindow: give } = contents as unknown as { _setOwnerWindow?: (window: BaseWindow) => void };
  if (typeof give !== "function") return false;
  give.call(contents, window);
  return true;
}

/** What a page can draw that isn't an element. A rule of its own for each: Chromium drops a whole rule over one name it doesn't know. */
const DRAWN = [
  "", "::before", "::after", "::marker", "::first-letter", "::first-line", "::backdrop", "::placeholder", "::file-selector-button", "::details-content",
  "::scroll-button(*)", "::scroll-marker", "::scroll-marker-group", "::column", "::column::scroll-marker", "::checkmark", "::picker-icon", "::picker(select)",
  "::view-transition", "::view-transition-group(*)", "::view-transition-group-children(*)", "::view-transition-image-pair(*)", "::view-transition-old(*)", "::view-transition-new(*)",
];
const NO_DRAGGING = DRAWN.map((what) => `*${what}{-webkit-app-region:no-drag!important}`).join("\n");

/**
 * For a page the owner uses: each document it opens gets a rule above the page's own styles. That is a rule and not a lock; the
 * keys for another screen and for closing the tab work in any page. Its frames don't get the rule: Chromium tells a window only of
 * the places in a page's own document (152: `WebViewImpl::DraggableRegionsChanged`).
 */
export function noDragging(contents: WebContents): void {
  const rule = (): void => void contents.insertCSS(NO_DRAGGING, { cssOrigin: "user" }).catch(() => undefined);
  contents.on("did-navigate", rule);
  // Also for a document that came without a navigation.
  contents.on("dom-ready", rule);
}
