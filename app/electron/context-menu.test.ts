// The right-click menu is a pure function of the event's params: what was clicked decides the items, the page's edit
// flags decide which are enabled. And the app menu always carries an Edit menu of the copy and paste roles.
import { describe, expect, it, vi } from "vitest";
import type { MenuItemConstructorOptions } from "electron";
import { appMenuTemplate, contextMenuTemplate, copyableLink } from "./context-menu";
import type { MenuParams } from "./context-menu";

const NONE = { canCut: false, canCopy: false, canPaste: false, canSelectAll: true, canUndo: false, canRedo: false };
const params = (over: Partial<MenuParams> = {}): MenuParams => ({ isEditable: false, selectionText: "", linkURL: "", editFlags: NONE, ...over });
const noop = { copyLink: () => undefined };

/** Each item as `id:enabled` (`-` for a separator), the menu's shape at a glance. */
const shape = (items: readonly MenuItemConstructorOptions[]): string[] => items.map((i) => (i.type === "separator" ? "-" : `${i.id ?? i.role ?? i.label}:${i.enabled === false ? "off" : "on"}`));

describe("contextMenuTemplate", () => {
  it("on read-only text with a selection: Copy and Select All", () => {
    const items = contextMenuTemplate(params({ selectionText: "/usr/local/bin/node forks.js", editFlags: { ...NONE, canCopy: true } }), noop);
    expect(shape(items)).toEqual(["copy:on", "-", "selectAll:on"]);
    expect(items[0]?.role).toBe("copy");
  });

  it("on read-only text with nothing selected: Copy is off, Select All is on", () => {
    expect(shape(contextMenuTemplate(params(), noop))).toEqual(["copy:off", "-", "selectAll:on"]);
  });

  it("treats a whitespace-only selection as nothing selected", () => {
    expect(shape(contextMenuTemplate(params({ selectionText: "  \n", editFlags: { ...NONE, canCopy: true } }), noop))[0]).toBe("copy:off");
  });

  it("in a field: Undo, Redo, Cut, Copy, Paste and Select All, each as the edit flags allow", () => {
    const flags = { canCut: true, canCopy: true, canPaste: true, canSelectAll: true, canUndo: true, canRedo: false };
    const items = contextMenuTemplate(params({ isEditable: true, selectionText: "abc", editFlags: flags }), noop);
    expect(shape(items)).toEqual(["undo:on", "redo:off", "-", "cut:on", "copy:on", "paste:on", "-", "selectAll:on"]);
    expect(items.filter((i) => i.type !== "separator").map((i) => i.role)).toEqual(["undo", "redo", "cut", "copy", "paste", "selectAll"]);
  });

  it("in an empty field with the clipboard empty: only Select All is on", () => {
    expect(shape(contextMenuTemplate(params({ isEditable: true }), noop))).toEqual(["undo:off", "redo:off", "-", "cut:off", "copy:off", "paste:off", "-", "selectAll:on"]);
  });

  it("in a password field, Cut and Copy stay off even if the page's flags allowed them; Paste still works", () => {
    const flags = { ...NONE, canCut: true, canCopy: true, canPaste: true };
    const items = contextMenuTemplate(params({ isEditable: true, selectionText: "sk-ant-…", formControlType: "input-password", editFlags: flags }), noop);
    expect(shape(items).filter((s) => /^(cut|copy|paste):/.test(s))).toEqual(["cut:off", "copy:off", "paste:on"]);
  });

  it("on a web link: Copy Link Address first, which copies the link's own address", () => {
    const copyLink = vi.fn();
    const items = contextMenuTemplate(params({ linkURL: "https://github.com/o/r/pull/42" }), { copyLink });
    expect(shape(items)).toEqual(["copy-link:on", "-", "copy:off", "-", "selectAll:on"]);
    expect(items[0]?.label).toBe("Copy Link Address");
    (items[0]?.click as () => void)();
    expect(copyLink).toHaveBeenCalledWith("https://github.com/o/r/pull/42");
  });

  it("offers no Copy Link Address for the app's own file:// route links", () => {
    expect(shape(contextMenuTemplate(params({ linkURL: "file:///Applications/Loomwright%20Studio.app/index.html#/loomwright/w1/cleanup" }), noop))[0]).toBe("copy:off");
  });

  it("is never empty", () => {
    for (const isEditable of [true, false]) expect(contextMenuTemplate(params({ isEditable }), noop).length).toBeGreaterThan(0);
  });
});

describe("copyableLink", () => {
  it("is true for web and mail addresses, false for file, javascript and junk", () => {
    expect(["https://a.b/c", "http://127.0.0.1:4000/", "mailto:o@x.y"].map(copyableLink)).toEqual([true, true, true]);
    expect(["file:///x", "javascript:alert(1)", "not a url", ""].map(copyableLink)).toEqual([false, false, false, false]);
  });
});

describe("appMenuTemplate", () => {
  const roles = (items: readonly MenuItemConstructorOptions[] | undefined): unknown[] => (items ?? []).map((i) => i.role).filter((r) => r !== undefined);
  const submenu = (menu: MenuItemConstructorOptions[], label: string): MenuItemConstructorOptions[] => menu.find((m) => m.label === label)?.submenu as MenuItemConstructorOptions[];

  it("has an Edit menu with Undo, Redo, Cut, Copy, Paste and Select All (⌘Z, ⇧⌘Z, ⌘X, ⌘C, ⌘V, ⌘A)", () => {
    for (const platform of ["darwin", "linux"] as const) {
      expect(roles(submenu(appMenuTemplate(true, platform), "Edit"))).toEqual(expect.arrayContaining(["undo", "redo", "cut", "copy", "paste", "selectAll"]));
    }
  });

  it("B3: ⌘W closes the window on a Mac, where the Window menu has no Close; elsewhere that menu has it", () => {
    expect(appMenuTemplate(true, "darwin").map((m) => m.role)).toContain("fileMenu");
    expect(appMenuTemplate(true, "win32").map((m) => m.role)).not.toContain("fileMenu");
  });

  it("starts with the macOS app menu on macOS only", () => {
    expect(appMenuTemplate(true, "darwin")[0]?.role).toBe("appMenu");
    expect(appMenuTemplate(true, "linux")[0]?.label).toBe("Edit");
  });

  it("keeps reload and the developer tools out of a packaged app", () => {
    expect(roles(submenu(appMenuTemplate(true, "darwin"), "View"))).not.toEqual(expect.arrayContaining(["reload"]));
    expect(roles(submenu(appMenuTemplate(true, "darwin"), "View"))).not.toContain("toggleDevTools");
    expect(roles(submenu(appMenuTemplate(false, "darwin"), "View"))).toEqual(expect.arrayContaining(["reload", "toggleDevTools"]));
  });
});
