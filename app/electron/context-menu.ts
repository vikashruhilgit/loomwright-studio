// The native right-click menu and the macOS app menu, so copy and paste work
// everywhere in the window. Electron adds no context menu of its own: without
// this, a right-click did nothing, and the owner could not copy a command or
// paste into a field from the mouse. The renderer is not involved: the main
// process builds the menu from the `context-menu` event's own params (what was
// clicked, whether it is editable, what is selected, what the page allows), so
// no channel or preload key is added and a page can't put an item in it.
//
// `contextMenuTemplate` is pure (a function of the params) and pinned by
// `context-menu.test.ts`; `appMenuTemplate` likewise.
import type { MenuItemConstructorOptions } from "electron";

/** The part of Electron's `ContextMenuParams` the template reads. */
export interface MenuParams {
  readonly isEditable: boolean;
  readonly selectionText: string;
  readonly linkURL: string;
  /** What kind of form control was clicked (`input-password`, `text-area`, `none`, …). */
  readonly formControlType?: string;
  readonly editFlags: {
    readonly canCut: boolean;
    readonly canCopy: boolean;
    readonly canPaste: boolean;
    readonly canSelectAll: boolean;
    readonly canUndo: boolean;
    readonly canRedo: boolean;
  };
}

/** What the menu does that a role can't: put a link's address on the clipboard. */
export interface MenuActions {
  copyLink(url: string): void;
}

/** A link worth copying: a web address. The app's own `file://…#/route` links name a path on this Mac, not a place. */
export function copyableLink(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:" || protocol === "mailto:";
  } catch {
    return false;
  }
}

/**
 * The right-click menu for `params`. Cut, Copy and Paste are Electron's own roles, so they act on the window's
 * selection exactly as ⌘X, ⌘C and ⌘V do, each enabled only when the page says it can. A field gets Undo and Redo
 * too; a password field never gets Cut or Copy (its edit flags already say so; this does not rely on it), so a
 * secret never reaches the clipboard from here. Read-only text gets Copy (off with nothing selected) and Select All. A link adds
 * Copy link address. Never empty, so a right-click always answers.
 */
export function contextMenuTemplate(params: MenuParams, actions: MenuActions): MenuItemConstructorOptions[] {
  const flags = params.editFlags;
  const items: MenuItemConstructorOptions[] = [];
  if (params.linkURL !== "" && copyableLink(params.linkURL)) {
    const url = params.linkURL;
    items.push({ id: "copy-link", label: "Copy Link Address", click: () => actions.copyLink(url) }, { type: "separator" });
  }
  if (params.isEditable) {
    const secret = params.formControlType === "input-password";
    items.push(
      { id: "undo", role: "undo", enabled: flags.canUndo },
      { id: "redo", role: "redo", enabled: flags.canRedo },
      { type: "separator" },
      { id: "cut", role: "cut", enabled: flags.canCut && !secret },
      { id: "copy", role: "copy", enabled: flags.canCopy && !secret },
      { id: "paste", role: "paste", enabled: flags.canPaste },
      { type: "separator" },
      { id: "selectAll", role: "selectAll", enabled: flags.canSelectAll },
    );
    return items;
  }
  const selected = params.selectionText.trim() !== "";
  items.push({ id: "copy", role: "copy", enabled: selected && flags.canCopy }, { type: "separator" }, { id: "selectAll", role: "selectAll", enabled: flags.canSelectAll });
  return items;
}

/**
 * The application menu. Electron's default menu has an Edit menu too, but only while the app sets none; this one
 * is explicit so ⌘C, ⌘V, ⌘X, ⌘A, ⌘Z and ⇧⌘Z can't be lost to a later change. The macOS shape: the app menu, File,
 * Edit, View, Window. View keeps reload and the developer tools only in an unpackaged run.
 */
export function appMenuTemplate(isPackaged: boolean, platform: NodeJS.Platform): MenuItemConstructorOptions[] {
  const view: MenuItemConstructorOptions[] = [
    ...(isPackaged ? [] : ([{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }] as const)),
    { role: "resetZoom" },
    { role: "zoomIn" },
    { role: "zoomOut" },
    { type: "separator" },
    { role: "togglefullscreen" },
  ];
  return [
    // File is there for ⌘W: the Mac's Window menu has no Close, unlike the others'. A page that uses the key keeps it from the menu.
    ...(platform === "darwin" ? [{ role: "appMenu" } as const, { role: "fileMenu" } as const] : []),
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "pasteAndMatchStyle" },
        { role: "delete" },
        { role: "selectAll" },
      ],
    },
    { label: "View", submenu: view },
    { role: "windowMenu" },
  ];
}
