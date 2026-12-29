// Studio's window. Where the page of a browser task may be shown (D230), what Studio draws lies above that page: dialogs, the
// command palette, messages and tooltips over a page that stays in sight. Where the page is, Studio draws nothing and it shows
// through (`src/screens/browser/browser.css`). Everywhere else the window is a plain `BrowserWindow`.
//
// A `BrowserWindow` can't do both: its own drawing always stays below a view that is added, also after being moved. So the other
// kind is a `BaseWindow` that holds Studio in a view and has the few things a `BrowserWindow` does by itself.
import { BaseWindow, BrowserWindow, WebContentsView } from "electron";
import type { BrowserWindowConstructorOptions, WebContents } from "electron";

export type StudioWindow = BaseWindow & { readonly webContents: WebContents };

/** `drawn` is called once, when the window has something to show. */
export function createStudioWindow(options: BrowserWindowConstructorOptions, abovePage: boolean, drawn: () => void): StudioWindow {
  if (!abovePage) {
    const plain = new BrowserWindow(options);
    plain.once("ready-to-show", drawn);
    return plain;
  }
  const { webPreferences, ...frame } = options;
  const window = new BaseWindow(frame);
  const view = new WebContentsView({ webPreferences });
  const { webContents } = view;
  view.setBackgroundColor("#00000000");
  window.contentView.addChildView(view);
  const fit = (): void => {
    const { width, height } = window.getContentBounds();
    view.setBounds({ x: 0, y: 0, width, height });
  };
  fit();
  window.on("resize", fit);
  // The keyboard belongs to what Studio draws whenever the window has it.
  window.on("focus", () => webContents.focus());
  // Its contents would otherwise go on without a window.
  window.once("closed", () => webContents.close());
  webContents.once("did-finish-load", () => (window.isDestroyed() ? undefined : drawn()));
  return Object.assign(window, { webContents });
}
