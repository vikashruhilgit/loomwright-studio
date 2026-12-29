// Who a page belongs to while Studio's window shows it, and where the rule against dragging goes instead. What it is for shows only
// with a real mouse: `e2e/window-mouse.spec.ts`.
import type { BaseWindow, WebContents } from "electron";
import { describe, expect, it } from "vitest";
import { keepMouse } from "./window-mouse";

function page(can = true) {
  const heard = new Map<string, () => void>();
  const did: unknown[] = [];
  const contents = {
    on: (event: string, listener: () => void) => void heard.set(event, listener),
    insertCSS: async (css: string, { cssOrigin }: { cssOrigin: string }) => void did.push(`${cssOrigin} ${css.split("\n")[0]}`),
    ...(can ? { _setOwnerWindow: (window: unknown) => void did.push(window) } : {}),
  };
  return { contents: contents as unknown as WebContents, heard, did };
}
const hidden = { name: "hidden" } as unknown as BaseWindow;

describe("a page in Studio's window", () => {
  it("goes on belonging to its hidden window when the owner only watches it", () => {
    const { contents, heard, did } = page();
    const keeps = keepMouse(contents, hidden, false);
    expect([keeps(), keeps()]).toEqual([true, true]);
    expect(did).toEqual([hidden, hidden]);
    expect(heard.size).toBe(0);
  });
  it("is not to be shown when this Electron can't do that", () => {
    expect(keepMouse(page(false).contents, hidden, false)()).toBe(false);
  });
  it("belongs to Studio's window when the owner uses it, so its keys reach Studio, and each document gets the rule", () => {
    const { contents, heard, did } = page();
    expect(keepMouse(contents, hidden, true)()).toBe(true);
    expect(did).toEqual([]);
    for (const event of ["did-navigate", "dom-ready"]) heard.get(event)?.();
    expect(did).toEqual(Array(2).fill("user *{-webkit-app-region:no-drag!important}"));
  });
});
