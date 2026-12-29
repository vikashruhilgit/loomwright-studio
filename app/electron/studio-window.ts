// Studio's window: a `BaseWindow` that holds everything Studio draws in one see-through view, so that a web page can lie below
// it and dialogs, the command palette, messages and tooltips lie over that page (D230). A `BrowserWindow` can't do that: its own
// drawing always stays below a view that is added, also after being moved.
//
// `webContents` is here as on a `BrowserWindow`, and so are the few things that kind does by itself.
import { BaseWindow, WebContentsView } from "electron";
import type { BrowserWindowConstructorOptions, WebContents } from "electron";

export type StudioWindow = BaseWindow & { readonly webContents: WebContents };

/** `drawn` is called once, when the window has something to show. */
export function createStudioWindow({ webPreferences, ...frame }: BrowserWindowConstructorOptions, drawn: () => void): StudioWindow {
  const window = new BaseWindow(frame);
  const view = new WebContentsView({ webPreferences });
  const { webContents } = view;
  view.setBackgroundColor("#00000000");
  window.contentView.addChildView(view);
  const fit = (): void => {
    const { width, height } = window.contentView.getBounds();
    view.setBounds({ x: 0, y: 0, width, height });
  };
  fit();
  // Not on the window's own `resize`: on Linux that comes while the window still answers with its size from before.
  window.contentView.on("bounds-changed", fit);
  // The keyboard is Studio's whenever the window has it.
  window.on("focus", () => webContents.focus());
  // Neither stays without the other: no contents that nobody sees, and no empty window.
  window.once("closed", () => (webContents.isDestroyed() ? undefined : webContents.close()));
  webContents.once("destroyed", () => (window.isDestroyed() ? undefined : window.close()));
  webContents.once("did-finish-load", () => (window.isDestroyed() ? undefined : drawn()));
  return Object.assign(window, { webContents });
}
